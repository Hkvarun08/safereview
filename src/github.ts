// Minimal read-only GitHub client. The only write is postReviewComment,
// and it is used by the CLI/Action, never exposed as an MCP tool.
import { redact, isBlockedPath } from "./redact.js";

const API = "https://api.github.com";

function headers(accept = "application/vnd.github+json"): Record<string, string> {
  const h: Record<string, string> = { Accept: accept, "X-GitHub-Api-Version": "2022-11-28" };
  if (process.env.GITHUB_TOKEN) h.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return h;
}

async function get(url: string, accept?: string): Promise<Response> {
  const res = await fetch(url, { headers: headers(accept) });
  if (!res.ok) throw new Error(`GitHub ${res.status} for ${url}: ${await res.text()}`);
  return res;
}

export interface PrRef {
  owner: string;
  repo: string;
  pr: number;
}

/** Split a unified diff by file and drop files on the blocklist. */
export function filterDiff(diff: string): { diff: string; skipped: string[] } {
  const parts = diff.split(/^(?=diff --git )/m);
  const kept: string[] = [];
  const skipped: string[] = [];
  for (const part of parts) {
    const m = part.match(/^diff --git a\/(\S+) b\/(\S+)/);
    const path = m?.[2];
    if (path && isBlockedPath(path)) skipped.push(path);
    else kept.push(part);
  }
  return { diff: kept.join(""), skipped };
}

export async function getPrDiff({ owner, repo, pr }: PrRef) {
  const raw = await (await get(`${API}/repos/${owner}/${repo}/pulls/${pr}`, "application/vnd.github.diff")).text();
  const { diff, skipped } = filterDiff(raw);
  const { text, redactions } = redact(diff);
  return { diff: text, skippedFiles: skipped, redactions };
}

export async function getPrMeta({ owner, repo, pr }: PrRef) {
  const data = (await (await get(`${API}/repos/${owner}/${repo}/pulls/${pr}`)).json()) as {
    title: string;
    body: string | null;
    head: { sha: string };
  };
  return { title: redact(data.title).text, body: redact(data.body ?? "").text, headSha: data.head.sha };
}

export async function getFile({ owner, repo, pr }: PrRef, path: string, ref: string) {
  if (isBlockedPath(path)) return { text: `[BLOCKED: ${path} is on the SafeReview path blocklist]`, redactions: [] };
  const url = `${API}/repos/${owner}/${repo}/contents/${encodeURIComponent(path).replace(/%2F/g, "/")}?ref=${ref}`;
  const raw = await (await get(url, "application/vnd.github.raw")).text();
  return redact(raw.slice(0, 40_000));
}

export async function getFailedCiLogs({ owner, repo }: PrRef, headSha: string) {
  const runs = (await (await get(`${API}/repos/${owner}/${repo}/actions/runs?head_sha=${headSha}&per_page=5`)).json()) as {
    workflow_runs: { id: number; name: string; conclusion: string | null }[];
  };
  const failed = runs.workflow_runs.filter((r) => r.conclusion === "failure");
  if (failed.length === 0) return { text: "No failed CI runs for this commit.", redactions: [] };
  const jobs = (await (await get(`${API}/repos/${owner}/${repo}/actions/runs/${failed[0].id}/jobs`)).json()) as {
    jobs: { id: number; name: string; conclusion: string | null }[];
  };
  const out: string[] = [];
  for (const job of jobs.jobs.filter((j) => j.conclusion === "failure").slice(0, 2)) {
    const log = await (await get(`${API}/repos/${owner}/${repo}/actions/jobs/${job.id}/logs`)).text();
    out.push(`## ${failed[0].name} / ${job.name}\n${log.slice(-6_000)}`);
  }
  return redact(out.join("\n\n"));
}

export async function postReviewComment({ owner, repo, pr }: PrRef, body: string) {
  const res = await fetch(`${API}/repos/${owner}/${repo}/issues/${pr}/comments`, {
    method: "POST",
    headers: { ...headers(), "Content-Type": "application/json" },
    body: JSON.stringify({ body }),
  });
  if (!res.ok) throw new Error(`Failed to post comment: ${res.status} ${await res.text()}`);
}

export function parsePrUrl(url: string): PrRef {
  const m = url.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
  if (!m) throw new Error(`Not a GitHub PR URL: ${url}`);
  return { owner: m[1], repo: m[2], pr: Number(m[3]) };
}

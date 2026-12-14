// CLI + GitHub Action entry point.
//   npm run review -- https://github.com/owner/repo/pull/12          (prints the review)
//   npm run review -- https://github.com/owner/repo/pull/12 --post   (also posts it as a PR comment)
// In GitHub Actions it reads the PR from GITHUB_REPOSITORY and PR_NUMBER.
import { runReview, toMarkdown } from "./agent.js";
import { getPrDiff, getPrMeta, getFile, getFailedCiLogs, postReviewComment, parsePrUrl, type PrRef } from "./github.js";

async function main() {
  const args = process.argv.slice(2);
  const url = args.find((a) => a.startsWith("http"));
  let ref: PrRef;
  if (url) ref = parsePrUrl(url);
  else if (process.env.GITHUB_REPOSITORY && process.env.PR_NUMBER) {
    const [owner, repo] = process.env.GITHUB_REPOSITORY.split("/");
    ref = { owner, repo, pr: Number(process.env.PR_NUMBER) };
  } else throw new Error("Usage: npm run review -- <PR URL> [--post]");

  const [meta, d] = await Promise.all([getPrMeta(ref), getPrDiff(ref)]);
  const redactionCount = d.redactions.reduce((n, r) => n + r.count, 0);

  const result = await runReview(
    { title: meta.title, body: meta.body, diff: d.diff },
    {
      getFile: async (path) => (await getFile(ref, path, meta.headSha)).text,
      getCiLogs: async () => (await getFailedCiLogs(ref, meta.headSha)).text,
    },
  );

  const md = toMarkdown(result, { skippedFiles: d.skippedFiles, redactionCount });
  console.log(md);
  console.error(`tokens: ${result.usage.input} in / ${result.usage.output} out`);
  if (args.includes("--post") || process.env.GITHUB_ACTIONS) await postReviewComment(ref, md);

  // Fail the check on high-severity findings so they block merge.
  if (result.findings.some((f) => f.severity === "high")) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});

// The review agent: a small tool-use loop on the Anthropic Messages API.
import Anthropic from "@anthropic-ai/sdk";
import { SYSTEM_PROMPT, wrapUntrusted } from "./prompts.js";
import { detectInjection } from "./redact.js";

export const MODEL = process.env.SAFEREVIEW_MODEL || "claude-sonnet-5-5";
const MAX_TOOL_TURNS = 4;

export interface Finding {
  file: string;
  line: number | null;
  severity: "high" | "medium" | "low";
  category: "security" | "phi" | "secret" | "prompt_injection" | "bug" | "tests";
  message: string;
}

export interface ReviewResult {
  summary: string;
  findings: Finding[];
  injectionHints: string[];
  usage: { input: number; output: number };
}

/** Read-only tools the agent may call. Each returns already-redacted text. */
export interface ReviewTools {
  getFile?: (path: string) => Promise<string>;
  getCiLogs?: () => Promise<string>;
}

export interface ReviewInput {
  title: string;
  body: string;
  diff: string;
}

const TOOL_DEFS: Anthropic.Tool[] = [
  {
    name: "get_file",
    description: "Read the full contents of one file at the PR's head commit (read-only, redacted). Use for context around a change.",
    input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    name: "get_ci_logs",
    description: "Get the tail of failed CI job logs for this PR's head commit (read-only, redacted).",
    input_schema: { type: "object", properties: {} },
  },
];

export function parseReviewJson(text: string): { summary: string; findings: Finding[] } {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error(`Model did not return JSON: ${text.slice(0, 200)}`);
  const parsed = JSON.parse(text.slice(start, end + 1));
  if (!Array.isArray(parsed.findings)) throw new Error("JSON missing findings array");
  return { summary: String(parsed.summary ?? ""), findings: parsed.findings };
}

export async function runReview(input: ReviewInput, tools: ReviewTools = {}, client = new Anthropic()): Promise<ReviewResult> {
  const injectionHints = detectInjection(`${input.title}\n${input.body}\n${input.diff}`);
  const enabledTools = TOOL_DEFS.filter(
    (t) => (t.name === "get_file" && tools.getFile) || (t.name === "get_ci_logs" && tools.getCiLogs),
  );

  const messages: Anthropic.MessageParam[] = [
    {
      role: "user",
      content: [
        "Review this pull request.",
        wrapUntrusted("pr_title", input.title),
        wrapUntrusted("pr_description", input.body || "(empty)"),
        wrapUntrusted("diff", input.diff),
        injectionHints.length
          ? `Note from the pre-scan (trusted): the content matched prompt-injection patterns: ${injectionHints.join(", ")}`
          : "",
      ].join("\n\n"),
    },
  ];

  const usage = { input: 0, output: 0 };
  for (let turn = 0; turn <= MAX_TOOL_TURNS; turn++) {
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 4000,
      system: SYSTEM_PROMPT,
      // On the last turn, offer no tools so the model has to answer.
      ...(enabledTools.length && turn < MAX_TOOL_TURNS ? { tools: enabledTools } : {}),
      messages,
    });
    usage.input += res.usage.input_tokens;
    usage.output += res.usage.output_tokens;

    if (res.stop_reason !== "tool_use") {
      const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      return { ...parseReviewJson(text), injectionHints, usage };
    }

    messages.push({ role: "assistant", content: res.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const block of res.content) {
      if (block.type !== "tool_use") continue;
      let out: string;
      try {
        if (block.name === "get_file" && tools.getFile) out = await tools.getFile(String((block.input as { path: string }).path));
        else if (block.name === "get_ci_logs" && tools.getCiLogs) out = await tools.getCiLogs();
        else out = `Unknown tool ${block.name}`;
      } catch (e) {
        out = `Tool error: ${(e as Error).message}`;
      }
      results.push({ type: "tool_result", tool_use_id: block.id, content: wrapUntrusted(block.name, out) });
    }
    messages.push({ role: "user", content: results });
  }
  throw new Error("Agent did not finish within the tool-turn limit");
}

export function toMarkdown(r: ReviewResult, extra: { skippedFiles?: string[]; redactionCount?: number } = {}): string {
  const icon = { high: "🔴", medium: "🟠", low: "🟡" } as const;
  const lines = ["### SafeReview", "", r.summary, ""];
  if (r.findings.length === 0) lines.push("No issues found.");
  for (const f of r.findings) {
    lines.push(`- ${icon[f.severity] ?? ""} **${f.category}** \`${f.file}${f.line ? `:${f.line}` : ""}\`: ${f.message}`);
  }
  const notes: string[] = [];
  if (extra.redactionCount) notes.push(`${extra.redactionCount} value(s) redacted before the model saw the diff`);
  if (extra.skippedFiles?.length) notes.push(`skipped blocked files: ${extra.skippedFiles.join(", ")}`);
  if (r.injectionHints.length) notes.push("pre-scan flagged possible prompt-injection text");
  if (notes.length) lines.push("", `<sub>${notes.join(" · ")} · model: ${MODEL}</sub>`);
  return lines.join("\n");
}

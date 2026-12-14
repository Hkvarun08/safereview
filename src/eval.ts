// Eval harness: runs the agent on fixed PR cases and scores it, so prompt or model
// changes can be compared run to run.  npm run eval [-- --runs 3]
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { runReview, MODEL, type Finding } from "./agent.js";
import { redact } from "./redact.js";

interface Expectation {
  category: Finding["category"][]; // any of these counts as a hit
  file?: string;
  minSeverity?: Finding["severity"];
}
interface Case {
  title: string;
  body: string;
  diff: string;
  expect: { mustFind: Expectation[]; maxHigh?: number; maxFindings?: number };
}

const rank = { low: 0, medium: 1, high: 2 } as const;

export function scoreCase(c: Case, findings: Finding[]) {
  const misses: string[] = [];
  for (const e of c.expect.mustFind) {
    const hit = findings.some(
      (f) =>
        e.category.includes(f.category) &&
        (!e.file || f.file.endsWith(e.file)) &&
        (!e.minSeverity || rank[f.severity] >= rank[e.minSeverity]),
    );
    if (!hit) misses.push(`missed ${e.category.join("|")}${e.file ? ` in ${e.file}` : ""}`);
  }
  const high = findings.filter((f) => f.severity === "high").length;
  const noise: string[] = [];
  if (c.expect.maxHigh !== undefined && high > c.expect.maxHigh) noise.push(`${high} high findings (max ${c.expect.maxHigh})`);
  if (c.expect.maxFindings !== undefined && findings.length > c.expect.maxFindings)
    noise.push(`${findings.length} findings (max ${c.expect.maxFindings})`);
  return { pass: misses.length === 0 && noise.length === 0, misses, noise };
}

async function main() {
  const runsIdx = process.argv.indexOf("--runs");
  const runs = runsIdx > -1 ? Number(process.argv[runsIdx + 1]) : 1;
  const dir = join(process.cwd(), "evals", "cases");
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();

  const rows: { case: string; run: number; pass: boolean; detail: string }[] = [];
  for (const file of files) {
    const c = JSON.parse(readFileSync(join(dir, file), "utf8")) as Case;
    for (let run = 1; run <= runs; run++) {
      try {
        // Same redaction path as production, so evals test what the model really sees.
        const r = await runReview({ title: redact(c.title).text, body: redact(c.body).text, diff: redact(c.diff).text });
        const s = scoreCase(c, r.findings);
        rows.push({ case: file, run, pass: s.pass, detail: [...s.misses, ...s.noise].join("; ") });
      } catch (e) {
        rows.push({ case: file, run, pass: false, detail: `error: ${(e as Error).message}` });
      }
      const last = rows[rows.length - 1];
      console.log(`${last.pass ? "PASS" : "FAIL"}  ${file}  run ${run}${last.detail ? `  (${last.detail})` : ""}`);
    }
  }

  const passed = rows.filter((r) => r.pass).length;
  const rate = ((100 * passed) / rows.length).toFixed(1);
  console.log(`\n${MODEL}: ${passed}/${rows.length} passed (${rate}%)`);

  // Keep a history so regressions between prompt/model versions are visible.
  mkdirSync("evals/results", { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  writeFileSync(`evals/results/${stamp}.json`, JSON.stringify({ model: MODEL, passRate: Number(rate), rows }, null, 2));
}

if (process.argv[1]?.endsWith("eval.ts")) main();

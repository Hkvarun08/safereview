# SafeReview

A secure AI code-review agent for codebases that handle sensitive data (for example, PHI in healthcare apps).
It reviews pull requests with Claude, and it ships with a read-only MCP server so coding agents like
Claude Code and Cursor can inspect PRs through the same safety layer.

> Status: in progress. Working: redaction, review agent, MCP server, GitHub Action, eval harness.
> Next: more eval cases, inline line comments, per-repo policy file.

## What it does

- **Review agent** (`src/agent.ts`): a tool-use loop on the Anthropic Messages API. It reads the PR diff,
  can pull extra file context or failed CI logs through read-only tools, and returns structured JSON findings
  (security, PHI, secrets, prompt injection, bugs, missing tests).
- **MCP server** (`src/mcp-server.ts`): exposes `get_pr_diff`, `get_pr_file` and `get_failed_ci_logs` to any
  MCP client. There is no write tool, so an agent can't comment, merge or push through it.
- **GitHub Action** (`.github/workflows/safereview.yml`): runs on every PR, posts the review as a comment and
  fails the check on high-severity findings.
- **Evals** (`src/eval.ts`, `evals/cases/`): fixed PR cases with expected findings, scored per run and saved
  to `evals/results/` so prompt or model changes can be compared for regressions.

## Security design

| Risk | Defense |
| --- | --- |
| Secrets or PHI reaching the model | `src/redact.ts` replaces keys, tokens, connection strings, SSNs, emails, phones, DOB and MRN-style fields with `[REDACTED:kind]` before any model call or MCP response |
| Agent reading sensitive files | Path blocklist (`.env*`, `*.pem`, `*.key`, `secrets/`, patient fixtures, `*.sql`) applied to diffs and file reads |
| Prompt injection in code or PR text | All repo content is wrapped in `<untrusted_repo_content>` tags and the system prompt says to treat it as data; a pre-scan flags injection-like text; tools are read-only, so a hijacked agent can't change anything |
| Over-privileged CI | Least-privilege workflow permissions; skipped for fork PRs so secrets are never exposed to outside code |

Regex redaction is a first layer, not a guarantee. A production setup would add a proper DLP/PHI detector.

## Setup

```bash
npm install
cp .env.example .env   # add ANTHROPIC_API_KEY and GITHUB_TOKEN
npm test               # redaction tests, no API key needed
```

Review a PR from the command line:

```bash
npx tsx --env-file=.env src/review.ts https://github.com/OWNER/REPO/pull/1          # print only
npx tsx --env-file=.env src/review.ts https://github.com/OWNER/REPO/pull/1 --post   # also comment on the PR
```

Run the evals:

```bash
npx tsx --env-file=.env src/eval.ts --runs 3
```

### Use the MCP server from Claude Code

```bash
claude mcp add safereview -e GITHUB_TOKEN=your_token -- npx tsx /path/to/safereview/src/mcp-server.ts
```

### Use it from Cursor

`.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "safereview": {
      "command": "npx",
      "args": ["tsx", "/path/to/safereview/src/mcp-server.ts"],
      "env": { "GITHUB_TOKEN": "your_token" }
    }
  }
}
```

### GitHub Action

Add `ANTHROPIC_API_KEY` as a repository secret. The workflow uses the built-in `GITHUB_TOKEN`.
Set `SAFEREVIEW_MODEL` to try a different Claude model.

## Project layout

```
src/redact.ts        secret/PHI redaction, injection pre-scan, path blocklist
src/github.ts        read-only GitHub client (plus the one comment-posting call used by the CLI)
src/prompts.ts       system prompt and untrusted-content wrapper
src/agent.ts         review agent loop and markdown output
src/review.ts        CLI / GitHub Action entry point
src/mcp-server.ts    read-only MCP server
src/eval.ts          eval runner and scorer
evals/cases/         PR test cases with expected findings
```

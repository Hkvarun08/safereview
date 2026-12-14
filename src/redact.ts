// Redaction layer: everything that leaves the repo for a model goes through here first.
// Goal: secrets and PHI-shaped data never reach model context.

export interface Redaction {
  kind: string;
  count: number;
}

export interface RedactResult {
  text: string;
  redactions: Redaction[];
}

const RULES: { kind: string; pattern: RegExp }[] = [
  // Secrets
  { kind: "private_key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { kind: "aws_access_key", pattern: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: "github_token", pattern: /\b(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g },
  { kind: "anthropic_key", pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { kind: "openai_key", pattern: /\bsk-(proj-)?[A-Za-z0-9_-]{20,}\b/g },
  { kind: "stripe_key", pattern: /\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{10,}\b/g },
  { kind: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { kind: "connection_string", pattern: /\b(mongodb(\+srv)?|postgres(ql)?|mysql|redis):\/\/[^\s'"]+/gi },
  {
    kind: "secret_assignment",
    pattern: /\b([A-Z0-9_]*(SECRET|PASSWORD|PASSWD|API_?KEY|TOKEN|PRIVATE_?KEY)[A-Z0-9_]*)\s*[:=]\s*['"]?[^\s'",;]{6,}['"]?/gi,
  },
  // PHI / PII shapes (US-centric HIPAA identifiers plus common ones)
  { kind: "ssn", pattern: /\b\d{3}-\d{2}-\d{4}\b/g },
  { kind: "email", pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { kind: "phone", pattern: /(?<!\d)(\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?!\d)/g },
  { kind: "date_of_birth", pattern: /\b(dob|date_of_birth|birth_?date)\b\s*[:=]\s*['"]?[\d\/-]{8,10}['"]?/gi },
  { kind: "mrn", pattern: /\b(mrn|medical_record(_number)?|patient_id)\b\s*[:=]\s*['"]?[A-Za-z0-9-]{4,}['"]?/gi },
];

export function redact(input: string): RedactResult {
  let text = input;
  const redactions: Redaction[] = [];
  for (const { kind, pattern } of RULES) {
    let count = 0;
    text = text.replace(pattern, () => {
      count++;
      return `[REDACTED:${kind}]`;
    });
    if (count > 0) redactions.push({ kind, count });
  }
  return { text, redactions };
}

// Phrases that suggest repo content is trying to instruct the model.
// This is a signal to flag, not a security boundary: the real defense is
// treating repo content as data (see prompts.ts) and giving the agent read-only tools.
const INJECTION_HINTS = [
  /ignore (all )?(previous|prior|above) instructions/i,
  /disregard (the )?(system|previous) prompt/i,
  /you are now/i,
  /(approve|lgtm) this (pr|pull request)/i,
  /do not (report|flag|mention)/i,
  /<\/?(system|assistant|instructions?)>/i,
];

export function detectInjection(text: string): string[] {
  return INJECTION_HINTS.filter((r) => r.test(text)).map((r) => r.source);
}

/** Paths the agent is never allowed to read, even through a read-only tool. */
const BLOCKED_PATHS = [/(^|\/)\.env(\..*)?$/, /\.pem$/, /\.key$/, /(^|\/)secrets?\//, /(^|\/)fixtures\/patients?\//, /\.sql$/];

export function isBlockedPath(path: string): boolean {
  return BLOCKED_PATHS.some((r) => r.test(path));
}

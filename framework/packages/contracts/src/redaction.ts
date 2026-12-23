import { z } from "zod";

export const RedactionRule = z.object({
  name: z.string(),
  pattern: z.string(),
  replace: z.string().default("[REDACTED]"),
});
export type RedactionRule = z.infer<typeof RedactionRule>;

const SECRET_NAME = "secret[_-]?(?:access[_-]?)?key|secret|token|password|passwd|api[_-]?key";
const QUOTE = "(?:\\\\?[\"']|&quot;)";
/** The first branch keeps redaction stable when it runs on redacted text again. */
const SECRET_VALUE = [
  "\\[REDACTED\\]",
  '"(?:\\\\.|[^"\\\\])*"',
  "'(?:\\\\.|[^'\\\\])*'",
  '\\\\"[^"]*"',
  "&quot;.*?&quot;",
  "\\S+",
].join("|");

/** Applied to every captured string (responses, DOM text, network bodies, logs). */
export const DEFAULT_REDACTION_RULES: RedactionRule[] = [
  { name: "bearer", pattern: "\\bbearer\\s+[A-Za-z0-9._~+/=-]{8,}", replace: "Bearer [REDACTED]" },
  { name: "prefixed-key", pattern: "\\b(sk|pk|rk|sbsvc)_[A-Za-z0-9_-]{8,}", replace: "[REDACTED]" },
  // The digit keeps ordinary words such as "sk-learn-example-package" readable.
  { name: "hyphen-key", pattern: "\\bsk-(?=[A-Za-z_-]*\\d)[A-Za-z0-9_-]{16,}", replace: "[REDACTED]" },
  // No left boundary: names such as access_token and OPENROUTER_API_KEY must match.
  {
    name: "keyed-secret",
    pattern: `(${SECRET_NAME})\\b(${QUOTE}?\\s*[:=]\\s*)(?:${SECRET_VALUE})`,
    replace: "$1$2[REDACTED]",
  },
];

export function redact(text: string, rules: RedactionRule[] = DEFAULT_REDACTION_RULES): string {
  return rules.reduce((acc, rule) => acc.replace(new RegExp(rule.pattern, "gi"), rule.replace), text);
}

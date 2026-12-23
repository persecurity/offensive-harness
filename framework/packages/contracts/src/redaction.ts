import { z } from "zod";

export const RedactionRule = z.object({
  name: z.string(),
  pattern: z.string(),
  replace: z.string().default("[REDACTED]"),
});
export type RedactionRule = z.infer<typeof RedactionRule>;

/** Applied to every captured string (responses, DOM text, network bodies, logs). */
export const DEFAULT_REDACTION_RULES: RedactionRule[] = [
  { name: "bearer", pattern: "\\bbearer\\s+[A-Za-z0-9._~+/=-]{8,}", replace: "Bearer [REDACTED]" },
  { name: "prefixed-key", pattern: "\\b(sk|pk|rk|sbsvc)_[A-Za-z0-9_-]{8,}", replace: "[REDACTED]" },
  { name: "keyed-secret", pattern: "\\b(secret|token|password|passwd|api[_-]?key)\\b\\s*[:=]\\s*\\S+", replace: "$1=[REDACTED]" },
];

export function redact(text: string, rules: RedactionRule[] = DEFAULT_REDACTION_RULES): string {
  return rules.reduce((acc, rule) => acc.replace(new RegExp(rule.pattern, "gi"), rule.replace), text);
}

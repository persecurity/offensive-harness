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
  // The limit keeps a long "sk-sk-sk-" text fast.
  { name: "hyphen-key", pattern: "\\bsk-(?=[A-Za-z_-]{0,128}\\d)[A-Za-z0-9_-]{16,}", replace: "[REDACTED]" },
  { name: "github-token", pattern: "\\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})", replace: "[REDACTED]" },
  { name: "aws-key-id", pattern: "\\b(?:AKIA|ASIA)[A-Z0-9]{16}\\b", replace: "[REDACTED]" },
  { name: "xai-key", pattern: "\\bxai-[A-Za-z0-9]{20,}", replace: "[REDACTED]" },
  // The lookbehind starts one scan per token, so a long text stays fast.
  {
    name: "jwt",
    pattern: "(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]*",
    replace: "[REDACTED]",
  },
  // A text can lose its end marker. Then the rest of the text can be the key.
  {
    name: "private-key",
    pattern:
      "-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----[\\s\\S]*?(?:-----END [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----|$)",
    replace: "[REDACTED]",
  },
  {
    name: "basic-auth",
    pattern: `(authorization${QUOTE}?\\s*[:=]\\s*${QUOTE}?basic\\s+)[A-Za-z0-9+/=_-]+`,
    replace: "$1[REDACTED]",
  },
  // The name=value form keeps ordinary text such as "cookie: chocolate" readable.
  {
    name: "cookie",
    pattern: `(cookie${QUOTE}?\\s*:\\s*\\[?${QUOTE}?)[^\\s"'=;:,<]+="?[^\\r\\n"'<]*`,
    replace: "$1[REDACTED]",
  },
  {
    name: "url-password",
    pattern: "(\\b[a-z][a-z0-9+.-]{0,30}://[^\\s/:@\"'<>?#]*:)[^\\s/@\"'<>?#]+@",
    replace: "$1[REDACTED]@",
  },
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

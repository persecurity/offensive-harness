import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "schemas/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { rules: { "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_" }] } },
  {
    // The sample SUT ships browser-side JavaScript; give it browser globals.
    files: ["examples/**/app/**/*.js"],
    languageOptions: {
      globals: { document: "readonly", window: "readonly", setTimeout: "readonly", Event: "readonly" },
    },
  },
);

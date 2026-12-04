// ESLint for the web app: typescript-eslint's recommended rules and the rules of hooks. Formatting is
// Prettier's (.prettierrc.json, `npm run format`), not ESLint's. `npm run lint` runs tsc first, then this.
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "dist-mock", "node_modules", "public"] },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      // a dependency left out on purpose says why, on an eslint-disable line
      "react-hooks/exhaustive-deps": "warn",
      // `_` marks a value kept for its place (a destructured discard, an unused parameter)
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_" }],
    },
  },
);

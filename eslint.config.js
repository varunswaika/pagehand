import js from "@eslint/js"
import globals from "globals"
import tseslint from "typescript-eslint"

export default tseslint.config(
  { ignores: ["dist", "node_modules"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,js}"],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      // Page scripts and vault JSON come back untyped.
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
)

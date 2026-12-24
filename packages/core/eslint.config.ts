import js from "@eslint/js"
import prettier from "eslint-config-prettier/flat"
import reactHooks from "eslint-plugin-react-hooks"
import { defineConfig, globalIgnores } from "eslint/config"
import globals from "globals"
import tseslint from "typescript-eslint"
// The workspace's own plugin, from its sources (no build needed, no dependency cycle).
import reactRuntime from "../lint/src/eslint.ts"

// The tests, which Vitest runs in Node (the DOM's in jsdom), and their setup.
const TESTS = ["src/**/*.test.{ts,tsx}", "src/test/**"]

// What Node runs: the tests, the configs and the generate step.
const NODE = [...TESTS, "*.config.ts", "scripts/**"]

export default defineConfig([
  // docs/: the VitePress site, built by the root's docs:build and in no tsconfig.
  globalIgnores(["dist", "coverage", ".generated", "docs"]),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      // ReadonlyArray<A>, as Effect writes it.
      "@typescript-eslint/array-type": ["error", { default: "generic" }],
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
      // An empty interface extending one type: a name of its own for that type, which TypeScript
      // keeps apart from the type it names (testing.ts' ProvidersLayer).
      "@typescript-eslint/no-empty-object-type": [
        "error",
        { allowInterfaces: "with-single-extends" },
      ],
      "@typescript-eslint/no-unsafe-type-assertion": "error",
    },
  },
  {
    // The package's API, published as its build: every exported function says its types.
    files: ["src/**/*.{ts,tsx}"],
    ignores: TESTS,
    rules: { "@typescript-eslint/explicit-module-boundary-types": "error" },
  },
  reactHooks.configs.flat["recommended-latest"],
  // The package's own composition rules, applied to itself.
  reactRuntime.configs.recommended,
  {
    files: ["src/**"],
    ignores: NODE,
    languageOptions: { globals: globals.browser },
  },
  {
    files: NODE,
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  prettier,
])

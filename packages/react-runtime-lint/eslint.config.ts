import * as lint from "@react-runtime/common-eslint-config"
import { defineConfig, globalIgnores } from "eslint/config"

const TESTS = ["src/**/*.test.ts", "src/test/**"]

export const layers = defineConfig([
  globalIgnores(["dist", "coverage"]),
  lint.strict,
  lint.javascript(),
  lint.typescript(import.meta.dirname),
  {
    // The package's API, published as its build: every exported function says its types.
    files: ["src/**/*.{ts,tsx}"],
    ignores: TESTS,
    rules: { "@typescript-eslint/explicit-module-boundary-types": "error" },
  },
  lint.imports(import.meta.dirname),
  lint.node(),
  { settings: { n: { version: ">=26.13" } } },
  lint.tests(),
  {
    // Findings older than the shared rules, in rules Oxlint runs, which keeps no suppressions file:
    // remove a rule here once its files are fixed.
    files: [
      "src/eslint/{stamps,worker}.ts",
      "src/host/{backend,backend.test,judging}.ts",
      "src/rules/providedAbove.ts",
      "src/test/languageServer.ts",
    ],
    rules: {
      "@typescript-eslint/promise-function-async": "off",
      "@typescript-eslint/strict-void-return": "off",
      "no-await-in-loop": "off",
      "unicorn/consistent-existence-index-check": "off",
      "unicorn/no-await-expression-member": "off",
      "unicorn/no-useless-spread": "off",
    },
  },
  lint.json(),
  lint.prettier,
])

// Oxlint runs the rules it implements (oxlint.config.ts, from these layers); ESLint the rest.
export default await lint.withoutOxlintRules(layers)

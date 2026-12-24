import { defineConfig } from "eslint/config"
import * as lint from "@react-runtime/common-eslint-config"

// TypeScript that Node runs: the MCP protocol and its HTTP endpoint the extensions bundle, with
// node:test's tests.
export const layers = defineConfig([
  lint.strict,
  lint.javascript(),
  lint.typescript(import.meta.dirname),
  lint.imports(import.meta.dirname),
  lint.node(),
  lint.nodeTests(),
  lint.json(),
  lint.prettier,
])

// Oxlint runs the rules it implements (oxlint.config.ts, from these layers); ESLint the rest.
export default await lint.withoutOxlintRules(layers)

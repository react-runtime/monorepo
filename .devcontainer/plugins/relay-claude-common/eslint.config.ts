import { defineConfig } from "eslint/config"
import * as lint from "@react-runtime/common-eslint-config"

// TypeScript that Node runs: the relay Claude Code starts in front of TypeScript 7, with its
// node:test tests, as common-mcp's. The end-to-end check's fixture is the file Claude
// Code edits there (.devcontainer/scripts/check-claude-lsp.sh), not code of the package.
export const layers = defineConfig([
  // The bundle (dist/relay.mjs, rolldown.config.ts), built, not written.
  { ignores: ["e2e/fixture/**", "dist/"] },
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

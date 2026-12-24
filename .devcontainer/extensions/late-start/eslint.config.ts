import { defineConfig } from "eslint/config"
import * as lint from "@react-runtime/common-eslint-config"

// A local VS Code extension's config, the workspace's: TypeScript that Node runs, VS Code's own
// Node 24 for the extension (package.json's engines), its tests node:test's.
export const layers = defineConfig(lint.vscodeExtension(import.meta.dirname))

// Oxlint runs the rules it implements (oxlint.config.ts, from these layers); ESLint the rest.
export default await lint.withoutOxlintRules(layers)

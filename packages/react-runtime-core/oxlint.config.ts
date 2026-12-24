// Oxlint's share of the package's ESLint layers (@react-runtime/common-eslint-config): every rule it
// implements with ESLint's findings, type-aware ones on tsgolint; ESLint runs the rest. Converted
// only when what it is made of changed and kept in node_modules/.cache/oxlint.json (cachedOxlint),
// so the editor's Oxc server and each lint run read it without loading ESLint's layers.
import { cachedOxlint } from "@react-runtime/common-eslint-config/oxlint-run"

export default await cachedOxlint(import.meta.dirname)

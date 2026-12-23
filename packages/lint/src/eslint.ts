// @react-runtime/lint/eslint: the opt-in ESLint plugin. The default export is the flat-config
// plugin (register it as `react-runtime`, its rules `react-runtime/<rule>`), with
// `configs.recommended`, the same block `composition()` returns unset: the three rules reading no
// types on, on ESLint's syntax trees; the rules reading types off. Turned on, those are answered by
// the bridge, which judges each file on TypeScript 7 in a worker thread (a fresh server unset;
// `settings["react-runtime"]` names another). `fingerprint` keeps ESLint's cache honest about
// other files. Its peers: eslint, @typescript-eslint/utils and typescript (for service-name), and
// the root entry's.
import type { ESLint } from "eslint"
import { composition, plugin } from "./eslint/rules/plugin.ts"

export { BRIDGED_RULES, fingerprint } from "./eslint/bridge.ts"
export { SETTINGS } from "./eslint/protocol.ts"
export { compositionOrderRule } from "./eslint/rules/compositionOrder.ts"
export { noPlainAtomsRule } from "./eslint/rules/noPlainAtoms.ts"
export { composition, plugin, type CompositionOptions } from "./eslint/rules/plugin.ts"
export { serviceNameRule } from "./eslint/rules/serviceName.ts"

/** The plugin, with its recommended config. */
const eslintPlugin: ESLint.Plugin & {
  readonly configs: { readonly recommended: ReturnType<typeof composition> }
} = Object.freeze({
  ...plugin,
  configs: Object.freeze({ recommended: composition() }),
})

export default eslintPlugin

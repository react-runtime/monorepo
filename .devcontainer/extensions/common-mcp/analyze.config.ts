// The rules on TypeScript 7 this package is judged by: the rule sets the host in
// @react-runtime/common-eslint-config's analysis runs on it, in its lint (workspace-analyze), the editor
// (eslint-link) and Claude Code's relay. The lint config's generic rules (no-restricted-paths,
// immutable-data), with what its eslint.config.ts gives the imports and typescript layers.
import { generic } from "@react-runtime/common-eslint-config/rules"

/** Its rule sets. */
const ruleSets = Object.freeze([generic(import.meta.dirname)])

export default ruleSets

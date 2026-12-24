// The rule sets workspace-analyze runs on this package (its lint), on TypeScript 7: the shared lint
// config's generic rules (no-restricted-paths, immutable-data).
import { generic } from "@react-runtime/common-eslint-config/rules"

/** Its rule sets. */
const ruleSets = Object.freeze([generic(import.meta.dirname)])

export default ruleSets

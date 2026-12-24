// The repository's root Oxlint config: VS Code's Oxc extension lints the whole workspace from
// here, each package's oxlint.config.ts nested below it, and Oxlint takes a run's options
// (type-aware, a warning or an unused directive failing it, ESLint's directives ignored) from the
// root config alone, refusing a nested config that holds one. So they are here, and no rule: a
// file in no package is linted by none, as ESLint lints none. A package's own lint runs Oxlint
// from its folder, where its config is the root and holds the same options
// (@react-runtime/common-eslint-config's oxlint()).
import { oxlintRoot } from "@react-runtime/common-eslint-config/oxlint-run"

export default oxlintRoot()

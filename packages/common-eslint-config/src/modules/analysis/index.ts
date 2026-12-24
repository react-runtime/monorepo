// Rules on TypeScript 7: the host judging a project of TypeScript 7's API, the program the editor's language server holds
// (the eslint-link extension, Claude Code's relay: `connect`) or a session of the command line's
// (workspace-analyze, bin/analyze.ts), by the rule sets a package names in its analyze.config.ts:
// the lint config's generic ones (modules/rules/) among them.
export { CONFIG_FILE, ruleSetsOf } from "./config.ts"
export { DIRECTIVE, FILE_DIRECTIVE, UNUSED_DIRECTIVE } from "./directives.ts"
export { relativeTo, ruleParts, type Finding } from "./finding.ts"
export { judging, type Judging, type JudgingOptions } from "./judging.ts"
export { FIELD } from "./off.ts"
export {
  isRuleSet,
  trees,
  type RuleFinding,
  type RuleSet,
  type RuleSetAnalysis,
  type RuleSetOptions,
  type Trees,
} from "./ruleSet.ts"
export { connect, packageOf, type Session, type SessionOptions } from "./session.ts"
export {
  applied,
  pruned,
  suppressing,
  suppressionsOf,
  SUPPRESSIONS_FILE,
  written,
  type Applied,
  type Suppressions,
} from "./suppressions.ts"

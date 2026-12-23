// The composition's rules on TypeScript 7: judged over a project of TypeScript 7's API, every rule
// reading the drawn tree. `analysis` judges one project; the host (src/host) names the findings
// in full, turns off what a package turns off for some files and applies the directives.
export { analysis, rules, type Analysis, type AnalysisOptions } from "./analysis.ts"
export type { Finding } from "./finding.ts"
export {
  FIELD,
  packageOptions,
  type AtomOptions,
  type OffOptions,
  type PackageOptions,
} from "./packageOptions.ts"
export { trees, type Trees } from "./tree.ts"

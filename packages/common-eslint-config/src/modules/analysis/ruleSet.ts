// A rule set the host runs: a package's analyze.config.ts names its own (config.ts), the lint
// config's generic ones among them. A rule set judges a project of TypeScript 7's API and
// gives its findings as they are, each rule by its own name; the host names them in full, turns
// off what a package turns off for some files and applies the files' directives (judging.ts).
// The shape is the host's: a rule set imports nothing of it (a shared package imports none), it
// only has to fit it.
import type { SourceFile } from "@typescript/native/ast"
import type { Project } from "@typescript/native/async"
import { MutableHashMap } from "effect"

/** The files' syntax trees, by file name, kept by the host across snapshots. */
export type Trees = MutableHashMap.MutableHashMap<string, SourceFile>

/** A new, empty keeping of syntax trees. */
export const trees = (): Trees => MutableHashMap.empty()

/** A finding as a rule set gives it: its rule by the rule's own name, without the set's. */
export interface RuleFinding {
  readonly rule: string
  readonly fileName: string
  readonly start: { readonly line: number; readonly character: number }
  readonly end: { readonly line: number; readonly character: number }
  readonly message: string
  readonly severity?: "information"
}

/** What a rule set reads as it judges a project. */
export interface RuleSetOptions {
  /** The folder of the package the project is in: paths in messages are written from it. */
  readonly cwd: string
  /** The syntax trees the host keeps for the project, across snapshots. */
  readonly trees: Trees
  /** Whether the information rules judge too: the editor's alone. */
  readonly info: boolean
}

/** One snapshot's judging of a project by a rule set. */
export interface RuleSetAnalysis {
  /** The findings of one file, its walk asked lazily: the editor's, for the file shown. */
  readonly findingsIn: (fileName: string) => Promise<ReadonlyArray<RuleFinding>>
  /** The findings of every file `keep` keeps: the command line's. */
  readonly findings: (keep: (fileName: string) => boolean) => Promise<ReadonlyArray<RuleFinding>>
}

/** A rule set: the prefix its rules are named by, and its judging of a project. */
export interface RuleSet {
  /** Its rules' prefix, as ESLint names a plugin's: `workspace`. */
  readonly name: string
  readonly analysis: (project: Project, options: RuleSetOptions) => Promise<RuleSetAnalysis>
}

/** Whether `value` reads as a rule set: a name and a judging. */
export const isRuleSet = (value: unknown): value is RuleSet =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "name") === "string" &&
  typeof Reflect.get(value, "analysis") === "function"

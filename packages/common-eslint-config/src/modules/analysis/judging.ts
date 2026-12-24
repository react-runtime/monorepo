// A project's judging by a package's rule sets: each set's findings named in full (`<set>/<rule>`), the rules the package turns
// off for a file left out (off.ts), then the file's directives applied (directives.ts), a
// directive silencing nothing reported, for every rule set alike.
import type { SourceFile } from "@typescript/native/ast"
import type { Project } from "@typescript/native/async"
import { MutableHashMap, Option } from "effect"
import { silenced } from "./directives.ts"
import type { Finding } from "./finding.ts"
import { offFor } from "./off.ts"
import type { RuleFinding, RuleSet, Trees } from "./ruleSet.ts"

/** One snapshot's judging of a project. */
export interface Judging {
  /** The findings of one file, its walk asked lazily: the editor's, for the file shown. */
  readonly findingsIn: (fileName: string) => Promise<ReadonlyArray<Finding>>
  /** The findings of every file `keep` keeps: the command line's. */
  readonly findings: (keep: (fileName: string) => boolean) => Promise<ReadonlyArray<Finding>>
}

/** What a judging reads: the package's folder, the trees kept, and whether information is shown. */
export interface JudgingOptions {
  readonly cwd: string
  readonly trees: Trees
  /** Whether the information rules judge too: the editor's alone. */
  readonly info: boolean
}

/** `found`, a rule set's findings, each rule named by the set's name and its own. */
const named = (set: RuleSet, found: ReadonlyArray<RuleFinding>): ReadonlyArray<Finding> =>
  found.map((finding) => ({ ...finding, rule: `${set.name}/${finding.rule}` }))

/** The judging of `project` by `sets` as its snapshot holds it. */
export const judging = async (
  project: Project,
  sets: ReadonlyArray<RuleSet>,
  options: JudgingOptions,
): Promise<Judging> => {
  const analyses = await Promise.all(
    sets.map(async (set) => ({ set, judged: await set.analysis(project, options) })),
  )
  const off = offFor(options.cwd)
  /** A file's syntax tree: the one kept, else the program's, kept from then on. */
  const sourceOf = async (fileName: string): Promise<SourceFile | undefined> => {
    const kept = Option.getOrUndefined(MutableHashMap.get(options.trees, fileName))
    if (kept !== undefined) return kept
    const read = await project.program.getSourceFile(fileName)
    if (read !== undefined) MutableHashMap.set(options.trees, fileName, read)
    return read
  }
  /** `file`'s findings, the rules off for it left out and its directives applied. */
  const settled = (file: SourceFile, found: ReadonlyArray<Finding>): ReadonlyArray<Finding> => {
    const turnedOff = off(file.fileName)
    return silenced(
      file,
      found.filter((finding) => !turnedOff.has(finding.rule)),
    )
  }
  return {
    findingsIn: async (fileName) => {
      const found = await Promise.all(
        analyses.map(async ({ set, judged }) => named(set, await judged.findingsIn(fileName))),
      )
      const file = await sourceOf(fileName)
      return file === undefined ? [] : settled(file, found.flat())
    },
    findings: async (keep) => {
      const bySet = await Promise.all(
        analyses.map(async ({ set, judged }) => named(set, await judged.findings(keep))),
      )
      const byFile = Map.groupBy(bySet.flat(), (finding) => finding.fileName)
      // Every file kept, those without findings too: a directive silencing nothing is reported.
      const all = await project.program.getSourceFileNames()
      const names = all.filter(keep)
      const settledAll = await Promise.all(
        names.map(async (name) => {
          const file = await sourceOf(name)
          return file === undefined ? [] : settled(file, byFile.get(name) ?? [])
        }),
      )
      return settledAll.flat()
    },
  }
}

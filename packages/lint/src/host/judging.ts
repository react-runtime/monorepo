// A project's judging by the rules on TypeScript 7 (src/rules), as the host gives it: each finding
// named in full (`react-runtime/<rule>`), the rules the package turns off for a file left out
// (off.ts), then the file's directives applied (directives.ts), a directive silencing nothing
// reported. The files' syntax trees are kept per project across snapshots (a file read through
// another project's options is another file to the server), dropped once the host sees a file
// change.
import fs from "node:fs"
import path from "node:path"
import type { SourceFile } from "@typescript/native/ast"
import type { Project, Snapshot } from "@typescript/native/async"
import { MutableHashMap, Option } from "effect"
import { analysis } from "../rules/analysis.ts"
import type { Finding } from "../rules/finding.ts"
import { packageOptions, type PackageOptions } from "../rules/packageOptions.ts"
import { trees, type Trees } from "../rules/tree.ts"
import { silenced } from "./directives.ts"
import { offFor } from "./off.ts"

/** The prefix the rules are named by in full. */
export const RULE_SET = "react-runtime"

/** The folder of the package holding `folder`: messages name files from it. */
export const packageOf = (folder: string): string =>
  fs.existsSync(path.join(folder, "package.json")) || path.dirname(folder) === folder
    ? folder
    : packageOf(path.dirname(folder))

/**
 * Whether a file is the package's own source: inside it, none of its outputs or dependencies (the
 * file's path as TypeScript gives it, with forward slashes).
 */
export const ownFileOf = (cwd: string): ((fileName: string) => boolean) => {
  const base = `${cwd.replaceAll("\\", "/").replace(/\/$/u, "")}/`
  return (fileName) =>
    fileName.startsWith(base) &&
    !/(?:^|\/)(?:node_modules|dist|\.generated|coverage)\//u.test(fileName.slice(base.length))
}

/** One snapshot's judging of a project. */
export interface Judging {
  /** A file's syntax tree as the snapshot holds it (kept), none when its program has none. */
  readonly sourceOf: (fileName: string) => Promise<SourceFile | undefined>
  /** The findings of one file, its walk asked lazily: an editor's, for the file shown. */
  readonly findingsIn: (fileName: string) => Promise<ReadonlyArray<Finding>>
  /** The findings of every file `keep` keeps, those without findings judged too: the command line's. */
  readonly findings: (keep: (fileName: string) => boolean) => Promise<ReadonlyArray<Finding>>
}

/** What a judging reads. */
export interface JudgingOptions {
  /** The package's folder: paths in messages are written from it, its options read there. */
  readonly cwd: string
  readonly trees: Trees
  /** The package's options; its package.json's field unset. */
  readonly options: PackageOptions
  /** Whether the directives apply (`react-runtime-lint-disable-next-line`). */
  readonly directives: boolean
  /** Whether the information rules (atom-service-chain-info) judge too. */
  readonly info: boolean
}

/** A finding named in full. */
const named = (finding: Finding): Finding => ({ ...finding, rule: `${RULE_SET}/${finding.rule}` })

/** The judging of `project` as its snapshot holds it. */
export const judging = async (project: Project, options: JudgingOptions): Promise<Judging> => {
  const judged = await analysis(project, {
    cwd: options.cwd,
    trees: options.trees,
    info: options.info,
    ...(options.options.atoms !== undefined && { atoms: options.options.atoms }),
    ...(options.options.singletons !== undefined && { singletons: options.options.singletons }),
  })
  const off = offFor(options.cwd, options.options.off ?? [])
  const sourceOf = async (fileName: string): Promise<SourceFile | undefined> => {
    const kept = Option.getOrUndefined(MutableHashMap.get(options.trees, fileName))
    if (kept !== undefined) return kept
    const read = await project.program.getSourceFile(fileName)
    if (read !== undefined) MutableHashMap.set(options.trees, fileName, read)
    return read
  }
  /** `fileName`'s findings, the rules off for it left out and its directives applied. */
  const settled = async (
    fileName: string,
    found: ReadonlyArray<Finding>,
  ): Promise<ReadonlyArray<Finding>> => {
    const turnedOff = off(fileName)
    const on = found.filter((finding) => !turnedOff.has(finding.rule))
    if (!options.directives) return on
    const file = await sourceOf(fileName)
    return file === undefined ? on : silenced(file, on)
  }
  return {
    sourceOf,
    findingsIn: async (fileName) =>
      settled(fileName, (await judged.findingsIn(fileName)).map(named)),
    findings: async (keep) => {
      const byFile = Map.groupBy((await judged.findings(keep)).map(named), (one) => one.fileName)
      // Every file kept, those without findings too: a directive silencing nothing is reported.
      const names = (await project.program.getSourceFileNames()).filter(keep)
      const all = await Promise.all(
        names.map(async (name) => settled(name, byFile.get(name) ?? [])),
      )
      return all.flat()
    },
  }
}

/**
 * The judgings of a host across snapshots: one per snapshot and project, the trees kept per
 * project.
 */
export interface Judgings {
  readonly of: (snapshot: Snapshot, project: Project, cwd: string) => Promise<Judging>
  /** Drops the kept trees of files that changed. */
  readonly forget: (fileNames: ReadonlyArray<string>) => void
}

/** What every judging of a host reads, besides its package's folder. */
export interface JudgingsOptions {
  /** The options every package is judged with; each package's own field unset. */
  readonly options?: PackageOptions | undefined
  readonly directives: boolean
  readonly info: boolean
}

/** A host's judgings. */
export const judgings = (options: JudgingsOptions): Judgings => {
  const keptBy = new Map<string, Trees>()
  const made = new Map<string, Promise<Judging>>()
  return {
    of: async (snapshot, project, cwd) => {
      const key = `${String(snapshot.id)}:${project.id}`
      const found = made.get(key)
      if (found !== undefined) return found
      // A new snapshot: the last one's judgings go.
      for (const old of made.keys())
        if (!old.startsWith(`${String(snapshot.id)}:`)) made.delete(old)
      const kept = keptBy.get(project.id) ?? trees()
      keptBy.set(project.id, kept)
      const making = judging(project, {
        cwd,
        trees: kept,
        options: options.options ?? packageOptions(cwd),
        directives: options.directives,
        info: options.info,
      })
      made.set(key, making)
      return making
    },
    forget: (fileNames) => {
      for (const kept of keptBy.values())
        for (const name of fileNames) MutableHashMap.remove(kept, name)
    },
  }
}

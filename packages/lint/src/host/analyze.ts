// analyze(): the rules on TypeScript 7 over the packages holding the given files, as the command
// line runs them (bin/react-runtime-lint.ts). Each package's projects (its tsconfig.json's
// `references`, or itself) are opened in one snapshot of one backend (backend.ts), every own file
// of the targets judged, the findings named in full, the rules the package turns off left out and
// the directives applied. Bulk suppressions are the command line's.
import fs from "node:fs"
import path from "node:path"
import type { API } from "@typescript/native/async"
import type { Finding } from "../rules/finding.ts"
import type { PackageOptions } from "../rules/packageOptions.ts"
import { connection, type BackendOptions } from "./backend.ts"
import { judgings, ownFileOf, packageOf } from "./judging.ts"

/** What analyze() judges, how, and on which backend (a fresh server unset). */
export interface AnalyzeOptions extends BackendOptions {
  /**
   * The files and folders to judge, from `cwd`: a package's folder judges all its own files, any
   * other folder those under it. The package holding `cwd` unset.
   */
  readonly files?: ReadonlyArray<string> | undefined
  /** The folder `files` are read from; the process's unset. */
  readonly cwd?: string | undefined
  /** The options every package is judged with; each package's `react-runtime-lint` field unset. */
  readonly options?: PackageOptions | undefined
  /** Whether the `react-runtime-lint-disable` directives apply; true unset. */
  readonly directives?: boolean | undefined
  /** Whether the information rule (atom-service-chain-info) judges too; false unset. */
  readonly info?: boolean | undefined
}

/** A package judged: its folder, and every file of it judged, those without findings too. */
export interface JudgedPackage {
  readonly folder: string
  readonly files: ReadonlyArray<string>
}

/** What analyze() found. */
export interface Analyzed {
  /** The findings, their rules named in full, in order of file, line and column. */
  readonly findings: ReadonlyArray<Finding>
  readonly packages: ReadonlyArray<JudgedPackage>
}

/** The paths a read tsconfig.json's `references` name, none when it names none. */
const referencesOf = (read: unknown): ReadonlyArray<string> =>
  typeof read === "object" &&
  read !== null &&
  "references" in read &&
  Array.isArray(read.references)
    ? read.references
        .filter(
          (reference: unknown): reference is { readonly path: string } =>
            typeof reference === "object" &&
            reference !== null &&
            "path" in reference &&
            typeof reference.path === "string",
        )
        .map((reference) => reference.path)
    : []

/** The projects a tsconfig.json stands for: its references' projects, or itself with none. */
export const projectsOf = async (
  api: API<boolean>,
  config: string,
): Promise<ReadonlyArray<string>> => {
  const { config: read } = await api.readConfigFile(config)
  const references = referencesOf(read)
  if (references.length === 0) return [config]
  const nested = await Promise.all(
    references.map(async (reference) => {
      const target = path.resolve(path.dirname(config), reference)
      return projectsOf(api, target.endsWith(".json") ? target : path.join(target, "tsconfig.json"))
    }),
  )
  return nested.flat()
}

/** A path with forward slashes, as TypeScript gives a file's. */
const slashed = (file: string): string => file.replaceAll("\\", "/")

/** A package to judge: its folder, and which of its own files. */
interface Target {
  readonly folder: string
  readonly keep: (fileName: string) => boolean
}

/** The packages holding `files` (from `cwd`), each with the files of it to judge. */
const targetsOf = (cwd: string, files: ReadonlyArray<string>): ReadonlyArray<Target> => {
  const byPackage = new Map<string, Array<string>>()
  for (const given of files.length === 0 ? [packageOf(cwd)] : files) {
    const target = path.resolve(cwd, given)
    if (!fs.existsSync(target)) throw new Error(`${given}: no such file or folder`)
    const folder = packageOf(fs.statSync(target).isDirectory() ? target : path.dirname(target))
    byPackage.set(folder, [...(byPackage.get(folder) ?? []), slashed(target)])
  }
  return [...byPackage].map(([folder, targets]) => {
    const own = ownFileOf(folder)
    const whole = targets.includes(slashed(folder))
    return {
      folder,
      keep: (fileName) =>
        own(fileName) &&
        (whole ||
          targets.some((target) => fileName === target || fileName.startsWith(`${target}/`))),
    }
  })
}

/** A finding's place and words, the same in two projects holding its file. */
const keyOf = (finding: Finding): string =>
  `${finding.fileName}:${String(finding.start.line)}:${String(finding.start.character)}:${finding.rule}:${finding.message}`

/**
 * The findings of the rules on TypeScript 7 in `files`, every package holding them opened in one
 * snapshot of the backend `options` chooses (a fresh server unset).
 */
export const analyze = async (options: AnalyzeOptions = {}): Promise<Analyzed> => {
  const cwd = path.resolve(options.cwd ?? process.cwd())
  const targets = targetsOf(cwd, options.files ?? [])
  const open = await connection(targets[0]?.folder ?? cwd, options)
  try {
    const configsBy = await Promise.all(
      targets.map(async (target) => {
        const config = path.join(target.folder, "tsconfig.json")
        if (!fs.existsSync(config)) throw new Error(`${target.folder}: no tsconfig.json`)
        return { target, configs: await projectsOf(open.api, config) }
      }),
    )
    const snapshot = await open.snapshot([...new Set(configsBy.flatMap(({ configs }) => configs))])
    const hosts = judgings({
      options: options.options,
      directives: options.directives ?? true,
      info: options.info ?? false,
    })
    const judged = await Promise.all(
      configsBy.map(async ({ target, configs }) => {
        const byProject = await Promise.all(
          configs.map(async (config) => {
            const project = snapshot.getConfiguredProject(config)
            if (project === undefined) throw new Error(`${config} was not opened`)
            const judgingNow = await hosts.of(snapshot, project, target.folder)
            const names = await project.program.getSourceFileNames()
            return {
              files: names.filter(target.keep),
              found: await judgingNow.findings(target.keep),
            }
          }),
        )
        return {
          folder: target.folder,
          files: [...new Set(byProject.flatMap(({ files }) => files))],
          found: byProject.flatMap(({ found }) => found),
        }
      }),
    )
    // A file two projects hold is judged by each: its findings said once.
    const unique = new Map(
      judged.flatMap(({ found }) => found).map((finding) => [keyOf(finding), finding] as const),
    )
    const findings = [...unique.values()].toSorted(
      (left, right) =>
        left.fileName.localeCompare(right.fileName) ||
        left.start.line - right.start.line ||
        left.start.character - right.start.character,
    )
    return { findings, packages: judged.map(({ folder, files }) => ({ folder, files })) }
  } finally {
    await open.close()
  }
}

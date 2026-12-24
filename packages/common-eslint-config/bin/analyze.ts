#!/usr/bin/env node
// workspace-analyze: rules on TypeScript 7 over a package's projects, as its `lint` runs
// them: every project its tsconfig.json lists in `references` (or itself, listing
// none) opened in one session of TypeScript 7's API, Effect's build, every file of the package
// judged by the rule sets its analyze.config.ts names (none without one), their findings printed
// as ESLint prints them, the exit code 1 on a finding. No type check: that is `tsc -b`'s (Effect's
// `tsc -b`). The editor's findings are the eslint-link extension's, from the same host. The
// package's bulk suppressions
// (analyze-suppressions.json, ESLint's format and rules: the host's suppressions.ts) are applied,
// written and pruned with ESLint's flags; an entry nothing uses fails the run (exit code 2), as
// ESLint's does, unless --pass-on-unpruned-suppressions.
//
//   workspace-analyze [--suppress-all | --suppress-rule RULE... | --prune-suppressions]
//                      [--pass-on-unpruned-suppressions] [tsconfig.json]
import fs from "node:fs"
import path from "node:path"
import { parseArgs } from "node:util"
import { API } from "@typescript/native/async"
import {
  applied,
  judging,
  packageOf,
  pruned,
  ruleSetsOf,
  suppressing,
  suppressionsOf,
  SUPPRESSIONS_FILE,
  trees,
  written,
  type Finding,
} from "#/modules/analysis/index"

/**
 * The workspace's TypeScript 7, Effect's build: `node_modules/.typescript7/tsc`, the link the root's
 * postinstall makes, which the editor and every type check run, the nearest above `folder`. None
 * is an error: every TypeScript 7 run of the workspace is that build.
 */
const typescript7 = (folder: string): string | undefined => {
  const link = path.join(folder, "node_modules", ".typescript7", "tsc")
  if (fs.existsSync(link)) return link
  const parent = path.dirname(folder)
  return parent === folder ? undefined : typescript7(parent)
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

/** The command's flags, ESLint's for bulk suppressions, and its tsconfig.json. */
const ARGUMENTS = parseArgs({
  allowPositionals: true,
  options: {
    "suppress-all": { type: "boolean", default: false },
    "suppress-rule": { type: "string", multiple: true, default: [] },
    "prune-suppressions": { type: "boolean", default: false },
    "pass-on-unpruned-suppressions": { type: "boolean", default: false },
  },
})

/** Flags that cannot go together, as ESLint refuses them: the message, or none. */
const clash = (): string | undefined => {
  const { values } = ARGUMENTS
  const rules = values["suppress-rule"].length > 0
  if (rules && values["suppress-all"])
    return "The --suppress-all option and the --suppress-rule option cannot be used together."
  if (values["suppress-all"] && values["prune-suppressions"])
    return "The --suppress-all option and the --prune-suppressions option cannot be used together."
  if (rules && values["prune-suppressions"])
    return "The --suppress-rule option and the --prune-suppressions option cannot be used together."
  return undefined
}

/** The package's findings printed: 1 on any, 2 on a suppression nothing uses, else 0. */
const main = async (): Promise<number> => {
  const refused = clash()
  if (refused !== undefined) {
    process.stderr.write(`${refused}\n`)
    return 2
  }
  const { values, positionals } = ARGUMENTS
  const cwd = packageOf(process.cwd())
  const tsserverPath = typescript7(cwd)
  if (tsserverPath === undefined)
    throw new Error(
      `no node_modules/.typescript7/tsc above ${cwd}: install the workspace (pnpm install), whose postinstall links Effect's TypeScript 7`,
    )
  const sets = await ruleSetsOf(cwd)
  const api = new API({ cwd, tsserverPath })

  /** The projects a tsconfig.json stands for: its references' projects, or itself with none. */
  const projects = async (config: string): Promise<ReadonlyArray<string>> => {
    const { config: read } = await api.readConfigFile(config)
    const references = referencesOf(read)
    if (references.length === 0) return [config]
    const nested = await Promise.all(
      references.map(async (reference) => {
        const target = path.resolve(path.dirname(config), reference)
        return projects(target.endsWith(".json") ? target : path.join(target, "tsconfig.json"))
      }),
    )
    return nested.flat()
  }

  /** Whether a file is the package's own source: inside it, and none of its outputs or dependencies. */
  const ownFile = (fileName: string): boolean =>
    fileName.startsWith(`${cwd}${path.sep}`) &&
    !/[/\\](?:node_modules|dist|\.generated|coverage)[/\\]/u.test(fileName)

  const configs =
    sets.length === 0 ? [] : await projects(path.resolve(positionals[0] ?? "tsconfig.json"))
  const snapshot = await api.createSnapshot({ openProjects: configs, ensurePrograms: true })
  const judgedBy = await Promise.all(
    configs.map(async (config) => {
      const project = snapshot.getConfiguredProject(config)
      if (project === undefined) throw new Error(`${config} was not opened`)
      const judgingNow = await judging(project, sets, { cwd, trees: trees(), info: false })
      const names = await project.program.getSourceFileNames()
      return { files: names.filter(ownFile), found: await judgingNow.findings(ownFile) }
    }),
  )
  const judged: ReadonlyArray<ReadonlyArray<Finding>> = judgedBy.map(({ found }) => found)
  // Every file judged, those without findings too: their entries can go unused.
  const files = [...new Set(judgedBy.flatMap(({ files: own }) => own))]
  // A file two projects hold is judged by each: its findings said once.
  const unique = new Map(
    judged
      .flat()
      .map((finding): readonly [string, Finding] => [
        `${finding.fileName}:${String(finding.start.line)}:${String(finding.start.character)}:${finding.rule}:${finding.message}`,
        finding,
      ]),
  )
  const all = [...unique.values()].toSorted(
    (left, right) =>
      left.fileName.localeCompare(right.fileName) || left.start.line - right.start.line,
  )

  // The suppressions as the flags leave them, written when a flag changed them.
  const before = suppressionsOf(cwd)
  const rules = new Set(values["suppress-rule"])
  const after =
    values["suppress-all"] || rules.size > 0
      ? suppressing(before, cwd, all, rules.size > 0 ? rules : undefined)
      : values["prune-suppressions"]
        ? pruned(before, applied(before, cwd, files, all).unused, cwd)
        : before
  if (after !== before) written(cwd, after)
  const { reported: findings, unused } = applied(after, cwd, files, all)

  findings.forEach((finding) => {
    process.stdout.write(
      `${path.relative(cwd, finding.fileName)}:${String(finding.start.line + 1)}:${String(finding.start.character + 1)}  error  ${finding.message}  ${finding.rule}\n`,
    )
  })
  await api.close()
  if (Object.keys(unused).length > 0 && !values["pass-on-unpruned-suppressions"]) {
    process.stderr.write(
      `There are suppressions left that do not occur anymore (${SUPPRESSIONS_FILE}). To resolve this, re-run the command with \`--prune-suppressions\` to remove unused suppressions. To ignore unused suppressions, use \`--pass-on-unpruned-suppressions\`.\n`,
    )
    return 2
  }
  return findings.length > 0 ? 1 : 0
}

process.exitCode = await main()

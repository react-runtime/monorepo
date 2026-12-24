// claude-link's lint worker, ESLint's and Oxlint's: a child process of the extension, forked with
// VS Code's Node as the ESLint extension runs its server (linter.ts), so a lint config's
// process-wide settings (the workspace's sets V8's heap growing) and its plugins stay out of the
// extension host, which every extension shares. Asked a file and Claude Code's copy of it, it lints
// the copy with the ESLint of the file's package: the ESLint installed where the nearest
// eslint.config is, one instance a config file, made again once the file changed. What a config
// imports (the shared @react-runtime/common-eslint-config) stays as Node first loaded it: after a change to
// it the worker is ended (`kill` of lintWorker.cjs) and the next file forks a fresh one. Started
// with ESLINT_LINK_PORT, so typed linting of a TypeScript file takes a session on the editor's
// TypeScript 7 from eslint-link (the lint config's eslintLink.ts) rather than start its own. Beside
// ESLint, a JavaScript or TypeScript file in a package with an Oxlint config is linted by Oxlint,
// run from the package's folder as its lint script runs it (its config the package's, kept
// converted in node_modules/.cache/oxlint.json; types by tsgolint, a program of its own, the run
// 0.3 s and 180 MB at its peak in a large package, then gone) on the file on disk, only
// while the disk reads Claude Code's copy: Oxlint reads no text it is handed.
import { execFile } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { MutableHashMap, Option } from "effect"
import {
  configOf,
  OXLINT_CONFIG_FILES,
  OXLINT_FILES,
  oxlintMessages,
  type LintAnswer,
  type LintAsked,
  type LintMessage,
} from "./lint.ts"

/** How long one Oxlint run may take. */
const OXLINT_MS = 20_000

/** As much of ESLint's ESLint class as the worker uses. */
interface ESLintLike {
  readonly isPathIgnored: (file: string) => Promise<boolean>
  readonly calculateConfigForFile: (file: string) => Promise<unknown>
  readonly lintText: (
    text: string,
    options: { readonly filePath: string; readonly warnIgnored: boolean },
  ) => Promise<ReadonlyArray<{ readonly messages: ReadonlyArray<LintMessage> }>>
}

/** ESLint's module, as the worker reads it. */
interface ESLintModule {
  readonly ESLint: new (options: { readonly cwd: string }) => ESLintLike
}

/** Each config's ESLint, by the config file, with the time the file had when it was made. */
const instances = MutableHashMap.empty<
  string,
  { readonly changed: number; readonly eslint: ESLintLike }
>()

/** The ESLint that `config` configures, made with the ESLint installed where it is. */
const eslintFor = (config: string): ESLintLike => {
  const changed = fs.statSync(config).mtimeMs
  const kept = Option.getOrUndefined(MutableHashMap.get(instances, config))
  if (kept?.changed === changed) return kept.eslint
  const cwd = path.dirname(config)
  // ESLint is CommonJS (10.x), so required where the config is, as its CLI there would be.
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- ESLint's module, read as the worker uses it
  const { ESLint } = createRequire(path.join(cwd, "package.json"))("eslint") as ESLintModule
  const eslint = new ESLint({ cwd })
  MutableHashMap.set(instances, config, { changed, eslint })
  return eslint
}

/** ESLint's messages on `text` (Claude Code's copy of `file`), none when no config lints it. */
const eslinted = async (
  file: string,
  text: string,
): Promise<ReadonlyArray<LintMessage> | undefined> => {
  const config = configOf(path.dirname(file), fs.existsSync)
  if (config === undefined) return undefined
  const eslint = eslintFor(config)
  if (
    (await eslint.isPathIgnored(file)) ||
    (await eslint.calculateConfigForFile(file)) === undefined
  ) {
    return undefined
  }
  const [result] = await eslint.lintText(text, { filePath: file, warnIgnored: false })
  return (result?.messages ?? []).map(
    ({ ruleId, severity, message, line, column, endLine, endColumn }) => ({
      source: "eslint",
      ruleId,
      severity,
      message,
      line,
      column,
      endLine,
      endColumn,
    }),
  )
}

/** Oxlint's report on `file`, as JSON, run from `folder` (Oxlint exits 1 on a finding). */
const oxlintReport = async (folder: string, file: string): Promise<string> => {
  // Oxlint's launcher, installed where the package is, as its lint script's `oxlint` is.
  const installed = createRequire(path.join(folder, "package.json")).resolve("oxlint/package.json")
  const launcher = path.join(path.dirname(installed), "bin", "oxlint")
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [launcher, "--format=json", file],
      { cwd: folder, timeout: OXLINT_MS, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        if (stdout.trimStart().startsWith("{")) resolve(stdout)
        else reject(error ?? new Error("Oxlint reported nothing"))
      },
    )
  })
}

/**
 * Oxlint's messages on `file`, none when no package's Oxlint config lints it, the disk does not
 * read `text` (Claude Code's copy) or Oxlint failed (written to the extension's log).
 */
const oxlinted = async (
  file: string,
  text: string,
): Promise<ReadonlyArray<LintMessage> | undefined> => {
  if (!OXLINT_FILES.test(file)) return undefined
  const config = configOf(path.dirname(file), fs.existsSync, OXLINT_CONFIG_FILES)
  if (config === undefined) return undefined
  // A file gone from disk reads no copy either (one Claude Code still holds open).
  const disk = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined
  if (disk !== text) return undefined
  try {
    const report: unknown = JSON.parse(await oxlintReport(path.dirname(config), file))
    return oxlintMessages(report, text)
  } catch (error) {
    process.stderr.write(
      `Oxlint on ${file} failed: ${error instanceof Error ? error.message : String(error)}\n`,
    )
    return undefined
  }
}

/** `asked` linted by ESLint and Oxlint at once: their messages, skipped when neither lints it. */
const lint = async ({ id, file, text }: LintAsked): Promise<LintAnswer> => {
  try {
    const [byEslint, byOxlint] = await Promise.all([eslinted(file, text), oxlinted(file, text)])
    return byEslint === undefined && byOxlint === undefined
      ? { id, kind: "skipped" }
      : { id, kind: "linted", messages: [...(byEslint ?? []), ...(byOxlint ?? [])] }
  } catch (error) {
    return { id, kind: "failed", error: error instanceof Error ? error.message : String(error) }
  }
}

process.on("message", (asked: LintAsked) => {
  void lint(asked).then((answer) => {
    process.send?.(answer)
  })
})
// The extension gone, its channel closed: nothing more will be asked.
process.on("disconnect", () => {
  process.exit(0)
})

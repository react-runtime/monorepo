// ESLint and Oxlint for /link: what the extension (linter.ts) and its worker (lintWorker.ts) say to
// each other, where a file's configs are, and Oxlint's report read as messages. VS Code's ESLint
// and Oxc extensions pull their diagnostics, which VS Code asks for only for files in an editor
// (measured: a CSS file ESLint flags, opened without a tab, had none; a TypeScript file
// opened without one had its ESLint config looked up and was never linted, and Oxc's server,
// answering a client that pulls as VS Code's does, pushes nothing), and their servers answer no one
// else; so claude-link lints the files Claude Code changes itself. Plain functions, so the tests
// need neither VS Code nor the worker.
import path from "node:path"

/** The names an ESLint config file may have, in the order ESLint looks for them. */
export const CONFIG_FILES: ReadonlyArray<string> = Object.freeze([
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  "eslint.config.mts",
  "eslint.config.cts",
])

/**
 * The names of an Oxlint config the worker runs Oxlint for: each package's, and Oxlint's own JSON
 * one. The repository's root oxlint.config.mts is not among them: it lints nothing (each category
 * off), so a file in no package is linted by none, as ESLint lints none.
 */
export const OXLINT_CONFIG_FILES: ReadonlyArray<string> = Object.freeze([
  "oxlint.config.ts",
  ".oxlintrc.json",
])

/** The files Oxlint lints: JavaScript and TypeScript. */
export const OXLINT_FILES = /\.(?:[cm]?[jt]s|[jt]sx)$/u

/** What the extension asks the worker: lint `text`, Claude Code's copy of `file`. */
export interface LintAsked {
  readonly id: number
  readonly file: string
  readonly text: string
}

/** One of ESLint's or Oxlint's messages, as much of it as /link reads: 1-based lines and columns. */
export interface LintMessage {
  /** Which linter's: "eslint" or "oxlint". */
  readonly source: string
  readonly ruleId: string | null
  /** ESLint's severity: 1 a warning, 2 an error. */
  readonly severity: number
  readonly message: string
  readonly line: number
  readonly column: number
  readonly endLine?: number | undefined
  readonly endColumn?: number | undefined
}

/**
 * What the worker answers: the file's messages; skipped when no ESLint config lints it (none
 * above it, the file ignored, or no configuration matching it); or what failed.
 */
export type LintAnswer =
  | { readonly id: number; readonly kind: "linted"; readonly messages: ReadonlyArray<LintMessage> }
  | { readonly id: number; readonly kind: "skipped" }
  | { readonly id: number; readonly kind: "failed"; readonly error: string }

/**
 * The config that lints files in `folder`: the first of `names` (ESLint's, CONFIG_FILES, unless
 * given) in it or the nearest folder above it, as ESLint looks a file's config up from where the
 * file is.
 */
export const configOf = (
  folder: string,
  exists: (file: string) => boolean,
  names: ReadonlyArray<string> = CONFIG_FILES,
): string | undefined => {
  const found = names.map((name) => path.join(folder, name)).find(exists)
  if (found !== undefined) return found
  const parent = path.dirname(folder)
  return parent === folder ? undefined : configOf(parent, exists, names)
}

/** The 1-based line and column (in UTF-16 units, as ESLint's) at UTF-8 byte `offset` of `bytes`. */
const positionAt = (bytes: Buffer, offset: number): { line: number; column: number } => {
  const lines = bytes.subarray(0, offset).toString("utf8").split("\n")
  return { line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 }
}

/** `value` as a number, if it is one. */
const numberOf = (value: unknown): number | undefined =>
  typeof value === "number" ? value : undefined

/** `key` of `value` when it is an object: a report's field, read without trusting it. */
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined

/**
 * Oxlint's report (`--format=json`) on `text` as messages: each diagnostic's first label spanning
 * it (its offset and length, UTF-8 bytes into the file Oxlint read, which is `text`), its code as
 * the rule (`typescript(await-thenable)`, none for an unused disable directive), an error unless
 * Oxlint called it a warning or advice. A report not of that shape gives none.
 */
export const oxlintMessages = (report: unknown, text: string): ReadonlyArray<LintMessage> => {
  const diagnostics = field(report, "diagnostics")
  if (!Array.isArray(diagnostics)) return []
  const bytes = Buffer.from(text, "utf8")
  return diagnostics.flatMap((found: unknown): ReadonlyArray<LintMessage> => {
    const message = field(found, "message")
    const labels = field(found, "labels")
    const first: unknown = Array.isArray(labels) ? labels[0] : undefined
    const offset = numberOf(field(field(first, "span"), "offset"))
    if (typeof message !== "string" || offset === undefined) return []
    const length = numberOf(field(field(first, "span"), "length")) ?? 0
    const code = field(found, "code")
    const start = positionAt(bytes, offset)
    const end = positionAt(bytes, offset + length)
    return [
      {
        source: "oxlint",
        ruleId: typeof code === "string" ? code : null,
        severity: field(found, "severity") === "error" ? 2 : 1,
        message,
        line: start.line,
        column: start.column,
        endLine: end.line,
        endColumn: end.column,
      },
    ]
  })
}

/** `value` as one of the worker's answers, if it is one. */
export const answerOf = (value: unknown): LintAnswer | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const id: unknown = Reflect.get(value, "id")
  if (typeof id !== "number") return undefined
  const kind: unknown = Reflect.get(value, "kind")
  switch (kind) {
    case "linted": {
      const messages: unknown = Reflect.get(value, "messages")
      return Array.isArray(messages)
        ? { id, kind, messages: messages.filter(isLintMessage) }
        : undefined
    }
    case "skipped": {
      return { id, kind }
    }
    case "failed": {
      return { id, kind, error: String(Reflect.get(value, "error")) }
    }
    default: {
      return undefined
    }
  }
}

/** Whether `value` reads as one of ESLint's or Oxlint's messages. */
const isLintMessage = (value: unknown): value is LintMessage =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "source") === "string" &&
  typeof Reflect.get(value, "message") === "string" &&
  typeof Reflect.get(value, "line") === "number" &&
  typeof Reflect.get(value, "column") === "number" &&
  typeof Reflect.get(value, "severity") === "number"

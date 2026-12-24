// Silencing a finding (a directive of our own, as ESLint reports its own disable comments as unused once its rule is off). A comment first
// on its line, a line comment or a block comment (in JSX braces too), holding the directive, the
// rules it names by their full names (comma-separated, as ESLint's) and a reason after `--`:
// - `workspace-analyze-disable-next-line` silences those rules' findings starting on the next
//   line that holds code: lines holding only a comment are passed over, so it stacks
//   with a `// @ts-expect-error`, which must stay right above the code it is about;
// - `workspace-analyze-disable`, in a comment before
//   any code, silences them in the whole file, as ESLint's `eslint-disable` at a file's top does;
//   one after code is reported and silences nothing.
// A directive silencing nothing is reported, as ESLint's unused-directive check reports its own.
// The host's (finding.ts), every rule set's rules named in full alike.
import type { SourceFile } from "@typescript/native/ast"
import type { Finding } from "./finding.ts"

/** The next-line directive's name. */
export const DIRECTIVE = "workspace-analyze-disable-next-line"

/** The file-wide directive's name. */
export const FILE_DIRECTIVE = "workspace-analyze-disable"

/** What the host reports a directive under: unused, naming no rule, or out of place. */
export const UNUSED_DIRECTIVE = "workspace-analyze/unused-directive"

/** A directive comment: its name, and what follows it on its line (a pattern a search, as it keeps its place). */
const comment = (): RegExp =>
  new RegExp(
    String.raw`^[\t ]*\{?\/[*/][\t ]*(?<name>${FILE_DIRECTIVE}(?:-next-line)?)(?![\w-])(?<rest>[^\n]*)$`,
    "gmu",
  )

/** A directive: its kind, where it is, the line it is about, and the rules it names. */
interface Directive {
  readonly file: boolean
  /** The line a next-line directive is about: the next one holding code. */
  readonly target: number
  /** Its offset in the file's text. */
  readonly at: number
  readonly start: Finding["start"]
  readonly end: Finding["end"]
  readonly rules: ReadonlyArray<string>
}

/** A trimmed line holding only a comment (or nothing): a line comment, or one block comment, in JSX braces too. */
const COMMENT_ONLY = /^(?:\/\/.*|\{?\/\*.*\*\/\}?)?$/u

/** The first line after `line` of `lines` holding code, past those holding only a comment. */
const codeLineAfter = (lines: ReadonlyArray<string>, line: number): number => {
  const next = lines.findIndex((text, index) => index > line && !COMMENT_ONLY.test(text.trim()))
  return next === -1 ? line + 1 : next
}

/** The directives in `file`. */
const directivesIn = (file: SourceFile): ReadonlyArray<Directive> => {
  const lines = file.text.split("\n")
  return [...file.text.matchAll(comment())].map((found) => {
    // The names before the reason, a block comment's close left out.
    const [names = ""] = (found.groups?.rest ?? "")
      .replace(/\*\/\}?\s*$/u, "")
      .split(/\s--(?:\s|$)/u, 1)
    const at = found.index + found[0].indexOf("/")
    const start = file.getLineAndCharacterOfPosition(at)
    return {
      file: found.groups?.name === FILE_DIRECTIVE,
      target: codeLineAfter(lines, start.line),
      at,
      start,
      end: file.getLineAndCharacterOfPosition(found.index + found[0].length),
      rules: names
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name !== ""),
    }
  })
}

/** Whether `directive` silences `finding` of `rule`: the rule named, the finding in its reach. */
const silences = (directive: Directive, rule: string, finding: Finding): boolean =>
  rule === finding.rule && (directive.file || finding.start.line === directive.target)

/** A report of `directive`: unused, naming no rule, or out of place. */
const reported = (file: SourceFile, directive: Directive, message: string): Finding => ({
  rule: UNUSED_DIRECTIVE,
  fileName: file.fileName,
  start: directive.start,
  end: directive.end,
  message,
})

/** `file`'s findings, those its directives silence left out, a directive silencing nothing reported. */
export const silenced = (
  file: SourceFile,
  findings: ReadonlyArray<Finding>,
): ReadonlyArray<Finding> => {
  const all = directivesIn(file)
  if (all.length === 0) return findings
  // A file-wide directive after code silences nothing: it says so.
  const [first] = file.statements
  const codeAt = first === undefined ? file.text.length : first.getStart(file)
  const misplaced = all.filter((directive) => directive.file && directive.at > codeAt)
  const directives = all.filter((directive) => !misplaced.includes(directive))
  const kept = findings.filter((finding) =>
    directives.every((directive) =>
      directive.rules.every((rule) => !silences(directive, rule, finding)),
    ),
  )
  const unused = directives.flatMap((directive) => {
    const name = directive.file ? FILE_DIRECTIVE : DIRECTIVE
    return directive.rules.length === 0
      ? [reported(file, directive, `${name} names no rule: name the rules it silences.`)]
      : directive.rules
          .filter((rule) => findings.every((finding) => !silences(directive, rule, finding)))
          .map((rule) =>
            reported(
              file,
              directive,
              `Unused ${name} directive (no problems were reported from '${rule}').`,
            ),
          )
  })
  return [
    ...kept,
    ...unused,
    ...misplaced.map((directive) =>
      reported(
        file,
        directive,
        `${FILE_DIRECTIVE} comes before any code, where it silences the whole file: move it to the top.`,
      ),
    ),
  ]
}

// Bulk suppressions of the host: a
// package's analyze-suppressions.json, beside its eslint-suppressions.json and
// oxlint-suppressions.json and in their format, `{ file: { rule: { count } } }`, the files from the
// package's folder with forward slashes. As ESLint's (10.15's SuppressionsService): a file's
// findings of a rule are all suppressed while there are no more of them than its count, and all
// reported once there are more; an entry counting more than there are, or naming a rule a judged
// file no longer breaks, is unused. Only errors count: information (the editor's alone) and the
// host's own reports on directives are never suppressed, as ESLint never suppresses a report
// without a rule. The command line writes the file (`--suppress-all`, `--suppress-rule`,
// `--prune-suppressions`) and fails on unused entries, as ESLint does; the editor and Claude Code
// apply it as it stands.
import fs from "node:fs"
import path from "node:path"
import { MutableHashMap, Option } from "effect"
import { UNUSED_DIRECTIVE } from "./directives.ts"
import { relativeTo, type Finding } from "./finding.ts"

/** The file a package's suppressions are in, beside its analyze.config.ts. */
export const SUPPRESSIONS_FILE = "analyze-suppressions.json"

/** A count of findings by file (from the package's folder) and rule, ESLint's format. */
export type Suppressions = Readonly<
  Record<string, Readonly<Record<string, { readonly count: number }>>>
>

/** What applying suppressions leaves: the findings reported, and the entries nothing used. */
export interface Applied {
  readonly reported: ReadonlyArray<Finding>
  readonly unused: Suppressions
}

/** Whether a finding can be suppressed: an error of a rule set's rule. */
const suppressible = (finding: Finding): boolean =>
  finding.severity !== "information" && finding.rule !== UNUSED_DIRECTIVE

/** `found`'s suppressible findings counted by file (from `cwd`) and rule. */
const counted = (cwd: string, found: ReadonlyArray<Finding>): Suppressions =>
  Object.fromEntries(
    [
      ...Map.groupBy(found.filter(suppressible), (finding) => relativeTo(cwd, finding.fileName)),
    ].map(([file, ofFile]) => [
      file,
      Object.fromEntries(
        [...Map.groupBy(ofFile, (finding) => finding.rule)].map(([rule, ofRule]) => [
          rule,
          { count: ofRule.length },
        ]),
      ),
    ]),
  )

/** Names in order of their UTF-16 code units, as ESLint's writer orders keys (not by locale). */
const byCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0

/** `suppressions` with every file, and each file's rules, in order of their names; empty files left out. */
const ordered = (suppressions: Suppressions): Suppressions =>
  Object.fromEntries(
    Object.keys(suppressions)
      .toSorted(byCodeUnits)
      .map((file): readonly [string, Suppressions[string]] => {
        const rules = suppressions[file] ?? {}
        return [
          file,
          Object.fromEntries(
            Object.keys(rules)
              .toSorted(byCodeUnits)
              .map((rule) => [rule, { count: rules[rule]?.count ?? 0 }]),
          ),
        ]
      })
      .filter(([, rules]) => Object.keys(rules).length > 0),
  )

/**
 * `suppressions` applied to `found`, the findings of the files `judged` names: a file's findings
 * of a rule left out while they are no more than its count; an entry of a judged file unused by
 * what it counts beyond them, or whole when the rule found nothing there.
 */
export const applied = (
  suppressions: Suppressions,
  cwd: string,
  judged: ReadonlyArray<string>,
  found: ReadonlyArray<Finding>,
): Applied => {
  const counts = counted(cwd, found)
  const suppressedHere = (file: string, rule: string): boolean => {
    const allowed = suppressions[file]?.[rule]?.count
    const there = counts[file]?.[rule]?.count ?? 0
    return allowed !== undefined && there <= allowed
  }
  const reported = found.filter(
    (finding) =>
      !suppressible(finding) || !suppressedHere(relativeTo(cwd, finding.fileName), finding.rule),
  )
  const unused = Object.fromEntries(
    judged
      .map((fileName) => relativeTo(cwd, fileName))
      .filter((file) => suppressions[file] !== undefined)
      .map((file): readonly [string, Suppressions[string]] => {
        const rules = suppressions[file] ?? {}
        return [
          file,
          Object.fromEntries(
            Object.entries(rules)
              .map(
                ([rule, { count }]) =>
                  [rule, { count: count - (counts[file]?.[rule]?.count ?? 0) }] as const,
              )
              .filter(([, { count }]) => count > 0),
          ),
        ]
      })
      .filter(([, rules]) => Object.keys(rules).length > 0),
  )
  return { reported, unused }
}

/**
 * `suppressions` with what `found` breaks in each file counted in, every rule's (or `rules'`
 * alone): `--suppress-all` and `--suppress-rule`, a file's count for a rule replaced by today's.
 */
export const suppressing = (
  suppressions: Suppressions,
  cwd: string,
  found: ReadonlyArray<Finding>,
  rules?: ReadonlySet<string>,
): Suppressions => {
  const counts = counted(cwd, found)
  const files = new Set([...Object.keys(suppressions), ...Object.keys(counts)])
  return ordered(
    Object.fromEntries(
      [...files].map((file) => [
        file,
        {
          ...suppressions[file],
          ...Object.fromEntries(
            Object.entries(counts[file] ?? {}).filter(([rule]) => rules?.has(rule) ?? true),
          ),
        },
      ]),
    ),
  )
}

/**
 * `suppressions` less what `unused` counts (`--prune-suppressions`): an entry lowered by it, or
 * gone once nothing of it is used, and every file no longer on disk (from `cwd`) gone.
 */
export const pruned = (
  suppressions: Suppressions,
  unused: Suppressions,
  cwd: string,
): Suppressions =>
  ordered(
    Object.fromEntries(
      Object.entries(suppressions)
        .filter(([file]) => fs.existsSync(path.resolve(cwd, file)))
        .map(([file, rules]) => [
          file,
          Object.fromEntries(
            Object.entries(rules)
              .map(
                ([rule, { count }]) =>
                  [rule, { count: count - (unused[file]?.[rule]?.count ?? 0) }] as const,
              )
              .filter(([, { count }]) => count > 0),
          ),
        ]),
    ),
  )

/** A package's suppressions as last read, with the time its file had then. */
const read = MutableHashMap.empty<
  string,
  { readonly changed: number; readonly suppressions: Suppressions }
>()

/** Whether a read value is a count of findings by file and rule. */
const isSuppressions = (value: unknown): value is Suppressions =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every(
    (rules: unknown) =>
      typeof rules === "object" &&
      rules !== null &&
      Object.values(rules).every(
        (entry: unknown) =>
          typeof entry === "object" &&
          entry !== null &&
          "count" in entry &&
          typeof entry.count === "number",
      ),
  )

/**
 * The suppressions of the package at `folder`: its analyze-suppressions.json, read again once the
 * file changed; none without the file. A file that is not a count by file and rule is an error,
 * naming it.
 */
export const suppressionsOf = (folder: string): Suppressions => {
  const file = path.join(folder, SUPPRESSIONS_FILE)
  if (!fs.existsSync(file)) return {}
  const changed = fs.statSync(file).mtimeMs
  const kept = Option.getOrUndefined(MutableHashMap.get(read, folder))
  if (kept?.changed === changed) return kept.suppressions
  const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"))
  if (!isSuppressions(parsed))
    throw new TypeError(`${file}: not a count of findings by file and rule`)
  MutableHashMap.set(read, folder, { changed, suppressions: parsed })
  return parsed
}

/**
 * Writes `suppressions` as the package's file at `folder`, in Prettier's format of ESLint's (files
 * and rules in order of their names, two spaces, a final newline); `{}` with none, as ESLint
 * leaves it.
 */
export const written = (folder: string, suppressions: Suppressions): void => {
  fs.writeFileSync(
    path.join(folder, SUPPRESSIONS_FILE),
    `${JSON.stringify(ordered(suppressions), undefined, 2)}\n`,
  )
}

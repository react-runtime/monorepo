// Rules off for some of a package's files, as an ESLint config's files-scoped block turns them
// off: its package.json's `react-runtime-lint` field's `off` (src/rules/packageOptions.ts), globs
// from the package's folder (braces, `*`, `**`, `?`) and the rules' full names:
//
//   "react-runtime-lint": { "off": [{ "files": ["src/**/*.test.{ts,tsx}"], "rules": ["react-runtime/unique-service-names"] }] }
import { relativeTo } from "../rules/finding.ts"
import type { OffOptions } from "../rules/packageOptions.ts"

/** A glob's alternatives, its first brace (`{ts,tsx}`, unnested) expanded, then the rest. */
const expanded = (glob: string): ReadonlyArray<string> => {
  const found = /\{(?<choices>[^{}]*)\}/u.exec(glob)
  if (found === null) return [glob]
  const before = glob.slice(0, found.index)
  const after = glob.slice(found.index + found[0].length)
  return (found.groups?.choices ?? "")
    .split(",")
    .flatMap((choice) => expanded(`${before}${choice}${after}`))
}

/** One glob, braces expanded, as a regular expression's source. */
const globSource = (glob: string): string =>
  `^${glob
    .split(/(?<token>\*\*\/?|\*|\?)/u)
    .map((part) => {
      if (part === "**/") return "(?:.*/)?"
      if (part === "**") return ".*"
      if (part === "*") return "[^/]*"
      if (part === "?") return "[^/]"
      return part.replaceAll(/[$()+.[\\\]^{|}]/gu, String.raw`\$&`)
    })
    .join("")}$`

/** A glob as a regular expression over a path with forward slashes: `**`, `*`, `?` and braces. */
export const globPattern = (glob: string): RegExp =>
  new RegExp(expanded(glob).map(globSource).join("|"), "u")

/**
 * The rules `off` turns off, by file: each file's rules off (from `folder`, the package's), by
 * their full names.
 */
export const offFor = (
  folder: string,
  off: ReadonlyArray<OffOptions>,
): ((fileName: string) => ReadonlySet<string>) => {
  const compiled = off.map((one) => ({ files: one.files.map(globPattern), rules: one.rules }))
  return (fileName) => {
    const relative = relativeTo(folder, fileName)
    return new Set(
      compiled
        .filter((one) => one.files.some((pattern) => pattern.test(relative)))
        .flatMap((one) => one.rules),
    )
  }
}

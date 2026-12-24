// Rules off for some of a package's files, as an
// ESLint config's files-scoped block turned them off: its package.json's `workspace-analyze`
// field's `off`, globs from the package's folder (braces, `*`, `**`, `?`) and the rules' full names,
// every rule set's alike:
//
//   "workspace-analyze": { "off": [{ "files": ["src/**/*.test.{ts,tsx}"], "rules": ["workspace/immutable-data"] }] }
import fs from "node:fs"
import path from "node:path"
import { relativeTo } from "./finding.ts"

/** The field's name. */
export const FIELD = "workspace-analyze"

/** Rules off for some files: the files' patterns, and the rules' full names. */
interface OffFor {
  readonly files: ReadonlyArray<RegExp>
  readonly rules: ReadonlySet<string>
}

/** `value`'s fields, none when it is no object. */
const fieldsOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value)) : {}

/** A list of names, else none. */
const namesOf = (value: unknown): ReadonlyArray<string> | undefined =>
  Array.isArray(value) && value.every((one) => typeof one === "string") ? value : undefined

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

/** What the package at `folder` turns off for some of its files; nothing without the field. */
const offIn = (folder: string): ReadonlyArray<OffFor> => {
  const read = ((): unknown => {
    try {
      return JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"))
    } catch {
      return undefined
    }
  })()
  const own = fieldsOf(fieldsOf(read)[FIELD])
  return (Array.isArray(own.off) ? own.off : [])
    .map(fieldsOf)
    .map((one) => ({ files: namesOf(one.files), rules: namesOf(one.rules) }))
    .filter(
      (
        one,
      ): one is { readonly files: ReadonlyArray<string>; readonly rules: ReadonlyArray<string> } =>
        one.files !== undefined && one.rules !== undefined,
    )
    .map((one) => ({ files: one.files.map(globPattern), rules: new Set(one.rules) }))
}

/** The rules the package at `folder` turns off, by file: each file's rules off, by their full names. */
export const offFor = (folder: string): ((fileName: string) => ReadonlySet<string>) => {
  const off = offIn(folder)
  return (fileName) => {
    const relative = relativeTo(folder, fileName)
    return new Set(
      off
        .filter((one) => one.files.some((pattern) => pattern.test(relative)))
        .flatMap((one) => [...one.rules]),
    )
  }
}

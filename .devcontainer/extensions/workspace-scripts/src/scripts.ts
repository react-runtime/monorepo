// The workspace's npm scripts, read from the projects pnpm-workspace.yaml lists and nowhere else:
// VS Code's own npm task detection searches the whole workspace for package.json files, which
// is slow through Docker's file sharing, so it is off. Reading the listed projects
// alone touches a dozen files.

import fs from "node:fs"
import path from "node:path"

/** A project with scripts: its folder relative to the root, its names, and its scripts. */
export interface Project {
  readonly dir: string
  readonly name: string
  readonly label: string
  /** [script, command line], in its package.json's order. */
  readonly scripts: ReadonlyArray<readonly [string, string]>
}

/** `key` of `value` when it is an object: a JSON file's field, read without trusting it. */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
}

/** An error's message, or the error itself as text when it has none. */
function messageOf(error: unknown): string {
  const message = field(error, "message")
  return typeof message === "string" ? message : String(error)
}

/**
 * The `packages:` entries of pnpm-workspace.yaml, in order, as written. Only the block's
 * `- entry` lines count; comments and blank lines are skipped.
 */
export function workspaceEntries(text: string): Array<string> {
  const lines = text.split("\n").filter((raw) => {
    const trimmed = raw.trim()
    return trimmed !== "" && !trimmed.startsWith("#")
  })
  return lines.flatMap((raw, index) => {
    // a line at the margin is a key; an item belongs to the last key before it
    if (/^\S/u.test(raw)) return []
    const key = lines.slice(0, index).findLast((line) => /^\S/u.test(line))
    if (key === undefined || !/^packages:\s*$/u.test(key)) return []
    const item = /^\s+-\s/u.exec(raw)
    if (item === null) return []
    // the item's text, less a comment (` #` on) and the whitespace around it
    const rest = raw.slice(item[0].length).trimStart()
    const comment = rest.search(/\s#/u)
    const entry = (comment === -1 ? rest : rest.slice(0, comment)).trimEnd()
    return entry === "" ? [] : entry.replace(/^(?<quote>["'])(?<text>.*)\k<quote>$/u, "$<text>")
  })
}

/** A path as pnpm-workspace.yaml may write it, without a leading `./` or a trailing `/`. */
const bare = (entry: string): string => entry.replace(/^\.\//u, "").replace(/\/$/u, "")

/**
 * The project folders the entries name, relative to the root: a plain path, or a folder's
 * subfolders holding a package.json for `dir/*`; `!path` leaves a folder out. Any other glob
 * is reported, not expanded.
 */
export function projectFolders(
  root: string,
  entries: ReadonlyArray<string>,
): { folders: Array<string>; warnings: Array<string> } {
  const named = entries.map((entry) => entryFolders(root, entry))
  const left = new Set(named.flatMap((entry) => entry.left))
  return {
    folders: named.flatMap((entry) => entry.folders).filter((folder) => !left.has(folder)),
    warnings: named.flatMap((entry) => entry.warnings),
  }
}

/** What one entry names: the folders it adds, those it leaves out, and what is reported. */
function entryFolders(
  root: string,
  entry: string,
): {
  readonly folders: ReadonlyArray<string>
  readonly left: ReadonlyArray<string>
  readonly warnings: ReadonlyArray<string>
} {
  const clean = bare(entry)
  if (clean.startsWith("!")) return { folders: [], left: [bare(clean.slice(1))], warnings: [] }
  if (clean.endsWith("/*") && !clean.slice(0, -2).includes("*")) {
    const parent = clean.slice(0, -2)
    const names = direntsOf(path.join(root, parent))
    if (typeof names === "string") {
      return { folders: [], left: [], warnings: [`pnpm-workspace.yaml: ${entry}: ${names}`] }
    }
    const folders = names
      .map((dirent) => ({ dirent, folder: `${parent}/${dirent.name}` }))
      .filter(
        ({ dirent, folder }) =>
          dirent.isDirectory() && fs.existsSync(path.join(root, folder, "package.json")),
      )
      .map(({ folder }) => folder)
    return { folders, left: [], warnings: [] }
  }
  if (clean.includes("*")) {
    return {
      folders: [],
      left: [],
      warnings: [`pnpm-workspace.yaml: ${entry}: only plain paths and dir/* are read; left out`],
    }
  }
  return { folders: [clean], left: [], warnings: [] }
}

/** A folder's entries, or why it could not be read. */
function direntsOf(folder: string): Array<fs.Dirent> | string {
  try {
    return fs.readdirSync(folder, { withFileTypes: true })
  } catch (error) {
    return messageOf(error)
  }
}

/**
 * A project's name in a task's label: its package name less the words it opens with in common with
 * the root's (`acme-site`'s `acme-site-web` and `acme-web` are both `web`), and "workspace" for the
 * root.
 */
export function projectLabel(dir: string, name: string | undefined, rootName = ""): string {
  if (dir === "") return "workspace"
  const label = name === undefined || name === "" ? dir : name
  const words = rootName.split("-")
  const prefix = words
    .map((_, index) => `${words.slice(0, words.length - index).join("-")}-`)
    .find((candidate) => candidate !== "-" && label.startsWith(candidate))
  return prefix === undefined || label === prefix ? label : label.slice(prefix.length)
}

/**
 * Every project with scripts, the root first, then pnpm-workspace.yaml's order; each script in
 * its package.json's order, with its command line.
 */
export function readProjects(root: string): { projects: Array<Project>; warnings: Array<string> } {
  const workspace = readEntries(root)
  const listed = projectFolders(root, workspace.entries)
  const rootName = nameOf(root)
  const read = ["", ...listed.folders].map((dir) => readProject(root, dir, rootName))
  return {
    projects: read.map((entry) => entry.project).filter((project) => project !== undefined),
    warnings: [
      ...workspace.warnings,
      ...listed.warnings,
      ...read.flatMap((entry) => entry.warnings),
    ],
  }
}

/** pnpm-workspace.yaml's entries, or why it could not be read. */
function readEntries(root: string): {
  readonly entries: ReadonlyArray<string>
  readonly warnings: ReadonlyArray<string>
} {
  try {
    const text = fs.readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf8")
    return { entries: workspaceEntries(text), warnings: [] }
  } catch (error) {
    return { entries: [], warnings: [`pnpm-workspace.yaml: ${messageOf(error)}`] }
  }
}

/** The root package's name, "" without one. */
function nameOf(root: string): string {
  const manifest = readJson(path.join(root, "package.json"))
  const name = "problem" in manifest ? undefined : field(manifest.value, "name")
  return typeof name === "string" ? name : ""
}

/** The project in `dir`, if it has scripts, or why its package.json could not be read. */
function readProject(
  root: string,
  dir: string,
  rootName: string,
): { readonly project?: Project; readonly warnings: ReadonlyArray<string> } {
  const manifest = readJson(path.join(root, dir, "package.json"))
  if ("problem" in manifest) {
    return { warnings: [`${path.join(dir, "package.json")}: ${manifest.problem}`] }
  }
  const declared = field(manifest.value, "scripts")
  const scripts = Object.entries(
    typeof declared === "object" && declared !== null ? declared : {},
  ).filter((script): script is [string, string] => typeof script[1] === "string")
  if (scripts.length === 0) return { warnings: [] }
  const named = field(manifest.value, "name")
  const name = typeof named === "string" ? named : undefined
  return {
    project: {
      dir,
      name: name === undefined || name === "" ? dir : name,
      label: projectLabel(dir, name, rootName),
      scripts,
    },
    warnings: [],
  }
}

/** A JSON file's value, or why it could not be read. */
function readJson(file: string): { readonly value: unknown } | { readonly problem: string } {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, "utf8"))
    return { value }
  } catch (error) {
    return { problem: messageOf(error) }
  }
}

/**
 * A JSON string (to the text's end when it is not closed, its escapes skipped), a line comment
 * (with the newline that ends it) or a block comment (to the text's end when it is not closed).
 */
const STRING_OR_COMMENT = /"(?:[^"\\]|\\[\s\S])*"?|\/\/[^\n]*\n?|\/\*[\s\S]*?(?:\*\/|$)/gu

/** A JSON string, or a comma that only whitespace parts from the `}` or `]` after it. */
const STRING_OR_TRAILING_COMMA = /"(?:[^"\\]|\\[\s\S])*"?|,(?=\s*[\]}])/gu

/**
 * JSON with comments and trailing commas, as VS Code writes tasks.json, made plain JSON.
 * Strings are copied whole, so a `//` inside one (a URL) stays; a line comment leaves its line's
 * end.
 */
export function stripJsonc(text: string): string {
  return text
    .replaceAll(STRING_OR_COMMENT, (found) => {
      if (found.startsWith('"')) return found
      return found.startsWith("//") ? "\n" : ""
    })
    .replaceAll(STRING_OR_TRAILING_COMMA, (found) => (found === "," ? "" : found))
}

export function scriptKey(dir: unknown, script: string): string {
  return `${bare(typeof dir === "string" ? dir : "")}\0${script}`
}

/**
 * The scripts tasks.json already declares as npm tasks of its own (with their problem matchers
 * and background patterns), by project folder and script.
 */
export function configuredScripts(tasksText: string): Set<string> {
  const declared = field(JSON.parse(stripJsonc(tasksText)), "tasks")
  const tasks: ReadonlyArray<unknown> = Array.isArray(declared) ? declared : []
  return new Set(
    tasks.flatMap((task) => {
      const script = field(task, "script")
      return typeof script === "string" && field(task, "type") === "npm"
        ? scriptKey(field(task, "path"), script)
        : []
    }),
  )
}

/** A word for a POSIX shell: as it is when it needs no quoting, else in single quotes. */
export function shellWord(text: string): string {
  return /^[\w%+,\-./:=@]+$/u.test(text) ? text : `'${text.replaceAll("'", String.raw`'\''`)}'`
}

/**
 * The command a task runs in its project's folder. Arguments go after the script's name as
 * typed, with no `--`: pnpm hands everything after the name to the script, `--` included.
 */
export function commandLine(script: string, args = ""): string {
  const rest = args.trim()
  return `pnpm run ${shellWord(script)}${rest === "" ? "" : ` ${rest}`}`
}

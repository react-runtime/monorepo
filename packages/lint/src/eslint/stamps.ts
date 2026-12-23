// What changed on disk since the worker's server last read the files. A long-lived ESLint process
// (an editor's) keeps one server across lints, and TypeScript 7 watches no files for an API
// client, so the worker looks itself: the stamps (mtime and size) of the program's files and of a
// listing of each package. A stamp unlike the last one seen is a change, a path first seen after
// the server started (and so possibly read before it changed) is one too, and a path listed
// before under a listed root and gone now is a deletion. On a fresh server of the worker's own the
// changes are told to it; on a server of someone else's they only drop the kept syntax trees, the
// owner telling the server.
import fs from "node:fs"
import path from "node:path"

/** The stamp of a file looked for and found gone. */
export const GONE = "gone"

/** A file's stamp: its mtime and size, or none when it is gone. */
export const stampOf = (file: string): string | undefined => {
  try {
    const stat = fs.statSync(file)
    return `${String(stat.mtimeMs)}:${String(stat.size)}`
  } catch {
    return undefined
  }
}

/** The folders a listing passes over. */
const SKIPPED = /^(?:node_modules|dist|coverage|\..*)$/u

/** The TypeScript, JavaScript and JSON files under `root`, past node_modules, dist and dot folders. */
export const listing = (root: string): ReadonlyArray<string> => {
  const out: Array<string> = []
  const walk = (dir: string): void => {
    let entries: ReadonlyArray<fs.Dirent>
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!SKIPPED.test(entry.name) || entry.name === ".generated") walk(full)
      } else if (/\.(?:[cm]?[jt]sx?|json)$/u.test(entry.name)) out.push(full)
    }
  }
  walk(root)
  return out
}

/** The changes to tell a server of, by kind, as the API's FileNotifications. */
export interface Changes {
  readonly changed: ReadonlyArray<string>
  readonly created: ReadonlyArray<string>
  readonly deleted: ReadonlyArray<string>
}

/** The stamps a server's reader has seen, and what changed against a new look. */
export interface Stamps {
  readonly diff: (
    files: ReadonlyArray<readonly [string, string]>,
    program: ReadonlySet<string>,
    roots: ReadonlyArray<string>,
  ) => Changes
}

/** The stamps of `program`'s files and of the listings of `roots`. */
export const stampsOf = (
  program: ReadonlyArray<string>,
  roots: ReadonlyArray<string>,
): ReadonlyArray<readonly [string, string]> => {
  const files = new Set([...program, ...roots.flatMap(listing)])
  return [...files].map((file) => [file, stampOf(file) ?? GONE] as const)
}

/** Stamps for a server started at `startedMs`. */
export const stamps = (startedMs: number): Stamps => {
  const seen = new Map<string, string>()
  return {
    diff: (files, program, roots) => {
      const changed: Array<string> = []
      const created: Array<string> = []
      const gone: Array<string> = []
      const now = new Set<string>()
      for (const [file, stamp] of files) {
        const before = seen.get(file)
        // A program file that is gone.
        if (stamp === GONE) {
          if (before !== undefined) {
            gone.push(file)
            seen.delete(file)
          }
          continue
        }
        now.add(file)
        seen.set(file, stamp)
        if (before === stamp) continue
        if (before !== undefined) {
          ;(program.has(file) ? changed : created).push(file)
          continue
        }
        // Never seen: changed after the server started, it may hold what was there before.
        const mtime = Number(stamp.split(":")[0])
        if (mtime >= startedMs) (program.has(file) ? changed : created).push(file)
      }
      const deleted = [...seen.keys()].filter(
        (file) => !now.has(file) && roots.some((root) => file.startsWith(`${root}/`)),
      )
      deleted.forEach((file) => seen.delete(file))
      return { changed, created, deleted: [...deleted, ...gone] }
    },
  }
}

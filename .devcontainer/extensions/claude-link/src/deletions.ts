// A file a relay was answered about whose imports lose a file afterwards: its relay told the file
// changed (the link's `{ event: "changed", uris }`), so it asks again and the disk check
// (typescript.ts) reports the import gone, once Claude is done with the file: neither it nor any
// file it imports created or changed for QUIET_MS, and SETTLE_MS past the deletion. A deletion is
// no touch: it is what is told. Told then only while a file deleted is still gone and the file
// reads on disk as it was answered: one whose import was fixed meanwhile, by whoever moved what it
// imported, is left to its next ask. Only the relays answered about an importer of a file deleted
// are told, of that importer alone. No VS Code here: link.ts hands in what its watcher sees.
//
// * A touch is any writer's, as VS Code's watcher sees it: Claude Code tells its
// * language servers of a file only as its Edit or Write tool saves it (2.1.332, read off its
// * bundle: one caller sends didChange and didSave, the tools' save; didOpen is that save's or the
// * LSP tool's; Read sends nothing, and no didChangeWatchedFiles is ever sent), so what Claude
// * writes through Bash never reaches a relay. The watcher sees both, and every other writer (an
// * agent's move in progress there holds the report back too).
import { MutableHashMap, Option } from "effect"

/**
 * How long the file answered and what it imports go untouched before Claude counts as done with
 * them. Most returns to a file within a turn come inside a minute; past that, one is a later pass,
 * not the edit still going on.
 */
export const QUIET_MS = 60_000

/**
 * How long a deletion settles before it is told, so what came with it lands first: a move often
 * rewrites the importer in the same command as the `mv`, which the check of the importer's text
 * then finds; about the delay of VS Code's watcher before the server hears of a change.
 */
export const SETTLE_MS = 2000

/** A file a relay was answered about. */
interface Answered {
  readonly relay: string
  /** The uri the relay asked by, which it is told by. */
  readonly uri: string
  readonly file: string
  /** The files its imports resolved to. */
  readonly imports: ReadonlySet<string>
  /** The digest of the text it was answered for. */
  readonly digest: string
}

/** A deletion held for a file answered: the files gone, when the last went, and its timer. */
interface Held {
  readonly gone: ReadonlyArray<string>
  readonly deletedAt: number
  readonly timer: ReturnType<typeof setTimeout>
}

/** What the files on disk are, as the link reads them. */
export interface Disk {
  readonly exists: (file: string) => Promise<boolean>
  /** The digest of `file`'s text on disk, none when it is gone. */
  readonly digestOf: (file: string) => Promise<Option.Option<string>>
}

/** How long Claude is waited for, and a deletion settles (QUIET_MS, SETTLE_MS). */
export interface Timing {
  readonly quietMs: number
  readonly settleMs: number
}

/** The timing this file's constants give. */
const TIMING: Timing = Object.freeze({ quietMs: QUIET_MS, settleMs: SETTLE_MS })

/** The deletions held for the files the relays were answered about. */
export interface Deletions {
  /** `relay` was answered about `file` (asked by `uri`) for the text of `digest`. */
  readonly answered: (
    relay: string,
    uri: string,
    file: string,
    imports: ReadonlyArray<string>,
    digest: string,
  ) => void
  /** `path` (a file or a folder) was created or changed, or deleted. */
  readonly touched: (path: string, deleted: boolean) => void
  /** The relay went away. */
  readonly forget: (relay: string) => void
  readonly dispose: () => void
}

/** No files. */
const NONE: ReadonlyArray<string> = Object.freeze([])

/** Whether `file` is `path` or inside it. */
const under = (path: string, file: string): boolean => file === path || file.startsWith(`${path}/`)

/** The key a relay's file is kept by. */
const keyOf = (relay: string, uri: string): string => `${relay} ${uri}`

/** Deletions told over `tell` (a relay, the uris of its files to ask again), read off `disk`. */
export function deletions(
  disk: Disk,
  tell: (relay: string, uris: ReadonlyArray<string>) => void,
  { quietMs, settleMs }: Timing = TIMING,
): Deletions {
  const answers = MutableHashMap.empty<string, Answered>()
  const held = MutableHashMap.empty<string, Held>()
  /** When each file an answer names (the file, what it imports) was last created or changed. */
  const lastTouched = MutableHashMap.empty<string, number>()

  /** What `key` holds let go of. */
  const release = (key: string): void => {
    clearTimeout(Option.getOrUndefined(MutableHashMap.get(held, key))?.timer)
    MutableHashMap.remove(held, key)
  }

  /** When the file of `answer`, or a file it imports, was last touched; never, -Infinity. */
  const lastTouchOf = (answer: Answered): number =>
    Math.max(
      -Infinity,
      ...[answer.file, ...answer.imports].map((file) =>
        Option.getOrElse(MutableHashMap.get(lastTouched, file), () => -Infinity),
      ),
    )

  /** The file kept by `key` told, if what it imported is still gone and it reads as answered. */
  const settle = async (key: string, gone: ReadonlyArray<string>): Promise<void> => {
    const answer = Option.getOrUndefined(MutableHashMap.get(answers, key))
    if (answer === undefined) return
    const present = await Promise.all(gone.map(disk.exists))
    // Back on disk, or the importer no longer as answered (its import fixed meanwhile).
    if (
      present.every(Boolean) ||
      Option.getOrUndefined(await disk.digestOf(answer.file)) !== answer.digest
    )
      return
    tell(answer.relay, [answer.uri])
  }

  /**
   * `gone` held for `key`, told once the last deletion settled and Claude is done with the file:
   * at once after the settling when it already was.
   */
  const hold = (key: string, answer: Answered, gone: ReadonlyArray<string>, deletedAt: number) => {
    release(key)
    const due = Math.max(deletedAt + settleMs, lastTouchOf(answer) + quietMs)
    MutableHashMap.set(held, key, {
      gone,
      deletedAt,
      timer: setTimeout(
        () => {
          MutableHashMap.remove(held, key)
          void settle(key, gone)
        },
        Math.max(0, due - Date.now()),
      ),
    })
  }

  return {
    answered: (relay, uri, file, imports, digest) => {
      const key = keyOf(relay, uri)
      // Answered anew: what was held is in this answer, or no longer so.
      release(key)
      MutableHashMap.set(answers, key, { relay, uri, file, imports: new Set(imports), digest })
    },
    touched: (path, deleted) => {
      const now = Date.now()
      MutableHashMap.forEach(answers, (answer, key) => {
        const waiting = Option.getOrUndefined(MutableHashMap.get(held, key))
        if (deleted) {
          // The importer itself gone: the link answers none for it.
          if (under(path, answer.file)) {
            release(key)
            return
          }
          const hit = [...answer.imports].filter((file) => under(path, file))
          if (hit.length > 0) {
            hold(key, answer, [...new Set([...(waiting?.gone ?? NONE), ...hit])], now)
          }
          return
        }
        if (path !== answer.file && !answer.imports.has(path)) return
        // Claude (or whoever) still at these files: what is held waits on.
        MutableHashMap.set(lastTouched, path, now)
        if (waiting !== undefined) hold(key, answer, waiting.gone, waiting.deletedAt)
      })
    },
    forget: (relay) => {
      // A copy: each key is let go of as it is read.
      const keys = [...MutableHashMap.keys(answers)].filter((key) => key.startsWith(`${relay} `))
      keys.forEach((key) => {
        release(key)
        MutableHashMap.remove(answers, key)
      })
    },
    dispose: () => {
      MutableHashMap.forEach(held, (waiting) => {
        clearTimeout(waiting.timer)
      })
      MutableHashMap.clear(held)
    },
  }
}

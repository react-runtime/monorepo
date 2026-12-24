// The worker behind the ESLint bridge (bridge.ts): TypeScript 7's async API in a thread of its own,
// the rules on TypeScript 7 judging one file a request, the main thread waiting on a shared flag
// for each answer. One connection a worker, on the backend the first request names (a fresh
// server unset, backend.ts); one judging a snapshot and project, the syntax trees kept across
// snapshots. The files on disk are looked at again at most once every FRESH_MS (each look stamps
// the program's files: tens of milliseconds on a large app), and whenever ESLint's text of a file
// differs from the snapshot's; ESLint's command line looks once.
import path from "node:path"
import { workerData } from "node:worker_threads"
import type { API, Snapshot } from "@typescript/native/async"
import { projectsOf } from "../host/analyze.ts"
import { connection, type Connection } from "../host/backend.ts"
import { judgings, ownFileOf, packageOf, type Judging, type Judgings } from "../host/judging.ts"
import type { Finding } from "../rules/finding.ts"
import { answerOf, askedOf, fieldsOf, startedOf, type Answer, type Asked } from "./protocol.ts"
import { stamps, stampsOf, type Changes } from "./stamps.ts"

/** How long a look at the files on disk is trusted. */
const FRESH_MS = 1000

const { shared, port, batch } = startedOf(workerData)
const flag = new Int32Array(shared)

const answer = (message: Answer): void => {
  port.postMessage(answerOf(message))
  Atomics.store(flag, 0, 1)
  Atomics.notify(flag, 0)
}

/** Whether `value` reads as a TypeScript 7 API: what a `connect` module's function answers. */
const isAPI = (value: unknown): value is API<boolean> =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "createSnapshot") === "function" &&
  typeof Reflect.get(value, "getCurrentLanguageServerSnapshot") === "function"

/** The connection a `connect` module's default export answers. */
const connectFrom = (module: string) => async (): Promise<API<boolean>> => {
  const loaded: unknown = await import(module)
  const connect: unknown = fieldsOf(loaded).default
  if (typeof connect !== "function") throw new TypeError(`${module} exports no default function`)
  const api: unknown = await Reflect.apply(connect, undefined, [])
  if (!isAPI(api)) throw new TypeError(`${module}'s default export answered no TypeScript 7 API`)
  return api
}

let opened: Promise<Connection> | undefined
/** Every package's projects seen, by the package's folder (the listings' roots). */
const configsBy = new Map<string, Promise<ReadonlyArray<string>>>()
let current: Snapshot | undefined
let lookedAt = 0
const seen = stamps(Date.now())
/** The judgings without the information rule and with it. */
const hostsBy = new Map<boolean, Judgings>()
const hostsFor = (info: boolean): Judgings => {
  const found = hostsBy.get(info)
  if (found !== undefined) return found
  const made = judgings({ directives: false, info })
  hostsBy.set(info, made)
  return made
}

/** The files a snapshot's projects hold, outside node_modules. */
const programFiles = async (
  snapshot: Snapshot,
  configs: ReadonlyArray<string>,
): Promise<ReadonlyArray<string>> => {
  const names = await Promise.all(
    configs.map(async (config) => {
      const project = snapshot.getConfiguredProject(config)
      return project === undefined ? [] : project.program.getSourceFileNames()
    }),
  )
  return [...new Set(names.flat())].filter((name) => !name.includes("/node_modules/"))
}

/** The configs the last snapshot was taken for. */
let openedConfigs = new Set<string>()

/**
 * The snapshot as the files stand, looked at again past FRESH_MS, when `force`, or when a package
 * not seen before is asked of. A fresh server of the worker's own is told what changed; a server of
 * someone else's is asked for its snapshot, its owner telling it.
 */
const snapshotNow = async (open: Connection, force: boolean): Promise<Snapshot> => {
  const configs = [...new Set((await Promise.all([...configsBy.values()])).flat())]
  const added = configs.some((config) => !openedConfigs.has(config))
  if (current !== undefined && !force && !added && (batch || Date.now() - lookedAt < FRESH_MS))
    return current
  const roots = [...configsBy.keys()]
  const before = current
  let changes: Changes = { changed: [], created: [], deleted: [] }
  if (before !== undefined) {
    const program = await programFiles(before, [...openedConfigs])
    changes = seen.diff(stampsOf(program, roots), new Set(program), roots)
  }
  lookedAt = Date.now()
  const all = [...changes.changed, ...changes.created, ...changes.deleted]
  if (before !== undefined && !added && all.length === 0 && open.kind === "fresh") return before
  for (const hosts of hostsBy.values()) hosts.forget(all)
  const notices =
    open.kind === "fresh" && all.length > 0
      ? {
          changed: [...changes.changed],
          created: [...changes.created],
          deleted: [...changes.deleted],
        }
      : undefined
  const snapshot = await open.snapshot(configs, notices)
  current = snapshot
  openedConfigs = new Set(configs)
  // The new projects' files as read now: what later looks compare with.
  if (added) seen.diff(stampsOf(await programFiles(snapshot, configs), roots), new Set(), roots)
  return snapshot
}

/**
 * In ESLint's command line the first file asked of a snapshot and project has the whole project
 * judged at once (the command line host's way: every file's questions asked together, in a few
 * large requests), its files' findings then answered from that. Elsewhere (an editor's ESLint
 * server) a file is judged alone, the whole project only from the second file asked of one
 * snapshot.
 */
const PREFETCH_AT = batch ? 1 : 2
const asked = new Map<string, number>()
const whole = new Map<string, Promise<ReadonlyMap<string, ReadonlyArray<Finding>>>>()
const findingsOf = async (
  key: string,
  judging: Judging,
  cwd: string,
  fileName: string,
): Promise<ReadonlyArray<Finding>> => {
  const own = ownFileOf(cwd)
  const made = whole.get(key)
  if (made !== undefined)
    return own(fileName) ? ((await made).get(fileName) ?? []) : judging.findingsIn(fileName)
  const count = (asked.get(key) ?? 0) + 1
  asked.set(key, count)
  if (count < PREFETCH_AT || !own(fileName)) return judging.findingsIn(fileName)
  // A new snapshot's: the last one's go.
  const prefix = key.slice(0, key.indexOf(":") + 1)
  for (const old of whole.keys()) if (!old.startsWith(prefix)) whole.delete(old)
  const making = judging
    .findings(own)
    .then((found) => Map.groupBy(found, (finding) => finding.fileName))
  whole.set(key, making)
  return (await making).get(fileName) ?? []
}

/** The connection, on the backend the first request names. */
const connectionFor = async ({ backend, fileName }: Asked): Promise<Connection> =>
  connection(packageOf(path.dirname(fileName)), {
    server: backend.server,
    serverRequired: backend.serverRequired,
    ...(backend.connect !== undefined && { connect: connectFrom(backend.connect) }),
  })

const judge = async (request: Asked): Promise<Answer> => {
  const { fileName, text, info } = request
  opened ??= connectionFor(request)
  const open = await opened
  const cwd = packageOf(path.dirname(fileName))
  const known = configsBy.has(cwd)
  if (!known) configsBy.set(cwd, projectsOf(open.api, path.join(cwd, "tsconfig.json")))
  const hosts = hostsFor(info)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const snapshot = await snapshotNow(open, !known || attempt > 0)
    const project = await snapshot.getDefaultProjectForFile(fileName)
    if (project === undefined) return { findings: [] }
    const judging = await hosts.of(snapshot, project, cwd)
    const source = await judging.sourceOf(fileName)
    if (source?.text !== text) {
      // The file changed since the last look (or a kept tree is behind): look again, once.
      for (const each of hostsBy.values()) each.forget([fileName])
      continue
    }
    const key = `${String(info)}:${String(snapshot.id)}:${project.id}`
    const found = await findingsOf(key, judging, cwd, fileName)
    return {
      findings: found.map((finding) => ({
        rule: finding.rule,
        line: finding.start.line + 1,
        column: finding.start.character,
        endLine: finding.end.line + 1,
        endColumn: finding.end.character,
        message: finding.message,
      })),
    }
  }
  return { findings: [], stale: true }
}

/** Why `error` happened, its stack where it has one. */
const told = (error: unknown): string =>
  error instanceof Error ? (error.stack ?? error.message) : String(error)

port.on("message", (message: unknown) => {
  const request = askedOf(message)
  if (request === undefined) {
    answer({ error: "the ESLint bridge's worker was asked something it cannot read" })
    return
  }
  judge(request).then(answer, (error: unknown) => {
    // A connection that failed is tried again on the next request.
    opened = undefined
    answer({ error: told(error) })
  })
})

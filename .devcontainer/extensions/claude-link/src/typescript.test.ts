// typescript.ts on the real server: the workspace's TypeScript 7 (node_modules/.typescript7/tsc,
// the build every type check runs), started here as VS Code's extension starts it, an API session
// opened on it as the link opens one, so an upgrade of TypeScript 7 that changes what the link
// relies on fails here. A file an importer imports is deleted without the server being told, as
// before VS Code's watcher reaches it: the server's own snapshot still reads the importer clean,
// and the answer reports the import gone, from the server's copy and from Claude Code's.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test, type TestContext } from "node:test"
import { pathToFileURL } from "node:url"
import { API } from "@typescript/native/async"
import { Effect, Option, Predicate, Stream, SubscriptionRef } from "effect"

import { diagnosticsOf, importsOf } from "./typescript.ts"

const ROOT = path.join(import.meta.dirname, "../../../..")
const TYPESCRIPT_7 = path.join(ROOT, "node_modules/.typescript7/tsc")

/** The importer's text: a value import, a type import and a dynamic import, of two files. */
const A_TEXT = [
  'import { b } from "./b.ts"',
  'import type {} from "./c.ts"',
  'export const a = b + (await import("./c.ts")).c',
  "",
].join("\n")
const C_TEXT = "export const c = 2\n"

/** A JSON-RPC message, as much of one as the test reads. */
interface Message {
  readonly id?: number | string
  readonly method?: string
  readonly params?: unknown
  readonly result?: unknown
}

/** Whether a value read off the wire is a message (an object; its fields are read as optional). */
const isMessage = (value: unknown): value is Message => Predicate.isObject(value)

/** What ends an LSP frame's headers. */
const HEADERS_END = "\r\n\r\n"

/** The frames complete at the start of `buffer`, read as messages, and the bytes after them. */
const takeFrames = (
  buffer: Buffer,
  found: ReadonlyArray<Message> = [],
): readonly [rest: Buffer, messages: ReadonlyArray<Message>] => {
  const end = buffer.indexOf(HEADERS_END)
  if (end === -1) return [buffer, found]
  const start = end + HEADERS_END.length
  const length = Number(
    /content-length:\s*(?<length>\d+)/iu.exec(buffer.subarray(0, end).toString("ascii"))?.groups
      ?.length,
  )
  if (buffer.length < start + length) return [buffer, found]
  const body: unknown = JSON.parse(buffer.subarray(start, start + length).toString("utf8"))
  return takeFrames(buffer.subarray(start + length), isMessage(body) ? [...found, body] : found)
}

/** A message as an LSP frame. */
const frame = (message: Message): Buffer => {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }), "utf8")
  return Buffer.concat([Buffer.from(`Content-Length: ${String(body.length)}${HEADERS_END}`), body])
}

/** A project of an importer (a.ts) and the two files it imports, and a server's API session on it. */
interface Served {
  readonly api: API<true>
  readonly a: string
  readonly b: string
  readonly c: string
}

/**
 * The workspace's TypeScript 7 started on a project of its own, a file of it open so the server
 * loads its tsconfig's project (as VS Code's tabs do), and an API session opened on it; all of it
 * ended with the test `t`. Requests the server sends are answered with nothing.
 */
const served = async (t: TestContext): Promise<Served> => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "claude-link-typescript-"))
  const [a, b, c] = ["a.ts", "b.ts", "c.ts"].map((name) => path.join(project, name))
  if (a === undefined || b === undefined || c === undefined) throw new Error("no fixture")
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ type: "module" }))
  fs.writeFileSync(
    path.join(project, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        module: "nodenext",
        allowImportingTsExtensions: true,
        skipLibCheck: true,
        types: [],
      },
      include: ["*.ts"],
    }),
  )
  fs.writeFileSync(a, A_TEXT)
  fs.writeFileSync(b, "export const b = 1\n")
  fs.writeFileSync(c, C_TEXT)

  const child = spawn(TYPESCRIPT_7, ["--lsp", "--stdio"], {
    // Its stderr left out: it says "context canceled" as its API session closes.
    stdio: ["pipe", "pipe", "ignore"],
    timeout: 120_000,
  })
  const received = Effect.runSync(SubscriptionRef.make<ReadonlyArray<Message>>([]))
  const send = (message: Message): void => {
    child.stdin.write(frame(message))
  }
  Effect.runFork(
    Stream.fromAsyncIterable<unknown, unknown>(child.stdout, (error) => error).pipe(
      Stream.mapAccum(
        (): Buffer => Buffer.alloc(0),
        (rest, chunk) =>
          takeFrames(
            Buffer.concat([rest, Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))]),
          ),
      ),
      Stream.runForEach((message) =>
        SubscriptionRef.update(received, (all) => [...all, message]).pipe(
          Effect.andThen(
            Effect.sync(() => {
              if (message.method !== undefined && message.id !== undefined) {
                send({ id: message.id, result: null })
              }
            }),
          ),
        ),
      ),
      Effect.ignore,
    ),
  )
  /** The server's answer to the request `id`. */
  const request = async (id: number, method: string, params: unknown): Promise<unknown> => {
    send({ id, method, params })
    const answer = await Effect.runPromise(
      SubscriptionRef.changes(received).pipe(
        Stream.map((all) =>
          all.find((message) => message.id === id && message.method === undefined),
        ),
        Stream.filter(Predicate.isNotUndefined),
        Stream.runHead,
        Effect.timeout(60_000),
      ),
    )
    return Option.getOrUndefined(answer)?.result
  }

  await request(1, "initialize", {
    processId: process.pid,
    rootUri: pathToFileURL(project).href,
    capabilities: {},
  })
  send({ method: "initialized", params: {} })
  send({
    method: "textDocument/didOpen",
    params: {
      textDocument: {
        uri: pathToFileURL(c).href,
        languageId: "typescript",
        version: 1,
        text: C_TEXT,
      },
    },
  })
  const opened = await request(2, "custom/initializeAPISession", {})
  const pipe = Predicate.isObject(opened) ? opened.pipe : undefined
  if (!Predicate.isString(pipe)) throw new TypeError("the server opened no API session")
  const api = await API.fromLSPConnection({ pipe })
  t.after(async () => {
    await api.close()
    child.kill()
    fs.rmSync(project, { recursive: true, force: true })
  })
  return { api, a, b, c }
}

/** The codes of an answer's diagnostics. */
const codesOf = (items: ReadonlyArray<unknown>): ReadonlyArray<unknown> =>
  items.map((item) => (Predicate.isObject(item) ? item.code : undefined))

/** The semantic diagnostics of `file` in the server's own snapshot, as it is. */
const serversOwn = async (api: API<true>, file: string): Promise<ReadonlyArray<unknown>> => {
  await using current = await api.getCurrentLanguageServerSnapshot()
  const project = await current.getDefaultProjectForFile(file)
  if (project === undefined) throw new TypeError(`no project holds ${file}`)
  return await project.program.getSemanticDiagnostics(file)
}

test("an importer's imports resolve to their files, each once, and an answer reads it clean", async (t) => {
  const { api, a, b, c } = await served(t)
  {
    await using current = await api.getCurrentLanguageServerSnapshot()
    const project = await current.getDefaultProjectForFile(a)
    assert.ok(project !== undefined)
    assert.deepEqual(await importsOf(project.program, a), [b, c])
  }
  const answered = await diagnosticsOf(api, a, A_TEXT)
  assert.deepEqual(answered.items, [])
  assert.deepEqual(answered.imports, [b, c])
})

test("a file imported, gone from disk and not yet told to the server, is reported missing", async (t) => {
  const { api, a, b } = await served(t)
  fs.rmSync(b)
  assert.deepEqual(await serversOwn(api, a), [], "the server, never told, reads the importer clean")
  // From the server's copy, and from Claude Code's laid over it.
  const fromServers = await diagnosticsOf(api, a, A_TEXT)
  assert.deepEqual(codesOf(fromServers.items), [2307])
  const fromClaudes = await diagnosticsOf(api, a, A_TEXT.replace("b + ", "b + 1 + "))
  assert.deepEqual(codesOf(fromClaudes.items), [2307])
  assert.deepEqual(await serversOwn(api, a), [], "its snapshot left as it was")
})

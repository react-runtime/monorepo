// The stand-in for the editor that eslintLink.test.ts runs in a process of its own:
// a real TypeScript 7 language server (Effect's build, the package's own `tsc`) spoken to as an
// editor would, and a stand-in eslint-link handing out real API sessions on it (POST /session),
// counting them (GET /count). Apart from ESLint's process, as the real eslint-link is (VS Code's):
// the bridge blocks ESLint's main thread while it waits, so a stand-in there could never answer.
//
//   node eslintLinkStandIn.ts <project folder>    prints the stand-in's port, then serves
import { spawn } from "node:child_process"
import http from "node:http"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { Deferred, Effect, Ref, Stream } from "effect"

/** What ends an LSP frame's headers. */
const HEADERS_END = "\r\n\r\n"

/** A message off the wire, as much of one as the stand-in reads. */
interface Message {
  readonly id?: number
  readonly method?: string
  readonly result?: unknown
}

/** Whether a parsed body is a message. */
const isMessage = (body: unknown): body is Message => typeof body === "object" && body !== null

/** The messages complete at the start of `buffer`, and the bytes after them. */
const takeFrames = (
  buffer: Buffer,
  found: ReadonlyArray<Message> = [],
): readonly [rest: Buffer, messages: ReadonlyArray<Message>] => {
  const end = buffer.indexOf(HEADERS_END)
  if (end === -1) return [buffer, found]
  const length = Number(
    /content-length: (?<length>\d+)/iu.exec(buffer.subarray(0, end).toString())?.groups?.length,
  )
  const stop = end + HEADERS_END.length + length
  if (buffer.length < stop) return [buffer, found]
  const body: unknown = JSON.parse(buffer.subarray(end + HEADERS_END.length, stop).toString())
  return takeFrames(buffer.subarray(stop), isMessage(body) ? [...found, body] : found)
}

/** A message as an LSP frame. */
const frame = (message: object): Buffer => {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }))
  return Buffer.concat([Buffer.from(`Content-Length: ${String(body.length)}${HEADERS_END}`), body])
}

const program = Effect.gen(function* () {
  const root = process.argv[2] ?? process.cwd()
  const server = spawn(
    path.join(import.meta.dirname, "..", "node_modules/.bin/tsc"),
    ["--lsp", "--stdio"],
    { stdio: ["pipe", "pipe", "ignore"], signal: AbortSignal.timeout(600_000) },
  )
  const answers = yield* Ref.make<ReadonlyMap<number, Deferred.Deferred<unknown>>>(new Map())
  const counter = yield* Ref.make(0)
  const sessions = yield* Ref.make(0)

  const send = (message: object): Effect.Effect<void> =>
    Effect.sync(() => {
      server.stdin.write(frame(message))
    })
  /** `method` asked of the server, its result once it answers. */
  const ask = (method: string, params: unknown): Effect.Effect<unknown> =>
    Effect.gen(function* () {
      const id = yield* Ref.updateAndGet(counter, (count) => count + 1)
      const answered = yield* Deferred.make<unknown>()
      yield* Ref.update(answers, (all) => new Map([...all, [id, answered]]))
      yield* send({ id, method, params })
      return yield* Deferred.await(answered)
    })
  /** A message of the server's: an answer to one of ours, or a request of its own answered with nothing. */
  const heard = (message: Message): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (message.id === undefined) return
      if (message.method !== undefined) {
        yield* send({ id: message.id, result: null })
        return
      }
      const answered = (yield* Ref.get(answers)).get(message.id)
      if (answered !== undefined) yield* Deferred.succeed(answered, message.result)
    })

  yield* Effect.forkChild(
    Stream.fromAsyncIterable<unknown, unknown>(server.stdout, (error) => error).pipe(
      Stream.mapAccum(
        (): Buffer => Buffer.alloc(0),
        (rest, chunk) =>
          takeFrames(Buffer.concat([rest, Buffer.isBuffer(chunk) ? chunk : Buffer.alloc(0)])),
      ),
      Stream.runForEach(heard),
      Effect.ignore,
    ),
  )
  yield* ask("initialize", {
    processId: process.pid,
    rootUri: pathToFileURL(root).href,
    capabilities: {},
  })
  yield* send({ method: "initialized", params: {} })

  /** The stand-in eslint-link: a fresh session on that server for each ask, counted. */
  const link = http.createServer((req, res) => {
    req.resume()
    const reply = (body: unknown): void => {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify(body))
    }
    if (req.url === "/count") {
      void Effect.runPromise(Ref.get(sessions)).then((asked) => {
        reply({ asked })
      })
      return
    }
    void Effect.runPromise(
      Ref.update(sessions, (count) => count + 1).pipe(
        Effect.andThen(ask("custom/initializeAPISession", {})),
      ),
    ).then((result) => {
      const pipe: unknown =
        typeof result === "object" && result !== null ? Reflect.get(result, "pipe") : undefined
      reply({ pipe })
    })
  })
  yield* Effect.callback<null>((resume) => {
    link.listen(0, "127.0.0.1", () => {
      resume(Effect.succeed(null))
    })
  })
  const address = link.address()
  if (typeof address !== "object" || address === null) throw new Error("the stand-in has no port")
  process.stdout.write(`${String(address.port)}\n`)
  // Serving until killed: the server's answers are read by a fiber this one keeps alive, and the
  // server ends as its input does, with this process.
  yield* Effect.never
})

await Effect.runPromise(program)

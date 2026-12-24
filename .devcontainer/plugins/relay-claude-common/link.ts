// The relay's server when a VS Code window answers for it: claude-link's POST /link on
// 127.0.0.1:<port>, which answers through the window's own TypeScript 7 server, so the relay starts
// none of its own (two Claude Code sessions' each held 0.5 to 0.8 GB beside VS Code's).
//
// The window answers the requests Claude Code makes (2.1.332: definition, implementation,
// references, hover, a document's symbols, the workspace's, the call hierarchy), the relay's own
// asks for a file's diagnostics (each carrying Claude Code's copy of the file, which the window's
// must read first), and the rules' findings as the window's eslint-link judged them. Everything
// else Claude Code sends is answered here: `initialize` with what the window answers, the
// documents' notifications kept (what each reads), `shutdown` and `exit`.
//
// If the window goes away (a reload, a closed window), the relay starts TypeScript 7 itself, as it
// does without a window, and carries on with it: initialized as the client asked, the open
// documents opened in it, the rules' API session asked of it; every message goes to it after. Once
// the window answers for the folder again and nothing waits on its own server, the relay goes back
// to the window and stops its own a little later (RETIRE_MS), so an answer still on the way
// arrives.
//
// With no server to start, the window answers alone: a request it cannot answer, the window gone,
// is refused, and the next is asked of it again; a window answering for the folder is all it needs,
// TypeScript's extension or not.
import path from "node:path"
import { Deferred, Effect, Option, Predicate, Queue, Ref, Semaphore, Stream } from "effect"
import { API_SESSION, OWN, spawned, type Ended, type Message, type Server } from "#/relay"

/** The requests the window answers, besides the relay's own. */
const ANSWERED = new Set([
  "textDocument/definition",
  "textDocument/implementation",
  "textDocument/references",
  "textDocument/hover",
  "textDocument/documentSymbol",
  "workspace/symbol",
  "textDocument/prepareCallHierarchy",
  "callHierarchy/incomingCalls",
  "callHierarchy/outgoingCalls",
  "textDocument/diagnostic",
])

/** What the relay tells Claude Code its server can do: what the window answers, files sent whole. */
export const CAPABILITIES = Object.freeze({
  textDocumentSync: { openClose: true, change: 1, save: { includeText: false } },
  definitionProvider: true,
  implementationProvider: true,
  referencesProvider: true,
  hoverProvider: true,
  documentSymbolProvider: true,
  workspaceSymbolProvider: true,
  callHierarchyProvider: true,
  diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false },
})

/** How long the window may take to answer a request. */
const ASK_MS = 60_000

/** How long the window may take to say whether it answers for a folder. */
const HELLO_MS = 1500

/** How often the window is asked whether it answers again, while the relay runs its own server. */
const RELINK_MS = Number(process.env.RELAY_CLAUDE_COMMON_RELINK_MS ?? 10_000)

/** How long the relay's own server is kept once the window answers again, for answers on the way. */
const RETIRE_MS = 5000

/** The id of the `initialize` a TypeScript 7 started after the window went away is sent. */
const BOOT = `${OWN}initialize`

/** A document Claude Code opened, as it reads now. */
interface Opened {
  readonly languageId: string
  readonly version: number
  readonly text: string
}

/** What the window said: a result, an error the protocol carries, or nothing, as it is gone. */
type Said =
  | { readonly kind: "result"; readonly result: unknown }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "gone"; readonly reason: string }

/** `value` as an object's fields, none when it is no object. */
const fieldsOf = (value: unknown): Readonly<Record<PropertyKey, unknown>> =>
  Predicate.isObject(value) ? value : {}

/** The document a message is about, if any. */
const uriOf = (message: Message): string | undefined => {
  const { uri } = fieldsOf(message.params?.textDocument)
  return Predicate.isString(uri) ? uri : undefined
}

/** What the window's link said of its own accord: it (re)connected, or which files changed. */
type Heard = "connected" | ReadonlyArray<string>

/**
 * The window's link over its WebSocket: each ask sent with an id of its own and answered by it,
 * what the window says of its own accord heard beside them.
 */
interface Connection {
  /** Asks the window `body` (`{ method, params, text? }`), within `ms`. */
  readonly ask: (body: Readonly<Record<string, unknown>>, ms?: number) => Effect.Effect<Said>
  /** Each (re)connection, and each change of files' diagnostics the window tells of. */
  readonly heard: Stream.Stream<Heard>
  readonly close: Effect.Effect<void>
}

/** A message's JSON, or nothing. */
const parsed = (data: unknown): unknown => {
  try {
    return JSON.parse(String(data))
  } catch {
    return undefined
  }
}

/**
 * The link to the window on `port`: its socket opened on the first ask, and again on an ask after
 * it closed; an ask while no window answers is told it is gone, as is each ask waiting when the
 * socket closes.
 */
const connection = (port: number): Effect.Effect<Connection> =>
  Effect.gen(function* () {
    const current = yield* Ref.make<WebSocket | undefined>(undefined)
    const waiting = yield* Ref.make<ReadonlyMap<number, Deferred.Deferred<Said>>>(new Map())
    const counter = yield* Ref.make(0)
    const heard = yield* Queue.unbounded<Heard>()
    /** One socket opened at a time: asks at once share it. */
    const opening = Semaphore.makeUnsafe(1)

    /** Each ask waiting told the window is gone: its socket closed. */
    const closed = (reason: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        yield* Ref.set(current, undefined)
        const all = yield* Ref.getAndSet(waiting, new Map())
        yield* Effect.forEach(all.values(), (deferred) =>
          Deferred.succeed(deferred, { kind: "gone", reason }),
        )
      })

    /** A message of the window's: the answer to an ask, or a change it tells of. */
    const message = (data: unknown): Effect.Effect<void> =>
      Effect.gen(function* () {
        const said = fieldsOf(parsed(data))
        const { id } = said
        if (typeof id === "number") {
          const deferred = (yield* Ref.get(waiting)).get(id)
          if (deferred === undefined) return
          yield* Ref.update(waiting, (all) => new Map([...all].filter(([key]) => key !== id)))
          yield* Deferred.succeed(
            deferred,
            Predicate.isString(said.error)
              ? { kind: "error", message: said.error }
              : { kind: "result", result: said.result },
          )
          return
        }
        if (said.event === "changed" && Array.isArray(said.uris)) {
          yield* Queue.offer(heard, said.uris.filter(Predicate.isString))
        }
      })

    /** The socket, opened unless it is open; none when no window answers within HELLO_MS. */
    const opened: Effect.Effect<WebSocket | undefined> = Semaphore.withPermit(
      opening,
      Effect.gen(function* () {
        const open = yield* Ref.get(current)
        if (open?.readyState === WebSocket.OPEN) return open
        const made = yield* Effect.callback<WebSocket | undefined>((resume) => {
          const socket = new WebSocket(`ws://127.0.0.1:${String(port)}/link`)
          const onOpen = (): void => {
            socket.removeEventListener("error", onError)
            resume(Effect.succeed(socket))
          }
          const onError = (): void => {
            socket.removeEventListener("open", onOpen)
            resume(Effect.succeed(undefined))
          }
          socket.addEventListener("open", onOpen, { once: true })
          socket.addEventListener("error", onError, { once: true })
          socket.addEventListener("message", (event) => {
            Effect.runFork(message(event.data))
          })
          socket.addEventListener("close", () => {
            Effect.runFork(
              Effect.gen(function* () {
                if ((yield* Ref.get(current)) === socket) {
                  yield* closed("the VS Code window closed the link")
                }
              }),
            )
          })
          // Not opened in time: closed, its listeners with it.
          return Effect.sync(() => {
            socket.close()
          })
        }).pipe(Effect.timeoutOption(HELLO_MS), Effect.map(Option.getOrUndefined))
        if (made === undefined) return made
        yield* Ref.set(current, made)
        yield* Queue.offer(heard, "connected")
        return made
      }),
    )

    return {
      ask: (body, ms = ASK_MS) =>
        Effect.gen(function* () {
          const socket = yield* opened
          if (socket === undefined) {
            return { kind: "gone", reason: `no VS Code window answers on port ${String(port)}` }
          }
          const id = yield* Ref.updateAndGet(counter, (count) => count + 1)
          const deferred = yield* Deferred.make<Said>()
          yield* Ref.update(waiting, (all) => new Map([...all, [id, deferred]]))
          socket.send(JSON.stringify({ ...body, id }))
          const said = yield* Deferred.await(deferred).pipe(Effect.timeoutOption(ms))
          yield* Ref.update(waiting, (all) => new Map([...all].filter(([key]) => key !== id)))
          return Option.getOrElse(said, (): Said => ({
            kind: "error",
            message: `the VS Code window did not answer within ${String(ms / 1000)} s`,
          }))
        }),
      heard: Stream.fromQueue(heard),
      close: Effect.gen(function* () {
        const open = yield* Ref.get(current)
        yield* Ref.set(current, undefined)
        open?.close()
      }),
    }
  })

/**
 * Whether the VS Code window on `port` answers for `folder`: a claude-link that has `folder` among
 * its workspace's folders, and the TypeScript 7 extension unless `typescript` is false.
 */
export const answersFor = async (
  port: number,
  folder: string,
  typescript = true,
): Promise<boolean> => {
  const said = await Effect.runPromise(
    Effect.gen(function* () {
      const link = yield* connection(port)
      const hello = yield* link.ask({ method: "link/hello" }, HELLO_MS)
      yield* link.close
      return hello
    }),
  )
  if (said.kind !== "result") return false
  const hello = fieldsOf(said.result)
  const { folders } = hello
  return (
    (!typescript || hello.typescript === true) &&
    Array.isArray(folders) &&
    folders.some(
      (root) =>
        Predicate.isString(root) && (folder === root || folder.startsWith(`${root}${path.sep}`)),
    )
  )
}

/**
 * The window on `port` as the relay's server; TypeScript 7 (`executable` with `args`) once the
 * window goes away, none when `executable` is undefined (the window asked again each request).
 */
export const linked = (
  port: number,
  executable: string | undefined,
  args: ReadonlyArray<string>,
  folder = process.cwd(),
): Effect.Effect<Server> =>
  Effect.gen(function* () {
    /** The window's link, over its WebSocket. */
    const link = yield* connection(port)
    /** What the relay is told, as the window or the started server answers. */
    const out = yield* Queue.unbounded<Message>()
    /** The requests the window is asked, one at a time to start, answered as they come. */
    const requests = yield* Queue.unbounded<Message>()
    const done = yield* Deferred.make<Ended>()
    /** The documents Claude Code opened, by their uri. */
    const opened = yield* Ref.make<ReadonlyMap<string, Opened>>(new Map())
    /** The client's `initialize`, for a server started later. */
    const initialize = yield* Ref.make<Message | undefined>(undefined)
    /** TypeScript 7, while the window is gone. */
    const own = yield* Ref.make<Option.Option<Server>>(Option.none())
    /** Each TypeScript 7 started, for its messages to be passed on and its end heard. */
    const started = yield* Queue.unbounded<Server>()
    /** The requests sent to the relay's own server not answered yet. */
    const waiting = yield* Ref.make(0)
    /** One start at a time: requests failing together start one server. */
    const starting = Semaphore.makeUnsafe(1)

    const reply = (id: Message["id"], result: unknown): Effect.Effect<void> =>
      Queue.offer(out, { jsonrpc: "2.0", id, result }).pipe(Effect.asVoid)
    const refuse = (id: Message["id"], code: number, message: string): Effect.Effect<void> =>
      Queue.offer(out, { jsonrpc: "2.0", id, error: { code, message } }).pipe(Effect.asVoid)

    /** `message` sent to `server`, counted while a request it has not answered. */
    const toOwn = (server: Server, message: Message): Effect.Effect<void> =>
      (message.id !== undefined && message.method !== undefined
        ? Ref.update(waiting, (count) => count + 1)
        : Effect.void
      ).pipe(Effect.andThen(server.send(message)))

    /** TypeScript 7 (`own`) started, initialized as the client asked, with the open documents. */
    const fallBack = (reason: string, ownExecutable: string): Effect.Effect<Server> =>
      Semaphore.withPermit(starting, startOwn(reason, ownExecutable))

    /** TypeScript 7 started, unless it was. */
    const startOwn = (reason: string, ownExecutable: string): Effect.Effect<Server> =>
      Effect.gen(function* () {
        const already = yield* Ref.get(own)
        if (Option.isSome(already)) return already.value
        process.stderr.write(
          `relay-claude-common: the VS Code window went away (${reason}): starting TypeScript 7\n`,
        )
        const server = yield* spawned(ownExecutable, args)
        yield* Ref.set(own, Option.some(server))
        yield* Queue.offer(started, server)
        const asked = yield* Ref.get(initialize)
        yield* toOwn(server, {
          jsonrpc: "2.0",
          id: BOOT,
          method: "initialize",
          params: asked?.params ?? { processId: process.pid, rootUri: null, capabilities: {} },
        })
        yield* server.send({ jsonrpc: "2.0", method: "initialized", params: {} })
        const documents = yield* Ref.get(opened)
        yield* Effect.forEach(documents, ([uri, document]) =>
          server.send({
            jsonrpc: "2.0",
            method: "textDocument/didOpen",
            params: { textDocument: { uri, ...document } },
          }),
        )
        // The rules' session again, on this server: the relay reads the answer as it read the window's.
        yield* toOwn(server, {
          jsonrpc: "2.0",
          id: API_SESSION,
          method: "custom/initializeAPISession",
          params: {},
        })
        return server
      })

    /** What a document notification changes in what the documents read. */
    const keep = (message: Message): Effect.Effect<void> => {
      const uri = uriOf(message)
      if (uri === undefined) return Effect.void
      const document = fieldsOf(message.params?.textDocument)
      switch (message.method) {
        case "textDocument/didOpen": {
          const { languageId, version, text } = document
          return Ref.update(
            opened,
            (all) =>
              new Map([
                ...all,
                [
                  uri,
                  {
                    languageId: Predicate.isString(languageId) ? languageId : "typescript",
                    version: typeof version === "number" ? version : 0,
                    text: Predicate.isString(text) ? text : "",
                  },
                ],
              ]),
          )
        }
        case "textDocument/didChange": {
          const { contentChanges } = message.params ?? {}
          const last: unknown = Array.isArray(contentChanges) ? contentChanges.at(-1) : undefined
          const { text } = fieldsOf(last)
          const { version } = document
          return Ref.update(opened, (all) => {
            const before = all.get(uri)
            if (before === undefined || !Predicate.isString(text)) return all
            return new Map([
              ...all,
              [
                uri,
                {
                  ...before,
                  text,
                  version: typeof version === "number" ? version : before.version,
                },
              ],
            ])
          })
        }
        case "textDocument/didClose": {
          return Ref.update(opened, (all) => new Map([...all].filter(([key]) => key !== uri)))
        }
        case undefined:
        default: {
          return Effect.void
        }
      }
    }

    /** A request the window answers: asked of it, or of TypeScript 7 once the window is gone. */
    const answer = (message: Message): Effect.Effect<void> =>
      Effect.gen(function* () {
        const ownServer = yield* Ref.get(own)
        if (Option.isSome(ownServer)) {
          yield* toOwn(ownServer.value, message)
          return
        }
        const uri = uriOf(message)
        const text = uri === undefined ? undefined : (yield* Ref.get(opened)).get(uri)?.text
        const said = yield* link.ask({ method: message.method, params: message.params, text })
        switch (said.kind) {
          case "result": {
            yield* reply(message.id, said.result)
            return
          }
          case "error": {
            yield* refuse(message.id, -32_603, said.message)
            return
          }
          case "gone": {
            if (executable === undefined) {
              yield* refuse(
                message.id,
                -32_603,
                `the VS Code window is gone (${said.reason}): asked again on the next request`,
              )
              return
            }
            const server = yield* fallBack(said.reason, executable)
            yield* toOwn(server, message)
          }
        }
      })

    /** A message of the relay's, answered here, by the window, or by TypeScript 7 once it is gone. */
    const send = (message: Message): Effect.Effect<void> =>
      Effect.gen(function* () {
        yield* keep(message)
        const ownServer = yield* Ref.get(own)
        if (Option.isSome(ownServer)) {
          yield* toOwn(ownServer.value, message)
          return
        }
        switch (message.method) {
          case "initialize": {
            yield* Ref.set(initialize, message)
            yield* reply(message.id, {
              capabilities: CAPABILITIES,
              serverInfo: {
                name:
                  executable === undefined
                    ? "the VS Code window's language servers (claude-link)"
                    : "TypeScript 7, through the VS Code window (claude-link)",
              },
            })
            return
          }
          case "shutdown": {
            yield* reply(message.id, null)
            return
          }
          case "exit": {
            yield* Deferred.succeed(done, { code: 0, signal: null })
            return
          }
          case undefined:
          default: {
            if (message.method === undefined || message.id === undefined) return
            if (ANSWERED.has(message.method)) {
              yield* Queue.offer(requests, message)
              return
            }
            yield* refuse(
              message.id,
              -32_601,
              `${message.method} is not answered through the VS Code window`,
            )
          }
        }
      })

    // The window's answers, each request asked as it comes.
    yield* Effect.forkChild(
      Stream.fromQueue(requests).pipe(
        Stream.mapEffect(answer, { concurrency: "unbounded" }),
        Stream.runDrain,
      ),
    )
    // Each TypeScript 7 started: its messages to the relay (its answer to the `initialize` sent it
    // here aside), each answer counted off what waits on it; its end the relay's while it is the
    // relay's server, and nobody's once the relay went back to the window.
    yield* Effect.forkChild(
      Stream.fromQueue(started).pipe(
        Stream.mapEffect(
          (server) =>
            Effect.all(
              [
                Stream.runForEach(server.messages, (message) =>
                  (message.id !== undefined && message.method === undefined
                    ? Ref.update(waiting, (count) => Math.max(0, count - 1))
                    : Effect.void
                  ).pipe(
                    Effect.andThen(
                      message.id === BOOT
                        ? Effect.void
                        : Queue.offer(out, message).pipe(Effect.asVoid),
                    ),
                  ),
                ).pipe(Effect.ignore),
                server.ended.pipe(
                  Effect.flatMap((ended) =>
                    Effect.gen(function* () {
                      const current = yield* Ref.get(own)
                      if (Option.isSome(current) && current.value === server) {
                        yield* Deferred.succeed(done, ended)
                      }
                    }),
                  ),
                ),
              ],
              { concurrency: "unbounded" },
            ),
          { concurrency: "unbounded" },
        ),
        Stream.runDrain,
      ),
    )

    /** Back to the window, when it answers again and nothing waits on the relay's own server. */
    const relink = Effect.gen(function* () {
      const current = yield* Ref.get(own)
      if (Option.isNone(current) || (yield* Ref.get(waiting)) > 0) return
      const answers = yield* Effect.promise(async () => answersFor(port, folder))
      if (!answers || (yield* Ref.get(waiting)) > 0) return
      yield* Ref.set(own, Option.none())
      yield* Ref.set(waiting, 0)
      process.stderr.write(
        `relay-claude-common: the VS Code window answers for ${folder} again: back to it, TypeScript 7 of its own stopped\n`,
      )
      yield* Effect.forkChild(Effect.sleep(RETIRE_MS).pipe(Effect.andThen(current.value.end)))
    })
    yield* Effect.forkChild(Effect.sleep(RELINK_MS).pipe(Effect.andThen(relink), Effect.forever))

    /** The files whose diagnostics the window says changed, for the relay to ask again. */
    const changedFiles = yield* Queue.unbounded<string>()
    // * What the window tells of: a file whose diagnostics changed is asked again, a report that came after the
    // * answer, or an edit in the window; on each (re)connection every open file is, as what changed
    // * while the link was down was told to no one.
    yield* Effect.forkChild(
      Stream.runForEach(link.heard, (heard) =>
        Effect.gen(function* () {
          const files = heard === "connected" ? [...(yield* Ref.get(opened)).keys()] : heard
          yield* Effect.forEach(files, (uri) => Queue.offer(changedFiles, uri))
        }),
      ),
    )

    return {
      linked: Ref.get(own).pipe(Effect.map(Option.isNone)),
      // The rules' findings as the window's eslint-link shows them, none once the window is gone.
      findings: (uri, known) =>
        Effect.gen(function* () {
          const gone = Option.isSome(yield* Ref.get(own))
          const said = gone
            ? undefined
            : yield* link.ask({ method: "link/rules", params: { uri, known } })
          return said?.kind === "result" && Array.isArray(said.result) ? said.result : undefined
        }),
      send,
      changed: Stream.fromQueue(changedFiles),
      end: Effect.gen(function* () {
        yield* link.close
        const ownServer = yield* Ref.get(own)
        if (Option.isSome(ownServer)) yield* ownServer.value.end
        else yield* Deferred.succeed(done, { code: 0, signal: null })
      }),
      messages: Stream.fromQueue(out),
      ended: Deferred.await(done),
    }
  })

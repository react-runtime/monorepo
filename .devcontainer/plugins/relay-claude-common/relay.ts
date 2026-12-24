// The relay between Claude Code and TypeScript 7's language server. TypeScript 7 (`tsc --lsp
// --stdio`) reports a file's errors only when asked (`textDocument/diagnostic`, LSP 3.17's pull
// diagnostics) and pushes none, and Claude Code's client only takes pushed ones
// (`textDocument/publishDiagnostics`): an error in
// an edited file was never reported. This passes every message on as it is, in both directions, and:
// - adds the pull capability to the client's `initialize`, so the server serves the requests;
// - after a file is opened, changed or saved (once its changes have settled, SETTLE), asks the
//   server for its errors under ids of its own and hands them to the client as a
//   `publishDiagnostics`; a file closed meanwhile is not asked about;
// - answers the server's `workspace/diagnostic/refresh` itself, as the client never asked for it,
//   and asks again for every open file;
// - exits 0 once the client asked the server to shut down (TypeScript 7 exits 1 even then);
// - reports the rules on TypeScript 7 beside the server's errors, the rule sets each package's
//   analyze.config.ts names: once the client is initialized, asks the server for an API session
//   (custom/initializeAPISession) and judges, over the server's own snapshots, each TypeScript file
//   whose report comes back. A file's push holds the server's diagnostics and the rules' together,
//   as a push replaces all a file had; the server's are pushed as they come, the rules' once
//   judged, a file's kept trees dropped as the client says it changed. The analysis is loaded only
//   then, so a relay that cannot load it (the plugin runs Node with the workspace's
//   `workspace-source` condition, to read its sources) still relays the server's errors, saying why
//   on stderr.
//
// - speaks to a VS Code window's TypeScript 7 instead of starting its own when
//   the window's claude-link answers for this folder (main.ts's --link, link.ts): the server is
//   then a `Server` the window answers for, TypeScript 7 started only if the window goes away.
//
//   node main.ts [--link=<port>] <the server's executable> [its arguments...]   (--lsp --stdio unless given)
//
// An Effect program: the client's messages, the server's and the files' changes are streams, each
// file's changes settled apart (Stream.groupByKey, Stream.debounce), its state in Refs. Logs go to
// stderr alone: stdout carries the protocol.
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { Effect, Option, Predicate, Queue, Ref, Stream } from "effect"
import type { Finding, Session } from "@react-runtime/common-eslint-config/analysis"

/** A JSON-RPC message, as much of one as the relay reads. */
export interface Message {
  readonly jsonrpc?: string
  // Undefined allowed: a message answering another passes its id on as it came.
  readonly id?: number | string | undefined
  readonly method?: string
  readonly params?: Readonly<Record<string, unknown>>
  readonly result?: unknown
  readonly error?: unknown
}

/** How long after a file's last change its errors are asked for. */
export const SETTLE = "150 millis"

/** The prefix of the ids the relay's own requests carry, apart from the client's. */
export const OWN = "relay-claude-common:"

/** The id of the relay's request for an API session on the server. */
export const API_SESSION = `${OWN}api-session`

/** The files the rules judge. */
const TYPESCRIPT = /\.(?:cts|mts|ts|tsx)$/u

/**
 * A rule's finding as an LSP diagnostic: an error, as the ESLint rule reported it; its source the
 * rule set's name and its code the rule's own, its full name split (as the host's ruleParts does,
 * written here so the relay's bundle holds none of the host, loaded only as it is needed).
 */
export const diagnosticOf = (finding: Finding): Readonly<Record<string, unknown>> => {
  const slash = finding.rule.lastIndexOf("/")
  return {
    range: { start: finding.start, end: finding.end },
    // An error, or information (3), as LSP numbers them.
    severity: finding.severity === "information" ? 3 : 1,
    source: slash === -1 ? finding.rule : finding.rule.slice(0, slash),
    code: finding.rule.slice(slash + 1),
    message: finding.message,
  }
}

/** What ends an LSP frame's headers. */
const HEADERS_END = "\r\n\r\n"

/** A file's change, which a later one within SETTLE replaces: opened or changed, or closed. */
interface Change {
  readonly uri: string
  readonly closed: boolean
}

/** Whether a value read off the wire is a message (an object; its fields are read as optional). */
export const isMessage = (value: unknown): value is Message => Predicate.isObject(value)

/** `value` as an object's fields, none when it is no object. */
const fieldsOf = (value: unknown): Readonly<Record<PropertyKey, unknown>> =>
  Predicate.isObject(value) ? value : {}

/** What a frame read off the wire held: a message, or a body that is none (its start kept). */
export type Read =
  | { readonly kind: "message"; readonly message: Message }
  | { readonly kind: "unreadable"; readonly body: string }

/** How much of an unreadable body is kept, for the line saying it was passed over. */
const UNREADABLE_SHOWN = 120

/** A frame's body read: a message, or unreadable when it is no JSON or JSON that is no object. */
const readBody = (text: string): Read => {
  try {
    const body: unknown = JSON.parse(text)
    if (isMessage(body)) return { kind: "message", message: body }
  } catch {
    // Read as unreadable below.
  }
  return { kind: "unreadable", body: text.slice(0, UNREADABLE_SHOWN) }
}

/**
 * The frames complete at the start of `buffer`, in order, and the bytes after them: LSP frames
 * (`Content-Length` headers, then a body of that many bytes), each read as a message or as
 * unreadable, so one bad body costs that frame alone. A frame without its length is passed over.
 */
export const takeFrames = (
  buffer: Buffer,
  found: ReadonlyArray<Read> = [],
): readonly [rest: Buffer, reads: ReadonlyArray<Read>] => {
  const end = buffer.indexOf(HEADERS_END)
  if (end === -1) return [buffer, found]
  const start = end + HEADERS_END.length
  const length = /content-length:\s*(?<length>\d+)/iu.exec(
    buffer.subarray(0, end).toString("ascii"),
  )?.groups?.length
  if (length === undefined) return takeFrames(buffer.subarray(start), found)
  const stop = start + Number(length)
  if (buffer.length < stop) return [buffer, found]
  const read = readBody(buffer.subarray(start, stop).toString("utf8"))
  return takeFrames(buffer.subarray(stop), [...found, read])
}

/** A message as an LSP frame. */
export const frame = (message: Message): Buffer => {
  const body = Buffer.from(JSON.stringify(message), "utf8")
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}${HEADERS_END}`, "ascii"), body])
}

/**
 * The messages a byte stream carries, as each completes. A frame that is no message is passed over
 * with a line on stderr naming `from`, and the stream reads on: a body that is no JSON had ended
 * this direction of the relay, silently, before.
 */
export const messagesOf = (
  input: AsyncIterable<unknown>,
  from = "the other side",
): Stream.Stream<Message, unknown> =>
  Stream.fromAsyncIterable<unknown, unknown>(input, (error) => error).pipe(
    Stream.mapAccum(
      (): Buffer => Buffer.alloc(0),
      (rest, chunk) =>
        takeFrames(
          Buffer.concat([rest, Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))]),
        ),
    ),
    Stream.tap((read) =>
      read.kind === "unreadable"
        ? Effect.sync(() => {
            process.stderr.write(
              `relay-claude-common: a frame from ${from} that is no message was passed over: ${read.body}\n`,
            )
          })
        : Effect.void,
    ),
    Stream.filter((read) => read.kind === "message"),
    Stream.map((read) => read.message),
  )

/** The client's `initialize` with pull diagnostics added, unless it declared them itself. */
export const withPullDiagnostics = (message: Message): Message => {
  const params = message.params ?? {}
  const capabilities = fieldsOf(params.capabilities)
  const textDocument = fieldsOf(capabilities.textDocument)
  if (textDocument.diagnostic !== undefined) return message
  return {
    ...message,
    params: {
      ...params,
      capabilities: {
        ...capabilities,
        textDocument: { ...textDocument, diagnostic: { dynamicRegistration: false } },
      },
    },
  }
}

/** The document a message is about, if any. */
const uriOf = (message: Message): string | undefined => {
  const { uri } = fieldsOf(message.params?.textDocument)
  return Predicate.isString(uri) ? uri : undefined
}

/** How the server ended: its exit code and signal, or its failure to start. */
export interface Ended {
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
  readonly failed?: string
}

/**
 * The server the relay speaks to: what it is sent, what it says, and how it ends. TypeScript 7's,
 * started by the relay (spawned), or a VS Code window's answering for it.
 */
export interface Server {
  /** Sends a message to the server. */
  readonly send: (message: Message) => Effect.Effect<void>
  /** The client's input ended: nothing more is sent. */
  readonly end: Effect.Effect<void>
  /** The server's messages, as they come. */
  readonly messages: Stream.Stream<Message, unknown>
  /** How the server ended, once it has. */
  readonly ended: Effect.Effect<Ended>
  /**
   * The rules' findings in the file at `uri` as the server's side already judged them, once they
   * differ from `known`, the diagnostics last pushed (none when it cannot say): a VS Code window
   * whose eslint-link judges them, so the relay opens no session of its own to judge them again.
   * Without it the relay judges them over an API session on the server.
   */
  readonly findings?: (
    uri: string,
    known: ReadonlyArray<unknown>,
  ) => Effect.Effect<ReadonlyArray<unknown> | undefined>
  /**
   * Whether `findings` answers now: the window's link up (link.ts). A server it does not hold
   * leaves the rules to the relay's session, if it has one.
   */
  readonly linked?: Effect.Effect<boolean>
  /**
   * The files whose diagnostics the server's side says changed after it answered for them: a VS
   * Code window's reports that came late, or edits in the window. Each open one is asked again and
   * pushed, as after a change.
   */
  readonly changed?: Stream.Stream<string>
}

/** The server `executable`, started with `args`, spoken to over its stdin and stdout. */
export const spawned = (executable: string, args: ReadonlyArray<string>): Effect.Effect<Server> =>
  Effect.sync(() => {
    const server = spawn(executable, args, { stdio: ["pipe", "pipe", "inherit"] })
    // Heard from the start, as it may end before the relay waits for it.
    const exit = new Promise<Ended>((resolve) => {
      server.once("exit", (code, signal) => {
        resolve({ code, signal })
      })
      server.once("error", (error) => {
        resolve({ code: 1, signal: null, failed: error.message })
      })
    })
    return {
      send: (message) =>
        Effect.sync(() => {
          server.stdin.write(frame(message))
        }),
      end: Effect.sync(() => {
        server.stdin.end()
      }),
      messages: messagesOf(server.stdout, "the server"),
      ended: Effect.promise(async () => exit),
    }
  })

/**
 * Relays between the client (this process's stdin and stdout) and the server `executable` started
 * with `args`, until the server ends; the exit code the relay reports.
 */
export const relay = (executable: string, args: ReadonlyArray<string>): Effect.Effect<number> =>
  relayTo(spawned(executable, args))

/**
 * Relays between the client (this process's stdin and stdout) and the server `start` gives, until
 * the server ends; the exit code the relay reports.
 */
export const relayTo = (start: Effect.Effect<Server>): Effect.Effect<number> =>
  Effect.gen(function* () {
    const server = yield* start

    /** The open files. */
    const open = yield* Ref.make<ReadonlySet<string>>(new Set())
    /** The relay's requests in flight: the file each asks about, by its id. */
    const asked = yield* Ref.make<ReadonlyMap<string, string>>(new Map())
    const counter = yield* Ref.make(0)
    /** Whether the client asked the server to shut down: its exit then is no crash. */
    const shutdown = yield* Ref.make(false)
    /** The files' changes, settled one file at a time before its errors are asked for. */
    const changes = yield* Queue.unbounded<Change>()
    /** The rules' session on the server, once it opened one. */
    const rules = yield* Ref.make<Session | undefined>(undefined)
    /** Each open file's last diagnostics: the server's, and the rules'. */
    const theirs = yield* Ref.make<ReadonlyMap<string, ReadonlyArray<unknown>>>(new Map())
    const ours = yield* Ref.make<ReadonlyMap<string, ReadonlyArray<unknown>>>(new Map())
    /** The files to judge, as their reports come back. */
    const judging = yield* Queue.unbounded<string>()
    /** The latest judging of each file: an older one finishing later is dropped. */
    const latest = yield* Ref.make<ReadonlyMap<string, number>>(new Map())

    const toServer = (message: Message): Effect.Effect<void> => server.send(message)
    const toClient = (message: Message): Effect.Effect<void> =>
      Effect.sync(() => {
        process.stdout.write(frame(message))
      })
    const changed = (uri: string): Effect.Effect<void> =>
      Ref.update(open, (files) => new Set([...files, uri])).pipe(
        Effect.andThen(Queue.offer(changes, { uri, closed: false })),
      )

    /** `uri`'s diagnostics pushed to the client: the server's and the rules', together. */
    const publish = (uri: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        const reported = (yield* Ref.get(theirs)).get(uri) ?? []
        const judged = (yield* Ref.get(ours)).get(uri) ?? []
        yield* toClient({
          jsonrpc: "2.0",
          method: "textDocument/publishDiagnostics",
          params: { uri, diagnostics: [...reported, ...judged] },
        })
      })

    /** Drops the kept trees of the file at `uri`: the client says it changed. */
    const forget = (uri: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        const session = yield* Ref.get(rules)
        if (session !== undefined && uri.startsWith("file:")) session.forget(fileURLToPath(uri))
      })

    /** The file at `uri` judged by the rules, its push renewed when what they found changed. */
    const judge = (uri: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        const stored = yield* Ref.get(rules)
        if (!uri.startsWith("file:") || !TYPESCRIPT.test(uri)) return
        // The server's side judges them while it can (the window linked), else the relay's session.
        const viaServer =
          server.findings !== undefined && (server.linked === undefined || (yield* server.linked))
        const session = viaServer ? undefined : stored
        if (session === undefined && !viaServer) return
        const turn = yield* Ref.updateAndGet(counter, (count) => count + 1)
        yield* Ref.update(latest, (all) => new Map([...all, [uri, turn]]))
        const known = (yield* Ref.get(ours)).get(uri) ?? []
        // Judged here over the session when there is one, else read off the server's side.
        const remote = viaServer ? yield* server.findings(uri, known) : undefined
        const found: Option.Option<ReadonlyArray<unknown>> =
          session === undefined
            ? Option.fromUndefinedOr(remote)
            : yield* Effect.tryPromise({
                try: async () => session.findingsIn(fileURLToPath(uri)),
                catch: (error) => error,
              }).pipe(
                Effect.map((findings) => findings.map(diagnosticOf)),
                Effect.tapError((error) =>
                  Effect.sync(() => {
                    process.stderr.write(
                      `relay-claude-common: the rules on ${uri} failed: ${String(error)}\n`,
                    )
                  }),
                ),
                Effect.option,
              )
        if (
          Option.isNone(found) ||
          (yield* Ref.get(latest)).get(uri) !== turn ||
          !(yield* Ref.get(open)).has(uri)
        )
          return
        const diagnostics = found.value
        const before = known
        if (JSON.stringify(before) === JSON.stringify(diagnostics)) return
        yield* Ref.update(ours, (all) => new Map([...all, [uri, diagnostics]]))
        yield* publish(uri)
      })

    /** The server's answer to the relay's request for an API session: the rules' session opened. */
    const openRules = (message: Message): Effect.Effect<void> =>
      Effect.gen(function* () {
        const { pipe } = fieldsOf(message.result)
        if (!Predicate.isString(pipe)) {
          process.stderr.write(
            `relay-claude-common: the server opened no API session (${JSON.stringify(message.error ?? message.result ?? null)}): the rules' findings are not reported\n`,
          )
          return
        }
        const session = yield* Effect.tryPromise({
          try: async () => {
            const { connect } = await import("@react-runtime/common-eslint-config/analysis")
            return connect(pipe)
          },
          catch: (error) => error,
        }).pipe(
          Effect.tapError((error) =>
            Effect.sync(() => {
              process.stderr.write(
                `relay-claude-common: the rules could not start: ${String(error)}: their findings are not reported\n`,
              )
            }),
          ),
          Effect.option,
        )
        if (Option.isNone(session)) return
        yield* Ref.set(rules, session.value)
        // The files already open judged at once.
        const files = yield* Ref.get(open)
        yield* Effect.forEach(files, (uri) => Queue.offer(judging, uri))
      })

    /** Asks the server for `uri`'s errors, unless it was closed meanwhile. */
    const ask = (uri: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (!(yield* Ref.get(open)).has(uri)) return
        const id = `${OWN}${String(yield* Ref.updateAndGet(counter, (count) => count + 1))}`
        yield* Ref.update(asked, (all) => new Map([...all, [id, uri]]))
        yield* toServer({
          jsonrpc: "2.0",
          id,
          method: "textDocument/diagnostic",
          params: { textDocument: { uri } },
        })
      })

    /** A message of the client's, passed on, the relay's part done beside it. */
    const fromClient = (message: Message): Effect.Effect<void> => {
      const uri = uriOf(message)
      switch (message.method) {
        case "initialize": {
          return toServer(withPullDiagnostics(message))
        }
        // The client ready, the rules' API session asked for.
        // A server whose side judges the rules (`findings`) is asked for no session of its own.
        case "initialized": {
          if (server.findings !== undefined) return toServer(message)
          return toServer(message).pipe(
            Effect.andThen(
              toServer({
                jsonrpc: "2.0",
                id: API_SESSION,
                method: "custom/initializeAPISession",
                params: {},
              }),
            ),
          )
        }
        case "shutdown": {
          return Ref.set(shutdown, true).pipe(Effect.andThen(toServer(message)))
        }
        case "textDocument/didOpen":
        case "textDocument/didChange":
        case "textDocument/didSave": {
          return uri === undefined
            ? toServer(message)
            : forget(uri).pipe(Effect.andThen(toServer(message)), Effect.andThen(changed(uri)))
        }
        case "workspace/didChangeWatchedFiles": {
          const { changes: watched } = message.params ?? {}
          const uris = (Array.isArray(watched) ? watched : [])
            .map((change) => fieldsOf(change).uri)
            .filter(Predicate.isString)
          return Effect.forEach(uris, forget).pipe(Effect.andThen(toServer(message)))
        }
        case "textDocument/didClose": {
          if (uri === undefined) return toServer(message)
          return forget(uri).pipe(
            Effect.andThen(toServer(message)),
            Effect.andThen(
              Ref.update(open, (files) => new Set([...files].filter((file) => file !== uri))),
            ),
            Effect.andThen(
              Effect.all([
                Ref.update(theirs, (all) => new Map([...all].filter(([key]) => key !== uri))),
                Ref.update(ours, (all) => new Map([...all].filter(([key]) => key !== uri))),
              ]),
            ),
            Effect.andThen(Queue.offer(changes, { uri, closed: true })),
            Effect.andThen(
              toClient({
                jsonrpc: "2.0",
                method: "textDocument/publishDiagnostics",
                params: { uri, diagnostics: [] },
              }),
            ),
          )
        }
        case undefined:
        default: {
          return toServer(message)
        }
      }
    }

    /** The answer to one of the relay's own asks: the file's errors pushed to the client. */
    const answered = (id: string, uri: string, message: Message): Effect.Effect<void> =>
      Effect.gen(function* () {
        yield* Ref.update(asked, (all) => new Map([...all].filter(([key]) => key !== id)))
        if (message.error !== undefined) {
          process.stderr.write(
            `relay-claude-common: diagnostics of ${uri} refused: ${JSON.stringify(message.error)}\n`,
          )
          return
        }
        if (!(yield* Ref.get(open)).has(uri)) return
        const report = fieldsOf(message.result)
        // "unchanged" since the last report: what the client has stands, the rules' judged again
        // (a change elsewhere may change what they find here).
        if (report.kind === "full") {
          const { items } = report
          yield* Ref.update(
            theirs,
            (all) => new Map([...all, [uri, Array.isArray(items) ? items : []]]),
          )
          yield* publish(uri)
        }
        yield* Queue.offer(judging, uri)
      })

    /** A message of the server's, passed on unless the relay's own. */
    const fromServer = (message: Message): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (message.id === API_SESSION && message.method === undefined) {
          yield* openRules(message)
          return
        }
        if (Predicate.isString(message.id) && message.method === undefined) {
          const uri = (yield* Ref.get(asked)).get(message.id)
          if (uri !== undefined) {
            yield* answered(message.id, uri, message)
            return
          }
        }
        // The server's word that every file's errors may have changed: answered here, as the
        // client never asked for pull diagnostics, and every open file asked again.
        if (message.method === "workspace/diagnostic/refresh" && message.id !== undefined) {
          yield* toServer({ jsonrpc: "2.0", id: message.id, result: null })
          const files = yield* Ref.get(open)
          yield* Effect.forEach(files, (uri) => Queue.offer(changes, { uri, closed: false }))
          return
        }
        yield* toClient(message)
      })

    // The client's messages, until its input ends, which ends the server's too.
    yield* Effect.forkChild(
      Stream.runForEach(messagesOf(process.stdin, "the client"), fromClient).pipe(
        Effect.ignore,
        Effect.andThen(server.end),
      ),
    )
    // The server's messages.
    yield* Effect.forkChild(Stream.runForEach(server.messages, fromServer).pipe(Effect.ignore))
    // Each file's changes, settled apart; the last of them asked about unless it closed the file.
    yield* Effect.forkChild(
      Stream.fromQueue(changes).pipe(
        Stream.groupByKey((change) => change.uri),
        Stream.flatMap(
          ([uri, ofFile]) =>
            ofFile.pipe(
              Stream.debounce(SETTLE),
              Stream.mapEffect((change) => (change.closed ? Effect.void : ask(uri))),
            ),
          { concurrency: "unbounded" },
        ),
        Stream.runDrain,
      ),
    )

    // The files the server's side says changed, each asked again if it is open.
    if (server.changed !== undefined) {
      yield* Effect.forkChild(
        Stream.runForEach(server.changed, (uri) =>
          Effect.gen(function* () {
            if ((yield* Ref.get(open)).has(uri)) yield* Queue.offer(changes, { uri, closed: false })
          }),
        ).pipe(Effect.ignore),
      )
    }

    // The files the rules judge, each as its report comes back.
    yield* Effect.forkChild(
      Stream.fromQueue(judging).pipe(
        Stream.mapEffect(judge, { concurrency: "unbounded" }),
        Stream.runDrain,
      ),
    )

    // The server gone, the relay goes too, once what it wrote is out.
    const end = yield* server.ended
    if (end.failed !== undefined) {
      process.stderr.write(`relay-claude-common: the server failed to start: ${end.failed}\n`)
    }
    const asks = yield* Ref.get(shutdown)
    yield* Effect.callback<null>((resume) => {
      process.stdout.end(() => {
        resume(Effect.succeed(null))
      })
    })
    return asks ? 0 : (end.code ?? (end.signal === null ? 0 : 1))
  })

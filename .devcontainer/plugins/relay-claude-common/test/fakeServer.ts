// A stand-in for TypeScript 7's language server, its behaviour the tests' to steer: it answers
// diagnostics only when asked, as TypeScript 7 does, each file's error naming its latest version
// ("<name> v<version>"), "unchanged" for a file named so and an error answer for one named
// "fails"; and, at a test's word (notifications of its own), tells the client every diagnostic may
// be stale, asks the client a request, sends a frame that is no JSON, or crashes. `test/received`
// answers every message it got.
import { Effect, Predicate, Ref, Stream } from "effect"
import { frame, messagesOf, type Message } from "#/relay"

/** A body no JSON reader takes, for `test/garble`. */
const GARBLED = "not json {"

const send = (message: Message): Effect.Effect<void> =>
  Effect.sync(() => {
    process.stdout.write(frame(message))
  })

/** The error a file's diagnostics name: its name and its latest version. */
const reportOf = (uri: string, version: number): unknown => {
  if (uri.includes("unchanged")) return { kind: "unchanged", resultId: "same" }
  return {
    kind: "full",
    items: [
      {
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
        severity: 1,
        message: `${uri.split("/").at(-1) ?? uri} v${String(version)}`,
      },
    ],
  }
}

const program = Effect.gen(function* () {
  const received = yield* Ref.make<ReadonlyArray<Message>>([])
  const versions = yield* Ref.make<ReadonlyMap<string, number>>(new Map())

  /** The stand-in's part for a message: an answer, a request of its own, or an exit. */
  const handle = (message: Message): Effect.Effect<void> =>
    Effect.gen(function* () {
      yield* Ref.update(received, (all) => [...all, message])
      const document = message.params?.textDocument
      const uri =
        Predicate.isObject(document) && Predicate.isString(document.uri) ? document.uri : ""
      const answer = (result: unknown): Effect.Effect<void> =>
        send({ jsonrpc: "2.0", id: message.id, result })
      switch (message.method) {
        case "initialize": {
          yield* answer({ capabilities: { diagnosticProvider: { interFileDependencies: true } } })
          return
        }
        case "textDocument/didOpen":
        case "textDocument/didChange": {
          const version =
            Predicate.isObject(document) && typeof document.version === "number"
              ? document.version
              : 0
          yield* Ref.update(versions, (all) => new Map([...all, [uri, version]]))
          return
        }
        case "textDocument/diagnostic": {
          if (uri.includes("fails")) {
            yield* send({
              jsonrpc: "2.0",
              id: message.id,
              error: { code: -32_603, message: "refused" },
            })
            return
          }
          yield* answer(reportOf(uri, (yield* Ref.get(versions)).get(uri) ?? 0))
          return
        }
        case "test/received": {
          yield* answer(yield* Ref.get(received))
          return
        }
        case "test/echo": {
          yield* answer(message.params ?? null)
          return
        }
        case "test/refresh": {
          yield* send({ jsonrpc: "2.0", id: "refresh-1", method: "workspace/diagnostic/refresh" })
          return
        }
        case "test/ask": {
          yield* send({
            jsonrpc: "2.0",
            id: "ask-1",
            method: "client/registerCapability",
            params: { registrations: [] },
          })
          return
        }
        case "test/garble": {
          // A frame whose body is no JSON, then a message: the relay must pass on the second.
          yield* Effect.sync(() => {
            process.stdout.write(`Content-Length: ${String(GARBLED.length)}\r\n\r\n${GARBLED}`)
          })
          yield* send({ jsonrpc: "2.0", method: "test/after-garble" })
          return
        }
        case "test/crash": {
          process.exit(3)
        }
        // oxlint-disable-next-line no-fallthrough -- process.exit does not return
        case "shutdown": {
          yield* answer(null)
          return
        }
        case "exit": {
          // TypeScript 7 exits 1 even when asked to.

          process.exit(1)
        }
        // oxlint-disable-next-line no-fallthrough -- process.exit does not return
        case undefined:
        default: {
          if (message.method !== undefined && message.id !== undefined) yield* answer(null)
        }
      }
    })

  yield* Stream.runForEach(messagesOf(process.stdin), handle)
})

await Effect.runPromise(program.pipe(Effect.ignore))

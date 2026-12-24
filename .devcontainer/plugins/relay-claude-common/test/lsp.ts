// The tests' side of the protocol: an LSP client over a process's stdin and stdout, as Claude Code
// is to the relay (a client that never asks for diagnostics, and takes only pushed ones). What it
// has received is a SubscriptionRef, so waiting for a message is a stream of its changes.
import { spawn } from "node:child_process"
import type { TestContext } from "node:test"
import { Effect, Option, Predicate, Ref, Stream, SubscriptionRef } from "effect"
import { frame, messagesOf, type Message } from "#/relay"

/** A process spoken to over LSP: what it sent, and ways to send and wait. */
export interface Session {
  /** Every message the process has sent so far, in order. */
  readonly received: () => ReadonlyArray<Message>
  /** Sends a message. */
  readonly send: (message: Message) => void
  /** Writes bytes as they are, for framing tests. */
  readonly write: (bytes: Buffer) => void
  /** The first message, among those already received and those to come, that `test` accepts. */
  readonly next: (test: (message: Message) => boolean, timeoutMs?: number) => Promise<Message>
  /** Waits `ms`, so what the process sends meanwhile is received. */
  readonly settle: (ms: number) => Promise<void>
  /** The process's exit code, once it has exited. */
  readonly exited: Promise<number | null>
  /** What the process wrote to stderr so far. */
  readonly stderr: () => string
}

/**
 * Starts `command` and speaks LSP to it, ended with the test `t`. Requests the process sends (as
 * a server asks its client) are answered with `null` unless `answerRequests` is false.
 */
export const start = (
  t: TestContext,
  command: ReadonlyArray<string>,
  { answerRequests = true }: { readonly answerRequests?: boolean } = {},
): Session => {
  const [executable, ...args] = command
  if (executable === undefined) throw new Error("no command")

  const child = spawn(executable, args, { stdio: "pipe" })
  t.after(() => {
    if (child.exitCode === null) child.kill()
  })
  const received = Effect.runSync(SubscriptionRef.make<ReadonlyArray<Message>>([]))
  const stderr = Effect.runSync(Ref.make(""))
  const send = (message: Message): void => {
    child.stdin.write(frame(message))
  }
  Effect.runFork(
    Stream.runForEach(messagesOf(child.stdout), (message) =>
      SubscriptionRef.update(received, (all) => [...all, message]).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (answerRequests && message.method !== undefined && message.id !== undefined) {
              send({ jsonrpc: "2.0", id: message.id, result: null })
            }
          }),
        ),
      ),
    ).pipe(Effect.ignore),
  )
  child.stderr.on("data", (chunk: Buffer) => {
    Effect.runSync(Ref.update(stderr, (text) => text + chunk.toString()))
  })
  const exited = new Promise<number | null>((resolve) => {
    child.once("exit", (code) => {
      resolve(code)
    })
  })
  return {
    received: () => Effect.runSync(SubscriptionRef.get(received)),
    send,
    write: (bytes) => {
      child.stdin.write(bytes)
    },
    next: async (test, timeoutMs = 15_000) =>
      Effect.runPromise(
        SubscriptionRef.changes(received).pipe(
          Stream.map((all) => all.find(test)),
          Stream.filter(Predicate.isNotUndefined),
          Stream.runHead,
          Effect.timeout(timeoutMs),
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail(new Error("the process's output ended")),
              onSome: Effect.succeed,
            }),
          ),
          Effect.mapError(() => new Error(`no such message within ${String(timeoutMs)} ms`)),
        ),
      ),
    settle: async (ms) => Effect.runPromise(Effect.sleep(ms)),
    exited,
    stderr: () => Effect.runSync(Ref.get(stderr)),
  }
}

/** Whether `message` pushes diagnostics of `uri`. */
export const pushedFor =
  (uri: string) =>
  (message: Message): boolean =>
    message.method === "textDocument/publishDiagnostics" && message.params?.uri === uri

/** The diagnostics a push carries. */
export const diagnosticsOf = (
  message: Message,
): ReadonlyArray<{ readonly message?: unknown; readonly code?: unknown }> => {
  const diagnostics = message.params?.diagnostics
  return Array.isArray(diagnostics) ? diagnostics.filter(Predicate.isObject) : []
}

/** The texts of the diagnostics a push carries. */
export const textsOf = (message: Message): ReadonlyArray<string> =>
  diagnosticsOf(message).map(({ message: text }) => String(text))

/** The codes of the diagnostics a push carries. */
export const codesOf = (message: Message): ReadonlyArray<unknown> =>
  diagnosticsOf(message).map(({ code }) => code)

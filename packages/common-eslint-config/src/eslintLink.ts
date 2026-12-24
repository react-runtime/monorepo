// The editor's TypeScript 7 server for ESLint: in VS Code's ESLint server, typescript-eslint's
// native backend works on an API session of the TypeScript 7 server VS Code already runs, which
// eslint-link hands out (POST 127.0.0.1:8893/session), rather than on a server of its own.
// Everywhere else (each package's lint, CI, a terminal) and whenever eslint-link
// hands out no session, the backend starts its own, as it does without this.
//
// TypeScript 7.1.2's synchronous client, the one ESLint's rules can wait on, refuses sockets
// ("Socket connections are not yet supported in the sync client"), so the session is reached
// through a bridge (`bridge`), the transport the synchronous client takes (its `transport`
// option): a worker holding TypeScript 7's async client on the session's socket
// (eslintLinkWorker.ts), the main thread waiting on a shared flag for each answer.
import path from "node:path"
import { MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads"
import type { SyncTransport } from "@typescript/native/sync/transport"

/** eslint-link's port, beside the local extensions' MCP servers (devcontainer.json). */
export const ESLINT_LINK_PORT = 8893

/** How long eslint-link and the session it hands out may take to be reached. */
const OPEN_MS = 5000

/** How long one request may take before the session counts as gone. */
const REQUEST_MS = 120_000

/** What a backend starts its own server with: its folder, and whether it may run external code. */
export interface OwnServer {
  readonly cwd: string
  readonly runExternalCode: boolean
}

/** What the worker answers: a request's result, or what failed (`gone` when the session is). */
type Answer =
  { readonly result: unknown } | { readonly error: string; readonly gone?: boolean | undefined }

/** The session's server went away: typescript-eslint's backend starts again (the patch's code). */
export class NativeServerGoneError extends Error {
  override name = "NativeServerGoneError"
  readonly code = "ERR_NATIVE_SERVER_GONE"
}

/** Whether this process is VS Code's ESLint server (dbaeumer.vscode-eslint's eslintServer.js). */
const inVSCodeEslintServer = (): boolean =>
  path.basename(process.argv[1] ?? "") === "eslintServer.js"

/**
 * The port eslint-link is asked on: the ESLINT_LINK_PORT environment variable's (the tests'), else
 * eslint-link's own in VS Code's ESLint server, else none: no session asked for.
 */
export const linkPort = (): number | undefined => {
  const given = process.env.ESLINT_LINK_PORT
  if (given !== undefined && given !== "") return Number(given)
  return inVSCodeEslintServer() ? ESLINT_LINK_PORT : undefined
}

/** Whether a message is one of the worker's answers. */
const isAnswer = (message: unknown): message is Answer =>
  typeof message === "object" && message !== null && ("result" in message || "error" in message)

/** Whether the worker's answer is a failure. */
const failed = (
  answer: Answer,
): answer is { readonly error: string; readonly gone?: boolean | undefined } => "error" in answer

/**
 * A synchronous transport over the API session eslint-link on `port` hands out for `folder`, none
 * when it hands none out within OPEN_MS.
 */
export const bridge = (port: number, folder: string): SyncTransport | undefined => {
  const shared = new SharedArrayBuffer(4)
  const flag = new Int32Array(shared)
  const channel = new MessageChannel()
  const worker = new Worker(new URL("eslintLinkWorker.ts", import.meta.url), {
    workerData: { shared, port: channel.port2 },
    transferList: [channel.port2],
  })
  worker.unref()
  /** `message` sent to the worker, its answer waited for up to `ms`. */
  const call = (message: object, ms: number): Answer => {
    Atomics.store(flag, 0, 0)
    channel.port1.postMessage(message)
    if (Atomics.wait(flag, 0, 0, ms) === "timed-out") {
      return {
        error: `the editor's TypeScript 7 did not answer within ${String(ms / 1000)} s`,
        gone: true,
      }
    }
    const received = receiveMessageOnPort(channel.port1)
    const posted: unknown = received?.message
    return isAnswer(posted) ? posted : { error: "the bridge's worker answered nothing", gone: true }
  }
  const opened = call({ kind: "open", port, folder }, OPEN_MS)
  if (failed(opened)) {
    void worker.terminate()
    return undefined
  }
  /** A request's result, or what failed thrown: gone, or refused by the server. */
  const request = (kind: "text" | "binary", method: string, payload: unknown): unknown => {
    const answer = call({ kind, method, payload }, REQUEST_MS)
    if (!failed(answer)) return answer.result
    throw answer.gone === true
      ? new NativeServerGoneError(`${method}: ${answer.error}`)
      : new Error(`${method}: ${answer.error}`)
  }
  return {
    lastBytesSent: 0,
    lastBytesReceived: 0,
    requestSync: (method, payload) => String(request("text", method, payload)),
    requestBinarySync: (method, payload) => {
      const result = request("binary", method, payload)
      if (result instanceof Uint8Array) return result
      throw new TypeError(`${method}: the bridge's worker answered no bytes`)
    },
    close: () => {
      call({ kind: "close" }, OPEN_MS)
      void worker.terminate()
    },
  }
}

/**
 * The API options typescript-eslint's native backend starts with (`EXPERIMENTAL_backend.api`, the
 * patch's hook): a session on the editor's TypeScript 7 server, through eslint-link, where one is
 * handed out; else `own`, its own server.
 */
export const apiOptions = (own: OwnServer): OwnServer | { readonly transport: SyncTransport } => {
  const port = linkPort()
  const transport = port === undefined ? undefined : bridge(port, own.cwd)
  return transport === undefined ? own : { transport }
}

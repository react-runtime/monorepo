// The bridge's worker (eslintLink.ts): asks eslint-link for an API session on the
// editor's TypeScript 7 server, holds TypeScript 7's async client on its socket, and answers each
// synchronous request the main thread posts, which waits on the shared flag until the answer is
// posted. The async client is TypeScript 7's own (dist/api/async/client.js, `createClient`), which
// its package exports no path to: loaded from the installed @typescript/native's folder, its
// requests the very ones the synchronous client makes (`apiRequest`, `apiRequestBinary`).
import { createRequire } from "node:module"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { workerData, type MessagePort } from "node:worker_threads"

/** TypeScript 7's async client, as much of it as the bridge asks of. */
interface Client {
  readonly apiRequest: (method: string, params: unknown) => Promise<unknown>
  readonly apiRequestBinary: (method: string, params: unknown) => Promise<Uint8Array | undefined>
  readonly close: () => void
}

/** What eslintLink.ts hands the worker: the flag's memory and the channel's end. */
const isData = (
  data: unknown,
): data is { readonly shared: SharedArrayBuffer; readonly port: MessagePort } =>
  typeof data === "object" &&
  data !== null &&
  Reflect.get(data, "shared") instanceof SharedArrayBuffer &&
  typeof Reflect.get(data, "port") === "object"

/** Whether TypeScript 7's client module is what the bridge reads it as. */
const isClientModule = (
  loaded: unknown,
): loaded is { readonly createClient: (options: { readonly pipe: string }) => Client } =>
  typeof loaded === "object" &&
  loaded !== null &&
  typeof Reflect.get(loaded, "createClient") === "function"

/** Whether a failure is the session's connection gone, rather than a request refused. */
const isGone = (error: unknown): boolean =>
  /closed|econnrefused|econnreset|enoent|epipe|not connected|socket/iu.test(String(error))

/** TypeScript 7's async client's factory, from the installed @typescript/native. */
const clientFactory = async (): Promise<(options: { readonly pipe: string }) => Client> => {
  const typescript7 = path.dirname(
    createRequire(import.meta.url).resolve("@typescript/native/package.json"),
  )
  const loaded: unknown = await import(
    pathToFileURL(path.join(typescript7, "dist/api/async/client.js")).href
  )
  if (!isClientModule(loaded)) {
    throw new TypeError(`TypeScript 7's async client (${typescript7}) exports no createClient`)
  }
  return loaded.createClient
}

/** The socket of a session eslint-link on `linkPort` hands out for `folder`. */
const session = async (linkPort: number, folder: string): Promise<string> => {
  const response = await fetch(`http://127.0.0.1:${String(linkPort)}/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ folder }),
    signal: AbortSignal.timeout(4000),
  })
  const body: unknown = await response.json()
  const pipe: unknown =
    typeof body === "object" && body !== null ? Reflect.get(body, "pipe") : undefined
  if (typeof pipe !== "string" || !response.ok) {
    throw new Error(`eslint-link handed out no session: ${JSON.stringify(body)}`)
  }
  return pipe
}

/** The worker, on what eslintLink.ts handed it. */
const main = async (data: unknown): Promise<void> => {
  /** What the main thread posts. */
  type Asked =
    | { readonly kind: "open"; readonly port: number; readonly folder: string }
    | { readonly kind: "text"; readonly method: string; readonly payload: string | undefined }
    | { readonly kind: "binary"; readonly method: string; readonly payload: Uint8Array }
    | { readonly kind: "close" }

  if (!isData(data)) throw new TypeError("the bridge's worker takes the flag's memory and a port")
  const { port } = data
  const flag = new Int32Array(data.shared)
  const decoder = new TextDecoder()
  const createClient = await clientFactory()

  /** `message` posted to the main thread, which the flag then wakes. */
  const answer = (message: object): void => {
    port.postMessage(message)
    Atomics.store(flag, 0, 1)
    Atomics.notify(flag, 0)
  }

  /** The requests after the first, answered by `client`. */
  const serve =
    (client: Client) =>
    async (asked: Asked): Promise<void> => {
      try {
        switch (asked.kind) {
          case "text": {
            const { payload } = asked
            const params: unknown =
              payload === undefined || payload.length === 0 ? undefined : JSON.parse(payload)
            const result = await client.apiRequest(asked.method, params)
            answer({ result: result === undefined ? "" : JSON.stringify(result) })
            return
          }
          case "binary": {
            const result = await client.apiRequestBinary(
              asked.method,
              JSON.parse(decoder.decode(asked.payload)),
            )
            answer({ result: result ?? new Uint8Array(0) })
            return
          }
          case "close": {
            client.close()
            answer({ result: null })
            return
          }
          case "open": {
            answer({ error: "the session is open already" })
          }
        }
      } catch (error) {
        answer({ error: String(error), gone: isGone(error) })
      }
    }

  /** The first message: the session opened, every later message a request on it. */
  const open = async (asked: Asked): Promise<void> => {
    if (asked.kind !== "open") {
      answer({ error: "the bridge's first message opens its session" })
      return
    }
    try {
      const pipe = await session(asked.port, asked.folder)
      const handle = serve(createClient({ pipe }))
      port.on("message", (next: Asked) => {
        void handle(next)
      })
      answer({ result: pipe })
    } catch (error) {
      answer({ error: String(error), gone: true })
    }
  }

  port.once("message", (asked: Asked) => {
    void open(asked)
  })
}

await main(workerData)

// A Model Context Protocol server over Streamable HTTP, as small as Claude Code needs: one POST
// endpoint taking JSON-RPC requests and answering each with JSON (no event stream, no sessions),
// and its tools. Each local extension serves its own tools with it, on its own port, each
// registered in the dev-container plugin's .mcp.json. This file is the one copy: each extension imports it from
// common-mcp and bundles it into its .vsix. Nothing here knows VS Code; an extension hands in its
// tools.

import { createServer, STATUS_CODES, type IncomingMessage, type ServerResponse } from "node:http"
import type { Duplex } from "node:stream"
import { Effect, Semaphore, Stream } from "effect"

/** A tool's input schema: the JSON Schema keywords the extensions write; any other passed on as it is. */
export interface JsonSchema {
  readonly type?: string | ReadonlyArray<string>
  readonly description?: string
  readonly enum?: ReadonlyArray<unknown>
  readonly items?: JsonSchema
  readonly properties?: Readonly<Record<string, JsonSchema>>
  readonly required?: ReadonlyArray<string>
  readonly additionalProperties?: boolean | JsonSchema
  readonly minimum?: number
  readonly maximum?: number
  readonly minItems?: number
  readonly maxItems?: number
  readonly pattern?: string
  readonly [keyword: string]: unknown
}

const LATEST = "2025-11-25"
export const PROTOCOL_VERSIONS: ReadonlyArray<string> = Object.freeze([
  LATEST,
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
])
const MAX_BODY = 1 << 20

/** A tool's arguments as its caller sent them: its inputSchema says what they should be. */
export type Arguments = Readonly<Record<string, unknown>>

/** An item of a tool's answer: text, an image (base64 `data`), a resource, … (MCP's content). */
export interface Content {
  readonly type: string
  readonly text?: string
  readonly data?: string
  readonly mimeType?: string
  readonly resource?: {
    readonly uri?: string
    readonly mimeType?: string
    readonly text?: string
    readonly blob?: string
  }
}

/** A tool's answer: text, or `{content}` for anything else (an image, say). */
export type Answer = string | { readonly content: ReadonlyArray<Content> }

/** MCP's hints about a tool, for its client. */
export interface ToolAnnotations {
  readonly title?: string
  readonly readOnlyHint?: boolean
  readonly destructiveHint?: boolean
  readonly idempotentHint?: boolean
  readonly openWorldHint?: boolean
}

/** A tool: what it is called, what it says it does, what it takes, and what it does. */
export interface Tool {
  readonly name: string
  readonly description?: string
  readonly inputSchema: JsonSchema
  readonly annotations?: ToolAnnotations
  readonly run: (args: Arguments) => Answer | Promise<Answer>
}

/** Where faults are told (a VS Code LogOutputChannel, or stderr). */
export interface Log {
  readonly info: (message: string) => void
  readonly warn: (message: string) => void
  readonly error: (message: string) => void
}

/**
 * A WebSocket's upgrade at its own path beside /mcp: checked as /mcp's requests are (no browser's
 * Origin, this server's own Host), then handed over as Node gave it, for the extension's WebSocket
 * server to take; common-mcp serves no WebSocket of its own.
 */
export type Upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => void

/** An MCP server: its name and version, what it tells its client, its tools. */
export interface Server {
  readonly name: string
  readonly version: string
  readonly instructions?: string
  readonly tools: ReadonlyArray<Tool>
  /** Hears faults, with their stacks. */
  readonly log?: Pick<Log, "error">
}

/** A JSON-RPC answer: its request's id, and a result or an error. */
export type RpcAnswer =
  | { readonly jsonrpc: "2.0"; readonly id: unknown; readonly result: unknown }
  | {
      readonly jsonrpc: "2.0"
      readonly id: unknown
      readonly error: { readonly code: number; readonly message: string }
    }

/** A tool's failure the caller should read (isError), not a protocol error. */
export class ToolError extends Error {
  override name = "ToolError"
}

/** `key` of `value` when it is an object: a JSON message's field, read without trusting it. */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
}

/** What a thrown value says: its message, else itself as text. */
function said(error: unknown): string {
  const message = field(error, "message")
  return typeof message === "string" && message !== "" ? message : String(error)
}

/** A thrown value's stack, else itself as text. */
function stackOf(error: unknown): string {
  const stack = field(error, "stack")
  return typeof stack === "string" && stack !== "" ? stack : String(error)
}

/**
 * Requests are answered only from this machine's own clients: a browser sends Origin, so any
 * request with one is refused (a page cannot reach the server even if its port is forwarded),
 * and the Host must be the loopback address the server listens on (no DNS rebinding).
 */
export function refusal(
  req: IncomingMessage,
  port: number,
): readonly [status: number, text: string] | null {
  if ((req.headers.origin ?? "") !== "") return [403, "requests from browsers are refused"]
  const host = (req.headers.host ?? "").toLowerCase()
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`
    ? null
    : [403, "unexpected Host"]
}

/** The chunks of a body read so far, and their size in bytes. */
interface Read {
  readonly chunks: ReadonlyArray<Buffer>
  readonly size: number
}

/**
 * A request's body as text, read as it arrives and refused past MAX_BODY bytes: the request is
 * destroyed then, and its connection with it (the stream's own end would leave the
 * connection open). Fails with what the request failed with.
 */
function bodyText(req: IncomingMessage): Effect.Effect<string, unknown> {
  return Stream.fromAsyncIterable<Buffer, unknown>(req, (error) => error).pipe(
    Stream.runFoldEffect(
      (): Read => ({ chunks: [], size: 0 }),
      (read, chunk) => {
        const size = read.size + chunk.length
        return size > MAX_BODY
          ? Effect.andThen(
              Effect.sync(() => {
                req.destroy()
              }),
              Effect.fail(new Error("body too large")),
            )
          : Effect.succeed({ chunks: [...read.chunks, chunk], size })
      },
    ),
    Effect.map((read) => Buffer.concat(read.chunks).toString("utf8")),
  )
}

/** A request's body read as JSON, or the error that kept it from being read. */
async function parsedBody(
  req: IncomingMessage,
): Promise<{ readonly message: unknown } | { readonly error: unknown }> {
  try {
    const message: unknown = JSON.parse(await Effect.runPromise(bodyText(req)))
    return { message }
  } catch (error) {
    return { error }
  }
}

function rpcError(id: unknown, code: number, message: string): RpcAnswer {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } }
}

/** A JSON object (not an array), its fields as they came. */
function isRecord(value: unknown): value is Arguments {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Answers one JSON-RPC message, or null for a notification. A tool's run() answers text, or
 * {content: [...]} for anything else (an image, say). An error that is a ToolError, or says it
 * is `expected` (a module that does not import this file can), is the caller's to read; any
 * other is a fault, logged with its stack.
 */
export async function dispatch(server: Server, message: unknown): Promise<RpcAnswer | null> {
  const id = field(message, "id")
  const method = field(message, "method")
  if (typeof method !== "string" || field(message, "jsonrpc") !== "2.0") {
    return rpcError(id, -32_600, "invalid request")
  }
  if (id === undefined) return null
  const params = field(message, "params")
  const result = (value: unknown): RpcAnswer => ({ jsonrpc: "2.0", id, result: value })
  switch (method) {
    case "initialize": {
      const asked = field(params, "protocolVersion")
      return result({
        protocolVersion:
          typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : LATEST,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: server.name, version: server.version },
        instructions: server.instructions,
      })
    }
    case "ping": {
      return result({})
    }
    case "tools/list": {
      return result({
        tools: server.tools.map(({ name, description, inputSchema, annotations }) => ({
          name,
          description,
          inputSchema,
          annotations,
        })),
      })
    }
    case "tools/call": {
      const name = field(params, "name")
      const tool = server.tools.find((candidate) => candidate.name === name)
      if (tool === undefined) return rpcError(id, -32_602, `unknown tool: ${String(name)}`)
      try {
        // Read as it came: a module host.ts loads is not type-checked against Tool.
        const args = field(params, "arguments")
        const answer: unknown = await tool.run(isRecord(args) ? args : {})
        const content = field(answer, "content")
        return result({
          content: Array.isArray(content) ? content : [{ type: "text", text: String(answer) }],
        })
      } catch (error) {
        const expected = error instanceof ToolError || field(error, "expected") === true
        if (!expected) server.log?.error(stackOf(error))
        const text = expected ? field(error, "message") : `Failed: ${said(error)}`
        return result({ content: [{ type: "text", text }], isError: true })
      }
    }
    default: {
      return rpcError(id, -32_601, `method not found: ${method}`)
    }
  }
}

/** The node:http handler for POST /mcp. */
export function handler(
  server: Server,
  port: number,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    const send = (
      status: number,
      {
        body,
        headers = {},
      }: {
        readonly body?: string | RpcAnswer | ReadonlyArray<RpcAnswer>
        readonly headers?: Readonly<Record<string, string>>
      } = {},
    ): void => {
      const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body)
      res.writeHead(status, {
        "Content-Type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json",
        ...headers,
      })
      res.end(text)
    }
    const refused = refusal(req, port)
    if (refused !== null) {
      send(refused[0], { body: refused[1] })
      return
    }
    const path = (req.url ?? "").split("?", 1)[0] ?? ""
    if (path !== "/mcp") {
      send(404, { body: "not found" })
      return
    }
    if (req.method !== "POST") {
      send(405, { body: "POST only", headers: { Allow: "POST" } })
      return
    }
    if (!/^application\/json\b/iu.test(req.headers["content-type"] ?? "")) {
      send(415, { body: "Content-Type must be application/json" })
      return
    }
    const body = await parsedBody(req)
    if ("error" in body) {
      send(400, {
        body: rpcError(null, -32_700, `parse error: ${String(field(body.error, "message"))}`),
      })
      return
    }
    const { message } = body
    if (Array.isArray(message)) {
      const batch: ReadonlyArray<unknown> = message
      const replies = await Promise.all(batch.map(async (item) => dispatch(server, item)))
      const answers = replies.filter((answer) => answer !== null)
      if (answers.length > 0) send(200, { body: answers })
      else send(202)
      return
    }
    const answer = await dispatch(server, message)
    if (answer === null) send(202)
    else send(200, { body: answer })
  }
}

/**
 * The node:http upgrade handler for `upgrades`, by path: each checked as a request to /mcp is,
 * then handed over; a refused one, or one at no path of theirs, answered with its status and the
 * connection closed.
 */
export function upgrading(
  upgrades: Readonly<Record<string, Upgrade>>,
  port: number,
): (req: IncomingMessage, socket: Duplex, head: Buffer) => void {
  return (req, socket, head) => {
    const path = (req.url ?? "").split("?", 1)[0] ?? ""
    const upgrade = upgrades[path]
    const refused = refusal(req, port)
    if (refused !== null || upgrade === undefined) {
      const [status, text] = refused ?? [404, "not found"]
      socket.end(
        `HTTP/1.1 ${String(status)} ${STATUS_CODES[status] ?? ""}\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\n${text}`,
      )
      return
    }
    upgrade(req, socket, head)
  }
}

/** `run`'s outcome as an effect: what it returns, or the very value it throws or rejects with. */
function attempt<T>(run: () => T | Promise<T>): Effect.Effect<T, unknown> {
  return Effect.tryPromise({
    // What `run` answers, awaited when it is a promise: a plain value, or a throw, as well.
    try: async () => {
      const answered = await run()
      return answered
    },
    catch: (error) => error,
  })
}

/**
 * Runs one call at a time, in the order they came: two refactorings at once would each read
 * files the other is writing. Each call waits for the one permit, which a semaphore hands out
 * in the order asked and takes back once the call before has settled, whether or not it failed
 * (its failure is its caller's).
 */
export function serial(): <T>(run: () => T | Promise<T>) => Promise<T> {
  const permit = Semaphore.makeUnsafe(1)
  return async (run) => Effect.runPromise(Semaphore.withPermit(permit, attempt(run)))
}

/**
 * Serves `tools` as the MCP server `name` on 127.0.0.1:`port` at /mcp, one call at a time,
 * each logged to `log` (a VS Code LogOutputChannel) with its arguments and time, and `upgrades`
 * beside it, a WebSocket's upgrade at each path handed over once checked (upgrading). Returns
 * what to dispose of when the extension stops. A port another window holds is logged and
 * left alone: that window serves the tools.
 */
export function serve({
  name,
  version,
  instructions,
  tools,
  upgrades,
  port,
  log,
}: Omit<Server, "log"> & {
  readonly upgrades?: Readonly<Record<string, Upgrade>>
  readonly port: number
  readonly log: Log
}): {
  readonly dispose: () => void
} {
  const queue = serial()
  const logged = tools.map((tool): Tool => ({
    ...tool,
    run: async (args) =>
      queue(async () => {
        const started = Date.now()
        log.info(`${tool.name} ${JSON.stringify(args)}`)
        try {
          const text = await tool.run(args)
          log.info(`${tool.name} done in ${Date.now() - started} ms`)
          return text
        } catch (error) {
          log.warn(
            `${tool.name} failed in ${Date.now() - started} ms: ${String(field(error, "message"))}`,
          )
          throw error
        }
      }),
  }))
  const served: Server = {
    name,
    version,
    ...(instructions !== undefined && { instructions }),
    tools: logged,
    log,
  }
  const handle = handler(served, port)
  const listening = createServer((req, res) => {
    void handle(req, res)
  })
  if (upgrades !== undefined) listening.on("upgrade", upgrading(upgrades, port))
  listening.on("error", (error: NodeJS.ErrnoException) => {
    log.warn(
      error.code === "EADDRINUSE"
        ? `port ${port} is taken (another window serves it); this window serves no MCP tools`
        : `MCP server error: ${error.message}`,
    )
  })
  listening.listen(port, "127.0.0.1", () => {
    log.info(`serving MCP as ${name} on http://127.0.0.1:${port}/mcp`)
  })
  return {
    dispose: () => {
      listening.close()
    },
  }
}

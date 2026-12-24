// mcp.ts's answers and its HTTP endpoint as a client speaks to it: one POST a message, no session
// first, as Claude Code calls an extension.

import assert from "node:assert/strict"
import http from "node:http"
import { mock, test } from "node:test"
import { Effect, Ref } from "effect"

import { dispatch, handler, upgrading, type Tool } from "./mcp.ts"

/** The value at `keys` down from `value`: a JSON answer read without trusting its shape. */
function at(value: unknown, ...keys: ReadonlyArray<string | number>): unknown {
  const [key, ...rest] = keys
  if (key === undefined) return value
  return at(
    typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined,
    ...rest,
  )
}

const TOOLS: ReadonlyArray<Tool> = Object.freeze([
  {
    name: "echo",
    description: "Echo.",
    inputSchema: Object.freeze({
      type: "object",
      properties: Object.freeze({ text: Object.freeze({ type: "string" }) }),
    }),
    run: (args) => `echo ${String(args.text)}`,
  },
  {
    name: "picture",
    inputSchema: Object.freeze({ type: "object" }),
    run: () => ({
      content: [
        { type: "image", data: Buffer.from("png!").toString("base64"), mimeType: "image/png" },
      ],
    }),
  },
  {
    name: "refuse",
    inputSchema: Object.freeze({ type: "object" }),
    run: () => {
      throw Object.assign(new Error("not now"), { expected: true })
    },
  },
  {
    name: "fault",
    inputSchema: Object.freeze({ type: "object" }),
    run: () => {
      throw new TypeError("oops")
    },
  },
])

/** `value` when it is a list, else none: an answer's field read without trusting it. */
function listOf(value: unknown): ReadonlyArray<unknown> {
  return Array.isArray(value) ? value : []
}

test("a tool may answer content, and an expected error is read without a stack", async () => {
  const logged = mock.fn<(message: string) => void>()
  const server = { name: "t", version: "1", tools: TOOLS, log: { error: logged } }
  const call = async (name: string): Promise<unknown> =>
    dispatch(server, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name } })
  assert.equal(at(await call("picture"), "result", "content", 0, "mimeType"), "image/png")
  assert.deepEqual(at(await call("refuse"), "result"), {
    content: [{ type: "text", text: "not now" }],
    isError: true,
  })
  assert.deepEqual(at(await call("fault"), "result"), {
    content: [{ type: "text", text: "Failed: oops" }],
    isError: true,
  })
  assert.equal(logged.mock.callCount(), 1)
  assert.match(logged.mock.calls[0]?.arguments[0] ?? "", /TypeError: oops/u)
})

test("mcp.ts's handler answers one POST a message, no session first", async () => {
  const server = http.createServer()
  await new Promise<void>((listening) => {
    server.listen(0, "127.0.0.1", listening)
  })
  const address = server.address()
  assert.ok(typeof address === "object" && address !== null)
  const { port } = address
  const handle = handler({ name: "t", version: "1", tools: TOOLS }, port)
  server.on("request", (req: http.IncomingMessage, res: http.ServerResponse) => {
    void handle(req, res)
  })
  const post = async (message: object): Promise<unknown> => {
    const response = await fetch(`http://127.0.0.1:${String(port)}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(message),
    })
    return response.json()
  }
  try {
    const called = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "echo", arguments: { text: "there" } },
    })
    assert.equal(at(called, "result", "content", 0, "text"), "echo there")
    const listed = await post({ jsonrpc: "2.0", id: 2, method: "tools/list" })
    assert.equal(listOf(at(listed, "result", "tools")).length, TOOLS.length)
  } finally {
    server.close()
  }
})

test("mcp.ts's upgrading hands a path's WebSocket upgrade over, refusing browsers and other paths", async () => {
  const server = http.createServer()
  await new Promise<void>((listening) => {
    server.listen(0, "127.0.0.1", listening)
  })
  const address = server.address()
  assert.ok(typeof address === "object" && address !== null)
  const { port } = address
  const handed = Effect.runSync(Ref.make<ReadonlyArray<string>>([]))
  server.on(
    "upgrade",
    upgrading(
      {
        "/link": (req, socket) => {
          Effect.runSync(Ref.update(handed, (all) => [...all, req.url ?? ""]))
          socket.end(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
          )
        },
      },
      port,
    ),
  )
  /** The status an upgrade to `path` is answered with, sent with `headers`. */
  const upgrade = async (
    path: string,
    headers: Readonly<Record<string, string>> = {},
  ): Promise<number> =>
    new Promise((resolve) => {
      const req = http.request({
        host: "127.0.0.1",
        port,
        path,
        headers: { Connection: "Upgrade", Upgrade: "websocket", ...headers },
      })
      req.on("upgrade", (res, socket) => {
        socket.destroy()
        resolve(res.statusCode ?? 0)
      })
      req.on("response", (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
      req.end()
    })
  try {
    assert.equal(await upgrade("/link"), 101)
    assert.equal(await upgrade("/link", { Origin: "https://elsewhere.example" }), 403)
    assert.equal(await upgrade("/other"), 404)
    assert.deepEqual(Effect.runSync(Ref.get(handed)), ["/link"])
  } finally {
    server.close()
  }
})

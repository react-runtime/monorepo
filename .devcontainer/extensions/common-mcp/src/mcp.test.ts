import assert from "node:assert/strict"
import http from "node:http"
import { mock, test } from "node:test"

import {
  ToolError,
  dispatch,
  handler,
  serial,
  serve,
  type Arguments,
  type Log,
  type Server,
} from "./mcp.ts"

const server: Server = Object.freeze({
  name: "test",
  version: "0.0.0",
  instructions: "use it",
  tools: Object.freeze([
    {
      name: "echo",
      description: "echoes",
      inputSchema: Object.freeze({ type: "object" }),
      run: (args: Arguments) => `said ${String(args.word)}`,
    },
    {
      name: "refuse",
      description: "refuses",
      inputSchema: Object.freeze({ type: "object" }),
      run: () => {
        throw new ToolError("no")
      },
    },
  ]),
})

/** The value at `keys` down from `value`: a JSON answer read without trusting its shape. */
function at(value: unknown, ...keys: ReadonlyArray<string | number>): unknown {
  const [key, ...rest] = keys
  if (key === undefined) return value
  return at(
    typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined,
    ...rest,
  )
}

/** Waits until `done` holds, looking every 10 ms, at most `tries` times. */
async function until(done: () => boolean, tries: number): Promise<void> {
  if (tries <= 0 || done()) return
  await new Promise((resolve) => {
    setTimeout(resolve, 10)
  })
  await until(done, tries - 1)
}

test("initialize answers the client's protocol version when known", async () => {
  const known = await dispatch(server, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18" },
  })
  assert.strictEqual(at(known, "result", "protocolVersion"), "2025-06-18")
  assert.strictEqual(at(known, "result", "instructions"), "use it")
  const unknown = await dispatch(server, {
    jsonrpc: "2.0",
    id: 2,
    method: "initialize",
    params: { protocolVersion: "1999-01-01" },
  })
  assert.strictEqual(at(unknown, "result", "protocolVersion"), "2025-11-25")
})

test("tools are listed without their functions and called by name", async () => {
  const list = await dispatch(server, { jsonrpc: "2.0", id: 1, method: "tools/list" })
  const tools = at(list, "result", "tools")
  assert.ok(Array.isArray(tools))
  assert.deepStrictEqual(
    tools.map((tool: unknown) => at(tool, "name")),
    ["echo", "refuse"],
  )
  assert.ok(
    tools.every((tool: unknown) => typeof tool === "object" && tool !== null && !("run" in tool)),
  )
  const said = await dispatch(server, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "echo", arguments: { word: "hi" } },
  })
  assert.deepStrictEqual(at(said, "result"), { content: [{ type: "text", text: "said hi" }] })
  const refused = await dispatch(server, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "refuse" },
  })
  assert.strictEqual(at(refused, "result", "isError"), true)
  assert.strictEqual(at(refused, "result", "content", 0, "text"), "no")
  const missing = await dispatch(server, {
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "nope" },
  })
  assert.strictEqual(at(missing, "error", "code"), -32_602)
})

test("notifications get no answer and unknown methods an error", async () => {
  assert.strictEqual(
    await dispatch(server, { jsonrpc: "2.0", method: "notifications/initialized" }),
    null,
  )
  const unknown = await dispatch(server, { jsonrpc: "2.0", id: 1, method: "resources/list" })
  assert.strictEqual(at(unknown, "error", "code"), -32_601)
})

/** The address a listening server took. */
function portOf(listener: http.Server): number {
  const address = listener.address()
  assert.ok(typeof address === "object" && address !== null)
  return address.port
}

async function post(
  port: number,
  {
    body,
    headers = {},
    method = "POST",
    path = "/mcp",
  }: {
    readonly body?: unknown
    readonly headers?: Readonly<Record<string, string>>
    readonly method?: string
    readonly path?: string
  },
): Promise<{ readonly status: number | undefined; readonly text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        headers: { "Content-Type": "application/json", ...headers },
      },
      (res) => {
        const chunks = mock.fn<(chunk: Buffer) => void>()
        res.on("data", chunks)
        res.on("end", () => {
          const text = chunks.mock.calls.map((call) => call.arguments[0].toString()).join("")
          resolve({ status: res.statusCode, text })
        })
      },
    )
    req.on("error", reject)
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })
}

test("the HTTP endpoint refuses browsers, other hosts and other methods", async () => {
  const listener = http.createServer()
  await new Promise<void>((listening) => {
    listener.listen(0, "127.0.0.1", listening)
  })
  const port = portOf(listener)
  const handle = handler(server, port)
  listener.on("request", (req: http.IncomingMessage, res: http.ServerResponse) => {
    void handle(req, res)
  })
  try {
    const ping = { jsonrpc: "2.0", id: 1, method: "ping" }
    const pinged = await post(port, { body: ping })
    assert.strictEqual(pinged.status, 200)
    const fromBrowser = await post(port, { body: ping, headers: { Origin: "https://example.com" } })
    assert.strictEqual(fromBrowser.status, 403)
    const otherHost = await post(port, { body: ping, headers: { Host: `evil.test:${port}` } })
    assert.strictEqual(otherHost.status, 403)
    const notJson = await post(port, { body: ping, headers: { "Content-Type": "text/plain" } })
    assert.strictEqual(notJson.status, 415)
    const got = await post(port, { method: "GET" })
    assert.strictEqual(got.status, 405)
    const elsewhere = await post(port, { body: ping, path: "/other" })
    assert.strictEqual(elsewhere.status, 404)
    const notification = { jsonrpc: "2.0", method: "notifications/initialized" }
    const notified = await post(port, { body: notification })
    assert.strictEqual(notified.status, 202)
    // A body past 1 MiB is cut off with its connection, not answered.
    const huge = { ...ping, params: { padding: "x".repeat(1 << 20) } }
    await assert.rejects(post(port, { body: huge }), { code: "ECONNRESET" })
  } finally {
    listener.close()
  }
})

test("calls run one at a time in order", async () => {
  const queue = serial()
  const ran = mock.fn<(call: string) => void>()
  const slow = queue(async () => {
    await new Promise((done) => {
      setTimeout(done, 30)
    })
    ran("slow")
  })
  const failing = queue(() => {
    ran("failing")
    throw new Error("x")
  })
  const fast = queue(() => {
    ran("fast")
  })
  await Promise.allSettled([slow, failing, fast])
  assert.deepStrictEqual(
    ran.mock.calls.map((call) => call.arguments[0]),
    ["slow", "failing", "fast"],
  )
})

test("serve answers tools/call on its port and logs each call", async () => {
  const probe = http.createServer()
  await new Promise<void>((listening) => {
    probe.listen(0, "127.0.0.1", listening)
  })
  const port = portOf(probe)
  await new Promise((closed) => {
    probe.close(closed)
  })
  const logged = mock.fn<(line: string) => void>()
  const log: Log = {
    info: (text) => {
      logged(`info ${text}`)
    },
    warn: (text) => {
      logged(`warn ${text}`)
    },
    error: (text) => {
      logged(`error ${text}`)
    },
  }
  /** The lines logged so far. */
  const lines = (): ReadonlyArray<string> => logged.mock.calls.map((call) => call.arguments[0])
  const served = serve({ ...server, port, log })
  try {
    await until(() => lines().some((line) => line.includes("serving MCP")), 50)
    const call = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "echo", arguments: { word: "hi" } },
    }
    const answer = await post(port, { body: call })
    const parsed: unknown = JSON.parse(answer.text)
    assert.strictEqual(at(parsed, "result", "content", 0, "text"), "said hi")
    const refused = await post(port, { body: { ...call, params: { name: "refuse" } } })
    const refusal: unknown = JSON.parse(refused.text)
    assert.strictEqual(at(refusal, "result", "isError"), true)
    assert.ok(lines().some((line) => /^info echo \{"word":"hi"\}$/u.test(line)))
    assert.ok(lines().some((line) => /^info echo done in \d+ ms$/u.test(line)))
    assert.ok(lines().some((line) => /^warn refuse failed in \d+ ms: no$/u.test(line)))
  } finally {
    served.dispose()
  }
})

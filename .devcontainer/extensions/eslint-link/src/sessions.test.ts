// sessions.ts: what the session server answers, over HTTP, on a stand-in for the TypeScript 7
// server (a function handing out a made-up socket path).
import assert from "node:assert/strict"
import http from "node:http"
import { test } from "node:test"
import { MutableRef } from "effect"

import { handler, inWorkspace, refusal } from "./sessions.ts"

const ROOT = "/workspaces/project"
const silent = Object.freeze({ info: (): void => undefined, warn: (): void => undefined })

test("only this machine's own clients are answered", () => {
  assert.equal(refusal({ headers: { host: "127.0.0.1:8893" } }, 8893), null)
  assert.equal(refusal({ headers: { host: "localhost:8893" } }, 8893), null)
  assert.deepEqual(refusal({ headers: { host: "evil.example:8893" } }, 8893), [
    403,
    "unexpected Host",
  ])
  assert.deepEqual(refusal({ headers: { host: "127.0.0.1:8893", origin: "https://x" } }, 8893), [
    403,
    "requests from browsers are refused",
  ])
})

test("a folder is the workspace's when it is a root or inside one", () => {
  assert.ok(inWorkspace(ROOT, [ROOT]))
  assert.ok(inWorkspace(`${ROOT}/packages/a`, [ROOT]))
  assert.ok(!inWorkspace(`${ROOT}-other`, [ROOT]))
  assert.ok(!inWorkspace("/elsewhere", [ROOT]))
})

test("a session for a workspace folder, refusals for the rest", async () => {
  const server = http.createServer()
  await new Promise<void>((listening) => {
    server.listen(0, "127.0.0.1", listening)
  })
  const address = server.address()
  assert.ok(typeof address === "object" && address !== null)
  const { port } = address
  const opened = MutableRef.make(0)
  const started = handler(
    () => ({
      open: async () => {
        const count = MutableRef.incrementAndGet(opened)
        await Promise.resolve()
        return `/tmp/session-${String(count)}`
      },
      roots: [ROOT],
    }),
    port,
    silent,
  )
  server.on("request", (req: http.IncomingMessage, res: http.ServerResponse) => {
    void started(req, res)
  })
  const post = async (path: string, body: object): Promise<readonly [number, unknown]> => {
    const response = await fetch(`http://127.0.0.1:${String(port)}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
    return [response.status, await response.json()]
  }
  try {
    assert.deepEqual(await post("/session", { folder: `${ROOT}/packages/a` }), [
      200,
      { pipe: "/tmp/session-1" },
    ])
    // Each asks for a fresh one: a session serves one client.
    assert.deepEqual(await post("/session", { folder: ROOT }), [200, { pipe: "/tmp/session-2" }])
    const [outside] = await post("/session", { folder: "/elsewhere" })
    assert.equal(outside, 400)
    const [unnamed] = await post("/session", {})
    assert.equal(unnamed, 400)
    const [other] = await post("/other", { folder: ROOT })
    assert.equal(other, 404)
  } finally {
    server.close()
  }
})

test("no session before the TypeScript 7 server started", async () => {
  const server = http.createServer()
  await new Promise<void>((listening) => {
    server.listen(0, "127.0.0.1", listening)
  })
  const address = server.address()
  assert.ok(typeof address === "object" && address !== null)
  const handle = handler(() => ({ open: undefined, roots: [ROOT] }), address.port, silent)
  server.on("request", (req: http.IncomingMessage, res: http.ServerResponse) => {
    void handle(req, res)
  })
  try {
    const response = await fetch(`http://127.0.0.1:${String(address.port)}/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder: ROOT }),
    })
    assert.equal(response.status, 503)
  } finally {
    server.close()
  }
})

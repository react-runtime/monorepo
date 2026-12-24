import assert from "node:assert/strict"
import http, { type Server } from "node:http"
import { mock, test } from "node:test"

import { answers, getJson, waitForServer } from "./wait.ts"

/** `server` listening on a free port of 127.0.0.1, and its address. */
async function listening(server: Server): Promise<string> {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve)
  })
  const address = server.address()
  assert.ok(typeof address === "object" && address !== null, "the server listens on no port")
  return `http://127.0.0.1:${address.port}`
}

async function closed(server: Server): Promise<void> {
  await new Promise((resolve) => {
    server.close(resolve)
  })
}

test("answers is true only for a server that returns 200", async () => {
  const server = http.createServer((request, response) => {
    response.writeHead(request.url === "/" ? 200 : 404).end()
  })
  const base = await listening(server)
  try {
    assert.equal(await answers(`${base}/`), true)
    assert.equal(await answers(`${base}/missing`), false)
  } finally {
    await closed(server)
  }
  assert.equal(await answers(`${base}/`, 200), false)
})

test("waitForServer polls until the server answers, and gives up after its attempts", async () => {
  // Answers from the third ask on.
  const probe = mock.fn<(url: string) => boolean>(() => true)
  probe.mock.mockImplementationOnce(() => false, 0)
  probe.mock.mockImplementationOnce(() => false, 1)
  assert.equal(await waitForServer("x", { attempts: 5, intervalMs: 1, probe }), true)
  assert.equal(probe.mock.callCount(), 3)
  const never = mock.fn<(url: string) => boolean>(() => false)
  assert.equal(await waitForServer("x", { attempts: 4, intervalMs: 1, probe: never }), false)
  assert.equal(never.mock.callCount(), 4)
})

test("getJson reads a 200 answer's JSON, and anything else as null", async () => {
  const server = http.createServer((request, response) => {
    switch (request.url ?? "") {
      case "/count": {
        response.end('{"version": 3}')
        break
      }
      case "/text": {
        response.end("not json")
        break
      }
      case "/slow": {
        setTimeout(() => {
          response.end("{}")
        }, 500)
        break
      }
      default: {
        response.writeHead(404).end("{}")
      }
    }
  })
  const base = await listening(server)
  try {
    assert.deepEqual(await getJson(`${base}/count`), { version: 3 })
    assert.equal(await getJson(`${base}/text`), null)
    assert.equal(await getJson(`${base}/missing`), null)
    assert.equal(await getJson(`${base}/slow`, 50), null)
  } finally {
    server.closeAllConnections()
    await closed(server)
  }
  assert.equal(await getJson(`${base}/count`), null)
})

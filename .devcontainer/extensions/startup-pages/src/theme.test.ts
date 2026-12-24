import assert from "node:assert/strict"
import http, { type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { text } from "node:stream/consumers"
import { mock, test } from "node:test"
import { Effect, Fiber, Ref } from "effect"

import { followTold, postJson, themeKind } from "./theme.ts"

/** `server` listening on a free port of 127.0.0.1, and that port. */
async function listening(server: Server): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve)
  })
  const address = server.address()
  assert.ok(typeof address === "object" && address !== null, "the server listens on no port")
  return address.port
}

/** Waits until `check` holds, looking every 10 ms for 2 s, and fails if it never does. */
async function until(check: () => boolean, tries = 200): Promise<void> {
  if (tries > 0 && !check()) {
    await new Promise((resolve) => {
      setTimeout(resolve, 10)
    })
    await until(check, tries - 1)
    return
  }
  assert.ok(check())
}

test("each color theme kind reads as its word, and an unknown kind as none", () => {
  assert.deepEqual([1, 2, 3, 4].map(themeKind), [
    "light",
    "dark",
    "high-contrast",
    "high-contrast-light",
  ])
  assert.equal(themeKind(5), null)
  assert.equal(themeKind(undefined), null)
})

test("the theme goes as a JSON POST, and the answer's status comes back", async () => {
  const got = mock.fn<(request: Readonly<Record<string, string | undefined>>) => void>()
  const server = http.createServer((request, response) => {
    void text(request).then((body) => {
      got({
        method: request.method,
        path: request.url,
        type: request.headers["content-type"],
        body,
      })
      response.writeHead(204).end()
    })
  })
  const port = await listening(server)
  try {
    const status = await postJson(`http://127.0.0.1:${port}/api/theme`, { kind: "dark" })
    assert.equal(status, 204)
    assert.deepEqual(
      got.mock.calls.map((call) => call.arguments[0]),
      [{ method: "POST", path: "/api/theme", type: "application/json", body: '{"kind":"dark"}' }],
    )
  } finally {
    server.close()
  }
})

test("a server that is not listening rejects", async () => {
  const server = http.createServer()
  const port = await listening(server)
  await new Promise((resolve) => {
    server.close(resolve)
  })
  await assert.rejects(postJson(`http://127.0.0.1:${port}/`, { kind: "light" }))
})

/**
 * followTold over scripted answers: the addresses it asked and how often it told, its fiber
 * interrupted once it asks past the script, an ask left unanswered.
 */
async function follow(
  script: Array<unknown>,
  tells: Array<boolean> = [],
): Promise<{ asked: ReadonlyArray<string>; told: number }> {
  const planned = tells.values()
  const tell = mock.fn(() => planned.next().value ?? true)
  const answers = script.values()
  const spent = Promise.withResolvers<true>()
  const get = mock.fn<(url: string) => Promise<unknown>>(async () => {
    const answer = answers.next()
    if (answer.done === true) {
      spent.resolve(true)
      return new Promise<never>(() => {
        // never answered: the follower waits here until it is interrupted
      })
    }
    return answer.value
  })
  const fiber = Effect.runFork(
    followTold("http://server/api/vscode-theme", tell, { get, retryMs: 1 }),
  )
  await spent.promise
  await Effect.runPromise(Fiber.interrupt(fiber))
  // Every ask but the last, which went unanswered.
  const asked = get.mock.calls
    .slice(0, -1)
    .map((call) => call.arguments[0].replace("http://server/api/vscode-theme", ""))
  return { asked, told: tell.mock.callCount() }
}

test("told at the server's first answer though it holds a theme, then only while it holds none", async () => {
  const { asked, told } = await follow([
    { version: 2, kind: "dark" },
    { version: 2, kind: "dark" },
    { version: 0, kind: null }, // restarted
    { version: 1, kind: "dark" },
  ])
  assert.deepEqual(asked, ["", "?since=2", "?since=2", "?since=0"])
  assert.equal(told, 2)
})

test("a server that cannot be reached is asked afresh, and told once it answers", async () => {
  const { asked, told } = await follow([
    null,
    { error: "starting" },
    { version: 0, kind: null },
    { version: 1, kind: "light" },
  ])
  assert.deepEqual(asked, ["", "", "", "?since=0"])
  assert.equal(told, 1)
})

test("a tell the server did not take is made again at its next answer", async () => {
  const { told } = await follow(
    [
      { version: 0, kind: null },
      { version: 0, kind: null },
      { version: 1, kind: "dark" },
    ],
    [false, true],
  )
  assert.equal(told, 2)
})

test("a server restarted while waited on is told again, over HTTP", async () => {
  // A page server's two routes: POST takes a kind and moves the version, GET ?since=N
  // answers once the version is not N.
  const held = Ref.makeUnsafe<{ readonly version: number; readonly kind: string | null }>({
    version: 0,
    kind: null,
  })
  const waiting = Ref.makeUnsafe<
    ReadonlyArray<{ readonly since: number; readonly response: ServerResponse }>
  >([])
  const kinds = mock.fn<(kind: string | null) => void>()
  const now = <A>(ref: Ref.Ref<A>): A => Effect.runSync(Ref.get(ref))
  const answer = (response: ServerResponse): void => {
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(now(held)))
  }
  const moved = (): void => {
    const { version } = now(held)
    const ready = Effect.runSync(
      Ref.modify(waiting, (all) => [
        all.filter((wait) => wait.since !== version),
        all.filter((wait) => wait.since === version),
      ]),
    )
    ready.forEach((wait) => {
      answer(wait.response)
    })
  }
  const handle = (request: IncomingMessage, body: string, response: ServerResponse): void => {
    const { searchParams } = new URL(request.url ?? "/", "http://x")
    const since = searchParams.get("since")
    if (request.method === "POST") {
      const told: unknown = JSON.parse(body)
      const kind =
        typeof told === "object" && told !== null && "kind" in told && typeof told.kind === "string"
          ? told.kind
          : null
      Effect.runSync(Ref.update(held, ({ version }) => ({ version: version + 1, kind })))
      kinds(now(held).kind)
      response.writeHead(200).end("{}")
      moved()
    } else if (since === null || Number(since) !== now(held).version) {
      answer(response)
    } else {
      Effect.runSync(Ref.update(waiting, (all) => [...all, { since: Number(since), response }]))
    }
  }
  const server = http.createServer((request, response) => {
    void text(request).then((body) => {
      handle(request, body, response)
    })
  })
  const address = `http://127.0.0.1:${await listening(server)}/api/vscode-theme`
  try {
    const following = Effect.runFork(
      followTold(address, async () => (await postJson(address, { kind: "dark" })) === 200, {
        retryMs: 10,
      }),
    )
    await until(() => kinds.mock.callCount() === 1 && now(waiting).length === 1)
    // The server restarted: it holds no kind, at version 0.
    Effect.runSync(Ref.set(held, { version: 0, kind: null }))
    moved()
    await until(() => kinds.mock.callCount() === 2 && now(waiting).length === 1)
    assert.deepEqual(
      kinds.mock.calls.map((call) => call.arguments[0]),
      ["dark", "dark"],
    )
    await Effect.runPromise(Fiber.interrupt(following))
  } finally {
    server.closeAllConnections()
    server.close()
  }
})

// The relay with --link: a stand-in for claude-link's /link, a WebSocket,
// answers as a VS Code window would and tells of files whose diagnostics changed, and the stand-in
// TypeScript 7 (fakeServer.ts) is what the relay starts when no window answers or once the window
// goes away.
import assert from "node:assert/strict"
import http from "node:http"
import path from "node:path"
import { describe, it, type TestContext } from "node:test"
import { Effect, Ref } from "effect"
import { type RawData, WebSocketServer } from "ws"
import { isMessage, type Message } from "#/relay"
import { pushedFor, start, textsOf, type Session } from "./lsp.ts"

const MAIN = path.join(import.meta.dirname, "../main.ts")
// The window asked again every 300 ms while a relay runs its own server (10 s otherwise).
process.env.RELAY_CLAUDE_COMMON_RELINK_MS = "300"
const FAKE_SERVER = path.join(import.meta.dirname, "fakeServer.ts")
const URI = "file:///work/board.ts"

/** `key` of `value` when it is an object. */
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined

/** A stand-in window: what it was asked, and ways to make it go away and come back. */
interface Window {
  readonly port: number
  readonly asked: () => ReadonlyArray<unknown>
  readonly close: () => Promise<void>
  /** The window back on its port, as a reloaded one is. */
  readonly reopen: () => Promise<void>
  /**
   * A report that came late for `uri`: its diagnostics now end with `late`, and the window tells
   * each relay the file changed, as claude-link does when a server reports after it answered.
   */
  readonly report: (uri: string, late: string) => void
}

/** A socket message's bytes as text: one Buffer, its fragments, or an ArrayBuffer. */
const textOf = (data: RawData): string =>
  (Buffer.isBuffer(data)
    ? data
    : Array.isArray(data)
      ? Buffer.concat(data)
      : Buffer.from(data)
  ).toString("utf8")

/** A stand-in claude-link answering for the tests' folder, on a free port, over its WebSocket. */
const window = async (t: TestContext): Promise<Window> => {
  const asked = Effect.runSync(Ref.make<ReadonlyArray<unknown>>([]))
  /** Each file's late report, appended to its diagnostics. */
  const late = Effect.runSync(Ref.make<ReadonlyMap<string, string>>(new Map()))
  /** What the stand-in answers a request: a result, or an error. */
  const answer = (body: unknown): Readonly<Record<string, unknown>> => {
    const params = field(body, "params")
    switch (field(body, "method")) {
      case "link/hello": {
        return { result: { folders: [process.cwd()], typescript: true } }
      }
      case "textDocument/diagnostic": {
        const uri = String(field(field(params, "textDocument"), "uri"))
        return {
          result: {
            kind: "full",
            items: [
              {
                range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
                severity: 1,
                message: `seen: ${String(field(body, "text"))}${Effect.runSync(Ref.get(late)).get(uri) ?? ""}`,
              },
            ],
          },
        }
      }
      // The rules' errors eslint-link shows: one naming the file, once the relay knows none.
      case "link/rules": {
        const known = field(params, "known")
        const found = [
          {
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
            severity: 1,
            source: "react-runtime",
            code: "provided-above",
            message: `rule on ${String(field(params, "uri"))}`,
          },
        ]
        return { result: Array.isArray(known) && known.length > 0 ? known : found }
      }
      case "textDocument/hover": {
        const uri = field(field(params, "textDocument"), "uri")
        return { result: { contents: { kind: "markdown", value: `hovered ${String(uri)}` } } }
      }
      default: {
        return { error: "the stand-in window answers no such request" }
      }
    }
  }
  /** The stand-in's servers, its sockets' with each: the first, and each reopened. */
  const servers = Effect.runSync(
    Ref.make<ReadonlyArray<{ readonly http: http.Server; readonly sockets: WebSocketServer }>>([]),
  )
  /** A server listening on `port` (any, at 0), answering each request on its socket. */
  const listen = async (port: number): Promise<number> => {
    const server = http.createServer()
    const sockets = new WebSocketServer({ server, path: "/link" })
    sockets.on("connection", (socket) => {
      socket.on("message", (data) => {
        const body: unknown = JSON.parse(textOf(data))
        Effect.runSync(Ref.update(asked, (all) => [...all, body]))
        socket.send(JSON.stringify({ id: field(body, "id"), ...answer(body) }))
      })
    })
    await new Promise<void>((listening) => {
      server.listen(port, "127.0.0.1", listening)
    })
    Effect.runSync(Ref.update(servers, (all) => [...all, { http: server, sockets }]))
    const address = server.address()
    assert.ok(typeof address === "object" && address !== null)
    return address.port
  }
  const port = await listen(0)
  const close = async (): Promise<void> => {
    const open = Effect.runSync(Ref.getAndSet(servers, []))
    await Promise.all(
      open.map(
        async ({ http: server, sockets }) =>
          new Promise<void>((closed) => {
            sockets.clients.forEach((socket) => {
              socket.terminate()
            })
            sockets.close()
            server.closeAllConnections()
            server.close(() => {
              closed()
            })
          }),
      ),
    )
  }
  const reopen = async (): Promise<void> => {
    await listen(port)
  }
  // A report that came late: the file's diagnostics now end with it, and every relay is told.
  const report = (uri: string, appended: string): void => {
    Effect.runSync(Ref.update(late, (all) => new Map([...all, [uri, appended]])))
    const changed = JSON.stringify({ event: "changed", uris: [uri] })
    Effect.runSync(Ref.get(servers)).forEach(({ sockets }) => {
      sockets.clients.forEach((socket) => {
        socket.send(changed)
      })
    })
  }
  t.after(close)
  return {
    port,
    asked: () => Effect.runSync(Ref.get(asked)),
    close,
    reopen,
    report,
  }
}

/** The relay with --link=`port`, initialized as Claude Code starts it, `URI` opened. */
const linkedSession = async (t: TestContext, port: number): Promise<Session> => {
  const session = start(t, ["node", MAIN, `--link=${String(port)}`, "node", FAKE_SERVER])
  session.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { capabilities: {} } })
  await session.next((message) => message.id === 1)
  session.send({ jsonrpc: "2.0", method: "initialized", params: {} })
  session.send({
    jsonrpc: "2.0",
    method: "textDocument/didOpen",
    params: { textDocument: { uri: URI, languageId: "typescript", version: 1, text: "one" } },
  })
  return session
}

/** A GraphQL document, which only the window's language servers answer. */
const GRAPHQL = "file:///work/puzzles.graphql"

/** The relay with --link=`port` and no server, initialized, `GRAPHQL` opened. */
const windowOnlySession = async (t: TestContext, port: number): Promise<Session> => {
  const session = start(t, ["node", MAIN, `--link=${String(port)}`])
  session.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { capabilities: {} } })
  await session.next((message) => message.id === 1)
  session.send({ jsonrpc: "2.0", method: "initialized", params: {} })
  session.send({
    jsonrpc: "2.0",
    method: "textDocument/didOpen",
    params: { textDocument: { uri: GRAPHQL, languageId: "graphql", version: 1, text: "one" } },
  })
  return session
}

/** `session`'s document `GRAPHQL` changed to `content` as version `version`. */
const changeGraphQL = (session: Session, version: number, content: string): void => {
  session.send({
    jsonrpc: "2.0",
    method: "textDocument/didChange",
    params: { textDocument: { uri: GRAPHQL, version }, contentChanges: [{ text: content }] },
  })
}

/** Every message the stand-in TypeScript 7 received, asked through the relay. */
const serverReceived = async (session: Session): Promise<ReadonlyArray<Message>> => {
  const id = `received-${String(Math.random())}`
  session.send({ jsonrpc: "2.0", id, method: "test/received" })
  const answer = await session.next((message) => message.id === id)
  return Array.isArray(answer.result) ? answer.result.filter(isMessage) : []
}

describe("the relay through a VS Code window (--link)", () => {
  it("answers through the window, with Claude Code's copy of each file, and starts no server", async (t) => {
    const linked = await window(t)
    const session = await linkedSession(t, linked.port)
    const initialized = session.received().find((message) => message.id === 1)
    assert.equal(field(field(initialized?.result, "capabilities"), "hoverProvider"), true)

    const first = await session.next(
      (message) => pushedFor(URI)(message) && textsOf(message).length === 2,
    )
    // The window's diagnostics of the file and the rules' errors eslint-link shows, together.
    assert.deepEqual(textsOf(first), ["seen: one", `rule on ${URI}`])
    session.send({
      jsonrpc: "2.0",
      method: "textDocument/didChange",
      params: { textDocument: { uri: URI, version: 2 }, contentChanges: [{ text: "two" }] },
    })
    const second = await session.next(
      (message) => pushedFor(URI)(message) && textsOf(message).includes("seen: two"),
    )
    assert.deepEqual(textsOf(second), ["seen: two", `rule on ${URI}`])

    session.send({
      jsonrpc: "2.0",
      id: 2,
      method: "textDocument/hover",
      params: { textDocument: { uri: URI }, position: { line: 0, character: 0 } },
    })
    const hovered = await session.next((message) => message.id === 2)
    assert.equal(field(field(hovered.result, "contents"), "value"), `hovered ${URI}`)

    // Nothing else is answered through the window, TypeScript 7 never started to answer it.
    session.send({ jsonrpc: "2.0", id: 3, method: "test/received" })
    const refused = await session.next((message) => message.id === 3)
    assert.equal(field(refused.error, "code"), -32_601)
    // The rules are read off the window, which judged them, never judged again over a session.
    const methods = new Set(linked.asked().map((body) => field(body, "method")))
    assert.ok(methods.has("link/rules"))
    assert.ok(!methods.has("custom/initializeAPISession"))
  })

  it("starts TypeScript 7 once the window goes away, the open files opened in it", async (t) => {
    const linked = await window(t)
    const session = await linkedSession(t, linked.port)
    await session.next(pushedFor(URI))
    session.send({
      jsonrpc: "2.0",
      method: "textDocument/didChange",
      params: { textDocument: { uri: URI, version: 2 }, contentChanges: [{ text: "two" }] },
    })
    await session.next(
      (message) => pushedFor(URI)(message) && textsOf(message).includes("seen: two"),
    )
    await linked.close()

    session.send({
      jsonrpc: "2.0",
      id: 2,
      method: "textDocument/hover",
      params: { textDocument: { uri: URI }, position: { line: 0, character: 0 } },
    })
    await session.next((message) => message.id === 2)
    const received = await serverReceived(session)
    const methods = received.map((message) => message.method)
    assert.deepEqual(methods.slice(0, 3), ["initialize", "initialized", "textDocument/didOpen"])
    const opened = received.find((message) => message.method === "textDocument/didOpen")
    assert.deepEqual(opened?.params?.textDocument, {
      uri: URI,
      languageId: "typescript",
      version: 2,
      text: "two",
    })
    assert.ok(methods.includes("custom/initializeAPISession"))
    assert.ok(methods.includes("textDocument/hover"))
    assert.match(session.stderr(), /the VS Code window went away/u)

    // The stand-in TypeScript 7's diagnostics from then on.
    session.send({
      jsonrpc: "2.0",
      method: "textDocument/didChange",
      params: { textDocument: { uri: URI, version: 3 }, contentChanges: [{ text: "three" }] },
    })
    const pushed = await session.next(
      (message) => pushedFor(URI)(message) && textsOf(message).includes("board.ts v3"),
    )
    // The rules' error the window showed stays until the rules judge the file on the new server
    // (the stand-in opens no session for them).
    assert.deepEqual(textsOf(pushed), ["board.ts v3", `rule on ${URI}`])
  })

  it("goes back to the window once it answers again, its own server stopped", async (t) => {
    const linked = await window(t)
    const session = await linkedSession(t, linked.port)
    await session.next(pushedFor(URI))
    await linked.close()
    // A request the window cannot answer: TypeScript 7 of the relay's own answers it.
    session.send({
      jsonrpc: "2.0",
      id: 2,
      method: "textDocument/hover",
      params: { textDocument: { uri: URI }, position: { line: 0, character: 0 } },
    })
    await session.next((message) => message.id === 2)
    const meanwhile = await serverReceived(session)
    assert.ok(meanwhile.length > 0, "its own server answers meanwhile")

    await linked.reopen()
    // Back to the window: what only its own server answered is refused again.
    const back = async (attempt: number): Promise<boolean> => {
      const id = `probe-${String(attempt)}`
      session.send({ jsonrpc: "2.0", id, method: "test/received" })
      const answer = await session.next((message) => message.id === id)
      if (field(answer.error, "code") === -32_601) return true
      if (attempt >= 40) return false
      await session.settle(250)
      return back(attempt + 1)
    }
    assert.ok(await back(1), "the relay went back to the window")
    session.send({
      jsonrpc: "2.0",
      id: 3,
      method: "textDocument/hover",
      params: { textDocument: { uri: URI }, position: { line: 0, character: 0 } },
    })
    const hovered = await session.next((message) => message.id === 3)
    assert.equal(field(field(hovered.result, "contents"), "value"), `hovered ${URI}`)
    assert.match(session.stderr(), /answers for .* again: back to it/u)
  })

  it("starts TypeScript 7 at once when no window answers", async (t) => {
    const linked = await window(t)
    await linked.close()
    const session = await linkedSession(t, linked.port)
    const received = await serverReceived(session)
    assert.equal(received[0]?.method, "initialize")
    assert.match(session.stderr(), /no VS Code window answers/u)
  })
})

describe("the relay through a VS Code window alone (--link, no server)", () => {
  it("answers through the window, the window's diagnostics alone pushed", async (t) => {
    const linked = await window(t)
    const session = await windowOnlySession(t, linked.port)
    const initialized = session.received().find((message) => message.id === 1)
    assert.match(
      String(field(field(initialized?.result, "serverInfo"), "name")),
      /the VS Code window's language servers/u,
    )
    const first = await session.next(pushedFor(GRAPHQL))
    // No rules on a file that is no TypeScript: the window's report alone.
    assert.deepEqual(textsOf(first), ["seen: one"])
    changeGraphQL(session, 2, "two")
    await session.next(
      (message) => pushedFor(GRAPHQL)(message) && textsOf(message).includes("seen: two"),
    )
    session.send({
      jsonrpc: "2.0",
      id: 2,
      method: "textDocument/hover",
      params: { textDocument: { uri: GRAPHQL }, position: { line: 0, character: 0 } },
    })
    const hovered = await session.next((message) => message.id === 2)
    assert.equal(field(field(hovered.result, "contents"), "value"), `hovered ${GRAPHQL}`)
    const methods = new Set(linked.asked().map((body) => field(body, "method")))
    assert.ok(!methods.has("link/rules"))
  })

  it("refuses while the window is gone, starts nothing, and asks it again once back", async (t) => {
    const linked = await window(t)
    const session = await windowOnlySession(t, linked.port)
    await session.next(pushedFor(GRAPHQL))
    await linked.close()

    session.send({
      jsonrpc: "2.0",
      id: 2,
      method: "textDocument/hover",
      params: { textDocument: { uri: GRAPHQL }, position: { line: 0, character: 0 } },
    })
    const refused = await session.next((message) => message.id === 2)
    assert.equal(field(refused.error, "code"), -32_603)
    assert.match(String(field(refused.error, "message")), /the VS Code window is gone/u)
    changeGraphQL(session, 2, "two")
    await session.settle(1000)
    assert.match(session.stderr(), /diagnostics of .*puzzles\.graphql refused/u)
    assert.doesNotMatch(session.stderr(), /starting TypeScript 7/u)

    await linked.reopen()
    changeGraphQL(session, 3, "three")
    const back = await session.next(
      (message) => pushedFor(GRAPHQL)(message) && textsOf(message).includes("seen: three"),
    )
    assert.deepEqual(textsOf(back), ["seen: three"])
  })

  it("pushes a report the window got late, with no change of Claude Code's", async (t) => {
    const linked = await window(t)
    const session = await windowOnlySession(t, linked.port)
    const first = await session.next(pushedFor(GRAPHQL))
    assert.deepEqual(textsOf(first), ["seen: one"])
    // A server's report after the window answered: the relay hears of it and asks again.
    linked.report(GRAPHQL, " (late)")
    const late = await session.next(
      (message) => pushedFor(GRAPHQL)(message) && textsOf(message).includes("seen: one (late)"),
    )
    assert.deepEqual(textsOf(late), ["seen: one (late)"])
  })

  it("starts with no window answering, and asks it once it does", async (t) => {
    const linked = await window(t)
    await linked.close()
    const session = await windowOnlySession(t, linked.port)
    assert.match(session.stderr(), /no VS Code window answers .* yet/u)
    await linked.reopen()
    changeGraphQL(session, 2, "two")
    const pushed = await session.next(
      (message) => pushedFor(GRAPHQL)(message) && textsOf(message).includes("seen: two"),
    )
    assert.deepEqual(textsOf(pushed), ["seen: two"])
  })
})

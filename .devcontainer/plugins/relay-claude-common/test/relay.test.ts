// The relay's behaviour, pinned against a stand-in server (fakeServer.ts), as Claude Code's client
// meets it: a client that never asks for diagnostics and takes only pushed ones.
import assert from "node:assert/strict"
import path from "node:path"
import { describe, it, type TestContext } from "node:test"
import { API_SESSION, frame, isMessage, OWN, type Message } from "#/relay"
import { pushedFor, start, textsOf, type Session } from "./lsp.ts"

/** The relay as the plugin starts it, and the stand-in server. */
const MAIN = path.join(import.meta.dirname, "../main.ts")
const FAKE_SERVER = path.join(import.meta.dirname, "fakeServer.ts")

/** A relay in front of the stand-in server, started and initialized as Claude Code starts it. */
const initialized = async (
  t: TestContext,
  capabilities: Readonly<Record<string, unknown>> = {},
): Promise<Session> => {
  const session = start(t, ["node", MAIN, "node", FAKE_SERVER])
  session.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { capabilities } })
  await session.next((message) => message.id === 1)
  session.send({ jsonrpc: "2.0", method: "initialized", params: {} })
  return session
}

/** Every message the stand-in server has received so far, asked through the relay. */
const serverReceived = async (session: Session): Promise<ReadonlyArray<Message>> => {
  const id = `received-${String(Math.random())}`
  session.send({ jsonrpc: "2.0", id, method: "test/received" })
  const answer = await session.next((message) => message.id === id)
  return Array.isArray(answer.result) ? answer.result.filter(isMessage) : []
}

/** The `initialize` the stand-in server received. */
const initializeOf = async (session: Session): Promise<Message | undefined> => {
  const received = await serverReceived(session)
  return received.find((message) => message.method === "initialize")
}

/** Opens `uri` at version 1. */
const open = (session: Session, uri: string): void => {
  session.send({
    jsonrpc: "2.0",
    method: "textDocument/didOpen",
    params: { textDocument: { uri, languageId: "typescript", version: 1, text: "" } },
  })
}

/** Changes `uri` to `version`. */
const change = (session: Session, uri: string, version: number): void => {
  session.send({
    jsonrpc: "2.0",
    method: "textDocument/didChange",
    params: { textDocument: { uri, version }, contentChanges: [{ text: `v${String(version)}` }] },
  })
}

/** Whether `message` asks the server for `uri`'s diagnostics. */
const asksFor =
  (uri: string) =>
  (message: Message): boolean => {
    const document = message.params?.textDocument
    return (
      message.method === "textDocument/diagnostic" &&
      typeof document === "object" &&
      document !== null &&
      "uri" in document &&
      document.uri === uri
    )
  }

/** How many of `messages` `test` accepts. */
const count = (messages: ReadonlyArray<Message>, test: (message: Message) => boolean): number =>
  messages.filter(test).length

// 120 s for the suite: 14.4 s here, but on CI's runner, beside the other packages' checks, each
// case took 4-6 s and the suite stopped at 30 s with 8 cases cancelled (main's and staging's first
// runs, dfbf935).
describe("the relay", { timeout: 120_000 }, () => {
  it("adds pull diagnostics to the client's capabilities, keeping the rest", async (t) => {
    const session = await initialized(t, {
      textDocument: { hover: { contentFormat: ["markdown"] } },
    })
    const initialize = await initializeOf(session)
    assert.deepEqual(initialize?.params?.capabilities, {
      textDocument: {
        hover: { contentFormat: ["markdown"] },
        diagnostic: { dynamicRegistration: false },
      },
    })
  })

  it("leaves a client's own pull diagnostics as they are", async (t) => {
    const own = { textDocument: { diagnostic: { dynamicRegistration: true } } }
    const session = await initialized(t, own)
    const initialize = await initializeOf(session)
    assert.deepEqual(initialize?.params?.capabilities, own)
  })

  it("pushes a file's diagnostics once it is opened, asked under ids of its own", async (t) => {
    const session = await initialized(t)
    const uri = "file:///project/opened.ts"
    open(session, uri)
    const pushed = await session.next(pushedFor(uri))
    assert.deepEqual(textsOf(pushed), ["opened.ts v1"])
    const received = await serverReceived(session)
    const ask = received.find(asksFor(uri))
    assert.ok(typeof ask?.id === "string" && ask.id.startsWith(OWN))
    // Its answers are the relay's alone: the client never sees them.
    assert.equal(
      count(session.received(), (message) => message.id === ask.id),
      0,
    )
  })

  it("asks once after changes in quick succession, for the latest version", async (t) => {
    const session = await initialized(t)
    const uri = "file:///project/typed.ts"
    open(session, uri)
    change(session, uri, 2)
    change(session, uri, 3)
    change(session, uri, 4)
    const pushed = await session.next(
      (message) => pushedFor(uri)(message) && textsOf(message).includes("typed.ts v4"),
    )
    assert.deepEqual(textsOf(pushed), ["typed.ts v4"])
    await session.settle(500)
    assert.equal(count(await serverReceived(session), asksFor(uri)), 1)
    assert.equal(count(session.received(), pushedFor(uri)), 1)
  })

  it("asks again after each later change and save", async (t) => {
    const session = await initialized(t)
    const uri = "file:///project/edited.ts"
    open(session, uri)
    await session.next(pushedFor(uri))
    change(session, uri, 2)
    await session.next(
      (message) => pushedFor(uri)(message) && textsOf(message).includes("edited.ts v2"),
    )
    session.send({
      jsonrpc: "2.0",
      method: "textDocument/didSave",
      params: { textDocument: { uri } },
    })
    await session.settle(500)
    assert.equal(count(await serverReceived(session), asksFor(uri)), 3)
  })

  it("pushes nothing for an unchanged report, nor for a refused ask", async (t) => {
    const session = await initialized(t)
    const unchanged = "file:///project/unchanged.ts"
    const fails = "file:///project/fails.ts"
    open(session, unchanged)
    open(session, fails)
    await session.settle(600)
    const received = await serverReceived(session)
    assert.equal(count(received, asksFor(unchanged)), 1)
    assert.equal(count(received, asksFor(fails)), 1)
    assert.equal(count(session.received(), pushedFor(unchanged)), 0)
    assert.equal(count(session.received(), pushedFor(fails)), 0)
    assert.match(session.stderr(), /diagnostics of file:\/\/\/project\/fails\.ts refused/u)
  })

  it("clears a closed file's diagnostics, and asks nothing for it after", async (t) => {
    const session = await initialized(t)
    const uri = "file:///project/closed.ts"
    open(session, uri)
    await session.next(pushedFor(uri))
    change(session, uri, 2)
    session.send({
      jsonrpc: "2.0",
      method: "textDocument/didClose",
      params: { textDocument: { uri } },
    })
    const cleared = await session.next(
      (message) => pushedFor(uri)(message) && textsOf(message).length === 0,
    )
    assert.deepEqual(cleared.params?.diagnostics, [])
    await session.settle(500)
    // The change right before the close was never asked about.
    assert.equal(count(await serverReceived(session), asksFor(uri)), 1)
  })

  it("answers the server's refresh itself, and asks again for every open file", async (t) => {
    const session = await initialized(t)
    const first = "file:///project/first.ts"
    const second = "file:///project/second.ts"
    open(session, first)
    open(session, second)
    await session.next(pushedFor(first))
    await session.next(pushedFor(second))
    session.send({ jsonrpc: "2.0", method: "test/refresh" })
    await session.settle(600)
    const received = await serverReceived(session)
    assert.equal(
      count(received, (message) => message.id === "refresh-1" && message.result === null),
      1,
    )
    assert.equal(
      count(session.received(), (message) => message.method === "workspace/diagnostic/refresh"),
      0,
    )
    assert.equal(count(received, asksFor(first)), 2)
    assert.equal(count(received, asksFor(second)), 2)
  })

  it("asks the server for an API session once initialized, its answer the relay's own", async (t) => {
    const session = await initialized(t)
    const received = await serverReceived(session)
    const asked = received.filter((message) => message.method === "custom/initializeAPISession")
    assert.deepEqual(
      asked.map((message) => message.id),
      [API_SESSION],
    )
    await session.settle(200)
    assert.equal(
      count(session.received(), (message) => message.id === API_SESSION),
      0,
    )
    // The stand-in opens none: the server's diagnostics are relayed all the same (above).
    assert.match(session.stderr(), /the server opened no API session/u)
  })

  it("passes every other message on as it is, both ways", async (t) => {
    const session = await initialized(t)
    session.send({ jsonrpc: "2.0", id: 42, method: "test/echo", params: { said: "é ✓" } })
    const echoed = await session.next((message) => message.id === 42)
    assert.deepEqual(echoed.result, { said: "é ✓" })
    // A request of the server's reaches the client, and the client's answer the server.
    session.send({ jsonrpc: "2.0", method: "test/ask" })
    await session.next((message) => message.method === "client/registerCapability")
    await session.settle(200)
    assert.equal(
      count(
        await serverReceived(session),
        (message) => message.id === "ask-1" && message.result === null,
      ),
      1,
    )
  })

  it("reads frames split anywhere and several in one write, multi-byte text included", async (t) => {
    const session = await initialized(t)
    const bytes = Buffer.concat([
      frame({ jsonrpc: "2.0", id: 7, method: "test/echo", params: { text: "ü — 😀" } }),
      frame({ jsonrpc: "2.0", id: 8, method: "test/echo", params: { text: "∑" } }),
    ])
    // A byte at a time across the header, then the rest in two uneven pieces.
    ;[...bytes.subarray(0, 25)].forEach((byte) => {
      session.write(Buffer.from([byte]))
    })
    session.write(bytes.subarray(25, 60))
    session.write(bytes.subarray(60))
    const seventh = await session.next((message) => message.id === 7)
    const eighth = await session.next((message) => message.id === 8)
    assert.deepEqual(seventh.result, { text: "ü — 😀" })
    assert.deepEqual(eighth.result, { text: "∑" })
  })

  it("passes over a frame that is no JSON, either way, and reads on", async (t) => {
    const session = await initialized(t)
    // The client's: a body that is no JSON, then a request the server must still answer.
    const garbled = "{ not json"
    session.write(Buffer.from(`Content-Length: ${String(garbled.length)}\r\n\r\n${garbled}`))
    session.send({ jsonrpc: "2.0", id: 43, method: "test/echo", params: { after: "garble" } })
    const echoed = await session.next((message) => message.id === 43)
    assert.deepEqual(echoed.result, { after: "garble" })
    // The server's: the same, then a message the client must still receive.
    session.send({ jsonrpc: "2.0", method: "test/garble" })
    await session.next((message) => message.method === "test/after-garble")
    await session.settle(100)
    assert.match(session.stderr(), /a frame from the client that is no message was passed over/u)
    assert.match(session.stderr(), /a frame from the server that is no message was passed over/u)
  })

  it("exits cleanly once the client asked the server to shut down", async (t) => {
    const session = await initialized(t)
    session.send({ jsonrpc: "2.0", id: 99, method: "shutdown" })
    await session.next((message) => message.id === 99)
    session.send({ jsonrpc: "2.0", method: "exit" })
    // The stand-in exits 1 on exit, as TypeScript 7 does.
    assert.equal(await session.exited, 0)
  })

  it("exits with the server's failure when it stops unasked", async (t) => {
    const session = await initialized(t)
    session.send({ jsonrpc: "2.0", method: "test/crash" })
    assert.equal(await session.exited, 3)
  })

  it("refuses to start without the server's executable", async (t) => {
    const session = start(t, ["node", MAIN])
    assert.equal(await session.exited, 2)
    assert.match(session.stderr(), /the server's executable is missing/u)
  })
})

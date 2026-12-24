import assert from "node:assert/strict"
import { test } from "node:test"

import {
  creditRisk,
  lastReply,
  named,
  pasted,
  projectFolder,
  registered,
  validName,
  type Registered,
} from "./delegate.ts"

const ID = "2109889a-7453-4f45-a70c-065471657b33"

/** A session as the registry holds it, `overrides` its own. */
const session = (overrides: Partial<Registered> = {}): Registered => ({
  pid: 2474,
  sessionId: ID,
  cwd: "/workspaces/x",
  name: "tools",
  status: "idle",
  startedAt: 100,
  updatedAt: 200,
  ...overrides,
})

test("reads a registry file as its session", () => {
  const text = JSON.stringify({
    pid: 2474,
    sessionId: ID,
    cwd: "/workspaces/x",
    name: "tools",
    status: "busy",
    startedAt: 100,
    updatedAt: 200,
    kind: "interactive",
  })
  assert.deepEqual(registered(text), session({ status: "busy" }))
})

test("a registry file without a pid or a session, or not JSON, is no session", () => {
  assert.equal(registered(JSON.stringify({ sessionId: ID })), undefined)
  assert.equal(registered(JSON.stringify({ pid: 1 })), undefined)
  assert.equal(registered('{"pid": 1, "sess'), undefined)
  assert.equal(registered("[]"), undefined)
})

test("a session missing its status reads as unknown", () => {
  assert.equal(registered(JSON.stringify({ pid: 1, sessionId: ID }))?.status, "unknown")
})

test("the newest session of a name, started since the time given", () => {
  const sessions = [
    session({ pid: 1, startedAt: 100 }),
    session({ pid: 2, startedAt: 300 }),
    session({ pid: 3, name: "other", startedAt: 500 }),
  ]
  assert.equal(named(sessions, "tools")?.pid, 2)
  assert.equal(named(sessions, "tools", 400), undefined)
  assert.equal(named(sessions, "missing"), undefined)
})

test("a project's transcript folder is its path, every other character a dash", () => {
  assert.equal(
    projectFolder("/workspaces/react-runtime/.devcontainer/extensions/claude-sessions"),
    "-workspaces-react-runtime--devcontainer-extensions-claude-sessions",
  )
})

test("the last reply is the last assistant message that says something", () => {
  const transcript = [
    JSON.stringify({ type: "user", message: { content: "do it" } }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "First." }] } }),
    JSON.stringify({
      type: "assistant",
      message: {
        content: [
          { type: "text", text: "Done:" },
          { type: "text", text: "all checks pass." },
        ],
      },
    }),
    JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "tool_use", name: "Read", input: {} }] },
    }),
    '{"type": "assist',
    "",
  ].join("\n")
  assert.equal(lastReply(transcript), "Done:\nall checks pass.")
  assert.equal(lastReply(""), undefined)
})

test("a key, a token or a key helper refuses the session, naming why", () => {
  assert.match(creditRisk({ ANTHROPIC_API_KEY: "k" }, []) ?? "", /ANTHROPIC_API_KEY/u)
  assert.match(creditRisk({ ANTHROPIC_AUTH_TOKEN: "t" }, []) ?? "", /ANTHROPIC_AUTH_TOKEN/u)
  assert.match(creditRisk({}, [{}, { apiKeyHelper: "/bin/key" }]) ?? "", /apiKeyHelper/u)
  assert.equal(creditRisk({ ANTHROPIC_API_KEY: "" }, [undefined, { model: "x" }]), undefined)
})

test("a name takes letters, digits, dots, underscores and dashes alone", () => {
  assert.equal(validName("claude-sessions_tools.2"), true)
  assert.equal(validName(""), false)
  assert.equal(validName("two words"), false)
  assert.equal(validName("x".repeat(65)), false)
})

test("a paste wraps the text in the terminal's paste marks, its newlines kept", () => {
  assert.equal(pasted("a\nb"), "\u{1B}[200~a\nb\u{1B}[201~")
})

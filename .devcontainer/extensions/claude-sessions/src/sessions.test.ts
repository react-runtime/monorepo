import assert from "node:assert/strict"
import { test } from "node:test"

import { parseClaimed, terminalName } from "./sessions.ts"

const ID = "87a2afb6-da02-4efc-a956-cbc8db381c3d"

test("parses one session a line, in order, skipping blank lines", () => {
  const stdout = [
    `{"session":"${ID}","cwd":"/workspaces/x","title":"Restore task"}`,
    "",
    '{"session":"30c6a194-0413-469e-840a-faecc9de6975","cwd":"/workspaces/x","title":"untitled"}',
    "",
  ].join("\n")
  assert.deepEqual(parseClaimed(stdout), [
    { session: ID, cwd: "/workspaces/x", title: "Restore task" },
    { session: "30c6a194-0413-469e-840a-faecc9de6975", cwd: "/workspaces/x", title: "untitled" },
  ])
})

test("nothing claimed is no sessions", () => {
  assert.deepEqual(parseClaimed(""), [])
})

test("a missing cwd or title reads as none", () => {
  assert.deepEqual(parseClaimed(`{"session":"${ID}"}`), [
    { session: ID, cwd: "", title: "untitled" },
  ])
})

test("a line that is not a session is an error", () => {
  assert.throws(() => parseClaimed("not json"), /not JSON/u)
  assert.throws(() => parseClaimed('{"cwd":"/x"}'), /without a session/u)
  assert.throws(() => parseClaimed("null"), /without a session/u)
})

test("a terminal is named by the title, else by the id", () => {
  assert.equal(terminalName({ session: ID, title: "Restore task" }), "Restore task")
  assert.equal(terminalName({ session: ID, title: "untitled" }), "Claude 87a2afb6")
})

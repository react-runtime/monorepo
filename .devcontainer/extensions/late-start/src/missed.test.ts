import assert from "node:assert/strict"
import { test } from "node:test"
import { awaited, found, waiting, type Workspace } from "./missed.ts"

/** A workspace holding `files`; one looked for in `never` fails the test. */
const holding = (files: ReadonlyArray<string>, never: ReadonlyArray<string> = []): Workspace => {
  const has = async (pattern: string): Promise<boolean> => {
    await Promise.resolve()
    assert.ok(!never.includes(pattern), `${pattern} was looked for`)
    return files.includes(pattern)
  }
  return { exists: has, matches: has }
}

test("only the events for a file of the workspace count", () => {
  const activationEvents = ["onLanguage:python", "workspaceContains:pyproject.toml", 1]
  assert.deepEqual(awaited({ activationEvents }), ["pyproject.toml"])
  assert.deepEqual(awaited({}), [])
  assert.deepEqual(awaited(undefined), [])
})

test("a path is looked at before any search, and the first match ends it", async () => {
  const patterns = ["**/*vitest*.ts", "node_modules/.bin/vitest", "node_modules/.bin/vp"]
  assert.equal(
    await found(
      patterns,
      holding(["node_modules/.bin/vitest"], ["**/*vitest*.ts", "node_modules/.bin/vp"]),
    ),
    "node_modules/.bin/vitest",
  )
  assert.equal(await found(patterns, holding(["**/*vitest*.ts"])), "**/*vitest*.ts")
  assert.equal(await found(patterns, holding([])), undefined)
})

test("running, searched and other extensions are left alone", () => {
  const packageJSON = { activationEvents: ["workspaceContains:a"] }
  const extensions = [
    { id: "missed", isActive: false, packageJSON },
    { id: "running", isActive: true, packageJSON },
    { id: "searched", isActive: false, packageJSON },
    { id: "other", isActive: false, packageJSON: { activationEvents: ["onCommand:b"] } },
  ]
  assert.deepEqual(
    waiting(extensions, new Set(["searched"])).map(({ id }) => id),
    ["missed"],
  )
})

// The relay with the real server: the workspace's TypeScript 7 (node_modules/.typescript7/tsc,
// which the root's postinstall links to @effect/tsgo's default build, the one every type check
// runs), so an upgrade of TypeScript 7 or of @effect/tsgo that changes what the relay relies on
// fails here: that the server still answers diagnostics only when asked, and how it answers them;
// and that react-runtime's rules, judged over an API session on it, are pushed beside
// its errors.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { after, before, describe, it, type TestContext } from "node:test"
import type { Message } from "#/relay"
import { codesOf, pushedFor, start, textsOf, type Session } from "./lsp.ts"

const ROOT = path.join(import.meta.dirname, "../../../..")
/** The relay as the plugin starts it. */
const MAIN = path.join(import.meta.dirname, "../main.ts")
const TYPESCRIPT_7 = path.join(ROOT, "node_modules/.typescript7/tsc")

/**
 * A project of its own, in the package's node_modules/.tmp: the workspace's Effect settings
 * (so the server runs Effect's diagnostics too) and one file, effect resolved from this package.
 */
const PROJECT = path.join(
  import.meta.dirname,
  `../node_modules/.tmp/project-${String(process.pid)}`,
)
const FILE = path.join(PROJECT, "index.ts")
const URI = `file://${FILE}`

before(() => {
  fs.mkdirSync(PROJECT, { recursive: true })
  fs.writeFileSync(
    path.join(PROJECT, "tsconfig.json"),
    JSON.stringify({
      extends: [
        "@react-runtime/common-tsconfig/node.json",
        "@react-runtime/common-tsconfig/effect.json",
      ],
      compilerOptions: { noEmit: true },
      include: ["index.ts"],
    }),
  )
  fs.writeFileSync(FILE, 'import { Effect } from "effect"\n\nexport const ok = Effect.succeed(1)\n')
})

/**
 * A package whose analyze.config.ts names a rule set, for the rules the relay judges beside the
 * server's errors: outside any node_modules (the rules judge no file inside one), this package's
 * node_modules linked for what it imports.
 */
const RULES_PROJECT = fs.mkdtempSync(
  path.join(fs.realpathSync(os.tmpdir()), "relay-claude-common-rules-"),
)
const MUTATING = path.join(RULES_PROJECT, "src/mutating.ts")

before(() => {
  fs.mkdirSync(path.join(RULES_PROJECT, "src"))
  fs.symlinkSync(
    path.join(import.meta.dirname, "../node_modules"),
    path.join(RULES_PROJECT, "node_modules"),
  )
  const files: Readonly<Record<string, string>> = {
    "package.json": JSON.stringify({ name: "relay-rules-fixture", type: "module" }),
    "analyze.config.ts": [
      'import { generic } from "@react-runtime/common-eslint-config/rules"',
      "export default [generic(import.meta.dirname)]",
    ].join("\n"),
    "tsconfig.json": JSON.stringify({
      compilerOptions: { strict: true, noEmit: true, target: "ES2023", module: "ESNext" },
      include: ["src/**/*.ts"],
    }),
    "src/mutating.ts": [
      "interface Point { x: number }",
      "export const move = (point: Point): void => { point.x = 1 }",
    ].join("\n"),
  }
  Object.entries(files).forEach(([file, text]) => {
    fs.writeFileSync(path.join(RULES_PROJECT, file), text)
  })
})

after(() => {
  fs.rmSync(PROJECT, { recursive: true, force: true })
  // The link first, so nothing follows it into this package's node_modules.
  fs.unlinkSync(path.join(RULES_PROJECT, "node_modules"))
  fs.rmSync(RULES_PROJECT, { recursive: true, force: true })
})

/** A client speaking to `command`, initialized at `root`, as Claude Code starts one. */
const initialized = async (
  t: TestContext,
  command: ReadonlyArray<string>,
  root = PROJECT,
): Promise<Session> => {
  const session = start(t, command)
  session.send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      processId: process.pid,
      rootUri: `file://${root}`,
      workspaceFolders: [{ uri: `file://${root}`, name: "project" }],
      capabilities: { textDocument: { publishDiagnostics: {}, hover: {} } },
    },
  })
  await session.next((message) => message.id === 1, 30_000)
  session.send({ jsonrpc: "2.0", method: "initialized", params: {} })
  return session
}

/** The relay in front of TypeScript 7, at `root`, as the plugin starts it. */
const relayed = async (t: TestContext, root = PROJECT): Promise<Session> =>
  initialized(
    t,
    ["node", "--conditions=workspace-source", MAIN, TYPESCRIPT_7, "--lsp", "--stdio"],
    root,
  )

/** Opens the file with `text`, at version 1. */
const open = (session: Session, text: string): void => {
  session.send({
    jsonrpc: "2.0",
    method: "textDocument/didOpen",
    params: { textDocument: { uri: URI, languageId: "typescript", version: 1, text } },
  })
}

/** Whether `message` pushes the file's diagnostics with `code` among them. */
const pushedWith =
  (code: number) =>
  (message: Message): boolean =>
    pushedFor(URI)(message) && codesOf(message).includes(code)

const WRONG = 'import { Effect } from "effect"\n\nexport const wrong: number = "no"\n'

describe("TypeScript 7 behind the relay", { timeout: 120_000 }, () => {
  it("is the build every type check runs (@effect/tsgo's bare `tsc`)", () => {
    const effectTsgo = path.join(
      path.dirname(
        createRequire(path.join(ROOT, "package.json")).resolve("@effect/tsgo/package.json"),
      ),
      "dist",
      "effect-tsgo.cjs",
    )
    const checked = execFileSync(process.execPath, [effectTsgo, "tsc", "--version"], {
      cwd: ROOT,
      timeout: 30_000,
    }).toString()
    const printed = execFileSync(TYPESCRIPT_7, ["--version"], { timeout: 30_000 }).toString()
    assert.equal(printed, checked)
  })

  it("pushes a type error once the file opens, and its clearing once fixed", async (t) => {
    const session = await relayed(t)
    open(session, WRONG)
    const pushed = await session.next(pushedWith(2322), 60_000)
    assert.match(textsOf(pushed).join("\n"), /Type 'string' is not assignable to type 'number'/u)
    session.send({
      jsonrpc: "2.0",
      method: "textDocument/didChange",
      params: {
        textDocument: { uri: URI, version: 2 },
        contentChanges: [{ text: WRONG.replace('"no"', "1") }],
      },
    })
    const fixed = await session.next(
      (message) =>
        pushedFor(URI)(message) && message !== pushed && !codesOf(message).includes(2322),
      30_000,
    )
    assert.ok(!codesOf(fixed).includes(2322))
  })

  it("pushes Effect's own diagnostics", async (t) => {
    const session = await relayed(t)
    open(session, 'import { Effect } from "effect"\n\nEffect.log("left unrun")\n')
    const pushed = await session.next(
      (message) => pushedFor(URI)(message) && codesOf(message).length > 0,
      60_000,
    )
    assert.match(textsOf(pushed).join("\n"), /neither yielded nor used/u)
  })

  it("pushes the package's own rules beside the server's errors", async (t) => {
    const session = await relayed(t, RULES_PROJECT)
    const uri = `file://${MUTATING}`
    session.send({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: {
        textDocument: {
          uri,
          languageId: "typescript",
          version: 1,
          text: fs.readFileSync(MUTATING, "utf8"),
        },
      },
    })
    const pushed = await session.next(
      (message) => pushedFor(uri)(message) && codesOf(message).includes("immutable-data"),
      90_000,
    )
    assert.match(textsOf(pushed).join("\n"), /Modifying an existing object/u)
  })

  it("still pushes no diagnostics of its own: the reason the relay exists", async (t) => {
    // Should this fail, TypeScript 7 reports a file's errors unasked, and Claude Code may get each
    // twice through the relay: its asking can go.
    const session = await initialized(t, [TYPESCRIPT_7, "--lsp", "--stdio"])
    open(session, WRONG)
    // Asked once, the server has the file's errors: anything it pushes on its own has come by then.
    session.send({
      jsonrpc: "2.0",
      id: "asked-once",
      method: "textDocument/diagnostic",
      params: { textDocument: { uri: URI } },
    })
    const answer = await session.next((message) => message.id === "asked-once", 60_000)
    assert.match(JSON.stringify(answer.result), /"code":2322/u)
    await session.settle(2000)
    const pushedErrors = session
      .received()
      .filter((message) => pushedFor(URI)(message) && codesOf(message).length > 0)
    assert.deepEqual(pushedErrors, [])
  })
})

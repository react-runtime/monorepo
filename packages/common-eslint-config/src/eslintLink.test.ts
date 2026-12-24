// eslintLink.ts attached: a real TypeScript 7 language server (Effect's build, the
// package's own `tsc`) stands for the editor's, a stand-in eslint-link hands out real API sessions
// on it, and ESLint, told the stand-in's port (ESLINT_LINK_PORT), finds a type-aware finding
// through the bridge without starting a server of its own. Its own process: the backend keeps its
// server for the process's life (eslintLinkFallback.test.ts is the other way).
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { after, test } from "node:test"
import { fixture, lint, ownServerStarted } from "./eslintLinkFixture.ts"

const ROOT = fixture()

/** The stand-in editor, a process of its own, on `root`: its port, the first line it prints. */
const standIn = async (
  root: string,
): Promise<{ readonly port: string; readonly stop: () => void }> => {
  const child = spawn(
    process.execPath,
    [path.join(import.meta.dirname, "eslintLinkStandIn.ts"), root],
    { stdio: ["ignore", "pipe", "inherit"], signal: AbortSignal.timeout(600_000) },
  )
  const port = await new Promise<string>((resolve) => {
    child.stdout.once("data", (chunk: Buffer) => {
      resolve(chunk.toString().trim())
    })
  })
  return {
    port,
    stop: () => {
      child.kill()
    },
  }
}

/** How many sessions the stand-in on `port` handed out. */
const handedOut = async (port: string): Promise<number> => {
  const response = await fetch(`http://127.0.0.1:${port}/count`)
  const body: unknown = await response.json()
  const asked: unknown = typeof body === "object" && body !== null ? Reflect.get(body, "asked") : 0
  return typeof asked === "number" ? asked : 0
}

after(() => {
  fs.rmSync(ROOT, { recursive: true, force: true })
})

test("ESLint reads types through a session on the editor's server, starting none of its own", async (t) => {
  const editor = await standIn(ROOT)
  t.after(editor.stop)
  process.env.ESLINT_LINK_PORT = editor.port
  assert.deepEqual(await lint(ROOT), ["@typescript-eslint/no-unnecessary-type-assertion"])
  assert.ok((await handedOut(editor.port)) >= 1, "eslint-link was asked for a session")
  assert.equal(ownServerStarted(), false)
})

// eslintLink.ts when eslint-link does not answer: ESLint starts its own TypeScript 7
// server and finds the same finding. Its own process, as eslintLink.test.ts.
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import { after, test } from "node:test"
import { fixture, lint, ownServerStarted } from "./eslintLinkFixture.ts"

const ROOT = fixture()

// A port nothing listens on: one taken, then let go.
const closed = http.createServer()
await new Promise<void>((listening) => {
  closed.listen(0, "127.0.0.1", listening)
})
const address = closed.address()
assert.ok(typeof address === "object" && address !== null)
await new Promise<void>((done) => {
  closed.close(() => {
    done()
  })
})
process.env.ESLINT_LINK_PORT = String(address.port)

after(() => {
  fs.rmSync(ROOT, { recursive: true, force: true })
})

test("ESLint starts its own server when eslint-link hands out no session", async () => {
  assert.deepEqual(await lint(ROOT), ["@typescript-eslint/no-unnecessary-type-assertion"])
  assert.equal(ownServerStarted(), true)
})

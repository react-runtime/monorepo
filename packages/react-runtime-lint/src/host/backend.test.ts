// @vitest-environment node
import { rmSync } from "node:fs"
import path from "node:path"
import { API } from "@typescript/native/async"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { hostFiles, RULE, written } from "#/test/hostFixture"
import { languageServer, type LanguageServer } from "#/test/languageServer"
import { analyze, type Analyzed } from "./analyze.ts"
import { connection } from "./backend.ts"

// The backends: a fresh server of the run's own, a running server's address, a connection the
// caller supplies, and the fallback to a fresh server when a server cannot be reached.

const folder = written("backend-", hostFiles())
let server: LanguageServer

beforeAll(async () => {
  server = await languageServer(folder)
}, 60_000)

afterAll(() => {
  server.stop()
  rmSync(folder, { recursive: true, force: true })
})

/** A run's findings as [file, line from 1, rule]. */
const said = ({ findings }: Analyzed): ReadonlyArray<readonly [string, number, string]> =>
  findings.map(
    (one) => [path.relative(folder, one.fileName), one.start.line + 1, one.rule] as const,
  )

const EXPECTED = [
  ["src/modules/board/a.ts", 2, RULE],
  ["src/modules/board/b.ts", 2, RULE],
] as const

/** An address nothing answers on. */
const NOWHERE = path.join(folder, "nothing-here.sock")

describe("the backend", () => {
  it("is a fresh server unset, stopped when the run ends", async () => {
    const open = await connection(folder)
    expect(open.kind).toBe("fresh")
    await open.close()
    expect(said(await analyze({ cwd: folder }))).toStrictEqual(EXPECTED)
  }, 60_000)

  it("opens a session on a running server's address, and leaves the server running", async () => {
    const warnings: Array<string> = []
    const found = await analyze({
      cwd: folder,
      server: await server.session(),
      warn: (line) => warnings.push(line),
    })
    expect(said(found)).toStrictEqual(EXPECTED)
    expect(warnings).toStrictEqual([])
    expect(server.running()).toBe(true)
    // The server serves the next run's session as well.
    const open = await connection(folder, { server: await server.session() })
    expect(open.kind).toBe("server")
    await open.close()
    expect(server.running()).toBe(true)
  }, 60_000)

  it("runs on a connection the caller supplies, and leaves it open", async () => {
    const api = await API.fromLSPConnection({ pipe: await server.session() })
    const found = await analyze({ cwd: folder, connect: () => Promise.resolve(api) })
    expect(said(found)).toStrictEqual(EXPECTED)
    // Still the caller's: it answers after the run.
    const snapshot = await api.getCurrentLanguageServerSnapshot()
    await snapshot.dispose()
    await api.close()
  }, 60_000)

  it("falls back to a fresh server with one warning when the server cannot be reached", async () => {
    const warnings: Array<string> = []
    const found = await analyze({
      cwd: folder,
      server: NOWHERE,
      warn: (line) => warnings.push(line),
    })
    expect(said(found)).toStrictEqual(EXPECTED)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(`the TypeScript 7 server at ${NOWHERE} could not be reached`)
    expect(warnings[0]).toContain("using a fresh server")
    const failing = await connection(folder, {
      connect: () => Promise.reject(new Error("refused")),
      warn: (line) => warnings.push(line),
    })
    expect(failing.kind).toBe("fresh")
    await failing.close()
    expect(warnings[1]).toContain("connect() could not be reached (refused)")
  }, 60_000)

  it("fails the run instead with serverRequired", async () => {
    await expect(analyze({ cwd: folder, server: NOWHERE, serverRequired: true })).rejects.toThrow(
      `the TypeScript 7 server at ${NOWHERE} could not be reached`,
    )
    await expect(
      connection(folder, {
        connect: () => Promise.reject(new Error("refused")),
        serverRequired: true,
      }),
    ).rejects.toThrow("connect() could not be reached: refused")
  }, 60_000)
})

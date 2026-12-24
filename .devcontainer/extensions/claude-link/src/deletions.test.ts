// deletions.ts: a deletion of a file an answered file imports, told to that file's relay once
// every writer is done touching the file and what it imports (QUIET untouched) and the deletion
// settled (SETTLE), on node:test's mock timers and clock and a disk of a map, from a file's path
// to its text's digest.
import assert from "node:assert/strict"
import { afterEach, beforeEach, mock, test } from "node:test"
import { Effect, MutableHashMap, MutableRef } from "effect"

import { deletions, type Deletions } from "./deletions.ts"

const QUIET = 1000
const SETTLE = 100

/** The deletions held, the disk they read, and what they told, as `relay uri`. */
interface Fixture {
  readonly held: Deletions
  readonly disk: MutableHashMap.MutableHashMap<string, string>
  readonly told: () => ReadonlyArray<string>
}

/** A disk of a.ts, b.ts and lib/c.ts, and deletions reading it; a.ts imports b.ts and lib/c.ts. */
const fixture = (): Fixture => {
  const disk = MutableHashMap.make(["/w/a.ts", "a1"], ["/w/b.ts", "b1"], ["/w/lib/c.ts", "c1"])
  const told = MutableRef.make<ReadonlyArray<string>>([])
  const held = deletions(
    {
      exists: async (file) => Effect.runPromise(Effect.sync(() => MutableHashMap.has(disk, file))),
      digestOf: async (file) =>
        Effect.runPromise(Effect.sync(() => MutableHashMap.get(disk, file))),
    },
    (relay, uris) => {
      MutableRef.update(told, (all) => [...all, ...uris.map((uri) => `${relay} ${uri}`)])
    },
    { quietMs: QUIET, settleMs: SETTLE },
  )
  held.answered("1", "file:///w/a.ts", "/w/a.ts", ["/w/b.ts", "/w/lib/c.ts"], "a1")
  return { held, disk, told: () => MutableRef.get(told) }
}

/** `path` deleted from the fixture's disk, and seen. */
const remove = ({ held, disk }: Fixture, path: string): void => {
  MutableHashMap.remove(disk, path)
  held.touched(path, true)
}

/** `ms` passed, and what the timers set going settled. */
const pass = async (ms: number): Promise<void> => {
  mock.timers.tick(ms)
  await new Promise((resolve) => {
    setImmediate(resolve)
  })
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 })
})

afterEach(() => {
  mock.timers.reset()
})

test("a deletion when the files were untouched is told once it settled, to that relay alone", async () => {
  const at = fixture()
  at.held.answered("2", "file:///w/b.ts", "/w/b.ts", [], "b1")
  remove(at, "/w/b.ts")
  await pass(SETTLE - 1)
  assert.deepEqual(at.told(), [])
  await pass(1)
  assert.deepEqual(at.told(), ["1 file:///w/a.ts"])
  await pass(QUIET * 3)
  assert.deepEqual(at.told(), ["1 file:///w/a.ts"], "once")
  at.held.dispose()
})

test("a touch shortly before the deletion holds it until the files went quiet", async () => {
  const at = fixture()
  at.held.touched("/w/lib/c.ts", false)
  await pass(QUIET / 4)
  remove(at, "/w/b.ts")
  // Due QUIET after the touch, not after the deletion.
  await pass((QUIET * 3) / 4 - 1)
  assert.deepEqual(at.told(), [])
  await pass(1)
  assert.deepEqual(at.told(), ["1 file:///w/a.ts"])
  at.held.dispose()
})

test("touches of the importer or what it imports hold it on; a touch elsewhere does not", async () => {
  const at = fixture()
  remove(at, "/w/b.ts")
  await pass(SETTLE / 2)
  at.held.touched("/w/a.ts", false)
  await pass(QUIET / 2)
  at.held.touched("/w/lib/c.ts", false)
  await pass(QUIET - 1)
  assert.deepEqual(at.told(), [], "QUIET not yet past c.ts's touch")
  at.held.touched("/w/elsewhere.ts", false)
  await pass(1)
  assert.deepEqual(at.told(), ["1 file:///w/a.ts"])
  at.held.dispose()
})

test("nothing is told when the file deleted is back, or the importer was rewritten", async () => {
  const at = fixture()
  remove(at, "/w/b.ts")
  MutableHashMap.set(at.disk, "/w/b.ts", "b2")
  at.held.touched("/w/b.ts", false)
  await pass(QUIET)
  assert.deepEqual(at.told(), [], "b.ts back")

  // A move rewriting a.ts in the same command: its text on disk is no longer the one answered.
  remove(at, "/w/b.ts")
  MutableHashMap.set(at.disk, "/w/a.ts", "a2")
  await pass(QUIET)
  assert.deepEqual(at.told(), [], "a.ts rewritten, its change event not even seen")
  at.held.dispose()
})

test("a folder deleted holding a file imported is told; one holding the importer lets it go", async () => {
  const at = fixture()
  MutableHashMap.remove(at.disk, "/w/lib/c.ts")
  at.held.touched("/w/lib", true)
  await pass(SETTLE)
  assert.deepEqual(at.told(), ["1 file:///w/a.ts"])

  MutableHashMap.set(at.disk, "/w/lib/d.ts", "d1")
  at.held.answered("2", "file:///w/lib/d.ts", "/w/lib/d.ts", ["/w/b.ts"], "d1")
  remove(at, "/w/b.ts")
  MutableHashMap.remove(at.disk, "/w/lib/d.ts")
  at.held.touched("/w/lib", true)
  await pass(QUIET)
  assert.deepEqual(
    at.told(),
    ["1 file:///w/a.ts", "1 file:///w/a.ts"],
    "a.ts told again (b.ts and lib/c.ts gone), d.ts gone with its folder",
  )
  at.held.dispose()
})

test("a new answer, a relay gone and a deletion nothing imports leave nothing held", async () => {
  const at = fixture()
  at.held.answered("12", "file:///w/a.ts", "/w/a.ts", ["/w/b.ts"], "a1")
  remove(at, "/w/b.ts")
  // Relay 1 asked again (Claude Code edited a.ts): its answer reported the deletion itself.
  at.held.answered("1", "file:///w/a.ts", "/w/a.ts", [], "a1")
  at.held.forget("12")
  remove(at, "/w/elsewhere.ts")
  await pass(QUIET * 2)
  assert.deepEqual(at.told(), [])
  at.held.dispose()
})

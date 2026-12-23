import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { Effect, HashMap, ManagedRuntime, MutableRef } from "effect"
import { describe, expect, it } from "vitest"
import { framesOf } from "./compositions.ts"
import { ComponentTree, ROOT } from "./scopes.ts"

// The frames' listeners (unsubscribing the last removes a frame's entry, leaving none for every
// frame ever listened to).

describe("a frame's listeners", () => {
  it("go with the last of them, the frame's entry with it", () => {
    const runtime = ManagedRuntime.make(ComponentTree.layer)
    const tree = runtime.runSync(Effect.map(ComponentTree, (built) => built))
    const listeners = MutableRef.make(HashMap.empty<string, ReadonlyArray<() => void>>())
    const frames = framesOf(
      tree,
      MutableRef.make(HashMap.empty()),
      MutableRef.make(HashMap.empty()),
      listeners,
    )
    const listening = () => [...HashMap.keys(MutableRef.get(listeners))]
    const first = frames.subscribe("frame", () => undefined)
    const second = frames.subscribe("frame", () => undefined)
    first()
    expect(listening()).toStrictEqual(["frame"])
    second()
    expect(listening()).toStrictEqual([])
  })
})

// A frame's entry stays while React keeps its component's state and goes once that state is
// collected (not a second after its owner unmounts, whatever its instances' disposeAfter, and a
// render that never committed leaves no entry for good). Collected by V8's own collector, exposed
// to this test alone.

/** V8's garbage collector, run `times` times, each a task before the next (finalizers run after). */
const collect = async (times: number): Promise<void> => {
  if (times === 0) return
  setFlagsFromString("--expose-gc")
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the gc function --expose-gc defines on a new context's global
  const gc = runInNewContext("gc") as () => void
  gc()
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
  await collect(times - 1)
}

describe("a frame's entry", () => {
  it("stays while its instance's state is held, and goes once it is collected", async () => {
    const runtime = ManagedRuntime.make(ComponentTree.layer)
    const tree = runtime.runSync(Effect.map(ComponentTree, (built) => built))
    const entries: Parameters<typeof framesOf>[1] = MutableRef.make(HashMap.empty())
    const frames = framesOf(
      tree,
      entries,
      MutableRef.make(HashMap.empty()),
      MutableRef.make(HashMap.empty()),
    )
    // Placed, as a composed component's render places it, the state holding its token.
    const placed = (): { readonly token: string } => {
      const held = frames.instance()
      frames.place({
        token: held.token,
        above: ROOT,
        handed: undefined,
        composition: {},
        steps: [],
        caller: {},
      })
      return held
    }
    const kept = placed()
    // A render thrown away: its state held by nothing.
    const thrownAway = placed().token
    frames.unmounted(kept.token)
    const has = (token: string): boolean => HashMap.has(MutableRef.get(entries), token)
    expect(has(thrownAway)).toBe(true)
    // The collector run, and its finalization callbacks after it, a task later.
    await collect(3)
    expect(has(thrownAway)).toBe(false)
    // Unmounted, its state still held (hidden by Activity): kept.
    expect(has(kept.token)).toBe(true)
    await runtime.dispose()
  })
})

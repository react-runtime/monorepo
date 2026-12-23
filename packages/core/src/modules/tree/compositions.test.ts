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

// A part whose render React threw away (a lazy part's retry restarted, a render that suspended)
// leaves its member drawn and never committed: the retry, a new instance, is placed as a copy, and
// committing stands in the member's place, the frame's part from then on, its props the frame's,
// drawn as a copy still (its view not remounted), with no collection of the thrown-away state
// waited for. A part drawn twice in one commit keeps its copy, the first drawn the frame's part.

describe("a part's render thrown away", () => {
  /** Frames over a new tree, a whole composition owning a frame, and its part's placing. */
  const made = () => {
    const runtime = ManagedRuntime.make(ComponentTree.layer)
    const tree = runtime.runSync(Effect.map(ComponentTree, (built) => built))
    const frames = framesOf(
      tree,
      MutableRef.make(HashMap.empty()),
      MutableRef.make(HashMap.empty()),
      MutableRef.make(HashMap.empty()),
    )
    const whole = frames.instance().token
    frames.place({
      token: whole,
      above: ROOT,
      handed: undefined,
      composition: {},
      steps: [],
      caller: {},
    })
    const part = {}
    /** The part drawn inside the whole, with token `token` and props `caller`. */
    const placed = (token: string, caller: object) =>
      frames.place({ token, above: whole, handed: whole, composition: part, steps: [], caller })
    return { frames, whole, placed }
  }

  /** Past the microtask a commit's own work runs in. */
  const pastTheCommit = async (): Promise<void> => {
    await new Promise<void>((resolve) => {
      queueMicrotask(resolve)
    })
  }

  it("has its retry, committed, stand in its place as the frame's part", async () => {
    const { frames, whole, placed } = made()
    const thrownAway = frames.instance().token
    expect(placed(thrownAway, { round: 0 })).toBe("member")
    const retry = frames.instance().token
    expect(placed(retry, { round: 1 })).toBe("copy")
    frames.commit(retry)
    await pastTheCommit()
    // The frame's part: the thrown-away render's member replaced by it, its props the frame's.
    expect(frames.partFrame(thrownAway)).toBeUndefined()
    expect(frames.partFrame(retry)).toBe(whole)
    expect(frames.callerOf(retry)).toStrictEqual({ round: 1 })
    expect(placed(retry, { round: 1 })).toBe("copy")
  })

  it("keeps a copy drawn with a part that commits with it", async () => {
    const { frames, placed } = made()
    const first = frames.instance().token
    const second = frames.instance().token
    expect(placed(first, { which: 1 })).toBe("member")
    expect(placed(second, { which: 2 })).toBe("copy")
    frames.commit(first)
    frames.commit(second)
    await pastTheCommit()
    expect(placed(first, { which: 1 })).toBe("member")
    expect(frames.callerOf(first)).toStrictEqual({ which: 1 })
    expect(frames.callerOf(second)).toStrictEqual({ which: 2 })
    expect(placed(second, { which: 2 })).toBe("copy")
  })
})

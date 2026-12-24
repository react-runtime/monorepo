import { Layer, ManagedRuntime } from "effect"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Compositions, ROOT_LAYER } from "./compositions.ts"
import { ComponentTree, ROOT } from "./scopes.ts"

// What the tree times is stopped with what it times: a node's letting go does not outlive the node
// above it closing it, and no timer outlives the root (a node's letting go, a replaced build's
// closing, a test's Provide's entry), none keeping a disposed tree reachable until it fires.

/** The longest a timer waits: a longer disposeAfter is waited out in steps of it. */
const LONGEST_TIMER = 2 ** 31 - 1

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
})

afterEach(() => {
  vi.useRealTimers()
})

describe("the scope tree's timers", () => {
  it("stop as the node above closes its subtree", async () => {
    const runtime = ManagedRuntime.make(ComponentTree.layer)
    const tree = runtime.runSync(ComponentTree)
    const parent = tree.registerNode(ROOT, Layer.empty)
    tree.claimNode(parent)
    // Never mounted: each let go after its disposeAfter, one past the longest timer.
    tree.registerNode(parent, Layer.empty, { disposeAfter: 60_000 })
    tree.registerNode(parent, Layer.empty, { disposeAfter: 3 * LONGEST_TIMER })
    expect(vi.getTimerCount()).toBe(2)
    tree.disposeNode(parent)
    expect(vi.getTimerCount()).toBe(0)
    await runtime.dispose()
  })

  it("stop as the root closes: nodes letting go, however long", async () => {
    const runtime = ManagedRuntime.make(ComponentTree.layer)
    const tree = runtime.runSync(ComponentTree)
    tree.registerNode(ROOT, Layer.empty, { disposeAfter: 60_000 })
    tree.registerNode(ROOT, Layer.empty, { disposeAfter: 3 * LONGEST_TIMER })
    expect(vi.getTimerCount()).toBe(2)
    await runtime.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("stop as the root closes: a service a list left out, to be let go", async () => {
    const runtime = ManagedRuntime.make(ComponentTree.layer)
    const tree = runtime.runSync(ComponentTree)
    const join = tree.registerJoin(ROOT, "Composer")
    const member = tree.registerNode(ROOT, Layer.empty, { join })
    tree.claimNode(join)
    tree.claimNode(member)
    tree.link(join, new Map([["listed", member]]))
    // Left out of the step's list: let go a moment later.
    tree.link(join, new Map())
    expect(vi.getTimerCount()).toBe(1)
    await runtime.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("stop as the root closes: a test's Provide's entry, gone a moment before", async () => {
    const runtime = ManagedRuntime.make(ROOT_LAYER)
    const frames = runtime.runSync(Compositions)
    frames.registerFixed("provided", ROOT)
    frames.mounted("provided")
    frames.unmounted("provided")
    expect(vi.getTimerCount()).toBe(1)
    await runtime.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })
})

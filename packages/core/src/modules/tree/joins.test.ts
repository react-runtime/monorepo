import { Effect, Layer, ManagedRuntime } from "effect"
import { describe, expect, it } from "vitest"
import { ComponentTree, ROOT } from "./scopes.ts"

// A step's join waits for its component's commit as long as its longest-lived service: a join is
// registered at a disposeAfter of 0, raised as its services join, and the timer its registration
// started must not keep the 0, or a render that yields to the event loop before its commit, as
// React's concurrent rendering does in a browser, loses the join and everything under it (an app's
// service and the socket it holds built again at the commit, the first closed before it connects).

/** Past a task: what a render yielding to the event loop before its commit waits. */
const pastATask = async (milliseconds: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds)
  })
}

describe("a step's join", () => {
  it("is kept unclaimed as long as its longest-lived service, then let go with it", async () => {
    const runtime = ManagedRuntime.make(ComponentTree.layer)
    const tree = runtime.runSync(Effect.map(ComponentTree, (built) => built))
    const join = tree.registerJoin(ROOT, "Composer")
    const member = tree.registerNode(ROOT, Layer.empty, { join, disposeAfter: 60 })
    // A render that yielded before committing: neither claimed yet, both kept.
    await pastATask(20)
    expect([tree.alive(join), tree.alive(member)]).toStrictEqual([true, true])
    // Never committed: both let go after the service's disposeAfter.
    await pastATask(100)
    expect([tree.alive(join), tree.alive(member)]).toStrictEqual([false, false])
    await runtime.dispose()
  })

  it("is kept once claimed, however long", async () => {
    const runtime = ManagedRuntime.make(ComponentTree.layer)
    const tree = runtime.runSync(Effect.map(ComponentTree, (built) => built))
    const join = tree.registerJoin(ROOT, "Composer")
    const member = tree.registerNode(ROOT, Layer.empty, { join, disposeAfter: 60 })
    tree.claimNode(join)
    tree.claimNode(member)
    await pastATask(100)
    expect([tree.alive(join), tree.alive(member)]).toStrictEqual([true, true])
    await runtime.dispose()
  })
})

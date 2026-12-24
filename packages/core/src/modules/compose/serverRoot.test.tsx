// @vitest-environment node
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { Context, Effect, Layer, ManagedRuntime } from "effect"
import { renderToString } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { ROOT_LAYER } from "#/modules/tree"
import { Service } from "./Service.ts"
import { ServiceRoot } from "./ServiceRoot.tsx"

// A root drawn on a server: a realm with no DOM, where no effect runs, so no root commits or
// unmounts. The root keeps nothing of its render: its runtime is the collector's with the rest of
// the request, never held for a FinalizationRegistry's callback (which Workers promise not to
// call), so the root's own finalizers do not run there.

/** Where the root service below tells it was let go. */
class Lives extends Context.Service<Lives, { readonly gone: () => void }>()(
  "@react-runtime/core/compose/serverRoot.test/Lives",
) {}

/** A root service telling when it is let go. */
class Ledger extends Service<Ledger>()(
  "compose/Ledger",
  //
  Effect.gen(function* () {
    const lives = yield* Lives
    yield* Effect.addFinalizer(() => Effect.sync(lives.gone))
    return { entries: 0 }
  }),
) {}

/** V8's garbage collector, run `times` times, each a task before the next (finalizers run after). */
const collect = async (times: number): Promise<void> => {
  if (times === 0) return
  setFlagsFromString("--expose-gc")
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the gc function --expose-gc defines on a new context's global
  const gc = runInNewContext("gc") as () => void
  gc()
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
  await collect(times - 1)
}

/** A server's render of a ServiceRoot over a runtime of its own, the runtime held here weakly. */
const served = (gone: () => void): WeakRef<object> => {
  const runtime = ManagedRuntime.make(
    ROOT_LAYER.pipe(
      Layer.provideMerge(Ledger.layer),
      Layer.provideMerge(Layer.succeed(Lives, { gone })),
    ),
  )
  expect(
    renderToString(
      <ServiceRoot runtime={runtime}>
        <p>served</p>
      </ServiceRoot>,
    ),
  ).toContain("served")
  return new WeakRef(runtime)
}

describe("a ServiceRoot on a server", () => {
  it("keeps nothing of its render: its runtime collected, never let go by the root", async () => {
    expect("document" in globalThis).toBe(false)
    const gone = vi.fn<() => void>()
    const runtime = served(gone)
    await collect(3)
    expect(runtime.deref()).toBeUndefined()
    expect(gone).not.toHaveBeenCalled()
  })
})

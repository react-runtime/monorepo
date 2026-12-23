import { act, cleanup, render } from "@testing-library/react"
import { Context, Effect, Layer } from "effect"
import { StrictMode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AtomServiceRoot, atomRootOver } from "./index.ts"

// The root an AtomServiceRoot draws is its ServiceRoot's, disposed with it, so what the root
// runtime an app or a page drew built for the app, and its finalizers, do not outlive it (a
// server's render's included).

afterEach(cleanup)

/** A service the root holds, telling when it is let go. */
class Ledger extends Context.Service<Ledger, { readonly entries: number }>()(
  "@react-runtime/core/atom/AtomServiceRoot.test/Ledger",
) {}

/** A microtask later, in act: when a root unmounted lets its runtime go. */
const settled = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve()
  })
}

describe(AtomServiceRoot, () => {
  it("lets its root's runtime go as it unmounts, StrictMode's remount keeping it", async () => {
    const gone = vi.fn<() => void>()
    const memoMap = Layer.makeMemoMapUnsafe()
    const root = atomRootOver(
      memoMap,
      Layer.effect(
        Ledger,
        Effect.as(
          Effect.addFinalizer(() => Effect.sync(gone)),
          { entries: 0 },
        ),
      ),
    )
    const { unmount } = render(
      <StrictMode>
        <AtomServiceRoot
          root={root}
          memoMap={memoMap}
        >
          <p>drawn</p>
        </AtomServiceRoot>
      </StrictMode>,
    )
    await settled()
    expect(gone).not.toHaveBeenCalled()
    unmount()
    await settled()
    expect(gone).toHaveBeenCalledExactlyOnceWith()
  })
})

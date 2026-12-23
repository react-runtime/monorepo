import { useAtomValue } from "@effect/atom-react"
import { act, cleanup, render, screen } from "@testing-library/react"
import { Effect, Layer, pipe } from "effect"
import type { ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  ScopedRuntime,
  Service,
  withComponentProviders,
  withModuleProviders,
  withRootProviders,
} from "#/modules/compose"
import { AtomServiceRoot, makeAtomRoot } from "./index.ts"

// What an app's root lets go as it unmounts (the component drawing the ServiceRoot's provider):
// every service below it, at
// once, whatever keeps one alive otherwise (keepAlive, eager, disposeAfter: Infinity), and what
// their atoms run.

/** Each instance's making and closing, in order. */
const told = vi.fn<(event: string) => void>()

afterEach(() => {
  cleanup()
  told.mockClear()
  vi.useRealTimers()
})

/** An instance named `name`, told made, and told closed as its scope closes. */
const made = (name: string) =>
  Effect.gen(function* () {
    told(`made ${name}`)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        told(`closed ${name}`)
      }),
    )
    return { name }
  })

/** Shared, read by the page's own service. */
class Plain extends Service<Plain>()("atom/Plain", made("plain")) {}
/** Shared, kept alive past its last reader. */
class Kept extends Service<Kept>()("atom/Kept", made("kept")) {}
/** Shared, made as the page is placed and kept alive: a gateway's socket's way. */
class Socket extends Service<Socket>()("atom/Socket", made("socket")) {}
/** Scoped to the page's subtree, made as it is placed. */
class Moduled extends Service<Moduled>()("atom/Moduled", made("module")) {}

/** The page's own service, kept past its unmount for good, with an atom whose run never ends. */
class Own extends Service<Own>()(
  "atom/Own",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const plain = yield* Plain
    const kept = yield* Kept
    const own = yield* made("own")
    const running = yield* runtime.make(
      Effect.never.pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            told("atom interrupted")
          }),
        ),
        Effect.as("done"),
      ),
    )
    return { ...own, reads: [plain.name, kept.name], running }
  }),
) {}

function PageView(): ReactNode {
  const own = Page.useService(Own)
  useAtomValue(own.running)
  return <p>{own.reads.join(" ")}</p>
}

const Page = pipe(
  PageView,
  withRootProviders(({ configure }) => [
    Plain,
    configure(Kept, { keepAlive: true }),
    configure(Socket, { eager: true, keepAlive: true }),
  ]),
  withModuleProviders(({ configure: options }) => options(Moduled, { eager: true })),
  withComponentProviders(({ configure: options }) => options(Own, { disposeAfter: Infinity })),
)

describe("an app's root unmounting", () => {
  it("lets every service below it go at once, whatever keeps one alive", async () => {
    vi.useFakeTimers()
    const memoMap = Layer.makeMemoMapUnsafe()
    const { unmount } = render(
      <AtomServiceRoot
        root={makeAtomRoot({ memoMap })}
        memoMap={memoMap}
      >
        <Page />
      </AtomServiceRoot>,
    )
    expect(screen.getByText("plain kept")).toBeInTheDocument()
    const making = told.mock.calls
      .map(([event]) => event)
      .filter((event) => event.startsWith("made"))
    expect(new Set(making)).toStrictEqual(
      new Set(["made plain", "made kept", "made socket", "made module", "made own"]),
    )
    unmount()
    // No timer runs: what lets them go is the root's own letting go, a microtask after.
    await act(async () => {
      await Promise.resolve()
    })
    const closed = told.mock.calls
      .map(([event]) => event)
      .filter((event) => !event.startsWith("made"))
    expect(new Set(closed)).toStrictEqual(
      new Set([
        "atom interrupted",
        "closed own",
        "closed module",
        "closed plain",
        "closed kept",
        "closed socket",
      ]),
    )
  })
})

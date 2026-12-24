import { act, cleanup, render } from "@testing-library/react"
import { Context, Effect, Layer, pipe } from "effect"
import { Activity, type ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Provide, TestRoot } from "#/modules/testing"
import { Service } from "./Service.ts"
import { withComponentProviders } from "./withComponentProviders.tsx"

// A component's services made as it mounts, whether or not anything reads them (eager by default),
// not at its composition's first read, its view's hook or a lookup from below. `eager: false` waits
// for that read; a composition's services are made together, so they wait only when none is eager.

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

/** Where the services below tell they were built and closed: a test's recorder. */
class Lives extends Context.Service<
  Lives,
  { readonly built: (name: string) => void; readonly closed: (name: string) => void }
>()("@react-runtime/core/compose/eager.test/Lives") {}

/** A component's service telling Lives as it is built and closed, under `name`. */
const told = (name: string) =>
  Effect.gen(function* () {
    const lives = yield* Lives
    lives.built(name)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        lives.closed(name)
      }),
    )
    return { name }
  })

/** A component's service its view never reads. */
class Watch extends Service<Watch>()("compose/Watch", told("watch")) {}

/** Another, beside it. */
class Beside extends Service<Beside>()("compose/Beside", told("beside")) {}

/** A descendant's service, over Watch from above. */
class Follower extends Service<Follower>()(
  "compose/Follower",
  //
  Effect.andThen(Watch, () => told("follower")),
) {}

/** A view reading none of its services, drawing what it is handed. */
function QuietView({ children }: { readonly children?: ReactNode }) {
  return <section>{children}</section>
}

/** Watch provided, eager as unset. */
const Quiet = pipe(QuietView, withComponentProviders(Watch))

/** Watch provided, not eager. */
const Waiting = pipe(
  QuietView,
  withComponentProviders(({ configure }) => configure(Watch, { eager: false })),
)

/** Watch not eager, Beside eager as unset: made together, at mount. */
const Mixed = pipe(
  QuietView,
  withComponentProviders(({ configure }) => [configure(Watch, { eager: false }), Beside]),
)

/** A descendant depending on Watch from above. */
function ReaderView() {
  return <p>{Reader.useService(Follower).name}</p>
}
const Reader = pipe(ReaderView, withComponentProviders(Follower))

/** `children` under a test's root, Lives recording into `built` and `closed`. */
const rooted = (
  built: (name: string) => void,
  closed: (name: string) => void,
  children: ReactNode,
): ReactNode => (
  <TestRoot>
    <Provide layer={Layer.succeed(Lives, { built, closed })}>{children}</Provide>
  </TestRoot>
)

describe("a component's services", () => {
  it("are made as their component mounts, though nothing reads them", () => {
    const built = vi.fn<(name: string) => void>()
    const closed = vi.fn<(name: string) => void>()
    render(rooted(built, closed, <Quiet />))
    expect(built).toHaveBeenCalledExactlyOnceWith("watch")
  })

  it("configured eager: false wait for a descendant depending on them", () => {
    const built = vi.fn<(name: string) => void>()
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(rooted(built, closed, <Waiting />))
    expect(built).not.toHaveBeenCalled()
    rerender(
      rooted(
        built,
        closed,
        <Waiting>
          <Reader />
        </Waiting>,
      ),
    )
    expect(built.mock.calls).toStrictEqual([["watch"], ["follower"]])
  })

  it("are made together, so one configured eager: false is made with an eager one beside it", () => {
    const built = vi.fn<(name: string) => void>()
    const closed = vi.fn<(name: string) => void>()
    render(rooted(built, closed, <Mixed />))
    expect(built).toHaveBeenCalledTimes(2)
    expect(built).toHaveBeenCalledWith("watch")
    expect(built).toHaveBeenCalledWith("beside")
  })

  it("are made again as their component mounts, though nothing reads them, once let go while it was hidden", async () => {
    const built = vi.fn<(name: string) => void>()
    const closed = vi.fn<(name: string) => void>()
    const drawn = (mode: "visible" | "hidden") =>
      rooted(
        built,
        closed,
        <Activity mode={mode}>
          <Quiet />
        </Activity>,
      )
    const { rerender } = render(drawn("visible"))
    vi.useFakeTimers()
    rerender(drawn("hidden"))
    // Past the time an instance outlives its component (a second unset).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })
    expect(closed).toHaveBeenCalledExactlyOnceWith("watch")
    rerender(drawn("visible"))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(built.mock.calls).toStrictEqual([["watch"], ["watch"]])
    expect(closed).toHaveBeenCalledExactlyOnceWith("watch")
  })
})

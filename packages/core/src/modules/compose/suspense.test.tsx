import { act, cleanup, render, screen } from "@testing-library/react"
import { Context, Effect, Layer, pipe } from "effect"
import { StrictMode, Suspense, use, type ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Provide, TestRoot } from "#/modules/testing"
import { createServiceHook, withComponentProviders } from "./withComponentProviders.tsx"
import { Service } from "./Service.ts"

// Compositions under React's Suspense: a part suspending inside a composition's view, the
// composition's own view suspending, a boundary above it hiding it again after it showed, and one
// that suspends before the composition first commits, where React keeps none of its state: what
// those renders built is closed as the retry commits, whatever its disposeAfter, and recreated
// synchronously on commit.

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

/** Past the time an instance outlives its component (1 s). */
const SETTLED = 2000

/**
 * `draw` (a render, or a rerender that suspends) in an awaited act: React 19 reveals a boundary's
 * content once what it waited on settles only when its render began in an act scope still awaited
 * (testing-library's render alone, its own act synchronous, left it on its fallback for good:
 * found in this file's first run, a bare Suspense around `use` the same).
 */
const inAct = async <T,>(draw: () => T): Promise<T> => act(async () => draw()) // eslint-disable-line @typescript-eslint/require-await -- an async act is the point (above)

/** Where the service below tells it was built and closed: a test's recorder, provided above it. */
class Lives extends Context.Service<
  Lives,
  { readonly built: () => void; readonly closed: () => void }
>()("@react-runtime/core/compose/suspense.test/Lives") {}

/** A service telling Lives when an instance of it is built and when it is let go. */
class Held extends Service<Held>()(
  "compose/Held",
  //
  Effect.gen(function* () {
    const lives = yield* Lives
    lives.built()
    yield* Effect.addFinalizer(() => Effect.sync(lives.closed))
    return { label: "held" }
  }),
) {}

/** What a suspending part reads: a promise the test settles. */
interface Waits {
  readonly promise: Promise<string>
}

/** A part reading its composition's instance, then waiting on a promise. */
function Reader({ promise }: Waits) {
  const { label } = useShellService(Held)
  return <p>{`${label} ${use(promise)}`}</p>
}

/** The fallback of every boundary below. */
const WAITING = <p>waiting</p>

/** A composition whose view holds a boundary, a part inside it waiting: the pattern apps use. */
const Shell = pipe(ShellView, withComponentProviders(Held))

/** The Shell's services, read by a part drawn in its view. */
const useShellService = createServiceHook<typeof Shell>()

function ShellView({ promise }: Waits) {
  return (
    <Suspense fallback={WAITING}>
      <Reader promise={promise} />
    </Suspense>
  )
}

/** A composition whose own view waits, after reading its instance. */
const Waiting = pipe(WaitingView, withComponentProviders(Held))

function WaitingView({ promise }: Waits) {
  const held = Waiting.useService(Held)
  return <p>{`${held.label} ${use(promise)}`}</p>
}

/** Waiting's view under a composition whose instances outlive it for good (disposeAfter Infinity). */
const Lasting = pipe(
  LastingView,
  withComponentProviders(({ configure }) => configure(Held, { disposeAfter: Infinity })),
)

function LastingView({ promise }: Waits) {
  const held = Lasting.useService(Held)
  return <p>{`${held.label} ${use(promise)}`}</p>
}

/** A composition showing its instance, waiting on nothing. */
const Steady = pipe(SteadyView, withComponentProviders(Held))

function SteadyView() {
  return <p>{`steady ${Steady.useService(Held).label}`}</p>
}

/** A part waiting on a promise, drawing nothing of a composition. */
function Gate({ promise }: Waits) {
  return <i>{use(promise)}</i>
}

/** `ui` under a test's root, with a Lives recording into `built` and `closed`. */
const rooted = (built: () => void, closed: () => void, ui: ReactNode) => (
  <TestRoot>
    <Provide layer={Layer.succeed(Lives, { built, closed })}>{ui}</Provide>
  </TestRoot>
)

/** A promise and the function settling it. */
const pending = (): {
  readonly promise: Promise<string>
  readonly resolve: (text: string) => void
} => {
  const { promise, resolve } = Promise.withResolvers<string>()
  return { promise, resolve }
}

describe("a composition under Suspense", () => {
  it("keeps its instance while a part inside its view waits, built once, under StrictMode too", async () => {
    const built = vi.fn<() => void>()
    const closed = vi.fn<() => void>()
    const { promise, resolve } = pending()
    await inAct(() =>
      render(
        rooted(
          built,
          closed,
          <StrictMode>
            <Shell promise={promise} />
          </StrictMode>,
        ),
      ),
    )
    expect(screen.getByText("waiting")).toBeDefined()
    await act(async () => {
      resolve("ready")
      await promise
    })
    expect(screen.getByText("held ready")).toBeDefined()
    expect(built).toHaveBeenCalledExactlyOnceWith()
    expect(closed).not.toHaveBeenCalled()
  })

  it("closes the instances renders waiting before its first commit made as the retry commits, and keeps its own", async () => {
    vi.useFakeTimers()
    const built = vi.fn<() => void>()
    const closed = vi.fn<() => void>()
    const { promise, resolve } = pending()
    await inAct(() =>
      render(
        rooted(
          built,
          closed,
          <Suspense fallback={WAITING}>
            <Waiting promise={promise} />
          </Suspense>,
        ),
      ),
    )
    expect(screen.getByText("waiting")).toBeDefined()
    await act(async () => {
      resolve("ready")
      await promise
    })
    expect(screen.getByText("held ready")).toBeDefined()
    // React keeps no state of a render that never committed: its retry is a new instance, whose
    // service is built anew; the ones before closed right after it commits, no timer run. Three
    // builds with React 19.3.1 (its first render, React's pre-render of the waiting tree, and the
    // retry that commits); two of them closed.
    expect(built.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(built.mock.calls.length - closed.mock.calls.length).toBe(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SETTLED)
    })
    expect(built.mock.calls.length - closed.mock.calls.length).toBe(1)
    expect(screen.getByText("held ready")).toBeDefined()
  })

  it("closes them whatever their disposeAfter", async () => {
    const built = vi.fn<() => void>()
    const closed = vi.fn<() => void>()
    const { promise, resolve } = pending()
    await inAct(() =>
      render(
        rooted(
          built,
          closed,
          <Suspense fallback={WAITING}>
            <Lasting promise={promise} />
          </Suspense>,
        ),
      ),
    )
    await act(async () => {
      resolve("ready")
      await promise
    })
    expect(screen.getByText("held ready")).toBeDefined()
    expect(built.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(built.mock.calls.length - closed.mock.calls.length).toBe(1)
  })

  it("keeps the instance of every one committing with it, under StrictMode too", async () => {
    vi.useFakeTimers()
    const built = vi.fn<() => void>()
    const closed = vi.fn<() => void>()
    const { promise, resolve } = pending()
    await inAct(() =>
      render(
        rooted(
          built,
          closed,
          <StrictMode>
            <Suspense fallback={WAITING}>
              <Waiting promise={promise} />
              <Waiting promise={promise} />
            </Suspense>
          </StrictMode>,
        ),
      ),
    )
    await act(async () => {
      resolve("ready")
      await promise
    })
    expect(screen.getAllByText("held ready")).toHaveLength(2)
    expect(built.mock.calls.length - closed.mock.calls.length).toBe(2)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SETTLED)
    })
    expect(built.mock.calls.length - closed.mock.calls.length).toBe(2)
    expect(screen.getAllByText("held ready")).toHaveLength(2)
  })

  it("keeps its instance while a boundary above it hides it again, however long", async () => {
    vi.useFakeTimers()
    const built = vi.fn<() => void>()
    const closed = vi.fn<() => void>()
    const page = (gate: ReactNode) =>
      rooted(
        built,
        closed,
        <Suspense fallback={WAITING}>
          <Steady />
          {gate}
        </Suspense>,
      )
    const { rerender } = await inAct(() => render(page(null)))
    expect(screen.getByText("steady held")).toBeDefined()
    const { promise, resolve } = pending()
    await inAct(() => {
      rerender(page(<Gate promise={promise} />))
    })
    expect(screen.getByText("waiting")).toBeDefined()
    // Hidden longer than an instance outlives its component: still its own.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(closed).not.toHaveBeenCalled()
    await act(async () => {
      resolve("open")
      await promise
    })
    expect(screen.getByText("steady held")).toBeDefined()
    expect(screen.getByText("open")).toBeDefined()
    expect(built).toHaveBeenCalledExactlyOnceWith()
    expect(closed).not.toHaveBeenCalled()
  })

  it("lets go of its instance once it is gone, after waiting", async () => {
    vi.useFakeTimers()
    const built = vi.fn<() => void>()
    const closed = vi.fn<() => void>()
    const { promise, resolve } = pending()
    const { rerender } = await inAct(() =>
      render(rooted(built, closed, <Shell promise={promise} />)),
    )
    await act(async () => {
      resolve("ready")
      await promise
    })
    expect(screen.getByText("held ready")).toBeDefined()
    rerender(rooted(built, closed, null))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SETTLED)
    })
    expect(built).toHaveBeenCalledExactlyOnceWith()
    expect(closed).toHaveBeenCalledExactlyOnceWith()
  })
})

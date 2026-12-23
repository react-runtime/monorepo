import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { act, cleanup, render, screen } from "@testing-library/react"
import { Context, Effect, Layer, ManagedRuntime } from "effect"
import { StrictMode, Suspense, use, type ReactNode } from "react"
import { renderToString } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Service, ServiceRoot } from "#/modules/compose"
import { ROOT_LAYER } from "#/modules/tree"
import { built, buildServices, Provide, TestRoot, testRootWith } from "./testing.ts"

// The root that draws a runtime owns it: a
// ServiceRoot lets its runtime go as it unmounts, and one whose render never committed is let go
// by a later root's first commit, or once React lets go of the state it was drawn with (a server's
// render, which commits nothing). buildServices' services refuse once they were let go, and a
// test's Provide builds its stand-in once a drawing.

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** Where the root service below tells it was built and let go: a recorder each test makes. */
class Lives extends Context.Service<
  Lives,
  { readonly built: () => void; readonly gone: () => void }
>()("@react-runtime/core/testing/roots.test/Lives") {}

/** A root service telling when each instance of it is built and let go. */
class Ledger extends Service<Ledger>()(
  "testing/Ledger",
  //
  Effect.gen(function* () {
    const lives = yield* Lives
    lives.built()
    yield* Effect.addFinalizer(() => Effect.sync(lives.gone))
    return { entries: 0 }
  }),
) {}

/** A recorder of the ledgers built and let go, and the root services over it. */
const ledgers = () => {
  const lives = { built: vi.fn<() => void>(), gone: vi.fn<() => void>() }
  const layer = Ledger.layer.pipe(Layer.provideMerge(Layer.succeed(Lives, lives)))
  /** How many are built and not let go. */
  const alive = (): number => lives.built.mock.calls.length - lives.gone.mock.calls.length
  return { ...lives, layer, alive }
}

/** A microtask later, in act: when a root unmounted, or a root's first commit, lets runtimes go. */
const settled = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve()
  })
}

/**
 * `draw` in an awaited act: React 19 reveals a boundary's content once what it waited on settles
 * only when its render began in an act scope still awaited (compose/suspense.test.tsx).
 */
const inAct = async <T,>(draw: () => T): Promise<T> => act(async () => draw()) // eslint-disable-line @typescript-eslint/require-await -- an async act is the point (above)

/** What a boundary shows while its child waits. */
const WAITING = <p>waiting</p>

/** A promise the test settles, and its settling. */
const pending = () => {
  const { promise, resolve } = Promise.withResolvers<string>()
  return { promise, resolve }
}

/** A child waiting on `promise`, then showing what it settled with. */
function Waits({ promise }: { readonly promise: Promise<string> }): ReactNode {
  return <p>{use(promise)}</p>
}

/** A child whose render throws. */
function Throws(): ReactNode {
  throw new Error("drawn wrong")
}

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

describe(ServiceRoot, () => {
  it("lets the runtime it draws go as it unmounts, StrictMode's remount keeping it", async () => {
    const ledger = ledgers()
    const runtime = ManagedRuntime.make(ROOT_LAYER.pipe(Layer.provideMerge(ledger.layer)))
    const { unmount } = render(
      <StrictMode>
        <ServiceRoot runtime={runtime}>
          <p>drawn</p>
        </ServiceRoot>
      </StrictMode>,
    )
    await settled()
    expect(ledger.built).toHaveBeenCalledExactlyOnceWith()
    expect(ledger.gone).not.toHaveBeenCalled()
    unmount()
    await settled()
    expect(ledger.gone).toHaveBeenCalledExactlyOnceWith()
  })

  it("lets a root whose render React threw away (it waited) go as a later root first commits", async () => {
    const ledger = ledgers()
    const { promise, resolve } = pending()
    await inAct(() =>
      render(
        <Suspense fallback={WAITING}>
          <TestRoot layer={ledger.layer}>
            <Waits promise={promise} />
          </TestRoot>
        </Suspense>,
      ),
    )
    expect(screen.getByText("waiting")).toBeDefined()
    // Each render that waited built its root, and none committed: none let go yet.
    expect(ledger.built.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(ledger.gone).not.toHaveBeenCalled()
    await act(async () => {
      resolve("ready")
      await promise
    })
    await settled()
    expect(screen.getByText("ready")).toBeDefined()
    // The retry's root committed: the roots of the renders thrown away before it let go, its own kept.
    expect(ledger.gone.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(ledger.alive()).toBe(1)
  })

  it("lets a root whose render threw go as a later root first commits", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const thrown = ledgers()
    expect(() =>
      render(
        <TestRoot layer={thrown.layer}>
          <Throws />
        </TestRoot>,
      ),
    ).toThrow("drawn wrong")
    expect(thrown.built.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(thrown.gone).not.toHaveBeenCalled()
    const later = ledgers()
    render(
      <TestRoot layer={later.layer}>
        <p>drawn</p>
      </TestRoot>,
    )
    await settled()
    expect(thrown.alive()).toBe(0)
    expect(later.alive()).toBe(1)
  })

  it("lets a root no commit follows go once React lets go of it: a render to a string in a DOM's realm", async () => {
    const ledger = ledgers()
    expect(
      renderToString(
        <TestRoot layer={ledger.layer}>
          <p>served</p>
        </TestRoot>,
      ),
    ).toContain("served")
    expect(ledger.built).toHaveBeenCalledExactlyOnceWith()
    expect(ledger.gone).not.toHaveBeenCalled()
    // The collector run, and its finalization callbacks after it, a task later.
    await collect(3)
    expect(ledger.gone).toHaveBeenCalledExactlyOnceWith()
  })
})

/** A module's service over Ledger. */
class Page extends Service<Page>()(
  "testing/Page",
  //
  Effect.map(Ledger, (ledger) => ({ ledger })),
) {}

describe(buildServices, () => {
  it("refuses its services once the last root built over them unmounted, saying to build them again", async () => {
    const ledger = ledgers()
    const services = buildServices(ledger.layer)
    expect(services.get(Ledger)).toStrictEqual({ entries: 0 })
    const { unmount } = render(<p>first</p>, { wrapper: testRootWith(services.layer) })
    unmount()
    await settled()
    expect(ledger.gone).toHaveBeenCalledExactlyOnceWith()
    expect(() => services.get(Ledger)).toThrow(/Call buildServices again/u)
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => render(<p>again</p>, { wrapper: testRootWith(services.layer) })).toThrow(
      /Call buildServices again/u,
    )
    expect(() => built(Page, Page.layer.pipe(Layer.provide(services.layer)))).toThrow(
      /Call buildServices again/u,
    )
  })
})

/** A stand-in for an ancestor's service, its builds counted. */
class Shelf extends Context.Service<Shelf, { readonly label: string }>()(
  "@react-runtime/core/testing/roots.test/Shelf",
) {}

describe(Provide, () => {
  it("builds its stand-in once a drawing under StrictMode", async () => {
    const builds = vi.fn<() => void>()
    const layer = Layer.effect(
      Shelf,
      Effect.sync(() => {
        builds()
        return { label: "shelf" }
      }),
    )
    render(
      <StrictMode>
        <TestRoot>
          <Provide layer={layer}>
            <p>inside</p>
          </Provide>
        </TestRoot>
      </StrictMode>,
    )
    await settled()
    expect(screen.getByText("inside")).toBeDefined()
    expect(builds).toHaveBeenCalledExactlyOnceWith()
  })
})

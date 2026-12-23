import { RegistryContext, useAtomValue } from "@effect/atom-react"
import { act, cleanup, render, screen } from "@testing-library/react"
import { Context, Effect, Layer, pipe } from "effect"
import { AsyncResult, Atom, Reactivity } from "effect/reactivity"
import { use } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  Service,
  withComponentProviders,
  withRootProviders,
  ScopedRuntime,
} from "#/modules/compose"
import { AtomServiceRoot, answered, makeAtomRoot } from "./index.ts"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

/**
 * An app-wide service (once the root's globals), a shared service its components declare: its
 * builds counted.
 */
const clockBuilt = vi.fn<() => { readonly now: number }>(() => ({ now: 7 }))

/** The app's clock, declared by the components whose services read it (withRootProviders). */
class Clock extends Service<Clock>()(
  "atom/Clock",
  //
  Effect.sync(() => clockBuilt()),
) {}

/** An atom of a service's own runtime, asking the clock. */
const nowThrough = Effect.flatMap(ScopedRuntime, (runtime) =>
  runtime.atom(Effect.map(Clock, (clock) => clock.now)),
)

/** A root service whose atom asks the clock through its own runtime. */
class Store extends Service<Store>()(
  "atom/Store",
  //
  Effect.map(nowThrough, (now) => ({ now })),
) {}

/** A second root service, its atom through its own runtime too. */
class Ledger extends Service<Ledger>()(
  "atom/Ledger",
  //
  Effect.map(nowThrough, (now) => ({ now })),
) {}

/** Now's own service: the two root services' atoms, yielded in its make and handed on. */
class NowService extends Service<NowService>()(
  "atom/NowService",
  //
  Effect.gen(function* () {
    const store = yield* Store
    const ledger = yield* Ledger
    return { store: store.now, ledger: ledger.now }
  }),
) {}

function NowView() {
  const now = Now.useService(NowService)
  const shown = [useAtomValue(now.store), useAtomValue(now.ledger)].map((read) =>
    AsyncResult.isSuccess(read) ? String(read.value) : "waiting",
  )
  return <p>{`now ${shown.join(" ")}`}</p>
}
// The root services its service reads declared by it too, and the clock they read (a component is
// self-sufficient): App's instances, reused.
const Now = pipe(
  NowView,
  withRootProviders(Clock, Store, Ledger),
  withComponentProviders(NowService),
)

/** The app's root component: its shared services declared (withRootProviders), the rest below. */
const App = pipe(AppView, withRootProviders(Clock, Store, Ledger))

function AppView() {
  return <Now />
}

/**
 * A root service whose atom reads the clock through the service's own runtime, over what it is
 * built over, and whose build reads the root runtime's Reactivity.
 */
class Reading extends Service<Reading>()(
  "atom/Reading",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const now = yield* runtime.atom(
      Effect.gen(function* () {
        const clock = yield* Clock
        return clock.now
      }),
    )
    // The Reactivity it is built over, which effect-atom's runtimes are given too.
    const reactivity = yield* Reactivity.Reactivity
    return { now, reactivity }
  }),
) {}

/** Its component's own service, handing on its atom and its Reactivity. */
class ReadingNow extends Service<ReadingNow>()(
  "atom/ReadingNow",
  //
  Effect.map(Reading, (reading) => ({ now: reading.now, reactivity: reading.reactivity })),
) {}

/** The Reactivity an atoms runtime of effect-atom's is given, read through one. */
const reactivityAtom = Atom.runtime(Layer.empty).atom(
  Effect.map(Reactivity.Reactivity, (reactivity) => reactivity),
)

function ReadingView() {
  const reading = ReadingNow_.useService(ReadingNow)
  const now = useAtomValue(reading.now)
  const fromAtoms = useAtomValue(reactivityAtom)
  const same = AsyncResult.isSuccess(fromAtoms) && fromAtoms.value === reading.reactivity
  return (
    <p>{`reading ${AsyncResult.isSuccess(now) ? String(now.value) : "waiting"} ${same ? "same" : "apart"}`}</p>
  )
}
const ReadingNow_ = pipe(
  ReadingView,
  withRootProviders(Clock, Reading),
  withComponentProviders(ReadingNow),
)

describe(makeAtomRoot, () => {
  it("builds the framework's root alone, effect-atom's Reactivity in it: the app's part a service its components declare, one instance for every service reading it", async () => {
    clockBuilt.mockClear()
    const memoMap = Layer.makeMemoMapUnsafe()
    const root = makeAtomRoot({ memoMap })
    render(
      <AtomServiceRoot
        root={root}
        memoMap={memoMap}
      >
        <App />
        <ReadingNow_ />
      </AtomServiceRoot>,
    )
    await expect(screen.findByText("now 7 7")).resolves.toBeDefined()
    await expect(screen.findByText("reading 7 same")).resolves.toBeDefined()
    expect(clockBuilt).toHaveBeenCalledExactlyOnceWith()
  })

  it("holds the memo map it is handed while drawn, read by nothing or not", async () => {
    const memoMap = Layer.makeMemoMapUnsafe()
    const root = makeAtomRoot({ memoMap })
    const reads = vi.fn<(read: () => unknown) => void>()
    // A tree reading no atom: nothing holds the memo map's seed but the root.
    function Quiet() {
      const registry = use(RegistryContext)
      reads(() => registry.get(Atom.runtime.memoMap))
      return <p>quiet</p>
    }
    render(
      <AtomServiceRoot
        root={root}
        memoMap={memoMap}
      >
        <Quiet />
      </AtomServiceRoot>,
    )
    // Past the registry's next task, when it lets go of a node nothing reads.
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 20)
      })
    })
    expect(reads.mock.calls.at(-1)?.[0]()).toBe(memoMap)
  })
})

/** A transport, telling the test when it is built and let go. */
class Transport extends Context.Service<Transport, { readonly id: number }>()(
  "@react-runtime/core/atom/atom.test/Transport",
) {}

/** The transport's layer and its life recorded: one layer object, as a resource's is. */
const transports = () => {
  const built = vi.fn<() => void>()
  const released = vi.fn<() => void>()
  const layer = Layer.effect(
    Transport,
    Effect.gen(function* () {
      built()
      const id = built.mock.calls.length
      yield* Effect.addFinalizer(() => Effect.sync(released))
      return { id }
    }),
  )
  return { built, released, layer }
}

/** The transport's life, for the test below. */
const printTransport = transports()

/** A service provided for the app, built over the transport's layer. */
class Printing extends Context.Service<Printing, { readonly transport: number }>()(
  "@react-runtime/core/atom/atom.test/Printing",
) {
  static readonly layer = Layer.effect(
    Printing,
    Effect.gen(function* () {
      const { id } = yield* Transport
      return { transport: id }
    }),
  ).pipe(Layer.provide(printTransport.layer))
}

/** An atom asking the transport through an atoms runtime over the same layer. */
const viaAtom = Atom.runtime(printTransport.layer).atom(
  Effect.gen(function* () {
    const { id } = yield* Transport
    return id
  }),
)

/** Printing's transport, for a view: a view reads its component services alone. */
class ShowsPrinting extends Service<ShowsPrinting>()(
  "atom/ShowsPrinting",
  //
  Effect.map(Printing, ({ transport }) => ({ transport })),
) {}

/** A component providing Printing for the app, showing its transport and the atom's. */
const Printer = pipe(
  PrinterView,
  withRootProviders(Printing),
  withComponentProviders(ShowsPrinting),
)

function PrinterView() {
  const printing = Printer.useService(ShowsPrinting)
  const read = useAtomValue(viaAtom)
  const atom = AsyncResult.isSuccess(read) ? String(read.value) : "waiting"
  return <p>{`service ${String(printing.transport)} atom ${atom}`}</p>
}

describe("the app's one memo map", () => {
  it("makes a resource one instance for a service withRootProviders builds and an atoms runtime, freed once neither holds it", async () => {
    vi.useFakeTimers()
    const memoMap = Layer.makeMemoMapUnsafe()
    const root = makeAtomRoot({ memoMap })
    const page = (shown: boolean) => (
      <AtomServiceRoot
        root={root}
        memoMap={memoMap}
      >
        {shown ? <Printer /> : null}
      </AtomServiceRoot>
    )
    const { rerender } = render(page(true))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByRole("paragraph")).toHaveTextContent("service 1 atom 1")
    expect(printTransport.built).toHaveBeenCalledExactlyOnceWith()
    rerender(page(false))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })
    expect(printTransport.released).toHaveBeenCalledExactlyOnceWith()
  })
})

describe(answered, () => {
  it("seeds an atom, its first run skipped", () => {
    const read = vi.fn<() => number>(() => 0)
    const asked = Atom.make(read)
    expect(answered(asked, 5)).toStrictEqual([asked, 5, { skipInitialRun: true }])
    expect(read).not.toHaveBeenCalled()
  })
})

import { RegistryContext, useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import { act, cleanup, render, screen } from "@testing-library/react"
import { userEvent } from "@testing-library/user-event"
import { Cause, Context, Effect, Layer, pipe } from "effect"
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity"
import { useReducer, type JSX } from "react"
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest"
import {
  Service,
  withComponentProviders,
  withRootProviders,
  ScopedRuntime,
} from "#/modules/compose"
import { testRootWith } from "#/modules/testing"

// The atoms runtime a service's make reads, `yield* ScopedRuntime`, with no explicit type
// parameter: effect-atom's runtime API over the services its build sees, each method answering an
// Effect of the atom it makes (yielded in the layer for the reference), its requirements make's.

// The letting-go waits on a fake clock: only setTimeout and clearTimeout faked, what the scope
// tree lets a node go with, and the clock kept moving with real time, so user events, findBy and
// waitFor run as before; a helper advances it past the wait at once.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** A shared service the component declares. */
class Catalog extends Service<Catalog>()(
  "atom/Catalog",
  //
  Effect.sync(() => ({ lists: ["animals", "birds"] })),
) {}

/**
 * A service no component declares, read by an atom to fail as it runs: a plain Context.Service,
 * which the types leave unchecked (a shared Service's read undeclared is refused by type).
 */
class Session extends Context.Service<Session, { readonly name: string }>()(
  "@react-runtime/core/atom/runtime.test/Session",
) {}

/** When the refreshed atom's Effect stops: its own scope's finalizer. */
const stopped = vi.fn<() => void>()

/** When the counted atom, refreshed by its reactivity key, runs. */
const counted = vi.fn<() => void>()

/** An atom of effect-atom's default runtime, refreshed whenever "counted" is invalidated. */
const COUNTED = Atom.make(
  Effect.sync(() => {
    counted()
    return counted.mock.calls.length
  }),
).pipe(Atom.withReactivity(["counted"]))

/** The component's own service: atoms and actions through its runtime. */
class Picker extends Service<Picker>()(
  "atom/Picker",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const picked = yield* runtime.make("none")
    const lists = yield* runtime.atom(Effect.map(Catalog, (catalog) => catalog.lists.join(",")))
    const account = yield* runtime.atom(Effect.map(Session, (session) => session.name))
    const pick = yield* runtime.fn((name: string, get) =>
      Effect.map(Catalog, (catalog) => {
        get.set(picked, catalog.lists.includes(name) ? name : "unknown")
      }),
    )
    const scoped = yield* runtime.atom((get) =>
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Effect.sync(stopped))
        return get(picked)
      }),
    )
    const invalidate = yield* runtime.fn(() => Effect.void, { reactivityKeys: ["counted"] })
    // The curried form, `fn<Arg>()`, as effect-atom's.
    const named = yield* runtime.fn<string>()((name) => Effect.succeed(name.length))
    // make, synchronous when possible and an AsyncResult when needed: a function of get answering
    // a value plain, an Effect reading a service an AsyncResult over the build's services.
    const pickedLabel = yield* runtime.make((get) => `picked: ${get(picked)}`)
    const listCount = yield* runtime.make(Effect.map(Catalog, (catalog) => catalog.lists.length))
    return { picked, lists, account, pick, scoped, invalidate, named, pickedLabel, listCount }
  }),
) {}

/** A result shown: its value, or its failure's first line. */
const shown = (result: AsyncResult.AsyncResult<string | number, unknown>): string => {
  if (AsyncResult.isSuccess(result)) return String(result.value)
  return AsyncResult.isFailure(result)
    ? `failed: ${Cause.pretty(result.cause).split("\n", 1)[0] ?? ""}`
    : "waiting"
}

function PickerView(): JSX.Element {
  const picker = Composed.useService(Picker)
  const pick = useAtomSet(picker.pick)
  const invalidate = useAtomSet(picker.invalidate)
  const refresh = useAtomRefresh(picker.scoped)
  return (
    <>
      <p>{`lists ${shown(useAtomValue(picker.lists))}`}</p>
      <p>{`account ${shown(useAtomValue(picker.account))}`}</p>
      <p>{`picked ${useAtomValue(picker.picked)}`}</p>
      <p>{useAtomValue(picker.pickedLabel)}</p>
      <p>{`list count ${shown(useAtomValue(picker.listCount))}`}</p>
      <p>{`scoped ${shown(useAtomValue(picker.scoped))}`}</p>
      <p>{`counted ${shown(useAtomValue(COUNTED))}`}</p>
      <button
        type="button"
        onClick={() => {
          pick("birds")
        }}
      >
        pick
      </button>
      <button
        type="button"
        onClick={refresh}
      >
        refresh
      </button>
      <button
        type="button"
        onClick={() => {
          invalidate()
        }}
      >
        invalidate
      </button>
    </>
  )
}
const Composed = pipe(PickerView, withRootProviders(Catalog), withComponentProviders(Picker))

/** `ui` under `registry` and a test's root. */
const drawn = (ui: JSX.Element, registry = AtomRegistry.make()) =>
  render(<RegistryContext value={registry}>{ui}</RegistryContext>, {
    wrapper: testRootWith(Layer.empty),
  })

describe("a service's runtime", () => {
  it("adds what its atoms read to the service's requirements, their values typed", () => {
    /** What a layer requires. */
    type Needs<L> = L extends Layer.Layer<infer _Out, infer _Error, infer In> ? In : never
    /** What an atom holds. */
    type Holds<T> = T extends Atom.Atom<infer A> ? A : never
    /** The service's shape. */
    type Shape = Context.Service.Shape<typeof Picker>
    expectTypeOf<Needs<typeof Picker.layer>>().toEqualTypeOf<Catalog | Session>()
    expectTypeOf<Holds<Shape["lists"]>>().toEqualTypeOf<AsyncResult.AsyncResult<string>>()
    expectTypeOf<Shape["named"]>().toEqualTypeOf<Atom.AtomResultFn<string, number>>()
    // Atom's own constructors, handed on: a value's atom as Atom.make makes it, no AsyncResult.
    expectTypeOf<Shape["picked"]>().toEqualTypeOf<Atom.Writable<string>>()
    expectTypeOf<Shape["pickedLabel"]>().toEqualTypeOf<Atom.Atom<string>>()
    expectTypeOf<Shape["listCount"]>().toEqualTypeOf<Atom.Atom<AsyncResult.AsyncResult<number>>>()
  })

  it("reads what its component declares, through effect-atom's atom and fn", async () => {
    drawn(<Composed />)
    await expect(screen.findByText("lists animals,birds")).resolves.toBeInTheDocument()
    // make: a service read an AsyncResult, a function of get plain, at the first draw.
    expect(screen.getByText("list count 2")).toBeInTheDocument()
    expect(screen.getByText("picked: none")).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole("button", { name: "pick" }))
    await expect(screen.findByText("picked birds")).resolves.toBeInTheDocument()
  })

  it("finds none its component does not declare, as the atom runs", async () => {
    drawn(<Composed />)
    await expect(
      screen.findByText(/^account failed: .*Service not found: \S+runtime\.test\/Session/u),
    ).resolves.toBeInTheDocument()
  })

  it("runs each atom in a scope of its own, closed as it runs again, not the service's", async () => {
    drawn(<Composed />)
    await expect(screen.findByText("scoped none")).resolves.toBeInTheDocument()
    const before = stopped.mock.calls.length
    await userEvent.setup().click(screen.getByRole("button", { name: "refresh" }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(stopped.mock.calls.length - before).toBe(1)
  })

  it("shares the app's Reactivity: a key it invalidates refreshes another runtime's atom", async () => {
    drawn(<Composed />)
    await expect(screen.findByText(/^counted \d+$/u)).resolves.toBeInTheDocument()
    const before = counted.mock.calls.length
    await userEvent.setup().click(screen.getByRole("button", { name: "invalidate" }))
    await vi.waitFor(() => {
      expect(counted.mock.calls.length - before).toBe(1)
    })
  })
})

/** The page drawn and dropped by a button, a new instance each time it is drawn again. */
function Cycling(): JSX.Element {
  const [drawnNow, flip] = useReducer((now: boolean) => !now, true)
  return (
    <>
      <button
        type="button"
        onClick={flip}
      >
        cycle
      </button>
      {drawnNow && <Composed />}
    </>
  )
}

/** Past an instance's letting go, on the fake clock (the scope tree's default, a second), in an act. */
const lettingGo = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1100)
  })
}

describe("a service's runtime, once its service is gone", () => {
  it("leaves nothing in the registry: an instance drawn again adds no node for good", async () => {
    const registry = AtomRegistry.make()
    drawn(<Cycling />, registry)
    const user = userEvent.setup()
    await expect(screen.findByText("lists animals,birds")).resolves.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "cycle" }))
    await lettingGo()
    const first = registry.getNodes().size
    await user.click(screen.getByRole("button", { name: "cycle" }))
    await expect(screen.findByText("lists animals,birds")).resolves.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "cycle" }))
    await lettingGo()
    expect(registry.getNodes().size).toBe(first)
  })
})

/** A shared service built over nothing, read only by Above's atom. */
class Below extends Service<Below>()(
  "atom/Below",
  //
  Effect.gen(function* () {
    yield* Effect.addFinalizer(() => Effect.sync(belowClosed))
    return { id: crypto.randomUUID() }
  }),
) {}

/** When Below closes. */
const belowClosed = vi.fn<() => void>()

/** A shared service whose atom alone reads Below. */
class Above extends Service<Above>()(
  "atom/Above",
  //
  Effect.flatMap(ScopedRuntime, (runtime) =>
    Effect.map(runtime.atom(Effect.map(Below, (below) => below.id)), (below) => ({ below })),
  ),
) {}

/** Above's atom, for a view: a view reads its component services alone. */
class ShowsAbove extends Service<ShowsAbove>()(
  "atom/ShowsAbove",
  //
  Effect.map(Above, ({ below }) => ({ below })),
) {}

/** Above kept alive past its last provider, Below declared after it: built when the atom reads it. */
function KeepingView(): JSX.Element {
  const above = Keeping.useService(ShowsAbove)
  return <p>{`above over ${shown(useAtomValue(above.below))}`}</p>
}
const Keeping = pipe(
  KeepingView,
  withRootProviders(({ configure }) => [configure(Above, { keepAlive: true }), Below]),
  withComponentProviders(ShowsAbove),
)

describe("a shared service's runtime", () => {
  it("subscribes to what its atoms read, held for the service's life", async () => {
    const { rerender } = drawn(<Keeping />)
    await expect(screen.findByText(/^above over [\d\-a-f]{36}$/u)).resolves.toBeInTheDocument()
    const before = belowClosed.mock.calls.length
    // Its provider gone, the root kept (unmounting it lets everything go).
    rerender(null)
    await lettingGo()
    // Below's provider gone, Above kept alive: its atom's read holds Below.
    expect(belowClosed.mock.calls.length - before).toBe(0)
  })
})

// The runtime read as ScopedRuntime, on the context and yielded as props are, stripped from the
// requirements of the service's resulting Effect type: an Effect a make yields reads the make's
// runtime, and an atom's own Effect is refused it.

/** A count and its bump, made through the runtime of whichever service's make yields it. */
const counter = Effect.gen(function* () {
  const runtime = yield* ScopedRuntime
  const count = yield* runtime.make(0)
  const bump = yield* runtime.fnSync((_: unknown, get) => {
    get.set(count, get(count) + 1)
  })
  return { count, bump }
})

/** A component's service built by the helper alone, and one whose atom reads the runtime. */
class Tally extends Service<Tally>()(
  "atom/Tally",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const { count, bump } = yield* counter
    // An atom's run reading the runtime: refused, as its atoms would be made at each run.
    const inAtom = yield* runtime.atom(
      Effect.flatMap(ScopedRuntime, (again) => Effect.map(again.make(1), () => "made")),
    )
    return { count, bump, inAtom }
  }),
) {}

function TallyView(): JSX.Element {
  const tally = Tallied.useService(Tally)
  const bump = useAtomSet(tally.bump)
  return (
    <>
      <p>{`count ${String(useAtomValue(tally.count))}`}</p>
      <p>{`in an atom ${shown(useAtomValue(tally.inAtom))}`}</p>
      <button
        type="button"
        onClick={() => {
          bump(undefined)
        }}
      >
        bump
      </button>
    </>
  )
}
const Tallied = pipe(TallyView, withComponentProviders(Tally))

describe("a service's runtime, read as ScopedRuntime", () => {
  it("is no requirement of the service's layer, and one of an Effect outside a make", () => {
    /** What a layer requires. */
    type Needs<L> = L extends Layer.Layer<infer _Out, infer _Error, infer In> ? In : never
    /** What an Effect requires. */
    type Requires<E> = E extends Effect.Effect<infer _A, infer _E, infer R> ? R : never
    expectTypeOf<Needs<typeof Tally.layer>>().toEqualTypeOf<never>()
    expectTypeOf<Requires<typeof counter>>().toEqualTypeOf<ScopedRuntime>()
  })

  it("reaches an Effect the make yields, whose atoms are the instance's", async () => {
    drawn(<Tallied />)
    expect(screen.getByText("count 0")).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole("button", { name: "bump" }))
    await expect(screen.findByText("count 1")).resolves.toBeInTheDocument()
  })

  it("is refused to an atom's run, naming the service", async () => {
    drawn(<Tallied />)
    await expect(
      screen.findByText(
        /^in an atom failed: .*An atom of \S*Tally made an atom through its ScopedRuntime:/u,
      ),
    ).resolves.toBeInTheDocument()
  })
})

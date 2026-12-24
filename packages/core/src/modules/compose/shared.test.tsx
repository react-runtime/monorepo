import { RegistryContext, RegistryProvider, useAtomValue } from "@effect/atom-react"
import { act, cleanup, render, screen } from "@testing-library/react"
import { userEvent } from "@testing-library/user-event"
import { Context, Effect, Layer, Option, pipe, type Scope } from "effect"
import { AsyncResult } from "effect/reactivity"
import { use, useReducer, type ComponentType, type JSX } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { testRootWith } from "#/modules/testing"
import { Service } from "./Service.ts"
import { ScopedRuntime } from "./runtime.ts"
import { withComponentProviders, withRootProviders } from "./withComponentProviders.tsx"

// Shared services and what they were built over. An instance holds, through the memo map, the
// shared services its make read (`yield*`), as long as it lives, and lets them go after it, so
// one provided by a component that never provided the other is not left over a closed one once
// the component that did goes. A build sees the shared services its own component declares alone
// (a component must be self-sufficient), and a component's service holds them for its whole
// life, read through their class or not: ref counted or not, they are there for the layer's life.

// The letting-go waits on a fake clock: only setTimeout and clearTimeout faked, what the scope
// tree lets a node go with, and the clock kept moving with real time, so user events, findBy and
// waitFor run as usual; a helper advances it past the wait at once.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** Where the services below tell they were closed: a root service of the test's. */
class Lives extends Context.Service<Lives, { readonly closed: (name: string) => void }>()(
  "@react-runtime/core/compose/shared.test/Lives",
) {}

/** An id for the instance, told to Lives as it is closed. */
const living = (name: string): Effect.Effect<string, never, Lives | Scope.Scope> =>
  Effect.gen(function* () {
    const lives = yield* Lives
    const id = `${name}-${crypto.randomUUID()}`
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        lives.closed(name)
      }),
    )
    return id
  })

/** A shared service built over nothing shared. */
class Below extends Service<Below>()(
  "compose/Below",
  //
  Effect.map(living("below"), (id) => ({ id })),
) {}

/** A shared service built over Below. */
class Above extends Service<Above>()(
  "compose/Above",
  //
  Effect.gen(function* () {
    const below = yield* Below
    const id = yield* living("above")
    return { id, below: below.id }
  }),
) {}

/** A component's own service built over Below, a shared one. */
class Own extends Service<Own>()(
  "compose/Own",
  //
  Effect.gen(function* () {
    const below = yield* Below
    const id = yield* living("own")
    return { id, below: below.id }
  }),
) {}

/** A shared service built over Above, so over Below too. */
class Top extends Service<Top>()(
  "compose/Top",
  //
  Effect.gen(function* () {
    const above = yield* Above
    const id = yield* living("top")
    return { id, above: above.id, below: above.below }
  }),
) {}

/** What Ping and Pong make: typed apart, as two classes inferring each other's do not type-check. */
interface Pinged {
  readonly pinged: true
}

/**
 * Ping's make, built over Pong. Typed without the requirement: since a service's instance type
 * carries its layer's requirements (Requires), two classes each requiring the other are
 * refused by type as they are declared (TS2310); the run time's refusal is what this pins.
 */
// oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the cycle's requirement left out of the type, which refuses it
const pinging = Effect.gen(function* () {
  yield* Pong
  return { pinged: true as const }
}) as Effect.Effect<Pinged>

/** Pong's make, built over Ping, typed without it as Ping's is. */
// oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the cycle's requirement left out of the type, which refuses it
const ponging = Effect.gen(function* () {
  yield* Ping
  return { pinged: true as const }
}) as Effect.Effect<Pinged>

/** One of two shared services each built over the other: a cycle no order resolves. */
class Ping extends Service<Ping>()(
  "compose/Ping",
  //
  pinging,
) {}

/** The other of the cycle. */
class Pong extends Service<Pong>()(
  "compose/Pong",
  //
  ponging,
) {}

/** A shared service reading Below through its `use`. */
class UsingBelow extends Service<UsingBelow>()(
  "compose/UsingBelow",
  //
  Effect.gen(function* () {
    const below = yield* Below.use((one) => Effect.succeed(one.id))
    const id = yield* living("using")
    return { id, below }
  }),
) {}

/** A shared service reading Below through its `useSync`. */
class SyncingBelow extends Service<SyncingBelow>()(
  "compose/SyncingBelow",
  //
  Effect.gen(function* () {
    const below = yield* Below.useSync((one) => one.id)
    const id = yield* living("syncing")
    return { id, below }
  }),
) {}

/** A component's own service reading Below through no class: what Effect.serviceOption finds. */
class Optional extends Service<Optional>()(
  "compose/Optional",
  //
  Effect.gen(function* () {
    // react-runtime-lint-disable-next-line react-runtime/reads-in-requirements -- the read outside its requirements is what this service pins: what the tree hands it
    const below = yield* Effect.serviceOption(Below)
    const id = yield* living("optional")
    return { id, below: Option.match(below, { onNone: () => "none", onSome: (one) => one.id }) }
  }),
) {}

/** A plain Context.Service, not made by Service, provided for the app. */
class PlainBelow extends Context.Service<PlainBelow, { readonly id: string }>()(
  "@react-runtime/core/compose/shared.test/PlainBelow",
) {
  static readonly layer = Layer.effect(
    PlainBelow,
    Effect.map(living("plain"), (id) => ({ id })),
  )
}

/** A shared service built over the plain one. */
class OverPlain extends Service<OverPlain>()(
  "compose/OverPlain",
  //
  Effect.gen(function* () {
    const plain = yield* PlainBelow
    const id = yield* living("over")
    return { id, below: plain.id }
  }),
) {}

/**
 * A component's own service over the plain one, which the types leave unchecked (a library's
 * service is plain): what a read its component does not declare is refused by at run time alone.
 */
class OwnOverPlain extends Service<OwnOverPlain>()(
  "compose/OwnOverPlain",
  //
  Effect.gen(function* () {
    const plain = yield* PlainBelow
    const id = yield* living("own over plain")
    return { id, below: plain.id }
  }),
) {}

// A view reads its component services alone: each below hands its view the shared
// instances its component declares.

/** OverPlain's instance, for a view. */
class ShowsOver extends Service<ShowsOver>()(
  "compose/ShowsOver",
  //
  Effect.map(OverPlain, (over) => ({ over })),
) {}

/** Above's and Below's instances, for a view. */
class ShowsAbove extends Service<ShowsAbove>()(
  "compose/ShowsAbove",
  //
  Effect.all({ above: Above, below: Below }),
) {}

/** OverPlain's and the plain service's instances, for a view. */
class ShowsPlain extends Service<ShowsPlain>()(
  "compose/ShowsPlain",
  //
  Effect.all({ over: OverPlain, plain: PlainBelow }),
) {}

/** Top's instance, for a view. */
class ShowsTop extends Service<ShowsTop>()(
  "compose/ShowsTop",
  //
  Effect.map(Top, (top) => ({ top })),
) {}

/** UsingBelow's and SyncingBelow's instances, for a view. */
class ShowsUsing extends Service<ShowsUsing>()(
  "compose/ShowsUsing",
  //
  Effect.all({ using: UsingBelow, syncing: SyncingBelow }),
) {}

/** Nothing drawn: what the types refuse below. */
function RefusedView(): JSX.Element {
  return <p>refused</p>
}

/** Provides Below for the app, reading nothing. */
function BelowOnlyView(): JSX.Element {
  return <p>below only</p>
}
const BelowOnly = pipe(BelowOnlyView, withRootProviders(Below))

/** A component's own service reading no shared service. */
class ReadsNone extends Service<ReadsNone>()(
  "compose/ReadsNone",
  //
  Effect.map(living("none"), (id) => ({ id })),
) {}

/** Below declared, its own service built and reading none of it. */
function DeclaringUnreadView(): JSX.Element {
  return <p>{`declaring unread ${DeclaringUnread.useService(ReadsNone).id}`}</p>
}
const DeclaringUnread = pipe(
  DeclaringUnreadView,
  withRootProviders(Below),
  withComponentProviders(ReadsNone),
)

/** Below declared kept alive, read by nothing. */
function KeptBelowOnlyView(): JSX.Element {
  return <p>kept below only</p>
}
const KeptBelowOnly = pipe(
  KeptBelowOnlyView,
  withRootProviders(({ configure }) => configure(Below, { keepAlive: true })),
)

/**
 * Provides OverPlain alone, reading it: one built for it does not find the plain service it reads,
 * which it does not declare (the types leave a plain one unchecked; Above alone, over Below, they
 * refuse: below).
 */
function OverPlainOnlyView(): JSX.Element {
  const { over } = OverPlainOnly.useService(ShowsOver)
  return <p>{`over ${over.below}`}</p>
}
const OverPlainOnly = pipe(
  OverPlainOnlyView,
  withRootProviders(OverPlain),
  withComponentProviders(ShowsOver),
)

/** Provides OverPlain and the plain service it is built over, reading neither. */
function OverAndPlainView(): JSX.Element {
  return <p>over and plain</p>
}
const OverAndPlain = pipe(OverAndPlainView, withRootProviders(OverPlain, PlainBelow))

// Refused by type: Above reads Below, which the composition does not declare.
// @ts-expect-error -- Below: a shared service this composition's services need, undeclared
export const AboveOnly = pipe(RefusedView, withRootProviders(Above))

/** Its own service, over the Below it declares. */
function OwningView(): JSX.Element {
  const own = Owning.useService(Own)
  return <p>{`own over ${own.below}`}</p>
}
const Owning = pipe(OwningView, withRootProviders(Below), withComponentProviders(Own))

/** Its own service, over a plain service it does not declare: refused at run time. */
function OwningUndeclaredView(): JSX.Element {
  const own = OwningUndeclared.useService(OwnOverPlain)
  return <p>{`own over ${own.below}`}</p>
}
const OwningUndeclared = pipe(OwningUndeclaredView, withComponentProviders(OwnOverPlain))

/** Provides the plain service for the app, reading nothing. */
function PlainOnlyView(): JSX.Element {
  return <p>plain only</p>
}
const PlainOnly = pipe(PlainOnlyView, withRootProviders(PlainBelow))

// Own reads Below, a shared Service its composition does not declare: read from above, which the
// lint rule provided-above holds to a component above, and the run time refuses where none is
// (OwningUndeclared).
export const RefusedUndeclared = pipe(RefusedView, withComponentProviders(Own))

/** Its own service reading Below through no class, the Below it declares. */
function OptionalView(): JSX.Element {
  const optional = OptionalOwning.useService(Optional)
  return <p>{`optional over ${optional.below}`}</p>
}
const OptionalOwning = pipe(
  OptionalView,
  withRootProviders(Below),
  withComponentProviders(Optional),
)

/** The same read, Below declared by another component alone. */
function OptionalElsewhereView(): JSX.Element {
  const optional = OptionalElsewhere.useService(Optional)
  return <p>{`optional elsewhere ${optional.below}`}</p>
}
const OptionalElsewhere = pipe(OptionalElsewhereView, withComponentProviders(Optional))

/** `First` drawn until hidden, `Second` beside it, after it. */
function Side({
  First,
  Second,
}: {
  readonly First: ComponentType
  readonly Second: ComponentType
}): JSX.Element {
  const [shown, hide] = useReducer(() => false, true)
  return (
    <>
      <button
        type="button"
        onClick={hide}
      >
        hide
      </button>
      {shown && <First />}
      <Second />
    </>
  )
}

/** How long a component's holding outlives it, and a little more: the scope tree's default. */
const LET_GO = 1100

/** Real time past a holding's letting go: what holds a shared service is let go on a timer. */
const lettingGo = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(LET_GO)
  })
}

/** A root whose Lives tells `closed`. */
const rootTelling = (closed: (name: string) => void) =>
  testRootWith(Layer.succeed(Lives, { closed }))

describe("a shared service", () => {
  it("is not reused by a component not declaring what it was built over, drawn beside one that does", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    // OverPlainOnly does not reuse OverAndPlain's OverPlain, which would read PlainBelow through
    // a declaration not its own (alone it fails, below): an instance is reused only by a
    // declaration resolving what it read the same way (tags bound in withRootProviders), so it
    // fails as it does alone. The types leave a plain class unchecked; a shared Service's reads
    // are declared with it.
    expect(() =>
      render(
        <>
          <OverAndPlain />
          <OverPlainOnly />
        </>,
        { wrapper: rootTelling(() => undefined) },
      ),
    ).toThrow(/reads \S+shared\.test\/PlainBelow, which nothing it is built over provides/u)
  })

  it("is let go before what it was built over, everything going at once", async () => {
    const closed = vi.fn<(name: string) => void>()
    // Below's provider drawn first, so let go first: what Above was built over outlives it alone.
    render(
      <>
        <BelowOnly />
        <Reversed />
      </>,
      { wrapper: rootTelling(closed) },
    )
    cleanup()
    await lettingGo()
    expect(closed.mock.calls).toStrictEqual([["above"], ["below"]])
  })
})

describe("a component's service", () => {
  it("holds the shared services its component declares, after another component providing them goes", async () => {
    const closed = vi.fn<(name: string) => void>()
    render(
      <Side
        First={BelowOnly}
        Second={Owning}
      />,
      { wrapper: rootTelling(closed) },
    )
    await userEvent.setup().click(screen.getByRole("button", { name: "hide" }))
    await lettingGo()
    expect(closed).not.toHaveBeenCalled()
    expect(screen.getByText(/^own over below-/u)).toBeInTheDocument()
    cleanup()
    await lettingGo()
    expect(closed.mock.calls).toStrictEqual([["own"], ["below"]])
  })

  it("finds none through no class: a node acquires what it reads through its class alone", async () => {
    const closed = vi.fn<(name: string) => void>()
    // Below declared, never read through its class: never built, as shared services are made on
    // demand, not upfront.
    render(<OptionalOwning />, { wrapper: rootTelling(closed) })
    expect(screen.getByText("optional over none")).toBeInTheDocument()
    cleanup()
    await lettingGo()
    expect(closed.mock.calls).toStrictEqual([["optional"]])
  })

  it("reads none another component declares through no class either", () => {
    render(
      <>
        <BelowOnly />
        <OptionalElsewhere />
      </>,
      { wrapper: rootTelling(() => undefined) },
    )
    expect(screen.getByText("optional elsewhere none")).toBeInTheDocument()
  })
})

/** What a view shows of Top: the instances it was built over. */
function TopView({ top }: { readonly top: Context.Service.Shape<typeof Top> }): JSX.Element {
  return <p>{`top over ${top.above} over ${top.below}`}</p>
}

/** Above and Below declared in the opposite order to the one they are built in. */
function ReversedView(): JSX.Element {
  const { above, below } = Reversed.useService(ShowsAbove)
  return <p>{`above over ${above.below}, below ${below.id}`}</p>
}
const Reversed = pipe(
  ReversedView,
  withRootProviders(Above, Below),
  withComponentProviders(ShowsAbove),
)

/**
 * A shared service and the plain one it reads, declared in two steps, the reader first: the run
 * time builds them in any order. The types ask for a shared service read before or with its reader
 * (below), as they leave a plain one unchecked.
 */
function StepsView(): JSX.Element {
  const { over, plain } = Steps.useService(ShowsPlain)
  return <p>{`over ${over.below}, plain ${plain.id}`}</p>
}
const Steps = pipe(
  StepsView,
  withRootProviders(OverPlain),
  withRootProviders(PlainBelow),
  withComponentProviders(ShowsPlain),
)

// Refused by type: Above's step declares no Below, which a later step does.
export const StepsRefused = pipe(
  RefusedView,
  // @ts-expect-error -- Below: a shared service this composition's services need, undeclared
  withRootProviders(Above),
  withRootProviders(Below),
)

/** A chain of three declared from its top down. */
function ChainView(): JSX.Element {
  const { top } = Chain.useService(ShowsTop)
  return <TopView top={top} />
}
const Chain = pipe(
  ChainView,
  withRootProviders(Top, Above, Below),
  withComponentProviders(ShowsTop),
)

/** Ping read, as a component's service of its reads it: each built only as it is read. */
class ShowsPing extends Service<ShowsPing>()(
  "compose/ShowsPing",
  //
  Effect.map(Ping, () => ({ pinged: true })),
) {}

/** Each of two built over the other, one read. */
function CycleView(): JSX.Element {
  return <p>{`cycle ${String(Cycle.useService(ShowsPing).pinged)}`}</p>
}
const Cycle = pipe(CycleView, withRootProviders(Ping, Pong), withComponentProviders(ShowsPing))

describe("shared services declared in any order", () => {
  it("builds one over another declared after it, the other first", async () => {
    const closed = vi.fn<(name: string) => void>()
    render(<Reversed />, { wrapper: rootTelling(closed) })
    const shown = screen.getByText(/^above over below-/u).textContent
    expect(shown).toMatch(/^above over (?<below>below-\S+), below \k<below>$/u)
    cleanup()
    await lettingGo()
    // Still let go before what it was built over.
    expect(closed.mock.calls).toStrictEqual([["above"], ["below"]])
  })

  it("builds one over another a later step declares", () => {
    render(<Steps />, { wrapper: rootTelling(() => undefined) })
    expect(screen.getByText(/^over plain-/u).textContent).toMatch(
      /^over (?<plain>plain-\S+), plain \k<plain>$/u,
    )
  })

  it("builds a chain declared from its top down", () => {
    render(<Chain />, { wrapper: rootTelling(() => undefined) })
    expect(screen.getByText(/^top over above-\S+ over below-/u)).toBeInTheDocument()
  })

  it("refuses a cycle, naming it", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => render(<Cycle />, { wrapper: rootTelling(() => undefined) })).toThrow(
      /Ping -> \S+compose\/Pong -> \S+Ping are each built over the next/u,
    )
  })
})

/** A component's service, which no shared service sees. */
class Local extends Service<Local>()(
  "compose/Local",
  //
  Effect.sync(() => ({ local: true })),
) {}

/** Local read the way the types refuse (a cast): what the run time says of it. */
// oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- read past the type that refuses it, for the run time's answer
const localUnchecked = Local as unknown as Effect.Effect<{ readonly local: boolean }>

/** A shared service whose make reads a component's service. */
class ReadsLocal extends Service<ReadsLocal>()(
  "compose/ReadsLocal",
  Effect.map(localUnchecked, ({ local }) => ({ local })),
) {}

/** A shared service whose atom reads a component's service. */
class AtomReadsLocal extends Service<AtomReadsLocal>()(
  "compose/AtomReadsLocal",
  Effect.flatMap(ScopedRuntime, (runtime) =>
    Effect.map(runtime.atom(localUnchecked), (local) => ({ local })),
  ),
) {}

/** ReadsLocal read the way the types refuse (it is declared past them, below). */
// oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- read past the type that refuses its declaration, for the run time's answer
const readsLocalUnchecked = ReadsLocal as unknown as Effect.Effect<
  Context.Service.Shape<typeof ReadsLocal>
>

/** ReadsLocal read by a component's service: built as it is read, never before. */
class ShowsReadsLocal extends Service<ShowsReadsLocal>()(
  "compose/ShowsReadsLocal",
  //
  Effect.map(readsLocalUnchecked, ({ local }) => ({ local })),
) {}

function ReadingLocalView(): JSX.Element {
  return <p>{`reading local ${String(ReadingLocal.useService(ShowsReadsLocal).local)}`}</p>
}

/** AtomReadsLocal read the way the types refuse (it is declared past them, below). */
// oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- read past the type that refuses its declaration, for the run time's answer
const atomReadsLocalUnchecked = AtomReadsLocal as unknown as Effect.Effect<
  Context.Service.Shape<typeof AtomReadsLocal>
>

/** AtomReadsLocal's atom, for a view: a view reads its component services alone. */
class ShowsAtomLocal extends Service<ShowsAtomLocal>()(
  "compose/ShowsAtomLocal",
  //
  Effect.map(atomReadsLocalUnchecked, ({ local }) => ({ local })),
) {}
const ReadingLocal = pipe(
  ReadingLocalView,
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- declared past the type that refuses it, for the run time's answer
  withRootProviders(ReadsLocal as never),
  withComponentProviders(Local),
  withComponentProviders(ShowsReadsLocal),
)

function AtomReadingLocalView(): JSX.Element {
  const result = useAtomValue(AtomReadingLocal.useService(ShowsAtomLocal).local)
  return <p>{AsyncResult.isFailure(result) ? `failed ${String(result.cause)}` : "waiting"}</p>
}
const AtomReadingLocal = pipe(
  AtomReadingLocalView,
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- declared past the type that refuses it, for the run time's answer
  withRootProviders(AtomReadsLocal as never),
  withComponentProviders(Local, ShowsAtomLocal),
)

// One factory making every service: a service made for each instance, read by one made for the
// app, is a read of what it is not built over, named so.
describe("a component's service read by a shared one", () => {
  it("fails the shared service's build, naming both", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => render(<ReadingLocal />, { wrapper: rootTelling(() => undefined) })).toThrow(
      /compose\/ReadsLocal, provided for the app by .*, reads \S+compose\/Local, which nothing it is built over provides: a service made for the app sees the root's services and the shared services its component declares, no component's service/u,
    )
  })

  it("fails the shared service's atom reading it, naming both", () => {
    render(
      <RegistryProvider>
        <AtomReadingLocal />
      </RegistryProvider>,
      { wrapper: rootTelling(() => undefined) },
    )
    expect(
      screen.getByText(
        /^failed .*compose\/AtomReadsLocal, provided for the app by .*, reads \S+compose\/Local, which nothing it is built over provides/u,
      ),
    ).toBeInTheDocument()
  })
})

/** Above kept alive past its last provider, Below shared: provided by one component. */
function KeepingView(): JSX.Element {
  return <p>keeping</p>
}
const Keeping = pipe(
  KeepingView,
  withRootProviders(({ configure }) => [configure(Above, { keepAlive: true }), Below]),
)

describe("a read of a shared service", () => {
  it("in a shared service's build, finds none the component it is built for does not declare", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => render(<OverPlainOnly />, { wrapper: rootTelling(() => undefined) })).toThrow(
      /reads \S+shared\.test\/PlainBelow, which nothing it is built over provides/u,
    )
  })

  it("in a component's service, finds none its component does not declare", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => render(<OwningUndeclared />, { wrapper: rootTelling(() => undefined) })).toThrow(
      /reads \S+shared\.test\/PlainBelow, which nothing it is built over provides/u,
    )
  })

  it("in a component's service, finds none another component declares either", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() =>
      render(
        <>
          <PlainOnly />
          <OwningUndeclared />
        </>,
        { wrapper: rootTelling(() => undefined) },
      ),
    ).toThrow(/reads \S+shared\.test\/PlainBelow, which nothing it is built over provides/u)
  })

  it("by a service kept alive keeps what it read alive too", async () => {
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(<Keeping />, { wrapper: rootTelling(closed) })
    // Its provider gone, the root kept (unmounting it lets everything go).
    rerender(null)
    await lettingGo()
    // Below, shared, has Above, kept alive, among its users.
    expect(closed).not.toHaveBeenCalled()
  })
})

/** What each build of Flaky comes to, in order, as the test below sets it. */
const flaky = vi.fn<() => "built" | "dies" | "waits">()

/** A shared service whose build dies, waits for ever, or succeeds, as `flaky` says. */
class Flaky extends Service<Flaky>()(
  "compose/Flaky",
  //
  Effect.suspend(() => {
    const outcome = flaky()
    if (outcome === "dies") return Effect.die(new Error("Flaky died as it was built"))
    if (outcome === "waits") return Effect.never
    return Effect.succeed({ flaky: "flaky" })
  }),
) {}

/** A shared service reading Flaky lazily, in an atom alone. */
class LazyReader extends Service<LazyReader>()(
  "compose/LazyReader",
  //
  Effect.flatMap(ScopedRuntime, (runtime) =>
    Effect.map(runtime.atom(Effect.map(Flaky, (one) => one.flaky)), (via) => ({ via })),
  ),
) {}

/** LazyReader's atom handed on, unread by its component: Flaky read lazily, as the atom runs. */
class ViaReader extends Service<ViaReader>()(
  "compose/ViaReader",
  //
  Effect.map(LazyReader, (reader) => ({ via: reader.via })),
) {}

/** How the test below reads LazyReader's atom after its holder is gone: from the registry. */
const reached = vi.fn<(read: () => AsyncResult.AsyncResult<string, unknown>) => void>()

/** LazyReader kept alive, and Flaky, declared by one component, whose view reads no atom. */
function FirstHolderView(): JSX.Element {
  const { via } = FirstHolder.useService(ViaReader)
  const registry = use(RegistryContext)
  reached(() => registry.get(via))
  return <p>first holder</p>
}
const FirstHolder = pipe(
  FirstHolderView,
  withRootProviders(({ configure }) => [configure(LazyReader, { keepAlive: true }), Flaky]),
  withComponentProviders(ViaReader),
)

/** Flaky declared and read in a component's service. */
class ShowsFlaky extends Service<ShowsFlaky>()(
  "compose/ShowsFlaky",
  //
  Effect.map(Flaky, (one) => ({ flaky: one.flaky })),
) {}
function FlakyHolderView(): JSX.Element {
  return <p>{`holder ${FlakyHolder.useService(ShowsFlaky).flaky}`}</p>
}
const FlakyHolder = pipe(
  FlakyHolderView,
  withRootProviders(Flaky),
  withComponentProviders(ShowsFlaky),
)

/** `children` under one registry, kept across draws. */
const page = (children: JSX.Element | null): JSX.Element => (
  <RegistryProvider>{children}</RegistryProvider>
)

describe("a shared service read lazily, from another's atom", () => {
  // Not acquired straight into the reader's scope: Effect's RcMap would keep a failed build
  // cached while that acquisition held it, the reader's whole life (kept alive: the app's), so no
  // component could build it again; one that waited would stay building in the background, every
  // later acquisition refused as a cycle.
  it.each<readonly ["dies" | "waits"]>([["dies"], ["waits"]])(
    "whose build %s is built again by the next component declaring it",
    async (outcome) => {
      vi.spyOn(console, "error").mockReturnValue(undefined)
      flaky.mockReset()
      flaky.mockReturnValueOnce(outcome).mockReturnValue("built")
      const { rerender } = render(page(<FirstHolder />), {
        wrapper: rootTelling(() => undefined),
      })
      const read = reached.mock.calls.at(-1)?.[0]
      // Its holder gone; LazyReader, kept alive, stays. Flaky, read by nothing yet, was never
      // built.
      rerender(page(null))
      await lettingGo()
      expect(flaky).not.toHaveBeenCalled()
      // LazyReader's atom reads Flaky, which no component holds: built for it, which fails.
      expect(read !== undefined && AsyncResult.isFailure(read())).toBe(true)
      // The next component declaring Flaky builds it once more.
      rerender(page(<FlakyHolder />))
      expect(screen.getByText("holder flaky")).toBeInTheDocument()
      expect(flaky).toHaveBeenCalledTimes(2)
    },
  )
})

/** Reads Below through `use` and `useSync`, Below declared after them. */
function UsingView(): JSX.Element {
  const { using, syncing } = Using.useService(ShowsUsing)
  return <p>{`using ${using.below}, syncing ${syncing.below}`}</p>
}
const Using = pipe(
  UsingView,
  withRootProviders(UsingBelow, SyncingBelow, Below),
  withComponentProviders(ShowsUsing),
)

/** Reads the plain one, declared after its reader. */
function PlainView(): JSX.Element {
  const { over } = Plain.useService(ShowsOver)
  return <p>{`over plain ${over.below}`}</p>
}
const Plain = pipe(
  PlainView,
  withRootProviders(OverPlain, PlainBelow),
  withComponentProviders(ShowsOver),
)

describe("a read through use and useSync, or of a plain Context.Service", () => {
  it("subscribes through use and useSync: what they read built first, let go after", async () => {
    const closed = vi.fn<(name: string) => void>()
    render(<Using />, { wrapper: rootTelling(closed) })
    expect(screen.getByText(/^using below-\S+, syncing below-\S+$/u)).toBeInTheDocument()
    cleanup()
    await lettingGo()
    expect(closed).toHaveBeenCalledTimes(3)
    expect(closed.mock.calls.at(-1)).toStrictEqual(["below"])
  })

  it("subscribes to a plain Context.Service a component declares: built first, let go after", async () => {
    const closed = vi.fn<(name: string) => void>()
    render(<Plain />, { wrapper: rootTelling(closed) })
    expect(screen.getByText(/^over plain plain-/u)).toBeInTheDocument()
    cleanup()
    await lettingGo()
    expect(closed.mock.calls).toStrictEqual([["over"], ["plain"]])
  })
})

describe(withRootProviders, () => {
  // Shared services are made on demand, not upfront, when first missing: even keepAlive ones are
  // not built ahead, as nothing gains by it.
  it("builds none of its services as the composition is placed: each as it is first read", async () => {
    const closed = vi.fn<(name: string) => void>()
    render(
      <>
        <BelowOnly />
        <KeptBelowOnly />
        <DeclaringUnread />
      </>,
      { wrapper: rootTelling(closed) },
    )
    expect(screen.getByText(/^declaring unread none-/u)).toBeInTheDocument()
    cleanup()
    await lettingGo()
    // Below never built, so never let go: nothing read it, kept alive or not, its component's own
    // service built beside it.
    expect(closed.mock.calls).toStrictEqual([["none"]])
  })
})

import { act, cleanup, render, screen } from "@testing-library/react"
import { Context, Effect, Layer, pipe, type Scope } from "effect"
import { lazy, Suspense, type JSX } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { testRootWith } from "#/modules/testing"
import { Service } from "./Service.ts"
import { withComponentProviders, withRootProviders } from "./withComponentProviders.tsx"

// Chains of shared abstract services: from a component's service onwards, instances stay
// separate at any depth, so a chain of depth 3 with 2 options at every depth has 4 variants that
// stay apart. A component's service reads Relay, bound to RelayA or RelayB, each reading Source,
// bound to SourceA or SourceB. Each of the four ways of binding them is a chain of instances of
// its own. Binding an abstract service builds an instance only where no chain of the same
// dependencies exists yet, and reuses the one alive otherwise, so a station drawn later builds
// only the part of its chain no other has; a chain's instances go with the last component binding
// them so, a part two chains share with the last. A class bound that reads nothing is an instance
// of its own, reusable in any combination: one for every chain, for its class declared itself,
// and for another abstract service it implements. Nor is a service between them always a chain's
// own: RelayC, reading no Source, is one instance for chains binding Source otherwise. What is
// reused depends on whether the exact chain below a service already exists (common for a service
// without dependencies, less so for a long chain): Head, reading Relay, is one instance over
// RelayC whatever binds Source, and one a source over RelayA. And as what is injected is decided
// by the declaring component's own bindings, a component bringing in a shared service binds every
// abstract service in the chain below it, at any depth, as nobody else can: one missing is
// refused by type, and at run time though an ancestor binds it or another component has the very
// chain alive. Put together, the abstract classes a component binds decide whether new instances
// are made: a chain is borrowed from its bottom while it matches, built on top where it diverges,
// borrowed as built after, while alive. And a part of a chain stays alive while a component drawn
// later (lazily mounted) reads it, what sat on top let go.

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

/** Where the services below tell they were built and closed: a root service of the test's. */
class Lives extends Context.Service<
  Lives,
  { readonly built: (name: string) => void; readonly closed: (name: string) => void }
>()("@react-runtime/core/compose/abstractChains.test/Lives") {}

/** `name` told built to Lives, and closed as its scope closes. */
const living = (name: string): Effect.Effect<void, never, Lives | Scope.Scope> =>
  Effect.gen(function* () {
    const lives = yield* Lives
    lives.built(name)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        lives.closed(name)
      }),
    )
  })

/**
 * What every level is: its name, and its instance's id, made as it is built, read as they are
 * called (an abstract service's shape holds atoms, functions and objects of them, never a plain
 * value).
 */
interface Named {
  readonly name: () => string
  readonly id: () => string
}

/** What a reader shows of a level: its name and id, as read. */
interface Shown {
  readonly name: string
  readonly id: string
}

/** What a relay is: also the id of the source it was built over. */
interface Relayed extends Named {
  readonly source: () => string
}

/** An instance named `name`, told built, with an id of its own. */
const instance = (name: string): Effect.Effect<Named, never, Lives | Scope.Scope> =>
  Effect.map(living(name), () => {
    const id = crypto.randomUUID()
    return { name: () => name, id: () => id }
  })

/** The deepest level: a shared abstract service. */
abstract class Source extends Service<Source, Named>()("compose/Source") {}

/** One implementing Source, reading nothing. */
class SourceA extends Service<SourceA>()(
  "compose/SourceA",
  //
  instance("source a"),
) {}

/** The other. */
class SourceB extends Service<SourceB>()(
  "compose/SourceB",
  //
  instance("source b"),
) {}

/** The middle level: a shared abstract service whose implementations read Source. */
abstract class Relay extends Service<Relay, Relayed>()("compose/Relay") {}

/** A relay named `label`, over the Source its component binds. */
const relaying = (label: string): Effect.Effect<Relayed, never, Source | Lives | Scope.Scope> =>
  Effect.gen(function* () {
    const source = yield* Source
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- a shared service reads the instance bound for its component itself, never a facade (each of its instances one a resolution of what its make read): its value that instance's for good
    const relay = yield* instance(`${label} over ${source.name()}`)
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- a shared service reads the instance bound for its component itself, never a facade (each of its instances one a resolution of what its make read): its value that instance's for good
    const over = source.id()
    return { ...relay, source: () => over }
  })

/** One implementing Relay. */
class RelayA extends Service<RelayA>()(
  "compose/RelayA",
  //
  relaying("relay a"),
) {}

/** The other. */
class RelayB extends Service<RelayB>()(
  "compose/RelayB",
  //
  relaying("relay b"),
) {}

/** A third implementing Relay, reading no Source: what binds Source plays no part in it. */
class RelayC extends Service<RelayC>()(
  "compose/RelayC",
  //
  Effect.map(instance("relay c"), (relay) => ({ ...relay, source: () => "none" })),
) {}

/** The top level: a component's service reading Relay, as its composition binds it. */
class Reads extends Service<Reads>()(
  "compose/Reads",
  //
  Effect.map(Relay, (relay) => ({
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- its component binds one class, never another by props: the facade points at it for good
    name: relay.name(),
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- as above
    relay: relay.id(),
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- as above
    source: relay.source(),
  })),
) {}

/** A station's line: its relay's name, the ids of its relay and source as data. */
function Line({
  label,
  reads,
}: {
  readonly label: string
  readonly reads: Context.Service.Shape<typeof Reads>
}): JSX.Element {
  return (
    <p
      data-relay={reads.relay}
      data-source={reads.source}
    >{`${label}: ${reads.name}`}</p>
  )
}

function StationAAView(): JSX.Element {
  return (
    <Line
      label="aa"
      reads={StationAA.useService(Reads)}
    />
  )
}
const StationAA = pipe(
  StationAAView,
  withRootProviders(({ configure }) => [
    configure(Relay, { service: RelayA }),
    configure(Source, { service: SourceA }),
  ]),
  withComponentProviders(Reads),
)

function StationABView(): JSX.Element {
  return (
    <Line
      label="ab"
      reads={StationAB.useService(Reads)}
    />
  )
}
const StationAB = pipe(
  StationABView,
  withRootProviders(({ configure }) => [
    configure(Relay, { service: RelayA }),
    configure(Source, { service: SourceB }),
  ]),
  withComponentProviders(Reads),
)

function StationBAView(): JSX.Element {
  return (
    <Line
      label="ba"
      reads={StationBA.useService(Reads)}
    />
  )
}
const StationBA = pipe(
  StationBAView,
  withRootProviders(({ configure }) => [
    configure(Relay, { service: RelayB }),
    configure(Source, { service: SourceA }),
  ]),
  withComponentProviders(Reads),
)

function StationBBView(): JSX.Element {
  return (
    <Line
      label="bb"
      reads={StationBB.useService(Reads)}
    />
  )
}
const StationBB = pipe(
  StationBBView,
  withRootProviders(({ configure }) => [
    configure(Relay, { service: RelayB }),
    configure(Source, { service: SourceB }),
  ]),
  withComponentProviders(Reads),
)

/** StationAA's bindings again, declared in the other order and by another component. */
function AgainAAView(): JSX.Element {
  return (
    <Line
      label="aa again"
      reads={AgainAA.useService(Reads)}
    />
  )
}
const AgainAA = pipe(
  AgainAAView,
  withRootProviders(({ configure }) => [
    configure(Source, { service: SourceA }),
    configure(Relay, { service: RelayA }),
  ]),
  withComponentProviders(Reads),
)

function StationCAView(): JSX.Element {
  return (
    <Line
      label="ca"
      reads={StationCA.useService(Reads)}
    />
  )
}
const StationCA = pipe(
  StationCAView,
  withRootProviders(({ configure }) => [
    configure(Relay, { service: RelayC }),
    configure(Source, { service: SourceA }),
  ]),
  withComponentProviders(Reads),
)

function StationCBView(): JSX.Element {
  return (
    <Line
      label="cb"
      reads={StationCB.useService(Reads)}
    />
  )
}
const StationCB = pipe(
  StationCBView,
  withRootProviders(({ configure }) => [
    configure(Relay, { service: RelayC }),
    configure(Source, { service: SourceB }),
  ]),
  withComponentProviders(Reads),
)

/** A shared service above Relay, concrete: the same instance only where the whole chain below is. */
class Head extends Service<Head>()(
  "compose/Head",
  //
  Effect.gen(function* () {
    const relay = yield* Relay
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- a shared service reads the instance bound for its component itself, never a facade (each of its instances one a resolution of what its make read): its value that instance's for good
    const named = yield* instance(`head over ${relay.name()}`)
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- a shared service reads the instance bound for its component itself, never a facade (each of its instances one a resolution of what its make read): its value that instance's for good
    return { ...named, relay: relay.id() }
  }),
) {}

/** A component's service reading Head. */
class ReadsHead extends Service<ReadsHead>()(
  "compose/ReadsHead",
  //
  Effect.map(Head, (head) => ({ name: head.name(), id: head.id(), own: crypto.randomUUID() })),
) {}

/** What a head's row shows: the head's name and id, and its component's own service's id. */
interface Headed extends Shown {
  readonly own: string
}

/** A head's row: its name, its instance's id and its component's own service's as data. */
function HeadRow({
  label,
  named,
}: {
  readonly label: string
  readonly named: Headed
}): JSX.Element {
  return (
    <p
      data-head={named.id}
      data-own={named.own}
    >{`${label}: ${named.name}`}</p>
  )
}

function HeadAAView(): JSX.Element {
  return (
    <HeadRow
      label="head aa"
      named={HeadAA.useService(ReadsHead)}
    />
  )
}
const HeadAA = pipe(
  HeadAAView,
  withRootProviders(({ configure }) => [
    configure(Relay, { service: RelayA }),
    configure(Source, { service: SourceA }),
    Head,
  ]),
  withComponentProviders(ReadsHead),
)

function HeadABView(): JSX.Element {
  return (
    <HeadRow
      label="head ab"
      named={HeadAB.useService(ReadsHead)}
    />
  )
}
const HeadAB = pipe(
  HeadABView,
  withRootProviders(({ configure }) => [
    configure(Relay, { service: RelayA }),
    configure(Source, { service: SourceB }),
    Head,
  ]),
  withComponentProviders(ReadsHead),
)

function HeadBAView(): JSX.Element {
  return (
    <HeadRow
      label="head ba"
      named={HeadBA.useService(ReadsHead)}
    />
  )
}
const HeadBA = pipe(
  HeadBAView,
  withRootProviders(({ configure }) => [
    configure(Relay, { service: RelayB }),
    configure(Source, { service: SourceA }),
    Head,
  ]),
  withComponentProviders(ReadsHead),
)

function HeadCAView(): JSX.Element {
  return (
    <HeadRow
      label="head ca"
      named={HeadCA.useService(ReadsHead)}
    />
  )
}
const HeadCA = pipe(
  HeadCAView,
  withRootProviders(({ configure }) => [
    configure(Relay, { service: RelayC }),
    configure(Source, { service: SourceA }),
    Head,
  ]),
  withComponentProviders(ReadsHead),
)

function HeadCBView(): JSX.Element {
  return (
    <HeadRow
      label="head cb"
      named={HeadCB.useService(ReadsHead)}
    />
  )
}
const HeadCB = pipe(
  HeadCBView,
  withRootProviders(({ configure }) => [
    configure(Relay, { service: RelayC }),
    configure(Source, { service: SourceB }),
    Head,
  ]),
  withComponentProviders(ReadsHead),
)

/** The id of the head the line starting `label: ` was handed. */
const headOf = (label: string): string =>
  screen.getByText(new RegExp(`^${label}: `, "u")).dataset.head ?? ""

/** The head stations named, drawn side by side; `aa2` and `ab2` a second HeadAA and HeadAB. */
type HeadStation = "aa" | "aa2" | "ab" | "ab2" | "ba" | "ca" | "cb"

/** The head stations named. */
const heads = (...shown: ReadonlyArray<HeadStation>): JSX.Element => (
  <>
    {shown.includes("aa") && <HeadAA />}
    {shown.includes("aa2") && <HeadAA />}
    {shown.includes("ab") && <HeadAB />}
    {shown.includes("ab2") && <HeadAB />}
    {shown.includes("ba") && <HeadBA />}
    {shown.includes("ca") && <HeadCA />}
    {shown.includes("cb") && <HeadCB />}
  </>
)

/** The ids each row starting `label: ` shows: its head's, and its component's own service's. */
const rowsOf = (label: string): ReadonlyArray<{ readonly head: string; readonly own: string }> =>
  screen.getAllByText(new RegExp(`^${label}: `, "u")).map((row) => ({
    head: row.dataset.head ?? "",
    own: row.dataset.own ?? "",
  }))

/** A component's service reading Relay. */
class ReadsRelay extends Service<ReadsRelay>()(
  "compose/ReadsRelay",
  //
  // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- its component binds one class, never another by props: the facade points at it for good
  Effect.map(Relay, (relay) => ({ name: relay.name(), id: relay.id() })),
) {}

/** Nothing drawn: what the types refuse below. */
function RefusedView(): JSX.Element {
  return <p>refused</p>
}

// Head brought in with Relay bound and Source, below it, not.
export const DeepUnbound = pipe(
  RefusedView,
  withRootProviders(SourceB),
  // @ts-expect-error -- Relay reads Source, a shared abstract service: bind it in this withRootProviders or one in front of it, configure(Source, { service: Concrete })
  withRootProviders(({ configure }) => [configure(Relay, { service: RelayA }), Head]),
  withComponentProviders(ReadsHead),
)

// Head brought in with Source bound and Relay, between them, not.
export const MiddleUnbound = pipe(
  RefusedView,
  withRootProviders(SourceB),
  // @ts-expect-error -- Head reads Relay, a shared abstract service: bind it in this withRootProviders or one in front of it, configure(Relay, { service: Concrete })
  withRootProviders(({ configure }) => [configure(Source, { service: SourceA }), Head]),
  withComponentProviders(ReadsHead),
)

// A component's service reading Relay, bound with Source below it not.
export const BelowUnbound = pipe(
  RefusedView,
  withRootProviders(SourceB),
  // @ts-expect-error -- Relay reads Source, a shared abstract service: bind it in this withRootProviders or one in front of it, configure(Source, { service: Concrete })
  withRootProviders(({ configure }) => configure(Relay, { service: RelayA })),
  withComponentProviders(ReadsRelay),
)

/** Head brought in with Source bound nowhere, past the types: what the run time refuses. */
function UnboundChainView(): JSX.Element {
  return (
    <HeadRow
      label="unbound chain"
      named={UnboundChain.useService(ReadsHead)}
    />
  )
}
const UnboundChain = pipe(
  UnboundChainView,
  withRootProviders(SourceB),
  // @ts-expect-error -- Source unbound on purpose: the run time's refusal is what this pins
  withRootProviders(({ configure }) => [configure(Relay, { service: RelayA }), Head]),
  withComponentProviders(ReadsHead),
)

/** An ancestor binding Source, drawing UnboundChain below it. */
function SourcingAncestorView(): JSX.Element {
  return <UnboundChain />
}
const SourcingAncestor = pipe(
  SourcingAncestorView,
  withRootProviders(({ configure }) => configure(Source, { service: SourceA })),
)

function RelayedView(): JSX.Element {
  const relay = Relayed.useService(ReadsRelay)
  return <p data-relay={relay.id}>{`relayed: ${relay.name}`}</p>
}
/** Relay and Source bound as HeadAA binds them, no Head: its service reads Relay alone. */
const Relayed = pipe(
  RelayedView,
  withRootProviders(({ configure }) => [
    configure(Relay, { service: RelayA }),
    configure(Source, { service: SourceA }),
  ]),
  withComponentProviders(ReadsRelay),
)

/** What a lazy component shows while its module loads: made once, as a prop. */
const LOADING = <p>loading</p>

/** Relayed, drawn once its module loads. */
const LazyRelayed = lazy(() => Promise.resolve({ default: Relayed }))

/** HeadAA while `head`, and the lazy Relayed while `relayed`. */
const withLazy = (head: boolean, relayed: boolean): JSX.Element => (
  <>
    {head && <HeadAA />}
    {relayed && (
      <Suspense fallback={LOADING}>
        <LazyRelayed />
      </Suspense>
    )}
  </>
)

/** Another shared abstract service SourceA implements too. */
abstract class Origin extends Service<Origin, Named>()("compose/Origin") {}

/** A component's service reading SourceA by its class. */
class ReadsSourceA extends Service<ReadsSourceA>()(
  "compose/ReadsSourceA",
  //
  Effect.map(SourceA, (source) => ({ name: source.name(), id: source.id() })),
) {}

/** A component's service reading Origin. */
class ReadsOrigin extends Service<ReadsOrigin>()(
  "compose/ReadsOrigin",
  //
  // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- its component binds one class, never another by props: the facade points at it for good
  Effect.map(Origin, (origin) => ({ name: origin.name(), id: origin.id() })),
) {}

/** A source's line: its name, its instance's id as data. */
function SourceLine({
  label,
  named,
}: {
  readonly label: string
  readonly named: Shown
}): JSX.Element {
  return <p data-source={named.id}>{`${label}: ${named.name}`}</p>
}

/** SourceA declared by its class and read so, with no abstract service. */
function DirectView(): JSX.Element {
  return (
    <SourceLine
      label="direct"
      named={Direct.useService(ReadsSourceA)}
    />
  )
}
const Direct = pipe(DirectView, withRootProviders(SourceA), withComponentProviders(ReadsSourceA))

/** SourceA bound to Origin, another abstract service it implements. */
function ThroughOriginView(): JSX.Element {
  return (
    <SourceLine
      label="origin"
      named={ThroughOrigin.useService(ReadsOrigin)}
    />
  )
}
const ThroughOrigin = pipe(
  ThroughOriginView,
  withRootProviders(({ configure }) => configure(Origin, { service: SourceA })),
  withComponentProviders(ReadsOrigin),
)

/** A station by the bindings it makes, AgainAA as `again`, Direct and ThroughOrigin by their reads. */
type Station = "aa" | "ab" | "ba" | "bb" | "ca" | "cb" | "again" | "direct" | "origin"

/** The stations named, drawn side by side. */
const drawn = (...shown: ReadonlyArray<Station>): JSX.Element => (
  <>
    {shown.includes("aa") && <StationAA />}
    {shown.includes("ab") && <StationAB />}
    {shown.includes("ba") && <StationBA />}
    {shown.includes("bb") && <StationBB />}
    {shown.includes("ca") && <StationCA />}
    {shown.includes("cb") && <StationCB />}
    {shown.includes("again") && <AgainAA />}
    {shown.includes("direct") && <Direct />}
    {shown.includes("origin") && <ThroughOrigin />}
  </>
)

/** A root telling what was built and closed. */
const rootTelling = (built: (name: string) => void, closed: (name: string) => void) =>
  testRootWith(Layer.succeed(Lives, { built, closed }))

/** What was told, from its `from`th call on, in order of its words. */
const told = (
  calls: ReturnType<typeof vi.fn<(name: string) => void>>,
  from = 0,
): ReadonlyArray<string> =>
  calls.mock.calls
    .slice(from)
    .flat()
    .toSorted((a, b) => a.localeCompare(b))

/** The ids of the relay and the source the station whose line starts `label: ` was handed. */
const idsOf = (label: string): { readonly relay: string; readonly source: string } => {
  const line = screen.getByText(new RegExp(`^${label}: `, "u"))
  return { relay: line.dataset.relay ?? "", source: line.dataset.source ?? "" }
}

/** Past an instance's letting go, on the fake clock: the scope tree's default. */
const lettingGo = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1100)
  })
}

describe("a chain of shared abstract services, two ways to bind each of two levels", () => {
  it("keeps each of the four ways a chain of its own, every instance in it built once", () => {
    const built = vi.fn<(name: string) => void>()
    render(drawn("aa", "ab", "ba", "bb"), {
      wrapper: rootTelling(built, vi.fn<(name: string) => void>()),
    })
    expect(screen.getByText("aa: relay a over source a")).toBeInTheDocument()
    expect(screen.getByText("ab: relay a over source b")).toBeInTheDocument()
    expect(screen.getByText("ba: relay b over source a")).toBeInTheDocument()
    expect(screen.getByText("bb: relay b over source b")).toBeInTheDocument()
    // Four relays, two sources: each station's its chain's.
    const ids = (["aa", "ab", "ba", "bb"] as const).map(idsOf)
    const relays = new Set(ids.map((one) => one.relay))
    const sources = new Set(ids.map((one) => one.source))
    expect(relays.size).toBe(4)
    expect(sources.size).toBe(2)
    // A relay of one class built again over each source; each source, reading nothing, once.
    expect(told(built)).toStrictEqual([
      "relay a over source a",
      "relay a over source b",
      "relay b over source a",
      "relay b over source b",
      "source a",
      "source b",
    ])
  })

  it("shares a chain with another component binding every level the same way, in any order", () => {
    const built = vi.fn<(name: string) => void>()
    render(
      <>
        <StationAA />
        <AgainAA />
      </>,
      { wrapper: rootTelling(built, vi.fn<(name: string) => void>()) },
    )
    expect(screen.getByText("aa: relay a over source a")).toBeInTheDocument()
    expect(screen.getByText("aa again: relay a over source a")).toBeInTheDocument()
    expect(told(built)).toStrictEqual(["relay a over source a", "source a"])
  })

  it("builds, for each station drawn, only the part of its chain no instance has yet", () => {
    const built = vi.fn<(name: string) => void>()
    const { rerender } = render(drawn("aa"), {
      wrapper: rootTelling(built, vi.fn<(name: string) => void>()),
    })
    expect(told(built)).toStrictEqual(["relay a over source a", "source a"])
    /** What the stations named built when drawn beside those before. */
    const building = (...shown: ReadonlyArray<Station>): ReadonlyArray<string> => {
      const before = built.mock.calls.length
      rerender(drawn(...shown))
      return told(built, before)
    }
    // The same chain again: nothing built, the chain alive reused.
    expect(building("aa", "again")).toStrictEqual([])
    expect(idsOf("aa again")).toStrictEqual(idsOf("aa"))
    // Relay bound otherwise over the same source: the relay alone, over the source alive.
    expect(building("aa", "again", "ba")).toStrictEqual(["relay b over source a"])
    expect(idsOf("ba").source).toBe(idsOf("aa").source)
    // A relay of a class alive over another source: the source, and the relay over it.
    expect(building("aa", "again", "ba", "ab")).toStrictEqual(["relay a over source b", "source b"])
    expect(idsOf("ab").relay).not.toBe(idsOf("aa").relay)
    // Both parts alive, but not together: the relay over the source alone.
    expect(building("aa", "again", "ba", "ab", "bb")).toStrictEqual(["relay b over source b"])
    expect(idsOf("bb").source).toBe(idsOf("ab").source)
    expect(idsOf("bb").relay).not.toBe(idsOf("ba").relay)
    // Every chain alive: nothing built, each station handed the instances it was before.
    const before = (["aa", "ab", "ba", "bb"] as const).map(idsOf)
    expect(building("bb", "ba", "ab", "again", "aa")).toStrictEqual([])
    expect((["aa", "ab", "ba", "bb"] as const).map(idsOf)).toStrictEqual(before)
  })

  it("makes a bound class that reads nothing one instance for every chain, for its class declared itself and for another abstract service", () => {
    const built = vi.fn<(name: string) => void>()
    render(drawn("aa", "ba", "direct", "origin"), {
      wrapper: rootTelling(built, vi.fn<(name: string) => void>()),
    })
    const { source } = idsOf("aa")
    expect(idsOf("ba").source).toBe(source)
    expect(idsOf("direct").source).toBe(source)
    expect(idsOf("origin").source).toBe(source)
    expect(screen.getByText("origin: source a")).toBeInTheDocument()
    // Source a once, whatever bound or declared it; each relay over it its own.
    expect(told(built)).toStrictEqual([
      "relay a over source a",
      "relay b over source a",
      "source a",
    ])
  })

  it("shares a service between the levels across chains its own reads do not tell apart", () => {
    const built = vi.fn<(name: string) => void>()
    render(drawn("aa", "ab", "ca", "cb"), {
      wrapper: rootTelling(built, vi.fn<(name: string) => void>()),
    })
    expect(screen.getByText("ca: relay c")).toBeInTheDocument()
    expect(screen.getByText("cb: relay c")).toBeInTheDocument()
    // RelayC reads no Source: one instance for the chains binding Source to SourceA and to SourceB,
    // where RelayA, reading it, is one a source.
    expect(idsOf("ca").relay).toBe(idsOf("cb").relay)
    expect(idsOf("aa").relay).not.toBe(idsOf("ab").relay)
    expect(told(built).filter((name) => name.startsWith("relay"))).toStrictEqual([
      "relay a over source a",
      "relay a over source b",
      "relay c",
    ])
  })

  it("reuses a service as far up as the exact chain below it exists, at any depth", () => {
    const built = vi.fn<(name: string) => void>()
    render(
      <>
        <HeadAA />
        <HeadAB />
        <HeadCA />
        <HeadCB />
      </>,
      { wrapper: rootTelling(built, vi.fn<(name: string) => void>()) },
    )
    // Over RelayA the chains differ two levels down: a head each, over a relay each.
    expect(headOf("head aa")).not.toBe(headOf("head ab"))
    // Over RelayC they differ nowhere Head reads: one head, over the one relay c.
    expect(headOf("head ca")).toBe(headOf("head cb"))
    expect(told(built).filter((name) => name.startsWith("head"))).toStrictEqual([
      "head over relay a over source a",
      "head over relay a over source b",
      "head over relay c",
    ])
  })

  it("refuses a component bringing a chain in without binding every abstract service in it, though another has the very chain alive", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() =>
      render(
        <>
          <HeadAA />
          <UnboundChain />
        </>,
        { wrapper: rootTelling(vi.fn<(name: string) => void>(), vi.fn<(name: string) => void>()) },
      ),
    ).toThrow(
      /reads \S+Source, which nothing it is built over provides: a service made for the app sees the root's services and the shared services its component declares, no component's service and nothing from above\. \S+Source has no layer of its own \(an abstract service, or a plain tag\): bind it to a concrete class in \S*UnboundChainView\S*'s withRootProviders, configure\(\S+Source, \{ service: Concrete \}\)/u,
    )
  })

  it("takes no binding of an ancestor for one below it", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() =>
      render(<SourcingAncestor />, {
        wrapper: rootTelling(vi.fn<(name: string) => void>(), vi.fn<(name: string) => void>()),
      }),
    ).toThrow(
      /bind it to a concrete class in \S*UnboundChainView\S*'s withRootProviders, configure\(\S+Source, \{ service: Concrete \}\)/u,
    )
  })

  it("borrows a chain from its bottom while it matches, builds on top where it diverges, borrows what it built after, while alive", async () => {
    const built = vi.fn<(name: string) => void>()
    const { rerender } = render(heads("aa"), {
      wrapper: rootTelling(built, vi.fn<(name: string) => void>()),
    })
    const whole = ["head over relay a over source a", "relay a over source a", "source a"]
    expect(told(built)).toStrictEqual(whole)
    /** What the head stations named built when drawn in place of those before. */
    const building = (...shown: ReadonlyArray<HeadStation>): ReadonlyArray<string> => {
      const before = built.mock.calls.length
      rerender(heads(...shown))
      return told(built, before)
    }
    // The same combination: the whole chain borrowed; the component's own service its instance's.
    expect(building("aa", "aa2")).toStrictEqual([])
    const [first, second] = rowsOf("head aa")
    expect(second?.head).toBe(first?.head)
    expect(second?.own).not.toBe(first?.own)
    // Diverging at the bottom (Source): everything above built on top, though Relay is bound alike.
    expect(building("aa", "aa2", "ab")).toStrictEqual([
      "head over relay a over source b",
      "relay a over source b",
      "source b",
    ])
    // Diverging in the middle (Relay): the bottom borrowed, what reads it built on top of it.
    expect(building("aa", "aa2", "ab", "ba")).toStrictEqual([
      "head over relay b over source a",
      "relay b over source a",
    ])
    // What was built belongs to its chain: the next with the same combination borrows it whole.
    expect(building("aa", "aa2", "ab", "ab2", "ba")).toStrictEqual([])
    const [ab, ab2] = rowsOf("head ab")
    expect(ab2?.head).toBe(ab?.head)
    // Divergence follows what is read: RelayC reads no Source, so the chain over it is built once,
    // and a combination never drawn (RelayC over source b) borrows it all.
    expect(building("aa", "aa2", "ab", "ab2", "ba", "ca")).toStrictEqual([
      "head over relay c",
      "relay c",
    ])
    expect(building("aa", "aa2", "ab", "ab2", "ba", "ca", "cb")).toStrictEqual([])
    // Borrowed while alive: every station gone and let go, the same combination built again.
    rerender(heads())
    await lettingGo()
    expect(building("aa")).toStrictEqual(whole)
    expect(rowsOf("head aa")[0]?.head).not.toBe(first?.head)
  })

  it("keeps the part of a chain a component drawn lazily reads alive, letting go what sat on top of it", async () => {
    const built = vi.fn<(name: string) => void>()
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(withLazy(true, false), { wrapper: rootTelling(built, closed) })
    expect(told(built)).toStrictEqual([
      "head over relay a over source a",
      "relay a over source a",
      "source a",
    ])
    // Relayed, loaded after, borrows the relay and the source HeadAA brought in.
    const loaded = built.mock.calls.length
    rerender(withLazy(true, true))
    const relayed = await screen.findByText("relayed: relay a over source a")
    expect(told(built, loaded)).toStrictEqual([])
    const { relay } = relayed.dataset
    // HeadAA gone: its head, which Relayed reads nothing of, let go; the relay and the source stay.
    rerender(withLazy(false, true))
    await lettingGo()
    expect(told(closed)).toStrictEqual(["head over relay a over source a"])
    expect(screen.getByText("relayed: relay a over source a").dataset.relay).toBe(relay)
    // HeadAA again: a head alone, over the relay alive.
    const again = built.mock.calls.length
    rerender(withLazy(true, true))
    expect(told(built, again)).toStrictEqual(["head over relay a over source a"])
  })

  it("lets go of a chain with the last component binding it so, a part two share with the last of them", async () => {
    const built = vi.fn<(name: string) => void>()
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(drawn("aa", "again", "ab", "ba", "bb"), {
      wrapper: rootTelling(built, closed),
    })
    // AgainAA gone, StationAA still binding the same chain: nothing goes.
    rerender(drawn("aa", "ab", "ba", "bb"))
    await lettingGo()
    expect(told(closed)).toStrictEqual([])
    // StationAB gone: its relay, while source b stays, StationBB's relay reading it.
    rerender(drawn("aa", "ba", "bb"))
    await lettingGo()
    expect(told(closed)).toStrictEqual(["relay a over source b"])
    // StationBB gone too: its relay, and source b with it.
    rerender(drawn("aa", "ba"))
    await lettingGo()
    expect(told(closed)).toStrictEqual([
      "relay a over source b",
      "relay b over source b",
      "source b",
    ])
    expect(screen.getByText("aa: relay a over source a")).toBeInTheDocument()
    expect(screen.getByText("ba: relay b over source a")).toBeInTheDocument()
  })
})

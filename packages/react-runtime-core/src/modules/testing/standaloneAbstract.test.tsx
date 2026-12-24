/* react-runtime-lint-disable react-runtime/standalone-covers-descendants -- these tests pin the harness's own refusals: stories lacking a component on purpose */
import { act, cleanup, render, screen } from "@testing-library/react"
import { Effect, pipe, type Scope } from "effect"
import { createElement, lazy, StrictMode, Suspense, type ComponentType, type JSX } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  Service,
  withComponentProviders,
  withOffTreeComponent,
  withRootProviders,
} from "#/modules/compose"
import { standalone } from "./testing.ts"

// Abstract services in a story, off-tree (withOffTreeComponent): a component named off-tree binds
// as it does in the app, its shared abstract services in withRootProviders, under the props the
// story gives it, and its component's abstract service for its instance; what the drawn component
// binds itself is its own chain, borrowed from the named one's where the combination matches; and
// a binding is its component's alone, so the drawn component cannot read one only the named
// component makes. Two levels up too (a component's service over an abstract class bound in
// withRootProviders, the class bound to it over another abstract class bound there, the harness
// resolving what the named components' withRootProviders bind): Top binds Relay and Source for its
// service, Mid reads that service from above, Leaf Mid's; a story of Leaf names Mid and Top. And
// with a component's abstract service at the far end (a component service of a component not
// drawn over another's, the last over an abstract class bound in its component, so two
// withOffTreeComponent steps): Dock binds Transport for its instance and its service reads it,
// Pier reads Dock's service, Boat Pier's; a story of Boat names Pier and Dock. And a part of a
// chain stays alive while a component drawn lazily in the story reads it, what sat on top let go:
// abstractChains.test.tsx draws it in the app. A component's abstract service is read from above
// by its tag alone, the class a named component binds to it nowhere as itself, and a shared
// service reads none (a descendant reads an ancestor's component service through its abstract
// class only where it was bound; a shared service cannot depend on a component service), as
// abstract.test.tsx pins in the app.

// The letting-go waits on a fake clock: only setTimeout and clearTimeout faked, what the scope
// tree lets a node go with, and the clock kept moving with real time, so user events, findBy and
// waitFor run as they would; a helper advances it past the wait at once.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  built.mockClear()
  released.mockClear()
  vi.useRealTimers()
})

/** Each build and release of the services below, by name. */
const built = vi.fn<(name: string) => void>()
const released = vi.fn<(name: string) => void>()

/**
 * What every level is: its name, and its instance's id, read as they are called (an abstract
 * service's shape holds atoms, functions and objects of them, never a plain value).
 */
interface Named {
  readonly name: () => string
  readonly id: () => string
}

/** An instance named `name`, told built and released, with an id of its own. */
const instance = (name: string): Effect.Effect<Named, never, Scope.Scope> =>
  Effect.gen(function* () {
    built(name)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        released(name)
      }),
    )
    const id = crypto.randomUUID()
    return { name: () => name, id: () => id }
  })

/** The deepest level: a shared abstract service, and two classes implementing it. */
abstract class Source extends Service<Source, Named>()("testing/Source") {}
class SourceA extends Service<SourceA>()(
  "testing/SourceA",
  //
  instance("source a"),
) {}
class SourceB extends Service<SourceB>()(
  "testing/SourceB",
  //
  instance("source b"),
) {}

/** The middle level: a shared abstract service, its class reading Source. */
abstract class Relay extends Service<Relay, Named>()("testing/Relay") {}

/** A relay named `label`, over the Source its component binds. */
const relaying = (label: string): Effect.Effect<Named, never, Source | Scope.Scope> =>
  // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- a shared service reads the instance bound for its component itself, never a facade (each of its instances one a resolution of what its make read): its value that instance's for good
  Effect.flatMap(Source, (source) => instance(`${label} over ${source.name()}`))

class RelayA extends Service<RelayA>()(
  "testing/RelayA",
  //
  relaying("relay a"),
) {}

/** The top shared level, concrete, reading Relay. */
class Head extends Service<Head>()(
  "testing/Head",
  //
  // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- a shared service reads the instance bound for its component itself, never a facade (each of its instances one a resolution of what its make read): its value that instance's for good
  Effect.flatMap(Relay, (relay) => instance(`head over ${relay.name()}`)),
) {}

/** A component's abstract service, and two classes implementing it. */
abstract class Transport extends Service<Transport, Named>()("testing/Transport") {}
class HttpTransport extends Service<HttpTransport>()(
  "testing/HttpTransport",
  //
  instance("http"),
) {}
class OfflineTransport extends Service<OfflineTransport>()(
  "testing/OfflineTransport",
  //
  instance("offline"),
) {}

/** The hub's own service: the head its component binds a chain for. */
class HubService extends Service<HubService>()(
  "testing/HubService",
  //
  Effect.map(Head, (head) => ({ head })),
) {}

/** What the hub's caller picks: its Source's class, and whether its transport is offline. */
interface HubPicks {
  readonly source: "a" | "b"
  readonly offline: boolean
}

function HubView(): JSX.Element {
  return <p>{`hub: ${Hub.useService(HubService).head.name()}`}</p>
}
/**
 * The hub: Relay, Source and Head for the app, Source's class picked by its caller; its service,
 * and Transport for its instance, offline as its caller says.
 */
const Hub = pipe(
  HubView,
  withRootProviders(({ configure }, props: HubPicks) => [
    configure(Relay, { service: RelayA }),
    configure(Source, { service: props.source === "a" ? SourceA : SourceB }),
    Head,
  ]),
  withComponentProviders(({ configure }, props: HubPicks) => [
    HubService,
    configure(Transport, { service: props.offline ? OfflineTransport : HttpTransport }),
  ]),
)

/** The spoke's service: the hub's head and transport, read from above. */
class SpokeService extends Service<SpokeService>()(
  "testing/SpokeService",
  //
  Effect.gen(function* () {
    const hub = yield* HubService
    const transport = yield* Transport
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- each story binds one class, never swapped
    return { line: `${hub.head.name()} via ${transport.name()}` }
  }),
) {}

function SpokeView(): JSX.Element {
  return <p>{`spoke: ${Spoke.useService(SpokeService).line}`}</p>
}
/** A spoke, below a hub in the app. */
const Spoke = pipe(SpokeView, withComponentProviders(SpokeService))

/** A spoke binding a chain of its own: Relay to RelayA, Source to SourceA, its own head. */
class OwnChainService extends Service<OwnChainService>()(
  "testing/OwnChainService",
  //
  Effect.gen(function* () {
    const hub = yield* HubService
    const head = yield* Head
    return { hub: hub.head, own: head }
  }),
) {}

function OwnChainView(): JSX.Element {
  const { hub, own } = OwnChain.useService(OwnChainService)
  return (
    <>
      <p data-head={hub.id()}>{`hub head: ${hub.name()}`}</p>
      <p data-head={own.id()}>{`own head: ${own.name()}`}</p>
    </>
  )
}
const OwnChain = pipe(
  OwnChainView,
  withRootProviders(({ configure }) => [
    configure(Relay, { service: RelayA }),
    configure(Source, { service: SourceA }),
    Head,
  ]),
  withComponentProviders(OwnChainService),
)

/** A spoke's service reading Relay, which only the hub binds. */
class ReadsRelay extends Service<ReadsRelay>()(
  "testing/ReadsRelay",
  //
  Effect.map(Relay, (relay) => ({ relay })),
) {}

function BorrowingView(): JSX.Element {
  return <p>{`borrowing ${Borrowing.useService(ReadsRelay).relay.name()}`}</p>
}
/** A spoke reading Relay unbound, so from above (refused by type): what the run time refuses. */
const Borrowing = pipe(BorrowingView, withComponentProviders(ReadsRelay))

/** Top's service: the Relay its component binds, over the Source it binds. */
class TopService extends Service<TopService>()(
  "testing/TopService",
  //
  Effect.map(Relay, (relay) => ({ relay })),
) {}

function TopView(): JSX.Element {
  return <p>{`top: ${Top.useService(TopService).relay.name()}`}</p>
}
/** The outermost: Relay to RelayA and Source to the class its caller picks, for its service. */
const Top = pipe(
  TopView,
  withRootProviders(({ configure }, props: { readonly source: "a" | "b" }) => [
    configure(Relay, { service: RelayA }),
    configure(Source, { service: props.source === "a" ? SourceA : SourceB }),
  ]),
  withComponentProviders(TopService),
)

/** Mid's service: Top's relay, read from above. */
class MidService extends Service<MidService>()(
  "testing/MidService",
  //
  Effect.map(TopService, (top) => ({ line: `mid over ${top.relay.name()}` })),
) {}

function MidView(): JSX.Element {
  return <p>{`mid: ${Mid.useService(MidService).line}`}</p>
}
/** Between: below Top in the app. */
const Mid = pipe(MidView, withComponentProviders(MidService))

/** Leaf's service: Mid's line, read from above. */
class LeafService extends Service<LeafService>()(
  "testing/LeafService",
  //
  Effect.map(MidService, (mid) => ({ line: mid.line })),
) {}

function LeafView(): JSX.Element {
  return <p>{`leaf: ${Leaf.useService(LeafService).line}`}</p>
}
/** The drawn one: below Mid in the app. */
const Leaf = pipe(LeafView, withComponentProviders(LeafService))

/** Dock's service: the Transport its component binds for its instance (a step before it). */
class DockService extends Service<DockService>()(
  "testing/DockService",
  //
  Effect.map(Transport, (transport) => ({ transport })),
) {}

function DockView(): JSX.Element {
  return <p>{`dock: ${Dock.useService(DockService).transport.name()}`}</p>
}
/**
 * The outermost: Transport bound for its instance, offline as its caller says, and its service
 * reading it, in a step of its own (one step's services read none of each other).
 */
const Dock = pipe(
  DockView,
  withComponentProviders(({ configure }, props: { readonly offline: boolean }) =>
    configure(Transport, { service: props.offline ? OfflineTransport : HttpTransport }),
  ),
  withComponentProviders(DockService),
)

/** Pier's service: Dock's transport, read from above. */
class PierService extends Service<PierService>()(
  "testing/PierService",
  //
  Effect.map(DockService, (dock) => ({ line: `pier via ${dock.transport.name()}` })),
) {}

function PierView(): JSX.Element {
  return <p>{`pier: ${Pier.useService(PierService).line}`}</p>
}
/** Between: below Dock in the app. */
const Pier = pipe(PierView, withComponentProviders(PierService))

/** Boat's service: Pier's line, read from above. */
class BoatService extends Service<BoatService>()(
  "testing/BoatService",
  //
  Effect.map(PierService, (pier) => ({ line: pier.line })),
) {}

function BoatView(): JSX.Element {
  return <p>{`boat: ${Boat.useService(BoatService).line}`}</p>
}
/** The drawn one: below Pier in the app. */
const Boat = pipe(BoatView, withComponentProviders(BoatService))

/** Headed's service: the Head its component brings in. */
class ReadsHeadHere extends Service<ReadsHeadHere>()(
  "testing/ReadsHeadHere",
  //
  Effect.map(Head, (head) => ({ head })),
) {}

function HeadedView(): JSX.Element {
  return <p>{`headed: ${Headed.useService(ReadsHeadHere).head.name()}`}</p>
}
/** Head over Relay bound to RelayA over Source bound to SourceB. */
const Headed = pipe(
  HeadedView,
  withRootProviders(({ configure }) => [
    configure(Relay, { service: RelayA }),
    configure(Source, { service: SourceB }),
    Head,
  ]),
  withComponentProviders(ReadsHeadHere),
)

/** Moored's service: the Relay its component binds, and Top's service read from above. */
class MooredService extends Service<MooredService>()(
  "testing/MooredService",
  //
  Effect.gen(function* () {
    const relay = yield* Relay
    const top = yield* TopService
    return { relay, top: top.relay }
  }),
) {}

function MooredView(): JSX.Element {
  const { relay, top } = Moored.useService(MooredService)
  return <p data-relay={relay.id()}>{`moored: ${relay.name()}, top ${top.name()}`}</p>
}
/** Relay and Source bound as Headed binds them, no Head, below Top in the app. */
const Moored = pipe(
  MooredView,
  withRootProviders(({ configure }) => [
    configure(Relay, { service: RelayA }),
    configure(Source, { service: SourceB }),
  ]),
  withComponentProviders(MooredService),
)

/** What a lazy component shows while its module loads: made once, as a prop. */
const LOADING = <p>loading</p>

/** Moored, drawn once its module loads. */
const LazyMoored = lazy(() => Promise.resolve({ default: Moored }))

/** A story's host: Headed while `head`, the lazy Moored while `moored`. */
function Quay({ head, moored }: { readonly head: boolean; readonly moored: boolean }): JSX.Element {
  return (
    <>
      {head && <Headed />}
      {moored && (
        <Suspense fallback={LOADING}>
          <LazyMoored />
        </Suspense>
      )}
    </>
  )
}

/** Past an instance's letting go, on the fake clock: the scope tree's default. */
const lettingGo = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1100)
  })
}

/** What was told, from its `from`th call on, in order of its words. */
const told = (
  calls: ReturnType<typeof vi.fn<(name: string) => void>>,
  from = 0,
): ReadonlyArray<string> =>
  calls.mock.calls
    .slice(from)
    .flat()
    .toSorted((a, b) => a.localeCompare(b))

/** A component's service reading HttpTransport by its class, which the hub binds Transport to. */
class ReadsHttp extends Service<ReadsHttp>()(
  "testing/ReadsHttp",
  //
  // react-runtime-lint-disable-next-line react-runtime/no-upstream-bound-services -- read on purpose: the run time's refusal is what this pins
  Effect.map(HttpTransport, (transport) => ({ transport })),
) {}

function ByClassView(): JSX.Element {
  return <p>{`by class: ${ByClass.useService(ReadsHttp).transport.name()}`}</p>
}
/** A spoke reading the class rather than Transport. */
const ByClass = pipe(ByClassView, withComponentProviders(ReadsHttp))

/** A shared service reading Transport, a component's abstract service: refused wherever declared. */
class SharedOverTransport extends Service<SharedOverTransport>()(
  "testing/SharedOverTransport",
  //
  Effect.map(Transport, (transport) => ({ transport })),
) {}

function HarborView(): JSX.Element {
  return <p>harbor</p>
}
/** SharedOverTransport read by Harbor's service: built as it is first read, never before. */
class HarborReads extends Service<HarborReads>()(
  "testing/HarborReads",
  //
  Effect.map(SharedOverTransport, () => ({ harbor: true })),
) {}

/** Transport bound for its instance, and a shared service reading it declared, past the types. */
const Harbor = pipe(
  HarborView,
  withComponentProviders(({ configure }) => configure(Transport, { service: HttpTransport })),
  // @ts-expect-error -- SharedOverTransport reads Transport, a component's service: drawn to pin the run time's refusal
  withRootProviders(SharedOverTransport),
  withComponentProviders(HarborReads),
)

/** Harbor's service read from above. */
class QuietReads extends Service<QuietReads>()(
  "testing/QuietReads",
  //
  Effect.map(HarborReads, () => ({ quiet: true })),
) {}

/** A component reading Harbor's service, drawn alone below Harbor. */
function QuietView(): JSX.Element {
  return <p>{`quiet ${String(Quiet.useService(QuietReads).quiet)}`}</p>
}
const Quiet = pipe(QuietView, withComponentProviders(QuietReads))

/** The id of the head on the line starting `label: `. */
const headOf = (label: string): string =>
  screen.getByText(new RegExp(`^${label}: `, "u")).dataset.head ?? ""

describe("abstract services in a story", () => {
  it("binds them as the component named off-tree does in the app, under the props the story gives it", () => {
    const Online = pipe(
      Spoke,
      withOffTreeComponent(Hub, { source: "a", offline: false }),
      standalone(),
    )
    const { unmount } = render(<Online />)
    expect(screen.getByText("spoke: head over relay a over source a via http")).toBeInTheDocument()
    unmount()
    const Offline = pipe(
      Spoke,
      withOffTreeComponent(Hub, { source: "b", offline: true }),
      standalone(),
    )
    render(<Offline />)
    expect(
      screen.getByText("spoke: head over relay a over source b via offline"),
    ).toBeInTheDocument()
  })

  it("builds the named component's chain and binding once, under StrictMode too", () => {
    const Alone = pipe(
      Spoke,
      withOffTreeComponent(Hub, { source: "b", offline: true }),
      standalone(),
    )
    render(
      <StrictMode>
        <Alone />
      </StrictMode>,
    )
    expect(
      screen.getByText("spoke: head over relay a over source b via offline"),
    ).toBeInTheDocument()
    expect(built.mock.calls.flat().toSorted((a, b) => a.localeCompare(b))).toStrictEqual([
      "head over relay a over source b",
      "offline",
      "relay a over source b",
      "source b",
    ])
  })

  it("keeps the drawn component's own chain its own, borrowed from the named component's where the combination matches", () => {
    // The hub binds Source to SourceA as the spoke does: one chain, one head.
    const Matching = pipe(
      OwnChain,
      withOffTreeComponent(Hub, { source: "a", offline: false }),
      standalone(),
    )
    const { unmount } = render(<Matching />)
    expect(headOf("own head")).toBe(headOf("hub head"))
    unmount()
    // The hub binds SourceB: the spoke's chain its own, source a beside source b.
    const Diverging = pipe(
      OwnChain,
      withOffTreeComponent(Hub, { source: "b", offline: false }),
      standalone(),
    )
    render(<Diverging />)
    expect(screen.getByText("hub head: head over relay a over source b")).toBeInTheDocument()
    expect(screen.getByText("own head: head over relay a over source a")).toBeInTheDocument()
    expect(headOf("own head")).not.toBe(headOf("hub head"))
  })

  it("takes no binding of the named component for the drawn component's own reads", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const Alone = pipe(
      Borrowing,
      withOffTreeComponent(Hub, { source: "a", offline: false }),
      // @ts-expect-error -- testing/Relay: read from above, and no component named off-tree provides it (the hub binds it for the app alone)
      standalone(),
    )
    // Drawn past the types, which refuse it as a component (Relay read from above).
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the story the types refuse, drawn to pin the run time's refusal
    expect(() => render(createElement(Alone as unknown as ComponentType))).toThrow(
      /reads \S+Relay, which nothing it is built over provides\. A shared service: declare it with withRootProviders/u,
    )
  })

  it("binds a chain for a service two levels up, from the outermost component named off-tree, named first", () => {
    const Named = pipe(
      Leaf,
      withOffTreeComponent(Top, { source: "b" }),
      withOffTreeComponent(Mid),
      standalone(),
    )
    const { unmount } = render(
      <StrictMode>
        <Named />
      </StrictMode>,
    )
    expect(screen.getByText("leaf: mid over relay a over source b")).toBeInTheDocument()
    // Top's chain, as its props pick it, built once.
    expect(built.mock.calls.flat().toSorted((a, b) => a.localeCompare(b))).toStrictEqual([
      "relay a over source b",
      "source b",
    ])
    unmount()
    // Named innermost first: refused by type, outermost first being the order they stand in.
    const Reversed = pipe(
      Leaf,
      // @ts-expect-error -- testing/Relay: read from above by the component this withOffTreeComponent names, and no component named off-tree in front of it provides it
      withOffTreeComponent(Mid),
      withOffTreeComponent(Top, { source: "a" }),
      standalone(),
    )
    expect(Reversed).toBeTypeOf("function")
  })

  it("binds a component's abstract service for the outermost named off-tree, its service read two levels down", () => {
    const Named = pipe(
      Boat,
      withOffTreeComponent(Dock, { offline: true }),
      withOffTreeComponent(Pier),
      standalone(),
    )
    const { unmount } = render(
      <StrictMode>
        <Named />
      </StrictMode>,
    )
    expect(screen.getByText("boat: pier via offline")).toBeInTheDocument()
    // Dock's binding, as its props pick it, made once for its one instance.
    expect(built.mock.calls).toStrictEqual([["offline"]])
    unmount()
    const Online = pipe(
      Boat,
      withOffTreeComponent(Dock, { offline: false }),
      withOffTreeComponent(Pier),
      standalone(),
    )
    render(<Online />)
    expect(screen.getByText("boat: pier via http")).toBeInTheDocument()
  })

  it("keeps the part of a chain a component drawn lazily in a story reads alive, letting go what sat on top of it", async () => {
    // The stories of the tests before let go first, so what is told is this one's.
    await lettingGo()
    built.mockClear()
    released.mockClear()
    // Top, named off-tree, holds a chain of its own (Source to SourceA), apart from the one below.
    const Story = pipe(Quay, withOffTreeComponent(Top, { source: "a" }), standalone())
    const { rerender } = render(
      <Story
        head
        moored={false}
      />,
    )
    expect(told(built)).toStrictEqual([
      "head over relay a over source b",
      "relay a over source a",
      "relay a over source b",
      "source a",
      "source b",
    ])
    // Moored, loaded after, borrows the relay and the source Headed brought in.
    const loaded = built.mock.calls.length
    rerender(
      <Story
        head
        moored
      />,
    )
    const moored = await screen.findByText(
      "moored: relay a over source b, top relay a over source a",
    )
    expect(told(built, loaded)).toStrictEqual([])
    const { relay } = moored.dataset
    // Headed gone: its head let go; the relay and the source Moored reads stay, and Top's chain.
    rerender(
      <Story
        head={false}
        moored
      />,
    )
    await lettingGo()
    expect(told(released)).toStrictEqual(["head over relay a over source b"])
    expect(screen.getByText(/^moored: /u).dataset.relay).toBe(relay)
    // Headed again: a head alone, over the relay alive.
    const again = built.mock.calls.length
    rerender(
      <Story
        head
        moored
      />,
    )
    expect(told(built, again)).toStrictEqual(["head over relay a over source b"])
  })

  it("refuses a story's component reading by its class what the component named off-tree binds, saying to read the abstract service", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const Story = pipe(
      ByClass,
      withOffTreeComponent(Hub, { source: "a", offline: false }),
      // @ts-expect-error -- HttpTransport, read from above, provided as itself by no component named off-tree
      standalone(),
    )
    // Drawn past the types, which refuse it as a component.
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the story the types refuse, drawn to pin the run time's refusal
    expect(() => render(createElement(Story as unknown as ComponentType))).toThrow(
      /HttpTransport is no composition's service of its own: .*Hub \(the composition of HubView\) binds \S+Transport to it.*Read \S+Transport from above, as below it nothing else is there/u,
    )
  })

  it("refuses a component named off-tree declaring a shared service that reads a component's abstract service", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const Story = pipe(Quiet, withOffTreeComponent(Harbor), standalone())
    expect(() => render(<Story />)).toThrow(
      /SharedOverTransport, provided for the app by .*, reads \S+Transport, which nothing it is built over provides: a service made for the app sees the root's services and the shared services its component declares, no component's service/u,
    )
  })

  it("refuses a story naming the component between but not the one binding the component's abstract service", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    // @ts-expect-error -- DockService, which Pier reads from above, provided by no component named off-tree
    const Lacking = pipe(Boat, withOffTreeComponent(Pier), standalone())
    // Drawn past the types, which refuse it as a component.
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the story the types refuse, drawn to pin the run time's refusal
    expect(() => render(createElement(Lacking as unknown as ComponentType))).toThrow(
      /withOffTreeComponent\(Dock\)/u,
    )
  })

  it("refuses a story naming the component between but not the one binding the chain above it", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    // @ts-expect-error -- TopService, which Mid reads from above, provided by no component named off-tree
    const Lacking = pipe(Leaf, withOffTreeComponent(Mid), standalone())
    // Drawn past the types, which refuse it as a component.
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the story the types refuse, drawn to pin the run time's refusal
    expect(() => render(createElement(Lacking as unknown as ComponentType))).toThrow(
      /withOffTreeComponent\(Top\)/u,
    )
  })

  it("refuses a story naming no component that binds what the drawn component reads from above", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    // @ts-expect-error -- HubService and Transport, read from above, provided by no component named off-tree
    const Unnamed = pipe(Spoke, standalone())
    // Drawn past the types, which refuse it as a component.
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the story the types refuse, drawn to pin the run time's refusal
    expect(() => render(createElement(Unnamed as unknown as ComponentType))).toThrow(
      /withOffTreeComponent\(Hub\)/u,
    )
  })
})

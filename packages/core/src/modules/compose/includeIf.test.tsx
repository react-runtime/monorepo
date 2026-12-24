import { RegistryProvider, useAtomValue } from "@effect/atom-react"
import { act, cleanup, render, screen } from "@testing-library/react"
import { Cause, Context, Effect, Layer, Option, pipe, type Scope } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { ComponentType, JSX } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { testRootWith } from "#/modules/testing"
import { optionalService } from "./optionalService.ts"
import { Service } from "./Service.ts"
import { ScopedRuntime } from "./runtime.ts"
import type { ServiceTag } from "./implementation.ts"
import { withComponentProviders, withProps, withRootProviders } from "./withComponentProviders.tsx"

// A shared service a component holds on a condition of its props (includeIf on configure): held
// while it holds, let go a moment after it turns false. Its component's services read it
// optionally, a service with includeIf always typed as optional: an atom of a stand-in that
// follows it as it turns, made again for neither; a read outright is refused by type, and at run
// time while it does not hold.

// The letting-go waits on a fake clock: only setTimeout and clearTimeout faked, what the scope tree
// lets a node go with, and the clock kept moving with real time, so user events, findBy and waitFor
// run as before; a helper advances it past the wait at once.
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
>()("@react-runtime/core/compose/includeIf.test/Lives") {}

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

/** A shared service a component may hold on a condition. */
class Socket extends Service<Socket>()(
  "compose/Socket",
  //
  Effect.as(living("socket"), { name: "socket" }),
) {}

/** A component's service reading Socket optionally, what it shows an atom over it. */
class Feed extends Service<Feed>()(
  "compose/Feed",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    yield* living("feed")
    const socket = yield* optionalService(Socket)
    const via = yield* runtime.make((get) =>
      Option.match(get(socket), { onNone: () => "waiting", onSome: (one) => one.name }),
    )
    return { via }
  }),
) {}

/** A component's service reading nothing of Socket. */
class Clock extends Service<Clock>()(
  "compose/Clock",
  //
  Effect.map(living("clock"), () => ({ ticks: 0 })),
) {}

/** A component's service reading Socket in its make: it cannot be without it. */
class Needy extends Service<Needy>()(
  "compose/Needy",
  //
  Effect.map(Socket, (socket) => ({ over: socket.name })),
) {}

/** What a panel's caller hands: whether it is live. */
interface Live {
  readonly live: boolean
}

/** Socket held while live, nothing else: its view reads none of it. */
function PanelView(): JSX.Element {
  return <p>panel</p>
}
const Panel = pipe(
  PanelView,
  withRootProviders(({ configure }, props: Live) => configure(Socket, { includeIf: props.live })),
)

/** Socket held while live, a feed reading it and a clock that does not. */
function StationView(): JSX.Element {
  const feed = Station.useService(Feed)
  const clock = Station.useService(Clock)
  return <p>{`feed ${useAtomValue(feed.via)} clock ${String(clock.ticks)}`}</p>
}
const Station = pipe(
  StationView,
  withRootProviders(({ configure }, props: Live) => configure(Socket, { includeIf: props.live })),
  withComponentProviders(Feed, Clock),
)

/**
 * The station under withProps: its live declared, its view handed it, its includeIf following
 * the declared prop.
 */
function DeclaredStationView({ live }: Live): JSX.Element {
  const feed = DeclaredStation.useService(Feed)
  return <p>{`declared ${String(live)} feed ${useAtomValue(feed.via)}`}</p>
}
const DeclaredStation = pipe(
  DeclaredStationView,
  withProps<Live>(),
  withRootProviders(({ configure }, props) => configure(Socket, { includeIf: props.live })),
  withComponentProviders(Feed),
)

/** A service needing Socket in its make, in a component not live: refused by type, drawn past it. */
function NeedyPartView(): JSX.Element {
  return <p>{hookOf(NeedyPart)(Needy).over}</p>
}
// Refused by type (below): drawn as what it would be.
const NeedyPart: ComponentType<Live> = pipe(
  NeedyPartView,
  withRootProviders(({ configure }, props: Live) => configure(Socket, { includeIf: props.live })),
  // @ts-expect-error -- Needy reads Socket, which this composition declares with includeIf: read it with optionalService(Socket)
  withComponentProviders(Needy),
)

// A shared service depending on a conditional one, refused: a shared service another depends on
// may not have an includeIf, as withRootProviders guarantees it fulfills the dependencies of every
// other service it declares. Refused by type, and at run time for what the types do not reach.

/** A shared service reading Socket in its make. */
class Relay extends Service<Relay>()(
  "compose/Relay",
  //
  Effect.map(Socket, (socket) => ({ relayed: socket.name })),
) {}

/** A shared service reading Socket in an atom alone, as it is read. */
class Wire extends Service<Wire>()(
  "compose/Wire",
  //
  Effect.flatMap(ScopedRuntime, (runtime) =>
    Effect.map(runtime.atom(Effect.map(Socket, (socket) => socket.name)), (via) => ({ via })),
  ),
) {}

/** A component's service handing on Relay's. */
class Relayed extends Service<Relayed>()(
  "compose/Relayed",
  //
  Effect.map(Relay, (relay) => ({ relayed: relay.relayed })),
) {}

/** A component's service handing on Wire's atom, read in an atom of its own, as it is read. */
class Wired extends Service<Wired>()(
  "compose/Wired",
  //
  Effect.flatMap(ScopedRuntime, (runtime) =>
    Effect.map(
      runtime.atom((get) => Effect.flatMap(Wire, (wire) => get.result(wire.via))),
      (via) => ({ via }),
    ),
  ),
) {}

/** A composed component's typed hook. */
interface Hooked {
  readonly useService: <S extends ServiceTag>(service: S) => Context.Service.Shape<S>
}

/** A composition the types refuse, drawn at run time: its typed hook, as it would have it. */
const hookOf = (composition: unknown): Hooked["useService"] => {
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a refused composition is typed never: its hook as its type would be, to draw it at run time
  const hooked = composition as Hooked
  return hooked.useService
}

/** Relay, with Socket declared with includeIf beside it. */
function RelayPartView(): JSX.Element {
  return <p>{hookOf(RelayPart)(Relayed).relayed}</p>
}
// Refused by type (below): drawn as what it would be.
const RelayPart: ComponentType<Live> = pipe(
  RelayPartView,
  // @ts-expect-error -- Relay depends on Socket, declared with includeIf
  withRootProviders(({ configure }, props: Live) => [
    configure(Socket, { includeIf: props.live }),
    Relay,
  ]),
  withComponentProviders(Relayed),
)

/** What a wire's atom came to: its value, else the words of its failure. */
const wired = (via: AsyncResult.AsyncResult<string, unknown>): string =>
  AsyncResult.isSuccess(via)
    ? via.value
    : AsyncResult.isFailure(via)
      ? String(Cause.squash(via.cause))
      : "waiting"

/** Wire, with Socket declared with includeIf beside it: its atom reads Socket. */
function WirePartView(): JSX.Element {
  return <p>{wired(useAtomValue(hookOf(WirePart)(Wired).via))}</p>
}
// Refused by type (below): drawn as what it would be.
const WirePart: ComponentType<Live> = pipe(
  WirePartView,
  // @ts-expect-error -- Wire depends on Socket, declared with includeIf
  withRootProviders(({ configure }, props: Live) => [
    configure(Socket, { includeIf: props.live }),
    Wire,
  ]),
  withComponentProviders(Wired),
)

/** Nothing drawn: what the types refuse below. */
function RefusedView(): JSX.Element {
  return <p>refused</p>
}

// The conditional one declared in a step before the dependent.
export const ConditionalFirst = pipe(
  RefusedView,
  withRootProviders(({ configure }, props: Live) => configure(Socket, { includeIf: props.live })),
  // @ts-expect-error -- Wire depends on Socket, declared with includeIf before it
  withRootProviders(Wire),
)

// The dependent's condition the same: refused still, as withRootProviders guarantees it.
export const BothConditional = pipe(
  RefusedView,
  // @ts-expect-error -- Wire depends on Socket, declared with includeIf
  withRootProviders(({ configure }, props: Live) => [
    configure(Socket, { includeIf: props.live }),
    configure(Wire, { includeIf: props.live }),
  ]),
)

// A component's service reading a shared service its composition includes on a condition, outright:
// refused by type however the step declares it (a service with includeIf is always typed as
// optional), in a list of more than one too (what precedes a step is read under
// NoInfer, a union a conditional type does not distribute over: ConditionalKeys), and through a tag
// bound with includeIf (TagOf keeps a binding's condition on its tag).

// Declared in a list beside another.
export const ConditionalInList = pipe(
  RefusedView,
  withRootProviders(({ configure }, props: Live) => [
    Clock,
    configure(Socket, { includeIf: props.live }),
  ]),
  // @ts-expect-error -- Needy reads Socket, which this composition declares with includeIf: read it with optionalService(Socket)
  withComponentProviders(Needy),
)

/** What a port is: its name, read as it is called. */
interface Ported {
  readonly name: () => string
}

/** A tag bound for the app, and a class answering it. */
abstract class Port extends Service<Port, Ported>()("compose/Port") {}
class OpenPort extends Service<OpenPort>()(
  "compose/OpenPort",
  //
  Effect.succeed({ name: () => "open" }),
) {}

/** A component's service reading Port outright. */
class ReadsPort extends Service<ReadsPort>()(
  "compose/ReadsPort",
  //
  Effect.map(Port, (port) => ({ port })),
) {}

// A tag bound with includeIf, read outright.
export const ConditionalBinding = pipe(
  RefusedView,
  withRootProviders(({ configure }, props: Live) => [
    Clock,
    configure(Port, { service: OpenPort, includeIf: props.live }),
  ]),
  // @ts-expect-error -- ReadsPort reads Port, which this composition declares with includeIf: read it with optionalService(Port)
  withComponentProviders(ReadsPort),
)

// The same read without includeIf: taken.
export const UnconditionalBinding = pipe(
  RefusedView,
  withRootProviders(({ configure }) => [Clock, configure(Port, { service: OpenPort })]),
  withComponentProviders(ReadsPort),
)

/** A root telling what was built and closed. */
const rootTelling = (built: (name: string) => void, closed: (name: string) => void) =>
  testRootWith(Layer.succeed(Lives, { built, closed }))

/** Past an instance's letting go, on the fake clock: the scope tree's default. */
const lettingGo = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1100)
  })
}

/** A microtask later: when the frames below are read again. */
const settled = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve()
  })
}

describe("withRootProviders' includeIf", () => {
  // Shared services are made on demand, not upfront, so not as its condition turns true: Station,
  // below, has it built as its feed reads it and let go once excluded.
  it("builds nothing while nothing reads it, its condition holding or not", async () => {
    const built = vi.fn<(name: string) => void>()
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(<Panel live={false} />, { wrapper: rootTelling(built, closed) })
    expect(screen.getByText("panel")).toBeInTheDocument()
    rerender(<Panel live />)
    await settled()
    rerender(<Panel live={false} />)
    await lettingGo()
    expect(built).not.toHaveBeenCalled()
    expect(closed).not.toHaveBeenCalled()
  })

  it("follows it, made again for none: acquired as it turns true, let go after it turns false", async () => {
    const built = vi.fn<(name: string) => void>()
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(
      <RegistryProvider>
        <Station live={false} />
      </RegistryProvider>,
      { wrapper: rootTelling(built, closed) },
    )
    // The feed's atom finds no socket.
    await settled()
    expect(screen.getByText("feed waiting clock 0")).toBeInTheDocument()
    built.mockClear()
    rerender(
      <RegistryProvider>
        <Station live />
      </RegistryProvider>,
    )
    await expect(screen.findByText("feed socket clock 0")).resolves.toBeInTheDocument()
    // Built: the socket alone; the feed and the clock kept.
    expect(built.mock.calls).toStrictEqual([["socket"]])
    built.mockClear()
    rerender(
      <RegistryProvider>
        <Station live={false} />
      </RegistryProvider>,
    )
    await settled()
    expect(screen.getByText("feed waiting clock 0")).toBeInTheDocument()
    expect(built).not.toHaveBeenCalled()
    await lettingGo()
    expect(closed.mock.calls.flat()).toStrictEqual(["socket"])
  })

  it("follows a prop withProps declares as it changes, the view handed it", async () => {
    const built = vi.fn<(name: string) => void>()
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(
      <RegistryProvider>
        <DeclaredStation live={false} />
      </RegistryProvider>,
      { wrapper: rootTelling(built, closed) },
    )
    await settled()
    expect(screen.getByText("declared false feed waiting")).toBeInTheDocument()
    built.mockClear()
    rerender(
      <RegistryProvider>
        <DeclaredStation live />
      </RegistryProvider>,
    )
    await expect(screen.findByText("declared true feed socket")).resolves.toBeInTheDocument()
    expect(built.mock.calls).toStrictEqual([["socket"]])
  })

  it("refuses a service needing it in its make while its condition does not hold, naming includeIf", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() =>
      render(<NeedyPart live={false} />, {
        wrapper: rootTelling(vi.fn<(name: string) => void>(), vi.fn<(name: string) => void>()),
      }),
    ).toThrow(
      /Socket is declared by \S+ with withRootProviders' includeIf, whose condition does not hold now/u,
    )
  })

  it.each([false, true])(
    "refuses a shared service depending on it in its make, naming the rule (condition %s)",
    (live) => {
      // React reports the failure on the console as well as throwing it.
      vi.spyOn(console, "error").mockReturnValue(undefined)
      expect(() =>
        render(<RelayPart live={live} />, {
          wrapper: rootTelling(vi.fn<(name: string) => void>(), vi.fn<(name: string) => void>()),
        }),
      ).toThrow(
        /Relay, provided for the app, depends on \S+Socket, which \S+ declares with includeIf: withRootProviders guarantees the dependencies of the shared services it declares/u,
      )
    },
  )

  it("refuses a shared service's atom depending on it, naming the rule", async () => {
    render(
      <RegistryProvider>
        <WirePart live />
      </RegistryProvider>,
      { wrapper: rootTelling(vi.fn<(name: string) => void>(), vi.fn<(name: string) => void>()) },
    )
    await settled()
    expect(
      screen.getByText(
        /Wire, provided for the app, depends on \S+Socket, which \S+ declares with includeIf/u,
      ),
    ).toBeInTheDocument()
  })
})

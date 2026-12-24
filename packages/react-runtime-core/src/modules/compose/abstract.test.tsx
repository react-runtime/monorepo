import { useAtomValue } from "@effect/atom-react"
import { act, cleanup, render, screen } from "@testing-library/react"
import { Context, Effect, Layer, pipe, type Scope } from "effect"
import type { Atom } from "effect/reactivity"
import type { JSX } from "react"
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest"
import { standalone, testRootWith, withOffTreeComponent } from "#/modules/testing"
import { ScopedRuntime } from "./runtime.ts"
import { Service } from "./Service.ts"
import {
  withComponentProviders,
  withRootProviders,
  type UpstreamOf,
} from "./withComponentProviders.tsx"

// Abstract services: a class of its own key and its kind's mark, no make, bound to a concrete
// class of its kind by configure's `service`, so the step checks see what reads it: a component's
// bound for each instance and read below from above, a shared one bound in withRootProviders
// beside what reads it.

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** Where the services below tell they were built: a root service of the test's. */
class Lives extends Context.Service<Lives, { readonly built: (name: string) => void }>()(
  "@react-runtime/core/compose/abstract.test/Lives",
) {}

/** `name` told built to Lives. */
const living = (name: string): Effect.Effect<void, never, Lives | Scope.Scope> =>
  Effect.map(Lives, (lives) => {
    lives.built(name)
  })

/**
 * What a transport is: its name, an atom (an abstract service's shape holds atoms, functions and
 * objects of them, which follow a class swapped in behind its facade).
 */
interface Transported {
  readonly name: Atom.Atom<string>
}

/** An implementation told built, its name an atom of it. */
const namedAs = (name: string) =>
  Effect.gen(function* () {
    yield* living(name)
    const runtime = yield* ScopedRuntime
    return { name: yield* runtime.make(name) }
  })

/** A component's abstract service. */
abstract class Transport extends Service<Transport, Transported>()("compose/Transport") {}

/** A component's service implementing Transport. */
class HttpTransport extends Service<HttpTransport>()(
  "compose/HttpTransport",
  //
  namedAs("http"),
) {}

/** Another implementing it. */
class OfflineTransport extends Service<OfflineTransport>()(
  "compose/OfflineTransport",
  //
  namedAs("offline"),
) {}

/** A component's service below, reading Transport from above. */
class Panel extends Service<Panel>()(
  "compose/Panel",
  //
  Effect.map(Transport, (transport) => ({ via: transport.name })),
) {}

function PanelPartView(): JSX.Element {
  return <p>{`panel via ${useAtomValue(PanelPart.useService(Panel).via)}`}</p>
}
const PanelPart = pipe(PanelPartView, withComponentProviders(Panel))

/** Transport bound for each instance to the class its caller's props pick. */
function PlayerView(): JSX.Element {
  return (
    <>
      <p>{`player ${useAtomValue(Player.useService(Transport).name)}`}</p>
      <PanelPart />
    </>
  )
}
const Player = pipe(
  PlayerView,
  withComponentProviders(({ configure }, props: { readonly offline: boolean }) =>
    configure(Transport, { service: props.offline ? OfflineTransport : HttpTransport }),
  ),
)

/** What a clock is: its time, read as it is called (bound for the app alone, never swapped). */
interface Ticking {
  readonly now: () => number
}

/** A shared abstract service. */
abstract class Clock extends Service<Clock, Ticking>()("compose/Clock") {}

/** A shared service implementing Clock. */
class SystemClock extends Service<SystemClock>()(
  "compose/SystemClock",
  //
  Effect.as(living("system clock"), { now: () => 1 }),
) {}

/** Another implementing it. */
class FixedClock extends Service<FixedClock>()(
  "compose/FixedClock",
  //
  Effect.as(living("fixed clock"), { now: () => 0 }),
) {}

/** A shared service reading Clock in its make. */
class Timer extends Service<Timer>()(
  "compose/Timer",
  //
  Effect.gen(function* () {
    const clock = yield* Clock
    // Read as built: a shared service reads the instance bound for its component itself.
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- a shared service reads the instance bound for its component itself, never a facade (each of its instances one a resolution of what its make read): its value that instance's for good
    const now = clock.now()
    yield* living(`timer at ${String(now)}`)
    return { at: now }
  }),
) {}

/** A component's service handing on Timer's time. */
class ShowsTimer extends Service<ShowsTimer>()(
  "compose/ShowsTimer",
  //
  Effect.map(Timer, (timer) => ({ at: timer.at })),
) {}

function SystemTimedView(): JSX.Element {
  return <p>{`system timed at ${String(SystemTimed.useService(ShowsTimer).at)}`}</p>
}
const SystemTimed = pipe(
  SystemTimedView,
  withRootProviders(({ configure }) => [configure(Clock, { service: SystemClock }), Timer]),
  withComponentProviders(ShowsTimer),
)

function FixedTimedView(): JSX.Element {
  return <p>{`fixed timed at ${String(FixedTimed.useService(ShowsTimer).at)}`}</p>
}
const FixedTimed = pipe(
  FixedTimedView,
  withRootProviders(({ configure }) => [configure(Clock, { service: FixedClock }), Timer]),
  withComponentProviders(ShowsTimer),
)

/** A component's service reading the shared abstract Clock itself. */
class ShowsClock extends Service<ShowsClock>()(
  "compose/ShowsClock",
  //
  // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- its component binds one class, never another by props: the facade points at it for good
  Effect.map(Clock, (clock) => ({ now: clock.now() })),
) {}

function SystemClockedView(): JSX.Element {
  return <p>{`system clocked at ${String(SystemClocked.useService(ShowsClock).now)}`}</p>
}
const SystemClocked = pipe(
  SystemClockedView,
  withRootProviders(({ configure }) => configure(Clock, { service: SystemClock })),
  withComponentProviders(ShowsClock),
)

function FixedClockedView(): JSX.Element {
  return <p>{`fixed clocked at ${String(FixedClocked.useService(ShowsClock).now)}`}</p>
}
const FixedClocked = pipe(
  FixedClockedView,
  withRootProviders(({ configure }) => configure(Clock, { service: FixedClock })),
  withComponentProviders(ShowsClock),
)

/** Transport bound in one step, read by the next step's Panel. */
function LaterStepView(): JSX.Element {
  return <p>{`later step via ${useAtomValue(LaterStep.useService(Panel).via)}`}</p>
}
const LaterStep = pipe(
  LaterStepView,
  withComponentProviders(({ configure }) => configure(Transport, { service: HttpTransport })),
  withComponentProviders(Panel),
)

/** ShowsClock with Clock bound nowhere, so read from above, under nothing binding it: what the run time refuses. */
function UnboundClockView(): JSX.Element {
  return <p>{`unbound at ${String(UnboundClock.useService(ShowsClock).now)}`}</p>
}
const UnboundClock = pipe(
  UnboundClockView,
  withComponentProviders(HttpTransport),
  withComponentProviders(ShowsClock),
)

/** A shared service reading the component's abstract Transport, which the types refuse. */
class SharedOverTransport extends Service<SharedOverTransport>()(
  "compose/SharedOverTransport",
  //
  Effect.map(Transport, (transport) => ({ via: transport.name })),
) {}

/** A component's service of another shape than Transport's. */
class Gauge extends Service<Gauge>()(
  "compose/Gauge",
  //
  Effect.sync(() => ({ level: 1 })),
) {}

/** What a channel is: its name, an atom. */
interface Tuned {
  readonly name: Atom.Atom<string>
}

/** A component's abstract service, bound below by Tuner alone. */
abstract class Channel extends Service<Channel, Tuned>()("compose/Channel") {}

/** The one class Channel is bound to, provided by no composition as itself. */
class RadioChannel extends Service<RadioChannel>()(
  "compose/RadioChannel",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    return { name: yield* runtime.make("radio") }
  }),
) {}

/** A component's service reading Channel from above, as Tuner binds it. */
class ListensToChannel extends Service<ListensToChannel>()(
  "compose/ListensToChannel",
  //
  Effect.map(Channel, (channel) => ({ via: channel.name })),
) {}

/** A component's service reading RadioChannel by its class, which Tuner binds Channel to. */
class ListensByClass extends Service<ListensByClass>()(
  "compose/ListensByClass",
  //
  // react-runtime-lint-disable-next-line react-runtime/no-upstream-bound-services -- read on purpose: the run time's refusal is what this pins
  Effect.map(RadioChannel, (channel) => ({ via: channel.name })),
) {}

function ToChannelView(): JSX.Element {
  return <p>{`to channel ${useAtomValue(ToChannel.useService(ListensToChannel).via)}`}</p>
}
const ToChannel = pipe(ToChannelView, withComponentProviders(ListensToChannel))

function ByClassView(): JSX.Element {
  return <p>{`by class ${useAtomValue(ByClass.useService(ListensByClass).via)}`}</p>
}
const ByClass = pipe(ByClassView, withComponentProviders(ListensByClass))

/** Channel bound to RadioChannel for its instance, drawing a reader of it by the one or the other. */
function TunerView({ byClass }: { readonly byClass: boolean }): JSX.Element {
  return byClass ? <ByClass /> : <ToChannel />
}
const Tuner = pipe(
  TunerView,
  withComponentProviders(({ configure }) => configure(Channel, { service: RadioChannel })),
)

/** Nothing drawn: what the types refuse below. */
function RefusedView(): JSX.Element {
  return <p>refused</p>
}

// A component's service reading a component's abstract service from above: taken, kept on its
// type.
export const FromAboveAbstract = pipe(RefusedView, withComponentProviders(Panel))

// A component's service reading the component's abstract service its own step binds: refused as
// any service of one step reading another is, the binding read by its abstract's key.
export const BoundBeside = pipe(
  RefusedView,
  withRootProviders(SystemClock),
  withComponentProviders(({ configure }) => [
    configure(Transport, { service: HttpTransport }),
    // @ts-expect-error -- Panel reads Transport, declared beside it in this withComponentProviders, refused on Panel
    Panel,
  ]),
)

// A shared service reading a shared abstract service its composition does not bind.
export const Unbound = pipe(
  RefusedView,
  // @ts-expect-error -- Timer reads Clock, a shared service, which this composition does not bind
  withRootProviders(Timer),
)

// An abstract service bound for the app, and one bound for each instance: either, one factory
// making every service.
export const BoundForTheApp = pipe(
  RefusedView,
  withRootProviders(({ configure }) => configure(Transport, { service: HttpTransport })),
)
export const BoundPerInstance = pipe(
  RefusedView,
  withComponentProviders(({ configure }) => configure(Clock, { service: SystemClock })),
)

// An abstract service bound to a class of another shape.
export const OtherShape = pipe(
  RefusedView,
  withRootProviders(({ configure }) =>
    // @ts-expect-error -- HttpTransport's make makes no Clock
    configure(Clock, { service: HttpTransport }),
  ),
)

// A shared abstract service bound to a shared service of another shape.
export const ShapeMismatch = pipe(
  RefusedView,
  withRootProviders(({ configure }) =>
    // @ts-expect-error -- Timer's make makes no Clock
    configure(Clock, { service: Timer }),
  ),
)

// A concrete service with `service`: configure offers it for abstract services alone.
export const ServiceOnConcrete = pipe(
  RefusedView,
  withComponentProviders(({ configure }) =>
    // @ts-expect-error -- HttpTransport has a layer of its own: its options take no service
    configure(HttpTransport, { service: OfflineTransport }),
  ),
)

// An abstract service with no `service`: it requires one.
export const AbstractWithoutService = pipe(
  RefusedView,
  withComponentProviders(({ configure }) =>
    // @ts-expect-error -- Transport is abstract: its options require a service
    configure(Transport, { debug: true }),
  ),
)

// An abstract service declared bare: it has no layer of its own. A function never called, as the
// run time refuses it as soon as the higher-order component is made (tested below).
export const bare = (): unknown =>
  pipe(
    RefusedView,
    // @ts-expect-error -- Transport is abstract: bind it with configure(Transport, { service })
    withComponentProviders(Transport),
  )

// A shared abstract service bound with includeIf, a service declared beside it depending on it.
export const ConditionalClock = pipe(
  RefusedView,
  // @ts-expect-error -- Clock is declared with includeIf, and Timer, declared beside it, depends on it
  withRootProviders(({ configure }, props: { readonly live: boolean }) => [
    configure(Clock, { service: SystemClock, includeIf: props.live }),
    Timer,
  ]),
)

// A component's service reading a shared abstract service its composition does not bind: read
// from above, a first step or one after another, which the lint rule provided-above holds to a
// component above binding it.
export const UnboundForComponent = pipe(RefusedView, withComponentProviders(ShowsClock))
export const UnboundForComponentPlaced = pipe(
  RefusedView,
  withComponentProviders(HttpTransport),
  withComponentProviders(ShowsClock),
)

// The same, bound in withRootProviders before the step: no read from above (SystemClocked); after
// it: read from above, as no binding after the step covers it.
export const BoundAfter = pipe(
  RefusedView,
  withComponentProviders(HttpTransport),
  withComponentProviders(ShowsClock),
  withRootProviders(({ configure }) => configure(Clock, { service: SystemClock })),
)

// A shared abstract service declared bare: it has no layer of its own. Never called, as the run
// time refuses it as soon as the higher-order component is made (tested below).
export const bareShared = (): unknown =>
  pipe(
    RefusedView,
    // @ts-expect-error -- Clock is abstract: bind it with configure(Clock, { service })
    withRootProviders(Clock),
  )

// An abstract service marked upstream: taken, a component above binding it. The step after
// counts the mark, marks counting as declared.
export const upstreamAbstract = (): unknown => pipe(RefusedView, withComponentProviders(ShowsClock))

// A service made for the app reading an abstract service its composition does not bind.
export const SharedOverComponent = pipe(
  RefusedView,
  // @ts-expect-error -- SharedOverTransport reads Transport, a shared abstract service: bind it in this withRootProviders
  withRootProviders(SharedOverTransport),
)

// A component's abstract service bound to a component's service of another shape.
export const ComponentShapeMismatch = pipe(
  RefusedView,
  withComponentProviders(({ configure }) =>
    // @ts-expect-error -- Gauge's make makes no Transport
    configure(Transport, { service: Gauge }),
  ),
)

// A component's abstract service bound to a shared service.
export const SharedImplementation = pipe(
  RefusedView,
  withComponentProviders(({ configure }) =>
    // @ts-expect-error -- SystemClock is no component's service: withComponentProviders' configure binds a tag to one
    configure(Transport, { service: SystemClock }),
  ),
)

/** Transport bound for each instance, and a shared service reading it declared, past the types. */
/** SharedOverTransport read by a component's service: built as it is first read, never before. */
class ReadsSharedOverTransport extends Service<ReadsSharedOverTransport>()(
  "compose/ReadsSharedOverTransport",
  //
  Effect.map(SharedOverTransport, ({ via }) => ({ via })),
) {}

/** SharedOverBound's hook, its composition refused by type (below). */
const sharedOverBoundHook = (): { readonly via: Atom.Atom<string> } => {
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the composition the types refuse, read to pin the run time's refusal
  const hooked = SharedOverBound as unknown as {
    readonly useService: (service: typeof ReadsSharedOverTransport) => {
      readonly via: Atom.Atom<string>
    }
  }
  return hooked.useService(ReadsSharedOverTransport)
}

function SharedOverBoundView(): JSX.Element {
  return <p>{`shared over ${useAtomValue(sharedOverBoundHook().via)}`}</p>
}
const SharedOverBound = pipe(
  SharedOverBoundView,
  withComponentProviders(({ configure }) => configure(Transport, { service: HttpTransport })),
  // @ts-expect-error -- SharedOverTransport is made for the app and reads Transport, which this composition makes for each instance: drawn to pin the run time's refusal
  withRootProviders(SharedOverTransport),
  withComponentProviders(ReadsSharedOverTransport),
)

/** A root telling what was built. */
const rootTelling = (built: (name: string) => void) => testRootWith(Layer.succeed(Lives, { built }))

describe("an abstract service", () => {
  it("of a component's is bound for each instance, read below from above", async () => {
    const built = vi.fn<(name: string) => void>()
    const { rerender } = render(<Player offline={false} />, { wrapper: rootTelling(built) })
    expect(screen.getByText("player http")).toBeInTheDocument()
    expect(screen.getByText("panel via http")).toBeInTheDocument()
    // Another class picked: swapped in behind the facade the panel read, which follows it.
    rerender(<Player offline />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByText("player offline")).toBeInTheDocument()
    expect(screen.getByText("panel via offline")).toBeInTheDocument()
    expect(built.mock.calls).toStrictEqual([["http"], ["offline"]])
  })

  it("shared is bound in withRootProviders, what read it apart for each binding", () => {
    const built = vi.fn<(name: string) => void>()
    render(
      <>
        <SystemTimed />
        <FixedTimed />
      </>,
      { wrapper: rootTelling(built) },
    )
    expect(screen.getByText("system timed at 1")).toBeInTheDocument()
    expect(screen.getByText("fixed timed at 0")).toBeInTheDocument()
    expect(built.mock.calls.flat().toSorted((a, b) => a.localeCompare(b))).toStrictEqual([
      "fixed clock",
      "system clock",
      "timer at 0",
      "timer at 1",
    ])
  })

  it("is read from above where no step before the reader's binds it, kept on its composition's type", () => {
    expectTypeOf<UpstreamOf<typeof FromAboveAbstract>["key"]>().toEqualTypeOf<"compose/Transport">()
    expectTypeOf<UpstreamOf<typeof UnboundForComponent>["key"]>().toEqualTypeOf<"compose/Clock">()
    expectTypeOf<
      UpstreamOf<typeof UnboundForComponentPlaced>["key"]
    >().toEqualTypeOf<"compose/Clock">()
    expectTypeOf<UpstreamOf<typeof BoundAfter>["key"]>().toEqualTypeOf<"compose/Clock">()
    expectTypeOf<UpstreamOf<typeof SystemClocked>>().toBeNever()
  })

  it("is read by its composition's hook as the abstract service, never the class bound to it", () => {
    expectTypeOf(Player.useService<typeof Transport>).returns.toExtend<Transported>()
    // @ts-expect-error -- Player binds Transport: its hook reads Transport, never HttpTransport
    expectTypeOf(Player.useService<typeof HttpTransport>).toBeFunction()
  })

  it("of a component's bound in one step is read by a later step's service", () => {
    render(<LaterStep />, { wrapper: rootTelling(vi.fn<(name: string) => void>()) })
    expect(screen.getByText("later step via http")).toBeInTheDocument()
  })

  it("shared is read by a component's service through its composition's binding, each binding its own", () => {
    const built = vi.fn<(name: string) => void>()
    render(
      <>
        <SystemClocked />
        <FixedClocked />
      </>,
      { wrapper: rootTelling(built) },
    )
    expect(screen.getByText("system clocked at 1")).toBeInTheDocument()
    expect(screen.getByText("fixed clocked at 0")).toBeInTheDocument()
    expect(built.mock.calls.flat().toSorted((a, b) => a.localeCompare(b))).toStrictEqual([
      "fixed clock",
      "system clock",
    ])
  })

  it("shared, declared bare, is refused at run time, saying to bind it", () => {
    expect(() =>
      // A caller the types do not reach.
      // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- an abstract service handed over as a concrete one
      withRootProviders(Clock as unknown as typeof SystemClock),
    ).toThrow(
      /Clock has no layer of its own \(an abstract service, or a plain tag\): bind it to a concrete class in withRootProviders' configure, configure\(\S+Clock, \{ service: Concrete \}\)/u,
    )
  })

  it("shared, bound nowhere, is refused at run time where a component's service reads it, saying to declare it", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() =>
      render(<UnboundClock />, { wrapper: rootTelling(vi.fn<(name: string) => void>()) }),
    ).toThrow(
      /ShowsClock.* reads \S+Clock, which nothing it is built over provides\. A shared service: declare it with withRootProviders/u,
    )
  })

  it("of a component's is bound in a story by the component named off-tree, read below as in the app", () => {
    const built = vi.fn<(name: string) => void>()
    const Alone = pipe(
      PanelPart,
      withOffTreeComponent(Player, { offline: true }),
      standalone({ layer: Layer.succeed(Lives, { built }) }),
    )
    render(<Alone />)
    expect(screen.getByText("panel via offline")).toBeInTheDocument()
    expect(built.mock.calls).toStrictEqual([["offline"]])
  })

  // A component's abstract service read from above is there only where a component above binds it,
  // and only by its tag: the descendant need not bind it again, as it is scoped, but it may not
  // read a component's service that may not be there, as it cannot be made later.
  it("of a component's is read below through itself, bound above, the reader binding nothing", () => {
    render(<Tuner byClass={false} />, { wrapper: rootTelling(vi.fn<(name: string) => void>()) })
    expect(screen.getByText("to channel radio")).toBeInTheDocument()
  })

  it("of a component's, read below by the class bound to it, is refused at run time, saying to read it", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() =>
      render(<Tuner byClass />, { wrapper: rootTelling(vi.fn<(name: string) => void>()) }),
    ).toThrow(
      /RadioChannel is no composition's service of its own: Tuner \(the composition of TunerView\) binds \S+Channel to it, for its instance\. Read \S+Channel from above, as below it nothing else is there/u,
    )
  })

  it("of a component's, read below where nothing above binds it, is refused at run time, naming what binds it", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() =>
      render(<ToChannel />, { wrapper: rootTelling(vi.fn<(name: string) => void>()) }),
    ).toThrow(
      /reads \S+Channel, which nothing it is built over provides\..* An ancestor's service: Tuner \(the composition of TunerView\) provides \S+Channel: draw it under that one/u,
    )
  })

  // A shared service reads no component's service, an abstract one included, as a component's
  // service it reads could not be kept alive: refused by type where declared
  // (SharedOverComponent), at run time.
  it("bound for each instance, read by a service made for the app, is refused at run time", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() =>
      render(<SharedOverBound />, { wrapper: rootTelling(vi.fn<(name: string) => void>()) }),
    ).toThrow(
      /SharedOverTransport, provided for the app by .*, reads \S+Transport, which nothing it is built over provides: a service made for the app sees the root's services and the shared services its component declares, no component's service/u,
    )
  })

  it("declared bare is refused at run time, saying to bind it", () => {
    expect(() =>
      // A caller the types do not reach.
      // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- an abstract service handed over as a concrete one
      withComponentProviders(Transport as unknown as typeof HttpTransport),
    ).toThrow(
      /Transport has no layer of its own \(an abstract service, or a plain tag\): bind it to a concrete class in withComponentProviders' configure, configure\(\S+Transport, \{ service: Concrete \}\)/u,
    )
  })

  // One factory making every service: an abstract service bound in either placement.
  it("bound in withRootProviders, whichever placement binds it elsewhere, is taken", () => {
    const ForTheApp = pipe(
      RefusedView,
      withRootProviders(({ configure }) => configure(Transport, { service: HttpTransport })),
    )
    render(<ForTheApp />, { wrapper: rootTelling(vi.fn<(name: string) => void>()) })
    expect(screen.getByText("refused")).toBeDefined()
  })
})

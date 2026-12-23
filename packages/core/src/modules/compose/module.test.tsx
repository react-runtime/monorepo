import { RegistryProvider, useAtomValue } from "@effect/atom-react"
import { act, cleanup, render, screen } from "@testing-library/react"
import { Cause, type Context, Effect, pipe } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { JSX, ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest"
import { standalone, TestRoot, withOffTreeComponent } from "#/modules/testing"
import { propsRef } from "#/modules/tree"
import { Service } from "./Service.ts"
import { ScopedRuntime } from "./runtime.ts"
import {
  withComponentProviders,
  withModuleProviders,
  withRootProviders,
  type UpstreamOf,
} from "./withComponentProviders.tsx"

// Module-scoped shared services: a higher-order component taking ordinary Service classes, so a
// stateful shared service does not leak state into consumers far away. Each declaration a
// constructor called on demand (only when a component's service or another module provider reads
// it), a read resolving to the nearest declaration of its class, made by that one's constructor
// with its configuration, so a declaration below overrides the one above for its subtree; `eager`
// makes one as its component mounts. What it reads may be the app's root services; one
// composition declaring a class both ways is refused (pick a different class for the root
// service), and across components the closer wins.

/** Each instance's making and closing, in order. */
const told = vi.fn<(event: string) => void>()

// The letting-go waits on a fake clock: only setTimeout and clearTimeout faked, what the scope
// tree lets a node go with, and the clock kept moving with real time, so user events, findBy and
// waitFor run as usual; a helper advances it past the wait at once.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true })
})

afterEach(() => {
  cleanup()
  told.mockClear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** An instance named `name`, told made, and closed as its scope closes. */
const made = (name: string) =>
  Effect.gen(function* () {
    const id = crypto.randomUUID().slice(0, 8)
    told(`made ${name} ${id}`)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        told(`closed ${name} ${id}`)
      }),
    )
    return { name, id }
  })

/**
 * What a shared abstract service below is: its name and id, read as they are called (an abstract
 * service's shape holds atoms, functions and objects of them, never a plain value).
 */
interface Naming {
  readonly name: () => string
  readonly id: () => string
}

/** A shared abstract service provided for the app, which each composition binds. */
abstract class Source extends Service<Source, Naming>()("compose/Source") {}
class SourceA extends Service<SourceA>()(
  "compose/SourceA",
  //
  Effect.succeed({ name: () => "a", id: () => "a" }),
) {}
class SourceB extends Service<SourceB>()(
  "compose/SourceB",
  //
  Effect.succeed({ name: () => "b", id: () => "b" }),
) {}

/** Another, the second's. */
abstract class Clock extends Service<Clock, Naming>()("compose/Clock") {}
class ClockA extends Service<ClockA>()(
  "compose/ClockA",
  //
  Effect.succeed({ name: () => "a", id: () => "a" }),
) {}

/** A module-scoped service reading a service provided for the app. */
class First extends Service<First>()(
  "compose/First",
  //
  Effect.gen(function* () {
    const source = yield* Source
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- its component binds one class, never another by props: the facade points at it for good
    return yield* made(`first over ${source.name()}`)
  }),
) {}

/** Another, reading the first and a service provided for the app. */
class Second extends Service<Second>()(
  "compose/Second",
  //
  Effect.gen(function* () {
    const first = yield* First
    const clock = yield* Clock
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- its component binds one class, never another by props: the facade points at it for good
    return yield* made(`second over ${first.id} and ${clock.name()}`)
  }),
) {}

/** A component's service showing the two its composition reads. */
class Shows extends Service<Shows>()(
  "compose/Shows",
  //
  Effect.gen(function* () {
    const first = yield* First
    const second = yield* Second
    return { first: first.id, second: second.id }
  }),
) {}

/** One reading the first alone. */
class ShowsFirst extends Service<ShowsFirst>()(
  "compose/ShowsFirst",
  //
  Effect.map(First, (first) => ({ first: first.id })),
) {}

/** A component's service reading nothing. */
class ShowsNothing extends Service<ShowsNothing>()(
  "compose/ShowsNothing",
  //
  Effect.sync(() => ({ shown: "nothing" })),
) {}

/** A service provided for the app reading nothing. */
class Logger extends Service<Logger>()(
  "compose/Logger",
  //
  made("logger"),
) {}

interface Children {
  readonly children?: ReactNode
}

function OuterView({ children }: Children): JSX.Element {
  const shows = Outer.useService(Shows)
  return (
    <section>
      <p>{`outer ${shows.first} ${shows.second}`}</p>
      {children}
    </section>
  )
}
const Outer = pipe(
  OuterView,
  withRootProviders(({ configure }) => [
    configure(Source, { service: SourceA }),
    configure(Clock, { service: ClockA }),
  ]),
  withModuleProviders(First),
  withModuleProviders(Second),
  withComponentProviders(Shows),
)

function SameView(): JSX.Element {
  const shows = Same.useService(Shows)
  return <p>{`same ${shows.first} ${shows.second}`}</p>
}
// Declaring the two as the outer one does.
const Same = pipe(
  SameView,
  withRootProviders(({ configure }) => [
    configure(Source, { service: SourceA }),
    configure(Clock, { service: ClockA }),
  ]),
  withModuleProviders(First),
  withModuleProviders(Second),
  withComponentProviders(Shows),
)

function UnreadView({ children }: Children): JSX.Element {
  return (
    <section>
      <p>{`unread ${Unread.useService(ShowsNothing).shown}`}</p>
      {children}
    </section>
  )
}
// Declares the first over the other source, and reads none of it.
const Unread = pipe(
  UnreadView,
  withRootProviders(({ configure }) => [configure(Source, { service: SourceB })]),
  withModuleProviders(First),
  withComponentProviders(ShowsNothing),
)

function AboveView(): JSX.Element {
  return <p>{`above ${Above.useService(ShowsFirst).first}`}</p>
}
// Reads the first from above, declaring none (inferred, no mark needed).
const Above = pipe(AboveView, withComponentProviders(ShowsFirst))

function RootFirstView({ children }: Children): JSX.Element {
  return (
    <section>
      <p>{`root first ${RootFirst.useService(ShowsFirst).first}`}</p>
      {children}
    </section>
  )
}
// The first provided for the app.
const RootFirst = pipe(
  RootFirstView,
  withRootProviders(({ configure }) => [configure(Source, { service: SourceA }), First]),
  withComponentProviders(ShowsFirst),
)

function BothView(): JSX.Element {
  return <p>{`both ${Both.useService(ShowsFirst).first}`}</p>
}
// The first both provided for the app and module-scoped.
const Both = pipe(
  BothView,
  withRootProviders(({ configure }) => [configure(Source, { service: SourceA }), First]),
  withModuleProviders(First),
  withComponentProviders(ShowsFirst),
)

function EagerView(): JSX.Element {
  return <p>eager</p>
}
// Makes the first as it mounts, though nothing reads it; its view reads nothing either.
const Eager = pipe(
  EagerView,
  withRootProviders(({ configure }) => [configure(Source, { service: SourceA })]),
  withModuleProviders(({ configure }) => [configure(First, { eager: true })]),
)

function KeptView(): JSX.Element {
  return <p>kept</p>
}
// Its first outlives it three seconds.
const Kept = pipe(
  KeptView,
  withRootProviders(({ configure }) => [configure(Source, { service: SourceA })]),
  withModuleProviders(({ configure }) => [configure(First, { eager: true, disposeAfter: 3000 })]),
)

function QuickView(): JSX.Element {
  return <p>quick</p>
}
// Its first let go at once.
const Quick = pipe(
  QuickView,
  withRootProviders(({ configure }) => [configure(Source, { service: SourceA })]),
  withModuleProviders(({ configure }) => [configure(First, { eager: true, disposeAfter: 0 })]),
)

function EagerRootView(): JSX.Element {
  return <p>eager root</p>
}
// Makes the logger provided for the app as it mounts, though nothing reads it.
const EagerRoot = pipe(
  EagerRootView,
  withRootProviders(({ configure }) => [configure(Logger, { eager: true })]),
)

function LoneView(): JSX.Element {
  return <p>lone</p>
}

// Services one withModuleProviders declares beside each other, one reading another (sibling
// reads): each made by its own declaration as it is first read, whatever the
// order written, the reader built over the instance a component below reading it gets.

/** A module-scoped service reading nothing. */
class Alpha extends Service<Alpha>()(
  "compose/Alpha",
  //
  made("alpha"),
) {}

/** One reading Alpha, declared beside it: its own id, and the Alpha it was built over. */
class Beta extends Service<Beta>()(
  "compose/Beta",
  //
  Effect.gen(function* () {
    const alpha = yield* Alpha
    const own = yield* made(`beta over ${alpha.id}`)
    return { ...own, alpha }
  }),
) {}

/** One reading Beta: the third of a chain. */
class Gamma extends Service<Gamma>()(
  "compose/Gamma",
  //
  Effect.gen(function* () {
    const beta = yield* Beta
    return yield* made(`gamma over ${beta.id}`)
  }),
) {}

/** A component's service reading Beta, then Alpha: whether Beta was built over that very Alpha. */
class ShowsPair extends Service<ShowsPair>()(
  "compose/ShowsPair",
  //
  Effect.gen(function* () {
    const beta = yield* Beta
    const alpha = yield* Alpha
    return { alpha: alpha.id, beta: beta.id, same: beta.alpha === alpha }
  }),
) {}

/** A component's service reading Alpha alone. */
class ShowsAlpha extends Service<ShowsAlpha>()(
  "compose/ShowsAlpha",
  //
  Effect.map(Alpha, (alpha) => ({ alpha: alpha.id })),
) {}

/** A component's service reading Gamma alone. */
class ShowsGamma extends Service<ShowsGamma>()(
  "compose/ShowsGamma",
  //
  Effect.map(Gamma, (gamma) => ({ gamma: gamma.id })),
) {}

/** One reading Alpha, declared beside it, in an atom alone: Alpha made as the atom first runs. */
class AtomBeta extends Service<AtomBeta>()(
  "compose/AtomBeta",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const alpha = yield* runtime.atom(Effect.map(Alpha, (one) => one.id))
    return { alpha }
  }),
) {}

/** A component's service handing on AtomBeta's atom, for its view. */
class ShowsAtomBeta extends Service<ShowsAtomBeta>()(
  "compose/ShowsAtomBeta",
  //
  Effect.map(AtomBeta, ({ alpha }) => ({ alpha })),
) {}

/** What a pair's line shows: Alpha's id, Beta's, and whether Beta read that Alpha. */
const pairLine = (label: string, shows: Context.Service.Shape<typeof ShowsPair>): string =>
  `${label} ${shows.alpha} ${shows.beta} ${shows.same ? "same" : "apart"}`

function PairView({ children }: Children): JSX.Element {
  return (
    <section>
      <p>{pairLine("pair", Pair.useService(ShowsPair))}</p>
      {children}
    </section>
  )
}
// Alpha declared first, Beta, reading it, beside it.
const Pair = pipe(PairView, withModuleProviders(Alpha, Beta), withComponentProviders(ShowsPair))

function ReversedView({ children }: Children): JSX.Element {
  return (
    <section>
      <p>{pairLine("reversed", Reversed.useService(ShowsPair))}</p>
      {children}
    </section>
  )
}
// Beta, the reader, declared first.
const Reversed = pipe(
  ReversedView,
  withModuleProviders(Beta, Alpha),
  withComponentProviders(ShowsPair),
)

function BelowView(): JSX.Element {
  return <p>{`below ${Below.useService(ShowsAlpha).alpha}`}</p>
}
// Reads Alpha from above, as a sibling of Alpha's reads it.
const Below = pipe(BelowView, withComponentProviders(ShowsAlpha))

function ChainView(): JSX.Element {
  return <p>{`chain ${Chain.useService(ShowsGamma).gamma}`}</p>
}
// A chain of three declared the other way round.
const Chain = pipe(
  ChainView,
  withModuleProviders(Gamma, Beta, Alpha),
  withComponentProviders(ShowsGamma),
)

function UnreadPairView({ children }: Children): JSX.Element {
  return <section>{children}</section>
}
// Declared beside each other, read by nothing of its own.
const UnreadPair = pipe(UnreadPairView, withModuleProviders(Beta, Alpha))

/** A component's service reading Beta alone. */
class ShowsBeta extends Service<ShowsBeta>()(
  "compose/ShowsBeta",
  //
  Effect.map(Beta, (beta) => ({ beta: beta.id, alpha: beta.alpha.id })),
) {}

function BetaBelowView(): JSX.Element {
  const shows = BetaBelow.useService(ShowsBeta)
  return <p>{`beta below ${shows.alpha} ${shows.beta}`}</p>
}
// Reads Beta from above, whose declaration makes it, over the Alpha declared beside it.
const BetaBelow = pipe(BetaBelowView, withComponentProviders(ShowsBeta))

// The reader made as its component mounts, declared before what it reads.
const EagerReader = pipe(
  LoneView,
  withModuleProviders(({ configure }) => [configure(Beta, { eager: true }), Alpha]),
)

// The reader made as its component mounts, declared after what it reads.
const EagerAfter = pipe(
  LoneView,
  withModuleProviders(({ configure }) => [Alpha, configure(Beta, { eager: true })]),
)

/** What an atom's result reads as: its value, why it failed, or that it waits. */
const shownResult = (result: AsyncResult.AsyncResult<string, unknown>): string => {
  if (AsyncResult.isSuccess(result)) return result.value
  if (AsyncResult.isFailure(result)) return `failed ${String(Cause.squash(result.cause))}`
  return "waiting"
}

function AtomPairView({ children }: Children): JSX.Element {
  const alpha = useAtomValue(AtomPair.useService(ShowsAtomBeta).alpha)
  return (
    <section>
      <p>{`atom pair ${shownResult(alpha)}`}</p>
      {children}
    </section>
  )
}
// AtomBeta, reading Alpha in an atom alone, declared before it.
const AtomPair = pipe(
  AtomPairView,
  withModuleProviders(AtomBeta, Alpha),
  withComponentProviders(ShowsAtomBeta),
)

/** A service of a cycle's name, as the next reads it. */
interface Called {
  readonly name: string
}

/** Reads CyclePong, declared beside it, which reads it back: a cycle of two. */
class CyclePing extends Service<CyclePing>()(
  "compose/CyclePing",
  //
  Effect.gen(function* () {
    const pong = yield* pongRead()
    return { name: `ping over ${pong.name}` }
  }),
) {}

/** Reads CyclePing back. */
class CyclePong extends Service<CyclePong>()(
  "compose/CyclePong",
  //
  Effect.gen(function* () {
    const ping = yield* pingRead()
    return { name: `pong over ${ping.name}` }
  }),
) {}

/** Reads CycleTwo, which reads CycleThree, which reads it back: a cycle of three. */
class CycleOne extends Service<CycleOne>()(
  "compose/CycleOne",
  //
  Effect.gen(function* () {
    const two = yield* twoRead()
    return { name: `one over ${two.name}` }
  }),
) {}

/** Reads CycleThree. */
class CycleTwo extends Service<CycleTwo>()(
  "compose/CycleTwo",
  //
  Effect.gen(function* () {
    const three = yield* threeRead()
    return { name: `two over ${three.name}` }
  }),
) {}

/** Reads CycleOne back. */
class CycleThree extends Service<CycleThree>()(
  "compose/CycleThree",
  //
  Effect.gen(function* () {
    const one = yield* oneRead()
    return { name: `three over ${one.name}` }
  }),
) {}

/** A component's service reading CyclePing, made as its component mounts. */
class ShowsPing extends Service<ShowsPing>()(
  "compose/ShowsPing",
  //
  Effect.map(CyclePing, (ping) => ({ name: ping.name })),
) {}

/** A component's service reading CycleOne, made as its component mounts. */
class ShowsOne extends Service<ShowsOne>()(
  "compose/ShowsOne",
  //
  Effect.map(CycleOne, (one) => ({ name: one.name })),
) {}

// The cycle of two declared beside each other.
const PingPong = pipe(
  LoneView,
  withModuleProviders(CyclePing, CyclePong),
  withComponentProviders(ShowsPing),
)

// The cycle of three, in another order.
const OneTwoThree = pipe(
  LoneView,
  withModuleProviders(CycleThree, CycleOne, CycleTwo),
  withComponentProviders(ShowsOne),
)

// Each class of a cycle naming the next is refused by the types, at its definition (TS2506: it is
// referenced in its own base expression, a cycle of two or of three alike): the
// reads below are past them, for the run time's answer.

/** CyclePong, as CyclePing reads it. */
function pongRead(): Effect.Effect<Called> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a service class is an Effect of its shape; its requirement is what the test hides from the types
  return CyclePong as unknown as Effect.Effect<Called>
}

/** CyclePing, as CyclePong reads it. */
function pingRead(): Effect.Effect<Called> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- as pongRead's
  return CyclePing as unknown as Effect.Effect<Called>
}

/** CycleTwo, as CycleOne reads it. */
function twoRead(): Effect.Effect<Called> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- as pongRead's
  return CycleTwo as unknown as Effect.Effect<Called>
}

/** CycleThree, as CycleTwo reads it. */
function threeRead(): Effect.Effect<Called> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- as pongRead's
  return CycleThree as unknown as Effect.Effect<Called>
}

/** CycleOne, as CycleThree reads it. */
function oneRead(): Effect.Effect<Called> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- as pongRead's
  return CycleOne as unknown as Effect.Effect<Called>
}

/** The ids a line shows after its label. */
const ids = (label: string): ReadonlyArray<string> =>
  screen
    .getByText(new RegExp(`^${label} `, "u"))
    .textContent.slice(label.length + 1)
    .split(" ")

/** Each instance made, by its name. */
const madeNames = (): ReadonlyArray<string> =>
  told.mock.calls
    .map(([event]) => event)
    .filter((event) => event.startsWith("made "))
    .map((event) => event.split(" ").slice(1, -1).join(" "))

/** The id of the first instance made whose name is `name`. */
const madeId = (name: string): string | undefined =>
  told.mock.calls
    .map(([event]) => event)
    .find((event) => event.startsWith(`made ${name} `))
    ?.split(" ")
    .at(-1)

/** Texts in their order, as compared. */
const byText = (one: string, other: string): number => one.localeCompare(other)

/** The ids of the instances closed so far. */
const closedIds = (): ReadonlyArray<string | undefined> =>
  told.mock.calls
    .map(([event]) => event)
    .filter((event) => event.startsWith("closed "))
    .map((event) => event.split(" ").at(-1))

/** `ms` milliseconds on the real clock. */
const waited = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe(withModuleProviders, () => {
  it("makes one instance a component instance: siblings each their own", () => {
    render(
      <>
        <Outer />
        <Outer />
      </>,
      { wrapper: TestRoot },
    )
    const [one, other] = screen.getAllByText(/^outer /u).map((line) => line.textContent)
    expect(one).not.toBe(other)
    expect(madeNames()).toHaveLength(4)
  })

  it("makes nothing nothing reads", () => {
    render(<Unread />, { wrapper: TestRoot })
    expect(screen.getByText("unread nothing")).toBeInTheDocument()
    expect(madeNames()).toStrictEqual([])
  })

  it("is overridden below by a composition declaring it: its own, for its subtree", () => {
    render(
      <Outer>
        <Same />
      </Outer>,
      { wrapper: TestRoot },
    )
    const [outerFirst, outerSecond] = ids("outer")
    const [first, second] = ids("same")
    expect(first).not.toBe(outerFirst)
    expect(second).not.toBe(outerSecond)
    expect(madeNames()).toStrictEqual([
      "first over a",
      `second over ${outerFirst ?? ""} and a`,
      "first over a",
      `second over ${first ?? ""} and a`,
    ])
  })

  it("is read below as the nearest declaration makes it, with its configuration, on demand", () => {
    render(
      <Outer>
        <Unread>
          <Above />
        </Unread>
      </Outer>,
      { wrapper: TestRoot },
    )
    // Not the outer instance, which is alive: the unread one's declaration, made as read, over the
    // source its component binds.
    expect(ids("above")[0]).not.toBe(ids("outer")[0])
    expect(madeNames()).toStrictEqual([
      "first over a",
      `second over ${ids("outer")[0] ?? ""} and a`,
      "first over b",
    ])
  })

  it("is made by a component drawn alone, in a story: its own module", () => {
    const Alone = pipe(Same, standalone())
    render(<Alone />)
    expect(madeNames()).toStrictEqual(["first over a", `second over ${ids("same")[0] ?? ""} and a`])
  })

  it("makes one configured eager as its component mounts, though nothing reads it", () => {
    render(<Eager />, { wrapper: TestRoot })
    expect(madeNames()).toStrictEqual(["first over a"])
  })

  it("makes one provided for the app configured eager as its component mounts, let go with it", async () => {
    const { rerender } = render(<EagerRoot />, { wrapper: TestRoot })
    expect(madeNames()).toStrictEqual(["logger"])
    rerender(<p>none</p>)
    await waited(1200)
    expect(told.mock.calls.map(([event]) => event)).toContainEqual(
      expect.stringMatching(/^closed logger /u),
    )
  })

  it("lives with its component: one made below goes with that one, the one above stays", async () => {
    const { rerender } = render(
      <Outer>
        <Same />
      </Outer>,
      { wrapper: TestRoot },
    )
    const [outerFirst, outerSecond] = ids("outer")
    const [first, second] = ids("same")
    rerender(<Outer />)
    await waited(1200)
    // (An earlier test's instances close in the meantime too, a second after its cleanup.)
    expect(closedIds()).toStrictEqual(expect.arrayContaining([first, second]))
    expect(closedIds()).not.toContain(outerFirst)
    expect(closedIds()).not.toContain(outerSecond)
    expect(ids("outer")).toStrictEqual([outerFirst, outerSecond])
  })

  it("outlives its component its disposeAfter", async () => {
    const { rerender } = render(
      <>
        <Kept />
        <Quick />
      </>,
      { wrapper: TestRoot },
    )
    const [kept, quick] = told.mock.calls
      .map(([event]) => event)
      .filter((event) => event.startsWith("made "))
      .map((event) => event.split(" ").at(-1))
    rerender(<p>none</p>)
    await waited(300)
    expect(closedIds()).toContain(quick)
    expect(closedIds()).not.toContain(kept)
  })

  it("is never what a service provided for the app is: an instance apart", () => {
    render(
      <>
        <Outer />
        <RootFirst />
      </>,
      { wrapper: TestRoot },
    )
    expect(ids("root first")[0]).not.toBe(ids("outer")[0])
  })

  it("leaves a component below declaring it for the app the app's: its own declaration, the closer", () => {
    render(
      <>
        <Outer>
          <RootFirst />
        </Outer>
        <RootFirst />
      </>,
      { wrapper: TestRoot },
    )
    const [below, beside] = screen
      .getAllByText(/^root first /u)
      .map((line) => line.textContent.slice("root first ".length))
    expect(below).not.toBe(ids("outer")[0])
    // The app's one instance, as declared alike.
    expect(below).toBe(beside)
  })

  it("leaves a component below an ancestor declaring it for the app its own module instance", () => {
    render(
      <RootFirst>
        <Same />
      </RootFirst>,
      { wrapper: TestRoot },
    )
    expect(ids("same")[0]).not.toBe(ids("root first")[0])
    expect(madeNames()).toStrictEqual([
      "first over a",
      "first over a",
      `second over ${ids("same")[0] ?? ""} and a`,
    ])
  })

  it("refuses a class one composition declares both for the app and module-scoped", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => render(<Both />, { wrapper: TestRoot })).toThrow(
      /compose\/First is declared by .*Both.* both module-scoped \(withModuleProviders\) and for the app \(withRootProviders\).*Pick a different class/u,
    )
  })

  it("is read from above, its reader's build refused where no declaration above provides it", () => {
    expectTypeOf<UpstreamOf<typeof Above>["key"]>().toEqualTypeOf<"compose/First">()
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => render(<Above />, { wrapper: TestRoot })).toThrow(
      /reads \S*compose\/First, which nothing it is built over provides\..* An ancestor's service: .*Outer \(the composition of OuterView\).* each provide \S*compose\/First: draw it under one of them/u,
    )
  })

  it("is drawn alone in a story under the component declaring it, named off-tree", () => {
    const Story = pipe(Above, withOffTreeComponent(Outer), standalone())
    render(<Story />)
    // The off-tree one's first, which its own service reads too: one.
    expect(madeNames().filter((name) => name === "first over a")).toHaveLength(1)
    expect(screen.getByText(/^above /u)).toBeInTheDocument()
    // Naming none, refused by its types and by standalone-covers-descendants, whose report the
    // disable below holds to (an unused one fails the lint).
    const Lacking = pipe(
      Above,
      // @ts-expect-error -- compose/First: read from above, and no component named off-tree provides it
      // react-runtime-lint-disable-next-line react-runtime/standalone-covers-descendants -- reported, as pinned: name Outer off-tree
      standalone(),
    )
    expect(Lacking).toBeDefined()
  })

  it("takes no keepAlive: its life is its component's", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const Living = pipe(
      LoneView,
      withRootProviders(({ configure }) => [configure(Source, { service: SourceA })]),
      withModuleProviders(({ configure }) => [
        // @ts-expect-error -- withModuleProviders' configure takes eager, disposeAfter and debug
        configure(First, { keepAlive: true }),
      ]),
    )
    expect(() => render(<Living />, { wrapper: TestRoot })).toThrow(
      /withModuleProviders' configure takes eager, disposeAfter and debug: keepAlive/u,
    )
  })

  it("reads what is bound in front of it or declared beside it, else from above", () => {
    // Unbound: read from above.
    const Unbound = pipe(LoneView, withModuleProviders(First))
    // Declared beside it, in either order (sibling reads): taken.
    const Beside = pipe(
      LoneView,
      withRootProviders(({ configure }) => [
        configure(Source, { service: SourceA }),
        configure(Clock, { service: ClockA }),
      ]),
      withModuleProviders(Second, First),
    )
    // Declared nowhere: read from above, an ancestor's module-scoped one.
    const Missing = pipe(
      LoneView,
      withRootProviders(({ configure }) => [
        configure(Source, { service: SourceA }),
        configure(Clock, { service: ClockA }),
      ]),
      withModuleProviders(Second),
    )
    expectTypeOf<UpstreamOf<typeof Unbound>["key"]>().toEqualTypeOf<"compose/Source">()
    expectTypeOf<UpstreamOf<typeof Beside>>().toBeNever()
    expectTypeOf<UpstreamOf<typeof Missing>["key"]>().toEqualTypeOf<"compose/First">()
    // One withComponentProviders' services still read none of each other.
    const Components = pipe(
      LoneView,
      withRootProviders(({ configure }) => [
        configure(Source, { service: SourceA }),
        configure(Clock, { service: ClockA }),
      ]),
      // @ts-expect-error -- Second reads First, declared beside it in this withComponentProviders
      withComponentProviders(First, Second),
    )
    expect([Unbound, Beside, Missing, Components]).toHaveLength(4)
  })

  // One factory making every service: one reading its component's props is made for each
  // instance alone, refused by type and as it is built.
  it("refuses a service reading its component's props, by type and as it is built", () => {
    /** Reads its component's props. */
    class Named extends Service<Named>()(
      "compose/Named",
      //
      Effect.map(propsRef<{ readonly name: string }>(), () => ({ named: true })),
    ) {}
    // @ts-expect-error -- Named reads its component's props (propsRef): made for a subtree, it has none
    expect(withModuleProviders(Named)).toBeTypeOf("function")
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const EagerNamed = pipe(
      LoneView,
      // @ts-expect-error -- the same, through configure: drawn for the run time's answer
      withModuleProviders(({ configure }) => configure(Named, { eager: true })),
    )
    expect(() => render(<EagerNamed />, { wrapper: TestRoot })).toThrow(
      /compose\/Named is module-scoped \(withModuleProviders\): made for its component's subtree, it has no component's props to read \(propsRef\)/u,
    )
  })

  // Sibling reads.
  it("builds a service over one declared beside it, the instance a component below reads, in either order", () => {
    render(
      <>
        <Pair>
          <Below />
        </Pair>
        <Reversed>
          <Below />
        </Reversed>
      </>,
      { wrapper: TestRoot },
    )
    const [pairAlpha, pairBeta, pairSame] = ids("pair")
    const [reversedAlpha, reversedBeta, reversedSame] = ids("reversed")
    expect(pairSame).toBe("same")
    expect(reversedSame).toBe("same")
    const [below, reversedBelow] = screen
      .getAllByText(/^below /u)
      .map((line) => line.textContent.slice("below ".length))
    expect(below).toBe(pairAlpha)
    expect(reversedBelow).toBe(reversedAlpha)
    // One each, each component instance its own.
    expect(pairAlpha).not.toBe(reversedAlpha)
    expect(madeNames()).toStrictEqual([
      "alpha",
      `beta over ${pairAlpha ?? ""}`,
      "alpha",
      `beta over ${reversedAlpha ?? ""}`,
    ])
    expect([pairBeta, reversedBeta]).toStrictEqual([
      madeId(`beta over ${pairAlpha ?? ""}`),
      madeId(`beta over ${reversedAlpha ?? ""}`),
    ])
  })

  it("makes a chain declared the other way round, each over the one before", () => {
    render(<Chain />, { wrapper: TestRoot })
    const alpha = madeId("alpha") ?? ""
    const beta = madeId(`beta over ${alpha}`) ?? ""
    expect(madeNames()).toStrictEqual(["alpha", `beta over ${alpha}`, `gamma over ${beta}`])
    expect(ids("chain")).toStrictEqual([madeId(`gamma over ${beta}`)])
  })

  it("refuses services declared beside each other reading round in a cycle, naming it", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => render(<PingPong />, { wrapper: TestRoot })).toThrow(
      /The module-scoped services \S*compose\/CyclePing -> \S*compose\/CyclePong -> \S*compose\/CyclePing, declared by .*\(withModuleProviders\), are each built over the next/u,
    )
    expect(() => render(<OneTwoThree />, { wrapper: TestRoot })).toThrow(
      /The module-scoped services \S*compose\/CycleOne -> \S*compose\/CycleTwo -> \S*compose\/CycleThree -> \S*compose\/CycleOne, declared by .*\(withModuleProviders\), are each built over the next/u,
    )
  })

  it("makes none of the services declared beside each other until one is read, then what it reads", () => {
    const { rerender } = render(
      <UnreadPair>
        <LoneView />
      </UnreadPair>,
      { wrapper: TestRoot },
    )
    expect(madeNames()).toStrictEqual([])
    rerender(
      <UnreadPair>
        <BetaBelow />
      </UnreadPair>,
    )
    const [alpha = "", beta] = ids("beta below")
    expect(madeNames()).toStrictEqual(["alpha", `beta over ${alpha}`])
    expect(beta).toBe(madeId(`beta over ${alpha}`))
  })

  it("makes an eager reader as its component mounts, with what it reads, in either order", () => {
    render(
      <>
        <EagerReader />
        <EagerAfter />
      </>,
      { wrapper: TestRoot },
    )
    const names = madeNames()
    expect(names).toHaveLength(4)
    expect(names.filter((name) => name === "alpha")).toHaveLength(2)
    const alphas = told.mock.calls
      .map(([event]) => event)
      .filter((event) => event.startsWith("made alpha "))
      .map((event) => event.split(" ").at(-1) ?? "")
    expect(names.filter((name) => name.startsWith("beta over ")).toSorted(byText)).toStrictEqual(
      alphas.map((alpha) => `beta over ${alpha}`).toSorted(byText),
    )
  })

  it("finds the service declared beside it from an atom of the reader", () => {
    render(
      <RegistryProvider>
        <AtomPair>
          <Below />
        </AtomPair>
      </RegistryProvider>,
      { wrapper: TestRoot },
    )
    expect(ids("atom pair")).toStrictEqual(ids("below"))
    expect(madeNames()).toStrictEqual(["alpha"])
  })

  it("lets both go with its component, the reader first, whichever was declared first", async () => {
    const { rerender } = render(
      <>
        <Pair />
        <Reversed />
      </>,
      { wrapper: TestRoot },
    )
    const [pairAlpha, pairBeta] = ids("pair")
    const [reversedAlpha, reversedBeta] = ids("reversed")
    rerender(<p>none</p>)
    await waited(1200)
    const closed = closedIds()
    expect(closed).toStrictEqual(
      expect.arrayContaining([pairAlpha, pairBeta, reversedAlpha, reversedBeta]),
    )
    expect(closed.indexOf(pairBeta)).toBeLessThan(closed.indexOf(pairAlpha))
    expect(closed.indexOf(reversedBeta)).toBeLessThan(closed.indexOf(reversedAlpha))
  })
})

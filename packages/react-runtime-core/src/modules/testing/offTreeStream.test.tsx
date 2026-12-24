import { act, cleanup, render, screen } from "@testing-library/react"
import { Duration, Effect, pipe, Schedule, Stream, type Scope } from "effect"
import {
  createContext,
  use,
  useEffect,
  useState,
  type FunctionComponent,
  type JSX,
  type ReactNode,
} from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  optionalService,
  Service,
  withComponentProviders,
  withOffTreeComponent,
  withProps,
  withRootProviders,
} from "#/modules/compose"
import { standalone, TestRoot } from "./testing.ts"

// A parent's props flapping on a schedule, as a stream withOffTreeComponent takes for the props
// (so a story simulates a parent changing them over time without drawing that parent too):
// Owner's `fast` flips every `every` milliseconds, so its withRootProviders binds Source to
// FastSource or SlowSource (each over the Store it binds to MemoryStore), including Clock two flips
// in four (its withProps' mapper derives when, the others moving the binding alone). Its own
// service reads Source through its facade, following the one bound now, and Clock optionally (an
// atom of an optional stand-in), so nothing is made again as either moves, Reader's service below
// it, which reads it from above (withUpstream), with it.
// SlowSource is kept alive by a keeper drawn first and taken away (a descendant depending on a
// service of a component not drawn, itself over an abstract class from a shared service of that
// component, its instance borrowed because a sibling subtree since unmounted made it earlier with
// keepAlive): every slow flip borrows it, as Owner configures it as the keeper created it, kept
// alive (no component changes the configuration of a service once created, so every configuration
// matches one instance shared under it); configuring it otherwise, Owner builds its own over the
// same MemoryStore. In the app's tree a parent flips Owner's props on an interval; in a story,
// Owner named off-tree, the stub what goes into its withProps and a stream of it the parent it has
// not. Flapped faster than letting go (a second), the instance dropped is borrowed back; slower, it
// is let go and made again, but the one kept alive.

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  told.mockClear()
})

/** Every build and close below, in order: "built NAME ID", "closed NAME ID". */
const told = vi.fn<(event: string) => void>()

/**
 * What every service below is: its name, and its instance's id, read as they are called (an
 * abstract service's shape holds atoms, functions and objects of them, never a plain value).
 */
interface Named {
  readonly name: () => string
  readonly id: () => string
}

/** An instance named `name`, told built and closed, with an id of its own. */
const instance = (name: string): Effect.Effect<Named, never, Scope.Scope> =>
  Effect.gen(function* () {
    const id = crypto.randomUUID().slice(0, 8)
    told(`built ${name} ${id}`)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        told(`closed ${name} ${id}`)
      }),
    )
    return { name: () => name, id: () => id }
  })

/** The lower abstract level, and its one class. */
abstract class Store extends Service<Store, Named>()("testing/Store") {}
class MemoryStore extends Service<MemoryStore>()(
  "testing/MemoryStore",
  //
  instance("memory store"),
) {}

/** The upper abstract level: two classes, each over the Store its component binds. */
abstract class Source extends Service<Source, Named>()("testing/Source") {}

/** A source named `label`, over the Store bound. */
const sourcing = (label: string): Effect.Effect<Named, never, Store | Scope.Scope> =>
  // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- a shared service reads the instance bound for its component, never a facade (each of its instances one a resolution of what its make read), so its name is that instance's for good
  Effect.flatMap(Store, (store) => instance(`${label} over ${store.name()}`))

class FastSource extends Service<FastSource>()(
  "testing/FastSource",
  //
  sourcing("fast source"),
) {}
class SlowSource extends Service<SlowSource>()(
  "testing/SlowSource",
  //
  sourcing("slow source"),
) {}

/**
 * A shared service Owner includes two flips in four (includeIf), so its other flips change its
 * binding alone.
 */
class Clock extends Service<Clock>()(
  "testing/Clock",
  //
  instance("clock"),
) {}

/**
 * Owner's own service: the Source bound now, through its facade, which follows another once its
 * props bind it, and Clock read optionally, an atom following it, held while Owner includes it,
 * so built as it is included and let go once dropped (each shared service on demand).
 */
class OwnerService extends Service<OwnerService>()(
  "testing/OwnerService",
  //
  Effect.gen(function* () {
    const source = yield* Source
    const clock = yield* optionalService(Clock)
    const owner = yield* instance("owner")
    return { ...owner, source, clock }
  }),
) {}

/**
 * What goes into Owner's withProps: whether it is fast, how often it has flipped, and whether it
 * keeps SlowSource alive as the keeper does; and what its mapper derives, whether it includes Clock.
 */
interface OwnerProps {
  readonly fast: boolean
  readonly flips: number
  readonly keepsSlow: boolean
  readonly clocked?: boolean
}

/** Owner's props with Clock included for its first two flips' props, not the next two's, ... */
const clocking = (props: OwnerProps): OwnerProps => ({
  ...props,
  clocked: Math.floor(props.flips / 2) % 2 === 0,
})

/** `props` the other way. */
const flipped = (props: OwnerProps): OwnerProps => ({
  ...props,
  fast: !props.fast,
  flips: props.flips + 1,
})

/**
 * How a parent changes Owner's props in a story: flipped every `every` milliseconds while the story
 * is drawn, the stub until the first flip (Stream.schedule waits before every value, the first too).
 */
const flapping =
  (every: number) =>
  (props: OwnerProps): Stream.Stream<OwnerProps> =>
    Stream.iterate(flipped(props), flipped).pipe(
      Stream.schedule(Schedule.spaced(Duration.millis(every))),
    )

/** Owner's parent in the app's tree: its props flipped every `every` milliseconds. */
function Flapping({
  every,
  keepsSlow,
}: {
  readonly every: number
  readonly keepsSlow: boolean
}): JSX.Element {
  const [props, setProps] = useState<OwnerProps>({ fast: true, flips: 0, keepsSlow })
  useEffect(() => {
    const timer = setInterval(() => {
      setProps(flipped)
    }, every)
    return () => {
      clearInterval(timer)
    }
  }, [every])
  return (
    <Owner
      fast={props.fast}
      flips={props.flips}
      keepsSlow={props.keepsSlow}
    />
  )
}

/** Whether the scene draws the keeper, and the reader: what a story's caller, or a test, sets. */
interface Stage {
  readonly keeper: boolean
  readonly reader: boolean
}

/** The stage the scene drawn in Owner's view (the app's tree) reads. */
const StageContext = createContext<Stage>({ keeper: false, reader: false })
StageContext.displayName = "Stage"

function OwnerView(): JSX.Element {
  const stage = use(StageContext)
  return (
    <Scene
      keeper={stage.keeper}
      reader={stage.reader}
    />
  )
}

/**
 * Owner: Store, Source and Clock for the app as its props say now (SlowSource kept alive as the
 * keeper does, if it keeps it), and its service over Source.
 */
const Owner = pipe(
  OwnerView,
  withProps(clocking),
  withRootProviders(({ configure }, props: OwnerProps) => [
    configure(Store, { service: MemoryStore }),
    props.fast
      ? configure(Source, { service: FastSource })
      : configure(Source, { service: SlowSource, keepAlive: props.keepsSlow }),
    configure(Clock, { includeIf: props.clocked ?? true }),
  ]),
  withComponentProviders(OwnerService),
)

/** The keeper's service: the Source it binds, SlowSource, kept alive past it. */
class KeeperService extends Service<KeeperService>()(
  "testing/KeeperService",
  //
  Effect.map(Source, (source) => source),
) {}

function KeeperView(): JSX.Element {
  const source = Keeper.useService(KeeperService)
  return <p>{`keeper: ${source.name()} ${source.id()}`}</p>
}

/** A sibling subtree binding the same chain as Owner when slow, kept alive (keepAlive). */
const Keeper = pipe(
  KeeperView,
  withRootProviders(({ configure }) => [
    configure(Store, { service: MemoryStore }),
    configure(Source, { service: SlowSource, keepAlive: true }),
  ]),
  withComponentProviders(KeeperService),
)

/** The reader's service: Owner's, read from above, made again with it. */
class ReaderService extends Service<ReaderService>()(
  "testing/ReaderService",
  //
  Effect.flatMap(OwnerService, (owner) => Effect.as(instance(`reader of ${owner.name()}`), owner)),
) {}

function ReaderView(): JSX.Element {
  const owner = Reader.useService(ReaderService)
  return <p>{`reader: ${owner.source.name()} ${owner.source.id()}`}</p>
}

/** A descendant reading Owner's service from above. */
const Reader = pipe(ReaderView, withComponentProviders(ReaderService))

/** What is drawn inside Owner: the keeper, the reader, each as the stage says. */
function Scene({ keeper, reader }: Stage): ReactNode {
  return (
    <>
      {keeper && <Keeper />}
      {reader && <Reader />}
    </>
  )
}

/** A story of the scene, Owner named off-tree: its stub, and the parent changing it it has not. */
const storyOf = (every: number, keepsSlow: boolean): FunctionComponent<Stage> =>
  pipe(
    Scene,
    withOffTreeComponent(Owner, { fast: true, flips: 0, keepsSlow }, flapping(every)),
    standalone(),
  )

/** Where it is drawn: Owner in the app's tree, or named off-tree in a story. */
type Where = "the app's tree" | "a story"

/**
 * The scene drawn `where`, at `stage`, Owner flipping every `every` ms, keeping SlowSource alive as
 * the keeper does or not: its rerender and unmount.
 */
const drawn = (where: Where, every: number, strict: boolean, keepsSlow = true) => {
  const Story = storyOf(every, keepsSlow)
  const ui = (stage: Stage): JSX.Element =>
    where === "a story" ? (
      <Story {...stage} />
    ) : (
      <TestRoot>
        <StageContext value={stage}>
          <Flapping
            every={every}
            keepsSlow={keepsSlow}
          />
        </StageContext>
      </TestRoot>
    )
  const view = render(ui({ keeper: true, reader: false }), { reactStrictMode: strict })
  return {
    stage: (stage: Stage) => {
      view.rerender(ui(stage))
    },
    unmount: view.unmount,
  }
}

/** The clock moved on by `ms`, what moves with it drawn. */
const later = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/** The events told, as told. */
const events = (): ReadonlyArray<string> => told.mock.calls.map(([event]) => event)

/** The instances of `name` built, by id, in order. */
const builtIds = (name: string): ReadonlyArray<string> =>
  events()
    .filter((event) => event.startsWith(`built ${name} `))
    .map((event) => event.slice(`built ${name} `.length))

/** Whether instance `id` of `name` was closed. */
const closed = (name: string, id: string): boolean => events().includes(`closed ${name} ${id}`)

/** What the reader shows: its source's name and id. */
const readerShows = (): string => screen.getByText(/^reader: /u).textContent

const FAST = "fast source over memory store"
const SLOW = "slow source over memory store"

describe.each([
  ["the app's tree", false],
  ["the app's tree", true],
  ["a story", false],
  ["a story", true],
] as const)("a parent flapping Owner's binding, in %s (StrictMode: %s)", (where, strict) => {
  it("borrows the chain a keeper kept alive, and what it dropped back when it flaps faster than letting go", async () => {
    vi.useFakeTimers()
    const scene = drawn(where, 700, strict)
    await later(0)
    const [slow] = builtIds(SLOW)
    expect(screen.getByText(/^keeper: /u)).toHaveTextContent(`keeper: ${SLOW} ${String(slow)}`)
    const [fast] = builtIds(FAST)
    expect(fast).toBeDefined()
    // The keeper taken away, the reader drawn: SlowSource kept alive past it.
    scene.stage({ keeper: false, reader: true })
    await later(0)
    expect(readerShows()).toBe(`reader: ${FAST} ${String(fast)}`)
    // Flipped every 700 ms, four times: slow borrowed from the keeper's, then each borrowed back
    // before its letting go (a second); Clock dropped at the second flip, let go a second later,
    // and made anew at the fourth, as Owner's service reads it optionally (its atom acquiring it as
    // it is included), made again for none.
    await later(700)
    expect(readerShows()).toBe(`reader: ${SLOW} ${String(slow)}`)
    await later(700)
    expect(readerShows()).toBe(`reader: ${FAST} ${String(fast)}`)
    await later(700)
    expect(readerShows()).toBe(`reader: ${SLOW} ${String(slow)}`)
    await later(700)
    expect(readerShows()).toBe(`reader: ${FAST} ${String(fast)}`)
    expect(builtIds(SLOW)).toHaveLength(1)
    expect(builtIds(FAST)).toHaveLength(1)
    const [clock, clockAgain] = builtIds("clock")
    expect(closed("clock", String(clock))).toBe(true)
    expect(clockAgain).toBeDefined()
    expect(builtIds("memory store")).toHaveLength(1)
    // Owner's service and the reader's made once: the binding's flips and Clock's coming and going
    // make nothing again, the source read through its facade, Clock through its optional read.
    expect(builtIds("owner")).toHaveLength(1)
    expect(
      events().filter((event) => event.startsWith("built reader of ")),
      "the reader's service made once",
    ).toHaveLength(1)
    scene.unmount()
    await later(1500)
    const after = events().length
    // Everything let go with the root; the parent's changes stopped with it.
    expect(events().filter((event) => event.startsWith("built "))).toHaveLength(
      events().filter((event) => event.startsWith("closed ")).length,
    )
    await later(5000)
    expect(events()).toHaveLength(after)
  })

  it("borrows the chain a keeper kept alive, and makes what it dropped anew when it flaps slower than letting go", async () => {
    vi.useFakeTimers()
    const scene = drawn(where, 2000, strict)
    await later(0)
    const [slow] = builtIds(SLOW)
    const [fast] = builtIds(FAST)
    const [clock] = builtIds("clock")
    scene.stage({ keeper: false, reader: true })
    await later(0)
    expect(readerShows()).toBe(`reader: ${FAST} ${String(fast)}`)
    // Past the keeper's letting go: SlowSource kept alive.
    await later(1100)
    expect(closed(SLOW, String(slow))).toBe(false)
    // Slow at 2 s: the keeper's borrowed; fast and Clock dropped, let go a second later.
    await later(900)
    expect(readerShows()).toBe(`reader: ${SLOW} ${String(slow)}`)
    expect(closed(FAST, String(fast))).toBe(false)
    await later(1100)
    expect(closed(FAST, String(fast))).toBe(true)
    // Clock still included: the first flip moved the binding alone.
    expect(closed("clock", String(clock))).toBe(false)
    // Fast at 4 s: made anew; Clock dropped, let go a second later; slow kept alive still, as its
    // creator, the keeper, last configured it.
    await later(900)
    const [, again] = builtIds(FAST)
    expect(again).toBeDefined()
    expect(readerShows()).toBe(`reader: ${FAST} ${String(again)}`)
    await later(1100)
    expect(closed("clock", String(clock))).toBe(true)
    expect(closed(SLOW, String(slow))).toBe(false)
    // Slow at 6 s: the keeper's borrowed again.
    await later(900)
    expect(readerShows()).toBe(`reader: ${SLOW} ${String(slow)}`)
    expect(builtIds(SLOW)).toHaveLength(1)
    expect(builtIds("clock")).toHaveLength(1)
    scene.unmount()
    await later(1500)
    expect(events().filter((event) => event.startsWith("built "))).toHaveLength(
      events().filter((event) => event.startsWith("closed ")).length,
    )
  })

  // keepAlive holds an instance, it makes no other (keepAlive is no part of an instance's
  // configuration): Owner, keeping nothing alive, borrows the keeper's kept SlowSource as it
  // borrows it keeping it alive.
  it("borrows the SlowSource a keeper kept alive though it keeps nothing alive itself", async () => {
    vi.useFakeTimers()
    const scene = drawn(where, 2000, strict, false)
    await later(0)
    const [kept] = builtIds(SLOW)
    scene.stage({ keeper: false, reader: true })
    // Slow at 2 s: the keeper's borrowed.
    await later(2000)
    expect(readerShows()).toBe(`reader: ${SLOW} ${String(kept)}`)
    // Fast at 4 s (React draws what a timer changed as an act ends): the kept one stays.
    await later(2000)
    await later(1100)
    expect(closed(SLOW, String(kept))).toBe(false)
    // Slow at 6 s: the keeper's borrowed again, never one of its own.
    await later(900)
    expect(readerShows()).toBe(`reader: ${SLOW} ${String(kept)}`)
    expect(builtIds(SLOW)).toHaveLength(1)
    expect(builtIds("memory store")).toHaveLength(1)
    scene.unmount()
    await later(1500)
    expect(events().filter((event) => event.startsWith("built "))).toHaveLength(
      events().filter((event) => event.startsWith("closed ")).length,
    )
  })
})

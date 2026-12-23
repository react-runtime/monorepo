import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { Context, Effect, Layer, Option, pipe, type Scope } from "effect"
import type { Atom } from "effect/reactivity"
import { StrictMode, type JSX } from "react"
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest"
import { testRootWith } from "#/modules/testing"
import { optionalService } from "./optionalService.ts"
import { Service } from "./Service.ts"
import { ScopedRuntime } from "./runtime.ts"
import { withComponentProviders, withProps, withRootProviders } from "./withComponentProviders.tsx"

// A component service provided for some props alone: a withComponentProviders list changing with
// its props (`cond ? [Foo] : [Foo, Bar]`) makes a component service optionally available. Optional
// services come only through withComponentProviders' function form; a hook reading one in render
// would be pointless, as the read has to be closed over into an atom, which render cannot do, and
// a service not consistently provided by the parent is for the lint rule to flag. Left out of the
// step's list by its props, it is read with optionalService in a component service's make or
// atom; the view's useService of it and a later step's outright read are refused by type, a
// descendant's outright read is the lint rule no-upstream-optional-services', and fails, saying
// so, while it is left out. A step's services are its join's: one listed or left out moves
// nothing after the step. An optional read is an atom of a stand-in that follows the service as
// it comes and goes, and nothing that read it is made again.

/** Strings in order of their UTF-16 code units (`toSorted`'s own order, said). */
const byCodeUnits = (a: string, b: string): number => Number(a > b) - Number(a < b)

// The letting-go waits on a fake clock: only setTimeout and clearTimeout faked, what the scope
// tree lets a node go with, and the clock kept moving with real time, so user events, findBy and
// waitFor run as usual; a helper advances it past the wait at once.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  standIns.mockClear()
  vi.useRealTimers()
})

/** Where the services below tell they were built and closed: a root service of the test's. */
class Lives extends Context.Service<
  Lives,
  { readonly built: (name: string) => void; readonly closed: (name: string) => void }
>()("@react-runtime/core/compose/optional.test/Lives") {}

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

/** Provided whenever its composition is drawn. */
class Base extends Service<Base>()(
  "compose/Base",
  //
  Effect.map(living("base"), () => ({ base: "base" })),
) {}

/** Provided for some props alone: what it has counted, its state, and its instance's id. */
class Extra extends Service<Extra>()(
  "compose/Extra",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    yield* living("extra")
    const counted = yield* runtime.make(0)
    const count = yield* runtime.fnSync((_: unknown, get) => {
      get.set(counted, get(counted) + 1)
    })
    const id = crypto.randomUUID()
    return { counted, count, id: () => id }
  }),
) {}

/** A later step's service reading Base outright. */
class Later extends Service<Later>()(
  "compose/Later",
  //
  Effect.gen(function* () {
    const { base } = yield* Base
    yield* living(`later over ${base}`)
    return { later: base }
  }),
) {}

/** A later step's service reading Extra optionally in its make, handing its atom to the view. */
class Seer extends Service<Seer>()(
  "compose/Seer",
  //
  Effect.gen(function* () {
    const extra = yield* optionalService(Extra)
    yield* living("seer")
    return { extra }
  }),
) {}

/** A service below reading Extra optionally, what it sees an atom over it. */
class Watcher extends Service<Watcher>()(
  "compose/Watcher",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    yield* living("watcher")
    const extra = yield* optionalService(Extra)
    const sees = yield* runtime.make((get) => Option.isSome(get(extra)))
    return { sees }
  }),
) {}

function BelowView(): JSX.Element {
  const sees = useAtomValue(Below.useService(Watcher).sees)
  return <p>{`watcher ${sees ? "sees" : "blind"}`}</p>
}
const Below = pipe(BelowView, withComponentProviders(Watcher))

/** What its counter shows: Extra's count, and the button counting one more. */
function Counted({ extra }: { readonly extra: Context.Service.Shape<typeof Extra> }): JSX.Element {
  const counted = useAtomValue(extra.counted)
  const count = useAtomSet(extra.count)
  return (
    <button
      type="button"
      onClick={count}
    >{`extra counted ${String(counted)}`}</button>
  )
}

/** What a composition providing Extra for some props is handed. */
interface ExtraProps {
  readonly extra: boolean
}

/** The instances of Extra the seer's atom handed its view, newest last. */
const standIns = vi.fn<(extra: Context.Service.Shape<typeof Extra>) => void>()

/** Base and, when its props list it, Extra; a later step's Later and Seer; Below inside. */
function ListedView(): JSX.Element {
  const base = Listed.useService(Base)
  const extra = useAtomValue(Listed.useService(Seer).extra)
  return (
    <>
      <p>{`${base.base} ${Listed.useService(Later).later}`}</p>
      {Option.match(extra, {
        onNone: () => <p>no extra</p>,
        onSome: (one) => {
          standIns(one)
          return <Counted extra={one} />
        },
      })}
      <Below />
    </>
  )
}
const Listed = pipe(
  ListedView,
  withComponentProviders((_, props: ExtraProps) => (props.extra ? [Base, Extra] : [Base])),
  withComponentProviders([Later, Seer]),
)

/** A service below reading Extra outright. */
class Grabber extends Service<Grabber>()(
  "compose/Grabber",
  //
  // react-runtime-lint-disable-next-line react-runtime/no-upstream-optional-services -- the outright read the rule flags, what the run time meets past it
  Effect.map(Extra, () => ({ grabbed: true })),
) {}

/** Grabber, reading Extra from above outright (what the lint rule flags). */
function GrabbingView(): JSX.Element {
  return <p>{`grabbing ${String(Grabbing.useService(Grabber).grabbed)}`}</p>
}
const Grabbing = pipe(GrabbingView, withComponentProviders(Grabber))

/** A service of its own, so the refused step is placed and its composition keeps its type. */
class Idle extends Service<Idle>()(
  "compose/Idle",
  //
  Effect.sync(() => ({ idle: true })),
) {}

/** Grabber after another step, reading Extra from above (unmarked). */
function UnmarkedView(): JSX.Element {
  return <p>{`unmarked ${String(Unmarked.useService(Grabber).grabbed)}`}</p>
}
const Unmarked = pipe(UnmarkedView, withComponentProviders(Idle), withComponentProviders(Grabber))

/** What the composition above Grabbing and Unmarked is handed: Extra listed, and what it draws. */
interface GrabbedProps {
  readonly extra: boolean
  readonly draws: "grabbing" | "unmarked" | "none"
}

function GrabbedView({ draws }: Pick<GrabbedProps, "draws">): JSX.Element {
  return (
    <>
      <p>{Grabbed.useService(Base).base}</p>
      {draws === "grabbing" && <Grabbing />}
      {draws === "unmarked" && <Unmarked />}
    </>
  )
}
const Grabbed = pipe(
  GrabbedView,
  withProps<GrabbedProps>(),
  withComponentProviders((_, props) => (props.extra ? [Base, Extra] : [Base])),
)

/** Grabbed as its props say, under a registry. */
const grabbed = (extra: boolean, draws: GrabbedProps["draws"]): JSX.Element => (
  <RegistryProvider>
    <Grabbed
      extra={extra}
      draws={draws}
    />
  </RegistryProvider>
)

/** What a mood is: what it saw of Extra (an atom: an abstract service's shape holds no plain value), and its count, its state. */
interface Moody {
  readonly saw: Atom.Atom<boolean>
  readonly felt: Atom.Writable<number>
  readonly feel: Atom.Writable<Option.Option<void>, unknown>
}

/** An abstract service a component binds with keepAlive, read below by its view. */
abstract class Mood extends Service<Mood, Moody>()("compose/Mood") {}

/** A mood named `name` reading Extra optionally, what it saw an atom over it, its count its state. */
const moody = (name: string) =>
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const extra = yield* optionalService(Extra)
    yield* living(name)
    const felt = yield* runtime.make(0)
    const feel = yield* runtime.fnSync((_: unknown, get) => {
      get.set(felt, get(felt) + 1)
    })
    return { saw: yield* runtime.make((get) => Option.isSome(get(extra))), felt, feel }
  })

class Watchful extends Service<Watchful>()(
  "compose/Watchful",
  //
  moody("watchful"),
) {}

class Calm extends Service<Calm>()(
  "compose/Calm",
  //
  moody("calm"),
) {}

function MoodedView(): JSX.Element {
  const mood = Mooded.useService(Mood)
  const saw = useAtomValue(mood.saw)
  const felt = useAtomValue(mood.felt)
  const feel = useAtomSet(mood.feel)
  return (
    <button
      type="button"
      onClick={feel}
    >{`mood ${saw ? "with" : "without"} extra felt ${String(felt)}`}</button>
  )
}
/** What a mooded component is handed: Extra listed, and whether its mood is calm. */
interface MoodProps extends ExtraProps {
  readonly calm: boolean
}

const Mooded = pipe(
  MoodedView,
  withComponentProviders((_, props: MoodProps) => (props.extra ? [Base, Extra] : [Base])),
  withComponentProviders(({ configure }, props: MoodProps) =>
    configure(Mood, { service: props.calm ? Calm : Watchful, keepAlive: true }),
  ),
)

/** A later step's service with a count of its own, reading Extra optionally. */
class Tally extends Service<Tally>()(
  "compose/Tally",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    yield* living("tally")
    const extra = yield* optionalService(Extra)
    const tallied = yield* runtime.make(0)
    const tally = yield* runtime.fnSync((_: unknown, get) => {
      get.set(tallied, get(tallied) + 1)
    })
    const shown = yield* runtime.make(
      (get) =>
        `tally ${String(get(tallied))} ${Option.isSome(get(extra)) ? "with" : "without"} extra`,
    )
    return { shown, tally }
  }),
) {}

function EmptiedView(): JSX.Element {
  const tally = Emptied.useService(Tally)
  const count = useAtomSet(tally.tally)
  return (
    <button
      type="button"
      onClick={count}
    >
      {useAtomValue(tally.shown)}
    </button>
  )
}
/** Extra alone when its props list it, its list empty else; a later step's Tally. */
const Emptied = pipe(
  EmptiedView,
  withComponentProviders((_, props: ExtraProps) => (props.extra ? [Extra] : [])),
  withComponentProviders(Tally),
)

/** Emptied as its props say, under a registry. */
const emptied = (extra: boolean): JSX.Element => (
  <RegistryProvider>
    <Emptied extra={extra} />
  </RegistryProvider>
)

/** A root telling what was built and closed. */
const rootTelling = (built: (name: string) => void, closed: (name: string) => void) =>
  testRootWith(Layer.succeed(Lives, { built, closed }))

/** Props committed, and what reads what they provide told (a microtask after the commit). */
const committed = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve()
  })
}

/** Past an instance's letting go, on the fake clock (a second, the default), and a little more. */
const lettingGo = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1100)
  })
}

/** A click on the one button, at once, its state read straight after. */
const click = (): void => {
  fireEvent.click(screen.getByRole("button"))
}

/** Mooded as its props say, under a registry. */
const mooded = (extra: boolean, calm = false): JSX.Element => (
  <RegistryProvider>
    <Mooded
      extra={extra}
      calm={calm}
    />
  </RegistryProvider>
)

/** The calls of `told`, sorted. */
const sorted = (told: ReturnType<typeof vi.fn<(name: string) => void>>): ReadonlyArray<string> =>
  told.mock.calls.flat().toSorted(byCodeUnits)

/** A failure React reports on the console as well as throwing it: kept off the test's output. */
const quiet = (): void => {
  vi.spyOn(console, "error").mockReturnValue(undefined)
}

describe("a component service left out of its step's list for some props", () => {
  it.each([false, true])(
    "is read optionally, linked and let go as its props say, nothing it does not reach made again (StrictMode %s)",
    async (strict) => {
      const built = vi.fn<(name: string) => void>()
      const closed = vi.fn<(name: string) => void>()
      const drawn = (extra: boolean): JSX.Element => {
        const tree = (
          <RegistryProvider>
            <Listed extra={extra} />
          </RegistryProvider>
        )
        return strict ? <StrictMode>{tree}</StrictMode> : tree
      }
      const { rerender } = render(drawn(false), { wrapper: rootTelling(built, closed) })
      await committed()
      expect(screen.getByText("no extra")).toBeInTheDocument()
      expect(screen.getByText("watcher blind")).toBeInTheDocument()
      expect(sorted(built)).toStrictEqual(["base", "later over base", "seer", "watcher"])
      // Listed: built, and what read it follows, made again for none.
      rerender(drawn(true))
      await committed()
      click()
      expect(screen.getByText("extra counted 1")).toBeInTheDocument()
      expect(screen.getByText("watcher sees")).toBeInTheDocument()
      const first = standIns.mock.calls.at(-1)?.[0].id()
      await lettingGo()
      expect(closed).not.toHaveBeenCalled()
      expect(sorted(built)).toStrictEqual(["base", "extra", "later over base", "seer", "watcher"])
      // Left out: let go; what read it follows, none.
      rerender(drawn(false))
      await committed()
      expect(screen.getByText("no extra")).toBeInTheDocument()
      expect(screen.getByText("watcher blind")).toBeInTheDocument()
      await lettingGo()
      expect(closed.mock.calls).toStrictEqual([["extra"]])
      // Listed again: made anew, its count from nothing, through the same stand-in.
      rerender(drawn(true))
      await committed()
      expect(screen.getByText("extra counted 0")).toBeInTheDocument()
      const handed = new Set(standIns.mock.calls.map(([one]) => one))
      expect(handed.size).toBe(1)
      // The stand-in pointed at the instance made anew.
      expect(standIns.mock.calls.at(-1)?.[0].id()).not.toBe(first)
      expect(built.mock.calls.flat().filter((name) => name === "extra")).toHaveLength(2)
      expect(built.mock.calls.flat().filter((name) => name !== "extra")).toHaveLength(4)
      rerender(<p>none</p>)
      await lettingGo()
      expect(sorted(closed)).toStrictEqual(sorted(built))
    },
  )
})

describe("a component service a step's list leaves out now, read outright below", () => {
  it("is found while listed, and fails as it is left out, saying so", async () => {
    quiet()
    const built = vi.fn<(name: string) => void>()
    const { rerender } = render(grabbed(true, "unmarked"), {
      wrapper: rootTelling(built, vi.fn<(name: string) => void>()),
    })
    expect(screen.getByText("unmarked true")).toBeInTheDocument()
    await expect(async () => {
      rerender(grabbed(false, "unmarked"))
      await committed()
    }).rejects.toThrow(
      /compose\/Extra is left out of withComponentProviders\(GrabbedView\)'s withComponentProviders' list for its props now, and withComponentProviders\(withComponentProviders\(UnmarkedView\)\) reads it outright: one provided for some props alone is read with optionalService\(Extra\)/u,
    )
  })

  // Drawn while it is left out: its reader's build refused once the drawing commits, as a reader
  // built while it was listed is (above).
  it("refuses a read of it from above drawn while it is left out, saying so", async () => {
    quiet()
    const { rerender } = render(grabbed(true, "none"), {
      wrapper: rootTelling(vi.fn<(name: string) => void>(), vi.fn<(name: string) => void>()),
    })
    rerender(grabbed(false, "none"))
    await committed()
    await expect(async () => {
      rerender(grabbed(false, "grabbing"))
      await committed()
    }).rejects.toThrow(
      /compose\/Extra is left out of withComponentProviders\(GrabbedView\)'s withComponentProviders' list for its props now, and withComponentProviders\(GrabbingView\) reads it outright: one provided for some props alone is read with optionalService\(Extra\)/u,
    )
  })
})

// A presence change makes nothing again (optionalService returns an atom of an optional
// stand-in): a binding whose classes read the service optionally keeps its instance, its state
// and every class it keeps (keepAlive) as the service is left out and listed again.
describe("a component service left out where a binding below read it", () => {
  it("is let go and made anew, the binding and the classes it keeps following it, made again for none", async () => {
    const built = vi.fn<(name: string) => void>()
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(mooded(true), { wrapper: rootTelling(built, closed) })
    click()
    click()
    expect(screen.getByText("mood with extra felt 2")).toBeInTheDocument()
    // Calm picked: kept, as the binding keeps each class it picks.
    rerender(mooded(true, true))
    await committed()
    click()
    expect(screen.getByText("mood with extra felt 1")).toBeInTheDocument()
    // Left out: the calm mood follows it; Extra let go, nothing else.
    rerender(mooded(false, true))
    await committed()
    expect(screen.getByText("mood without extra felt 1")).toBeInTheDocument()
    await lettingGo()
    expect(sorted(closed)).toStrictEqual(["extra"])
    // Watchful picked back: as it was left, its count kept, seeing no extra.
    rerender(mooded(false))
    await committed()
    expect(screen.getByText("mood without extra felt 2")).toBeInTheDocument()
    // Listed again: Extra made anew, the moods following it.
    rerender(mooded(true))
    await committed()
    expect(screen.getByText("mood with extra felt 2")).toBeInTheDocument()
    expect(sorted(built)).toStrictEqual(["base", "calm", "extra", "extra", "watchful"])
    rerender(<p>none</p>)
    await lettingGo()
    expect(sorted(closed)).toStrictEqual(sorted(built))
  })
})

// A function form's list empty for some props has its join all the same: what is drawn after it
// hangs under the join whatever its list holds, so filling it moves nothing.
describe("a step's list empty for some props", () => {
  it("moves nothing after it as it fills, what reads its service optionally following it", async () => {
    const built = vi.fn<(name: string) => void>()
    const { rerender } = render(emptied(false), {
      wrapper: rootTelling(built, vi.fn<(name: string) => void>()),
    })
    click()
    expect(screen.getByText("tally 1 without extra")).toBeInTheDocument()
    rerender(emptied(true))
    await committed()
    expect(screen.getByText("tally 1 with extra")).toBeInTheDocument()
    rerender(emptied(false))
    await committed()
    expect(screen.getByText("tally 1 without extra")).toBeInTheDocument()
    expect(built.mock.calls.flat().filter((name) => name === "tally")).toHaveLength(1)
  })
})

/** A later step reading Extra outright, refused by type: a service of its own composition's. */
class Clutcher extends Service<Clutcher>()(
  "compose/Clutcher",
  //
  Effect.map(Extra, () => ({ clutched: true })),
) {}

/** Nothing drawn: what the types refuse below. */
function RefusedView(): JSX.Element {
  return <p>refused</p>
}

// A later step reading one its list leaves out for some props, outright.
export const Clutching = pipe(
  RefusedView,
  withComponentProviders((_, props: ExtraProps) => (props.extra ? [Base, Extra] : [Base])),
  // @ts-expect-error -- Clutcher reads Extra, which this composition's list leaves out for some props: read it with optionalService(Extra)
  withComponentProviders(Clutcher),
)

// includeIf is withRootProviders' alone: a component service is listed or not.
export const ComponentIncludeIf = pipe(
  RefusedView,
  withComponentProviders(({ configure }, props: ExtraProps) => [
    Base,
    // @ts-expect-error -- includeIf is no component service's option: list it in some lists alone
    configure(Extra, { includeIf: props.extra }),
  ]),
)

/** Shared services, declared in withRootProviders. */
class Clock extends Service<Clock>()(
  "compose/Clock",
  //
  Effect.succeed({ now: 0 }),
) {}
class Ledger extends Service<Ledger>()(
  "compose/Ledger",
  //
  Effect.succeed({ entries: 0 }),
) {}

// withRootProviders' lists of different shapes: refused, whatever the condition.
export const RootShapes = pipe(
  RefusedView,
  // @ts-expect-error -- Ledger is declared in some of the lists this withRootProviders returns alone
  withRootProviders((_, props: ExtraProps) => (props.extra ? [Clock, Ledger] : [Clock])),
)

// A ternary of one shape in withRootProviders: taken.
export const RootSameShape = pipe(
  RefusedView,
  withRootProviders((_, props: ExtraProps) => (props.extra ? [Clock, Ledger] : [Ledger, Clock])),
)

describe("the types", () => {
  it("read a service in some lists alone as optional: read with optionalService alone", () => {
    expectTypeOf(optionalService(Extra)).toEqualTypeOf<
      Effect.Effect<Atom.Atom<Option.Option<Context.Service.Shape<typeof Extra>>>>
    >()
    expect(readsAsTyped).toBeInstanceOf(Function)
  })

  it("refuse a view reading one its composition's list leaves out for some props", () => {
    expect(refusedAsTyped).toBeInstanceOf(Function)
  })
})

/** The view's hook's types, read where no view calls it: one provided always, its shape. */
const readsAsTyped = (listed: typeof Listed.useService): void => {
  expectTypeOf(listed(Base)).toEqualTypeOf<{ base: string }>()
}

/** The view's hook's refusal, read where no view calls it. */
const refusedAsTyped = (listed: typeof Listed.useService): void => {
  // @ts-expect-error -- Extra is left out of withComponentProviders' list for some props: read it in a component service of its own with optionalService(Extra)
  listed(Extra)
}

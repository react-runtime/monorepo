import { act, cleanup, render as renderPlain, screen, waitFor } from "@testing-library/react"
import { userEvent } from "@testing-library/user-event"
import { Context, Effect, Layer, pipe, Stream, SubscriptionRef } from "effect"
import { observable, type IObservableValue } from "mobx"
import { observer } from "mobx-react-lite"
import {
  lazy,
  memo,
  StrictMode,
  Suspense,
  useReducer,
  type ComponentProps,
  type ComponentType,
  type FunctionComponent,
  type ReactElement,
} from "react"
import { connect, Provider } from "react-redux"
import { legacy_createStore as createStore, type Store } from "redux"
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest"
import { Provide, TestRoot } from "#/modules/testing"
import { propsRef } from "#/modules/tree"
import { NodeContext, withProps, withComponentProviders } from "./withComponentProviders.tsx"
import { Service } from "./Service.ts"

/** Strings in order of their UTF-16 code units (`toSorted`'s own order, said). */
const byCodeUnits = (a: string, b: string): number => Number(a > b) - Number(a < b)

/** `ui` drawn under a test's root, as every composed component is. */
const render = (ui: ReactElement) => renderPlain(ui, { wrapper: TestRoot })

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Where the scopes below tell they closed: a test's recorder, provided above them. */
class Closings extends Context.Service<Closings, { readonly closed: (label: string) => void }>()(
  "@react-runtime/core/compose/withComponentProviders.test/Closings",
) {}

/** A title, as a component's caller hands it: what the services below read of their component. */
interface Titled {
  readonly title: string
}

/** A branch's name, made from its component's title, telling Closings when it goes. */
class BranchService extends Service<BranchService>()(
  "compose/BranchService",
  //
  Effect.gen(function* () {
    const { closed } = yield* Closings
    const { title } = yield* SubscriptionRef.get(yield* propsRef<Titled>())
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closed(`branch ${title}`)
      }),
    )
    return { name: title }
  }),
) {}

/** A leaf's label, built over its branch's name, which it hands on, telling Closings when it goes. */
class LeafService extends Service<LeafService>()(
  "compose/LeafService",
  //
  Effect.gen(function* () {
    const { name } = yield* BranchService
    const { closed } = yield* Closings
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closed(`leaf of ${name}`)
      }),
    )
    return { label: `leaf of ${name}`, branch: name }
  }),
) {}

/** A title's name, made from its component's title as it is first drawn. */
class TitleService extends Service<TitleService>()(
  "compose/TitleService",
  //
  Effect.map(Effect.flatMap(propsRef<Titled>(), SubscriptionRef.get), ({ title }) => ({
    name: title,
  })),
) {}

/** Where the service below tells the titles it saw: a test's recorder, provided above it. */
class Seen extends Context.Service<Seen, { readonly saw: (title: string) => void }>()(
  "@react-runtime/core/compose/withComponentProviders.test/Seen",
) {}

/** An instance following its component's title (propsRef), telling Seen each one it sees. */
class FollowService extends Service<FollowService>()(
  "compose/FollowService",
  //
  Effect.gen(function* () {
    const { saw } = yield* Seen
    const props = yield* propsRef<Titled>()
    yield* Effect.forkScoped(
      Stream.runForEach(SubscriptionRef.changes(props), ({ title }) =>
        Effect.sync(() => {
          saw(title)
        }),
      ),
    )
    return { id: crypto.randomUUID() }
  }),
) {}

/** A count, made once an instance. */
class CountService extends Service<CountService>()(
  "compose/CountService",
  //
  Effect.sync(() => ({ count: 2 })),
) {}

/** A count doubled, built over the count of the provider before it in its chain. */
class DoubleService extends Service<DoubleService>()(
  "compose/DoubleService",
  //
  Effect.gen(function* () {
    const { count } = yield* CountService
    return { doubled: count * 2 }
  }),
) {}

/** A label of the title and both counts, built over the three providers before it. */
class LabelService extends Service<LabelService>()(
  "compose/LabelService",
  //
  Effect.gen(function* () {
    const { name } = yield* TitleService
    const { count } = yield* CountService
    const { doubled } = yield* DoubleService
    return { label: `${name}:${String(count + doubled)}` }
  }),
) {}

/** A title's name again, built over the title above it. */
class EchoService extends Service<EchoService>()(
  "compose/EchoService",
  //
  Effect.gen(function* () {
    const { name } = yield* TitleService
    return { echo: name }
  }),
) {}

/** A leaf: its own label, and its branch's name, which its service is built over. */
const Leaf = pipe(LeafView, withComponentProviders(LeafService))

/** A branch with a leaf, its instance outliving it five seconds. */
const Branch = pipe(
  BranchView,
  withComponentProviders(({ configure }) => configure(BranchService, { disposeAfter: 5000 })),
)

// Each view reads what its providers make with its composition's hook: its arguments are its
// caller's props.
function LeafView() {
  const { label, branch } = Leaf.useService(LeafService)
  return <li>{`${branch}: ${label}`}</li>
}

function BranchView() {
  const { name } = Branch.useService(BranchService)
  return (
    <ul aria-label={name}>
      <Leaf />
    </ul>
  )
}

/** A title's name, its life logged when its caller's title is "loud". */
const Logged = pipe(
  LoggedView,
  withComponentProviders(({ configure }, props: Titled) =>
    configure(TitleService, { debug: props.title === "loud" }),
  ),
)

function LoggedView() {
  const { name } = Logged.useService(TitleService)
  return <p>{name}</p>
}

/** One instance following its caller's title, its id shown. */
const Followed = pipe(FollowedView, withComponentProviders(FollowService))

function FollowedView() {
  return <p>{Followed.useService(FollowService).id}</p>
}

/** A title's name, its instance kept on new props. */
const Steady = pipe(SteadyView, withComponentProviders(TitleService))

function SteadyView() {
  const { name } = Steady.useService(TitleService)
  return <p>{name}</p>
}

describe(withComponentProviders, () => {
  it("gives each instance its own atoms, a child's built over its parent's, let go after it goes", () => {
    vi.useFakeTimers()
    const closed = vi.fn<(label: string) => void>()
    const closings = Layer.succeed(Closings, { closed })
    const { rerender } = render(
      <StrictMode>
        <Provide layer={closings}>
          <Branch title="left" />
          <Branch title="right" />
        </Provide>
      </StrictMode>,
    )
    expect(screen.getAllByRole("listitem").map((leaf) => leaf.textContent)).toStrictEqual([
      "left: leaf of left",
      "right: leaf of right",
    ])
    // The branches go, the provider of Closings above them stays (closing it would close them).
    rerender(
      <StrictMode>
        <Provide layer={closings}>{null}</Provide>
      </StrictMode>,
    )
    // StrictMode's second draw makes no second instance. The leaves outlive their components a
    // second, the default; the branches, configured, five.
    const closedSoFar = (): ReadonlyArray<string> =>
      closed.mock.calls.map(([label]) => label).toSorted(byCodeUnits)
    vi.advanceTimersByTime(1500)
    expect(closedSoFar()).toStrictEqual(["leaf of left", "leaf of right"])
    vi.advanceTimersByTime(4500)
    expect(closedSoFar()).toStrictEqual([
      "branch left",
      "branch right",
      "leaf of left",
      "leaf of right",
    ])
  })

  it("takes its options from the caller's props, as the instance is made, and logs its life on debug", () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {
      // Its lines are read off the mock, not printed.
    })
    render(
      <>
        <Logged title="loud" />
        <Logged title="quiet" />
      </>,
    )
    const lines = debug.mock.calls.map(([line]) => String(line))
    expect(lines.filter((line) => line.endsWith(": made"))).toHaveLength(1)
    expect(lines.some((line) => line.includes("(in scope-tree-root)"))).toBe(true)
    // The declaration's props are its caller's: required of it.
    expectTypeOf<ComponentProps<typeof Logged>>().toHaveProperty("title").toEqualTypeOf<string>()
  })

  it("keeps its instance on new props, which reach it through propsRef", async () => {
    const saw = vi.fn<(title: string) => void>()
    const page = (title: string) => (
      <Provide layer={Layer.succeed(Seen, { saw })}>
        <Followed title={title} />
      </Provide>
    )
    const { rerender } = render(page("one"))
    const id = screen.getByRole("paragraph").textContent
    // Its first value, once the fiber following its ref has started.
    await waitFor(() => {
      expect(saw).toHaveBeenCalledWith("one")
    })
    rerender(page("two"))
    await waitFor(() => {
      expect(saw.mock.calls.map(([title]) => title)).toStrictEqual(["one", "two"])
    })
    // Drawn again with the same props: nothing written, so nothing new seen.
    rerender(page("two"))
    await new Promise((resolve) => {
      setTimeout(resolve, 50)
    })
    expect(saw.mock.calls.map(([title]) => title)).toStrictEqual(["one", "two"])
    expect(screen.getByRole("paragraph")).toHaveTextContent(id)
    expectTypeOf<ComponentProps<typeof Followed>>().toHaveProperty("title").toEqualTypeOf<string>()
  })

  it("keeps its instance on new props", () => {
    const { rerender } = render(<Steady title="one" />)
    rerender(<Steady title="two" />)
    expect(screen.getByRole("paragraph")).toHaveTextContent("one")
  })
})

/**
 * Its title and count, then the count doubled, then a label of all three, each step's instances
 * built under the step's before it: Double's layer requires the count, Label's all three.
 */
const Counted = pipe(
  CountedView,
  withComponentProviders(TitleService, CountService),
  withComponentProviders(DoubleService),
  withComponentProviders(LabelService),
)

function CountedView() {
  const title = Counted.useService(TitleService)
  const count = Counted.useService(CountService)
  const double = Counted.useService(DoubleService)
  const label = Counted.useService(LabelService)
  return <p>{`${title.name} ${String(count.count + double.doubled)} ${label.label}`}</p>
}

/**
 * A title, and an echo of it built over it in the step after (one step's services read none of
 * each other, Service.test.tsx's refusals).
 */
const Echoed = pipe(
  EchoedView,
  withComponentProviders(TitleService),
  withComponentProviders(EchoService),
)

function EchoedView() {
  const title = Echoed.useService(TitleService)
  const echo = Echoed.useService(EchoService)
  return <p>{`${title.name} ${echo.echo}`}</p>
}

describe("a chain of steps", () => {
  it("runs its steps in the order written, each built over the services before it", () => {
    render(<Counted title="t" />)
    // Double's layer requires the count of the step before it; the last step's, all three.
    expect(screen.getByRole("paragraph")).toHaveTextContent("t 6 t:6")
    // The caller gives the first step's layer its title, and nothing the steps provide.
    expectTypeOf<ComponentProps<typeof Counted>>().toExtend<{ readonly title: string }>()
    expectTypeOf<{ readonly title: string }>().toExtend<ComponentProps<typeof Counted>>()
  })

  it("builds a later step's provider over an earlier step's", () => {
    render(<Echoed title="one" />)
    expect(screen.getByRole("paragraph")).toHaveTextContent("one one")
  })
})

/** A title's own instance, made from its caller's title whatever is above it. */
const OwnTitled = pipe(OwnTitledView, withComponentProviders(TitleService))

function OwnTitledView() {
  return <p>{`own ${OwnTitled.useService(TitleService).name}`}</p>
}

/** An echo of the title above it, its service finding the nearest instance in its make. */
const Found = pipe(FoundView, withComponentProviders(EchoService))

function FoundView() {
  return <p>{`found ${Found.useService(EchoService).echo}`}</p>
}

/** A title's instance, made from its caller's title, with a Found and an OwnTitled below it. */
const Titled = pipe(TitledOwnView, withComponentProviders(TitleService))

/** A Found and an OwnTitled drawn under a title's instance, the latter handed a title of its own. */
function TitledOwnView() {
  // Its own services read first: its frame is read, so the compositions below are nested modules.
  const title = Titled.useService(TitleService)
  return (
    <section aria-label={title.name}>
      <Found />
      <OwnTitled title="inner" />
    </section>
  )
}

describe("nested compositions", () => {
  it("a service's make finds the nearest instance above, withComponentProviders makes the component its own", () => {
    render(<Titled title="above" />)
    expect(screen.getByText("found above")).toBeDefined()
    expect(screen.getByText("own inner")).toBeDefined()
    // A provider's layer props are its caller's to give; a service built over another needs none.
    expectTypeOf<ComponentProps<typeof Titled>>().toHaveProperty("title").toEqualTypeOf<string>()
    expectTypeOf<ComponentProps<typeof Found>>().not.toHaveProperty("title")
  })
})

/** A provider: its hook hands its instance. */
const Single = pipe(SingleView, withComponentProviders(TitleService))

function SingleView() {
  const title = Single.useService(TitleService)
  return <p>{`single ${title.name}`}</p>
}

/**
 * Three providers, one configured: its hook hands each by its tag. The count a step of its own, as
 * the double reads it and one step's services read none of each other.
 */
const Several = pipe(
  SeveralView,
  withComponentProviders(CountService),
  withComponentProviders(({ configure }) => [
    configure(TitleService, { disposeAfter: 500 }),
    DoubleService,
  ]),
)

function SeveralView() {
  const count = Several.useService(CountService)
  const title = Several.useService(TitleService)
  const double = Several.useService(DoubleService)
  return <p>{`several ${String(count.count)} ${title.name} ${String(double.doubled)}`}</p>
}

/** Single, memoized. */
const MemoSingle = memo(Single)

/** A leaf's props read outside any leaf. */
function Outside() {
  // react-runtime-lint-disable-next-line react-runtime/view-reads-own-services -- read on purpose: the run time's refusal outside an instance is what this pins
  const { label } = Leaf.useService(LeafService)
  return <p>{label}</p>
}

describe("a composition's hook", () => {
  it("hands each of its providers' instances by its tag", () => {
    expectTypeOf(Single.useService<typeof TitleService>).returns.toEqualTypeOf<{ name: string }>()
    expectTypeOf(Several.useService<typeof CountService>).returns.toEqualTypeOf<{ count: number }>()
    expectTypeOf(Echoed.useService<typeof EchoService>).returns.toEqualTypeOf<{ echo: string }>()
    // One the composition does not declare is refused.
    expectTypeOf<typeof CountService>().not.toExtend<Parameters<typeof Single.useService>[0]>()
    // The configured title's layer props are the caller's to give, as the others' are.
    expectTypeOf<ComponentProps<typeof Several>>().toHaveProperty("title").toEqualTypeOf<string>()
    const { rerender } = render(
      <>
        <Single title="one" />
        <Several title="first" />
      </>,
    )
    expect(screen.getByText("single one")).toBeDefined()
    expect(screen.getByText("several 2 first 4")).toBeDefined()
    // Each keeps its instance, made from the title it was first drawn with.
    rerender(
      <>
        <Single title="two" />
        <Several title="second" />
      </>,
    )
    expect(screen.getByText("single one")).toBeDefined()
    expect(screen.getByText("several 2 first 4")).toBeDefined()
  })

  it("reads through React.memo, and the function form's one service", () => {
    expectTypeOf(Logged.useService<typeof TitleService>).returns.toEqualTypeOf<{ name: string }>()
    expectTypeOf(Branch.useService<typeof BranchService>).returns.toEqualTypeOf<{
      name: string
    }>()
    render(<MemoSingle title="t" />)
    expect(screen.getByText("single t")).toBeDefined()
  })

  it("reads the services of the nearest instance of its component, and refuses outside one", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => render(<Outside />)).toThrow(
      /withComponentProviders\(LeafView\)'s services are read outside it/u,
    )
  })
})

/** A higher-order component of one's own: its component in a section, a closure showing nothing. */
const framed = <P extends object>(Inner: ComponentType<P>): FunctionComponent<P> =>
  function Framed(props: P) {
    return (
      <section>
        <Inner {...props} />
      </section>
    )
  }

// In each composition below, a higher-order component sits between two provider steps, the
// second's service built over the first's (EchoService over TitleService): the parts meet in one
// frame, the steps applied in the order written, or the echo's build would find no title. Each
// part is named, and the view reads each part's instances by that part's own hook (X.useService):
// the component between hides the first part's providers from the outer's type.

/** A second step after a first, across React.memo. */
const MemoizedInner = pipe(MemoizedView, withComponentProviders(TitleService))
const Memoized = pipe(
  MemoizedInner,
  (component) => memo(component),
  withComponentProviders(EchoService),
)

function MemoizedView() {
  const { name } = MemoizedInner.useService(TitleService)
  return <p>{`${name} ${Memoized.useService(EchoService).echo}!`}</p>
}

/** A second step after a first, across a closure of one's own. */
const ClosedInner = pipe(ClosedView, withComponentProviders(TitleService))
const Closed = pipe(ClosedInner, framed, withComponentProviders(EchoService))

function ClosedView() {
  const { name } = ClosedInner.useService(TitleService)
  return <p>{`${name} ${Closed.useService(EchoService).echo}!`}</p>
}

/** A second step after a first, across mobx's observer. */
const ObservedInner = pipe(ObservedView, withComponentProviders(TitleService))
const Observed = pipe(
  ObservedInner,
  (component) => observer(component),
  withComponentProviders(EchoService),
)

function ObservedView() {
  const { name } = ObservedInner.useService(TitleService)
  return <p>{`${name} ${Observed.useService(EchoService).echo}!`}</p>
}

/** The redux state of the stores below, and its one action. */
interface Counter {
  readonly count: number
}

const START: Counter = { count: 1 }

const counter = (state: Counter | undefined, action: { readonly type: string }): Counter => {
  const now = state ?? START
  return action.type === "add" ? { count: now.count + 1 } : now
}

/** The count a higher-order component between the steps hands the frame, read off its props. */
const countOf = (props: object): string => {
  const value: unknown = Reflect.get(props, "count")
  return typeof value === "number" ? String(value) : "?"
}

/** What connect hands the views below. */
interface Connected {
  readonly count: number
}

/** A second step after a first, across react-redux's connect, reading what connect hands on. */
const ConnectedInner = pipe(ConnectedView, withComponentProviders(TitleService))
const Connected = pipe(
  ConnectedInner,
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- react-redux's connect, deprecated for its hooks, is a third-party higher-order component this tests
  (component) => connect((state: Counter) => ({ count: state.count }))(component),
  withComponentProviders(EchoService),
)

function ConnectedView({ count }: Connected) {
  const { name } = ConnectedInner.useService(TitleService)
  const { echo } = Connected.useService(EchoService)
  // connect's count as it is handed.
  return <p>{`${name} ${echo}!${countOf({ count })} ${String(count)}`}</p>
}

/** Where the service below tells it was built: a test's recorder, provided above it. */
class Builds extends Context.Service<Builds, { readonly built: (label: string) => void }>()(
  "@react-runtime/core/compose/withComponentProviders.test/Builds",
) {}

/** A base number, telling Builds each time an instance of it is built. */
class BaseService extends Service<BaseService>()(
  "compose/BaseService",
  //
  Effect.gen(function* () {
    const { built } = yield* Builds
    built("base")
    return { base: 10 }
  }),
) {}

/** `children` drawn under a redux store and a Builds recorder. */
const drawn = (
  store: Store<Counter>,
  built: (label: string) => void,
  children: React.ReactNode,
) => (
  <Provider store={store}>
    <Provide layer={Layer.succeed(Builds, { built })}>{children}</Provide>
  </Provider>
)

/** What the arrangements' callers hand their views: a mobx box the view reads itself. */
interface Shown {
  readonly shown: IObservableValue<string>
}

/**
 * observer on the view, connect between the steps, memo after them: memo called on the
 * composition keeps its props, and what they carry, in its NamedExoticComponent.
 */
const ArrangedInner = pipe(
  ArrangedView,
  (component) => observer(component),
  withComponentProviders(TitleService),
)

const ArrangedOuter = pipe(
  ArrangedInner,
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- react-redux's connect, deprecated for its hooks, is a third-party higher-order component this tests
  (component) => connect((state: Counter) => ({ count: state.count }))(component),
  withComponentProviders(BaseService),
)

const Arranged = memo(ArrangedOuter)

function ArrangedView({ shown, count }: Shown & Connected) {
  const { name } = ArrangedInner.useService(TitleService)
  const total = count + ArrangedOuter.useService(BaseService).base
  return <p>{`${name} ${String(total)} ${shown.get()}`}</p>
}

/** observer on the view, memo and connect both between the steps. */
const WrappedInner = pipe(
  WrappedView,
  (component) => observer(component),
  withComponentProviders(TitleService),
)

const Wrapped = pipe(
  WrappedInner,
  (component) => memo(component),
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- react-redux's connect, deprecated for its hooks, is a third-party higher-order component this tests
  (component) => connect((state: Counter) => ({ count: state.count }))(component),
  withComponentProviders(BaseService),
)

function WrappedView({ shown, count }: Shown & Connected) {
  const { name } = WrappedInner.useService(TitleService)
  const total = count + Wrapped.useService(BaseService).base
  return <p>{`${name} ${String(total)} ${shown.get()}`}</p>
}

/** A plain higher-order component of one's own: its component in an article. */
const boxed = <P extends object>(Inner: ComponentType<P>): FunctionComponent<P> =>
  function Boxed(props: P) {
    return (
      <article>
        <Inner {...props} />
      </article>
    )
  }

/** A plain higher-order component of one's own with state: a count, a button adding one. */
const counting = <P extends { readonly count: number }>(
  Inner: ComponentType<P>,
): FunctionComponent<Omit<P, "count">> =>
  function Counting(props: Omit<P, "count">) {
    const [count, add] = useReducer((now: number) => now + 1, 1)
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the caller's props and the count are P, which TypeScript does not see through Omit
    const all = { ...props, count } as unknown as P
    return (
      <>
        <button
          type="button"
          onClick={add}
        >
          add
        </button>
        <Inner {...all} />
      </>
    )
  }

/**
 * A plain higher-order component of one's own showing its component or hiding it, a click
 * switching, each showing with a title of its own over the props it passes on (the token with
 * them): shown again, the part takes the gone one's place in the frame its owner keeps.
 */
const switching = (Inner: ComponentType<{ readonly title: string }>): ComponentType<object> =>
  function Switching(props: object) {
    const [switches, next] = useReducer((n: number) => n + 1, 0)
    return (
      <>
        <button
          type="button"
          onClick={next}
        >
          switch
        </button>
        {switches % 2 === 0 ? (
          <Inner
            {...props}
            title={`showing ${String(switches / 2)}`}
          />
        ) : null}
      </>
    )
  }

/** A part following its title (FollowService) behind a switching component, a step after it. */
const SwitchedInner = pipe(SwitchedView, withComponentProviders(FollowService))
const Switched = pipe(SwitchedInner, switching, withComponentProviders(CountService))

function SwitchedView() {
  return <p>{SwitchedInner.useService(FollowService).id}</p>
}

/** A plain higher-order component of one's own that drops its props: its own title alone. */
const dropping = (Inner: ComponentType<{ readonly title: string }>): ComponentType<object> =>
  function Dropping() {
    return <Inner title="inner" />
  }

/**
 * Plain higher-order components before the first step, between the steps and after the last: the
 * one after, typed over its component's props, keeps what the steps provide in its type.
 */
const AroundFirst = pipe(AroundView, framed, withComponentProviders(TitleService))
const AroundInner = pipe(AroundFirst, boxed, withComponentProviders(EchoService))
const Around = framed(AroundInner)

function AroundView() {
  const { name } = AroundFirst.useService(TitleService)
  return <p>{`${name} ${AroundInner.useService(EchoService).echo}!`}</p>
}

/** Two plain higher-order components stacked between the steps. */
const StackedInner = pipe(StackedView, withComponentProviders(TitleService))
const Stacked = pipe(StackedInner, framed, boxed, withComponentProviders(EchoService))

function StackedView() {
  const { name } = StackedInner.useService(TitleService)
  return <p>{`${name} ${Stacked.useService(EchoService).echo}!`}</p>
}

/** What counting hands the view below. */
interface Counts {
  readonly count: number
}

/** A plain higher-order component with state between the steps, its count in the frame's props. */
const Counted2Inner = pipe(Counted2View, withComponentProviders(TitleService))
const Counted2 = pipe(Counted2Inner, counting, withComponentProviders(BaseService))

function Counted2View({ count }: Counts) {
  const { name } = Counted2Inner.useService(TitleService)
  const total = count + Counted2.useService(BaseService).base
  // Its count as it is handed.
  return <p>{`${name} ${String(total)} ${countOf({ count })}`}</p>
}

/**
 * A plain higher-order component that drops its props between the steps: no token passes, so the
 * part behind it is a composition of its own, below the outer one, its view reading its own.
 */
const DroppedInner = pipe(DroppedView, withComponentProviders(TitleService))
const Dropped = pipe(DroppedInner, dropping, withComponentProviders(CountService))

function DroppedView() {
  return <p>{DroppedInner.useService(TitleService).name}</p>
}

/** The same, its view reading the outer composition's hook: upstream of it, refused. */
const DroppedReachingInner = pipe(DroppedReachingView, withComponentProviders(TitleService))
const DroppedReaching = pipe(DroppedReachingInner, dropping, withComponentProviders(CountService))

function DroppedReachingView() {
  return <p>{String(DroppedReaching.useService(CountService).count)}</p>
}

/** A part of a composition, telling Builds each time an instance of it is built. */
class PartService extends Service<PartService>()(
  "compose/PartService",
  //
  Effect.gen(function* () {
    const { built } = yield* Builds
    built("part")
    return { part: "part" }
  }),
) {}

/** The whole around the part, telling Builds each time an instance of it is built. */
class WholeService extends Service<WholeService>()(
  "compose/WholeService",
  //
  Effect.gen(function* () {
    const { built } = yield* Builds
    built("whole")
    return { whole: "whole" }
  }),
) {}

/** A nested module's service, built over both instances above it, found through the scope tree. */
class ReachService extends Service<ReachService>()(
  "compose/ReachService",
  //
  Effect.gen(function* () {
    const { part } = yield* PartService
    const { whole } = yield* WholeService
    return { reached: `${part} ${whole}` }
  }),
) {}

/** A nested module reaching both instances above it, through its own service. */
const Reach = pipe(ReachView, withComponentProviders(ReachService))

function ReachView() {
  return <i>{` reached ${Reach.useService(ReachService).reached}`}</i>
}

/** A plain higher-order component drawing its component without its props, as the one above. */
const droppingAll = (Inner: ComponentType): ComponentType<object> =>
  function DroppingAll() {
    return <Inner />
  }

/** The part, named before the component keeping no type of it, its hook read by its view. */
const DroppedPartInner = pipe(DroppedPartView, withComponentProviders(PartService))
const DroppedPart = pipe(DroppedPartInner, droppingAll, withComponentProviders(WholeService))

function DroppedPartView() {
  return (
    <p>
      {DroppedPartInner.useService(PartService).part}
      <Reach />
    </p>
  )
}

/** What the part below shows until it loads. */
const LOADING = <b>loading</b>

/** A plain higher-order component drawing its component once it loads, a fallback until. */
const suspended = (Inner: ComponentType): ComponentType<object> => {
  // It loads on the next task, as a module would.
  const Loaded = lazy(
    async () =>
      new Promise<{ readonly default: ComponentType }>((resolve) => {
        setTimeout(() => {
          resolve({ default: Inner })
        }, 0)
      }),
  )
  return function Suspended(props: object) {
    return (
      <Suspense fallback={LOADING}>
        <Loaded {...props} />
      </Suspense>
    )
  }
}

// The whole not eager (a component's services are eager unless configured otherwise): made
// at the frame's first read, after the part has loaded and joined, so the part's instance is made
// first and the whole's over it, each once. Eager, the whole would be made as the composition
// mounts, the part still loading, and made again over the part once it joins.
const LazyInner = pipe(LazyPartView, withComponentProviders(PartService))
const LazyPart = pipe(
  LazyInner,
  suspended,
  withComponentProviders(({ configure }) => configure(WholeService, { eager: false })),
)

function LazyPartView() {
  return (
    <p>
      {LazyInner.useService(PartService).part}
      <Reach />
    </p>
  )
}

/** A plain higher-order component drawing its component twice, each copy its own `which`. */
const twice = (Inner: ComponentType<{ readonly which: string }>): ComponentType<object> =>
  function Twice(props: object) {
    const [round, again] = useReducer((now: number) => now + 1, 0)
    return (
      <>
        <button
          type="button"
          onClick={again}
        >
          again
        </button>
        <Inner
          {...props}
          which={`1.${String(round)}`}
        />
        <Inner
          {...props}
          which={`2.${String(round)}`}
        />
      </>
    )
  }

const TwicePart = pipe(TwicePartView, withProps<TwiceProps>(), withComponentProviders(PartService))
const TwiceWhole = pipe(TwicePart, twice, withComponentProviders(WholeService))

interface TwiceProps {
  readonly which: string
}

function TwicePartView({ which }: TwiceProps) {
  const { part } = TwicePart.useService(PartService)
  return (
    <p>
      {`${which} ${part}`}
      <Reach />
    </p>
  )
}

/** Whether `value` is an object, as a fiber is. */
const isFiber = (value: unknown): value is object => typeof value === "object" && value !== null

/** `fiber` and every fiber below it and after it, as React's tools walk them. */
const fibersFrom = (fiber: unknown): ReadonlyArray<object> =>
  isFiber(fiber)
    ? [
        fiber,
        ...fibersFrom(Reflect.get(fiber, "child")),
        ...fibersFrom(Reflect.get(fiber, "sibling")),
      ]
    : []

/** The ScopeNode providers drawn in `container`, read off React's fiber tree as its tools read it. */
const scopeProviders = (container: HTMLElement): number => {
  const key = Object.keys(container).find((name) => name.startsWith("__reactContainer"))
  const root: unknown = key === undefined ? undefined : Reflect.get(container, key)
  const fiberRoot: unknown = isFiber(root) ? Reflect.get(root, "stateNode") : undefined
  const current: unknown = isFiber(fiberRoot) ? Reflect.get(fiberRoot, "current") : undefined
  return fibersFrom(current).filter((fiber) => Reflect.get(fiber, "type") === NodeContext).length
}

/**
 * The ScopeNode providers drawn in `container` around a view of `View` alone: a copy's, which
 * draws its own (a member draws its view in its frame's).
 */
const partProviders = (container: HTMLElement, View: object): number => {
  const key = Object.keys(container).find((name) => name.startsWith("__reactContainer"))
  const root: unknown = key === undefined ? undefined : Reflect.get(container, key)
  const fiberRoot: unknown = isFiber(root) ? Reflect.get(root, "stateNode") : undefined
  const current: unknown = isFiber(fiberRoot) ? Reflect.get(fiberRoot, "current") : undefined
  return fibersFrom(current).filter((fiber) => {
    const child: unknown = Reflect.get(fiber, "child")
    return (
      Reflect.get(fiber, "type") === NodeContext &&
      isFiber(child) &&
      Reflect.get(child, "type") === View
    )
  }).length
}

describe("a higher-order component between provider steps", () => {
  it("memo: the steps in the order written, in the one frame", () => {
    render(<Memoized title="t" />)
    expect(screen.getByRole("paragraph")).toHaveTextContent("t t!")
  })

  it("a closure of one's own, showing nothing: the same", () => {
    render(<Closed title="t" />)
    expect(screen.getByRole("paragraph")).toHaveTextContent("t t!")
  })

  it("mobx's observer: the same", () => {
    render(<Observed title="t" />)
    expect(screen.getByRole("paragraph")).toHaveTextContent("t t!")
  })

  it("react-redux's connect: the same, its props reaching the frame and the view, and updates", () => {
    const store = createStore(counter)
    render(drawn(store, vi.fn<(label: string) => void>(), <Connected title="t" />))
    expect(screen.getByRole("paragraph")).toHaveTextContent("t t!1 1")
    act(() => {
      store.dispatch({ type: "add" })
    })
    expect(screen.getByRole("paragraph")).toHaveTextContent("t t!2 2")
  })
})

describe("arrangements of memo, mobx's observer and react-redux's connect", () => {
  it("observer on the view, connect between the steps, memo after them: redux and mobx updates", () => {
    const built = vi.fn<(label: string) => void>()
    const store = createStore(counter)
    const shown = observable.box("first")
    render(
      drawn(
        store,
        built,
        <Arranged
          title="t"
          shown={shown}
        />,
      ),
    )
    expect(screen.getByRole("paragraph")).toHaveTextContent("t 11 first")
    act(() => {
      store.dispatch({ type: "add" })
    })
    expect(screen.getByRole("paragraph")).toHaveTextContent("t 12 first")
    act(() => {
      shown.set("second")
    })
    expect(screen.getByRole("paragraph")).toHaveTextContent("t 12 second")
    // Neither update built the service again.
    expect(built).toHaveBeenCalledExactlyOnceWith("base")
  })

  it("observer on the view, memo and connect both between the steps: redux and mobx updates", () => {
    const built = vi.fn<(label: string) => void>()
    const store = createStore(counter)
    const shown = observable.box("first")
    render(
      drawn(
        store,
        built,
        <Wrapped
          title="t"
          shown={shown}
        />,
      ),
    )
    expect(screen.getByRole("paragraph")).toHaveTextContent("t 11 first")
    act(() => {
      store.dispatch({ type: "add" })
    })
    expect(screen.getByRole("paragraph")).toHaveTextContent("t 12 first")
    act(() => {
      shown.set("second")
    })
    expect(screen.getByRole("paragraph")).toHaveTextContent("t 12 second")
    expect(built).toHaveBeenCalledExactlyOnceWith("base")
  })
})

describe("plain higher-order components of one's own", () => {
  it("hand the frame's instances the props of a part taking a gone part's place", async () => {
    const saw = vi.fn<(title: string) => void>()
    render(
      <Provide layer={Layer.succeed(Seen, { saw })}>
        <Switched />
      </Provide>,
    )
    await waitFor(() => {
      expect(saw).toHaveBeenCalledWith("showing 0")
    })
    const id = screen.getByRole("paragraph").textContent
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "switch" }))
    await user.click(screen.getByRole("button", { name: "switch" }))
    await waitFor(() => {
      expect(saw.mock.calls.map(([title]) => title)).toStrictEqual(["showing 0", "showing 1"])
    })
    // The same instance, followed by the props of the part shown again.
    expect(screen.getByRole("paragraph")).toHaveTextContent(id)
  })

  it("before the first step, between the steps and after the last: the steps in written order", () => {
    render(<Around title="t" />)
    expect(screen.getByRole("paragraph")).toHaveTextContent("t t!")
  })

  it("two stacked between the steps: the same", () => {
    render(<Stacked title="t" />)
    expect(screen.getByRole("paragraph")).toHaveTextContent("t t!")
  })

  it("one with state between the steps: its count reaches the frame and updates, nothing built again", async () => {
    const user = userEvent.setup()
    const built = vi.fn<(label: string) => void>()
    render(
      <Provide layer={Layer.succeed(Builds, { built })}>
        <Counted2 title="t" />
      </Provide>,
    )
    expect(screen.getByRole("paragraph")).toHaveTextContent("t 11 1")
    await user.click(screen.getByRole("button", { name: "add" }))
    expect(screen.getByRole("paragraph")).toHaveTextContent("t 12 2")
    expect(built).toHaveBeenCalledExactlyOnceWith("base")
  })

  it("one dropping its props: the part behind it a composition of its own, below the outer one", () => {
    const { container } = render(<Dropped />)
    // No token passed: the part behind it is a descendant, its frame below the outer's, its title
    // made from the props the dropping component handed it.
    expect(screen.getByRole("paragraph")).toHaveTextContent("inner")
    expect(scopeProviders(container)).toBe(2)
  })

  it("one dropping its props: the outer composition's hook refused in the part's view, naming why", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => render(<DroppedReaching />)).toThrow(
      /withComponentProviders\(Dropping\)'s services are read in the view of a composition drawn inside it: .*A part behind a component between withComponentProviders\(Dropping\)'s steps/u,
    )
    vi.restoreAllMocks()
  })
})

describe("one provider a composition, every instance built once and reached below", () => {
  it("a part a component dropping its props draws", () => {
    const built = vi.fn<(label: string) => void>()
    const { container } = render(
      <Provide layer={Layer.succeed(Builds, { built })}>
        <DroppedPart />
      </Provide>,
    )
    expect(screen.getByRole("paragraph")).toHaveTextContent("part reached part whole")
    // The test's Provide, the whole's, the part's (handed no token, a composition of its own below
    // the whole's) and the nested module's.
    expect(scopeProviders(container)).toBe(4)
    // The part's instance under the whole's, the nested module's reaching both.
    expect(built.mock.calls).toStrictEqual([["whole"], ["part"]])
  })

  it("a part that loads later, behind a fallback", async () => {
    const built = vi.fn<(label: string) => void>()
    const { container } = render(
      <Provide layer={Layer.succeed(Builds, { built })}>
        <LazyPart />
      </Provide>,
    )
    await expect(screen.findByText(/reached/u)).resolves.toHaveTextContent("reached part whole")
    expect(screen.getByRole("paragraph")).toHaveTextContent("part reached part whole")
    // The part joins the whole's frame. React may throw its first render away (the lazy part's
    // retry restarted, as a loaded machine's slower renders are): its retry is then a copy standing
    // in for it, the frame's part all the same, drawn with a provider of its own (Frames' commit).
    const own = partProviders(container, LazyPartView)
    expect(own).toBeLessThanOrEqual(1)
    expect(scopeProviders(container) - own).toBe(3)
    expect(built.mock.calls).toStrictEqual([["part"], ["whole"]])
  })

  it("a part drawn twice: one instance for both, each copy its own props, through re-renders", async () => {
    const user = userEvent.setup()
    const built = vi.fn<(label: string) => void>()
    const { container } = render(
      <StrictMode>
        <Provide layer={Layer.succeed(Builds, { built })}>
          <TwiceWhole />
        </Provide>
      </StrictMode>,
    )
    const shown = (): ReadonlyArray<string> =>
      screen.getAllByRole("paragraph").map((paragraph) => paragraph.textContent)
    expect(shown()).toStrictEqual(["1.0 part reached part whole", "2.0 part reached part whole"])
    await user.click(screen.getByRole("button", { name: "again" }))
    expect(shown()).toStrictEqual(["1.1 part reached part whole", "2.1 part reached part whole"])
    // The test's Provide, the composition's, the second copy's (for its props alone) and the two
    // nested modules'.
    expect(scopeProviders(container)).toBe(5)
    expect(built.mock.calls).toStrictEqual([["part"], ["whole"]])
  })
})

/**
 * A composition providing a service alone: its view and a plain component below it read its
 * instance with its own hook, and a nested module below it reaches it through its own service.
 */
const Solo = pipe(SoloView, withComponentProviders(TitleService))

function SoloView({ title }: Titled) {
  // Its own instance read first: its frame is read, so the module below is one of its own.
  const { name } = Solo.useService(TitleService)
  return (
    <p>
      {`${title} ${name}`}
      <TitleShown />
      <Echoing />
    </p>
  )
}

/** A plain component below it, reaching its instance. */
function TitleShown() {
  // react-runtime-lint-disable-next-line react-runtime/view-reads-own-services -- read on purpose: a plain component's read of the composition it is drawn in, which the run time takes, is what this pins
  const { name } = Solo.useService(TitleService)
  return <i>{` shown ${name}`}</i>
}

/** A nested module: its own instance, built over its ancestor's in its make. */
const Echoing = pipe(EchoingView, withComponentProviders(EchoService))

function EchoingView() {
  return <b>{` echoing ${Echoing.useService(EchoService).echo}`}</b>
}

/** A composition drawing a nested module that reads it through its hook: refused. */
const SoloReaching = pipe(SoloReachingView, withComponentProviders(TitleService))

function SoloReachingView({ title }: Titled) {
  const { name } = SoloReaching.useService(TitleService)
  return (
    <p>
      {`${title} ${name}`}
      <Reaching />
    </p>
  )
}

/** A nested module reading its ancestor's instance in its view, through the ancestor's hook. */
const Reaching = pipe(ReachingView, withComponentProviders(CountService))

function ReachingView() {
  // react-runtime-lint-disable-next-line react-runtime/view-reads-own-services -- read on purpose: the run time's refusal is what this pins
  return <b>{SoloReaching.useService(TitleService).name}</b>
}

describe("a composition's useService", () => {
  it("reads its composition's own instance, from its view and a plain component below it", () => {
    const { container } = render(<Solo title="T" />)
    expect(screen.getByRole("paragraph")).toHaveTextContent("T T shown T echoing T")
    // The composition's and the nested module's: the view's read closed its frame first.
    expect(scopeProviders(container)).toBe(2)
    // A service the composition does not provide is refused by type.
    const useRefused = () =>
      // react-runtime-lint-disable-next-line react-runtime/view-reads-own-services -- never called: the type's refusal is what this pins
      // @ts-expect-error -- Solo provides no CountService
      Solo.useService(CountService)
    expect(useRefused).toBeTypeOf("function")
  })

  it("refuses a read outside its composition, and a descendant's view reading it, naming each", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => render(<TitleShown />)).toThrow(
      /withComponentProviders\(SoloView\)'s services are read outside it: by a component no instance of it draws/u,
    )
    expect(() => render(<SoloReaching title="T" />)).toThrow(
      /withComponentProviders\(SoloReachingView\)'s services are read in the view of a composition drawn inside it: a descendant reads them in its own service's make \(`yield\*`, read from above\) and hands its view what it needs/u,
    )
  })
})

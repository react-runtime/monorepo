/* eslint-disable react-runtime/composition-order -- the compositions here put a higher-order component between their steps and after them, the composition order refusing both */
import { act, cleanup, render, screen } from "@testing-library/react"
import { type Context, Effect, pipe } from "effect"
import { observer } from "mobx-react-lite"
import { lazy, memo, Suspense, type ComponentType, type FunctionComponent, type JSX } from "react"
import { connect, Provider } from "react-redux"
import { legacy_createStore as createStore } from "redux"
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest"
import { TestRoot } from "#/modules/testing"
import { Service } from "./Service.ts"
import { createServiceHook, withComponentProviders } from "./withComponentProviders.tsx"

// A composition's own hook, `X.useService`, across another higher-order component. Between the
// steps the composition is the last step's, so it carries the hook, typed with every step's
// services. After them it is the other component, which carries the hook where it copies its
// component's statics: react-redux's connect and hoist-non-react-statics' copy, in type and at run
// time; mobx's observer at run time alone (its type keeps no statics); React.memo, a closure and
// React.lazy neither (a type error, so never undefined unawares). A component of the module reading
// through createServiceHook<typeof X>() reads them in every case, its type read off X's props,
// which each of them keeps.

afterEach(cleanup)

class AService extends Service<AService>()(
  "compose/AService",
  //
  Effect.sync(() => ({ a: "a" })),
) {}

class BService extends Service<BService>()(
  "compose/BService",
  //
  Effect.sync(() => ({ b: "b" })),
) {}

/** What the view is handed: the composition it is drawn in, whose own hook it reads. */
interface Self {
  readonly self: object
}

/** A view reading A and B through the hook its composition carries, if it carries one. */
function SelfView({ self }: Self): JSX.Element {
  const hook: unknown = Reflect.get(self, "useService")
  if (typeof hook !== "function") return <p>no hook</p>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the hook as useService types it, read off whichever component carries it
  const read = hook as <S extends Context.Key<unknown, unknown>>(
    service: S,
  ) => Context.Service.Shape<S>
  return <p>{`${read(AService).a} ${read(BService).b}`}</p>
}

/** A closure of one's own, typed to keep its component's props. */
const closure = <P extends object>(Inner: ComponentType<P>): ComponentType<P> =>
  function Closure(props: P) {
    return <Inner {...props} />
  }

/** A closure copying its component's statics onto its own, as hoist-non-react-statics does. */
const hoisting = <C extends ComponentType<Self>>(Inner: C): C => {
  const Drawn: ComponentType<Self> = Inner
  function Hoisting(props: Self) {
    return <Drawn {...props} />
  }
  // Its component's statics copied onto it.
  return Object.assign(Hoisting, Inner)
}

/** mobx's observer, over a function component. */
const observed = <P extends object>(component: FunctionComponent<P>) => observer(component)

/** react-redux's connect, its count injected. */
// eslint-disable-next-line @typescript-eslint/no-deprecated -- react-redux's connect, deprecated for its hooks, is a third-party higher-order component this tests
const connected = connect((state: { readonly count: number }) => ({ count: state.count }))

/** React.lazy, its component here already. */
const lazied = <P extends object>(component: ComponentType<P>) =>
  // eslint-disable-next-line @typescript-eslint/require-await -- React.lazy takes a function returning a module's promise; the module is here already
  lazy(async () => ({ default: component }))

// Between the steps.
const MemoBetween = pipe(
  SelfView,
  withComponentProviders(AService),
  (c) => memo(c),
  withComponentProviders(BService),
)
const ClosureBetween = pipe(
  SelfView,
  withComponentProviders(AService),
  closure,
  withComponentProviders(BService),
)
const ObserverBetween = pipe(
  SelfView,
  withComponentProviders(AService),
  (c) => observed(c),
  withComponentProviders(BService),
)
const ConnectBetween = pipe(
  SelfView,
  withComponentProviders(AService),
  (c) => connected(c),
  withComponentProviders(BService),
)
const HoistingBetween = pipe(
  SelfView,
  withComponentProviders(AService),
  hoisting,
  withComponentProviders(BService),
)
const LazyBetween = pipe(
  SelfView,
  withComponentProviders(AService),
  (c) => lazied(c),
  withComponentProviders(BService),
)

// After the last step.
const MemoAfter = pipe(
  SelfView,
  withComponentProviders(AService),
  withComponentProviders(BService),
  (c) => memo(c),
)
const ClosureAfter = pipe(
  SelfView,
  withComponentProviders(AService),
  withComponentProviders(BService),
  closure,
)
const ObserverAfter = pipe(
  SelfView,
  withComponentProviders(AService),
  withComponentProviders(BService),
  (c) => observed(c),
)
const ConnectAfter = pipe(
  SelfView,
  withComponentProviders(AService),
  withComponentProviders(BService),
  (c) => connected(c),
)
const HoistingAfter = pipe(
  SelfView,
  withComponentProviders(AService),
  withComponentProviders(BService),
  hoisting,
)
const LazyAfter = pipe(
  SelfView,
  withComponentProviders(AService),
  withComponentProviders(BService),
  (c) => lazied(c),
)

/** A component dropping its props, typed honestly: what it returns takes none. */
const droppingHonestly = (Inner: ComponentType<object>): ComponentType<object> =>
  function DroppingHonestly() {
    return <Inner />
  }

/** The part before the drop, its view reading its own service. */
const SplitInner = pipe(SplitInnerView, withComponentProviders(AService))

/** B over the dropping component: the part behind it a composition of its own, below. */
const Split = pipe(SplitInner, droppingHonestly, withComponentProviders(BService))

function SplitInnerView(): JSX.Element {
  return <p>{SplitInner.useService(AService).a}</p>
}

/** The same, its part's view reading the outer composition's hook: upstream of it. */
const ReachingInner = pipe(ReachingInnerView, withComponentProviders(AService))
const Reaching = pipe(ReachingInner, droppingHonestly, withComponentProviders(BService))

function ReachingInnerView(): JSX.Element {
  return <p>{Reaching.useService(BService).b}</p>
}

/**
 * `draw` (a render) in an awaited act: React 19 reveals a boundary's content (a lazy part's) once
 * what it waited on settles only when its render began in an act scope still awaited.
 */
const inAct = async <T,>(draw: () => T): Promise<T> =>
  // eslint-disable-next-line @typescript-eslint/require-await -- an async act, which awaits what React schedules in its scope, is the point: draw itself awaits nothing
  act(async () => draw())

describe("a composition's own hook across another higher-order component", () => {
  it("is typed with every step's services between the steps, whatever is between them", () => {
    expectTypeOf(MemoBetween.useService<typeof AService>).returns.toEqualTypeOf<{
      a: string
    }>()
    expectTypeOf(MemoBetween.useService<typeof BService>).returns.toEqualTypeOf<{
      b: string
    }>()
    expectTypeOf(ClosureBetween.useService<typeof AService>).toBeFunction()
    expectTypeOf(ObserverBetween.useService<typeof AService>).toBeFunction()
    expectTypeOf(ConnectBetween.useService<typeof AService>).toBeFunction()
    expectTypeOf(HoistingBetween.useService<typeof AService>).toBeFunction()
    expectTypeOf(LazyBetween.useService<typeof AService>).toBeFunction()
  })

  it("is typed after the steps where the other component copies statics in its type alone", () => {
    expectTypeOf(ConnectAfter.useService<typeof AService>).toBeFunction()
    expectTypeOf(HoistingAfter.useService<typeof BService>).toBeFunction()
    expectTypeOf(MemoAfter).not.toHaveProperty("useService")
    expectTypeOf(ClosureAfter).not.toHaveProperty("useService")
    expectTypeOf(ObserverAfter).not.toHaveProperty("useService")
    expectTypeOf(LazyAfter).not.toHaveProperty("useService")
  })

  it("is typed through createServiceHook from X's props in every case", () => {
    expectTypeOf(createServiceHook<typeof MemoAfter>()<typeof AService>).toBeFunction()
    expectTypeOf(createServiceHook<typeof ClosureAfter>()<typeof BService>).toBeFunction()
    expectTypeOf(createServiceHook<typeof ObserverAfter>()<typeof AService>).toBeFunction()
    expectTypeOf(createServiceHook<typeof LazyAfter>()<typeof BService>).toBeFunction()
  })

  it.each([
    ["memo between", MemoBetween, "a b"],
    ["a closure between", ClosureBetween, "a b"],
    ["observer between", ObserverBetween, "a b"],
    ["connect between", ConnectBetween, "a b"],
    ["a hoisting closure between", HoistingBetween, "a b"],
    ["lazy between", LazyBetween, "a b"],
    ["memo after", MemoAfter, "no hook"],
    ["a closure after", ClosureAfter, "no hook"],
    ["observer after", ObserverAfter, "a b"],
    ["connect after", ConnectAfter, "a b"],
    ["a hoisting closure after", HoistingAfter, "a b"],
    ["lazy after", LazyAfter, "no hook"],
  ] as const)("is carried at run time, %s: %s", async (_name, Composed, shown) => {
    const store = createStore(
      (state: { readonly count: number } | undefined) => state ?? { count: 1 },
    )
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each composition takes its view's own props, Self, whatever wraps it
    const Drawn = Composed as unknown as ComponentType<Self>
    await inAct(() =>
      render(
        <Provider store={store}>
          <Suspense fallback={null}>
            <Drawn self={Composed} />
          </Suspense>
        </Provider>,
        { wrapper: TestRoot },
      ),
    )
    expect(screen.getByRole("paragraph")).toHaveTextContent(shown)
  })
})

// A component dropping its props between the steps, typed honestly: the types and the run time
// tell the same structure, two compositions, the part before the drop below the one after it. The
// view's own composition is the part's, whose hook gives what its frame provides; the outer one
// is upstream of it, typed apart and refused there at run time.
describe("a composition split by a component dropping its props, typed honestly", () => {
  it("types two compositions: the outer one's services alone, the part's its own", () => {
    expectTypeOf(Split.useService<typeof BService>).returns.toEqualTypeOf<{ b: string }>()
    // @ts-expect-error -- AService is the part's, no provider of the outer composition's type
    expectTypeOf(Split.useService<typeof AService>).toBeFunction()
    expectTypeOf(SplitInner.useService<typeof AService>).returns.toEqualTypeOf<{
      a: string
    }>()
  })

  it("reads the part's own services in its view, the outer one's refused there", () => {
    render(<Split />, { wrapper: TestRoot })
    expect(screen.getByRole("paragraph")).toHaveTextContent("a")
    // React reports the refusal on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => render(<Reaching />, { wrapper: TestRoot })).toThrow(
      /services are read in the view of a composition drawn inside it/u,
    )
    vi.restoreAllMocks()
  })
})

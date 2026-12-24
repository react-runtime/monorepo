import { act, cleanup, render, screen } from "@testing-library/react"
import { Context, Effect, Layer, pipe, type Scope, SubscriptionRef } from "effect"
import { observer } from "mobx-react-lite"
import {
  lazy,
  memo,
  StrictMode,
  Suspense,
  type ComponentType,
  type FunctionComponent,
  type JSX,
  type ReactNode,
} from "react"
import { connect, Provider } from "react-redux"
import { legacy_createStore as createStore, type Store } from "redux"
import { afterEach, describe, expect, it, vi } from "vitest"
import { testRootWith } from "#/modules/testing"
import { propsRef } from "#/modules/tree"
import {
  createServiceHook,
  NodeContext,
  withProps,
  withComponentProviders,
  withRootProviders,
} from "./withComponentProviders.tsx"
import { Service } from "./Service.ts"

// Every ordering of a composition's steps around another higher-order component: eight kinds of
// higher-order component, each in five places around withProps, a root provider and two
// providers, each of the second built over the first and the first over the root's; the steps
// written inline, or named once and reused by every arrangement; with React's StrictMode and
// without. Two instances are drawn side by side. Each ordering holds the same: the declared title
// handed to the view and followed by the service's propsRef, the services built in the order
// written, each over the one before, their tuple in that order, the composition's typed hook,
// each instance's services built once and its own, one root service for both, new props reaching
// both, and every instance's services let go after they go, the root's once both are.

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Past the time an instance outlives its component (1 s). */
const SETTLED = 2000

/** Where the services tell they were built and let go: a test's recorder, a root service. */
interface Log {
  /** `name` built: its count so far, the instance's number. */
  readonly built: (name: string) => number
  readonly closed: (name: string) => void
}

class Logs extends Context.Service<Logs, Log>()(
  "@react-runtime/core/compose/orderings.test/Logs",
) {}

/** A number for the instance, told to Logs when it is built and let go. */
const logged = (name: string): Effect.Effect<number, never, Logs | Scope.Scope> =>
  Effect.gen(function* () {
    const log = yield* Logs
    const n = log.built(name)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        log.closed(name)
      }),
    )
    return n
  })

/** The root service: one for the app, declared by the first instance drawn. */
class RootService extends Context.Service<RootService, { readonly n: number }>()(
  "@react-runtime/core/compose/orderings.test/RootService",
) {
  static readonly layer: Layer.Layer<RootService, never, Logs> = Layer.effect(
    RootService,
    Effect.map(logged("root"), (n) => ({ n })),
  )
}

/** The declared props, which FirstService follows through propsRef. */
interface Titled {
  readonly title: string
}

/** The first provider's service, built over the root's, following the caller's props. */
class FirstService extends Service<FirstService>()(
  "compose/FirstService",
  //
  Effect.gen(function* () {
    const root = yield* RootService
    const props = yield* propsRef<Titled>()
    const n = yield* logged("first")
    return { n, root: root.n, props }
  }),
) {}

/** The second provider's service, built over the first. */
class SecondService extends Service<SecondService>()(
  "compose/SecondService",
  //
  Effect.gen(function* () {
    const first = yield* FirstService
    const n = yield* logged("second")
    return { n, first: first.n }
  }),
) {}

/** The form FirstService is declared in: listed, in a tuple, or by the function form's configure. */
type Form = "listed" | "tuple" | "function"

/** FirstService's step in `form`. */
const firstStep = (form: Form) => {
  if (form === "listed") return withComponentProviders(FirstService)
  if (form === "tuple") return withComponentProviders([FirstService])
  return withComponentProviders(({ configure }) => configure(FirstService, { disposeAfter: 1000 }))
}

/** The steps in order, FirstService's in `form`: made anew for each arrangement written inline. */
const stepsOf = (form: Form) =>
  [
    withProps<Titled>(),
    withRootProviders(RootService),
    firstStep(form),
    withComponentProviders(SecondService),
  ] as const

/** The steps written once in each form, reused by every arrangement that names them. */
const NAMED: Readonly<Record<Form, ReturnType<typeof stepsOf>>> = {
  listed: stepsOf("listed"),
  tuple: stepsOf("tuple"),
  function: stepsOf("function"),
}

/** An arrangement's steps in order, for its view's typed hook alone (exported, never drawn). */
export const Reference = pipe(
  OrderedView,
  withProps<Titled>(),
  withRootProviders(RootService),
  withComponentProviders(FirstService),
  withComponentProviders(SecondService),
)

/** The services of the composition the view is drawn in, by their tags. */
const useOrderedService = createServiceHook<typeof Reference>()

/** The view of every arrangement: what it is handed and reads, one line. */
function OrderedView({ title }: { readonly title?: string }): JSX.Element {
  // Its component services by their tags (the shared RootService reaches it through FirstService).
  const first = useOrderedService(FirstService)
  const second = useOrderedService(SecondService)
  // Shown "undefined" where a component dropping its props left the composition none.
  const followed = Effect.runSync(SubscriptionRef.get(first.props)).title
  return (
    <p>{`title=${String(title)} followed=${followed} first=${String(first.n)} first.root=${String(first.root)} second=${String(second.n)} second.first=${String(second.first)} hook=${String(second.n)}`}</p>
  )
}

/** What the view shows, read back. */
interface Shown {
  readonly title: string
  readonly followed: string
  readonly first: string
  readonly firstRoot: string
  readonly second: string
  readonly secondFirst: string
  readonly hook: string
}

/** The lines the views show, read back. */
const shown = (): ReadonlyArray<Shown> =>
  screen.getAllByRole("paragraph").map((line) => {
    const fields = new Map(
      line.textContent.split(" ").map((field) => {
        const [key = "", value = ""] = field.split("=", 2)
        return [key, value] as const
      }),
    )
    const field = (key: string) => fields.get(key) ?? "missing"
    return {
      title: field("title"),
      followed: field("followed"),
      first: field("first"),
      firstRoot: field("first.root"),
      second: field("second"),
      secondFirst: field("second.first"),
      hook: field("hook"),
    }
  })

/** react-redux's store: a count connect hands on. */
interface Count {
  readonly count: number
}
const counted = (state: Count | undefined): Count => state ?? { count: 1 }

/** A higher-order component of each kind, keeping or not its component's props. */
type Hoc = (component: ComponentType<object>) => ComponentType<object>

const KINDS = {
  memo: (component) => memo(component),
  closure: (Inner) =>
    function Closure(props: object) {
      return <Inner {...props} />
    },
  observer: (component) =>
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- observer takes function components, which every component here is
    observer(component as FunctionComponent<object>),
  connect: (component) =>
    // oxlint-disable-next-line @typescript-eslint/no-deprecated -- react-redux's connect, deprecated for its hooks, is a third-party higher-order component this tests
    connect((state: Count) => ({ count: state.count }))(component),
  hoisting: (Inner) => {
    function Hoisting(props: object) {
      return <Inner {...props} />
    }
    // Its component's statics copied onto its own, as hoist-non-react-statics does.
    return Object.assign(Hoisting, Inner)
  },
  dropping: (Inner) =>
    function Dropping() {
      return <Inner />
    },
  twice: (Inner) =>
    function Twice(props: object) {
      return (
        <>
          <Inner {...props} />
          <Inner {...props} />
        </>
      )
    },
  // oxlint-disable-next-line @typescript-eslint/require-await -- React.lazy takes a function returning a module's promise; the module is here already
  lazy: (Inner) => lazy(async () => ({ default: Inner })),
} satisfies Readonly<Record<string, Hoc>>

type Kind = keyof typeof KINDS

/** Every kind, in KINDS' order. */
const KIND_NAMES: ReadonlyArray<Kind> = [
  "memo",
  "closure",
  "observer",
  "connect",
  "hoisting",
  "dropping",
  "twice",
  "lazy",
]

/** Where the higher-order component goes: before the step of that number (1-4), or after them (5). */
type Place = 1 | 2 | 3 | 4 | 5

/** The arrangement: the view, then the steps with `kind` before step `place`. */
const arranged = (
  kind: Kind | undefined,
  place: Place,
  named: boolean,
  form: Form,
): ComponentType<Titled> => {
  const steps: ReadonlyArray<unknown> = named ? NAMED[form] : stepsOf(form)
  const hoc: ReadonlyArray<unknown> = kind === undefined ? [] : [KINDS[kind]]
  const functions = [...steps.slice(0, place - 1), ...hoc, ...steps.slice(place - 1)]
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each function handed what the one before made, as pipe hands it; drawn, the arrangement takes Titled
  return functions.reduce<unknown>(
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- as above
    (component, next) => (next as (c: unknown) => unknown)(component),
    OrderedView,
  ) as ComponentType<Titled>
}

/** The boundary's fallback, while a lazy part loads. */
const WAITING = <i>waiting</i>

/** `Arranged` twice, side by side, under the store and a boundary, in StrictMode or not. */
const page = (
  Arranged: ComponentType<Titled>,
  store: Store<Count>,
  title: string | undefined,
  strict: boolean,
) => {
  const drawn = (
    <Provider store={store}>
      <Suspense fallback={WAITING}>
        {title === undefined ? null : (
          <>
            <Arranged title={title} />
            <Arranged title={title} />
          </>
        )}
      </Suspense>
    </Provider>
  )
  return strict ? <StrictMode>{drawn}</StrictMode> : drawn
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

/** The scope providers drawn in `container`, read off React's fiber tree. */
const scopeProviders = (container: HTMLElement): number => {
  const key = Object.keys(container).find((name) => name.startsWith("__reactContainer"))
  const root: unknown = key === undefined ? undefined : Reflect.get(container, key)
  const fiberRoot: unknown = isFiber(root) ? Reflect.get(root, "stateNode") : undefined
  const current: unknown = isFiber(fiberRoot) ? Reflect.get(fiberRoot, "current") : undefined
  return fibersFrom(current).filter((fiber) => Reflect.get(fiber, "type") === NodeContext).length
}

/** A recorder of builds and closings, and the Log over it. */
const recorder = () => {
  const built = vi.fn<(name: string) => void>()
  const closed = vi.fn<(name: string) => void>()
  const times = (calls: typeof built, name: string) =>
    calls.mock.calls.filter(([called]) => called === name).length
  const log: Log = {
    built: (name) => {
      built(name)
      return times(built, name)
    },
    closed,
  }
  return {
    log,
    builds: (name: string) => times(built, name),
    closings: (name: string) => times(closed, name),
  }
}

/** Every arrangement: no higher-order component, then each kind in each place. */
const ARRANGEMENTS: ReadonlyArray<{ readonly kind: Kind | undefined; readonly place: Place }> = [
  { kind: undefined, place: 1 },
  ...KIND_NAMES.flatMap((kind) => ([1, 2, 3, 4, 5] as const).map((place) => ({ kind, place }))),
]

/** What each arrangement is drawn with: the steps inline or named, StrictMode or not. */
const WAYS = [
  { named: false, strict: false },
  { named: false, strict: true },
  { named: true, strict: false },
  { named: true, strict: true },
] as const

/** Each form FirstService is declared in. */
const FORMS: ReadonlyArray<Form> = ["listed", "tuple", "function"]

/**
 * What an arrangement shows, by its kind and place:
 * - `lines`: the views drawn, twice each where a component draws its part twice;
 * - `instances`: each drawn instance its own services; a component drawing the whole composition
 *   twice (after the last step) draws two instances, as drawing `<X />` twice does;
 * - `providers`: one a composition drawn, and one more for each copy of a part a component between
 *   the steps draws twice (the copy provides its own id for its caller's props);
 * - `titled`: a component after the last step dropping its props leaves the composition none;
 * - `viewTitled`: a component dropping its props anywhere leaves the view none, its caller's
 *   props handed to it by the part drawing it;
 * - `split`: a component between the steps dropping its props draws the part before it with no
 *   token, which makes that part a composition of its own, below the steps after the drop (it
 *   becomes a real descendant in the component tree):
 *   a service after the drop yielding a component service before it finds none (FirstService
 *   for SecondService), nor a shared one the part before it declares (RootService for
 *   FirstService): the steps after the drop are a composition that declares none (a build sees
 *   only the shared services its own component declares). The composition order refuses the
 *   component there.
 */
const expected = (kind: Kind | undefined, place: Place) => {
  const twice = kind === "twice"
  const instances = twice && place === 5 ? 4 : 2
  return {
    lines: twice ? 4 : 2,
    instances,
    providers: twice && (place === 3 || place === 4) ? 4 : instances,
    titled: !(kind === "dropping" && place === 5),
    viewTitled: kind !== "dropping",
    split: kind === "dropping" && (place === 3 || place === 4),
  }
}

/**
 * `draw` (a render) in an awaited act: React 19 reveals a boundary's content (a lazy part's) once
 * what it waited on settles only when its render began in an act scope still awaited.
 */
const inAct = async <T,>(draw: () => T): Promise<T> => act(async () => draw()) // oxlint-disable-line @typescript-eslint/require-await -- an async act is the point (above)

/** The title a line shows: `given`, or none where a component dropped the caller's props. */
const titleOf = (titled: boolean, given: string): string => (titled ? given : "undefined")

/** One arrangement drawn in one way: what every ordering holds. */
interface Case {
  readonly kind: Kind | undefined
  readonly place: Place
  readonly named: boolean
  readonly strict: boolean
  readonly form: Form
}

/** Every arrangement, drawn every way, in every form. */
const CASES: ReadonlyArray<Case> = ARRANGEMENTS.flatMap((arrangement) =>
  WAYS.flatMap((way) => FORMS.map((form) => ({ ...arrangement, ...way, form }))),
)

/** An arrangement drawn twice side by side, its title changed, then gone. */
const drawsInOrder = async ({ kind, place, named, strict, form }: Case): Promise<void> => {
  vi.useFakeTimers()
  const { lines: drawn, instances, providers, titled, viewTitled } = expected(kind, place)
  const { log, builds, closings } = recorder()
  const wrapper = testRootWith(Layer.succeed(Logs, log))
  const store = createStore(counted)
  const Arranged = arranged(kind, place, named, form)
  const { container, rerender } = await inAct(() =>
    render(page(Arranged, store, "first", strict), { wrapper }),
  )
  const lines = shown()
  expect(lines).toHaveLength(drawn)
  lines.forEach((line) => {
    expect(line.title).toBe(titleOf(viewTitled, "first"))
    expect(line.followed).toBe(titleOf(titled, "first"))
    expect(line.firstRoot).toBe("1")
    expect(line.secondFirst).toBe(line.first)
    expect(line.hook).toBe(line.second)
  })
  // Each instance its own, its copies sharing it; one root service for all.
  const firsts = new Set(lines.map((line) => line.first))
  expect(firsts.size).toBe(instances)
  expect(builds("root")).toBe(1)
  expect(builds("first")).toBe(instances)
  expect(builds("second")).toBe(instances)
  expect(scopeProviders(container)).toBe(providers)
  // Each change in an act of its own, the time after it in another: React applies a change made
  // inside an async act once it ends, after the time it advanced.
  rerender(page(Arranged, store, "second", strict))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  shown().forEach((line) => {
    expect(line.title).toBe(titleOf(viewTitled, "second"))
    expect(line.followed).toBe(titleOf(titled, "second"))
  })
  expect(builds("first")).toBe(instances)
  rerender(page(Arranged, store, undefined, strict))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SETTLED)
  })
  expect(closings("first")).toBe(instances)
  expect(closings("second")).toBe(instances)
  // The root service too: held by the instances providing it, freed once the last is let go.
  expect(closings("root")).toBe(1)
}

describe.each(CASES.filter((one) => !expected(one.kind, one.place).split))(
  "$kind before step $place, $form, named $named, strict $strict",
  (one) => {
    // oxlint-disable-next-line vitest/expect-expect -- older than the rule
    it("reads its props and services in the order written, builds each instance once, and lets them go", async () => {
      await drawsInOrder(one)
    })
  },
)

describe.each(CASES.filter((one) => expected(one.kind, one.place).split && one.place === 4))(
  "$kind before step $place, $form, named $named, strict $strict",
  ({ kind, place, named, strict, form }) => {
    it("makes the part before the drop a composition of its own below: a service after it finds no component service before it", async () => {
      // React reports the build's failure on the console as well as throwing it.
      vi.spyOn(console, "error").mockReturnValue(undefined)
      const { log } = recorder()
      const wrapper = testRootWith(Layer.succeed(Logs, log))
      const Arranged = arranged(kind, place, named, form)
      await expect(
        inAct(() => render(page(Arranged, createStore(counted), "first", strict), { wrapper })),
      ).rejects.toThrow(
        "reads @react-runtime/core/compose/FirstService, which nothing it is built over provides",
      )
    })
  },
)

describe.each(CASES.filter((one) => expected(one.kind, one.place).split && one.place === 3))(
  "$kind before step $place, $form, named $named, strict $strict",
  ({ kind, place, named, strict, form }) => {
    it("makes the part before the drop a composition of its own below, whose shared service the steps after it, declaring none, do not find", async () => {
      // React reports the build's failure on the console as well as throwing it.
      vi.spyOn(console, "error").mockReturnValue(undefined)
      const { log, builds } = recorder()
      const wrapper = testRootWith(Layer.succeed(Logs, log))
      const Arranged = arranged(kind, place, named, form)
      // RootService, shared, is declared by the part before the drop, which reads none of it, so
      // never built (each shared service as it is first read); FirstService, after it in a
      // composition declaring no shared service,
      // finds none.
      await expect(
        inAct(() => render(page(Arranged, createStore(counted), "first", strict), { wrapper })),
      ).rejects.toThrow(
        "reads @react-runtime/core/compose/orderings.test/RootService, which nothing it is built over provides",
      )
      expect(builds("root")).toBe(0)
      expect(builds("first")).toBe(0)
    })
  },
)

/** A service a composition attaches for its descendants. */
class ParentService extends Service<ParentService>()(
  "compose/ParentService",
  //
  Effect.map(logged("parent"), (n) => ({ n })),
) {}

/** A nested module's service, built over the parent's. */
class ChildService extends Service<ChildService>()(
  "compose/ChildService",
  //
  Effect.gen(function* () {
    const parent = yield* ParentService
    const n = yield* logged("child")
    return { n, parent: parent.n }
  }),
) {}

/** The parent, its view reading nothing: it attaches ParentService for its descendants alone. */
const Attaching = pipe(AttachingView, withComponentProviders(ParentService))

function AttachingView({
  title,
  children,
}: {
  readonly title?: string
  readonly children?: ReactNode
}): JSX.Element {
  return <section aria-label={title}>{children}</section>
}

/** The parent, its view reading its service. */
const Reading = pipe(ReadingView, withComponentProviders(ParentService))

function ReadingView({
  title,
  children,
}: {
  readonly title?: string
  readonly children?: ReactNode
}): JSX.Element {
  return (
    <section
      aria-label={title}
      title={`parent ${String(Reading.useService(ParentService).n)}`}
    >
      {children}
    </section>
  )
}

/** A nested module, reading its own service and its caller's props. */
const Nested = pipe(NestedView, withComponentProviders(ChildService))

function NestedView({ label }: { readonly label?: string }): JSX.Element {
  const child = Nested.useService(ChildService)
  return <p>{`child=${String(child.n)} parent=${String(child.parent)} ${String(label)}`}</p>
}

/** A nested module reading its service late, behind a lazy part: both drawn before any read. */
const Late = pipe(LateView, withComponentProviders(ChildService))

/** Late's services, read by the part drawn in its view. */
const useLateService = createServiceHook<typeof Late>()

function LateReader(): JSX.Element {
  const child = useLateService(ChildService)
  return <p>{`child=${String(child.n)} parent=${String(child.parent)}`}</p>
}

// oxlint-disable-next-line @typescript-eslint/require-await -- React.lazy takes a function returning a module's promise; the module is here already
const LazyReader = lazy(async () => ({ default: LateReader }))

function LateView(): JSX.Element {
  return (
    <Suspense fallback={WAITING}>
      <LazyReader />
    </Suspense>
  )
}

describe("nested modules, two side by side", () => {
  it("under a parent whose view reads its service: each its own instance over the parent's", () => {
    const { log, builds } = recorder()
    render(
      <Reading title="shop">
        <Nested label="first" />
        <Nested label="second" />
      </Reading>,
      { wrapper: testRootWith(Layer.succeed(Logs, log)) },
    )
    expect(screen.getAllByRole("paragraph").map((line) => line.textContent)).toStrictEqual([
      "child=1 parent=1 first",
      "child=2 parent=1 second",
    ])
    expect(builds("child")).toBe(2)
  })

  // A nested module drawn before anything read the parent's frame does not join it as one of its
  // parts: handed no token, each is a descendant (the README's attach pattern).
  it("under a parent whose view reads nothing: each its own instance over the parent's, its own props alone", () => {
    const { log, builds } = recorder()
    render(
      <Attaching title="shop">
        <Nested label="first" />
        <Nested label="second" />
      </Attaching>,
      { wrapper: testRootWith(Layer.succeed(Logs, log)) },
    )
    expect(screen.getAllByRole("paragraph").map((line) => line.textContent)).toStrictEqual([
      "child=1 parent=1 first",
      "child=2 parent=1 second",
    ])
    expect(builds("parent")).toBe(1)
    expect(builds("child")).toBe(2)
  })

  // Two drawn before anything read (here behind a lazy part) are not one instance: neither joins
  // the parent's frame, as a part or as a copy of one.
  it("under a parent whose view reads nothing, reading late: each its own instance", async () => {
    const { log, builds } = recorder()
    await inAct(() =>
      render(
        <Attaching>
          <Late />
          <Late />
        </Attaching>,
        { wrapper: testRootWith(Layer.succeed(Logs, log)) },
      ),
    )
    expect(screen.getAllByRole("paragraph").map((line) => line.textContent)).toStrictEqual([
      "child=1 parent=1",
      "child=2 parent=1",
    ])
    expect(builds("child")).toBe(2)
  })
})

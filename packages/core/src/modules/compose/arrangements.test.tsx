/* eslint-disable react-runtime/composition-order -- these tests draw higher-order components in every place around withProps, the composition order refusing all but the first */
import { act, cleanup, render, screen } from "@testing-library/react"
import { Context, Effect, Layer, pipe } from "effect"
import { observable } from "mobx"
import { observer } from "mobx-react-lite"
import type { ComponentType, FunctionComponent } from "react"
import { connect, Provider } from "react-redux"
import { legacy_createStore as createStore, type Store } from "redux"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Provide, TestRoot } from "#/modules/testing"
import { Service } from "./Service.ts"
import { createServiceHook, withProps, withComponentProviders } from "./withComponentProviders.tsx"

afterEach(cleanup)

/** Where the service below tells it was built: a test's recorder. */
class Builds extends Context.Service<Builds, { readonly built: () => void }>()(
  "@react-runtime/core/compose/arrangements.test/Builds",
) {}

/** A base number, telling Builds each time it is built. */
class Base extends Service<Base>()(
  "compose/Base",
  //
  Effect.gen(function* () {
    const { built } = yield* Builds
    built()
    return { base: 10 }
  }),
) {}

/** The first step's service, built over Base. */
class Above extends Service<Above>()(
  "compose/Above",
  //
  Effect.gen(function* () {
    const { base } = yield* Base
    return { above: base }
  }),
) {}

/** The second step's service, built over the first's. */
class Higher extends Service<Higher>()(
  "compose/Higher",
  //
  Effect.gen(function* () {
    const { above } = yield* Above
    return { higher: above }
  }),
) {}

/** What every composition below declares. */
interface Props {
  readonly title: string
}

/** The redux state below, and its one action. */
interface Count {
  readonly count: number
}
const counted = (state: Count | undefined, action: { readonly type: string }): Count => {
  const now = state ?? { count: 1 }
  return action.type === "add" ? { count: now.count + 1 } : now
}

/** What the view reads of mobx. */
const shade = observable.box("first")

/**
 * The steps every arrangement composes, in order: a reference composition for its hook's type alone
 * (exported, as nothing draws it).
 */
export const Reference = pipe(
  ArrangedView,
  withComponentProviders(Base),
  withComponentProviders(Above),
  withComponentProviders(Higher),
)

/** The arrangements' services, read in the nearest composition, the view's own. */
const useArrangedService = createServiceHook<typeof Reference>()

/** The view of every arrangement: the declared title, connect's count, mobx's shade, the services' base. */
function ArrangedView(handed: object) {
  const title: unknown = Reflect.get(handed, "title")
  const count: unknown = Reflect.get(handed, "count")
  const base = useArrangedService(Higher).higher
  return <p>{`${String(title)} ${String(count)} ${shade.get()} ${String(base)}`}</p>
}

/** A higher-order component keeping its component's props. */
type Hoc = <P extends object>(component: ComponentType<P>) => ComponentType<P>

const HOCS: Readonly<Record<"observer" | "connect" | "plain", Hoc>> = {
  observer: <P extends object>(component: ComponentType<P>): ComponentType<P> =>
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- observer takes function components, which every component here is
    observer(component as FunctionComponent<P>),
  connect: <P extends object>(component: ComponentType<P>): ComponentType<P> =>
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- react-redux's connect, deprecated for its hooks, is a third-party higher-order component this tests; its result keeps the props it is handed and injects count
    connect((state: Count) => ({ count: state.count }))(
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- connect types the component it wraps by the props it injects, which it keeps
      component as ComponentType<object>,
    ),
  plain: <P extends object>(Inner: ComponentType<P>): ComponentType<P> =>
    function Framed(props: P) {
      return (
        <section>
          <Inner {...props} />
        </section>
      )
    },
}

/**
 * `hoc` at `place` around withProps, the provider and the two steps reading it: 1 on the view, 2
 * after withProps, 3 between the steps, 4 after them.
 */
const arranged = (hoc: Hoc, place: 1 | 2 | 3 | 4): ComponentType<Props> => {
  const provided = withComponentProviders(Base)
  const first = withComponentProviders(Above)
  const second = withComponentProviders(Higher)
  const declared = withProps<Props>()
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the arrangements out of order type as the composition order expects them not to; drawn, each takes Props
  const typed = (component: unknown) => component as ComponentType<Props>
  if (place === 1) return typed(pipe(ArrangedView, hoc, declared, provided, first, second))
  if (place === 2) return typed(pipe(ArrangedView, declared, hoc, provided, first, second))
  if (place === 3) return typed(pipe(ArrangedView, declared, provided, first, hoc, second))
  return typed(pipe(ArrangedView, declared, provided, first, second, hoc))
}

/** `Arranged` drawn under a redux store and a Builds recorder, titled `title`. */
const page = (
  Arranged: ComponentType<Props>,
  store: Store<Count>,
  built: () => void,
  title: string,
) => (
  <TestRoot>
    <Provider store={store}>
      <Provide layer={Layer.succeed(Builds, { built })}>
        <Arranged title={title} />
      </Provide>
    </Provider>
  </TestRoot>
)

describe.each([
  // The declared title everywhere; mobx tracked only with observer on the view (it tracks the
  // component it wraps): before withProps or right after it, withProps being a type alone;
  // connect's count wherever it is.
  {
    kind: "observer" as const,
    place: 1 as const,
    after: "second title second",
    count: "undefined",
  },
  {
    kind: "observer" as const,
    place: 2 as const,
    after: "second title second",
    count: "undefined",
  },
  { kind: "observer" as const, place: 3 as const, after: "second title first", count: "undefined" },
  { kind: "observer" as const, place: 4 as const, after: "second title first", count: "undefined" },
  { kind: "connect" as const, place: 1 as const, after: "second title first", count: "2" },
  { kind: "connect" as const, place: 2 as const, after: "second title first", count: "2" },
  { kind: "connect" as const, place: 3 as const, after: "second title first", count: "2" },
  { kind: "connect" as const, place: 4 as const, after: "second title first", count: "2" },
  { kind: "plain" as const, place: 1 as const, after: "second title first", count: "undefined" },
  { kind: "plain" as const, place: 2 as const, after: "second title first", count: "undefined" },
  { kind: "plain" as const, place: 3 as const, after: "second title first", count: "undefined" },
  { kind: "plain" as const, place: 4 as const, after: "second title first", count: "undefined" },
])("$kind at place $place", ({ kind, place, after, count }) => {
  it("hands the view its declared props, its service built once, and what reaches it of the rest", () => {
    shade.set("first")
    const store = createStore(counted)
    const built = vi.fn<() => void>()
    const Arranged = arranged(HOCS[kind], place)
    const { rerender } = render(page(Arranged, store, built, "first title"))
    rerender(page(Arranged, store, built, "second title"))
    act(() => {
      store.dispatch({ type: "add" })
    })
    act(() => {
      shade.set("second")
    })
    const [title, mobx] = after.split(" title ", 2)
    expect(screen.getByRole("paragraph")).toHaveTextContent(
      `${String(title)} title ${count} ${String(mobx)} 10`,
    )
    expect(built).toHaveBeenCalledExactlyOnceWith()
  })
})

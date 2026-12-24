/* eslint-disable react-runtime/composition-order -- these tests pin what breaking the order does, which the rule refuses in an app */
import { cleanup, render, screen } from "@testing-library/react"
import { Effect, pipe, SubscriptionRef } from "effect"
import { memo, type ComponentProps, type ComponentType } from "react"
import { afterEach, describe, expect, expectTypeOf, it } from "vitest"
import { TestRoot } from "#/modules/testing"
import { propsRef } from "#/modules/tree"
import { Service } from "./Service.ts"
import { withProps, withComponentProviders, createServiceHook } from "./withComponentProviders.tsx"

afterEach(cleanup)

/** A service of a number. */
class Counter extends Service<Counter>()(
  "compose/Counter",
  //
  Effect.sync(() => ({ n: 1 })),
) {}

/** A service built over Counter: what a provider step after it makes. */
class Doubled extends Service<Doubled>()(
  "compose/Doubled",
  //
  Effect.gen(function* () {
    const { n } = yield* Counter
    return { doubled: n * 2 }
  }),
) {}

/** What the compositions below declare. */
interface Props {
  readonly title: string
}

/** A higher-order component of one's own: its component in a section. */
const framed = <P extends object>(Inner: ComponentType<P>): ComponentType<P> =>
  function Framed(props: P) {
    return (
      <section>
        <Inner {...props} />
      </section>
    )
  }

/** What a view shows of the props React hands it: the title, and their keys. */
const shown = (handed: object): string =>
  `${String(Reflect.get(handed, "title"))} [${Object.keys(handed).join(",")}]`

/** withProps, then React.memo, then the step. */
function MemoView(handed: object) {
  return <p>{`memo ${shown(handed)}`}</p>
}
const Memoized = pipe(
  MemoView,
  withProps<Props>(),
  (component) => memo(component),
  withComponentProviders(Counter),
)

/** withProps, then a closure of one's own, then the step. */
function FramedView(handed: object) {
  return <p>{`framed ${shown(handed)}`}</p>
}
const Framed = pipe(FramedView, withProps<Props>(), framed, withComponentProviders(Counter))

/** A view for the steps refused below. */
function StepView() {
  return <p />
}

// withProps is a type alone (the view handed its caller's props): out of its place it changes
// nothing at run time, its types alone (the composition order refuses it there).
describe("withProps out of its place", () => {
  it("leaves the view handed its caller's props with a higher-order component between it and the steps", () => {
    render(
      <TestRoot>
        <Memoized title="t" />
        <Framed title="t" />
      </TestRoot>,
    )
    expect(screen.getByText("memo t [title,withComponentProviders.token]")).toBeDefined()
    expect(screen.getByText("framed t [title,withComponentProviders.token]")).toBeDefined()
  })

  it("is typed after a step as before the steps (the composition order refuses it)", () => {
    const stepped = pipe(StepView, withComponentProviders(Counter))
    const After = pipe(stepped, withProps<Props>())
    const Between = pipe(
      StepView,
      withComponentProviders(Counter),
      withProps<Props>(),
      // withProps after a step keeps no type of the providers before it: Doubled's read of Counter
      // is marked, as an ancestor's would be (the order refuses the arrangement anyway).
      withComponentProviders(Doubled),
    )
    expectTypeOf<ComponentProps<typeof After>>().toExtend<Props>()
    expectTypeOf<ComponentProps<typeof Between>>().toExtend<Props>()
    expect(<After title="t" />).toBeDefined()
    expect(<Between title="t" />).toBeDefined()
  })
})

/** A service made from a page, its layer's own prop. */
class Paged extends Service<Paged>()(
  "compose/Paged",
  //
  Effect.gen(function* () {
    const { page } = yield* SubscriptionRef.get(yield* propsRef<{ readonly page: string }>())
    return { page }
  }),
) {}

/** What the views below show of what React hands them and of their service. */
const pageShown = (paged: object, handed: object): string =>
  `${String(Reflect.get(handed, "page"))} ${String(Reflect.get(paged, "page"))} [${Object.keys(handed).join(",")}]`

/** A composition the order breaks, drawn with the props it takes: its type, which refuses the draw, set aside. */
const drawnAs = <P extends object>(component: unknown): ComponentType<P> =>
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- refused by type, drawn for what it does
  component as ComponentType<P>

/** The nearest composition's instance of Paged: these compositions' types the order breaks. */
// oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the package's hook reading the nearest composition, typed for Paged alone
const useNearestPaged = createServiceHook() as unknown as (service: typeof Paged) => object

/** A view reading its nearest frame's service, for compositions whose types the order breaks. */
function PageView(handed: object) {
  const paged = useNearestPaged(Paged)
  return <p>{`page ${pageShown(paged, handed)}`}</p>
}

const Last = drawnAs<{ readonly page: string }>(
  pipe(PageView, withComponentProviders(Paged), withProps<{ readonly page: string }>()),
)

const AfterMemo = drawnAs<{ readonly page: string }>(
  pipe(
    PageView,
    withComponentProviders(Paged),
    (component) => memo(component),
    withProps<{ readonly page: string }>(),
  ),
)

/** A composition whose view takes its props and draws Last inside its frame. */
function HostView({ title }: Props) {
  const counter = Host.useService(Counter)
  return (
    <div>
      <p>{`host ${title} ${String(counter.n)}`}</p>
      <Last page="inner" />
    </div>
  )
}
const Host = pipe(HostView, withComponentProviders(Counter))

describe("withProps after the steps", () => {
  it("leaves the view and its layer handed the caller's props as before the steps", () => {
    render(
      <TestRoot>
        <Last page="last" />
        <AfterMemo page="memo" />
      </TestRoot>,
    )
    expect(screen.getByText("page last last [page,withComponentProviders.token]")).toBeDefined()
    expect(screen.getByText("page memo memo [page,withComponentProviders.token]")).toBeDefined()
  })

  it("leaves the frame it is drawn in, another composition's, as it was", () => {
    const { rerender } = render(
      <TestRoot>
        <Host title="t" />
      </TestRoot>,
    )
    rerender(
      <TestRoot>
        <Host title="u" />
      </TestRoot>,
    )
    expect(screen.getByText("host u 1")).toBeDefined()
    expect(screen.getByText("page inner inner [page,withComponentProviders.token]")).toBeDefined()
  })
})

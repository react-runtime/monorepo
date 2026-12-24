import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { cleanup, render, screen } from "@testing-library/react"
import { userEvent } from "@testing-library/user-event"
import { Effect, pipe, SubscriptionRef } from "effect"
import { memo, startTransition, Suspense, use, useState, type ComponentProps } from "react"
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest"
import { TestRoot } from "#/modules/testing"
import { propsRef } from "#/modules/tree"
import { ScopedRuntime } from "./runtime.ts"
import { Service } from "./Service.ts"
import { withProps, withComponentProviders } from "./withComponentProviders.tsx"

afterEach(cleanup)

/** What a card's caller hands it. */
interface CardProps {
  readonly title: string
}

/** A service nothing above it: a number. */
class Counter extends Service<Counter>()(
  "compose/Counter",
  //
  Effect.sync(() => ({ start: 2 })),
) {}

/** The clicks a button has counted, and the action counting one more. */
class Clicks extends Service<Clicks>()(
  "compose/Clicks",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const clicks = yield* runtime.make(0)
    const click = yield* runtime.fnSync((_: unknown, get) => {
      get.set(clicks, get(clicks) + 1)
    })
    return { clicks, click }
  }),
) {}

/** What a suspended render shows. */
const WAITING = <p>waiting</p>

/** A service whose layer takes its own props. */
class Paged extends Service<Paged>()(
  "compose/Paged",
  //
  Effect.gen(function* () {
    const { page } = yield* SubscriptionRef.get(yield* propsRef<{ readonly page: string }>())
    return { page }
  }),
) {}

/** A service made from its component's title as it is first drawn (propsRef). */
class Told extends Service<Told>()(
  "compose/Told",
  //
  Effect.gen(function* () {
    const { title } = yield* SubscriptionRef.get(yield* propsRef<CardProps>())
    return { told: title }
  }),
) {}

/**
 * A card: its caller's title declared, handed to its view as its props and to its provider's
 * function form, typed.
 */
function CardView({ title }: CardProps) {
  const counter = Card.useService(Counter)
  return <p>{`${title} ${title.toUpperCase()} ${title}${String(counter.start)}`}</p>
}
const Card = pipe(
  CardView,
  withProps<CardProps>(),
  withComponentProviders(({ configure }, props) =>
    configure(Counter, { debug: props.title === "loud" }),
  ),
)

/** A named first step after the declaration. */
const withCounter = withComponentProviders(Counter)
function NamedView({ title }: CardProps) {
  const { start } = Named.useService(Counter)
  return <p>{`${title} ${String(start)}`}</p>
}
const Named = pipe(NamedView, withProps<CardProps>(), withCounter)

/** A memoized view, the declaration after it, a provider whose layer reads its own props. */
function PagedView({ title }: CardProps) {
  const { page } = PagedCard.useService(Paged)
  return <p>{`${title}:${page}`}</p>
}
const PagedCard = pipe(
  PagedView,
  (component) => memo(component),
  withProps<CardProps>(),
  withComponentProviders(Paged),
)

describe(withProps, () => {
  it("declares the caller's props: required of the caller, typed in a provider's function form", () => {
    expectTypeOf<ComponentProps<typeof Card>>().toExtend<CardProps>()
    expectTypeOf(Card.useService<typeof Counter>).returns.toEqualTypeOf<{ start: number }>()
    expectTypeOf<ComponentProps<typeof Named>>().toExtend<CardProps>()
    expectTypeOf<ComponentProps<typeof PagedCard>>().toExtend<CardProps & { page: string }>()
    // @ts-expect-error the declared title is required
    expect(<Card />).toBeDefined()
    // @ts-expect-error the layer's page is required too
    expect(<PagedCard title="t" />).toBeDefined()
  })

  it("hands the view what its caller handed, and again when the caller hands it more", () => {
    const { rerender } = render(
      <TestRoot>
        <Card title="a" />
        <Named title="n" />
        <PagedCard
          title="p"
          page="1"
        />
      </TestRoot>,
    )
    expect(screen.getByText("a A a2")).toBeDefined()
    expect(screen.getByText("n 2")).toBeDefined()
    expect(screen.getByText("p:1")).toBeDefined()
    rerender(
      <TestRoot>
        <Card title="b" />
        <Named title="n" />
        <PagedCard
          title="p"
          page="1"
        />
      </TestRoot>,
    )
    expect(screen.getByText("b B b2")).toBeDefined()
  })
})

describe("the caller's props, published as they commit", () => {
  it("never come from a render React threw away", async () => {
    /** A promise never settled: what the transition's render waits on. */
    const { promise: never } = Promise.withResolvers<never>()
    function Waiting({ title }: CardProps) {
      if (title === "next") use(never)
      return null
    }
    function CountedView({ title }: CardProps) {
      const { clicks, click } = Counted.useService(Clicks)
      const count = useAtomValue(clicks)
      return (
        <button
          type="button"
          onClick={useAtomSet(click)}
        >{`${title} ${String(count)}`}</button>
      )
    }
    const Counted = pipe(CountedView, withProps<CardProps>(), withComponentProviders(Clicks))
    function Page() {
      const [title, setTitle] = useState("shown")
      return (
        <>
          <button
            type="button"
            onClick={() => {
              startTransition(() => {
                setTitle("next")
              })
            }}
          >
            next
          </button>
          <Suspense fallback={WAITING}>
            <Counted title={title} />
            <Waiting title={title} />
          </Suspense>
        </>
      )
    }
    const user = userEvent.setup()
    render(
      <TestRoot>
        <Page />
      </TestRoot>,
    )
    await user.click(screen.getByRole("button", { name: "next" }))
    // The transition's render waits for ever: React keeps what it showed, and the frame its props.
    await user.click(screen.getByRole("button", { name: "shown 0" }))
    expect(screen.getByRole("button", { name: "shown 1" })).toBeDefined()
  })
})

/** A view under withProps showing what React hands it: its caller's props, and its token. */
function HandedView(handed: object) {
  return <p>{`handed ${Object.keys(handed).join(",")}`}</p>
}
const Handed = pipe(HandedView, withProps<CardProps>(), withComponentProviders(Counter))

/** A view taking a prop withProps does not declare: the composition refuses it by type. */
interface TakingProps {
  readonly page: number
}
function TakingView({ page }: TakingProps) {
  return <p>{page}</p>
}

/** A view taking part of what withProps declares. */
function PartView({ title }: CardProps) {
  return <p>{`part ${title}`}</p>
}
const Part = pipe(
  PartView,
  withProps<CardProps & { readonly page: number }>(),
  withComponentProviders(Counter),
)

describe("the caller's props, flowing down", () => {
  it("are handed to a view under withProps, as to any composition's", () => {
    render(
      <TestRoot>
        <Handed title="t" />
      </TestRoot>,
    )
    expect(screen.getByText("handed title,withComponentProviders.token")).toBeDefined()
  })

  it("hold a view to the props withProps declares: part of them, never one it does not", () => {
    render(
      <TestRoot>
        <Part
          title="t"
          page={1}
        />
      </TestRoot>,
    )
    expect(screen.getByText("part t")).toBeDefined()
    // @ts-expect-error -- the view takes a page withProps does not declare, which its caller would never hand it
    const Taking = pipe(TakingView, withProps<CardProps>(), withComponentProviders(Counter))
    expect(Taking).toBeDefined()
  })
})

/** Each view's draws, counted. */
const drawn = {
  declared: vi.fn<() => void>(),
  reading: vi.fn<() => void>(),
  own: vi.fn<() => void>(),
}

/** Under withProps, handed the declared title. */
function DeclaredCountView({ title }: CardProps) {
  drawn.declared()
  return <p>{`declared ${title}`}</p>
}
const DeclaredCount = pipe(
  DeclaredCountView,
  withProps<CardProps>(),
  withComponentProviders(Counter),
)

/** Taking its props, its service reading one of them through propsRef. */
function ReadingCountView({ title }: CardProps) {
  drawn.reading()
  const { told } = ReadingCount.useService(Told)
  return <p>{`reading ${title} ${told}`}</p>
}
const ReadingCount = pipe(ReadingCountView, withComponentProviders(Told))

/** Taking its props, its service reading none. */
function OwnCountView({ title }: CardProps) {
  drawn.own()
  const counter = OwnCount.useService(Counter)
  return <p>{`own ${title} ${String(counter.start)}`}</p>
}
const OwnCount = pipe(OwnCountView, withComponentProviders(Counter))

/** The three views drawn for `title`, beside something else their caller draws. */
const counted = (title: string, other: number) => (
  <TestRoot>
    <DeclaredCount title={title} />
    <ReadingCount title={title} />
    <OwnCount title={title} />
    <i>{other}</i>
  </TestRoot>
)

/** How often each view has drawn. */
const counts = (): ReadonlyArray<number> =>
  [drawn.declared, drawn.reading, drawn.own].map((one) => one.mock.calls.length)

describe("a view's draws", () => {
  it("draws a view once for its caller's new props, and not for the same ones", () => {
    const { rerender } = render(counted("first", 0))
    expect(counts()).toStrictEqual([1, 1, 1])
    // Its caller drawn again with the same props: none of them.
    rerender(counted("first", 1))
    expect(counts()).toStrictEqual([1, 1, 1])
    // New props: each once, drawn with them once they are committed.
    rerender(counted("second", 2))
    expect(counts()).toStrictEqual([2, 2, 2])
    expect(screen.getByText("declared second")).toBeDefined()
    // The service reading the title through propsRef keeps its instance, made from the first.
    expect(screen.getByText("reading second first")).toBeDefined()
    expect(screen.getByText("own second 2")).toBeDefined()
  })
})

/** A view taking its props, memoized, then a provider whose layer reads a page of its own. */
function OwnTypedView({ title }: CardProps) {
  const { page } = OwnTyped.useService(Paged)
  return <p>{`${title.toUpperCase()} ${title}:${page}`}</p>
}
const OwnTyped = pipe(OwnTypedView, (component) => memo(component), withComponentProviders(Paged))

/** A named step's function form, typed before it meets a view: it knows no caller's props. */
const withShown = withComponentProviders(({ configure }, props) => {
  expectTypeOf(props).not.toHaveProperty("title")
  return configure(Counter, { debug: false })
})

describe("a composition's caller props", () => {
  it("are typed off the view's own props and a provider's layer's, through React.memo", () => {
    expectTypeOf<ComponentProps<typeof OwnTyped>>().toExtend<CardProps & { page: string }>()
    render(
      <TestRoot>
        <OwnTyped
          title="t"
          page="p"
        />
      </TestRoot>,
    )
    expect(screen.getByText("T t:p")).toBeDefined()
    expect(pipe(OwnTypedView, withShown)).toBeDefined()
  })
})

/** What a badge's caller hands it, and what withProps derives of it (its label, unless given). */
interface BadgeProps {
  readonly count: number
  readonly loud: boolean
  readonly label?: string
}

/** What withProps makes of a badge's caller's props, each time they are drawn: its label. */
const labelled = vi.fn<(props: BadgeProps) => BadgeProps>((props) => {
  const label = props.label ?? `${String(props.count)} new`
  return { ...props, label: props.loud ? label.toUpperCase() : label }
})

/** A service its layer makes from its component's props as it is made (propsRef). */
class Labelled extends Service<Labelled>()(
  "compose/Labelled",
  //
  Effect.map(Effect.flatMap(propsRef<BadgeProps>(), SubscriptionRef.get), ({ label = "none" }) => ({
    first: label,
  })),
) {}

function BadgeView({ label = "none" }: { readonly label?: string }) {
  const { first } = Badge.useService(Labelled)
  return <p>{`${label} (first ${first})`}</p>
}

/** A composition whose steps, services and view take what withProps makes of its caller's props. */
const Badge = pipe(
  BadgeView,
  withProps(labelled),
  withComponentProviders(({ configure }, props) => configure(Labelled, { debug: props.loud })),
)

describe("withProps' mapper", () => {
  afterEach(() => {
    labelled.mockClear()
  })

  it("hands the steps, services and view what it makes of the caller's props, again as they change", () => {
    const { rerender } = render(
      <Badge
        count={3}
        loud={false}
      />,
      { wrapper: TestRoot },
    )
    expect(screen.getByText("3 new (first 3 new)")).toBeInTheDocument()
    rerender(
      <Badge
        count={4}
        loud
      />,
    )
    expect(screen.getByText("4 NEW (first 3 new)")).toBeInTheDocument()
    expect(labelled).toHaveBeenLastCalledWith({ count: 4, loud: true })
  })
})

// @ts-expect-error -- withProps' mapper makes props of the type it is handed, never others
export const refusedMapper = withProps((props: BadgeProps) => ({ ...props, count: "one" }))

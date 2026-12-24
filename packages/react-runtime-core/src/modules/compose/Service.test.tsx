import { cleanup, render, screen } from "@testing-library/react"
import { Effect, Layer, pipe, SubscriptionRef } from "effect"
import { afterEach, describe, expect, expectTypeOf, it } from "vitest"
import { built, TestRoot } from "#/modules/testing"
import { propsLayer, propsRef, type ComponentProps } from "#/modules/tree"
import { Service, type ServiceMark } from "./Service.ts"
import {
  withComponentProviders,
  withModuleProviders,
  withRootProviders,
  type UpstreamOf,
} from "./withComponentProviders.tsx"

afterEach(cleanup)

/** A service made of an Effect, nothing above it. */
class Counter extends Service<Counter>()(
  "compose/Counter",
  //
  Effect.sync(() => ({ start: 1 })),
) {}

/** A service built over another (`yield*`), its layer requiring it. */
class Doubled extends Service<Doubled>()(
  "compose/Doubled",
  //
  Effect.gen(function* () {
    const counter = yield* Counter
    return { twice: counter.start * 2 }
  }),
) {}

/** A service whose layer is made from props. */
class Named extends Service<Named>()(
  "compose/Named",
  //
  Effect.gen(function* () {
    const { name } = yield* SubscriptionRef.get(yield* propsRef<{ readonly name: string }>())
    return { greeting: `hello ${name}` }
  }),
) {}

/** A greeting read from the instance its composition makes, by its typed hook. */
const Shown = pipe(NamedView, withComponentProviders(Named))

function NamedView() {
  return <p>{Shown.useService(Named).greeting}</p>
}

/** Two services one composition provides, its view picking which it reads. */
class Left extends Service<Left>()(
  "compose/Left",
  //
  Effect.sync(() => ({ side: "left" as const })),
) {}
class Right extends Service<Right>()(
  "compose/Right",
  //
  Effect.sync(() => ({ side: "right" as const })),
) {}

/** Which a view reads: one of its services, or none. */
type Pick = "left" | "right" | "none"

/** The side its props pick, read by a ternary in its argument (none: undefined, read as none). */
function SidesView({ pick }: { readonly pick: Pick }) {
  const side = Sides.useService(pick === "none" ? undefined : pick === "left" ? Left : Right)
  return <p>{`side ${side?.side ?? "none"}`}</p>
}
const Sides = pipe(SidesView, withComponentProviders(Left, Right))

/** A shared service. */
class Shared extends Service<Shared>()(
  "compose/Shared",
  //
  Effect.sync(() => ({ shared: true })),
) {}

/** A component's service built over the shared one. */
class OverShared extends Service<OverShared>()(
  "compose/OverShared",
  //
  Effect.gen(function* () {
    const shared = yield* Shared
    return { over: shared.shared }
  }),
) {}

/** A view the compositions below compose, none drawn. */
function PlainView() {
  return <p>plain</p>
}

describe(Service, () => {
  it("is Effect's service class of its key, its shape what make makes", () => {
    expect(Counter.key).toBe("@react-runtime/core/compose/Counter")
    expectTypeOf<Effect.Success<typeof Counter.make>>().toEqualTypeOf<{ start: number }>()
    expect(built(Counter, Counter.layer)).toStrictEqual({ start: 1 })
  })

  it("builds over the services make yields, its layer requiring them", () => {
    expectTypeOf(Doubled.layer).toEqualTypeOf<Layer.Layer<Doubled, never, Counter>>()
    expect(built(Doubled, Doubled.layer.pipe(Layer.provide(Counter.layer)))).toStrictEqual({
      twice: 2,
    })
  })

  it("reads its component's props through propsRef, provided by propsLayer in a test", () => {
    expectTypeOf(Named.layer).toEqualTypeOf<
      Layer.Layer<Named, never, ComponentProps<{ readonly name: string }>>
    >()
    expect(
      built(Named, Named.layer.pipe(Layer.provide(propsLayer({ name: "ada" })))),
    ).toStrictEqual({ greeting: "hello ada" })
  })

  it("is what withComponentProviders makes and its composition's own hook reads", () => {
    render(<Shown name="grace" />, { wrapper: TestRoot })
    expect(screen.getByText("hello grace")).toBeDefined()
  })

  it("is read by its composition's hook alone: one its providers don't declare is a type error", () => {
    expectTypeOf(Shown.useService<typeof Named>).returns.toEqualTypeOf<{ greeting: string }>()
    // @ts-expect-error -- Counter is no provider of Shown
    expectTypeOf(Shown.useService<typeof Counter>).toBeFunction()
  })
})

// A composition's hook called on every render, its argument picking what it reads (a ternary
// argument, not a second hook), as a hook called under a
// condition is refused by React's rules.
describe("a composition's hook, its argument a ternary", () => {
  it("answers the service it picks, or undefined for none, every render calling it alike", () => {
    expectTypeOf(Sides.useService<typeof Left | typeof Right>).returns.toEqualTypeOf<
      { side: "left" } | { side: "right" }
    >()
    expectTypeOf(Sides.useService<typeof Left | undefined>).returns.toEqualTypeOf<
      { side: "left" } | undefined
    >()
    const { rerender } = render(<Sides pick="left" />, { wrapper: TestRoot })
    expect(screen.getByText("side left")).toBeDefined()
    rerender(<Sides pick="right" />)
    expect(screen.getByText("side right")).toBeDefined()
    rerender(<Sides pick="none" />)
    expect(screen.getByText("side none")).toBeDefined()
    rerender(<Sides pick="left" />)
    expect(screen.getByText("side left")).toBeDefined()
  })
})

// One factory for every placement, where a service is provided deciding what it is: a service
// reading no props can be used in root, module and component providers alike, by design.
describe("services, wherever provided", () => {
  it("mark their instances, which readers' requirements are", () => {
    expectTypeOf<Shared>().toExtend<ServiceMark>()
    expectTypeOf<Counter>().toExtend<ServiceMark>()
    expectTypeOf(OverShared.layer).toEqualTypeOf<Layer.Layer<OverShared, never, Shared>>()
  })

  it("is taken by every placement, but one reading props by withComponentProviders alone", () => {
    expect(withRootProviders(Counter)).toBeTypeOf("function")
    expect(withModuleProviders(Counter)).toBeTypeOf("function")
    expect(withComponentProviders(Shared)).toBeTypeOf("function")
    expect(withComponentProviders(Named)).toBeTypeOf("function")
    // @ts-expect-error -- Named reads its component's props (propsRef): made for the app, it has none
    expect(withRootProviders(Named)).toBeTypeOf("function")
    // @ts-expect-error -- the same, made for a component's subtree
    expect(withModuleProviders(Named)).toBeTypeOf("function")
  })

  // What a step's services read that no step before it provides nor declares is read from
  // above: the composition's type keeps it (UpstreamOf), and the lint rule provided-above holds
  // it to a component above that provides it.
  it("has withComponentProviders read from above what no step before it provides or declares", () => {
    const declared = pipe(PlainView, withRootProviders(Shared), withComponentProviders(OverShared))
    const undeclared = pipe(PlainView, withComponentProviders(OverShared))
    // Declared after the step that needs it: no cover, read from above.
    const after = pipe(PlainView, withComponentProviders(OverShared), withRootProviders(Shared))
    // A service it needs is an earlier step's, an ancestor's, or declared for the app (one reading
    // no props is any of them).
    const ancestor = pipe(PlainView, withComponentProviders(Doubled))
    const forTheApp = pipe(PlainView, withRootProviders(Counter), withComponentProviders(Doubled))
    const earlier = pipe(
      PlainView,
      withComponentProviders(Counter),
      withComponentProviders(Doubled),
    )
    // Counter's step after the step that reads it: read from above.
    const later = pipe(PlainView, withComponentProviders(Doubled), withComponentProviders(Counter))
    expectTypeOf<UpstreamOf<typeof declared>>().toBeNever()
    expectTypeOf<UpstreamOf<typeof undeclared>["key"]>().toEqualTypeOf<"compose/Shared">()
    expectTypeOf<UpstreamOf<typeof after>["key"]>().toEqualTypeOf<"compose/Shared">()
    expectTypeOf<UpstreamOf<typeof ancestor>["key"]>().toEqualTypeOf<"compose/Counter">()
    expectTypeOf<UpstreamOf<typeof forTheApp>>().toBeNever()
    expectTypeOf<UpstreamOf<typeof earlier>>().toBeNever()
    expectTypeOf<UpstreamOf<typeof later>["key"]>().toEqualTypeOf<"compose/Counter">()
    expect([declared, undeclared, after, ancestor, forTheApp, earlier, later]).toHaveLength(7)
  })

  // One withComponentProviders' services read none of each other: services of one component
  // instance are there to separate domains or to pick a strategy, not to depend on each other.
  it("refuses a service reading another its own step declares, whichever is written first", () => {
    // @ts-expect-error -- "Doubled reads Counter, declared beside it in this withComponentProviders: ...", on the view
    const first = pipe(PlainView, withComponentProviders(Counter, Doubled))
    // @ts-expect-error -- the same, Counter written after Doubled
    const second = pipe(PlainView, withComponentProviders(Doubled, Counter))
    const placed = pipe(
      PlainView,
      withRootProviders(Shared),
      // @ts-expect-error -- "Doubled reads Counter, declared beside it in this withComponentProviders: ...", on Doubled
      withComponentProviders([Counter, Doubled]),
    )
    const declared = pipe(
      PlainView,
      withRootProviders(Shared),
      // @ts-expect-error -- the function form's tuple, checked the same
      withComponentProviders(({ configure }) => [Counter, configure(Doubled, { debug: false })]),
    )
    expectTypeOf(placed).not.toBeNever()
    // Services of one step reading none of each other, beside a shared one they read, are taken.
    const apart = pipe(
      PlainView,
      withRootProviders(Shared),
      withComponentProviders(Counter, OverShared),
    )
    expect([first, second, placed, declared, apart]).toHaveLength(5)
  })

  it("reads an undeclared shared service from above when the step follows another, as when it is first", () => {
    const placed = pipe(
      PlainView,
      withComponentProviders(Counter),
      withComponentProviders(OverShared),
    )
    expectTypeOf<UpstreamOf<typeof placed>["key"]>().toEqualTypeOf<"compose/Shared">()
    expect(placed).toBeTypeOf("function")
  })
})

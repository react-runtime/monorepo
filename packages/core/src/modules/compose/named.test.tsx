import { Effect, pipe } from "effect"
import type { ComponentProps } from "react"
import { describe, expectTypeOf, it } from "vitest"
import { Service } from "./Service.ts"
import { withProps, withComponentProviders } from "./withComponentProviders.tsx"

// A named composer (`const withC = withComponentProviders(C)`) is typed before it meets a
// component, so its type sees none of the steps before it; what they provide reaches its result
// through the props of the component it is handed (a named step resetting its providers' type to
// its own would lose them from the type while every instance is there at run time).

class A extends Service<A>()(
  "compose/A",
  //
  Effect.sync(() => ({ a: 1 })),
) {}

class B extends Service<B>()(
  "compose/B",
  //
  Effect.sync(() => ({ b: 1 })),
) {}

class C extends Service<C>()(
  "compose/C",
  //
  Effect.sync(() => ({ c: 1 })),
) {}

class D extends Service<D>()(
  "compose/D",
  //
  Effect.sync(() => ({ d: 1 })),
) {}

/** A view drawing nothing: the compositions below are typed, never drawn. */
function View() {
  return null
}

const withC = withComponentProviders(C)

/** A named step between two inline ones. */
const Between = pipe(View, withComponentProviders(A, B), withC, withComponentProviders(D))

/** A named step last. */
const Last = pipe(View, withComponentProviders(A, B), withC)

/** A named step after withProps and an inline step (exported, read by its type alone). */
export const Declaring = pipe(
  View,
  withProps<{ readonly title: string }>(),
  withComponentProviders(A),
  withC,
)

describe("a named composer", () => {
  it("keeps the providers of the steps before it, between two inline ones", () => {
    expectTypeOf(Between.useService<typeof A>).returns.toEqualTypeOf<{ a: number }>()
    expectTypeOf(Between.useService<typeof C>).returns.toEqualTypeOf<{ c: number }>()
    expectTypeOf(Between.useService<typeof D>).returns.toEqualTypeOf<{ d: number }>()
  })

  it("keeps them last too, and the props withProps declares", () => {
    expectTypeOf(Last.useService<typeof C>).returns.toEqualTypeOf<{ c: number }>()
    expectTypeOf(Last.useService<typeof B>).returns.toEqualTypeOf<{ b: number }>()
    expectTypeOf<ComponentProps<typeof Declaring>>().toExtend<{ readonly title: string }>()
  })
})

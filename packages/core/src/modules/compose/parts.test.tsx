import { RegistryProvider, useAtomValue } from "@effect/atom-react"
import { act, cleanup, render, screen } from "@testing-library/react"
import { Context, Effect, Layer, pipe, type Scope } from "effect"
import { StrictMode, type ComponentType, type JSX } from "react"

import { afterEach, describe, expect, it, vi } from "vitest"
import { testRootWith } from "#/modules/testing"
import { propsRef } from "#/modules/tree"
import { Service } from "./Service.ts"
import { ScopedRuntime } from "./runtime.ts"
import { withComponentProviders } from "./withComponentProviders.tsx"

// The parts of a composition a component between its steps draws. A part keyed by its props: a new
// key draws a new instance of the part while the old one is still mounted; it takes the gone part's
// place as it mounts, so the gone part's props never win over the frame's in the services'
// propsRef. A composition drawn before a part: what reads the outer steps builds them before the
// part joins.

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** Where the services tell they were built: a root service of the test's. */
class Builds extends Context.Service<Builds, { readonly built: (name: string) => void }>()(
  "@react-runtime/core/compose/parts.test/Builds",
) {}

const built = (name: string): Effect.Effect<void, never, Builds | Scope.Scope> =>
  Effect.map(Builds, (builds) => {
    builds.built(name)
  })

/** What the part is keyed by. */
interface Keyed {
  readonly id: string
}

/** The inner step's service: its component's props followed in an atom. */
class Inner extends Service<Inner>()(
  "compose/Inner",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    yield* built("inner")
    const props = yield* runtime.subscriptionRef(yield* propsRef<Keyed>())
    return { props }
  }),
) {}

/** The outer step's service, over the inner's. */
class Outer extends Service<Outer>()(
  "compose/Outer",
  //
  Effect.map(Effect.andThen(Inner, built("outer")), () => ({ outer: true })),
) {}

/** The part drawn again under a new key whenever its id changes. */
const keyedBy = <P extends Keyed>(Part: ComponentType<P>): ComponentType<P> =>
  function KeyedBy(props: P) {
    return (
      <Part
        key={props.id}
        {...props}
      />
    )
  }

function KeyedView({ id }: Keyed): JSX.Element {
  const followed = useAtomValue(KeyedPart.useService(Inner).props).id
  return <p>{`view ${id} followed ${followed}`}</p>
}
const KeyedPart = pipe(KeyedView, withComponentProviders(Inner))
const Composition = pipe(KeyedPart, keyedBy, withComponentProviders(Outer))

describe("a part keyed by its props between the steps", () => {
  it.each([false, true])(
    "takes its gone instance's place, its new props followed (StrictMode %s)",
    async (strict) => {
      const builds = vi.fn<(name: string) => void>()
      const drawn = (id: string): JSX.Element => {
        const composition = <Composition id={id} />
        return (
          <RegistryProvider>
            {strict ? <StrictMode>{composition}</StrictMode> : composition}
          </RegistryProvider>
        )
      }
      const { rerender } = render(drawn("x"), {
        wrapper: testRootWith(Layer.succeed(Builds, { built: builds })),
      })
      expect(screen.getByText("view x followed x")).toBeInTheDocument()
      rerender(drawn("y"))
      await act(async () => {
        await Promise.resolve()
      })
      expect(screen.getByText("view y followed y")).toBeInTheDocument()
      rerender(drawn("z"))
      await act(async () => {
        await Promise.resolve()
      })
      expect(screen.getByText("view z followed z")).toBeInTheDocument()
      // The frame's instances, built once whatever instance of the part draws them.
      expect(builds.mock.calls).toStrictEqual([["inner"], ["outer"]])
    },
  )
})

// A component between the steps drawing a composition reading the outer step's service before the
// part: the outer step built for it before the part joins, then again under the part's.

/** The part's service. */
class Base extends Service<Base>()(
  "compose/Base",
  //
  Effect.map(built("base"), () => ({ base: "base" })),
) {}

/** The outer step's service, reading the part's. */
class OverBase extends Service<OverBase>()(
  "compose/OverBase",
  //
  Effect.map(Effect.andThen(Base, built("over base")), () => ({ over: "over base" })),
) {}

/** The outer step's service, reading nothing of the part's. */
class Apart extends Service<Apart>()(
  "compose/Apart",
  //
  Effect.map(built("apart"), () => ({ over: "apart" })),
) {}

/** A sidebar's service over the outer step's: read before the part is drawn. */
class SidebarOverBase extends Service<SidebarOverBase>()(
  "compose/SidebarOverBase",
  //
  Effect.map(OverBase, ({ over }) => ({ shown: over })),
) {}

/** A sidebar's service over the outer step's reading nothing of the part's. */
class SidebarApart extends Service<SidebarApart>()(
  "compose/SidebarApart",
  //
  Effect.map(Effect.andThen(Apart, built("sidebar")), () => ({ shown: "apart" })),
) {}

function ReadsBaseView(): JSX.Element {
  return <p>{`sidebar ${ReadsBase.useService(SidebarOverBase).shown}`}</p>
}
const ReadsBase = pipe(ReadsBaseView, withComponentProviders(SidebarOverBase))

function ReadsApartView(): JSX.Element {
  return <p>{`sidebar ${ReadsApart.useService(SidebarApart).shown}`}</p>
}
const ReadsApart = pipe(ReadsApartView, withComponentProviders(SidebarApart))

/** `Sidebar` drawn first, then the part. */
const sidebarFirst =
  (Sidebar: ComponentType) =>
  <P extends object>(Part: ComponentType<P>): ComponentType<P> =>
    function SidebarFirst(props: P) {
      return (
        <>
          <Sidebar />
          <Part {...props} />
        </>
      )
    }

function BasePartView(): JSX.Element {
  return <p>{`part ${BasePart.useService(Base).base}`}</p>
}
const BasePart = pipe(BasePartView, withComponentProviders(Base))
const OverBaseFirst = pipe(BasePart, sidebarFirst(ReadsBase), withComponentProviders(OverBase))
const ApartFirst = pipe(BasePart, sidebarFirst(ReadsApart), withComponentProviders(Apart))

describe("a composition a component between the steps draws before the part", () => {
  it("says the outer step was built early, before the part providing what it reads", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const thrown = ((): string => {
      try {
        render(<OverBaseFirst />, {
          wrapper: testRootWith(Layer.succeed(Builds, { built: vi.fn<(name: string) => void>() })),
        })
      } catch (error) {
        return String(error)
      }
      return "nothing thrown"
    })()
    expect(thrown).toContain("compose/Base, which nothing it is built over provides.")
    expect(thrown).toContain(
      "It was built early, for withComponentProviders(ReadsBaseView), drawn inside withComponentProviders(SidebarFirst) before its view read its services",
    )
    expect(thrown).toContain("(@react-runtime/core/compose/Base) is not there yet")
  })

  // A limit: the outer step's instance is built for the composition drawn first, then again under
  // the part's once it joins, and so is what is built over it.
  it("builds the outer step and what reads it again once the part joins, reading nothing of it", async () => {
    const builds = vi.fn<(name: string) => void>()
    render(<ApartFirst />, { wrapper: testRootWith(Layer.succeed(Builds, { built: builds })) })
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByText("sidebar apart")).toBeInTheDocument()
    expect(screen.getByText("part base")).toBeInTheDocument()
    expect(builds.mock.calls.flat().toSorted((a, b) => a.localeCompare(b))).toStrictEqual([
      "apart",
      "apart",
      "base",
      "sidebar",
      "sidebar",
    ])
  })
})

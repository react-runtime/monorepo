import { cleanup, render, screen } from "@testing-library/react"
import { Effect, pipe } from "effect"
import type { JSX } from "react"
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest"
import { TestRoot } from "#/modules/testing"
import { Service } from "./Service.ts"
import {
  withComponentProviders,
  withModuleProviders,
  withRootProviders,
  type UpstreamOf,
} from "./withComponentProviders.tsx"

// What a composition reads from above, inferred: the requirements of the
// services its withComponentProviders and withModuleProviders steps provide that no step before
// them, nor their own, provides or declares, kept on its type (Upstream). Its services read them
// with `yield*`, the scope tree finding the nearest ancestor providing each as it is drawn, and a
// build reading one no component above provides fails naming the composition that does.

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** An ancestor's service. */
class Parent extends Service<Parent>()(
  "compose/Parent",
  //
  Effect.sync(() => ({ id: crypto.randomUUID() })),
) {}

/** A descendant's service, reading the ancestor's. */
class Child extends Service<Child>()(
  "compose/Child",
  //
  Effect.map(Parent, (parent) => ({ parent: parent.id })),
) {}

/** A shared service. */
class Shared extends Service<Shared>()(
  "compose/Shared",
  //
  Effect.succeed({ shared: true }),
) {}

/** A shared service reading another, which a component declares for the app. */
class Reads extends Service<Reads>()(
  "compose/Reads",
  //
  Effect.map(Shared, (shared) => ({ reads: shared.shared })),
) {}

/** A view of nothing, composed below. */
function PlainView(): JSX.Element {
  return <p>plain</p>
}

/** The ancestor: its instance, and the descendant below it. */
function AncestorView(): JSX.Element {
  return (
    <>
      <p>{`ancestor ${Ancestor.useService(Parent).id}`}</p>
      <Descendant />
    </>
  )
}
const Ancestor = pipe(AncestorView, withComponentProviders(Parent))

/** The descendant, its service reading the ancestor's from above. */
function DescendantView(): JSX.Element {
  return <p>{`descendant ${Descendant.useService(Child).parent}`}</p>
}
const Descendant = pipe(DescendantView, withComponentProviders(Child))

/** An ancestor drawing a descendant whose view reads its services. */
function ReachedView(): JSX.Element {
  return <Reaching />
}
const Reached = pipe(ReachedView, withComponentProviders(Parent))

/** A descendant reading its ancestor's services in its view, which the run time refuses. */
function ReachingView(): JSX.Element {
  // react-runtime-lint-disable-next-line react-runtime/view-reads-own-services -- read on purpose: the run time's refusal is what this pins
  return <p>{Reached.useService(Parent).id}</p>
}
const Reaching = pipe(ReachingView, withComponentProviders(Child))

describe("what a composition reads from above", () => {
  it("is what its steps' services read that no step before them provides, inferred", () => {
    const above = pipe(PlainView, withComponentProviders(Child))
    const provided = pipe(PlainView, withComponentProviders(Parent), withComponentProviders(Child))
    const placed = pipe(PlainView, withRootProviders(Shared), withComponentProviders(Child))
    expectTypeOf<UpstreamOf<typeof above>["key"]>().toEqualTypeOf<"compose/Parent">()
    expectTypeOf<UpstreamOf<typeof provided>>().toBeNever()
    expectTypeOf<UpstreamOf<typeof placed>["key"]>().toEqualTypeOf<"compose/Parent">()
    // No refusal, so no cascade: the composition is typed, its own hook there.
    expectTypeOf(placed.useService).toBeFunction()
    expect([above, provided, placed]).toHaveLength(3)
  })

  it("keeps out what the composition declares for the app, and what a later step provides is no cover", () => {
    // Shared declared for the app before the step reading it: no read from above.
    const declared = pipe(PlainView, withRootProviders(Shared), withComponentProviders(Reads))
    // Undeclared: read from above, which no component provides for the app (provided-above says so).
    const undeclared = pipe(PlainView, withComponentProviders(Reads))
    // A step after the reader's provides for nothing above it: still read from above.
    const after = pipe(PlainView, withComponentProviders(Child), withComponentProviders(Parent))
    expectTypeOf<UpstreamOf<typeof declared>>().toBeNever()
    expectTypeOf<UpstreamOf<typeof undeclared>["key"]>().toEqualTypeOf<"compose/Shared">()
    expectTypeOf<UpstreamOf<typeof after>["key"]>().toEqualTypeOf<"compose/Parent">()
    expect([declared, undeclared, after]).toHaveLength(3)
  })

  it("counts a module-scoped service's reads, and refuses a service made for the app reading one undeclared", () => {
    const module = pipe(PlainView, withModuleProviders(Reads))
    const root = pipe(
      PlainView,
      // @ts-expect-error -- Reads reads Shared, a shared service: declare Shared in this withRootProviders or one in front of it
      withRootProviders(Reads),
    )
    expectTypeOf<UpstreamOf<typeof module>["key"]>().toEqualTypeOf<"compose/Shared">()
    expect([module, root]).toHaveLength(2)
  })

  it("is no service the view reads: the view reads its own services alone", () => {
    function View(): JSX.Element {
      // @ts-expect-error -- Parent is read from above, not provided: the view reads its own services alone
      Above.useService(Parent)
      return <p>{Above.useService(Child).parent}</p>
    }
    const Above = pipe(View, withComponentProviders(Child))
    expect(Above).toBeTypeOf("function")
  })

  it("is read off the nearest ancestor's instance", () => {
    render(
      <TestRoot>
        <Ancestor />
      </TestRoot>,
    )
    const [ancestor] = screen
      .getByText(/^ancestor /u)
      .textContent.split(" ")
      .slice(1)
    expect(screen.getByText(/^descendant /u).textContent).toBe(`descendant ${String(ancestor)}`)
  })

  it("refuses a descendant's view reading its ancestor's services through the ancestor's hook", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() =>
      render(
        <TestRoot>
          <Reached />
        </TestRoot>,
      ),
    ).toThrow(
      /withComponentProviders\(ReachedView\)'s services are read in the view of a composition drawn inside it: a descendant reads them in its own service's make/u,
    )
  })

  it("fails its reader's build where no component above provides it, naming the composition that does", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() =>
      render(
        <TestRoot>
          <Descendant />
        </TestRoot>,
      ),
    ).toThrow(
      /compose\/Child, made for withComponentProviders\(DescendantView\), reads \S*compose\/Parent, which nothing it is built over provides\. .*An ancestor's service: Ancestor \(the composition of AncestorView\), .* each provide \S*compose\/Parent: draw it under one of them/u,
    )
  })
})

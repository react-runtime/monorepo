import { RegistryProvider, useAtomValue } from "@effect/atom-react"
import { cleanup, render, screen } from "@testing-library/react"
import { Context, Effect, Layer, Option, pipe } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { JSX } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { testRootWith } from "#/modules/testing"
import { Service } from "./Service.ts"
import { ScopedRuntime } from "./runtime.ts"
import { withComponentProviders, withRootProviders } from "./withComponentProviders.tsx"

// Context, not memo maps, inside the tree. What a service's
// make and its atoms share reaches them as context: the declared shared services, an ancestor's
// instance. Each component instance builds its own service with a fresh memo map, and atoms carry
// none, so a layer either builds for a resource of its own is its own. withComponentProviders
// takes component services alone.

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** Each build of the services below, by name. */
const built = vi.fn<(name: string) => void>()

/** A shared service, telling each build. */
class Clock extends Service<Clock>()(
  "compose/Clock",
  //
  Effect.sync(() => {
    built("clock")
    return { id: crypto.randomUUID() }
  }),
) {}

/**
 * A resource as a library's layer is written: one layer object, every build of it a new instance
 * (a client over an endpoint, say), telling each build.
 */
class Resource extends Context.Service<Resource, { readonly id: string }>()(
  "@react-runtime/core/compose/memoMap.test/Resource",
) {
  static readonly layer = Layer.effect(
    Resource,
    Effect.sync(() => {
      built("resource")
      return { id: crypto.randomUUID() }
    }),
  )
}

/**
 * A component's service reading Clock, which its component declares, in its make and in an atom,
 * and building Resource's layer in both for a resource of its own.
 */
class Reader extends Service<Reader>()(
  "compose/Reader",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const clock = yield* Clock
    const own = Context.get(yield* Layer.build(Resource.layer), Resource)
    const inAtom = yield* runtime.atom(
      Effect.gen(function* () {
        const sameClock = (yield* Clock) === clock
        const memoMap = yield* Effect.serviceOption(Layer.CurrentMemoMap)
        const atomOwn = Context.get(yield* Layer.build(Resource.layer), Resource)
        return `${String(sameClock)} ${String(Option.isNone(memoMap))} ${atomOwn.id}`
      }),
    )
    return { own: own.id, inAtom }
  }),
) {}

/** What Reader found: its own resource, and its atom's findings and resource. */
function ReadingView(): JSX.Element {
  const reader = Reading.useService(Reader)
  const inAtom = useAtomValue(reader.inAtom)
  const atom = AsyncResult.isSuccess(inAtom) ? inAtom.value : "waiting"
  return <p>{`own ${reader.own} atom ${atom}`}</p>
}
const Reading = pipe(ReadingView, withRootProviders(Clock), withComponentProviders(Reader))

/** A component's service: an id for each instance, telling each build. */
class Counter extends Service<Counter>()(
  "compose/Counter",
  //
  Effect.sync(() => {
    built("counter")
    return { id: crypto.randomUUID() }
  }),
) {}

/** A descendant's service reading its ancestor's Counter. */
class Descendant extends Service<Descendant>()(
  "compose/Descendant",
  //
  Effect.map(Counter, (counter) => ({ ancestor: counter.id })),
) {}

/** Counter's instance, and a composition under it providing Counter too. */
function OuterView(): JSX.Element {
  return (
    <>
      <p>{`outer ${Outer.useService(Counter).id}`}</p>
      <Inner />
    </>
  )
}
const Outer = pipe(OuterView, withComponentProviders(Counter))

/** Counter's instance of a composition drawn in Outer's. */
function InnerView(): JSX.Element {
  return <p>{`inner ${Inner.useService(Counter).id}`}</p>
}
const Inner = pipe(InnerView, withComponentProviders(Counter))

/** Counter's instance, and a composition under it whose service reads it. */
function AncestorView(): JSX.Element {
  return (
    <>
      <p>{`ancestor ${Ancestor.useService(Counter).id}`}</p>
      <Below />
    </>
  )
}
const Ancestor = pipe(AncestorView, withComponentProviders(Counter))

/** What Descendant read of the ancestor's Counter. */
function BelowView(): JSX.Element {
  return <p>{`below ${Below.useService(Descendant).ancestor}`}</p>
}
const Below = pipe(BelowView, withComponentProviders(Descendant))

/** `ui` drawn under a registry and a test's root. */
const drawn = (ui: JSX.Element) =>
  render(<RegistryProvider>{ui}</RegistryProvider>, { wrapper: testRootWith(Layer.empty) })

/** The ids a text shows after `prefix`, in order. */
const idsAfter = (prefix: string): ReadonlyArray<string> =>
  screen
    .getAllByText(new RegExp(`^${prefix} `, "u"))
    .map((one) => one.textContent.split(" ", 2)[1] ?? "")

/** The calls of `built` for `name`. */
const builds = (name: string): number => built.mock.calls.filter(([one]) => one === name).length

describe("services inside the tree", () => {
  it("reach a component's service and its atoms as context: a declared shared service the instance it holds, built once", async () => {
    built.mockClear()
    drawn(<Reading />)
    await expect(screen.findByText(/^own \S+ atom true true /u)).resolves.toBeInTheDocument()
    expect(builds("clock")).toBe(1)
  })

  it("give atoms no memo map, so a layer a service builds for itself, in its make or an atom, is its own", async () => {
    built.mockClear()
    drawn(
      <>
        <Reading />
        <Reading />
      </>,
    )
    const shown = await screen.findAllByText(/^own \S+ atom true true /u)
    // Each instance's make and its atom built Resource's one layer object anew: four instances.
    const ids = shown.flatMap((one) => {
      const words = one.textContent.split(" ")
      return [words[1] ?? "", words.at(-1) ?? ""]
    })
    expect(builds("resource")).toBe(4)
    const distinct = new Set(ids)
    expect(distinct.size).toBe(4)
  })

  it("reach a descendant's service as context: its ancestor's instance, built once", () => {
    built.mockClear()
    drawn(<Ancestor />)
    expect(idsAfter("below")).toStrictEqual(idsAfter("ancestor"))
    expect(builds("counter")).toBe(1)
  })

  it("are built anew for each component instance, a composition drawn in one providing its service too", () => {
    built.mockClear()
    drawn(
      <>
        <Outer />
        <Outer />
      </>,
    )
    const ids = [...idsAfter("outer"), ...idsAfter("inner")]
    expect(builds("counter")).toBe(4)
    const distinct = new Set(ids)
    expect(distinct.size).toBe(4)
  })
})

/** A plain Effect service class with a layer of its own (a library's), handed to withComponentProviders. */
class Plain extends Context.Service<Plain, { readonly plain: true }>()(
  "@react-runtime/core/compose/memoMap.test/Plain",
) {
  static readonly layer = Layer.succeed(Plain, { plain: true })
}

/** A view of nothing, composed below. */
function NothingView(): JSX.Element {
  return <p>nothing</p>
}

/** A component configuring Counter as a shared service, which its types refuse. */
const RootConfigured = pipe(
  NothingView,
  // @ts-expect-error -- withComponentProviders' configure takes disposeAfter and debug alone
  withComponentProviders(({ configure }) => configure(Counter, { root: true })),
)

describe(withComponentProviders, () => {
  it("takes this package's services, refusing a class of a library's by type and at run time", () => {
    // Any Service, one factory making every service.
    expect(withComponentProviders(Clock)).toBeTypeOf("function")
    // @ts-expect-error -- a class with a layer of its own goes in withRootProviders
    expect(() => withComponentProviders([Plain])).toThrow(
      /memoMap\.test\/Plain is no Service of this package's/u,
    )
    const Returned = pipe(
      NothingView,
      // @ts-expect-error -- nor through its function form
      withComponentProviders(() => [Counter, Plain]),
    )
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => drawn(<Returned />)).toThrow(
      /memoMap\.test\/Plain is no Service of this package's/u,
    )
  })

  it("configures a component's service with a component's options alone", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => drawn(<RootConfigured />)).toThrow(
      /configure takes eager, disposeAfter, debug and service, and keepAlive with service: root for .*Counter/u,
    )
  })
})

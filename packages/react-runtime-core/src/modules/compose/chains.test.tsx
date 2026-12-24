import { act, cleanup, render, screen } from "@testing-library/react"
import { Context, Effect, Layer, pipe, SubscriptionRef } from "effect"
import { Suspense, use, type ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Provide, TestRoot } from "#/modules/testing"
import { propsRef } from "#/modules/tree"
import { createServiceHook, withComponentProviders } from "./withComponentProviders.tsx"
import { Service } from "./Service.ts"

// Chains of services across compositions, guarding against stale atom references when upstream
// components rerender with atoms in between and services outlive fibers: a child's service built
// over its parent's, a grandchild's over the child's. An instance lives as long as its component,
// new props reaching it through propsRef, so a chain cannot go stale.

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

/** Past the time an instance outlives its component (1 s). */
const SETTLED = 2000

/** Where the services below tell they were built and closed: a test's recorder. */
class Lives extends Context.Service<
  Lives,
  { readonly built: (label: string) => void; readonly closed: (label: string) => void }
>()("@react-runtime/core/compose/chains.test/Lives") {}

/** A service's instance, labelled, telling Lives when it is built and closed. */
const recorded = (label: string) =>
  Effect.gen(function* () {
    const lives = yield* Lives
    lives.built(label)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        lives.closed(label)
      }),
    )
    return { label }
  })

/** The parent's: made from its component's title as first drawn. */
class Upper extends Service<Upper>()(
  "compose/Upper",
  //
  Effect.gen(function* () {
    const { title } = yield* SubscriptionRef.get(yield* propsRef<{ readonly title: string }>())
    const { label } = yield* recorded(`upper ${title}`)
    return { label, id: crypto.randomUUID() }
  }),
) {}

/** The child's: built over the parent's, which it names. */
class Lower extends Service<Lower>()(
  "compose/Lower",
  //
  Effect.gen(function* () {
    const upper = yield* Upper
    const { label } = yield* recorded(`lower over ${upper.label}`)
    return { label, over: upper.id }
  }),
) {}

/** The grandchild's: built over the child's. */
class Lowest extends Service<Lowest>()(
  "compose/Lowest",
  //
  Effect.gen(function* () {
    const lower = yield* Lower
    return yield* recorded(`lowest over ${lower.label}`)
  }),
) {}

/** The grandchild: its service, read by its view, and a plain component below reading it too. */
const Grandchild = pipe(GrandchildView, withComponentProviders(Lowest))

function GrandchildView() {
  return (
    <b>
      {Grandchild.useService(Lowest).label}
      <Plain />
    </b>
  )
}

function Plain() {
  // react-runtime-lint-disable-next-line react-runtime/view-reads-own-services -- read on purpose: a plain component's read of the composition it is drawn in, which the run time takes, is what this pins
  return <s>{`plain ${Grandchild.useService(Lowest).label}`}</s>
}

/** The child: its service over the parent's, the grandchild below. */
const Child = pipe(ChildView, withComponentProviders(Lower))

function ChildView() {
  const lower = Child.useService(Lower)
  return (
    <i data-over={lower.over}>
      {lower.label}
      <Grandchild />
    </i>
  )
}

/** What a part waits on: a promise the test settles, or nothing. */
interface Gated {
  readonly gate?: Promise<string> | undefined
}

/** A part waiting on its gate. */
function Gate({ gate }: { readonly gate: Promise<string> }) {
  return <u>{use(gate)}</u>
}

/** The fallback of the boundaries below. */
const WAITING = <p>waiting</p>

/** The parent's services, read by its view. */
const useParentService = createServiceHook<typeof Steady>()

/** The parent's view: its service, and the child, behind a boundary with a gate beside it. */
function ParentView({ gate }: Gated) {
  const upper = useParentService(Upper)
  return (
    <section>
      <h1 data-upper={upper.id}>{upper.label}</h1>
      <Suspense fallback={WAITING}>
        <Child />
        {gate === undefined ? null : <Gate gate={gate} />}
      </Suspense>
    </section>
  )
}

/** A parent keeping its instance on new props. */
const Steady = pipe(ParentView, withComponentProviders(Upper))

/** `ui` under a test's root, with a Lives recording into `built` and `closed`. */
const rooted = (built: (label: string) => void, closed: (label: string) => void, ui: ReactNode) => (
  <TestRoot>
    <Provide layer={Layer.succeed(Lives, { built, closed })}>{ui}</Provide>
  </TestRoot>
)

/** `draw` in an awaited act: what React and the frames schedule in its scope settled. */
const inAct = async <T,>(draw: () => T): Promise<T> => act(async () => draw()) // oxlint-disable-line @typescript-eslint/require-await -- an async act is the point (above)

/** The labels a recorder was called with, in order. */
const labels = (recorder: ReturnType<typeof vi.fn<(label: string) => void>>) =>
  recorder.mock.calls.map(([label]) => label)

describe("a chain of services across compositions", () => {
  it("remakes nothing when the parent draws again with new props, its instance its own for life", async () => {
    vi.useFakeTimers()
    const built = vi.fn<(label: string) => void>()
    const closed = vi.fn<(label: string) => void>()
    const { rerender } = await inAct(() => render(rooted(built, closed, <Steady title="one" />)))
    await inAct(() => {
      rerender(rooted(built, closed, <Steady title="two" />))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SETTLED)
    })
    expect(labels(built)).toStrictEqual([
      "upper one",
      "lower over upper one",
      "lowest over lower over upper one",
    ])
    expect(closed).not.toHaveBeenCalled()
  })

  it("builds the committed child over the committed parent when a render waits before its first commit", async () => {
    vi.useFakeTimers()
    const built = vi.fn<(label: string) => void>()
    const closed = vi.fn<(label: string) => void>()
    const { promise, resolve } = Promise.withResolvers<string>()
    await inAct(() =>
      render(
        rooted(
          built,
          closed,
          <Suspense fallback={WAITING}>
            <Steady title="one" />
            <Gate gate={promise} />
          </Suspense>,
        ),
      ),
    )
    expect(screen.getByText("waiting")).toBeDefined()
    await act(async () => {
      resolve("open")
      await promise
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SETTLED)
    })
    const heading = screen.getByRole("heading")
    expect(screen.getByText(/^lower over/u).dataset.over).toBe(heading.dataset.upper)
    // Whatever the renders that never committed built, one of each is left, the rest closed.
    const left = (prefix: string): number =>
      labels(built).filter((label) => label.startsWith(prefix)).length -
      labels(closed).filter((label) => label.startsWith(prefix)).length
    expect([left("upper"), left("lower"), left("lowest")]).toStrictEqual([1, 1, 1])
  })
})

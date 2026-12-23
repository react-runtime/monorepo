import { act, cleanup, render, screen } from "@testing-library/react"
import { Context, Effect, Layer, pipe, type Scope } from "effect"
import { Component, type JSX, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { testRootWith } from "#/modules/testing"
import { Service } from "./Service.ts"
import { withComponentProviders, withRootProviders } from "./withComponentProviders.tsx"

// A reader that cannot be made again over a service it read that was made again fails at the
// reader: its failure is kept on its node and its composed component throws it as its frame is
// read again, into its own error boundary, not the provider's; the readers after it are not left
// on the old instance, and the build it replaced is let go. Here the player's service reads a
// shared service over a tag its props bind (a shared service over a flipped tag is made again by
// variant, and what read it with it). A binding's class swapped (implementation.ts) and a service
// listed or left out (read optionally) make nothing again.

// The letting-go waits on a fake clock: only setTimeout and clearTimeout faked, what the scope tree
// lets a node go with, and the clock kept moving with real time, so user events, findBy and waitFor
// run as before; a helper advances it past the wait at once.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** Where the services below tell they were closed: a root service of the test's. */
class Lives extends Context.Service<Lives, { readonly closed: (name: string) => void }>()(
  "@react-runtime/core/compose/rebuildFailure.test/Lives",
) {}

/** `name` told closed to Lives as its scope closes. */
const living = (name: string): Effect.Effect<void, never, Lives | Scope.Scope> =>
  Effect.gen(function* () {
    const lives = yield* Lives
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        lives.closed(name)
      }),
    )
  })

/** What a source is: its label, read as it is called. */
interface Sourced {
  readonly label: () => string
}

/** A tag bound for the app by the player's props. */
abstract class Source extends Service<Source, Sourced>()("compose/Source") {}
class SlowSource extends Service<SlowSource>()(
  "compose/SlowSource",
  //
  Effect.succeed({ label: () => "slow" }),
) {}
class FastSource extends Service<FastSource>()(
  "compose/FastSource",
  //
  Effect.succeed({ label: () => "fast" }),
) {}

/** A shared service over Source: one instance a class it is built over. */
class Feed extends Service<Feed>()(
  "compose/Feed",
  //
  Effect.gen(function* () {
    const source = yield* Source
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- a shared service reads the instance bound for its component itself, never a facade (each of its instances one a resolution of what its make read): its value that instance's for good
    const over = source.label()
    return { over: () => over }
  }),
) {}

/** The player's service over Feed, which its readers below read: made again with Feed. */
class Relay extends Service<Relay>()(
  "compose/Relay",
  //
  Effect.map(Feed, (feed) => ({ over: feed.over })),
) {}

/** A reader of the relay that cannot be made over the fast source. */
class Fragile extends Service<Fragile>()(
  "compose/Fragile",
  //
  Effect.flatMap(Relay, (relay) =>
    relay.over() === "fast"
      ? Effect.die(new Error("no fragile panel over the fast source"))
      : Effect.as(living(`fragile via ${relay.over()}`), { via: relay.over() }),
  ),
) {}

/** A reader of the relay, made over either. */
class Steady extends Service<Steady>()(
  "compose/Steady",
  //
  Effect.gen(function* () {
    const relay = yield* Relay
    const via = relay.over()
    yield* living(`steady via ${via}`)
    return { via }
  }),
) {}

/** What a boundary below shows: its children, or what failed in them, under its name. */
interface BoundaryProps {
  readonly name: string
  readonly children: ReactNode
}

/** A React error boundary: a class, as React has no function form of one. */
class Boundary extends Component<BoundaryProps, { readonly failed: string | undefined }> {
  static getDerivedStateFromError(error: unknown): { readonly failed: string } {
    return { failed: error instanceof Error ? error.message : String(error) }
  }

  override state: { readonly failed: string | undefined } = { failed: undefined }

  override render(): ReactNode {
    const { failed } = this.state
    const { name, children } = this.props
    return failed === undefined ? children : <p>{`${name} failed: ${failed}`}</p>
  }
}

function FragilePartView(): JSX.Element {
  return <p>{`fragile via ${FragilePart.useService(Fragile).via}`}</p>
}
const FragilePart = pipe(FragilePartView, withComponentProviders(Fragile))

function SteadyPartView(): JSX.Element {
  return <p>{`steady via ${SteadyPart.useService(Steady).via}`}</p>
}
const SteadyPart = pipe(SteadyPartView, withComponentProviders(Steady))

/** Source bound by its caller's props, Feed over it, its relay; two readers below. */
function PlayerView(): JSX.Element {
  return (
    <>
      <Boundary name="fragile">
        <FragilePart />
      </Boundary>
      <SteadyPart />
    </>
  )
}
const Player = pipe(
  PlayerView,
  withRootProviders(({ configure }, props: { readonly fast: boolean }) => [
    configure(Source, { service: props.fast ? FastSource : SlowSource }),
    Feed,
  ]),
  withComponentProviders(Relay),
)

/** The player, its source fast or slow, under a boundary of its own. */
const page = (fast: boolean): JSX.Element => (
  <Boundary name="player">
    <Player fast={fast} />
  </Boundary>
)

describe("a reader made again as a service it read is made again", () => {
  it("fails at the reader, the others made again, the replaced build let go", async () => {
    // React reports the failure caught on the console as well.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(page(false), {
      wrapper: testRootWith(Layer.succeed(Lives, { closed })),
    })
    expect(screen.getByText("fragile via slow")).toBeDefined()
    expect(screen.getByText("steady via slow")).toBeDefined()
    rerender(page(true))
    // Its readers told in a microtask after the provider's commit (Frames' readAgainFrom).
    await act(async () => {
      await Promise.resolve()
    })
    // The reader's own boundary caught it; the provider stands, its other reader made again.
    expect(
      screen.getByText(/^fragile failed: .*no fragile panel over the fast source/u),
    ).toBeDefined()
    expect(screen.queryByText(/^player failed/u)).toBeNull()
    expect(screen.getByText("steady via fast")).toBeDefined()
    // The reader's build replaced let go a moment later, as a build made again is.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200)
    })
    expect(closed).toHaveBeenCalledWith("steady via slow")
  })
})

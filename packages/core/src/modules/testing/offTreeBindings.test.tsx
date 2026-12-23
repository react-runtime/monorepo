import { useAtomValue } from "@effect/atom-react"
import { act, cleanup, render, screen } from "@testing-library/react"
import { Effect, pipe, Stream, SubscriptionRef, type Scope } from "effect"
import type { Atom } from "effect/reactivity"
import type { JSX } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  ScopedRuntime,
  Service,
  withComponentProviders,
  withOffTreeComponent,
} from "#/modules/compose"
import { standalone, TestRoot } from "./testing.ts"

// A dependency on a component above that an abstract service's classes have or have not, dropped
// or added lazily as a component service's abstract class gets different dependents, a story
// composed with an off-tree component nothing references yet: Owner binds Feed to LiveFeed, which
// reads Hub's service from above, or to StaticFeed, which reads nothing, as its props say, so its
// dependency on Hub's service is added and dropped as they change. Hub's service is made with
// Hub's instance, as a component's own services are (shared services alone wait for a read), once,
// and kept while Hub is drawn or named off-tree, each live feed reading it; a story of Reader names
// Hub off-tree whatever Owner's props pick first, as the types require (Owner marks Hub's service).

// The letting-go waits on a fake clock: only setTimeout and clearTimeout faked, what the scope
// tree lets a node go with, and the clock kept moving with real time, so user events, findBy and
// waitFor run as before; a helper advances it past the wait at once.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true })
})

afterEach(() => {
  cleanup()
  told.mockClear()
  vi.useRealTimers()
})

/** Every build and close below, in order: "built NAME ID", "closed NAME ID". */
const told = vi.fn<(event: string) => void>()

/** What every service below is: its name, and its instance's id. */
interface Named {
  readonly name: string
  readonly id: string
}

/** An instance named `name`, told built and closed, with an id of its own. */
const instance = (name: string): Effect.Effect<Named, never, Scope.Scope> =>
  Effect.gen(function* () {
    const id = crypto.randomUUID().slice(0, 8)
    told(`built ${name} ${id}`)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        told(`closed ${name} ${id}`)
      }),
    )
    return { name, id }
  })

/** Hub's own service, which a live feed reads from above. */
class HubService extends Service<HubService>()(
  "testing/HubService",
  //
  instance("hub"),
) {}

/**
 * What a feed is: its name, an atom (an abstract service's shape holds atoms, functions
 * and objects of them, which follow the class swapped in behind its facade).
 */
interface Fed {
  readonly name: Atom.Atom<string>
}

/** A feed named `name`: an instance, told built and closed, its name an atom. */
const feedNamed = (name: string): Effect.Effect<Fed, never, Scope.Scope | ScopedRuntime> =>
  Effect.gen(function* () {
    yield* instance(name)
    const runtime = yield* ScopedRuntime
    return { name: yield* runtime.make(name) }
  })

/** What Owner hands Reader: a feed, live over Hub or static. */
abstract class Feed extends Service<Feed, Fed>()("testing/Feed") {}

/** A feed reading Hub's service. */
class LiveFeed extends Service<LiveFeed>()(
  "testing/LiveFeed",
  //
  Effect.flatMap(HubService, (hub) => feedNamed(`live over ${hub.id}`)),
) {}

/** A feed reading nothing. */
class StaticFeed extends Service<StaticFeed>()(
  "testing/StaticFeed",
  //
  feedNamed("static"),
) {}

/** Reader's service: the feed Owner binds, read from above. */
class ReaderService extends Service<ReaderService>()(
  "testing/ReaderService",
  //
  Effect.map(Feed, (feed) => ({ feed: feed.name })),
) {}

function ReaderView(): JSX.Element {
  return <p>{`reader: ${useAtomValue(Reader.useService(ReaderService).feed)}`}</p>
}

/** Reads the feed from above. */
const Reader = pipe(ReaderView, withComponentProviders(ReaderService))

/** Owner's props: whether its feed is live. */
interface OwnerProps {
  readonly live: boolean
}

function OwnerView(_: OwnerProps): JSX.Element {
  return <Reader />
}

/** Binds Feed for its instance as its props say: live (over Hub) or static. */
const Owner = pipe(
  OwnerView,
  withComponentProviders(({ configure }, props: OwnerProps) =>
    configure(Feed, { service: props.live ? LiveFeed : StaticFeed }),
  ),
)

function HubView({ live }: OwnerProps): JSX.Element {
  return <Owner live={live} />
}

/** Provides HubService, Owner drawn in it. */
const Hub = pipe(HubView, withComponentProviders(HubService))

/** Where it is drawn: Owner and Hub in the app's tree, or named off-tree in a story of Reader. */
type Where = "the app's tree" | "a story"

/**
 * Reader drawn `where`, Owner's `live` following `live` (a ref the test sets): in the app's tree
 * by Hub's props, in a story by Owner's changes (withOffTreeComponent's third argument).
 */
const drawn = (where: Where, strict: boolean) => {
  const live = Effect.runSync(SubscriptionRef.make(false))
  const Story = pipe(
    Reader,
    withOffTreeComponent(Hub, { live: false }),
    withOffTreeComponent(Owner, { live: false }, () =>
      Stream.map(SubscriptionRef.changes(live), (now) => ({ live: now })),
    ),
    standalone(),
  )
  const ui = (now: boolean): JSX.Element =>
    where === "a story" ? (
      <Story />
    ) : (
      <TestRoot>
        <Hub live={now} />
      </TestRoot>
    )
  const view = render(ui(false), { reactStrictMode: strict })
  return {
    live: async (now: boolean) => {
      view.rerender(ui(now))
      await act(async () => {
        Effect.runSync(SubscriptionRef.set(live, now))
        await Promise.resolve()
      })
    },
    unmount: view.unmount,
  }
}

/** The events told, as told. */
const events = (): ReadonlyArray<string> => told.mock.calls.map(([event]) => event)

/** The instances of `name` built, by id, in order. */
const builtIds = (name: string): ReadonlyArray<string> =>
  events()
    .filter((event) => event.startsWith(`built ${name} `))
    .map((event) => event.slice(`built ${name} `.length))

/** Whether instance `id` of `name` was closed. */
const closed = (name: string, id: string): boolean => events().includes(`closed ${name} ${id}`)

/** What Reader shows: its feed's name. */
const shows = (): string => screen.getByText(/^reader: /u).textContent

/** Past letting go (a second). */
const lettingGo = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1100)
  })
}

describe.each([
  ["the app's tree", false],
  ["the app's tree", true],
  ["a story", false],
  ["a story", true],
] as const)("the feed Owner binds by its props, in %s (StrictMode: %s)", (where, strict) => {
  it("adds and drops the live feed's dependency on Hub's service as Owner's props flip, Hub's made once", async () => {
    const scene = drawn(where, strict)
    // Static first: Hub's service made with Hub's instance, read by nothing yet.
    expect(shows()).toBe("reader: static")
    const [hub] = builtIds("hub")
    expect(hub).toBeDefined()
    expect(builtIds(`live over ${String(hub)}`)).toStrictEqual([])
    // Live: the live feed made over Hub's service, swapped in behind the facade Reader read.
    await scene.live(true)
    expect(builtIds("hub")).toStrictEqual([hub])
    expect(shows()).toBe(`reader: live over ${String(hub)}`)
    const [live] = builtIds(`live over ${String(hub)}`)
    // Static again: the live feed let go after its time, Hub's service kept with Hub.
    await scene.live(false)
    expect(shows()).toBe("reader: static")
    await lettingGo()
    expect(closed(`live over ${String(hub)}`, String(live))).toBe(true)
    expect(closed("hub", String(hub))).toBe(false)
    // Live again: a live feed anew, over the same Hub service.
    await scene.live(true)
    expect(shows()).toBe(`reader: live over ${String(hub)}`)
    expect(builtIds("hub")).toHaveLength(1)
    expect(builtIds(`live over ${String(hub)}`)).toHaveLength(2)
    scene.unmount()
    await lettingGo()
    // Everything let go with the root.
    expect(events().filter((event) => event.startsWith("built "))).toHaveLength(
      events().filter((event) => event.startsWith("closed ")).length,
    )
  })
})

describe("a story of Reader", () => {
  it("names Hub off-tree whatever Owner's props pick first: refused by type and by lint without it", () => {
    // Owner reads HubService from above, which a live feed reads: a story naming Owner alone is
    // refused even though Owner's stub picks the static feed, which reads nothing of Hub's, by its
    // types (at the step naming Owner, none named in front of it providing it) and by
    // standalone-covers-descendants, whose report the disable below holds to (an unused one fails
    // the lint).
    const Lacking = pipe(
      Reader,
      // @ts-expect-error -- HubService, which Owner reads from above, provided by no component named off-tree in front of it
      withOffTreeComponent(Owner, { live: false }),
      // react-runtime-lint-disable-next-line react-runtime/standalone-covers-descendants -- reported, as pinned: name Hub off-tree
      standalone(),
    )
    expect(Lacking).toBeDefined()
  })
})

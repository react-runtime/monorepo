import { RegistryProvider, useAtomValue } from "@effect/atom-react"
import { act, cleanup, render, screen } from "@testing-library/react"
import { Cause, Context, Effect, Layer, pipe, type Scope } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { JSX } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { testRootWith } from "#/modules/testing"
import { Service } from "./Service.ts"
import { ScopedRuntime } from "./runtime.ts"
import { withComponentProviders, withRootProviders } from "./withComponentProviders.tsx"

// A tag bound in withRootProviders: a shared service holding a tag is declared in the same
// withRootProviders, whose entry defines the layer created or resolved if it already exists; a
// component far away depending on the same shared service with the same tag reuses it only when
// the layer bound to the tag matches, on any number of levels. The class made for the app
// or found alive by its class, read as the tag by what is built for the declaring component alone,
// and what read it shared only with a component binding it the same way.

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

/** Where the services below tell they were built and closed: a root service of the test's. */
class Lives extends Context.Service<
  Lives,
  { readonly built: (name: string) => void; readonly closed: (name: string) => void }
>()("@react-runtime/core/compose/rootBound.test/Lives") {}

/** `name` told built to Lives, and closed as its scope closes. */
const living = (name: string): Effect.Effect<void, never, Lives | Scope.Scope> =>
  Effect.gen(function* () {
    const lives = yield* Lives
    lives.built(name)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        lives.closed(name)
      }),
    )
  })

/** What a transport is: its name. */
interface Transported {
  readonly name: string
}

/** The tag: Effect's own, no make. */
class Transport extends Context.Service<Transport, Transported>()(
  "@react-runtime/core/compose/rootBound.test/Transport",
) {}

/** A shared service implementing Transport. */
class HttpTransport extends Service<HttpTransport>()(
  "compose/HttpTransport",
  //
  Effect.as(living("http"), { name: "http" }),
) {}

/** Another shared service implementing Transport. */
class OfflineTransport extends Service<OfflineTransport>()(
  "compose/OfflineTransport",
  //
  Effect.as(living("offline"), { name: "offline" }),
) {}

/** A shared service reading Transport in its make. */
class Feed extends Service<Feed>()(
  "compose/Feed",
  //
  Effect.gen(function* () {
    const { name } = yield* Transport
    yield* living(`feed over ${name}`)
    return { over: name }
  }),
) {}

/** A shared service reading Feed: Transport two levels down. */
class Board extends Service<Board>()(
  "compose/Board",
  //
  Effect.gen(function* () {
    const { over } = yield* Feed
    yield* living(`board over ${over}`)
    return { over }
  }),
) {}

/** A shared service reading nothing of Transport. */
class Plain extends Service<Plain>()(
  "compose/Plain",
  //
  Effect.as(living("plain"), { plain: true }),
) {}

/** A component's service reading Board and, through its component's binding, Transport. */
class Shows extends Service<Shows>()(
  "compose/Shows",
  //
  Effect.gen(function* () {
    const board = yield* Board
    const transport = yield* Transport
    yield* Plain
    return { board: board.over, transport: transport.name }
  }),
) {}

function HttpStationView(): JSX.Element {
  const shows = HttpStation.useService(Shows)
  return <p>{`http station: board over ${shows.board}, transport ${shows.transport}`}</p>
}
const HttpStation = pipe(
  HttpStationView,
  withRootProviders(({ configure }) => [
    configure(Transport, { service: HttpTransport }),
    Feed,
    Board,
    Plain,
  ]),
  withComponentProviders(Shows),
)

function OfflineStationView(): JSX.Element {
  const shows = OfflineStation.useService(Shows)
  return <p>{`offline station: board over ${shows.board}, transport ${shows.transport}`}</p>
}
const OfflineStation = pipe(
  OfflineStationView,
  withRootProviders(({ configure }) => [
    configure(Transport, { service: OfflineTransport }),
    Feed,
    Board,
    Plain,
  ]),
  withComponentProviders(Shows),
)

/** A component's service reading HttpTransport by its class. */
class ShowsHttp extends Service<ShowsHttp>()(
  "compose/ShowsHttp",
  //
  Effect.map(HttpTransport, (http) => ({ name: http.name })),
) {}
function DirectHttpView(): JSX.Element {
  return <p>{`direct ${DirectHttp.useService(ShowsHttp).name}`}</p>
}
const DirectHttp = pipe(
  DirectHttpView,
  withRootProviders(HttpTransport),
  withComponentProviders(ShowsHttp),
)

/** Feed and Board declared, Transport bound nowhere in it: the types leave a plain tag unchecked. */
function UnboundView(): JSX.Element {
  return <p>{`unbound ${Unbound.useService(Shows).board}`}</p>
}
const Unbound = pipe(
  UnboundView,
  withRootProviders(Feed, Board, Plain),
  withComponentProviders(Shows),
)

/** A shared service reading Transport in an atom alone, as it is read. */
class LazyFeed extends Service<LazyFeed>()(
  "compose/LazyFeed",
  //
  Effect.flatMap(ScopedRuntime, (runtime) =>
    Effect.map(runtime.atom(Effect.map(Transport, (transport) => transport.name)), (via) => ({
      via,
    })),
  ),
) {}

/** A shared service reading Feed, which read Transport, in an atom alone. */
class LazyBoard extends Service<LazyBoard>()(
  "compose/LazyBoard",
  //
  Effect.flatMap(ScopedRuntime, (runtime) =>
    Effect.map(runtime.atom(Effect.map(Feed, (feed) => feed.over)), (via) => ({ via })),
  ),
) {}

/** A component's service handing on LazyFeed's and LazyBoard's atoms. */
class ShowsLazy extends Service<ShowsLazy>()(
  "compose/ShowsLazy",
  //
  Effect.gen(function* () {
    const feed = yield* LazyFeed
    const board = yield* LazyBoard
    return { feed: feed.via, board: board.via }
  }),
) {}

/** What an atom came to: its value, else the words of its failure. */
const shown = (result: AsyncResult.AsyncResult<string, unknown>): string =>
  AsyncResult.isSuccess(result)
    ? result.value
    : AsyncResult.isFailure(result)
      ? String(Cause.squash(result.cause))
      : "waiting"

function LazyStationView(): JSX.Element {
  const lazy = LazyStation.useService(ShowsLazy)
  return (
    <>
      <p>{`lazy feed: ${shown(useAtomValue(lazy.feed))}`}</p>
      <p>{`lazy board: ${shown(useAtomValue(lazy.board))}`}</p>
    </>
  )
}
const LazyStation = pipe(
  LazyStationView,
  withRootProviders(({ configure }) => [
    configure(Transport, { service: HttpTransport }),
    Feed,
    LazyFeed,
    LazyBoard,
  ]),
  withComponentProviders(ShowsLazy),
)

/** Feed over Transport, bound with includeIf. */
function ConditionalBindingView(): JSX.Element {
  return <p>{`conditional ${ConditionalBinding.useService(Shows).board}`}</p>
}
const ConditionalBinding = pipe(
  ConditionalBindingView,
  withRootProviders(({ configure }, props: { readonly live: boolean }) => [
    configure(Transport, { service: HttpTransport, includeIf: props.live }),
    Feed,
    Board,
    Plain,
  ]),
  withComponentProviders(Shows),
)

/** Nothing drawn: what the types refuse below. */
function RefusedView(): JSX.Element {
  return <p>refused</p>
}

// A class whose shape is not the tag's.
export const Mismatched = pipe(
  RefusedView,
  withRootProviders(({ configure }) =>
    // @ts-expect-error -- Plain's make makes no Transported
    configure(Transport, { service: Plain }),
  ),
)

// A shared service's own class bound as a tag.
export const ServiceAsTag = pipe(
  RefusedView,
  withRootProviders(({ configure }) =>
    // @ts-expect-error -- Feed is a service of its own: declare it itself
    configure(Feed, { service: HttpTransport }),
  ),
)

/** The http station, and the offline one beside it while `offline`. */
const stations = (offline: boolean): JSX.Element => (
  <>
    <HttpStation />
    {offline && <OfflineStation />}
  </>
)

/** A root telling what was built and closed. */
const rootTelling = (built: (name: string) => void, closed: (name: string) => void) =>
  testRootWith(Layer.succeed(Lives, { built, closed }))

/** What was built, in order of its words. */
const builds = (built: ReturnType<typeof vi.fn<(name: string) => void>>): ReadonlyArray<string> =>
  built.mock.calls.flat().toSorted((a, b) => a.localeCompare(b))

/** Past an instance's letting go, on the fake clock: the scope tree's default. */
const lettingGo = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1100)
  })
}

describe("a tag bound in withRootProviders", () => {
  it("is read through its declaration, as the class it binds, at every level", () => {
    const built = vi.fn<(name: string) => void>()
    render(<HttpStation />, { wrapper: rootTelling(built, vi.fn<(name: string) => void>()) })
    expect(screen.getByText("http station: board over http, transport http")).toBeInTheDocument()
    expect(builds(built)).toStrictEqual(["board over http", "feed over http", "http", "plain"])
  })

  it("shares what read it with a component binding it to the same class", () => {
    const built = vi.fn<(name: string) => void>()
    render(
      <>
        <HttpStation />
        <HttpStation />
      </>,
      { wrapper: rootTelling(built, vi.fn<(name: string) => void>()) },
    )
    expect(builds(built)).toStrictEqual(["board over http", "feed over http", "http", "plain"])
  })

  it("builds what read it again for a component binding it to another class, on every level", () => {
    const built = vi.fn<(name: string) => void>()
    render(
      <>
        <HttpStation />
        <OfflineStation />
      </>,
      { wrapper: rootTelling(built, vi.fn<(name: string) => void>()) },
    )
    expect(screen.getByText("http station: board over http, transport http")).toBeInTheDocument()
    expect(
      screen.getByText("offline station: board over offline, transport offline"),
    ).toBeInTheDocument()
    // Each class one instance; what read Transport, and what read that, one a binding.
    expect(builds(built)).toStrictEqual([
      "board over http",
      "board over offline",
      "feed over http",
      "feed over offline",
      "http",
      "offline",
      "plain",
    ])
  })

  it("makes the class it binds, or finds it alive", () => {
    const built = vi.fn<(name: string) => void>()
    render(
      <>
        <DirectHttp />
        <HttpStation />
      </>,
      { wrapper: rootTelling(built, vi.fn<(name: string) => void>()) },
    )
    expect(screen.getByText("direct http")).toBeInTheDocument()
    expect(builds(built)).toStrictEqual(["board over http", "feed over http", "http", "plain"])
  })

  it("is found through a declaration alone, never by the tag", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() =>
      render(
        <>
          <HttpStation />
          <Unbound />
        </>,
        {
          wrapper: rootTelling(vi.fn<(name: string) => void>(), vi.fn<(name: string) => void>()),
        },
      ),
    ).toThrow(
      /Feed, provided for the app by \S+, reads \S+rootBound\.test\/Transport, which nothing it is built over provides/u,
    )
  })

  it("lets go of what one binding made with the last component binding so", async () => {
    const built = vi.fn<(name: string) => void>()
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(stations(true), { wrapper: rootTelling(built, closed) })
    rerender(stations(false))
    await lettingGo()
    expect(closed.mock.calls.flat()).toStrictEqual([
      "board over offline",
      "feed over offline",
      "offline",
    ])
  })

  it("is read by a shared service in its make alone, as are services that read it", async () => {
    render(
      <RegistryProvider>
        <LazyStation />
      </RegistryProvider>,
      { wrapper: rootTelling(vi.fn<(name: string) => void>(), vi.fn<(name: string) => void>()) },
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(
      screen.getByText(
        /^lazy feed: .*compose\/LazyFeed, provided for the app, reads \S+rootBound\.test\/Transport after its make \(in an atom\)/u,
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        /^lazy board: .*compose\/LazyBoard, provided for the app, reads \S+Feed after its make \(in an atom\), and \S+Feed depends on what \S+ binds/u,
      ),
    ).toBeInTheDocument()
  })

  it("takes no includeIf when a shared service declared beside it reads it, refused at run time", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() =>
      render(<ConditionalBinding live />, {
        wrapper: rootTelling(vi.fn<(name: string) => void>(), vi.fn<(name: string) => void>()),
      }),
    ).toThrow(
      /Feed, provided for the app, depends on \S+rootBound\.test\/Transport, which \S+ declares with includeIf/u,
    )
  })
})

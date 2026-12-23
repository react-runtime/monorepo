/* react-runtime-lint-disable react-runtime/standalone-covers-descendants -- these tests pin the harness's own refusals: stories lacking a component on purpose */
import { useAtomValue } from "@effect/atom-react"
import { cleanup, render, screen } from "@testing-library/react"
import { userEvent } from "@testing-library/user-event"
import { Context, Effect, Option, pipe, SubscriptionRef } from "effect"
import {
  createElement,
  StrictMode,
  useState,
  type ComponentType,
  type JSX,
  type ReactNode,
} from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  optionalService,
  ScopedRuntime,
  Service,
  withComponentProviders,
  withOffTreeComponent,
  withProps,
  withRootProviders,
} from "#/modules/compose"
import { propsRef } from "#/modules/tree"
import { standalone } from "./testing.ts"

// The standalone harness: a story's pipe over a composed component, the components its story
// names off-tree (withOffTreeComponent) built as they are in the
// app, from their own pipes and the props given them, what the component reads from above found
// there; refused by type until those cover what it and they read from above and what nothing makes
// is in its layer.

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** Each build and release of the services below, by name. */
const built = vi.fn<(name: string) => void>()
const released = vi.fn<(name: string) => void>()

/** `name`'s instance: an id, telling its build and its release. */
const counted = (name: string) =>
  Effect.gen(function* () {
    built(name)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        released(name)
      }),
    )
    return { id: crypto.randomUUID() }
  })

/** A shared service the page declares and its service reads. */
class Clock extends Service<Clock>()(
  "testing/Clock",
  //
  counted("clock"),
) {}

/** A shared service a room includes while it is lit (includeIf). */
class Lamp extends Service<Lamp>()(
  "testing/Lamp",
  //
  counted("lamp"),
) {}

/**
 * A library's service with no layer: the app binds it to a class of its own where it is read
 * (withRootProviders), its configuration as an app's socket is.
 */
class Endpoint extends Context.Service<Endpoint, { readonly url: string }>()(
  "@react-runtime/core/testing/standalone.test/Endpoint",
) {}

/** The app's endpoint, which the fetcher binds the library's to. */
class AppEndpoint extends Service<AppEndpoint>()(
  "testing/AppEndpoint",
  //
  Effect.succeed({ url: "https://example.test" }),
) {}

/** The app's service: its component's props, an `app` name. */
class AppService extends Service<AppService>()(
  "testing/AppService",
  //
  Effect.gen(function* () {
    const { app } = yield* SubscriptionRef.get(yield* propsRef<{ readonly app: string }>())
    const own = yield* counted("app")
    return { app, id: own.id }
  }),
) {}

/** The app, never drawn off-tree: its pipe is what the harness reads. */
function AppView(): JSX.Element {
  return <p>app</p>
}
const App = pipe(AppView, withProps<{ readonly app: string }>(), withComponentProviders(AppService))

/** The page's service: its component's props, the app's service and the clock. */
class PageService extends Service<PageService>()(
  "testing/PageService",
  //
  Effect.gen(function* () {
    const { id } = yield* SubscriptionRef.get(yield* propsRef<{ readonly id: string }>())
    const app = yield* AppService
    const clock = yield* Clock
    const own = yield* counted("page")
    return { id, app: app.app, clock: clock.id, own: own.id }
  }),
) {}

/** The page, below the app: what it reads of it marked, the clock it declares. */
function PageView(): JSX.Element {
  return <p>page</p>
}
const Page = pipe(
  PageView,
  withProps<{ readonly id: string }>(),
  withRootProviders(Clock),
  withComponentProviders(PageService),
)

/** The editor's service, under the page: the page's. */
class EditorService extends Service<EditorService>()(
  "testing/EditorService",
  //
  Effect.map(PageService, (page) => ({ page })),
) {}

/** The editor: what it reads of the page above it. */
function EditorView(): JSX.Element {
  const { page } = Editor.useService(EditorService)
  return <p>{`editor of ${page.id} in ${page.app}`}</p>
}
const Editor = pipe(EditorView, withComponentProviders(EditorService))

/** The editor's own clock reader, declaring the clock itself. */
class TimedService extends Service<TimedService>()(
  "testing/TimedService",
  //
  Effect.gen(function* () {
    const page = yield* PageService
    const clock = yield* Clock
    return { same: clock.id === page.clock }
  }),
) {}

/** An editor reading the clock too: its clock and the page's one instance. */
function TimedView(): JSX.Element {
  return <p>{`one clock ${String(Timed.useService(TimedService).same)}`}</p>
}
const Timed = pipe(TimedView, withRootProviders(Clock), withComponentProviders(TimedService))

/** A service reading the library's Endpoint. */
class Fetching extends Service<Fetching>()(
  "testing/Fetching",
  //
  Effect.map(Endpoint, (endpoint) => ({ url: endpoint.url })),
) {}

/** The fetcher, providing Fetching; it takes no props. */
function FetcherView(): JSX.Element {
  return <p>fetcher</p>
}
const Fetcher = pipe(
  FetcherView,
  withRootProviders(({ configure }) => [configure(Endpoint, { service: AppEndpoint })]),
  withComponentProviders(Fetching),
)

/** A component's service over Fetching, which it marks upstream. */
class Above extends Service<Above>()(
  "testing/Above",
  //
  Effect.map(Fetching, (fetching) => ({ url: fetching.url })),
) {}

/** What the endpoint reached. */
function BelowView(): JSX.Element {
  return <p>{`below ${Below.useService(Above).url}`}</p>
}
const Below = pipe(BelowView, withComponentProviders(Above))

/** A component marking nothing. */
function PlainView({ label }: { readonly label: string }): JSX.Element {
  return <p>{`plain ${label}`}</p>
}

/** A shelf's service: its props, and the clock. */
class ShelfService extends Service<ShelfService>()(
  "testing/ShelfService",
  //
  Effect.gen(function* () {
    const { shelf } = yield* SubscriptionRef.get(yield* propsRef<{ readonly shelf: string }>())
    const clock = yield* Clock
    const own = yield* counted("shelf")
    return { shelf, clock: clock.id, id: own.id }
  }),
) {}

/** The shelf the books are on, providing their shelf's service. */
function ShelfView(): JSX.Element {
  return <p>shelf</p>
}
const Shelf = pipe(
  ShelfView,
  withProps<{ readonly shelf: string }>(),
  withRootProviders(Clock),
  withComponentProviders(ShelfService),
)

/** A book's service, reading its shelf's from above. */
class BookService extends Service<BookService>()(
  "testing/BookService",
  //
  Effect.map(ShelfService, (shelf) => ({ shelf })),
) {}

/** A book: the shelf it is on. */
function BookView(): JSX.Element {
  const { shelf } = Book.useService(BookService)
  return <li>{`book on ${shelf.shelf} ${shelf.id}`}</li>
}
const Book = pipe(BookView, withComponentProviders(BookService))

/** A panel drawing books, a third once asked: the books' shelf no type of the panel's sees. */
function PanelView(): JSX.Element {
  const [more, setMore] = useState(false)
  return (
    <ul>
      <Book />
      <Book />
      {more ? (
        <Book />
      ) : (
        <button
          type="button"
          onClick={() => {
            setMore(true)
          }}
        >
          more
        </button>
      )}
    </ul>
  )
}

/**
 * A room's service, reading the lamp its room includes while lit optionally (a service with
 * includeIf is always typed as optional): whether it is lit, an atom over it.
 */
class RoomService extends Service<RoomService>()(
  "testing/RoomService",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const lamp = yield* optionalService(Lamp)
    return { lit: yield* runtime.make((get) => Option.isSome(get(lamp))) }
  }),
) {}

/** The room: the lamp included on a condition over its props. */
function RoomView(): JSX.Element {
  return <p>room</p>
}
const Room = pipe(
  RoomView,
  withProps<{ readonly lit: boolean }>(),
  withRootProviders(({ configure }, props: { readonly lit: boolean }) =>
    configure(Lamp, { includeIf: props.lit }),
  ),
  withComponentProviders(RoomService),
)

/** A chair's service, reading its room's. */
class ChairService extends Service<ChairService>()(
  "testing/ChairService",
  //
  Effect.map(RoomService, (room) => ({ room })),
) {}

/** A chair in the room. */
function ChairView(): JSX.Element {
  return (
    <p>{`chair in a lit room: ${String(useAtomValue(Chair.useService(ChairService).room.lit))}`}</p>
  )
}
const Chair = pipe(ChairView, withComponentProviders(ChairService))

/** A frame drawing what it is handed (children), which the lint rule follows where it is drawn. */
function FrameView({ children }: { readonly children?: ReactNode }): JSX.Element {
  return <div>{children}</div>
}

/** Components picked by name as the app runs: what no lint rule follows (a map read by a key). */
const PARTS: ReadonlyMap<string, ComponentType> = new Map([["book", Book]])

/** A component drawing the part its props name, picked at run time. */
function PickedView({ part }: { readonly part: string }): JSX.Element {
  return createElement(PARTS.get(part) ?? FrameView)
}

/** Two compositions providing one service. */
class TwinService extends Service<TwinService>()(
  "testing/TwinService",
  //
  Effect.sync(() => ({ twin: true })),
) {}
function LeftTwinView(): JSX.Element {
  return <p>left</p>
}
const LeftTwin = pipe(LeftTwinView, withComponentProviders(TwinService))
function RightTwinView(): JSX.Element {
  return <p>right</p>
}
const RightTwin = pipe(RightTwinView, withComponentProviders(TwinService))

/** A service reading the twins' from above. */
class TwinnedService extends Service<TwinnedService>()(
  "testing/TwinnedService",
  //
  Effect.map(TwinService, (twin) => ({ twin })),
) {}
function TwinnedView(): JSX.Element {
  return <p>{`twinned ${String(Twinned.useService(TwinnedService).twin.twin)}`}</p>
}
const Twinned = pipe(TwinnedView, withComponentProviders(TwinnedService))

/** A service no composition loaded here provides. */
class OrphanService extends Service<OrphanService>()(
  "testing/OrphanService",
  //
  Effect.sync(() => ({ orphan: true })),
) {}

/** A service reading the orphan's from above. */
class OrphanedService extends Service<OrphanedService>()(
  "testing/OrphanedService",
  //
  Effect.map(OrphanService, (orphan) => ({ orphan })),
) {}
function OrphanedView(): JSX.Element {
  return <p>{`orphaned ${String(Orphaned.useService(OrphanedService).orphan.orphan)}`}</p>
}
const Orphaned = pipe(OrphanedView, withComponentProviders(OrphanedService))

describe(standalone, () => {
  it("refuses by type a drawing that lacks something, naming it", () => {
    const ready = pipe(
      Editor,
      withOffTreeComponent(App, { app: "demo" }),
      withOffTreeComponent(Page, { id: "p1" }),
      standalone(),
    )
    const noApp = pipe(
      Editor,
      // @ts-expect-error -- AppService: read from above by the page named, no component named off-tree in front of it provides it
      withOffTreeComponent(Page, { id: "p1" }),
      standalone(),
    )
    // Named innermost first: the page reads the app's service, the app named after it.
    const misordered = pipe(
      Editor,
      // @ts-expect-error -- AppService: read from above by the page named, the app named after it
      withOffTreeComponent(Page, { id: "p1" }),
      withOffTreeComponent(App, { app: "demo" }),
      standalone(),
    )
    const noPage = pipe(
      Editor,
      withOffTreeComponent(App, { app: "demo" }),
      // @ts-expect-error -- PageService: read from above, no component named off-tree provides it
      standalone(),
    )
    /* eslint-disable react-runtime/composition-order -- pipes no standalone() closes, refused by type or at run time */
    // @ts-expect-error -- the page's props, of their type
    const wrongProps = pipe(Editor, withOffTreeComponent(Page, { id: 1 }))
    // @ts-expect-error -- the page requires its id
    const noProps = pipe(Editor, withOffTreeComponent(Page))
    const noneRequired = pipe(Below, withOffTreeComponent(Fetcher))
    // Never called: withOffTreeComponent refuses it at run time too (below).
    const plain = () =>
      // @ts-expect-error -- a plain component composes no services to build off-tree
      pipe(Editor, withOffTreeComponent(PlainView))
    expect(plain).toThrow(/PlainView composes no services/u)
    /* eslint-enable react-runtime/composition-order */
    // What the fetcher's service reads of the app's, the fetcher declares: nothing left to the story.
    const fetched = pipe(Below, withOffTreeComponent(Fetcher), standalone())
    expect([
      ready,
      noApp,
      misordered,
      noPage,
      wrongProps,
      noProps,
      noneRequired,
      plain,
      fetched,
    ]).toHaveLength(9)
  })

  it("builds the services of the components named off-tree from their pipes, in the order named, outermost first", () => {
    built.mockClear()
    const Alone = pipe(
      Editor,
      withOffTreeComponent(App, { app: "demo" }),
      withOffTreeComponent(Page, { id: "p1" }),
      standalone(),
    )
    render(<Alone />)
    expect(screen.getByText("editor of p1 in demo")).toBeDefined()
    // The page's service and the app's it reads built once, the clock the page declares once.
    expect(
      built.mock.calls.map(([name]) => name).toSorted((a, b) => a.localeCompare(b)),
    ).toStrictEqual(["app", "clock", "page"])
  })

  it("hands a named component's services the shared services it declares, the drawn component's own instances", () => {
    const Alone = pipe(
      Timed,
      withOffTreeComponent(App, { app: "demo" }),
      withOffTreeComponent(Page, { id: "p1" }),
      standalone(),
    )
    render(<Alone />)
    expect(screen.getByText("one clock true")).toBeDefined()
  })

  it("includes a named component's shared services as its includeIf says over the props given it", () => {
    const Lit = pipe(Chair, withOffTreeComponent(Room, { lit: true }), standalone())
    render(<Lit />)
    expect(screen.getByText("chair in a lit room: true")).toBeDefined()
    cleanup()
    const Dark = pipe(Chair, withOffTreeComponent(Room, { lit: false }), standalone())
    render(<Dark />)
    expect(screen.getByText("chair in a lit room: false")).toBeDefined()
  })

  it("draws the app's root, the app's part as its components declare it: a library's service bound to the app's class", () => {
    const Alone = pipe(Below, withOffTreeComponent(Fetcher), standalone())
    render(<Alone />)
    expect(screen.getByText("below https://example.test")).toBeDefined()
  })

  it("draws a component marking nothing under a root of its own, with its caller's props", () => {
    const Alone = pipe(PlainView, standalone())
    render(<Alone label="alone" />)
    expect(screen.getByText("plain alone")).toBeDefined()
  })

  it("hands what a named component provides to the components drawn inside, one instance, a late one too", async () => {
    built.mockClear()
    const Alone = pipe(PanelView, withOffTreeComponent(Shelf, { shelf: "s1" }), standalone())
    const user = userEvent.setup()
    render(<Alone />)
    await user.click(screen.getByText("more"))
    const books = screen.getAllByText(/^book on s1 /u).map((book) => book.textContent)
    expect(books).toHaveLength(3)
    const distinct = new Set(books)
    expect(distinct.size).toBe(1)
    expect(built.mock.calls.filter(([name]) => name === "shelf")).toHaveLength(1)
  })

  it("names what a story lacks: a component drawn inside, or one named, reading from above what no component named provides", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const Shelfless = pipe(PanelView, standalone())
    expect(() => render(<Shelfless />)).toThrow(
      /reads \S+ShelfService, which nothing it is built over provides\..*Shelf \(the composition of ShelfView\) provides \S+ShelfService: .*withOffTreeComponent\(Shelf\)/su,
    )
    const Appless = pipe(
      Editor,
      // @ts-expect-error -- AppService: read from above by the page named, no component named off-tree in front of it provides it
      withOffTreeComponent(Page, { id: "p1" }),
      standalone(),
    )
    // Refused by type, its type never (an annotation narrows to it), drawn as any component.
    const AppDrawn = Appless as ComponentType
    expect(() => render(<AppDrawn />)).toThrow(
      /reads \S+AppService, which nothing it is built over provides\..*App \(the composition of AppView\) provides \S+AppService: .*withOffTreeComponent\(App\)/su,
    )
  })

  it("builds each named component's services once in StrictMode, and lets them go once it is gone", async () => {
    vi.useFakeTimers()
    try {
      built.mockClear()
      released.mockClear()
      const Alone = pipe(
        Editor,
        withOffTreeComponent(App, { app: "demo" }),
        withOffTreeComponent(Page, { id: "p1" }),
        standalone(),
      )
      const { unmount } = render(
        <StrictMode>
          <Alone />
        </StrictMode>,
      )
      expect(screen.getByText("editor of p1 in demo")).toBeDefined()
      // Past the time an unclaimed set would be let go: one instance each, none let go.
      await vi.advanceTimersByTimeAsync(5000)
      expect(screen.getByText("editor of p1 in demo")).toBeDefined()
      expect(
        built.mock.calls.map(([name]) => name).toSorted((a, b) => a.localeCompare(b)),
      ).toStrictEqual(["app", "clock", "page"])
      expect(released).not.toHaveBeenCalled()
      unmount()
      await vi.advanceTimersByTimeAsync(5000)
      expect(
        released.mock.calls.map(([name]) => name).toSorted((a, b) => a.localeCompare(b)),
      ).toStrictEqual(["app", "clock", "page"])
    } finally {
      vi.useRealTimers()
    }
  })

  it("hands what a named component provides to the components drawn inside in StrictMode, one instance", async () => {
    built.mockClear()
    const Alone = pipe(PanelView, withOffTreeComponent(Shelf, { shelf: "s1" }), standalone())
    const user = userEvent.setup()
    render(
      <StrictMode>
        <Alone />
      </StrictMode>,
    )
    await user.click(screen.getByText("more"))
    const books = new Set(screen.getAllByText(/^book on s1 /u).map((book) => book.textContent))
    expect(books.size).toBe(1)
    expect(built.mock.calls.filter(([name]) => name === "shelf")).toHaveLength(1)
  })

  it("names the component to add off-tree when one picked at run time reads what nothing provides, which no lint rule sees", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    // The book is picked from a map as the story draws: neither the types nor the lint rule see it.
    const Picked = pipe(PickedView, standalone())
    expect(() => render(<Picked part="book" />)).toThrow(
      /BookService, made for withComponentProviders\(BookView\), reads \S+ShelfService, which nothing it is built over provides\..* An ancestor's service: Shelf \(the composition of ShelfView\) provides \S+ShelfService: draw it under that one, or, alone in a story \(standalone\), name it off-tree, withOffTreeComponent\(Shelf\), in front of the components it stands above \(outermost first\)\./u,
    )
    cleanup()
    // Named as the message says, it draws.
    const Shelved = pipe(PickedView, withOffTreeComponent(Shelf, { shelf: "s1" }), standalone())
    render(<Shelved part="book" />)
    expect(screen.getByText(/^book on s1 /u)).toBeDefined()
  })

  it("names the component to add off-tree for one handed to the story as a child, as the lint rule does", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const Framed = pipe(FrameView, standalone())
    expect(() =>
      render(
        <Framed>
          <Book />
        </Framed>,
      ),
    ).toThrow(
      /withOffTreeComponent\(Shelf\), in front of the components it stands above \(outermost first\)\./u,
    )
    cleanup()
    const Shelved = pipe(FrameView, withOffTreeComponent(Shelf, { shelf: "s1" }), standalone())
    render(
      <Shelved>
        <Book />
      </Shelved>,
    )
    expect(screen.getByText(/^book on s1 /u)).toBeDefined()
  })

  it("names every composition providing what is read, or says none is loaded", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const Framed = pipe(FrameView, standalone())
    expect(() =>
      render(
        <Framed>
          <Twinned />
        </Framed>,
      ),
    ).toThrow(
      /LeftTwin \(the composition of LeftTwinView\), RightTwin \(the composition of RightTwinView\) each provide \S+TwinService: .*name one off-tree \(withOffTreeComponent\)/u,
    )
    cleanup()
    expect(() =>
      render(
        <Framed>
          <Orphaned />
        </Framed>,
      ),
    ).toThrow(
      /no composition providing \S+testing\/OrphanService is loaded here \(its module imported nowhere yet: the lint rule standalone-covers-descendants finds it in the project's files\)/u,
    )
    // Drawn as the message says, under either twin.
    cleanup()
    const Twins = pipe(FrameView, withOffTreeComponent(LeftTwin), standalone())
    render(
      <Twins>
        <Twinned />
      </Twins>,
    )
    expect(screen.getByText("twinned true")).toBeDefined()
    expect(RightTwin).toBeDefined()
  })

  it("lets what it built go once it is gone", async () => {
    vi.useFakeTimers()
    try {
      released.mockClear()
      const Alone = pipe(
        Editor,
        withOffTreeComponent(App, { app: "demo" }),
        withOffTreeComponent(Page, { id: "p1" }),
        standalone(),
      )
      const { unmount } = render(<Alone />)
      unmount()
      await vi.advanceTimersByTimeAsync(5000)
      expect(
        released.mock.calls.map(([name]) => name).toSorted((a, b) => a.localeCompare(b)),
      ).toStrictEqual(["app", "clock", "page"])
    } finally {
      vi.useRealTimers()
    }
  })
})

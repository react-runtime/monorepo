import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { Effect, Layer, Option, pipe, type Scope } from "effect"
import type { Atom } from "effect/reactivity"
import { Component, StrictMode, type JSX, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { testRootWith } from "#/modules/testing"
import { optionalService } from "./optionalService.ts"
import { ScopedRuntime } from "./runtime.ts"
import { Service } from "./Service.ts"
import { withComponentProviders, withRootProviders } from "./withComponentProviders.tsx"

// A tag bound in withRootProviders, read through a facade its component instance keeps, over the
// variant it holds: shared services over the tag stay matched by variant and are still rebuilt,
// while that component's own services follow without rebuilds. When the component's props bind
// the tag to another class, its services keep their instances and their state, their atoms
// following the shared instance bound now.

/** Every build and close, in order. */
const told = vi.fn<(event: string) => void>()

/** The instances of Source each reader was handed, by the reader's name. */
const handed = vi.fn<(reader: string, source: Sourced) => void>()

// The letting-go waits on a fake clock: only setTimeout and clearTimeout faked, what the scope tree
// lets a node go with, and the clock kept moving with real time, so user events, findBy and waitFor
// run as before; a helper advances it past the wait at once.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true })
})

afterEach(() => {
  cleanup()
  told.mockClear()
  handed.mockClear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** The events told so far. */
const events = (): ReadonlyArray<string> => told.mock.calls.map(([event]) => event)

/** The events told so far starting `prefix`, in order. */
const eventsOf = (prefix: string): ReadonlyArray<string> =>
  events().filter((event) => event.startsWith(prefix))

/** `name` told built, and told closed as its scope closes. */
const living = (name: string): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function* () {
    told(`built ${name}`)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        told(`closed ${name}`)
      }),
    )
  })

/** A source: its name, the hits it took (its own state), and its label, read as it is called. */
interface Sourced {
  readonly name: Atom.Atom<string>
  readonly hits: Atom.Writable<number>
  readonly label: () => string
}

/** The interface, bound for the app by its component's props. */
abstract class Source extends Service<Source, Sourced>()("compose/Source") {}

/** A source named `name`, with a count of its own. */
const source = (name: string) =>
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    yield* living(name)
    return {
      name: yield* runtime.make(name),
      hits: yield* runtime.make(0),
      label: () => name,
    }
  })

class SlowSource extends Service<SlowSource>()(
  "compose/SlowSource",
  //
  source("slow"),
) {}

class FastSource extends Service<FastSource>()(
  "compose/FastSource",
  //
  source("fast"),
) {}

/** A source whose build fails. */
class BrokenSource extends Service<BrokenSource>()(
  "compose/BrokenSource",
  Effect.die(new Error("no broken source")),
) {}

/** A component's service over Source: a count of its own, a line, and sending, which hits it. */
class Sender extends Service<Sender>()(
  "compose/Sender",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const via = yield* Source
    handed("sender", via)
    yield* living("sender")
    const sent = yield* runtime.make(0)
    const shown = yield* runtime.make(
      (get) => `${get(via.name)} sent ${String(get(sent))} hits ${String(get(via.hits))}`,
    )
    const send = yield* runtime.fnSync((_: unknown, get) => {
      get.set(sent, get(sent) + 1)
      get.set(via.hits, get(via.hits) + 1)
    })
    return { shown, send }
  }),
) {}

/** Another component's service over Source, in the same step: the same facade. */
class Watcher extends Service<Watcher>()(
  "compose/Watcher",
  //
  Effect.gen(function* () {
    const via = yield* Source
    handed("watcher", via)
    yield* living("watcher")
    return { name: via.name }
  }),
) {}

/** A shared service over Source: one instance a class it is built over. */
class Feed extends Service<Feed>()(
  "compose/Feed",
  //
  Effect.gen(function* () {
    const via = yield* Source
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- a shared service reads the instance bound for its component, never a facade (each of its instances one a resolution of what its make read), so its label is that instance's for good
    const label = via.label()
    yield* living(`feed over ${label}`)
    return { over: () => label }
  }),
) {}

/** A component's service over Feed. */
class FeedReader extends Service<FeedReader>()(
  "compose/FeedReader",
  //
  Effect.gen(function* () {
    const feed = yield* Feed
    yield* living("feed reader")
    return { over: feed.over }
  }),
) {}

/**
 * A component's service reading Source optionally (its component includes it with includeIf, so a
 * read outright is refused by type), what it glances an atom over it.
 */
class Glancer extends Service<Glancer>()(
  "compose/Glancer",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    yield* living("glancer")
    const found = yield* optionalService(Source)
    const glance = yield* runtime.make((get) =>
      Option.match(get(found), {
        onNone: () => "none",
        onSome: (via) => {
          handed("glancer", via)
          return get(via.name)
        },
      }),
    )
    return { glance }
  }),
) {}

/** A component's service reading the slow class itself, by its class: the instance, no facade. */
class ReadsSlow extends Service<ReadsSlow>()(
  "compose/ReadsSlow",
  //
  Effect.gen(function* () {
    const slow = yield* SlowSource
    yield* living("reads slow")
    return { name: slow.name }
  }),
) {}

/** What a station's caller picks: the class, and whether the one picked is kept alive. */
interface Picking {
  readonly pick: "slow" | "fast" | "broken"
  readonly keep?: boolean | undefined
}

/** The class `pick` names. */
const picked = (pick: Picking["pick"]) =>
  pick === "slow" ? SlowSource : pick === "fast" ? FastSource : BrokenSource

function StationView(): JSX.Element {
  const sender = Station.useService(Sender)
  const watcher = Station.useService(Watcher)
  const send = useAtomSet(sender.send)
  return (
    <>
      <p>{useAtomValue(sender.shown)}</p>
      <p>{`watching ${useAtomValue(watcher.name)}`}</p>
      <button
        type="button"
        onClick={send}
      >
        send
      </button>
    </>
  )
}
/** Source bound for the app by its caller's props, and two services of its own over it. */
const Station = pipe(
  StationView,
  withRootProviders(({ configure }, props: Picking) =>
    configure(Source, { service: picked(props.pick), keepAlive: props.keep ?? false }),
  ),
  withComponentProviders(Sender, Watcher),
)

function FedView(): JSX.Element {
  return (
    <>
      <p>{useAtomValue(Fed.useService(Sender).shown)}</p>
      <p>{`fed over ${Fed.useService(FeedReader).over()}`}</p>
    </>
  )
}
/** Source bound by its caller's props, Feed over it, a sender and a reader of Feed. */
const Fed = pipe(
  FedView,
  withRootProviders(({ configure }, props: Picking) => [
    configure(Source, { service: picked(props.pick) }),
    Feed,
  ]),
  withComponentProviders(Sender, FeedReader),
)

function KeeperView(): JSX.Element {
  return <p>{`keeper ${useAtomValue(Keeper.useService(Watcher).name)}`}</p>
}
/** Source bound to SlowSource, nothing kept alive: a component holding it while drawn. */
const Keeper = pipe(
  KeeperView,
  withRootProviders(({ configure }) => configure(Source, { service: SlowSource })),
  withComponentProviders(Watcher),
)

function ByClassView(): JSX.Element {
  return <p>{`by class ${useAtomValue(ByClass.useService(ReadsSlow).name)}`}</p>
}
/** Source bound by its caller's props, and a service reading the slow class itself. */
const ByClass = pipe(
  ByClassView,
  withRootProviders(({ configure }, props: Picking) =>
    configure(Source, { service: picked(props.pick) }),
  ),
  withComponentProviders(ReadsSlow),
)

/** What a gated station's caller picks: the class, and whether Source is included. */
interface Gating {
  readonly pick: "slow" | "fast"
  readonly on: boolean
}

function GatedView(): JSX.Element {
  return <p>{`glance ${useAtomValue(Gated.useService(Glancer).glance)}`}</p>
}
/** Source bound by its caller's props, included while `on` (includeIf). */
const Gated = pipe(
  GatedView,
  withRootProviders(({ configure }, props: Gating) =>
    configure(Source, {
      service: props.pick === "slow" ? SlowSource : FastSource,
      includeIf: props.on,
    }),
  ),
  withComponentProviders(Glancer),
)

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

/** `drawn` under a registry, in StrictMode if `strict`. */
const under = (drawn: JSX.Element, strict: boolean): JSX.Element => (
  <RegistryProvider>{strict ? <StrictMode>{drawn}</StrictMode> : drawn}</RegistryProvider>
)

/** The station picking `picking`, under a boundary of its own. */
const station = (picking: Picking, strict = false): JSX.Element =>
  under(
    <Boundary name="station">
      <Station
        pick={picking.pick}
        keep={picking.keep}
      />
    </Boundary>,
    strict,
  )

/** The keeper beside a station picking `pick`. */
const both = (pick: Picking["pick"]): JSX.Element =>
  under(
    <>
      <Keeper />
      <Station pick={pick} />
    </>,
    false,
  )

/** The station reading the slow class itself, picking `pick`, under a boundary of its own. */
const byClass = (pick: Picking["pick"]): JSX.Element =>
  under(
    <Boundary name="by class">
      <ByClass pick={pick} />
    </Boundary>,
    false,
  )

/** The gated station as `gating` says. */
const gated = (gating: Gating): JSX.Element =>
  under(
    <Gated
      pick={gating.pick}
      on={gating.on}
    />,
    false,
  )

/** A moment past what a swap takes. */
const settled = async (milliseconds = 10): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds)
  })
}

/** Real time past a hold's letting go: the scope tree's default. */
const lettingGo = async (): Promise<void> => {
  await settled(1100)
}

/** The sender's button clicked, and what it set drawn. */
const sent = async (): Promise<void> => {
  fireEvent.click(screen.getByRole("button"))
  await settled(0)
}

/** The distinct facades the readers named `reader` were handed. */
const facadesOf = (reader: string): ReadonlySet<Sourced> =>
  new Set(handed.mock.calls.filter(([name]) => name === reader).map(([, via]) => via))

describe.each([false, true])(
  "a tag bound for the app, its class picked by props (StrictMode: %s)",
  (strict) => {
    it("keeps its component's services and their state, one facade an instance, following the class bound now", async () => {
      const { rerender } = render(station({ pick: "slow" }, strict), {
        wrapper: testRootWith(Layer.empty),
      })
      await sent()
      expect(screen.getByText("slow sent 1 hits 1")).toBeDefined()
      rerender(station({ pick: "fast" }, strict))
      await settled()
      // Neither reader made again: their own state kept, their atoms reading the fast source's.
      expect(screen.getByText("fast sent 1 hits 0")).toBeDefined()
      expect(screen.getByText("watching fast")).toBeDefined()
      expect(eventsOf("built")).toStrictEqual([
        "built slow",
        "built sender",
        "built watcher",
        "built fast",
      ])
      // One facade for the component instance, both readers', the same across the flip.
      const [facade] = facadesOf("sender")
      expect(facadesOf("sender").size).toBe(1)
      expect(facadesOf("watcher")).toStrictEqual(new Set([facade]))
      expect(facade?.label()).toBe("fast")
      await sent()
      expect(screen.getByText("fast sent 2 hits 1")).toBeDefined()
    })

    it("lets go of the instance switched away from a moment later, picked back within it as it was left", async () => {
      const { rerender } = render(station({ pick: "slow" }, strict), {
        wrapper: testRootWith(Layer.empty),
      })
      await sent()
      rerender(station({ pick: "fast" }, strict))
      await settled()
      // Back within the moment: the slow source borrowed back, its hits kept.
      rerender(station({ pick: "slow" }, strict))
      await settled()
      expect(screen.getByText("slow sent 1 hits 1")).toBeDefined()
      expect(eventsOf("built slow")).toHaveLength(1)
      // Away past it: let go, nothing else holding it; picked again, made anew.
      rerender(station({ pick: "fast" }, strict))
      await lettingGo()
      expect(eventsOf("closed")).toStrictEqual(["closed slow"])
      rerender(station({ pick: "slow" }, strict))
      await settled()
      expect(screen.getByText("slow sent 1 hits 0")).toBeDefined()
      expect(eventsOf("built slow")).toHaveLength(2)
      expect(eventsOf("built sender")).toHaveLength(1)
    })

    it("switches back to an instance kept alive (keepAlive) as it was left", async () => {
      const { rerender } = render(station({ pick: "slow", keep: true }, strict), {
        wrapper: testRootWith(Layer.empty),
      })
      await sent()
      rerender(station({ pick: "fast", keep: true }, strict))
      await lettingGo()
      // Kept alive by the root past the component's letting go of it.
      expect(eventsOf("closed")).toStrictEqual([])
      rerender(station({ pick: "slow", keep: true }, strict))
      await settled()
      expect(screen.getByText("slow sent 1 hits 1")).toBeDefined()
      expect(eventsOf("built")).toStrictEqual([
        "built slow",
        "built sender",
        "built watcher",
        "built fast",
      ])
    })

    it("lands a class that fails as it is built at its component's boundary, the facade left on the one before", async () => {
      vi.spyOn(console, "error").mockReturnValue(undefined)
      const { rerender } = render(station({ pick: "slow" }, strict), {
        wrapper: testRootWith(Layer.empty),
      })
      rerender(station({ pick: "broken" }, strict))
      await settled()
      expect(screen.getByText(/^station failed: .*BrokenSource.*no broken source/u)).toBeDefined()
      const [facade] = facadesOf("sender")
      expect(facade?.label()).toBe("slow")
    })
  },
)

describe("a tag bound for the app, held by another component too", () => {
  it("lives on while the other holds it: switched back to, it is as it was left", async () => {
    const { rerender } = render(both("slow"), { wrapper: testRootWith(Layer.empty) })
    await sent()
    rerender(both("fast"))
    await lettingGo()
    expect(eventsOf("closed")).toStrictEqual([])
    rerender(both("slow"))
    await settled()
    expect(screen.getByText("slow sent 1 hits 1")).toBeDefined()
    expect(eventsOf("built slow")).toHaveLength(1)
  })

  it("is one facade a component instance: another instance's its own", () => {
    render(
      under(
        <>
          <Station pick="slow" />
          <Station pick="slow" />
        </>,
        false,
      ),
      { wrapper: testRootWith(Layer.empty) },
    )
    expect(facadesOf("sender").size).toBe(2)
    expect(eventsOf("built slow")).toHaveLength(1)
  })
})

describe("a shared service over a tag bound for the app", () => {
  it("is matched by what it was built over: it, and what read it, made again; the rest follow", async () => {
    const { rerender } = render(under(<Fed pick="slow" />, false), {
      wrapper: testRootWith(Layer.empty),
    })
    expect(screen.getByText("fed over slow")).toBeDefined()
    told.mockClear()
    rerender(under(<Fed pick="fast" />, false))
    await settled()
    expect(screen.getByText("fed over fast")).toBeDefined()
    expect(screen.getByText("fast sent 0 hits 0")).toBeDefined()
    // The feed over fast built and its reader made again; the sender kept.
    expect(eventsOf("built")).toStrictEqual([
      "built fast",
      "built feed over fast",
      "built feed reader",
    ])
    await lettingGo()
    expect(new Set(eventsOf("closed"))).toStrictEqual(
      new Set(["closed feed reader", "closed feed over slow", "closed slow"]),
    )
  })
})

describe("a class a tag is bound to, read itself", () => {
  it("is made again once the tag is bound to another, which its component declares alone", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const { rerender } = render(byClass("slow"), { wrapper: testRootWith(Layer.empty) })
    expect(screen.getByText("by class slow")).toBeDefined()
    rerender(byClass("fast"))
    await settled()
    // Made again, it finds the slow class declared no more: refused, at its component.
    expect(screen.getByText(/^by class failed: .*SlowSource/u)).toBeDefined()
    expect(eventsOf("built reads slow")).toHaveLength(1)
  })
})

describe("a tag bound for the app with includeIf", () => {
  // Read optionally (a service with includeIf is always typed as optional): its stand-in follows
  // it as it comes and goes and as its class is swapped, the glancer made again for neither.
  it("is swapped while included, and comes and goes, what read it optionally made again for none", async () => {
    const { rerender } = render(gated({ pick: "slow", on: true }), {
      wrapper: testRootWith(Layer.empty),
    })
    await settled()
    expect(screen.getByText("glance slow")).toBeDefined()
    // Another class while included: swapped, its atom following.
    rerender(gated({ pick: "fast", on: true }))
    await settled()
    expect(screen.getByText("glance fast")).toBeDefined()
    // Excluded: none; included again, the class bound now.
    rerender(gated({ pick: "fast", on: false }))
    await settled()
    expect(screen.getByText("glance none")).toBeDefined()
    rerender(gated({ pick: "slow", on: true }))
    await settled()
    expect(screen.getByText("glance slow")).toBeDefined()
    // The glancer built once, handed one stand-in throughout.
    expect(eventsOf("built glancer")).toHaveLength(1)
    expect(facadesOf("glancer").size).toBe(1)
  })
})

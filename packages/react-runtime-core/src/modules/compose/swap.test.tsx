import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { Context, Effect, Layer, pipe, type Scope } from "effect"
import type { Atom } from "effect/reactivity"
import { Component, StrictMode, type JSX, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { testRootWith } from "#/modules/testing"
import { ScopedRuntime } from "./runtime.ts"
import { Service } from "./Service.ts"
import { withComponentProviders, withRootProviders } from "./withComponentProviders.tsx"

// A per-instance binding swapped without making its readers again: `configure(Transport, { service:
// props.offline ? Offline : Http })` hands its readers a facade over the class picked first (the
// scope tree's facade.ts), and another class picked later is swapped in behind it
// (implementation.ts' Switch). The readers keep their instances and their own state; their atoms
// read the new implementation's, their calls reach it.

/** Every build, close and send, in order. */
const told = vi.fn<(event: string) => void>()

/** The facades the readers below were handed, newest last. */
const handed = vi.fn<(via: Transported) => void>()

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
  vi.useRealTimers()
})

/** The events told so far. */
const events = (): ReadonlyArray<string> => told.mock.calls.map(([event]) => event)

/** `name` told built, and told closed as its scope closes, running `closing` first. */
const living = (
  name: string,
  closing = (): void => undefined,
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function* () {
    told(`built ${name}`)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closing()
        told(`closed ${name}`)
      }),
    )
  })

/** A transport: its name, its messages, the latest, a line of them, and sending one. */
interface Transported {
  readonly name: Atom.Atom<string>
  readonly messages: Atom.Writable<ReadonlyArray<string>>
  readonly latest: Atom.Atom<string>
  readonly line: (at: number) => Atom.Atom<string>
  readonly send: (message: string) => void
}

/** The interface the readers read. */
abstract class Transport extends Service<Transport, Transported>()("compose/Transport") {}

/** An implementation named `name`: its own atoms and state; `closing` run as it closes. */
const transport = (name: string, closing?: () => void) =>
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    yield* living(name, closing)
    const messages = yield* runtime.make<ReadonlyArray<string>>([])
    return {
      name: yield* runtime.make(name),
      messages,
      latest: yield* runtime.make((get) => `${name}: ${get(messages).at(-1) ?? "none"}`),
      line: yield* runtime.family((at: number) =>
        runtime.make((get) => `${name} line ${String(at)}: ${get(messages)[at] ?? "empty"}`),
      ),
      send: (message: string) => {
        told(`${name} sends ${message}`)
      },
    }
  })

class HttpTransport extends Service<HttpTransport>()(
  "compose/HttpTransport",
  // Closing, it sends through the facade a reader was handed: the facade points at the one
  // swapped in before this one closes.
  transport("http", () => {
    handed.mock.calls.at(-1)?.[0].send("as http closes")
  }),
) {}

class OfflineTransport extends Service<OfflineTransport>()(
  "compose/OfflineTransport",
  transport("offline"),
) {}

/** An implementation whose build fails. */
class BrokenTransport extends Service<BrokenTransport>()(
  "compose/BrokenTransport",
  Effect.die(new Error("no broken transport")),
) {}

/**
 * A reader below: its own state, atoms over Transport's (a family member taken as it is built, a
 * forwarding atom), a post writing "hello" and sending it through it.
 */
class Panel extends Service<Panel>()(
  "compose/Panel",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const via = yield* Transport
    handed(via)
    yield* living("panel")
    const drafts = yield* runtime.make(0)
    const shown = yield* runtime.make((get) => `${get(via.latest)} (${String(get(drafts))} drafts)`)
    const post = yield* runtime.fnSync((_: unknown, get) => {
      get.set(drafts, get(drafts) + 1)
      get.set(via.messages, [...get(via.messages), "hello"])
      via.send("hello")
    })
    return { shown, post, line: via.line(0), name: via.name }
  }),
) {}

function PanelPartView(): JSX.Element {
  const panel = PanelPart.useService(Panel)
  const post = useAtomSet(panel.post)
  return (
    <>
      <p>{useAtomValue(panel.shown)}</p>
      <p>{useAtomValue(panel.line)}</p>
      <p>{`named ${useAtomValue(panel.name)}`}</p>
      <button
        type="button"
        onClick={post}
      >
        post
      </button>
    </>
  )
}
const PanelPart = pipe(PanelPartView, withComponentProviders(Panel))

/** What a player's caller picks: the class, and whether each one picked is kept. */
interface Picking {
  readonly pick: "http" | "offline" | "broken"
  readonly keep?: boolean | undefined
}

/** The class `pick` names. */
const picked = (pick: Picking["pick"]) =>
  pick === "http" ? HttpTransport : pick === "offline" ? OfflineTransport : BrokenTransport

function PlayerView(): JSX.Element {
  return <PanelPart />
}
const Player = pipe(
  PlayerView,
  withComponentProviders(({ configure }, props: Picking) =>
    configure(Transport, { service: picked(props.pick), keepAlive: props.keep ?? false }),
  ),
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

/** The player picking `picking`, under a boundary of its own, StrictMode or not. */
const drawn = (picking: Picking, strict: boolean): JSX.Element => {
  const player = (
    <Boundary name="player">
      <Player
        pick={picking.pick}
        keep={picking.keep}
      />
    </Boundary>
  )
  return <RegistryProvider>{strict ? <StrictMode>{player}</StrictMode> : player}</RegistryProvider>
}

/** A moment past what a swap and its letting go take. */
const settled = async (milliseconds = 10): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds)
  })
}

/** The reader's post clicked, and what it set told. */
const posted = async (): Promise<void> => {
  fireEvent.click(screen.getByRole("button"))
  await settled(0)
}

describe.each([false, true])("a binding's class swapped (StrictMode: %s)", (strict) => {
  it("keeps every reader's instance and state; its atoms and functions follow", async () => {
    const { rerender } = render(drawn({ pick: "http" }, strict), {
      wrapper: testRootWith(Layer.empty),
    })
    expect(screen.getByText("http: none (0 drafts)")).toBeDefined()
    await posted()
    expect(screen.getByText("http: hello (1 drafts)")).toBeDefined()
    expect(screen.getByText("http line 0: hello")).toBeDefined()
    const facade = handed.mock.calls.at(-1)?.[0]
    rerender(drawn({ pick: "offline" }, strict))
    await settled()
    // The reader is never made again: one panel built, none closed, one facade handed.
    expect(events().filter((event) => event.endsWith("panel"))).toStrictEqual(["built panel"])
    expect(new Set(handed.mock.calls.map(([via]) => via))).toStrictEqual(new Set([facade]))
    // Its own state kept; its atoms (plain, writable, a family's member) read the new one's.
    expect(screen.getByText("offline: none (1 drafts)")).toBeDefined()
    expect(screen.getByText("offline line 0: empty")).toBeDefined()
    expect(screen.getByText("named offline")).toBeDefined()
    await posted()
    expect(screen.getByText("offline: hello (2 drafts)")).toBeDefined()
    expect(screen.getByText("offline line 0: hello")).toBeDefined()
    // Its function reaches the new one.
    expect(events().at(-1)).toBe("offline sends hello")
  })

  it("lets the old implementation go after the facade points at the new one", async () => {
    const { rerender } = render(drawn({ pick: "http" }, strict), {
      wrapper: testRootWith(Layer.empty),
    })
    rerender(drawn({ pick: "offline" }, strict))
    await settled()
    // Built before the old one closed, and, closing, the old one's send through the facade
    // reached the new one.
    expect(events()).toStrictEqual([
      "built http",
      "built panel",
      "built offline",
      "offline sends as http closes",
      "closed http",
    ])
    // Not kept: picked again, it is built anew, its state gone.
    rerender(drawn({ pick: "http" }, strict))
    await settled()
    expect(events().filter((event) => event === "built http")).toHaveLength(2)
    expect(events()).toContain("closed offline")
  })

  it("keeps each class picked with keepAlive, switching back to it as it was left", async () => {
    const { rerender, unmount } = render(drawn({ pick: "http", keep: true }, strict), {
      wrapper: testRootWith(Layer.empty),
    })
    await posted()
    rerender(drawn({ pick: "offline", keep: true }, strict))
    await settled()
    expect(screen.getByText("offline: none (1 drafts)")).toBeDefined()
    rerender(drawn({ pick: "http", keep: true }, strict))
    await settled()
    expect(screen.getByText("http: hello (1 drafts)")).toBeDefined()
    expect(events().filter((event) => event.startsWith("built"))).toStrictEqual([
      "built http",
      "built panel",
      "built offline",
    ])
    expect(events().filter((event) => event.startsWith("closed"))).toStrictEqual([])
    // Gone, everything closes: the readers, the implementation picked and the one kept.
    unmount()
    await settled(1100)
    expect(
      events()
        .filter((event) => event.startsWith("closed"))
        .toSorted((a, b) => a.localeCompare(b)),
    ).toStrictEqual(["closed http", "closed offline", "closed panel"])
  })

  it("closes everything as the component goes", async () => {
    const { rerender, unmount } = render(drawn({ pick: "http" }, strict), {
      wrapper: testRootWith(Layer.empty),
    })
    rerender(drawn({ pick: "offline" }, strict))
    await settled()
    unmount()
    await settled(1100)
    expect(
      events()
        .filter((event) => event.startsWith("closed"))
        .toSorted((a, b) => a.localeCompare(b)),
    ).toStrictEqual(["closed http", "closed offline", "closed panel"])
  })

  it("lands a swapped-in implementation's failing build at the binding's component", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const { rerender } = render(drawn({ pick: "http" }, strict), {
      wrapper: testRootWith(Layer.empty),
    })
    rerender(drawn({ pick: "broken" }, strict))
    await settled()
    expect(
      screen.getByText(/^player failed: .*BrokenTransport.*no broken transport/u),
    ).toBeDefined()
  })
})

/** What a relay shows: what it relays. */
interface Relayed {
  readonly shown: Atom.Atom<string>
}

/** An interface read below a station. */
abstract class Relay extends Service<Relay, Relayed>()("compose/Relay") {}

/** A relay over the player's Transport: its facade, which follows the player's swaps. */
class TransportRelay extends Service<TransportRelay>()(
  "compose/TransportRelay",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const via = yield* Transport
    yield* living("relay")
    return { shown: yield* runtime.make((get) => `relayed ${get(via.latest)}`) }
  }),
) {}

/** A reader of the relay. */
class Listener extends Service<Listener>()(
  "compose/Listener",
  //
  Effect.map(Relay, (relay) => ({ shown: relay.shown })),
) {}

function ListeningView(): JSX.Element {
  return <p>{useAtomValue(Listening.useService(Listener).shown)}</p>
}
const Listening = pipe(ListeningView, withComponentProviders(Listener))

function StationView(): JSX.Element {
  return <Listening />
}
/** Binds Relay to an implementation over the Transport above it. */
const Station = pipe(
  StationView,
  withComponentProviders(({ configure }) => configure(Relay, { service: TransportRelay })),
)

function RelayingView(): JSX.Element {
  return <Station />
}
const Relaying = pipe(
  RelayingView,
  withComponentProviders(({ configure }, props: Picking) =>
    configure(Transport, { service: picked(props.pick) }),
  ),
)

describe("an implementation over another swappable service", () => {
  it("follows that service's swaps, made again for none", async () => {
    const { rerender } = render(
      <RegistryProvider>
        <Relaying pick="http" />
      </RegistryProvider>,
      { wrapper: testRootWith(Layer.empty) },
    )
    expect(screen.getByText("relayed http: none")).toBeDefined()
    rerender(
      <RegistryProvider>
        <Relaying pick="offline" />
      </RegistryProvider>,
    )
    await settled()
    expect(screen.getByText("relayed offline: none")).toBeDefined()
    expect(events().filter((event) => event.endsWith("relay"))).toStrictEqual(["built relay"])
  })
})

// A binding swapped, then made again in place as something its class read was made again: made
// from the class picked now, not the one its node was first built from (withComponentProviders'
// tree.relayer after a swap). An optional read makes nothing again, so here its classes read a
// shared service over a tag the player binds for the app by its props, whose instance is one a
// binding (a shared service over a flipped tag is made again, and what read it with it).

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

/** A shared service over Source, which the classes below read. */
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

/** A transport named `name`, its name saying which feed it was built over. */
const feeding = (name: string) =>
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const feed = yield* Feed
    const named = `${name} over ${feed.over()}`
    yield* living(named)
    return {
      name: yield* runtime.make(named),
      messages: yield* runtime.make<ReadonlyArray<string>>([]),
      latest: yield* runtime.make(named),
      line: yield* runtime.family((at: number) => runtime.make(`${named} line ${String(at)}`)),
      send: (message: string) => {
        told(`${named} sends ${message}`)
      },
    }
  })

class HttpFed extends Service<HttpFed>()(
  "compose/HttpFed",
  //
  feeding("http"),
) {}
class OfflineFed extends Service<OfflineFed>()(
  "compose/OfflineFed",
  //
  feeding("offline"),
) {}

/** What a fed player's caller picks: its transport's class, and its source's. */
interface FedPicks {
  readonly offline: boolean
  readonly fast: boolean
}

function FedPlayerView(): JSX.Element {
  return <p>{`transport ${useAtomValue(FedPlayer.useService(Transport).name)}`}</p>
}
const FedPlayer = pipe(
  FedPlayerView,
  withRootProviders(({ configure }, props: FedPicks) => [
    configure(Source, { service: props.fast ? FastSource : SlowSource }),
    Feed,
  ]),
  withComponentProviders(({ configure }, props: FedPicks) =>
    configure(Transport, { service: props.offline ? OfflineFed : HttpFed }),
  ),
)

/** The fed player as `picks` say. */
const fed = (picks: FedPicks): JSX.Element => (
  <RegistryProvider>
    <FedPlayer
      offline={picks.offline}
      fast={picks.fast}
    />
  </RegistryProvider>
)

describe("a binding swapped, then made again as what its class read is made again", () => {
  it("is made from the class picked now", async () => {
    const { rerender } = render(fed({ offline: false, fast: false }), {
      wrapper: testRootWith(Layer.empty),
    })
    expect(screen.getByText("transport http over slow")).toBeDefined()
    rerender(fed({ offline: true, fast: false }))
    await settled()
    expect(screen.getByText("transport offline over slow")).toBeDefined()
    // The source bound fast: the feed over it another, the binding, which read the feed, made
    // again, from offline.
    rerender(fed({ offline: true, fast: true }))
    await settled()
    expect(screen.getByText("transport offline over fast")).toBeDefined()
    expect(events()).not.toContain("built http over fast")
  })
})

// A facade handed on whole by a reader's make: the reader's shape is the facade itself, never a copy
// of it (keptShape leaves a facade as it is), so a value it reads off the class bound now stays
// read as it is read. Effect's own tags are bound per instance too, their shapes unchecked by the
// abstract services' type (a plain value here).

/** Effect's own tag of a plain shape, bound per instance below. */
class Labelled extends Context.Service<Labelled, { readonly label: string }>()(
  "@react-runtime/core/compose/swap.test/Labelled",
) {}
class HttpLabel extends Service<HttpLabel>()(
  "compose/HttpLabel",
  //
  Effect.succeed({ label: "http" }),
) {}
class OfflineLabel extends Service<OfflineLabel>()(
  "compose/OfflineLabel",
  //
  Effect.succeed({ label: "offline" }),
) {}

/** A reader whose shape is the facade it read. */
class Mirror extends Service<Mirror>()(
  "compose/Mirror",
  //
  Effect.map(Labelled, (labelled) => labelled),
) {}

/** What the mirror's view was handed, newest last. */
const mirrored = vi.fn<(mirror: { readonly label: string }) => void>()

function MirroringView(): JSX.Element {
  const mirror = Mirroring.useService(Mirror)
  mirrored(mirror)
  return <p>mirroring</p>
}
const Mirroring = pipe(MirroringView, withComponentProviders(Mirror))

function LabelledPlayerView(): JSX.Element {
  return <Mirroring />
}
const LabelledPlayer = pipe(
  LabelledPlayerView,
  withComponentProviders(({ configure }, props: { readonly offline: boolean }) =>
    configure(Labelled, { service: props.offline ? OfflineLabel : HttpLabel }),
  ),
)

describe("a facade a reader hands on whole", () => {
  it("is the reader's shape, reading the class bound now", async () => {
    const { rerender } = render(<LabelledPlayer offline={false} />, {
      wrapper: testRootWith(Layer.empty),
    })
    const mirror = mirrored.mock.calls.at(-1)?.[0]
    expect(mirror?.label).toBe("http")
    rerender(<LabelledPlayer offline />)
    await settled()
    expect(mirror?.label).toBe("offline")
  })
})

/** A shape with a plain value: what no facade can follow, refused by type. */
interface Named {
  readonly name: string
}

describe("an abstract service's shape", () => {
  it("is refused by type when it holds a plain value", () => {
    // @ts-expect-error -- name: a plain value, frozen at the first implementation's; make it an atom
    abstract class Plain extends Service<Plain, Named>()("compose/Plain") {}
    expect(Plain).toBeDefined()
  })
})

import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { Context, Effect, Layer, pipe, SubscriptionRef, type Option, type Scope } from "effect"
import { AsyncResult, type Atom } from "effect/reactivity"
import { StrictMode, type JSX } from "react"
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest"
import { testRootWith } from "#/modules/testing"
import { propsRef } from "#/modules/tree"
import { Service } from "./Service.ts"
import { ScopedRuntime } from "./runtime.ts"
import { withComponentProviders, withProps, withRootProviders } from "./withComponentProviders.tsx"

// A tag bound for each instance drawn: a tag, Effect's own `Context.Service<X, Shape>()(key)`,
// does not decide where it is provided, its binding decides: withRootProviders'
// `configure(Tag, { service })` for the app, withComponentProviders' for each instance. Here the
// class is a Service, built for the instance, reading its component's props through propsRef as
// any component's service does; the function form's props pick the class. New props picking
// another swap it in behind the facade its readers read (facade.ts): what reads it below keeps
// its instance and its state, its atoms and calls reaching the class picked now, and the old
// class is let go once the facade points at the new one, unless the binding keeps each class it
// picks (keepAlive).

/** Strings in order of their UTF-16 code units (`toSorted`'s own order, said). */
const byCodeUnits = (a: string, b: string): number => Number(a > b) - Number(a < b)

// The letting-go waits on a fake clock: only setTimeout and clearTimeout faked, what the scope
// tree lets a node go with, and the clock kept moving with real time, so user events, findBy and
// waitFor run as usual; a helper advances it past the wait at once.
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
>()("@react-runtime/core/compose/componentBound.test/Lives") {}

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

/** What a transport is: its name, an atom, which follows the class swapped in. */
interface Transported {
  readonly name: Atom.Atom<string>
}

/** An interface: Effect's tag of a key and a shape, no make. */
class Transport extends Context.Service<Transport, Transported>()(
  "@react-runtime/core/compose/componentBound.test/Transport",
) {}

/** A transport named `name`, told built and closed. */
const transported = (
  name: string,
): Effect.Effect<Transported, never, Lives | Scope.Scope | ScopedRuntime> =>
  Effect.gen(function* () {
    yield* living(name)
    const runtime = yield* ScopedRuntime
    return { name: yield* runtime.make(name) }
  })

/** A service implementing Transport. */
class HttpTransport extends Service<HttpTransport>()(
  "compose/HttpTransport",
  //
  transported("http"),
) {}

/** Another component's service implementing Transport. */
class OfflineTransport extends Service<OfflineTransport>()(
  "compose/OfflineTransport",
  //
  transported("offline"),
) {}

/** A component's service implementing Transport, named by its component's props. */
class NamedTransport extends Service<NamedTransport>()(
  "compose/NamedTransport",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const { label } = yield* SubscriptionRef.get(yield* propsRef<{ readonly label: string }>())
    return { name: yield* runtime.make(`named ${label}`) }
  }),
) {}

/** A shared service of Transport's shape: refused as the class below, by type and at run time. */
class SharedTransport extends Service<SharedTransport>()(
  "compose/SharedTransport",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    return { name: yield* runtime.make("shared") }
  }),
) {}

/** A component's service whose shape is no Transport's: refused by type below. */
class Counter extends Service<Counter>()(
  "compose/Counter",
  //
  Effect.sync(() => ({ count: 1 })),
) {}

/** A component's service below, reading Transport by its tag. */
class Panel extends Service<Panel>()(
  "compose/Panel",
  //
  Effect.map(Transport, (transport) => ({ via: transport.name })),
) {}

/** A composition drawn below a player: its own service over the player's Transport. */
function PanelPartView(): JSX.Element {
  const panel = PanelPart.useService(Panel)
  return <p>{`panel via ${useAtomValue(panel.via)}`}</p>
}
const PanelPart = pipe(PanelPartView, withComponentProviders(Panel))

/** What a player's caller hands: `channel` read by nothing, so changing it picks the same class. */
interface PlayerProps {
  readonly offline: boolean
  readonly channel?: string
}

/** Transport bound for each instance to the class its caller's props pick. */
function PlayerView(): JSX.Element {
  const transport = Player.useService(Transport)
  return (
    <>
      <p>{`player: ${useAtomValue(transport.name)}`}</p>
      <PanelPart />
    </>
  )
}
const Player = pipe(
  PlayerView,
  withComponentProviders(({ configure }, props: PlayerProps) =>
    configure(Transport, { service: props.offline ? OfflineTransport : HttpTransport }),
  ),
)

/**
 * Transport bound under withProps, its offline declared and handed to its view: a binding follows
 * a declared prop.
 */
function DeclaredPlayerView({ offline }: Pick<PlayerProps, "offline">): JSX.Element {
  const name = useAtomValue(DeclaredPlayer.useService(Transport).name)
  return <p>{`declared ${String(offline)} ${name}`}</p>
}
const DeclaredPlayer = pipe(
  DeclaredPlayerView,
  withProps<PlayerProps>(),
  withComponentProviders(({ configure }, props) =>
    configure(Transport, { service: props.offline ? OfflineTransport : HttpTransport }),
  ),
)

/** Transport bound to a class reading its component's props. */
function NamedView(): JSX.Element {
  const transport = Named.useService(Transport)
  return <p>{`named player: ${useAtomValue(transport.name)}`}</p>
}
const Named = pipe(
  NamedView,
  withComponentProviders(({ configure }) => configure(Transport, { service: NamedTransport })),
)

// A station: Transport bound by its props, a service beside it reading nothing of it and a later
// step's reading it, and below it a composition reading it in its make, one reading it in an atom
// alone, one reading what reads it, and one reading nothing: a swap makes none of them again,
// those reading it following it.

/** A later step's service reading nothing of Transport. */
class Gauge extends Service<Gauge>()(
  "compose/Gauge",
  //
  Effect.map(living("gauge"), () => ({ gauge: 1 })),
) {}

/** A later step's service reading Transport in its make. */
class Dial extends Service<Dial>()(
  "compose/Dial",
  //
  Effect.gen(function* () {
    const transport = yield* Transport
    yield* living("dial")
    return { dial: transport.name }
  }),
) {}

/** A service below reading Transport in its make. */
class Reader extends Service<Reader>()(
  "compose/Reader",
  //
  Effect.gen(function* () {
    const transport = yield* Transport
    yield* living("reader")
    return { over: transport.name }
  }),
) {}

/** A service below reading Reader: Transport's reader's reader. */
class Deep extends Service<Deep>()(
  "compose/Deep",
  //
  Effect.gen(function* () {
    const reader = yield* Reader
    yield* living("deep")
    return { deep: reader.over }
  }),
) {}

/** A service below reading Transport in an atom alone, as it is read. */
class Lazy extends Service<Lazy>()(
  "compose/Lazy",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    yield* living("lazy")
    const read = yield* runtime.atom(Effect.map(Transport, (transport) => transport.name))
    const via = yield* runtime.make((get) => {
      const result = get(read)
      return AsyncResult.isSuccess(result) ? get(result.value) : "waiting"
    })
    return { via }
  }),
) {}

/** A service below reading nothing. */
class Bystander extends Service<Bystander>()(
  "compose/Bystander",
  //
  Effect.map(living("bystander"), () => ({ by: 1 })),
) {}

function DeepPartView(): JSX.Element {
  return <p>{`deep ${useAtomValue(DeepPart.useService(Deep).deep)}`}</p>
}
const DeepPart = pipe(DeepPartView, withComponentProviders(Deep))

function ReaderPartView(): JSX.Element {
  return (
    <>
      <p>{`reader ${useAtomValue(ReaderPart.useService(Reader).over)}`}</p>
      <DeepPart />
    </>
  )
}
const ReaderPart = pipe(ReaderPartView, withComponentProviders(Reader))

function LazyPartView(): JSX.Element {
  return <p>{`lazy ${useAtomValue(LazyPart.useService(Lazy).via)}`}</p>
}
const LazyPart = pipe(LazyPartView, withComponentProviders(Lazy))

function BystanderPartView(): JSX.Element {
  return <p>{`bystander ${String(BystanderPart.useService(Bystander).by)}`}</p>
}
const BystanderPart = pipe(BystanderPartView, withComponentProviders(Bystander))

function StationView(): JSX.Element {
  const transport = Station.useService(Transport)
  const gauge = Station.useService(Gauge)
  const dial = Station.useService(Dial)
  const name = useAtomValue(transport.name)
  const dialed = useAtomValue(dial.dial)
  return (
    <>
      <p>{`station ${name} gauge ${String(gauge.gauge)} dial ${dialed}`}</p>
      <ReaderPart />
      <LazyPart />
      <BystanderPart />
    </>
  )
}
const Station = pipe(
  StationView,
  withComponentProviders(({ configure }, props: PlayerProps) => [
    configure(Transport, { service: props.offline ? OfflineTransport : HttpTransport }),
    Gauge,
  ]),
  // In a step of its own: the services of one step read none of each other (SiblingRead), a
  // plain tag's at run time too since the step's services are its join's.
  withComponentProviders(Dial),
)

/** Nothing drawn: what the types refuse below. */
function RefusedView(): JSX.Element {
  return <p>refused</p>
}

// Bound to any service, made for each instance: one factory making every service, a shared
// service's class included.
export const AnyBound = pipe(
  RefusedView,
  withComponentProviders(({ configure }) => configure(Transport, { service: SharedTransport })),
)

// Bound to a class whose shape is not the tag's.
export const Mismatched = pipe(
  RefusedView,
  withComponentProviders(({ configure }) =>
    // @ts-expect-error -- Counter's make makes no Transport
    configure(Transport, { service: Counter }),
  ),
)

// A tag bound in withRootProviders to a class reading no props: made for the app or found alive
// (rootBound.test.tsx), whichever placement the class is provided in elsewhere, a component's
// service's class included.
export const BoundForTheApp = pipe(
  RefusedView,
  withRootProviders(({ configure }) => configure(Transport, { service: HttpTransport })),
)

// A shared service's own tag bound for each instance.
export const SharedTag = pipe(
  RefusedView,
  withComponentProviders(({ configure }) =>
    // @ts-expect-error -- SharedTransport is provided for the app, and so the function form returns what it refuses, on this line too
    configure(SharedTransport, { service: HttpTransport }),
  ),
)

// keepAlive keeps the classes a binding picks: a class configured by itself takes none.
export const KeptAlive = pipe(
  RefusedView,
  withComponentProviders(({ configure }) =>
    // @ts-expect-error -- keepAlive is a binding's: a class configured by itself has nothing to keep
    configure(HttpTransport, { keepAlive: true }),
  ),
)

// Drawn without the label NamedTransport reads.
export const Unlabelled = (): JSX.Element => (
  // @ts-expect-error -- NamedTransport reads a label
  <Named />
)

/** A root telling what was built and closed. */
const rootTelling = (
  built: (name: string) => void,
  closed: (name: string) => void = vi.fn<(name: string) => void>(),
) => testRootWith(Layer.succeed(Lives, { built, closed }))

/**
 * What a sender is: its name (an atom, following what it is over), and what it has sent, its
 * state, with a function sending one more.
 */
interface Sending {
  readonly name: Atom.Atom<string>
  readonly sent: Atom.Writable<number>
  readonly send: Atom.Writable<Option.Option<void>, unknown>
}

/** A component's abstract service: what sends, as its component's props pick. */
abstract class Sender extends Service<Sender, Sending>()("compose/Sender") {}

/**
 * A sender named `name`, over the Transport its component binds if `over`: its name following the
 * transport's (its facade's), its count its state.
 */
const sending = (
  name: string,
  over: boolean,
): Effect.Effect<Sending, never, Lives | Transport | Scope.Scope | ScopedRuntime> =>
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const transport = over ? yield* Transport : undefined
    yield* living(name)
    const sent = yield* runtime.make(0)
    const send = yield* runtime.fnSync((_: unknown, get) => {
      get.set(sent, get(sent) + 1)
    })
    const named = yield* runtime.make((get) =>
      transport === undefined ? name : `${name} over ${get(transport.name)}`,
    )
    return { name: named, sent, send }
  })

class MailSender extends Service<MailSender>()(
  "compose/MailSender",
  //
  sending("mail", false),
) {}
class ChatSender extends Service<ChatSender>()(
  "compose/ChatSender",
  //
  sending("chat", false),
) {}

/** Senders over the Transport bound before them, in a step of their own. */
class MailOver extends Service<MailOver>()(
  "compose/MailOver",
  //
  sending("mail", true),
) {}
class ChatOver extends Service<ChatOver>()(
  "compose/ChatOver",
  //
  sending("chat", true),
) {}

/** A sender's name and count, and the button sending one more. */
function Sent({ sender }: { readonly sender: Sending }): JSX.Element {
  const name = useAtomValue(sender.name)
  const sent = useAtomValue(sender.sent)
  const send = useAtomSet(sender.send)
  return (
    <button
      type="button"
      onClick={send}
    >{`${name} sent ${String(sent)}`}</button>
  )
}

/** Sender bound to the class its caller's props pick, each kept alive (keepAlive). */
function KeptSenderView(): JSX.Element {
  return <Sent sender={KeptSender.useService(Sender)} />
}
const KeptSender = pipe(
  KeptSenderView,
  withComponentProviders(({ configure }, props: { readonly chat: boolean }) =>
    configure(Sender, { service: props.chat ? ChatSender : MailSender, keepAlive: true }),
  ),
)

/** What a sender over a transport is handed: the transport, and the sender, each by a prop. */
interface OverProps {
  readonly offline: boolean
  readonly chat: boolean
}

/** Transport and a Sender over it, each bound by the caller's props and kept alive. */
function SenderOverView(): JSX.Element {
  return <Sent sender={SenderOver.useService(Sender)} />
}
const SenderOver = pipe(
  SenderOverView,
  withComponentProviders(({ configure }, props: OverProps) =>
    configure(Transport, {
      service: props.offline ? OfflineTransport : HttpTransport,
      keepAlive: true,
    }),
  ),
  withComponentProviders(({ configure }, props: OverProps) =>
    configure(Sender, { service: props.chat ? ChatOver : MailOver, keepAlive: true }),
  ),
)

/** The same, its Transport not kept alive: a class switched away from let go. */
function SenderOverLostView(): JSX.Element {
  return <Sent sender={SenderOverLost.useService(Sender)} />
}
const SenderOverLost = pipe(
  SenderOverLostView,
  withComponentProviders(({ configure }, props: OverProps) =>
    configure(Transport, { service: props.offline ? OfflineTransport : HttpTransport }),
  ),
  withComponentProviders(({ configure }, props: OverProps) =>
    configure(Sender, { service: props.chat ? ChatOver : MailOver, keepAlive: true }),
  ),
)

/** How long a component's instance outlives it, and a little more: the scope tree's default. */
const LET_GO = 1100

/** Past an instance's letting go, on the fake clock. */
const lettingGo = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(LET_GO)
  })
}

/** SenderOver as its props pick its Transport and its Sender, under a registry. */
const senderOver = (offline: boolean, chat: boolean): JSX.Element => (
  <RegistryProvider>
    <SenderOver
      offline={offline}
      chat={chat}
    />
  </RegistryProvider>
)

/** SenderOverLost likewise. */
const senderOverLost = (offline: boolean, chat: boolean): JSX.Element => (
  <RegistryProvider>
    <SenderOverLost
      offline={offline}
      chat={chat}
    />
  </RegistryProvider>
)

/** A click on the sender, at once, its state read straight after. */
const send = (): void => {
  fireEvent.click(screen.getByRole("button"))
}

/** Props committed, and what reads the services they picked told (a microtask after the commit). */
const committed = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve()
  })
}

/** The names `told` was called with, sorted. */
const sorted = (told: ReturnType<typeof vi.fn<(name: string) => void>>): ReadonlyArray<string> =>
  told.mock.calls.flat().toSorted(byCodeUnits)

// Each class kept alive while the component is drawn: a component can switch, by its props,
// between the services behind one abstract class without losing their state, and the component,
// not its downstream consumers, decides their fate. A cache of the classes picked behind the
// binding's facade, one instance a class for the node's life.
describe("a binding keeping each class it picks alive (keepAlive)", () => {
  it.each([false, true])(
    "hands back the instance a class made, as it was left, when the props pick it again (StrictMode %s)",
    async (strict) => {
      const built = vi.fn<(name: string) => void>()
      const closed = vi.fn<(name: string) => void>()
      const drawn = (chat: boolean): JSX.Element => {
        const sender = (
          <RegistryProvider>
            <KeptSender chat={chat} />
          </RegistryProvider>
        )
        return strict ? <StrictMode>{sender}</StrictMode> : sender
      }
      const { rerender } = render(drawn(false), { wrapper: rootTelling(built, closed) })
      send()
      expect(screen.getByText("mail sent 1")).toBeInTheDocument()
      // Chat picked: built, mail kept, alive past its letting go.
      rerender(drawn(true))
      await committed()
      send()
      send()
      expect(screen.getByText("chat sent 2")).toBeInTheDocument()
      await lettingGo()
      expect(closed).not.toHaveBeenCalled()
      // Mail picked again: as it was left, nothing built.
      rerender(drawn(false))
      await committed()
      expect(screen.getByText("mail sent 1")).toBeInTheDocument()
      rerender(drawn(true))
      await committed()
      expect(screen.getByText("chat sent 2")).toBeInTheDocument()
      expect(built.mock.calls).toStrictEqual([["mail"], ["chat"]])
      // The component gone, both go with it.
      rerender(<p>none</p>)
      await lettingGo()
      expect(sorted(closed)).toStrictEqual(["chat", "mail"])
    },
  )

  // One instance a class, over what it reads now: a sender kept reads the Transport's facade, so
  // it follows the transport swapped in, and no chain of senders over each transport is built
  // beside it.
  it("keeps one instance a class, over the transport picked now: no chain built in parallel", async () => {
    const built = vi.fn<(name: string) => void>()
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(senderOver(false, false), { wrapper: rootTelling(built, closed) })
    send()
    expect(screen.getByText("mail over http sent 1")).toBeInTheDocument()
    // Chat picked: built over the transport's facade; mail kept.
    rerender(senderOver(false, true))
    await committed()
    send()
    expect(screen.getByText("chat over http sent 1")).toBeInTheDocument()
    // Offline picked: swapped in behind the transport's facade, http kept; chat follows it, its
    // count kept, built again for nothing.
    rerender(senderOver(true, true))
    await committed()
    expect(screen.getByText("chat over offline sent 1")).toBeInTheDocument()
    // Mail picked over offline: the one kept, as it was left, over the transport now.
    rerender(senderOver(true, false))
    await committed()
    expect(screen.getByText("mail over offline sent 1")).toBeInTheDocument()
    await lettingGo()
    expect(closed).not.toHaveBeenCalled()
    // Http picked again: the one kept, the sender following it.
    rerender(senderOver(false, false))
    await committed()
    expect(screen.getByText("mail over http sent 1")).toBeInTheDocument()
    expect(sorted(built)).toStrictEqual(["chat", "http", "mail", "offline"])
    // The component gone, every one goes with it.
    rerender(<p>none</p>)
    await lettingGo()
    expect(sorted(closed)).toStrictEqual(sorted(built))
  })

  // What a kept reader read is followed, not held: the transport, kept by nothing of its own,
  // goes once another is swapped in, the senders kept over its facade following the new one.
  it("lets a class the binding does not keep go, the readers kept following its facade", async () => {
    const built = vi.fn<(name: string) => void>()
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(senderOverLost(false, false), {
      wrapper: rootTelling(built, closed),
    })
    send()
    rerender(senderOverLost(false, true))
    await committed()
    send()
    // Offline picked: http let go, as the transport's binding keeps nothing; chat follows.
    rerender(senderOverLost(true, true))
    await committed()
    expect(screen.getByText("chat over offline sent 1")).toBeInTheDocument()
    expect(closed.mock.calls).toStrictEqual([["http"]])
    // Http picked again: built anew; the senders, kept, as they were left.
    rerender(senderOverLost(false, true))
    await committed()
    expect(screen.getByText("chat over http sent 1")).toBeInTheDocument()
    rerender(senderOverLost(false, false))
    await committed()
    expect(screen.getByText("mail over http sent 1")).toBeInTheDocument()
    expect(sorted(built)).toStrictEqual(["chat", "http", "http", "mail", "offline"])
    rerender(<p>none</p>)
    await lettingGo()
    expect(sorted(closed)).toStrictEqual(sorted(built))
  })
})

// A chain across compositions: at any depth, services a descendant keeps alive keep receiving
// props, so when the leaf switches services it reuses the chain kept alive. A hub binding
// Transport by its props, kept by nothing, a relay over it following the hub's label, and below,
// a dock's courier over the relay, kept alive. A swap of the hub's transport makes nothing again:
// the relay reads the transport's facade, the courier the relay, and each follows; the hub keeps
// one chain, the leaf's classes kept over it.

/** What a hub's caller hands: its Transport, its label, its dock's courier and whether it is drawn. */
interface HubProps {
  readonly offline: boolean
  readonly label: string
  readonly chat: boolean
  readonly docked: boolean
}

/** What a relay is: its name over its hub's transport, and its hub's label as its props say now. */
interface Relaying {
  readonly name: Atom.Atom<string>
  readonly label: Atom.Atom<string>
}

/** A hub's own service over its Transport, following its hub's label (propsRef). */
class Relay extends Service<Relay>()(
  "compose/Relay",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const transport = yield* Transport
    yield* living("relay")
    const props = yield* runtime.subscriptionRef(yield* propsRef<{ readonly label: string }>())
    const label = yield* runtime.make((get) => get(props).label)
    const name = yield* runtime.make((get) => `relay over ${get(transport.name)}`)
    return { name, label } satisfies Relaying
  }),
) {}

/** What a courier is: a sender over its hub's relay, with the relay's label. */
interface Couriering extends Sending {
  readonly label: Atom.Atom<string>
}

/** A dock's abstract service: what carries, as its component's props pick. */
abstract class Courier extends Service<Courier, Couriering>()("compose/Courier") {}

/** A courier named `name` over the relay above: its count its state. */
const couriering = (
  name: string,
): Effect.Effect<Couriering, never, Lives | Relay | Scope.Scope | ScopedRuntime> =>
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const relay = yield* Relay
    yield* living(name)
    const sent = yield* runtime.make(0)
    const sendOne = yield* runtime.fnSync((_: unknown, get) => {
      get.set(sent, get(sent) + 1)
    })
    const named = yield* runtime.make((get) => `${name} over ${get(relay.name)}`)
    return { name: named, sent, send: sendOne, label: relay.label }
  })

class MailCourier extends Service<MailCourier>()(
  "compose/MailCourier",
  //
  couriering("mail"),
) {}
class ChatCourier extends Service<ChatCourier>()(
  "compose/ChatCourier",
  //
  couriering("chat"),
) {}

/** A courier bound by its caller's props, each kept alive, over the relay above. */
function DockView(): JSX.Element {
  const courier = Dock.useService(Courier)
  const label = useAtomValue(courier.label)
  return (
    <>
      <Sent sender={courier} />
      <p>{`label ${label}`}</p>
    </>
  )
}
const Dock = pipe(
  DockView,
  withComponentProviders(({ configure }, props: { readonly chat: boolean }) =>
    configure(Courier, { service: props.chat ? ChatCourier : MailCourier, keepAlive: true }),
  ),
)

/** Transport bound by its caller's props, kept by nothing, a relay over it, and its dock. */
function HubView({ chat, docked }: Pick<HubProps, "chat" | "docked">): JSX.Element {
  const relay = Hub.useService(Relay)
  return (
    <>
      <p>{`hub ${useAtomValue(relay.name)}`}</p>
      {docked ? <Dock chat={chat} /> : null}
    </>
  )
}
const Hub = pipe(
  HubView,
  withProps<HubProps>(),
  withComponentProviders(({ configure }, props) =>
    configure(Transport, { service: props.offline ? OfflineTransport : HttpTransport }),
  ),
  withComponentProviders(Relay),
)

/** Hub as `props` say, under a registry, in StrictMode if `strict`. */
const hub = (props: HubProps, strict: boolean): JSX.Element => {
  const drawn = (
    <RegistryProvider>
      <Hub {...props} />
    </RegistryProvider>
  )
  return strict ? <StrictMode>{drawn}</StrictMode> : drawn
}

/** An abstract shared service, bound by its component's props. */
abstract class Source extends Service<Source, Transported>()("compose/Source") {}
class SlowSource extends Service<SlowSource>()(
  "compose/SlowSource",
  //
  transported("slow"),
) {}
class FastSource extends Service<FastSource>()(
  "compose/FastSource",
  //
  transported("fast"),
) {}

/** A sender named `name` on the Source its component binds: its count its state. */
const sourced = (
  name: string,
): Effect.Effect<Sending, never, Lives | Source | Scope.Scope | ScopedRuntime> =>
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const source = yield* Source
    yield* living(name)
    const sent = yield* runtime.make(0)
    const sendOne = yield* runtime.fnSync((_: unknown, get) => {
      get.set(sent, get(sent) + 1)
    })
    const named = yield* runtime.make((get) => `${name} on ${get(source.name)}`)
    return { name: named, sent, send: sendOne }
  })

class MailOnSource extends Service<MailOnSource>()(
  "compose/MailOnSource",
  //
  sourced("mail"),
) {}

/** Source bound for the app by its props, kept by nothing, and a Sender on it kept alive. */
function TunedView(): JSX.Element {
  return <Sent sender={Tuned.useService(Sender)} />
}
const Tuned = pipe(
  TunedView,
  withRootProviders(({ configure }, props: { readonly fast: boolean }) =>
    configure(Source, { service: props.fast ? FastSource : SlowSource }),
  ),
  withComponentProviders(({ configure }) =>
    configure(Sender, { service: MailOnSource, keepAlive: true }),
  ),
)

/** Tuned on the fast Source or the slow, under a registry. */
const tuned = (fast: boolean): JSX.Element => (
  <RegistryProvider>
    <Tuned fast={fast} />
  </RegistryProvider>
)

describe("a chain across compositions over a binding swapped", () => {
  it.each([false, true])(
    "follows at every depth, made again for none, the leaf's classes kept over the one chain (StrictMode %s)",
    async (strict) => {
      const built = vi.fn<(name: string) => void>()
      const closed = vi.fn<(name: string) => void>()
      const at = (offline: boolean, chat: boolean, label: string, docked = true): JSX.Element =>
        hub({ offline, label, chat, docked }, strict)
      const { rerender } = render(at(false, false, "a"), { wrapper: rootTelling(built, closed) })
      send()
      expect(screen.getByText("mail over relay over http sent 1")).toBeInTheDocument()
      // Offline picked: swapped in behind the transport's facade, http let go (kept by nothing);
      // the relay and the courier follow it, their state kept, made again for nothing.
      rerender(at(true, false, "a"))
      await committed()
      expect(screen.getByText("mail over relay over offline sent 1")).toBeInTheDocument()
      expect(screen.getByText("hub relay over offline")).toBeInTheDocument()
      expect(closed.mock.calls).toStrictEqual([["http"]])
      // The hub's label: the relay follows it, the courier with it.
      rerender(at(true, false, "b"))
      await committed()
      expect(screen.getByText("label b")).toBeInTheDocument()
      // Http picked again: built anew, the chain over it following.
      rerender(at(false, false, "b"))
      await committed()
      expect(screen.getByText("mail over relay over http sent 1")).toBeInTheDocument()
      expect(screen.getByText("hub relay over http")).toBeInTheDocument()
      // The leaf switching: chat built over the one relay, mail kept.
      rerender(at(false, true, "b"))
      await committed()
      expect(screen.getByText("chat over relay over http sent 0")).toBeInTheDocument()
      expect(sorted(built)).toStrictEqual(["chat", "http", "http", "mail", "offline", "relay"])
      // The dock gone: its couriers with it; the hub's own kept.
      rerender(at(false, true, "b", false))
      await lettingGo()
      expect(sorted(closed)).toStrictEqual(["chat", "http", "mail", "offline"])
      expect(screen.getByText("hub relay over http")).toBeInTheDocument()
      // The hub gone: the rest.
      rerender(<p>none</p>)
      await lettingGo()
      expect(sorted(closed)).toStrictEqual(sorted(built))
    },
  )

  // A binding for the app that follows props is swapped behind its component instance's facade:
  // the sender over it, a binding of its own, keeps its instance and its count, its atoms
  // following the shared instance bound now.
  it("follows a binding for the app its component's props move, made again for none", async () => {
    const built = vi.fn<(name: string) => void>()
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(tuned(false), { wrapper: rootTelling(built, closed) })
    send()
    expect(screen.getByText("mail on slow sent 1")).toBeInTheDocument()
    // Fast bound: the sender follows it, its count kept; slow let go, nothing else holding it.
    rerender(tuned(true))
    await committed()
    expect(screen.getByText("mail on fast sent 1")).toBeInTheDocument()
    await lettingGo()
    expect(sorted(built)).toStrictEqual(["fast", "mail", "slow"])
    expect(sorted(closed)).toStrictEqual(["slow"])
    rerender(<p>none</p>)
    await lettingGo()
    expect(sorted(closed)).toStrictEqual(sorted(built))
  })
})

describe("a tag bound for each instance drawn", () => {
  it("is made by the class its caller's props pick, an instance each", () => {
    const built = vi.fn<(name: string) => void>()
    render(
      <>
        <Player offline={false} />
        <Player offline />
      </>,
      { wrapper: rootTelling(built) },
    )
    expect(screen.getByText("player: http")).toBeInTheDocument()
    expect(screen.getByText("player: offline")).toBeInTheDocument()
    expect(built.mock.calls).toStrictEqual([["http"], ["offline"]])
  })

  it("is what a component's service below reads by its tag, its own instance's", () => {
    render(
      <>
        <Player offline={false} />
        <Player offline />
      </>,
      { wrapper: rootTelling(vi.fn<(name: string) => void>()) },
    )
    expect(screen.getByText("panel via http")).toBeInTheDocument()
    expect(screen.getByText("panel via offline")).toBeInTheDocument()
  })

  it("is typed by its tag", () => {
    expectTypeOf(Player.useService<typeof Transport>).returns.toEqualTypeOf<Transported>()
  })

  it("is swapped to the class a prop withProps declares picks, as it changes", async () => {
    const built = vi.fn<(name: string) => void>()
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(<DeclaredPlayer offline={false} />, {
      wrapper: rootTelling(built, closed),
    })
    expect(screen.getByText("declared false http")).toBeInTheDocument()
    rerender(<DeclaredPlayer offline />)
    await committed()
    expect(screen.getByText("declared true offline")).toBeInTheDocument()
    expect(built.mock.calls).toStrictEqual([["http"], ["offline"]])
  })

  it.each([false, true])(
    "is swapped to the class new props pick, what reads it below following it (StrictMode %s)",
    async (strict) => {
      const built = vi.fn<(name: string) => void>()
      const closed = vi.fn<(name: string) => void>()
      const wrapper = rootTelling(built, closed)
      const drawn = (offline: boolean): JSX.Element =>
        strict ? (
          <StrictMode>
            <Player offline={offline} />
          </StrictMode>
        ) : (
          <Player offline={offline} />
        )
      const { rerender } = render(drawn(false), { wrapper })
      expect(screen.getByText("player: http")).toBeInTheDocument()
      expect(screen.getByText("panel via http")).toBeInTheDocument()
      // The props picking another class: built once the draw that changed them commits, the
      // facade the panel read pointed at it, and only then the old one let go.
      rerender(drawn(true))
      await committed()
      expect(screen.getByText("player: offline")).toBeInTheDocument()
      expect(screen.getByText("panel via offline")).toBeInTheDocument()
      expect(built.mock.calls).toStrictEqual([["http"], ["offline"]])
      expect(closed.mock.calls).toStrictEqual([["http"]])
    },
  )

  it("keeps its instance when new props pick the same class", async () => {
    const built = vi.fn<(name: string) => void>()
    const { rerender } = render(
      <Player
        offline={false}
        channel="a"
      />,
      { wrapper: rootTelling(built) },
    )
    rerender(
      <Player
        offline={false}
        channel="b"
      />,
    )
    await committed()
    expect(screen.getByText("player: http")).toBeInTheDocument()
    expect(built.mock.calls).toStrictEqual([["http"]])
  })

  // Nothing made again: what read it, in a make or an atom, and what read that in turn, follow
  // the facade.
  it("makes nothing again: what read it, in a make or an atom, follows it", async () => {
    const built = vi.fn<(name: string) => void>()
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(
      <RegistryProvider>
        <Station offline={false} />
      </RegistryProvider>,
      { wrapper: rootTelling(built, closed) },
    )
    await expect(screen.findByText("lazy http")).resolves.toBeInTheDocument()
    expect(sorted(built)).toStrictEqual(
      ["bystander", "deep", "dial", "gauge", "http", "lazy", "reader"].toSorted(byCodeUnits),
    )
    built.mockClear()
    rerender(
      <RegistryProvider>
        <Station offline />
      </RegistryProvider>,
    )
    await expect(screen.findByText("lazy offline")).resolves.toBeInTheDocument()
    expect(screen.getByText("station offline gauge 1 dial offline")).toBeInTheDocument()
    expect(screen.getByText("reader offline")).toBeInTheDocument()
    expect(screen.getByText("deep offline")).toBeInTheDocument()
    // Built: the class picked alone. Let go: the class swapped away from alone.
    expect(built.mock.calls).toStrictEqual([["offline"]])
    expect(closed.mock.calls).toStrictEqual([["http"]])
  })

  it("is made by a class reading its component's props, which its caller hands", () => {
    render(<Named label="a" />, { wrapper: rootTelling(vi.fn<(name: string) => void>()) })
    expect(screen.getByText("named player: named a")).toBeInTheDocument()
  })

  // One factory making every service: any class bound for each instance, and any reading no
  // props for the app.
  it("takes any service as the class, for each instance and for the app", () => {
    const PerInstance = pipe(
      RefusedView,
      withComponentProviders(({ configure }) => configure(Transport, { service: SharedTransport })),
    )
    const ForTheApp = pipe(
      RefusedView,
      withRootProviders(({ configure }) => configure(Transport, { service: HttpTransport })),
    )
    render(
      <>
        <PerInstance />
        <ForTheApp />
      </>,
      { wrapper: rootTelling(vi.fn<(name: string) => void>()) },
    )
    expect(screen.getAllByText("refused")).toHaveLength(2)
  })
})

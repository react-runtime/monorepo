import { cleanup, render, screen } from "@testing-library/react"
import { Context, Effect, Layer, pipe } from "effect"
import type { JSX } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { standalone, TestRoot } from "#/modules/testing"
import { propsRef } from "#/modules/tree"
import { Service } from "./Service.ts"
import { configure, withComponentProviders, withRootProviders } from "./withComponentProviders.tsx"

// A shared service carries its providers, self-sufficient without coupling to what is declared
// with withRootProviders, walked down at the type level and at run time: each service lists what
// its make yields, its second argument, a library's class the binding its layer reads (its own
// `providers`); a component declaring X declaring all of it, walked down.

/** Each service's build, by name. */
const built = vi.fn<(name: string) => void>()

afterEach(() => {
  cleanup()
  built.mockClear()
  vi.restoreAllMocks()
})

/** The app's configuration: a shared service reading nothing. */
class Config extends Service<Config>()(
  "compose/Config",
  //
  Effect.sync(() => {
    built("config")
    return { url: "/api" }
  }),
) {}

/** A library's transport: a plain tag, no layer of its own, which the app binds. */
class Transport extends Context.Service<Transport, { readonly url: string }>()(
  "@react-runtime/core/compose/providers.test/Transport",
) {}

/** The app's transport, at the configured address: it carries the configuration it reads. */
class Socket extends Service<Socket>()(
  "compose/Socket",
  [Config],
  Effect.gen(function* () {
    const config = yield* Config
    built("socket")
    return { url: config.url }
  }),
) {}

/** What a library's client reads, for no one service: the transport bound to the socket, kept alive. */
const TRANSPORTED = [configure(Transport, { service: Socket, keepAlive: true })]

/** A library's client: a plain class whose layer reads the transport, which it carries bound. */
class Client extends Context.Service<Client, { readonly via: string }>()(
  "@react-runtime/core/compose/providers.test/Client",
) {
  static readonly layer = Layer.effect(
    Client,
    Effect.map(Transport, (transport) => {
      built("client")
      return { via: transport.url }
    }),
  )

  static readonly providers = TRANSPORTED
}

/** The same client carrying nothing. */
class BareClient extends Context.Service<BareClient, { readonly via: string }>()(
  "@react-runtime/core/compose/providers.test/BareClient",
) {
  static readonly layer = Layer.effect(
    BareClient,
    Effect.map(Transport, (transport) => ({ via: transport.url })),
  )
}

/** An entity's service: it reads the client, which carries what it reads. */
class Articles extends Service<Articles>()(
  "compose/Articles",
  [Client],
  Effect.gen(function* () {
    const client = yield* Client
    built("articles")
    return { via: client.via }
  }),
) {}

/** Another, reading the socket itself: one instance with the client's transport. */
class Session extends Service<Session>()(
  "compose/Session",
  [Socket],
  Effect.gen(function* () {
    const socket = yield* Socket
    built("session")
    return { url: socket.url }
  }),
) {}

/** A page's own service, reading the two entities' services. */
class Shows extends Service<Shows>()(
  "compose/Shows",
  //
  Effect.gen(function* () {
    const articles = yield* Articles
    const session = yield* Session
    return { line: `${articles.via} ${session.url}` }
  }),
) {}

function PageView(): JSX.Element {
  return <p>{Page.useService(Shows).line}</p>
}
// It declares the two services its own reads, nothing they read in turn.
const Page = pipe(PageView, withRootProviders(Articles, Session), withComponentProviders(Shows))

/** A component's service reading the socket, which no component declares but a service carries. */
class ShowsSocket extends Service<ShowsSocket>()(
  "compose/ShowsSocket",
  //
  Effect.map(Socket, (socket) => ({ url: socket.url })),
) {}

function SocketPageView(): JSX.Element {
  return <p>{`socket ${SocketPage.useService(ShowsSocket).url}`}</p>
}
const SocketPage = pipe(
  SocketPageView,
  withRootProviders(Session),
  withComponentProviders(ShowsSocket),
)

/** Another class answering the transport. */
class OtherSocket extends Service<OtherSocket>()(
  "compose/OtherSocket",
  //
  Effect.succeed({ url: "/other" }),
) {}

/** A service carrying the transport bound to the other class. */
class Rival extends Service<Rival>()(
  "compose/Rival",
  [configure(Transport, { service: OtherSocket })],
  Effect.map(Transport, (transport) => ({ url: transport.url })),
) {}

/** A page's own service, reading the rival beside the articles. */
class ShowsRival extends Service<ShowsRival>()(
  "compose/ShowsRival",
  //
  Effect.gen(function* () {
    const rival = yield* Rival
    const articles = yield* Articles
    return { line: `${rival.url} ${articles.via}` }
  }),
) {}

function ClashingView(): JSX.Element {
  return <p>{Clashing.useService(ShowsRival).line}</p>
}
// The two services it declares carry the transport bound to two classes (Articles through its
// client).
const Clashing = pipe(
  ClashingView,
  withRootProviders(Articles, Rival),
  withComponentProviders(ShowsRival),
)

describe("a shared service's providers (its second argument)", () => {
  it("are declared with it, walked down: a component declares what its services read alone", () => {
    render(<Page />, { wrapper: TestRoot })
    expect(screen.getByText("/api /api")).toBeInTheDocument()
    // Each once: the transport the two carry one socket, over one configuration.
    expect(
      built.mock.calls.map(([name]) => name).toSorted((a, b) => a.localeCompare(b)),
    ).toStrictEqual(["articles", "client", "config", "session", "socket"])
  })

  it("count as declared for the component's own services, by type and at run time", () => {
    render(<SocketPage />, { wrapper: TestRoot })
    expect(screen.getByText("socket /api")).toBeInTheDocument()
  })

  it("draw a story of nothing but the component: its services carry what they need", () => {
    const Alone = pipe(Page, standalone())
    render(<Alone />)
    expect(screen.getByText("/api /api")).toBeInTheDocument()
  })

  it("refuse a tag two services a composition declares bind to two classes, naming both", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => render(<Clashing />, { wrapper: TestRoot })).toThrow(
      /Transport is declared twice, answered by [\w\-./@]*compose\/OtherSocket and by [\w\-./@]*compose\/Socket/u,
    )
  })

  // One factory making every service: a list takes any service made for the app, one reading its
  // component's props refused by type, its build refusing the props it reads.
  it("take services made for the app: one reading props refused by type, any other taken", () => {
    /** Reads its component's props: made for each instance drawn alone. */
    class Named extends Service<Named>()(
      "compose/Named",
      //
      Effect.map(propsRef<{ readonly name: string }>(), () => ({ named: true })),
    ) {}
    const Holds = Service<{ readonly holds: true }>()(
      "compose/Holds",
      // @ts-expect-error -- Named reads its component's props (propsRef): a list takes services made for the app
      [Named],
      Effect.succeed(1),
    )
    expect(Holds.providers).toHaveLength(1)
    expect(configure(Shows, {})).toBeDefined()
  })

  // What a service's own make reads, a list leaves out, as one read from above (withUpstream) or
  // declared by its composition: checked where it is provided.
  it("are held by type to what their entries read in turn; the make's own reads where it is provided", () => {
    /** Reads the configuration, carrying nothing. */
    class Lacking extends Service<Lacking>()(
      "compose/Lacking",
      [],
      Effect.map(Config, (config) => config),
    ) {}
    /** Carries a client carrying nothing, without what the client reads. */
    class HalfClient extends Service<HalfClient>()(
      "compose/HalfClient",
      // @ts-expect-error -- the bare client reads Transport, which the providers lack
      [BareClient],
      Effect.gen(function* () {
        return yield* BareClient
      }),
    ) {}
    const undeclared = pipe(
      PageView,
      // @ts-expect-error -- Lacking reads Config, a shared service: declare Config in this withRootProviders
      withRootProviders(Lacking),
    )
    const declared = pipe(PageView, withRootProviders(Config, Lacking))
    expect([HalfClient, undeclared, declared]).toHaveLength(3)
  })
})

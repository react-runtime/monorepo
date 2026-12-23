import { act, cleanup, render, screen } from "@testing-library/react"
import { userEvent } from "@testing-library/user-event"
import { Context, Effect, Layer, pipe, SubscriptionRef } from "effect"
import { useReducer, type JSX } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { testRootWith } from "#/modules/testing"
import { propsRef } from "#/modules/tree"
import { withComponentProviders, withRootProviders } from "./withComponentProviders.tsx"
import { Service } from "./Service.ts"

// A service made at the root by a component declaring it so, to add services to the root lazily
// for reuse later (propsRef throws in such a service): made once, the first time a component
// declaring it is drawn, over the root's services alone, and reused by every component declaring
// it after; a component's service reads it only where its own component declares it (a component
// must be self-sufficient).

// The letting-go waits on a fake clock: only setTimeout and clearTimeout faked, what the scope
// tree lets a node go with, and the clock kept moving with real time, so user events, findBy and
// waitFor run as usual; a helper advances it past the wait at once.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Where the service below tells it was built and closed: a root service of the test's. */
class Lives extends Context.Service<
  Lives,
  { readonly built: (id: string) => void; readonly closed: (id: string) => void }
>()("@react-runtime/core/compose/root.test/Lives") {}

/** A root service the shared one is built over. */
class Greeting extends Context.Service<Greeting, { readonly word: string }>()(
  "@react-runtime/core/compose/root.test/Greeting",
) {}

/** A service any component may want, depending on no component: made at the root. */
class Printing extends Context.Service<Printing, { readonly id: string; readonly word: string }>()(
  "@react-runtime/core/compose/root.test/Printing",
) {
  static readonly layer: Layer.Layer<Printing, never, Lives | Greeting> = Layer.effect(
    Printing,
    Effect.gen(function* () {
      const lives = yield* Lives
      const { word } = yield* Greeting
      const id = crypto.randomUUID()
      lives.built(id)
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          lives.closed(id)
        }),
      )
      return { id, word }
    }),
  )
}

/** A component's own service, made for each instance. */
class Local extends Service<Local>()(
  "compose/Local",
  //
  Effect.sync(() => ({ local: true })),
) {}

/** A service built over a component's own: no root service, as the root holds no Local. */
class OverLocal extends Context.Service<OverLocal, { readonly over: true }>()(
  "@react-runtime/core/compose/root.test/OverLocal",
) {
  static readonly layer: Layer.Layer<OverLocal, never, Local> = Layer.effect(
    OverLocal,
    Effect.gen(function* () {
      yield* Local
      return { over: true as const }
    }),
  )
}

/** A service reading its component's props: no root service either. */
class Titled extends Context.Service<Titled, { readonly title: string }>()(
  "@react-runtime/core/compose/root.test/Titled",
) {
  static readonly layer = Layer.effect(
    Titled,
    Effect.flatMap(propsRef<{ readonly title: string }>(), SubscriptionRef.get),
  )
}

/**
 * A component's own service handing its view the instance of Printing its component declares: a
 * view reads its component services alone.
 */
class Showing extends Service<Showing>()(
  "compose/Showing",
  //
  Effect.map(Printing, ({ id }) => ({ id })),
) {}

/** A component declaring Printing at the root, withRootProviders' function form: its view shows the instance. */
const Declaring = pipe(
  DeclaringView,
  withRootProviders(({ configure }) => configure(Printing, { debug: false })),
  withComponentProviders(Showing),
)

function DeclaringView(): JSX.Element {
  const printing = Declaring.useService(Showing)
  return <p>{`declaring ${printing.id}`}</p>
}

/** A component's own service yielding Printing in its make: found only where its component declares it. */
class Reading extends Service<Reading>()(
  "compose/Reading",
  //
  Effect.gen(function* () {
    const { id, word } = yield* Printing
    return { id, word }
  }),
) {}

/** A component declaring Printing nowhere, reading it through its own service: refused. */
const Reader = pipe(ReaderView, withComponentProviders(Reading))

function ReaderView(): JSX.Element {
  const printing = Reader.useService(Reading)
  return <p>{`reading ${printing.id} ${printing.word}`}</p>
}

/** A component declaring Printing for the app, reading it through its own service. */
const DeclaringReader = pipe(
  DeclaringReaderView,
  withRootProviders(Printing),
  withComponentProviders(Reading),
)

function DeclaringReaderView(): JSX.Element {
  const printing = DeclaringReader.useService(Reading)
  return <p>{`reading ${printing.id} ${printing.word}`}</p>
}

/** A component declaring Printing kept alive, as the keepers below do, reading it through its own service. */
const KeepingReader = pipe(
  KeepingReaderView,
  withRootProviders(({ configure }) => configure(Printing, { keepAlive: true })),
  withComponentProviders(Reading),
)

function KeepingReaderView(): JSX.Element {
  const printing = KeepingReader.useService(Reading)
  return <p>{`reading kept ${printing.id} ${printing.word}`}</p>
}

/** A component with its own Local, a child declaring OverLocal at the root under it. */
const WithLocal = pipe(WithLocalView, withComponentProviders(Local))

function WithLocalView(): JSX.Element {
  WithLocal.useService(Local)
  // @ts-expect-error -- OverLocalAtRoot's composition is refused by type (below)
  return <OverLocalAtRoot />
}

/** OverLocal read by a component's service: built as it is first read, never before. */
class ReadsOverLocal extends Service<ReadsOverLocal>()(
  "compose/ReadsOverLocal",
  //
  Effect.map(OverLocal, ({ over }) => ({ over })),
) {}

const OverLocalAtRoot = pipe(
  OverLocalView,
  // @ts-expect-error -- OverLocal, provided for the app, reads Local, a component's service: refused at run time too
  withRootProviders(OverLocal),
  withComponentProviders(ReadsOverLocal),
)

/** OverLocalAtRoot's hook, its composition refused by type (above, never under TypeScript 7). */
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the composition the types refuse, read to pin the run time's refusal
const overLocalHook = OverLocalAtRoot as unknown as {
  readonly useService: (service: typeof ReadsOverLocal) => { readonly over: boolean }
}

function OverLocalView(): JSX.Element {
  return <p>{`over ${String(overLocalHook.useService(ReadsOverLocal).over)}`}</p>
}

/** Titled read by a component's service: built as it is first read. */
class ReadsTitled extends Service<ReadsTitled>()(
  "compose/ReadsTitled",
  //
  Effect.map(Titled, ({ title }) => ({ title })),
) {}

/** A component declaring Titled, which reads props, at the root. */
const TitledAtRoot = pipe(
  TitledView,
  // @ts-expect-error -- withRootProviders refuses a service whose layer reads its component's props
  withRootProviders(Titled),
  withComponentProviders(ReadsTitled),
)

function TitledView(): JSX.Element {
  return <p>{`titled ${TitledAtRoot.useService(ReadsTitled).title}`}</p>
}

/** Printing declared at the root by withRootProviders, one service listed. */
const Listing = pipe(ListingView, withRootProviders(Printing), withComponentProviders(Showing))

function ListingView(): JSX.Element {
  const printing = Listing.useService(Showing)
  return <p>{`listing ${printing.id}`}</p>
}

/** Printing declared at the root by withRootProviders, a tuple. */
const Tupled = pipe(TupledView, withRootProviders([Printing]), withComponentProviders(Showing))

function TupledView(): JSX.Element {
  const printing = Tupled.useService(Showing)
  return <p>{`tupled ${printing.id}`}</p>
}

/** Printing declared at the root, then a service of the component's own: Printing read by its view. */
const Tagged = pipe(TaggedView, withRootProviders(Printing), withComponentProviders(Local))

function TaggedView(): JSX.Element {
  // @ts-expect-error -- a view reads its component services alone: Printing is provided for the app
  return <p>{`tagged ${String(Tagged.useService(Printing).id)}`}</p>
}

// @ts-expect-error -- withRootProviders refuses a service whose layer reads its component's props
export const refusedAtRoot = withRootProviders(Titled)

/** The declaring component shown or hidden by each click. */
function Switching(): JSX.Element {
  const [shown, flip] = useReducer((now: boolean) => !now, true)
  return (
    <>
      <button
        type="button"
        onClick={flip}
      >
        switch
      </button>
      {shown ? <Declaring /> : <i>hidden</i>}
    </>
  )
}

/** Printing declared at the root and kept alive: withRootProviders' function form. */
const Keeping = pipe(
  KeepingView,
  withRootProviders(({ configure }) => configure(Printing, { keepAlive: true })),
  withComponentProviders(Showing),
)

function KeepingView(): JSX.Element {
  const printing = Keeping.useService(Showing)
  return <p>{`keeping ${printing.id}`}</p>
}

/** Printing kept alive through withRootProviders' function form, in a tuple. */
const KeepingRoot = pipe(
  KeepingRootView,
  withRootProviders(({ configure }) => [configure(Printing, { keepAlive: true })]),
  withComponentProviders(Showing),
)

function KeepingRootView(): JSX.Element {
  const printing = KeepingRoot.useService(Showing)
  return <p>{`keeping root ${printing.id}`}</p>
}

/** Printing kept alive while its props say so: keepAlive follows them. */
const KeepingByProps = pipe(
  KeepingByPropsView,
  withRootProviders(({ configure }, props: { readonly keep: boolean }) =>
    configure(Printing, { keepAlive: props.keep }),
  ),
  withComponentProviders(Showing),
)

function KeepingByPropsView(_: { readonly keep: boolean }): JSX.Element {
  const printing = KeepingByProps.useService(Showing)
  return <p>{`keeping by props ${printing.id}`}</p>
}

/** The lower service of a shared chain: Upper is built over it. */
class Lower extends Context.Service<Lower, { readonly id: string }>()(
  "@react-runtime/core/compose/root.test/Lower",
) {
  static readonly layer: Layer.Layer<Lower, never, Lives> = Layer.effect(
    Lower,
    Effect.gen(function* () {
      const lives = yield* Lives
      const id = crypto.randomUUID()
      lives.built(`lower ${id}`)
      return { id }
    }),
  )
}

/** The upper service of a shared chain, built over Lower. */
class Upper extends Context.Service<Upper, { readonly id: string; readonly lower: string }>()(
  "@react-runtime/core/compose/root.test/Upper",
) {
  static readonly layer: Layer.Layer<Upper, never, Lives | Lower> = Layer.effect(
    Upper,
    Effect.gen(function* () {
      const lives = yield* Lives
      const lower = yield* Lower
      const id = crypto.randomUUID()
      lives.built(`upper ${id}`)
      return { id, lower: lower.id }
    }),
  )
}

/** A component's own service handing its view the chain its component declares. */
class Chained extends Service<Chained>()(
  "compose/Chained",
  //
  Effect.map(Upper, ({ id, lower }) => ({ upper: id, lower })),
) {}

/** How a component configures the chain: each service kept alive or not. */
interface ChainProps {
  readonly upper: boolean
  readonly lower: boolean
}

/** A component declaring the chain, each service kept alive as its props say. */
const Chain = pipe(
  ChainView,
  withRootProviders(({ configure }, props: ChainProps) => [
    configure(Lower, { keepAlive: props.lower }),
    configure(Upper, { keepAlive: props.upper }),
  ]),
  withComponentProviders(Chained),
)

function ChainView(_: { readonly upper: boolean; readonly lower: boolean }): JSX.Element {
  const chain = Chain.useService(Chained)
  return <p>{`chain ${chain.upper} over ${chain.lower}`}</p>
}

/** Past an instance's letting go (a second after its last holder), on the real clock. */
const pastLettingGo = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1200)
  })
}

/** What SwitchingKept draws at each click: the keeper, nothing, a reader declaring it as the keeper does, the keeper. */
const KEPT_STAGES = ["keeper", "nothing", "reader"] as const

/** A component keeping Printing, then nothing past its letting go, then one declaring it alike and reading it. */
function SwitchingKept({ kept }: { readonly kept: "one" | "a tuple" }): JSX.Element {
  const [stage, next] = useReducer((now: number) => (now + 1) % KEPT_STAGES.length, 0)
  const keeper = kept === "one" ? <Keeping /> : <KeepingRoot />
  const shown = KEPT_STAGES[stage]
  return (
    <>
      <button
        type="button"
        onClick={next}
      >
        switch
      </button>
      {shown === "keeper" && keeper}
      {shown === "reader" && <KeepingReader />}
    </>
  )
}

// @ts-expect-error -- no overload of withRootProviders matches: its function form returns Titled, which it refuses (below)
export const refusedKept = withRootProviders(({ configure }) =>
  // @ts-expect-error -- withRootProviders' configure refuses a service whose layer reads its component's props
  configure(Titled, { keepAlive: true }),
)

/** A keeper creating Printing kept alive, beside a component declaring it otherwise or alike. */
const beside = (...shown: ReadonlyArray<"declaring" | "keeping">): JSX.Element => (
  <>
    <KeepingByProps
      key="creator"
      keep
    />
    {shown.includes("declaring") && <Declaring key="declaring" />}
    {shown.includes("keeping") && <Keeping key="keeping" />}
  </>
)

/** What `turning` draws: the first to declare Printing keeping it alive or not, and who else does. */
interface Turned {
  readonly keep: boolean
  readonly reuser: boolean
  readonly declaring: boolean
  readonly later: boolean
}

/**
 * The first to declare Printing, kept alive as `keep` says, beside a reuser keeping it alive, a component
 * declaring it plainly, and two drawn later, declaring it plainly and kept alive.
 */
const turning = ({ keep, reuser, declaring, later }: Turned): JSX.Element => (
  <>
    <KeepingByProps
      key="creator"
      keep={keep}
    />
    {reuser && <Keeping key="reuser" />}
    {declaring && <Declaring key="declaring" />}
    {later && <DeclaringReader key="later-declaring" />}
    {later && <KeepingReader key="later-keeping" />}
  </>
)

/** `ui` under a test's root holding Greeting and a Lives recording into `built` and `closed`. */
const rooted = (
  ui: JSX.Element,
  built: (id: string) => void = vi.fn<(id: string) => void>(),
  closed: (id: string) => void = vi.fn<(id: string) => void>(),
) =>
  render(ui, {
    wrapper: testRootWith(
      Layer.mergeAll(
        Layer.succeed(Lives, { built, closed }),
        Layer.succeed(Greeting, { word: "hello" }),
      ),
    ),
  })

describe("a service provided for the app by a component (withRootProviders)", () => {
  it("is made once at the root, by the first component declaring it, and reused by every other declaring it", () => {
    const built = vi.fn<(id: string) => void>()
    rooted(
      <>
        <Declaring />
        <Declaring />
        <DeclaringReader />
      </>,
      built,
    )
    const id = built.mock.calls[0]?.[0] ?? ""
    expect(built).toHaveBeenCalledExactlyOnceWith(id)
    expect(screen.getAllByText(`declaring ${id}`)).toHaveLength(2)
    // Built over the root's services.
    expect(screen.getByText(`reading ${id} hello`)).toBeInTheDocument()
  })

  // Held by the components providing it, not for the app's life: available from everywhere for
  // reuse, and let go once it has no consumers.
  it("is let go once the last component declaring it is gone, and made anew when one declares it again", async () => {
    const built = vi.fn<(id: string) => void>()
    const closed = vi.fn<(id: string) => void>()
    rooted(<Switching />, built, closed)
    const first = built.mock.calls[0]?.[0] ?? ""
    expect(screen.getByText(`declaring ${first}`)).toBeInTheDocument()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "switch" }))
    // Past the second an instance outlives its component.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200)
    })
    expect(closed).toHaveBeenCalledExactlyOnceWith(first)
    await user.click(screen.getByRole("button", { name: "switch" }))
    const second = built.mock.calls[1]?.[0] ?? ""
    expect(second).not.toBe(first)
    expect(screen.getByText(`declaring ${second}`)).toBeInTheDocument()
  })

  // Kept for the app's life once a component provides it so: a component can add a service to
  // the root that outlives its last subscriber.
  it.each(["one", "a tuple"] as const)(
    "outlives its last provider when kept alive (%s), reused by a component declaring it after, never closed",
    async (kept) => {
      const built = vi.fn<(id: string) => void>()
      const closed = vi.fn<(id: string) => void>()
      rooted(<SwitchingKept kept={kept} />, built, closed)
      const first = built.mock.calls[0]?.[0] ?? ""
      expect(screen.getByText(new RegExp(`keeping (root )?${first}`, "u"))).toBeInTheDocument()
      const user = userEvent.setup()
      await user.click(screen.getByRole("button", { name: "switch" }))
      // Past the second a provided instance outlives its component.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1200)
      })
      expect(closed).not.toHaveBeenCalled()
      // Drawn only now, past the keeper's letting go: a reader declaring it alike reuses it.
      await user.click(screen.getByRole("button", { name: "switch" }))
      expect(screen.getByText(`reading kept ${first} hello`)).toBeInTheDocument()
      await user.click(screen.getByRole("button", { name: "switch" }))
      expect(screen.getByText(new RegExp(`keeping (root )?${first}`, "u"))).toBeInTheDocument()
      expect(built).toHaveBeenCalledExactlyOnceWith(first)
    },
  )

  // keepAlive holds an instance, it makes no other (it is no immutable configuration, and
  // keepAlive false needs no new instance): every declaration shares the one built alike, and
  // the root holds it from the moment a declaration keeping it alive acquires it, for the app's
  // life.
  it("is one instance however its declarations keep it alive, kept once one keeping it alive holds it", async () => {
    const built = vi.fn<(id: string) => void>()
    const closed = vi.fn<(id: string) => void>()
    const { rerender } = rooted(beside(), built, closed)
    const kept = built.mock.calls[0]?.[0] ?? ""
    // Declaring it plainly reuses the kept one, as does keeping it alive.
    rerender(beside("declaring"))
    expect(screen.getByText(`declaring ${kept}`)).toBeInTheDocument()
    rerender(beside("declaring", "keeping"))
    expect(screen.getByText(`keeping ${kept}`)).toBeInTheDocument()
    rerender(<p>none</p>)
    await pastLettingGo()
    expect(closed).not.toHaveBeenCalled()
    expect(built).toHaveBeenCalledExactlyOnceWith(kept)
  })

  it("is kept for good once a declaration keeping it alive reuses it, however it was built", async () => {
    const built = vi.fn<(id: string) => void>()
    const closed = vi.fn<(id: string) => void>()
    const { rerender } = rooted(<Declaring />, built, closed)
    const plain = built.mock.calls[0]?.[0] ?? ""
    rerender(
      <>
        <Declaring />
        <Keeping />
      </>,
    )
    expect(screen.getByText(`keeping ${plain}`)).toBeInTheDocument()
    rerender(<p>none</p>)
    await pastLettingGo()
    expect(closed).not.toHaveBeenCalled()
    rerender(<Declaring />)
    expect(screen.getByText(`declaring ${plain}`)).toBeInTheDocument()
    expect(built).toHaveBeenCalledExactlyOnceWith(plain)
  })

  it("keeps the instance a component holds as its props turn keepAlive on, making nothing again", async () => {
    const built = vi.fn<(id: string) => void>()
    const closed = vi.fn<(id: string) => void>()
    const { rerender } = rooted(<KeepingByProps keep={false} />, built, closed)
    const held = built.mock.calls[0]?.[0] ?? ""
    rerender(<KeepingByProps keep />)
    expect(screen.getByText(`keeping by props ${held}`)).toBeInTheDocument()
    rerender(<p>none</p>)
    await pastLettingGo()
    expect(closed).not.toHaveBeenCalled()
    rerender(<Declaring />)
    expect(screen.getByText(`declaring ${held}`)).toBeInTheDocument()
    expect(built).toHaveBeenCalledExactlyOnceWith(held)
  })

  // Turned off, nothing is let go: a kept instance stays for the app's life once a component
  // turns keepAlive from true to false.
  it("lets go of nothing as a component's props turn keepAlive off, making nothing again", async () => {
    const built = vi.fn<(id: string) => void>()
    const closed = vi.fn<(id: string) => void>()
    const { rerender } = rooted(<KeepingByProps keep />, built, closed)
    const kept = built.mock.calls[0]?.[0] ?? ""
    rerender(<KeepingByProps keep={false} />)
    expect(screen.getByText(`keeping by props ${kept}`)).toBeInTheDocument()
    rerender(<p>none</p>)
    await pastLettingGo()
    expect(closed).not.toHaveBeenCalled()
    expect(built).toHaveBeenCalledExactlyOnceWith(kept)
  })

  it("is shared by components turning keepAlive either way, and by those drawn later", async () => {
    const built = vi.fn<(id: string) => void>()
    const closed = vi.fn<(id: string) => void>()
    const drawn = { keep: true, reuser: false, declaring: false, later: false }
    const { rerender } = rooted(turning(drawn), built, closed)
    const kept = built.mock.calls[0]?.[0] ?? ""
    rerender(turning({ keep: false, reuser: true, declaring: true, later: true }))
    expect(screen.getByText(`keeping by props ${kept}`)).toBeInTheDocument()
    expect(screen.getByText(`keeping ${kept}`)).toBeInTheDocument()
    expect(screen.getByText(`declaring ${kept}`)).toBeInTheDocument()
    expect(screen.getByText(`reading ${kept} hello`)).toBeInTheDocument()
    expect(screen.getByText(`reading kept ${kept} hello`)).toBeInTheDocument()
    rerender(<p>none</p>)
    await pastLettingGo()
    expect(closed).not.toHaveBeenCalled()
    expect(built).toHaveBeenCalledExactlyOnceWith(kept)
  })

  // A chain is one however each of its services is kept alive: a service configured otherwise is
  // not built anew, nor what was built over it.
  it("is one chain however each of its services is kept alive", () => {
    const built = vi.fn<(id: string) => void>()
    rooted(
      <>
        <Chain
          upper
          lower={false}
        />
        <Chain
          upper={false}
          lower={false}
        />
        <Chain
          upper
          lower
        />
      </>,
      built,
    )
    const chains = screen.getAllByText(/^chain /u).map((one) => one.textContent)
    expect(chains).toStrictEqual(chains.map(() => chains[0]))
    expect(built.mock.calls.map(([id]) => id.split(" ", 1)[0])).toStrictEqual(["lower", "upper"])
  })

  it("is found by no component's service whose component does not declare it", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => rooted(<Reader />)).toThrow(
      /reads @react-runtime\/core\/compose\/root\.test\/Printing, which nothing it is built over provides/u,
    )
  })

  it("is found by no such service while another component provides it either", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() =>
      rooted(
        <>
          <Declaring />
          <Reader />
        </>,
      ),
    ).toThrow(
      /reads @react-runtime\/core\/compose\/root\.test\/Printing, which nothing it is built over provides/u,
    )
  })

  it("is built over the root's services alone, never a component's", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => rooted(<WithLocal />)).toThrow(/compose\/Local/u)
  })

  it("is declared by withRootProviders, any number of services or a tuple: withComponentProviders' step, each made at the root", () => {
    const built = vi.fn<(id: string) => void>()
    rooted(
      <>
        <Listing />
        <Tupled />
        <DeclaringReader />
      </>,
      built,
    )
    const id = built.mock.calls[0]?.[0] ?? ""
    expect(built).toHaveBeenCalledExactlyOnceWith(id)
    expect(screen.getByText(`listing ${id}`)).toBeInTheDocument()
    expect(screen.getByText(`tupled ${id}`)).toBeInTheDocument()
    expect(screen.getByText(`reading ${id} hello`)).toBeInTheDocument()
  })

  it("is never read by a view: its composition's hook reads its component services alone", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => rooted(<Tagged />)).toThrow(
      /root\.test\/Printing is not a component service \S+ declares/u,
    )
  })

  it("refuses its propsRef, naming it, as it has no component's props", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    // @ts-expect-error -- TitledAtRoot's composition is refused by type (above): its props are no longer typed
    expect(() => rooted(<TitledAtRoot title="t" />)).toThrow(
      /root\.test\/Titled is provided for the app \(withRootProviders\): made at the root, it has no component's props/u,
    )
  })
})

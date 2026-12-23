import { RegistryContext, RegistryProvider, useAtom, useAtomValue } from "@effect/atom-react"
import { act, cleanup, render, screen } from "@testing-library/react"
import { userEvent } from "@testing-library/user-event"
import { Effect, Layer, pipe } from "effect"
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity"
import { useReducer, type JSX, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest"
import {
  Service,
  releaseWhenUnread,
  withComponentProviders,
  ScopedRuntime,
  type ServiceRuntime,
} from "#/modules/compose"
import { testRootWith } from "#/modules/testing"

// A service's atoms held for its life, as they are tied to its component's lifecycle, releasing one
// unread an opt-in: from their first read until the service is gone, releaseWhenUnread opting one
// out.

// The letting-go waits on a fake clock: only setTimeout and clearTimeout faked, what the scope
// tree lets a node go with, and the clock kept moving with real time, so user events, findBy and
// waitFor run as before; a helper advances it past the wait at once.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** When an instance's running atom's Effect starts and stops, by the instance's id. */
const started = vi.fn<(id: string) => void>()
const stopped = vi.fn<(id: string) => void>()

/**
 * A component's service, its atoms made through its runtime: a count, one released once unread, a
 * family, and an Effect's atom.
 */
class Counter extends Service<Counter>()(
  "atom/Counter",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const id = crypto.randomUUID()
    const count = yield* runtime.make(0)
    const released = yield* runtime.make(0)
    const item = yield* runtime.family((key: string) =>
      Effect.flatMap(runtime.make(0), (atom) => runtime.withLabel(atom, key)),
    )
    const running = yield* runtime.atom(
      Effect.gen(function* () {
        started(id)
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            stopped(id)
          }),
        )
        return id
      }),
    )
    return { count, released: released.pipe(releaseWhenUnread), item, running }
  }),
) {}

/** A count shown with a button adding one. */
function Count({
  atom,
  name,
}: {
  readonly atom: Atom.Writable<number>
  readonly name: string
}): JSX.Element {
  const [count, set] = useAtom(atom)
  return (
    <button
      type="button"
      onClick={() => {
        set(count + 1)
      }}
    >
      {`${name} ${String(count)}`}
    </button>
  )
}

/** The running atom's value. */
function Running({ atom }: { readonly atom: Atom.Atom<AsyncResult.AsyncResult<string>> }) {
  const running = useAtomValue(atom)
  return <p>{AsyncResult.isSuccess(running) ? `running ${running.value}` : "waiting"}</p>
}

/** Its parts shown or hidden by a button, the service living as long as the page. */
function PageView(): JSX.Element {
  const counter = Page.useService(Counter)
  const [shown, flip] = useReducer((now: boolean) => !now, true)
  return (
    <>
      <button
        type="button"
        onClick={flip}
      >
        parts
      </button>
      {shown && (
        <>
          <Count
            atom={counter.count}
            name="count"
          />
          <Count
            atom={counter.released}
            name="released"
          />
          <Count
            atom={counter.item("a")}
            name="item"
          />
          <Running atom={counter.running} />
        </>
      )}
    </>
  )
}
const Page = pipe(PageView, withComponentProviders(Counter))

/** The page drawn until dropped. */
function Dropping({ children }: { readonly children: ReactNode }): JSX.Element {
  const [shown, drop] = useReducer(() => false, true)
  return (
    <>
      <button
        type="button"
        onClick={drop}
      >
        drop
      </button>
      {shown && children}
    </>
  )
}

/** The page under a registry and a test's root. */
const drawn = () =>
  render(
    <RegistryProvider>
      <Dropping>
        <Page />
      </Dropping>
    </RegistryProvider>,
    { wrapper: testRootWith(Layer.empty) },
  )

/** Real time past `ms`, in an act. */
const after = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/** Past the registry's own scheduling of a release. */
const SETTLED = 20

/** Past a component instance's letting go (the scope tree's default, a second). */
const LET_GO = 1100

describe("a service's atoms", () => {
  it("keep their values while nothing reads them, for the service's life", async () => {
    drawn()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "count 0" }))
    await user.click(screen.getByRole("button", { name: "count 1" }))
    await user.click(screen.getByRole("button", { name: "item 0" }))
    await user.click(screen.getByRole("button", { name: "parts" }))
    await after(SETTLED)
    await user.click(screen.getByRole("button", { name: "parts" }))
    expect(screen.getByRole("button", { name: "count 2" })).toBeInTheDocument()
    // A family's member too.
    expect(screen.getByRole("button", { name: "item 1" })).toBeInTheDocument()
  })

  it("are released once nothing reads them when they opt in (releaseWhenUnread)", async () => {
    drawn()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "released 0" }))
    await user.click(screen.getByRole("button", { name: "parts" }))
    await after(SETTLED)
    await user.click(screen.getByRole("button", { name: "parts" }))
    expect(screen.getByRole("button", { name: "released 0" })).toBeInTheDocument()
  })

  it("start at their first read, run while nothing reads them, and stop once the service is gone", async () => {
    drawn()
    const shown = await screen.findByText(/^running /u)
    const id = shown.textContent.replace("running ", "")
    /** The calls of `recorded` for this instance. */
    const of = (recorded: typeof started) => recorded.mock.calls.filter(([one]) => one === id)
    expect(of(started)).toHaveLength(1)
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "parts" }))
    await after(SETTLED)
    expect(of(stopped)).toHaveLength(0)
    await user.click(screen.getByRole("button", { name: "drop" }))
    await after(LET_GO)
    expect(of(stopped)).toHaveLength(1)
    expect(of(started)).toHaveLength(1)
  })
})

// None outlives its instance: effect-atom keeps an atom made keepAlive (setIdleTTL's until its
// time runs out) after its last reader, and what it reads, so one of an instance would stay in the
// registry once it was gone (a shared service's among them, after it closed), a refresh key would
// run it again only for its run to be refused, and the instance's close would name it read
// outside. The runtime hands neither on, and on one made so by hand the properties are left out,
// with a warning: in the shape as the service is built, a family's member as it is made.

/** Which of the two (and autoDispose, which lets go at once) a service's runtime has at run time. */
const offered = vi.fn<(names: ReadonlyArray<string>) => void>()

class Offered extends Service<Offered>()(
  "atom/Offered",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    offered(["keepAlive", "setIdleTTL", "autoDispose"].filter((name) => Reflect.has(runtime, name)))
    return { offered: true }
  }),
) {}

function OfferedView(): JSX.Element {
  return <p>{`offered ${String(OfferedPage.useService(Offered).offered)}`}</p>
}
const OfferedPage = pipe(OfferedView, withComponentProviders(Offered))

/** The atoms made so by hand below, handed out for the tests to look at. */
const madeByHand = vi.fn<(atom: Atom.Atom<number>) => void>()

/** A count made keepAlive by hand, and an atom of the make reading it. */
class KeptByHand extends Service<KeptByHand>()(
  "atom/KeptByHand",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    // eslint-disable-next-line react-runtime/no-plain-atoms -- made so by hand: what its build leaves out
    const count = Atom.keepAlive(yield* runtime.make(0))
    madeByHand(count)
    const doubled = yield* runtime.make((get) => get(count) * 2)
    return { count, doubled }
  }),
) {}

function KeptByHandView(): JSX.Element {
  return <p>{`doubled ${String(useAtomValue(KeptByHandPage.useService(KeptByHand).doubled))}`}</p>
}
const KeptByHandPage = pipe(KeptByHandView, withComponentProviders(KeptByHand))

/** A count given an idle time to live by hand. */
class LingeringByHand extends Service<LingeringByHand>()(
  "atom/LingeringByHand",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    // eslint-disable-next-line react-runtime/no-plain-atoms -- given so by hand: what its build leaves out
    const count = Atom.setIdleTTL(yield* runtime.make(0), "1 minute")
    madeByHand(count)
    return { count }
  }),
) {}

function LingeringByHandView(): JSX.Element {
  return (
    <p>{`count ${String(useAtomValue(LingeringByHandPage.useService(LingeringByHand).count))}`}</p>
  )
}
const LingeringByHandPage = pipe(LingeringByHandView, withComponentProviders(LingeringByHand))

/** A count with no time to live: let go at once once nothing reads it, as releaseWhenUnread's are. */
class AtOnce extends Service<AtOnce>()(
  "atom/AtOnce",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const count = yield* runtime.make(0)
    return { count: yield* runtime.autoDispose(count) }
  }),
) {}

function AtOnceView(): JSX.Element {
  return <p>{`count ${String(useAtomValue(AtOncePage.useService(AtOnce).count))}`}</p>
}
const AtOncePage = pipe(AtOnceView, withComponentProviders(AtOnce))

/** A family whose members are made keepAlive by hand. */
class KeptMembers extends Service<KeptMembers>()(
  "atom/KeptMembers",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const item = yield* runtime.family((_key: string) =>
      Effect.map(runtime.make(0), (atom) => {
        // eslint-disable-next-line react-runtime/no-plain-atoms -- made so by hand: what making a member leaves out
        const member = Atom.keepAlive(atom)
        madeByHand(member)
        return member
      }),
    )
    return { item }
  }),
) {}

function KeptMembersView(): JSX.Element {
  return <p>{`item ${String(useAtomValue(KeptMembersPage.useService(KeptMembers).item("a")))}`}</p>
}
const KeptMembersPage = pipe(KeptMembersView, withComponentProviders(KeptMembers))

/** `element` drawn alone in a registry of its own. */
const drawnAlone = (element: JSX.Element) =>
  render(<RegistryProvider>{element}</RegistryProvider>, { wrapper: testRootWith(Layer.empty) })

/** `children` drawn until dropped by a button. */
function Droppable({ children }: { readonly children: ReactNode }): JSX.Element {
  const [shown, drop] = useReducer(() => false, true)
  return (
    <>
      <button
        type="button"
        onClick={drop}
      >
        drop
      </button>
      {shown && children}
    </>
  )
}

/** The warnings given since `warn` was spied on. */
const warned = (warn: {
  readonly mock: { readonly calls: ReadonlyArray<ReadonlyArray<unknown>> }
}) => warn.mock.calls.map(([text]) => String(text))

describe("an atom outliving its instance", () => {
  it("is no runtime's to make: neither keepAlive nor setIdleTTL is on its type or handed on", () => {
    expectTypeOf<ServiceRuntime>().not.toHaveProperty("keepAlive")
    expectTypeOf<ServiceRuntime>().not.toHaveProperty("setIdleTTL")
    offered.mockClear()
    drawnAlone(<OfferedPage />)
    expect(screen.getByText("offered true")).toBeInTheDocument()
    expect(offered).toHaveBeenCalledWith(["autoDispose"])
  })

  it("made keepAlive by hand has it left out, said in a warning, and goes with its instance", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue(undefined)
    madeByHand.mockClear()
    const registry = AtomRegistry.make()
    render(
      <RegistryContext value={registry}>
        <Droppable>
          <KeptByHandPage />
        </Droppable>
      </RegistryContext>,
      { wrapper: testRootWith(Layer.empty) },
    )
    expect(screen.getByText("doubled 0")).toBeInTheDocument()
    const [count] = madeByHand.mock.calls[0] ?? []
    expect(count?.keepAlive).toBe(false)
    expect(warned(warn)).toStrictEqual([
      expect.stringMatching(
        /^count of \S+KeptByHand's atoms: it was made keepAlive, which is left out\./u,
      ),
    ])
    expect(count !== undefined && registry.getNodes().has(count)).toBe(true)
    await userEvent.setup().click(screen.getByRole("button", { name: "drop" }))
    await after(LET_GO)
    // Gone with its instance, as an atom of the make reading it left it no reader.
    expect(count !== undefined && registry.getNodes().has(count)).toBe(false)
  })

  it("given an idle time to live by hand has it left out too, and one let go at once is left alone", () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue(undefined)
    madeByHand.mockClear()
    drawnAlone(<LingeringByHandPage />)
    expect(screen.getByText("count 0")).toBeInTheDocument()
    expect(madeByHand.mock.calls[0]?.[0].idleTTL).toBeUndefined()
    expect(warned(warn)).toStrictEqual([
      expect.stringMatching(
        /^count of \S+LingeringByHand's atoms: it was given an idle time to live \(setIdleTTL\), which is left out\./u,
      ),
    ])
    cleanup()
    warn.mockClear()
    drawnAlone(<AtOncePage />)
    expect(screen.getByText("count 0")).toBeInTheDocument()
    expect(warn).not.toHaveBeenCalled()
  })

  it("made a family's member keepAlive by hand has it left out as the member is made", () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue(undefined)
    madeByHand.mockClear()
    drawnAlone(<KeptMembersPage />)
    expect(screen.getByText("item 0")).toBeInTheDocument()
    const [member] = madeByHand.mock.calls[0] ?? []
    expect(madeByHand).toHaveBeenCalledExactlyOnceWith(member)
    expect(member?.keepAlive).toBe(false)
    // Once, as the member is made: left out of it, a later read finds nothing to say.
    expect(warned(warn)).toStrictEqual([
      expect.stringMatching(
        /^a member of item of \S+KeptMembers's atoms: it was made keepAlive, which is left out\./u,
      ),
    ])
  })
})

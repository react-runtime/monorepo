import { RegistryProvider, useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import { act, cleanup, render, screen } from "@testing-library/react"
import { userEvent } from "@testing-library/user-event"
import { Effect, Layer, pipe, Stream } from "effect"
import { AsyncResult, type Atom } from "effect/reactivity"
import { useReducer, type JSX, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  Service,
  withComponentProviders,
  withRootProviders,
  ScopedRuntime,
} from "#/modules/compose"
import { testRootWith } from "#/modules/testing"

// An instance's atoms bound to it: what an atom runs stops as its instance closes, before the
// make's finalizers and the shared services it was built over (not last, on effect-atom's next
// task), a run asked for after is refused, and an atom something outside still reads is named in a
// warning (rather than running on for good).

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

/** What happened, in order: the tests' record. */
const events = vi.fn<(event: string) => void>()

/** The events recorded since the test began. */
const recorded = (): ReadonlyArray<string> => events.mock.calls.map(([event]) => event)

/** A shared service the component's is built over. */
class Shared extends Service<Shared>()(
  "atom/Shared",
  Effect.gen(function* () {
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        events("shared closed")
      }),
    )
    return { open: true }
  }),
) {}

/**
 * A component's service: an Effect's atom over the shared service (done at once, a finalizer of
 * its run), one still running (never done), a Stream's, and one following a count (each run's
 * finalizer naming the count).
 */
class Own extends Service<Own>()(
  "atom/Own",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const shared = yield* Shared
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        events("make finalizer")
      }),
    )
    const done = yield* runtime.atom(
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            events("done stopped")
          }),
        )
        return String(shared.open)
      }),
    )
    const running = yield* runtime.atom(
      Effect.never.pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            events("running interrupted")
          }),
        ),
      ),
    )
    const streaming = yield* runtime.atom(
      Stream.concat(Stream.succeed(1), Stream.never).pipe(
        Stream.ensuring(
          Effect.sync(() => {
            events("stream ended")
          }),
        ),
      ),
    )
    const slow = yield* runtime.atom(
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() =>
          Effect.andThen(
            Effect.sleep("10 millis"),
            Effect.sync(() => {
              events("slow finalizer done")
            }),
          ),
        )
        return "slow"
      }),
    )
    const count = yield* runtime.make(0)
    const following = yield* runtime.atom((get) =>
      Effect.gen(function* () {
        const n = get(count)
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            events(`following ${String(n)} stopped`)
          }),
        )
        return n
      }),
    )
    return { done, running, streaming, slow, count, following }
  }),
) {}

/** As many runs as a large board keeps live (225 cells and its lists): more than one close's budget. */
const RUNS = 600

/** A component's service with many live Effect atoms: a family's members, read through one atom. */
class Many extends Service<Many>()(
  "atom/Many",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const member = yield* runtime.family((index: number) =>
      runtime.atom(
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              events("member stopped")
            }),
          )
          return index
        }),
      ),
    )
    const total = yield* runtime.make(
      (get) =>
        Array.from({ length: RUNS }, (_, index) => get(member(index))).filter(AsyncResult.isSuccess)
          .length,
    )
    return { total }
  }),
) {}

function ManyView(): JSX.Element {
  return <p>{`total ${String(useAtomValue(ManyOwner.useService(Many).total))}`}</p>
}
const ManyOwner = pipe(ManyView, withComponentProviders(Many))

/**
 * A component's service whose make's finalizer runs past Effect's budget of operations (2048): the
 * tree's synchronous close lets it finish (a close in Chromium yielded part way and failed before
 * the tree's builds and closes prevented yields; jsdom never showed it, so this guards the outcome).
 */
class Long extends Service<Long>()(
  "atom/Long",
  //
  Effect.gen(function* () {
    yield* Effect.addFinalizer(() =>
      Effect.andThen(
        Effect.forEach(Array.from({ length: 3000 }), () => Effect.void, { discard: true }),
        Effect.sync(() => {
          events("long finalizer done")
        }),
      ),
    )
    return { long: true }
  }),
) {}

function LongView(): JSX.Element {
  return <p>{`long ${String(LongOwner.useService(Long).long)}`}</p>
}
const LongOwner = pipe(LongView, withComponentProviders(Long))

/** An atom's AsyncResult as text. */
function Shown({
  atom,
  name,
}: {
  readonly atom: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>
  readonly name: string
}): JSX.Element {
  const result = useAtomValue(atom)
  const refresh = useAtomRefresh(atom)
  const text = AsyncResult.match(result, {
    onInitial: () => "waiting",
    onSuccess: ({ value }) => `value ${String(value)}`,
    onFailure: ({ cause }) => `failed ${String(cause)}`,
  })
  return (
    <button
      type="button"
      onClick={refresh}
    >{`${name}: ${text}`}</button>
  )
}

/** The atoms handed out of the instance, for a reader outside it. */
const handed = vi.fn<(atom: Atom.Atom<AsyncResult.AsyncResult<string>>) => void>()

/** The component's view: its atoms shown, the count bumped by a button, its done atom handed out. */
function OwnerView(): JSX.Element {
  const own = Owner.useService(Own)
  const bump = useAtomSet(own.count)
  handed(own.done)
  return (
    <>
      <Shown
        atom={own.done}
        name="done"
      />
      <Shown
        atom={own.running}
        name="running"
      />
      <Shown
        atom={own.streaming}
        name="streaming"
      />
      <Shown
        atom={own.following}
        name="following"
      />
      <Shown
        atom={own.slow}
        name="slow"
      />
      <button
        type="button"
        onClick={() => {
          bump((n) => n + 1)
        }}
      >
        bump
      </button>
    </>
  )
}
const Owner = pipe(OwnerView, withRootProviders(Shared), withComponentProviders(Own))

/** A reader outside the instance: the done atom the owner handed out, kept after it is gone. */
function Outside(): JSX.Element | null {
  const [atom] = handed.mock.calls.at(-1) ?? []
  return atom === undefined ? null : (
    <Shown
      atom={atom}
      name="outside"
    />
  )
}

/** The owner drawn until dropped, and the outside reader once shown. */
function Page({ children }: { readonly children: ReactNode }): JSX.Element {
  const [shown, drop] = useReducer(() => false, true)
  const [outside, show] = useReducer(() => true, false)
  return (
    <>
      <button
        type="button"
        onClick={drop}
      >
        drop
      </button>
      <button
        type="button"
        onClick={show}
      >
        outside
      </button>
      {shown && children}
      {outside && <Outside />}
    </>
  )
}

/** Real time past `ms`, in an act. */
const after = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/** Past an instance's letting go (the scope tree's default, a second). */
const LET_GO = 1100

/** The page drawn, its atoms read once. */
const drawn = async () => {
  events.mockClear()
  handed.mockClear()
  render(
    <RegistryProvider>
      <Page>
        <Owner />
      </Page>
    </RegistryProvider>,
    { wrapper: testRootWith(Layer.empty) },
  )
  await expect(
    screen.findByRole("button", { name: "done: value true" }),
  ).resolves.toBeInTheDocument()
  await expect(
    screen.findByRole("button", { name: "streaming: value 1" }),
  ).resolves.toBeInTheDocument()
  return userEvent.setup()
}

describe("an instance's atoms", () => {
  it("stop as it closes, before its make's finalizers and the shared services it was built over", async () => {
    const user = await drawn()
    await user.click(screen.getByRole("button", { name: "drop" }))
    await after(LET_GO)
    const all = recorded()
    const at = (event: string) => all.indexOf(event)
    expect(all).toStrictEqual(
      expect.arrayContaining([
        "done stopped",
        "running interrupted",
        "stream ended",
        "following 0 stopped",
        "make finalizer",
        "shared closed",
      ]),
    )
    // Every atom's stop (each present, above) before the make's finalizer.
    expect(
      Math.max(
        ...["done stopped", "running interrupted", "stream ended", "following 0 stopped"].map(at),
      ),
    ).toBeLessThan(at("make finalizer"))
    expect(at("make finalizer")).toBeLessThan(at("shared closed"))
  })

  it("let a run's finalizer that waits finish, though the instance closes synchronously", async () => {
    const user = await drawn()
    await user.click(screen.getByRole("button", { name: "drop" }))
    await after(LET_GO)
    await after(50)
    expect(recorded()).toContain("slow finalizer done")
  })

  it("stop hundreds of live runs in one close, synchronously", async () => {
    events.mockClear()
    render(
      <RegistryProvider>
        <Page>
          <ManyOwner />
        </Page>
      </RegistryProvider>,
      { wrapper: testRootWith(Layer.empty) },
    )
    await expect(screen.findByText(`total ${String(RUNS)}`)).resolves.toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole("button", { name: "drop" }))
    await after(LET_GO)
    expect(recorded().filter((event) => event === "member stopped")).toHaveLength(RUNS)
  })

  it("close synchronously past Effect's budget of operations", async () => {
    events.mockClear()
    render(
      <RegistryProvider>
        <Page>
          <LongOwner />
        </Page>
      </RegistryProvider>,
      { wrapper: testRootWith(Layer.empty) },
    )
    expect(screen.getByText("long true")).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole("button", { name: "drop" }))
    await after(LET_GO)
    expect(recorded()).toContain("long finalizer done")
  })

  it("end each run's finalizers with the run while the instance lives", async () => {
    const user = await drawn()
    await user.click(screen.getByRole("button", { name: "bump" }))
    await expect(
      screen.findByRole("button", { name: "following: value 1" }),
    ).resolves.toBeInTheDocument()
    await after(20)
    expect(recorded()).toContain("following 0 stopped")
    expect(recorded()).not.toContain("following 1 stopped")
    await user.click(screen.getByRole("button", { name: "drop" }))
    await after(LET_GO)
    expect(recorded().filter((event) => event === "following 0 stopped")).toHaveLength(1)
    expect(recorded()).toContain("following 1 stopped")
  })

  it("stop for a reader outside the instance, refuse to run again, and say who still reads them", async () => {
    const warned = vi.spyOn(console, "warn").mockReturnValue(undefined)
    const user = await drawn()
    await user.click(screen.getByRole("button", { name: "outside" }))
    await user.click(screen.getByRole("button", { name: "drop" }))
    await after(LET_GO)
    // Stopped, though still read: its run's finalizer before the make's.
    expect(recorded().indexOf("done stopped")).toBeLessThan(recorded().indexOf("make finalizer"))
    expect(screen.getByRole("button", { name: "outside: value true" })).toBeInTheDocument()
    expect(warned).toHaveBeenCalledWith(
      expect.stringMatching(
        /^@react-runtime\/core\/atom\/Own is gone, but done of its atoms is still read outside it\./u,
      ),
    )
    // Asked to run again (a refresh), refused, naming the service.
    await user.click(screen.getByRole("button", { name: "outside: value true" }))
    await expect(
      screen.findByRole("button", {
        name: /^outside: failed .*An atom of @react-runtime\/core\/atom\/Own was asked to run after/u,
      }),
    ).resolves.toBeInTheDocument()
  })

  it("warn of nothing when nothing outside the instance reads them", async () => {
    const warned = vi.spyOn(console, "warn").mockReturnValue(undefined)
    const user = await drawn()
    await user.click(screen.getByRole("button", { name: "drop" }))
    await after(LET_GO)
    expect(warned).not.toHaveBeenCalled()
  })
})

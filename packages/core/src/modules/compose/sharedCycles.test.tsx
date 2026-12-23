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

// A cycle of holds between shared services through their atoms is refused, naming it: a shared
// service reading another in an atom holds it for its whole life, so one reading back what holds
// it, in its make or an atom, would make a cycle Effect's RcMap never lets go of, neither instance
// closed but with the app. Make-time cycles are refused too (cycleError).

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

/** Where the services below tell they were closed: a root service of the test's. */
class Lives extends Context.Service<Lives, { readonly closed: (name: string) => void }>()(
  "@react-runtime/core/compose/sharedCycles.test/Lives",
) {}

/** `name` told closed to Lives as its instance's scope closes. */
const living = (name: string): Effect.Effect<void, never, Lives | Scope.Scope> =>
  Effect.gen(function* () {
    const lives = yield* Lives
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        lives.closed(name)
      }),
    )
  })

/** A shared service's name, read in another's atom or make. */
interface Named {
  readonly name: string
}

/** Reads Pong in an atom. */
class Ping extends Service<Ping>()(
  "compose/Ping",
  //
  Effect.gen(function* () {
    yield* living("ping")
    const runtime = yield* ScopedRuntime
    const other = yield* runtime.atom(Effect.map(pongNamed(), (one) => one.name))
    return { name: "ping", other }
  }),
) {}

/** Reads Ping in an atom: back what holds it. */
class Pong extends Service<Pong>()(
  "compose/Pong",
  //
  Effect.gen(function* () {
    yield* living("pong")
    const runtime = yield* ScopedRuntime
    const other = yield* runtime.atom(Effect.map(pingNamed(), (one) => one.name))
    return { name: "pong", other }
  }),
) {}

/** Both read by a component's service, their atoms handed on. */
class BothShown extends Service<BothShown>()(
  "compose/BothShown",
  //
  Effect.gen(function* () {
    const ping = yield* Ping
    const pong = yield* Pong
    return { ping: ping.other, pong: pong.other }
  }),
) {}

/** What an atom's result reads as: its value, why it failed, or that it waits. */
const shown = (result: AsyncResult.AsyncResult<string, unknown>): string => {
  if (AsyncResult.isSuccess(result)) return result.value
  if (AsyncResult.isFailure(result)) {
    const error = Cause.squash(result.cause)
    return `failed: ${error instanceof Error ? error.message : String(error)}`
  }
  return "waiting"
}

function BothView(): JSX.Element {
  const { ping, pong } = Both.useService(BothShown)
  return (
    <>
      <p>{`ping reads ${shown(useAtomValue(ping))}`}</p>
      <p>{`pong reads ${shown(useAtomValue(pong))}`}</p>
    </>
  )
}
const Both = pipe(BothView, withRootProviders(Ping, Pong), withComponentProviders(BothShown))

/** Reads Echo in an atom, Echo built for that read. */
class Call extends Service<Call>()(
  "compose/Call",
  //
  Effect.gen(function* () {
    yield* living("call")
    const runtime = yield* ScopedRuntime
    const other = yield* runtime.atom(Effect.map(echoNamed(), (one) => one.name))
    return { name: "call", other }
  }),
) {}

/** Reads Call in its make: built for Call's atom, it would hold Call, which holds it. */
class Echo extends Service<Echo>()(
  "compose/Echo",
  //
  Effect.gen(function* () {
    yield* living("echo")
    const call = yield* callNamed()
    return { name: `echo of ${call.name}` }
  }),
) {}

/** Call read by a component's service, its atom handed on: Echo read by nothing else. */
class CallShown extends Service<CallShown>()(
  "compose/CallShown",
  //
  Effect.map(Call, (call) => ({ call: call.other })),
) {}

function CallerView(): JSX.Element {
  const { call } = Caller.useService(CallShown)
  return <p>{`call reads ${shown(useAtomValue(call))}`}</p>
}
const Caller = pipe(CallerView, withRootProviders(Call, Echo), withComponentProviders(CallShown))

/** `children` under one registry, kept across draws. */
const page = (children: JSX.Element | null): JSX.Element => (
  <RegistryProvider>{children}</RegistryProvider>
)

// Each service read as an Effect of its name, its requirement out of the reader's type: classes
// each reading the other are refused by type (a class referenced in its own base expression), and
// these, declared with their return types and hoisted, keep the cycle out of the types.

/** Pong, as Ping's atom reads it. */
function pongNamed(): Effect.Effect<Named> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a service class is an Effect of its shape; its requirement is what the test hides from the types
  return Pong as unknown as Effect.Effect<Named>
}

/** Ping, as Pong's atom reads it. */
function pingNamed(): Effect.Effect<Named> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- as pongNamed's
  return Ping as unknown as Effect.Effect<Named>
}

/** Echo, as Call's atom reads it. */
function echoNamed(): Effect.Effect<Named> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- as pongNamed's
  return Echo as unknown as Effect.Effect<Named>
}

/** Call, as Echo's make reads it. */
function callNamed(): Effect.Effect<Named> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- as pongNamed's
  return Call as unknown as Effect.Effect<Named>
}

/** Past every letting go: a node's second, then the builds it replaced. */
const lettingGo = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1500)
  })
}

describe("a cycle of holds between shared services, through their atoms", () => {
  it("is refused at the read closing it, naming it, and lets both go with their holder", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(page(<Both />), {
      wrapper: testRootWith(Layer.succeed(Lives, { closed })),
    })
    // Ping's atom read Pong, which holds nothing back; Pong's, reading Ping back, refused.
    expect(screen.getByText("ping reads pong")).toBeDefined()
    expect(
      screen.getByText(
        /^pong reads failed: The shared services \S*compose\/Pong -> \S*compose\/Ping -> \S*compose\/Pong would each hold the next/u,
      ),
    ).toBeDefined()
    rerender(page(null))
    await lettingGo()
    expect(
      closed.mock.calls.map(([name]) => name).toSorted((a, b) => a.localeCompare(b)),
    ).toStrictEqual(["ping", "pong"])
  })

  it("is refused where one built for an atom's read reads the reader back in its make", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const closed = vi.fn<(name: string) => void>()
    const { rerender } = render(page(<Caller />), {
      wrapper: testRootWith(Layer.succeed(Lives, { closed })),
    })
    expect(
      screen.getByText(
        /^call reads failed: The shared services \S*compose\/Call -> \S*compose\/Echo -> \S*compose\/Call would each hold the next/u,
      ),
    ).toBeDefined()
    rerender(page(null))
    await lettingGo()
    // Echo's build refused part way, closed with what it had made; Call let go with its holder.
    expect(
      closed.mock.calls.map(([name]) => name).toSorted((a, b) => a.localeCompare(b)),
    ).toStrictEqual(["call", "echo"])
  })
})

import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Scheduler,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect"
import { AsyncResult, AtomRegistry } from "effect/reactivity"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ScopedRuntime, Service } from "#/modules/compose"

// What an instance's atoms run, bound to it as it closes:
// a `pull` atom's every pull, not its first alone; a run made uninterruptible waited for rather
// than interrupted; a subscriptionRef's subscription and writes; and an atom's work after an async
// step yielding as Effect's fibers do, not under the tree's no-yield setting.

afterEach(() => {
  vi.restoreAllMocks()
})

/** What happened, in order: the tests' record. */
const events = vi.fn<(event: string) => void>()

/** The events recorded since the test began. */
const recorded = (): ReadonlyArray<string> => events.mock.calls.map(([event]) => event)

/** `event` recorded, as an Effect. */
const noted = (event: string): Effect.Effect<void> =>
  Effect.sync(() => {
    events(event)
  })

/** Real time past a few milliseconds. */
const after = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 5)
  })

/**
 * An instance of `tag`'s service built from `layer` in a scope of its own over `context` (the
 * tree's build gives a layer the context it builds in), and its close, by a fiber of its own as
 * the tree closes an instance (closeInTree).
 */
const builtWith = <I, S>(
  tag: Context.Key<I, S>,
  layer: Layer.Layer<I>,
  context: Context.Context<never> = Context.empty(),
): { readonly shape: S; readonly close: () => void } => {
  const scope = Effect.runSync(Scope.make())
  const services = Effect.runSync(
    Effect.provideContext(Layer.buildWithMemoMap(layer, Layer.makeMemoMapUnsafe(), scope), context),
  )
  return {
    shape: Context.get(services, tag),
    close: () => {
      Effect.runFork(Scope.close(scope, Exit.void))
    },
  }
}

/** A failure's message, or the result's tag. */
const told = (result: AsyncResult.AsyncResult<unknown, unknown>): string =>
  AsyncResult.isFailure(result) ? Cause.pretty(result.cause) : result._tag

/** A pull atom over a stream whose first pull answers and whose second waits for good. */
class Pulled extends Service<Pulled>()(
  "atom/Pulled",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    yield* Effect.addFinalizer(() => noted("make finalizer"))
    const pulled = yield* runtime.pull(
      Stream.concat(
        Stream.succeed(1),
        Stream.fromEffect(Effect.never.pipe(Effect.onInterrupt(() => noted("pull interrupted")))),
      ).pipe(Stream.ensuring(noted("stream ended"))),
    )
    return { pulled }
  }),
) {}

describe("a pull atom of an instance", () => {
  it("has the pull in progress interrupted and its stream ended as the instance closes, before its make's finalizers", async () => {
    events.mockClear()
    vi.spyOn(console, "warn").mockReturnValue(undefined)
    const { shape, close } = builtWith(Pulled, Pulled.layer)
    const registry = AtomRegistry.make()
    registry.mount(shape.pulled)
    await after()
    // Its second pull, a fiber of effect-atom's own, waiting for good.
    registry.set(shape.pulled, undefined)
    await after()
    close()
    await after()
    const all = recorded()
    expect(all).toStrictEqual(
      expect.arrayContaining(["pull interrupted", "stream ended", "make finalizer"]),
    )
    expect(all.indexOf("pull interrupted")).toBeLessThan(all.indexOf("make finalizer"))
    expect(all.indexOf("stream ended")).toBeLessThan(all.indexOf("make finalizer"))
  })

  it("refuses a pull asked once the instance is gone, naming the service", async () => {
    vi.spyOn(console, "warn").mockReturnValue(undefined)
    const { shape, close } = builtWith(Pulled, Pulled.layer)
    const registry = AtomRegistry.make()
    registry.mount(shape.pulled)
    await after()
    close()
    await after()
    registry.set(shape.pulled, undefined)
    await after()
    expect(told(registry.get(shape.pulled))).toMatch(
      /An atom of @react-runtime\/core\/atom\/Pulled was asked to run after/u,
    )
  })
})

/** An atom made uninterruptible, waiting for a gate, beside an interruptible one waiting for good. */
class Held extends Service<Held>()(
  "atom/Held",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const gate = yield* Deferred.make<boolean>()
    yield* Effect.addFinalizer(() => noted("make finalizer"))
    const held = yield* runtime.atom(
      Deferred.await(gate).pipe(
        Effect.andThen(noted("held done")),
        Effect.onInterrupt(() => noted("held interrupted")),
      ),
      { uninterruptible: true },
    )
    const running = yield* runtime.atom(
      Effect.never.pipe(Effect.onInterrupt(() => noted("running interrupted"))),
    )
    return {
      held,
      running,
      open: (): void => {
        Deferred.doneUnsafe(gate, Effect.succeed(true))
      },
    }
  }),
) {}

describe("an uninterruptible atom of an instance", () => {
  it("is waited for as the instance closes, not interrupted, its make's finalizers after it", async () => {
    events.mockClear()
    vi.spyOn(console, "warn").mockReturnValue(undefined)
    const { shape, close } = builtWith(Held, Held.layer)
    const registry = AtomRegistry.make()
    registry.mount(shape.held)
    registry.mount(shape.running)
    await after()
    close()
    await after()
    // The interruptible one stopped at once; the close waiting on the uninterruptible one.
    expect(recorded()).toStrictEqual(["running interrupted"])
    shape.open()
    await after()
    expect(recorded()).toStrictEqual(["running interrupted", "held done", "make finalizer"])
  })
})

/** A subscriptionRef's atom of a ref given directly, and of one an Effect makes. */
class Refs extends Service<Refs>()(
  "atom/Refs",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const raw = yield* SubscriptionRef.make(10)
    const rawMade = yield* SubscriptionRef.make(20)
    const direct = yield* runtime.subscriptionRef(raw)
    const made = yield* runtime.subscriptionRef(Effect.succeed(rawMade))
    return { raw, rawMade, direct, made }
  }),
) {}

/** A subscriptionRef's atom's value, its AsyncResult's value where it has one. */
const valueOf = (value: unknown): unknown =>
  AsyncResult.isAsyncResult(value) && AsyncResult.isSuccess(value) ? value.value : value

describe("a subscriptionRef atom of an instance", () => {
  it("follows its ref while the instance lives and stops as it closes, a ref given directly too", async () => {
    vi.spyOn(console, "warn").mockReturnValue(undefined)
    const { shape, close } = builtWith(Refs, Refs.layer)
    const registry = AtomRegistry.make()
    registry.mount(shape.direct)
    registry.mount(shape.made)
    await after()
    Effect.runSync(SubscriptionRef.set(shape.raw, 11))
    Effect.runSync(SubscriptionRef.set(shape.rawMade, 21))
    await after()
    expect([registry.get(shape.direct), valueOf(registry.get(shape.made))]).toStrictEqual([11, 21])
    close()
    await after()
    Effect.runSync(SubscriptionRef.set(shape.raw, 12))
    Effect.runSync(SubscriptionRef.set(shape.rawMade, 22))
    await after()
    expect([registry.get(shape.direct), valueOf(registry.get(shape.made))]).toStrictEqual([11, 21])
  })

  it("takes writes while the instance lives and refuses them once it is gone, naming the service", async () => {
    vi.spyOn(console, "warn").mockReturnValue(undefined)
    const { shape, close } = builtWith(Refs, Refs.layer)
    const registry = AtomRegistry.make()
    registry.mount(shape.direct)
    registry.mount(shape.made)
    await after()
    registry.set(shape.direct, 13)
    registry.set(shape.made, 23)
    expect([
      Effect.runSync(SubscriptionRef.get(shape.raw)),
      Effect.runSync(SubscriptionRef.get(shape.rawMade)),
    ]).toStrictEqual([13, 23])
    close()
    await after()
    const refused = /An atom of @react-runtime\/core\/atom\/Refs was asked to run after/u
    expect(() => {
      registry.set(shape.direct, 14)
    }).toThrow(refused)
    expect(() => {
      registry.set(shape.made, 24)
    }).toThrow(refused)
    expect(Effect.runSync(SubscriptionRef.get(shape.raw))).toBe(13)
  })
})

/** An atom whose work after an async step runs past Effect's budget of operations (2048). */
class Busy extends Service<Busy>()(
  "atom/Busy",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const busy = yield* runtime.atom(
      Effect.gen(function* () {
        yield* Effect.sleep("1 millis")
        yield* Effect.sync(() => {
          queueMicrotask(() => {
            events("microtask")
          })
        })
        yield* Effect.forEach(Array.from({ length: 5000 }), () => Effect.void, { discard: true })
        events("long work done")
      }),
    )
    return { busy }
  }),
) {}

describe("an atom of an instance the tree builds", () => {
  it("yields as Effect's fibers do once past an async step, the tree's no-yield setting not its own", async () => {
    events.mockClear()
    // Built as the tree builds (tree/scopes.ts' `synchronous`): no automatic yield in the build.
    const { shape } = builtWith(
      Busy,
      Busy.layer,
      Context.make(Scheduler.PreventSchedulerYield, true),
    )
    const registry = AtomRegistry.make()
    registry.mount(shape.busy)
    await vi.waitFor(() => {
      expect(recorded()).toContain("long work done")
    })
    // A microtask queued before the work got its turn as the work yielded part way.
    expect(recorded()).toStrictEqual(["microtask", "long work done"])
  })
})

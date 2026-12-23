import { Context, Effect, Exit, Layer, Scope } from "effect"
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity"
import { describe, expect, it } from "vitest"
import { ScopedRuntime, Service } from "#/modules/compose"

// A service's shape as kept for its life: what it holds
// stays usable, an AtomRuntime's methods, an atom's fields and a method's `this` among it, and
// keeping a family's members costs the same each however many there are.

/**
 * An instance of `tag`'s service built from `layer` in a scope of its own, and its close, by a
 * fiber of its own as the tree closes an instance.
 */
const builtWith = <I, S>(
  tag: Context.Key<I, S>,
  layer: Layer.Layer<I>,
): { readonly shape: S; readonly close: () => void } => {
  const scope = Effect.runSync(Scope.make())
  const services = Effect.runSync(Layer.buildWithMemoMap(layer, Layer.makeMemoMapUnsafe(), scope))
  return {
    shape: Context.get(services, tag),
    close: () => {
      Effect.runFork(Scope.close(scope, Exit.void))
    },
  }
}

/** A clock, what a runtime of the module's provides. */
class Clock extends Context.Service<Clock, { readonly now: number }>()(
  "@react-runtime/core/atom/keptShape.test/Clock",
) {}

/** An effect-atom runtime of the module's over a clock, which a service hands out in its shape. */
const CLOCK = Atom.runtime(Layer.succeed(Clock, { now: 7 }))

/** A shape holding a runtime, a labelled atom and a method reading `this`. */
class Holder extends Service<Holder>()(
  "atom/Holder",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const count = yield* runtime.withLabel(yield* runtime.make(3), "count")
    return {
      clock: CLOCK,
      count,
      factor: 2,
      times(this: { readonly factor: number }, n: number): number {
        return n * this.factor
      },
    }
  }),
) {}

describe("a service's shape, kept", () => {
  it("keeps a runtime's methods, an atom's fields and a method's `this`", () => {
    const { shape, close } = builtWith(Holder, Holder.layer)
    const registry = AtomRegistry.make()
    const now = shape.clock.atom(Effect.map(Clock, (clock) => clock.now))
    const read = registry.get(now)
    expect(AsyncResult.isSuccess(read) && read.value).toBe(7)
    expect(shape.count.label?.[0]).toBe("count")
    expect(registry.get(shape.count)).toBe(3)
    expect(shape.times(4)).toBe(8)
    close()
  })
})

/** A family of Effect atoms, each a run of the instance's. */
class Many extends Service<Many>()(
  "atom/Many",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const member = yield* runtime.family((index: number) => runtime.atom(Effect.succeed(index)))
    return { member }
  }),
) {}

/** Milliseconds to read `count` members of a fresh instance's family, each kept and run. */
const timed = (count: number): number => {
  const { shape, close } = builtWith(Many, Many.layer)
  const registry = AtomRegistry.make()
  const started = performance.now()
  const read = Array.from({ length: count }, (_, index) => registry.get(shape.member(index)))
  const took = performance.now() - started
  expect(read).toHaveLength(count)
  close()
  registry.dispose()
  return took
}

/** The registries' and instances' letting go, run between two measurements. */
const settled = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 20)
  })

/** The fastest of three reads of `count` members: a pause of the machine's or its collector's adds to one only. */
const fastest = async (count: number, left = 3, best = Infinity): Promise<number> => {
  if (left === 0) return best
  await settled()
  return fastest(count, left - 1, Math.min(best, timed(count)))
}

// A time on a shared machine is no test's verdict (perf.test.tsx's rule), so this one runs on
// demand alone: `PERF=1 npx vitest run src/modules/atom/keptShape.test.ts`.
describe("a family of a service's shape", () => {
  it.skipIf(process.env.PERF === undefined)(
    "keeps each member at the same cost however many it has made",
    { timeout: 120_000 },
    async () => {
      // Warm, then the same reads at two sizes, eight times as many: linear bookkeeping takes about
      // eight times as long (five to ten measured, the collector's share growing with the heap); a
      // scan or copy of what is kept at each member, some sixty-four.
      timed(1000)
      const few = await fastest(2000)
      const many = await fastest(16_000)
      expect(many / few).toBeLessThan(25)
    },
  )
})

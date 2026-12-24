import { Context, Effect, Exit, Function, Layer, MutableRef, Scope } from "effect"
import {
  buildError,
  closeInTree,
  exitInTree,
  facadeOf,
  pointerAt,
  subscribeOnRead,
} from "#/modules/tree"
import { keptShape } from "./kept.ts"

// A service bound to a class implementing it, a layer override that declares an abstract tag and
// a concrete class for its layer: `configure(PrintTransport, { service: HttpPrintTransport })` in
// withRootProviders' function form provides PrintTransport, the tag its readers read
// (`yield* PrintTransport`, `X.useService(PrintTransport)`), made by HttpPrintTransport's make. The
// tag is Effect's own (`Context.Service<PrintTransport, Shape>()(key)`, no make) or any service
// class whose own layer the component overrides; the class is a Service whose make makes the tag's
// shape. Tags are not separated from layers for a service's own class: it keeps its static layer,
// which declaring it bare provides. withComponentProviders binds a tag too, its binding then made
// for each instance drawn (to any Service).

/**
 * A class implementing a service, as a binding makes it: a Service's, its `make` the instance (the
 * service's shape), whose requirements its binding's build meets or fails naming one (the types of
 * withRootProviders' configure hold them).
 */
export interface Implementation {
  readonly key: string
  readonly make: Effect.Effect<unknown>
}

/** A service's tag as a binding takes it: an Effect service class, its key. */
export type ServiceTag = Context.Key<unknown, unknown> & { readonly key: string }

/**
 * A service bound to the class implementing it, as withComponentProviders' step and the scope tree take it:
 * the tag's key, a layer making the tag's instance (a facade over the class's instance, its atoms
 * held for its life, as a Service's own layer holds them: kept.ts), the tag, the class's key, which
 * tells this binding's instance from another's of the same tag, and the class.
 */
export interface Binding {
  readonly key: string
  readonly layer: Layer.Layer<unknown>
  readonly tag: ServiceTag
  readonly implementation: string
  readonly concrete: Implementation
}

// A binding's instance is a facade, so its dependencies swap without disposal: its readers read a
// facade made from the first implementation's shape (the scope tree's facade.ts), and a class its
// component's props pick later is swapped in behind it (Switch), its readers never made again.

/** What a binding's node holds of one implementation: its class's key, its shape, its scope. */
interface Implemented {
  readonly key: string
  readonly shape: unknown
  readonly scope: Scope.Closeable
}

/**
 * How a binding's node points its facade at another class (withComponentProviders' step, as its
 * component's props pick it): that class's instance, kept or built, the facade pointed at it, and
 * only then the one it pointed at let go, unless the binding keeps each class it picks (keepAlive);
 * one kept found again as it was left. A build that fails throws naming the class and `component`,
 * the facade left as it was.
 */
export interface Switch {
  readonly swap: (implementation: Implementation, keeps: boolean, component: string) => void
}

/** Where a binding's node keeps its Switch, beside its tag: a key of its own a tag. */
export const switchOf = Function.memoize((tag: ServiceTag) =>
  Context.Service<Switch>(`${tag.key}/switch`),
)

/**
 * `implementation`'s instance made in a scope of its own forked from `scope` (the binding's
 * node's build's), its atoms held for its life (keptShape); closed if its make fails.
 */
const madeIn = (implementation: Implementation, scope: Scope.Scope): Effect.Effect<Implemented> =>
  Effect.gen(function* () {
    const own = yield* Scope.fork(scope, "sequential")
    const shape = yield* Effect.flatMap(implementation.make, (made) =>
      keptShape(made, implementation.key),
    ).pipe(
      Effect.provideService(Scope.Scope, own),
      Effect.onError((cause) => Scope.close(own, Exit.failCause(cause))),
    )
    return { key: implementation.key, shape, scope: own }
  })

/**
 * A binding's layer's make, for each node: the first class's instance, the facade over it handed
 * to readers under the tag, and the node's Switch under its own key. A later class is built in a
 * scope forked from the node's build's, over what the first was built over (the build's context:
 * the nodes above, the component's props, the shared services its component declares), each kept
 * by class while the binding keeps each it picks.
 */
const switched = (tag: ServiceTag, implementation: Implementation) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope
    const context = yield* Effect.context()
    const first = yield* madeIn(implementation, scope)
    const { pointer, point } = pointerAt(first.shape)
    const at = MutableRef.make(first)
    const kept = MutableRef.make<ReadonlyMap<string, Implemented>>(new Map())
    const built = (next: Implementation, component: string): Implemented => {
      const exit = exitInTree(madeIn(next, scope).pipe(Effect.provideContext(context)))
      if (Exit.isFailure(exit))
        throw buildError({ service: next.key, component }, false, exit.cause)
      return exit.value
    }
    const swap: Switch["swap"] = (next, keeps, component) => {
      const from = MutableRef.get(at)
      if (next.key === from.key) return
      const to = MutableRef.get(kept).get(next.key) ?? built(next, component)
      MutableRef.set(at, to)
      // Readers' atoms read the new one at once, before anything of the old one stops.
      point(to.shape)
      if (keeps) {
        MutableRef.update(
          kept,
          (all) => new Map([...[...all].filter(([key]) => key !== next.key), [from.key, from]]),
        )
        return
      }
      // Not kept: the one it pointed at let go, and any kept while the binding kept them.
      const letGo = [from, ...[...MutableRef.get(kept).values()].filter((one) => one !== to)]
      MutableRef.set(kept, new Map())
      letGo.forEach((one) => {
        closeInTree(one.scope, one.key)
      })
    }
    return Context.make(tag, facadeOf(first.shape, pointer)).pipe(
      Context.add(switchOf(tag), { swap }),
    )
  })

/** Every binding of a tag, by its implementing class: one object a pair, as the tree keeps it. */
const bindingsOf = Function.memoize((tag: ServiceTag) =>
  Function.memoize((implementation: Implementation): Binding => {
    const binding: Binding = {
      key: tag.key,
      layer: Layer.effectContext(switched(tag, implementation)),
      tag,
      implementation: implementation.key,
      concrete: implementation,
    }
    // A binding made for each instance (withComponentProviders' configure): its tag's reads are
    // seen (reads.ts), so the scope tree knows what read it, which a node made again in place
    // tells (a shared service its component no longer includes, a service a list leaves out).
    subscribeOnRead(tag)
    return binding
  }),
)

/**
 * `tag` bound to `implementation`: the same object every time for one tag and class, so the scope
 * tree keeps one instance of it for the app, and a class edited under Fast Refresh, another object,
 * is made anew in its place.
 */
export const implementedBy = (tag: ServiceTag, implementation: Implementation): Binding =>
  bindingsOf(tag)(implementation)

// A tag bound in withRootProviders is not a global injection token: it is tied to the component
// declaring it, and only that declaration looks up the concrete layer, so the lookup stays
// deterministic. The class is a shared service, made for the app or found alive by its class, and
// the tag reaches the services built for the component declaring it alone (the scope tree's
// Declared, its Variants).

/** Where a binding made in withRootProviders marks itself: what the providers step reads it by. */
const ROOT_BINDING = Symbol.for("@react-runtime/core/compose/rootBinding")

/**
 * A tag bound to a shared service's class in withRootProviders (`configure(Tag, { service: Class })`):
 * declared under the tag's key, the class the instance its readers read.
 */
export interface RootBinding {
  readonly key: string
  readonly layer: Layer.Any
  readonly tag: ServiceTag
  readonly implementation: { readonly key: string; readonly layer: Layer.Any }
  readonly [ROOT_BINDING]: true
}

/** Every binding of a tag in withRootProviders, by its class: one object a pair. */
const rootBindingsOf = Function.memoize((tag: ServiceTag) =>
  Function.memoize(
    (implementation: { readonly key: string; readonly layer: Layer.Any }): RootBinding => ({
      key: tag.key,
      layer: implementation.layer,
      tag,
      implementation,
      [ROOT_BINDING]: true,
    }),
  ),
)

/** `tag` bound to the shared service class `implementation` in withRootProviders. */
export const rootBoundBy = (
  tag: ServiceTag,
  implementation: { readonly key: string; readonly layer: Layer.Any },
): RootBinding => rootBindingsOf(tag)(implementation)

/** Whether `value` is a binding made in withRootProviders (rootBoundBy). */
export const isRootBinding = (value: unknown): value is RootBinding =>
  typeof value === "object" && value !== null && Reflect.get(value, ROOT_BINDING) === true

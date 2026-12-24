import { Context, Effect, Effectable, Exit, Option } from "effect"
import type { Atom } from "effect/reactivity"
import { ServiceBuildError } from "./errors.ts"

// A read is a subscription: a shared service another depends on is kept alive while it does,
// whether that one is shared or not, so none is left over a closed one once the other's provider
// goes. A shared service is one whose scope is kept alive by what relies on it, which the scope
// tree keeps in Effect's RcMap. A service is an Effect whose
// class is evaluated by reading it from the fiber's context, which is a map of values: Effect sees
// no edge between what reads it and what it reads, so nothing keeps it alive for its reader. A
// class Service makes asks, as it is read in a build, the build's Subscriber first: the scope tree
// answers a service provided for the app with its instance acquired in the reader's own scope
// (scopes.ts), which keeps it alive while the reader lives and lets it go after; anything else is
// read from the context as before. Its `use` and `useSync`, Effect's own, are made to run the class
// itself, as `Effect.service(X)` is, so they are seen too; and a class Service did not make (a
// plain Context.Service, a library's) is instrumented as a component declares it for the app
// (scopes.ts' declare), so its reads count from then on. Not seen: `Effect.serviceOption(X)` and a
// read of `Effect.context()`, which take the service out of the context with no code of the
// class's run, so nothing can stand in between (Effect 4.1.5 has no `Effect.serviceOptional`). A
// component's service's class is instrumented too: the tree's
// builds answer none for it, so it is read from the context as before, while the standalone
// harness (modules/testing) builds one a service it rebuilds off-tree reads.

/**
 * What a build reads services through (scopes.ts provides one to each build it makes): `tag`'s
 * instance, subscribed to for the reader, or none to read it from the build's context. Read
 * `optional`ly (optionalService), ABSENT when the tree finds none.
 */
export class Subscriber extends Context.Service<
  Subscriber,
  (tag: object, optional?: boolean) => Option.Option<unknown>
>()("@react-runtime/core/tree/reads/Subscriber") {}

/**
 * What a Subscriber answers an optional read finding no instance with: none, decided,
 * rather than none to read it from the build's context, which holds what was there as it was built.
 */
export const ABSENT: unique symbol = Symbol.for("@react-runtime/core/tree/reads/ABSENT")

/**
 * What a component's build reads a service optionally through (scopes.ts provides one to each
 * build of a component's, a module-scoped or an eager holder's node): an atom of `tag`'s instance,
 * an
 * Option, some while the tree provides it to the reader, none while it does not, which the tree
 * sets as it comes and goes, the reader made again for neither. The instance is a stand-in made
 * at its first presence, pointed at whatever instance is present after. One atom a build and
 * service, followed while the build lives. A build with none (a shared service's, one outside the
 * tree) reads through its Subscriber once.
 */
export class OptionalReader extends Context.Service<
  OptionalReader,
  (tag: object) => Atom.Atom<unknown>
>()("@react-runtime/core/tree/reads/OptionalReader") {}

/** What an Effect's evaluation is handed: the fiber, its context the services it reads from. */
interface Evaluating {
  readonly context: Context.Context<never>
}

/** An evaluation the probe below is told apart by. */
const probe = (): Effect.Effect<void> => Exit.void

/**
 * The key an Effect keeps its evaluation under, read off a prototype Effect's public Effectable
 * makes with `probe` as its evaluation: no other way names it.
 */
const EVALUATE: string | undefined = (() => {
  const made: object = Effectable.Prototype<Effect.Effect<void>>({
    label: "probe",
    evaluate: probe,
  })
  return Object.keys(made).find((key) => Reflect.get(made, key) === probe)
})()

/** Marks a class subscribeOnRead has instrumented: once, and its subclasses with it. */
const SUBSCRIBING = Symbol.for("@react-runtime/core/tree/reads/subscribing")

/** A service class of Effect's own, whose `use` and `useSync` tell Effect's apart from a library's. */
const PLAIN = Context.Service<unknown, unknown>()("@react-runtime/core/tree/reads/PLAIN")

/** Effect's own `use` and `useSync` of a service class: reading the fiber's context directly. */
const EFFECT_USE: unknown = Reflect.get(PLAIN, "use")
const EFFECT_USE_SYNC: unknown = Reflect.get(PLAIN, "useSync")

/**
 * `tag`, a service class, read through the build's Subscriber when one is being built: its
 * evaluation, which reads the service from the fiber's context, first asks the Subscriber, and
 * hands over the instance it answers; its `use` and `useSync`, when they are Effect's own, run the
 * class itself, so they ask it too. Outside a build it reads as before. Done once a class; its
 * subclasses (`class X extends Service<X>()(...)`) inherit it.
 */
export const subscribeOnRead = (tag: { readonly key: string }): void => {
  if (EVALUATE === undefined || Reflect.has(tag, SUBSCRIBING)) return
  const evaluated: unknown = Reflect.get(tag, EVALUATE)
  if (typeof evaluated !== "function") return
  Reflect.defineProperty(tag, SUBSCRIBING, { value: true })
  Reflect.defineProperty(tag, EVALUATE, {
    value: (fiber: Evaluating): unknown => {
      const subscribed = Option.flatMap(Context.getOption(fiber.context, Subscriber), (subscribe) =>
        subscribe(tag),
      )
      return Option.isSome(subscribed)
        ? Exit.succeed(subscribed.value)
        : Reflect.apply(evaluated, tag, [fiber])
    },
  })
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a service class is an Effect of its service, evaluated as above
  const asEffect = tag as unknown as Effect.Effect<unknown>
  if (Reflect.get(tag, "use") === EFFECT_USE)
    Reflect.defineProperty(tag, "use", {
      // Typed here by what it does alone: callers see the class's own `use`'s types.
      value: (f: (service: unknown) => Effect.Effect<unknown>) => Effect.flatMap(asEffect, f),
    })
  if (Reflect.get(tag, "useSync") === EFFECT_USE_SYNC)
    Reflect.defineProperty(tag, "useSync", {
      value: (f: (service: unknown) => unknown) => Effect.map(asEffect, f),
    })
}

/**
 * The error of a cycle among shared services being built: `stack`, the keys being built, the
 * outermost first, reaching `key` again.
 */
export const cycleError = (stack: ReadonlyArray<string>, key: string): Error =>
  new Error(
    `The shared services ${[...stack.slice(stack.indexOf(key)), key].join(" -> ")} are each built over the next: one of them has to be built without it.`,
  )

/**
 * The error of a read, in a shared service's atom, closing a cycle of holds: `path`, the keys
 * from the reader through what holds what back to it. Each
 * holds the next for its whole life (what its make read, or its atoms acquired), so none of them
 * would ever be let go but with the app; a make-time cycle is cycleError's.
 */
export const holdCycleError = (path: ReadonlyArray<string>): ServiceBuildError =>
  new ServiceBuildError(
    `The shared services ${path.join(" -> ")} would each hold the next for its whole life, ${path[0] ?? "one"} reading ${path[1] ?? "the next"} in an atom: none of them would ever be let go but with the app. One of them has to do without the next: move what both need into a service neither of them reads.`,
  )

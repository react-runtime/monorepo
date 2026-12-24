import { type Context, Effect, Option } from "effect"
import { Atom } from "effect/reactivity"
import { ABSENT, OptionalReader, Subscriber } from "#/modules/tree"
import type { ServiceTag } from "./implementation.ts"

/**
 * An atom of `service`'s instance while a component above provides it, as an Option: some while
 * it is provided, none while it is not, the reader made again for neither. The read a service's make, or one of
 * its atoms, takes of one a step provides for some props alone (its withComponentProviders'
 * function form leaving it out of some lists) or one its component declares with includeIf, whose
 * hard read (`yield*`) is refused by type and at run time. What it answers while present is a
 * stand-in (the scope tree's facade.ts) made from the first instance present, the same object
 * across absences and returns, pointing at whatever instance is present now: an atom derived from
 * its members keeps its identity, and follows. Before the first presence the atom is none: a
 * stand-in is made from an instance, which does not exist yet. One atom a reader's build and
 * service (asked again, the same atom), followed by the scope tree while that build lives and let
 * go with it (reads.ts' OptionalReader).
 *
 * A build the tree does not follow, a shared service's (which sees what its component declares for
 * the app alone, so what it finds is there for its life) or one outside the tree, reads through
 * its Subscriber, or the build's context, once, the atom answering that for good. It requires
 * nothing: no step's check reads it as a need. Effect's own Effect.serviceOption reads the build's
 * context alone, which the tree cannot see (react-runtime/reads-in-requirements refuses
 * it in a make).
 */
export const optionalService = <S extends ServiceTag>(
  service: S,
): Effect.Effect<Atom.Atom<Option.Option<Context.Service.Shape<S>>>> =>
  Effect.flatMap(Effect.serviceOption(OptionalReader), (reader) =>
    Option.isSome(reader)
      ? Effect.sync(() => presenceOf(reader.value, service))
      : Effect.map(onceRead(service), (found) => Atom.make(found)),
  )

/** The atom the tree follows `service` with for a build (reads.ts' OptionalReader). */
const presenceOf = <S extends ServiceTag>(
  read: Context.Service.Shape<typeof OptionalReader>,
  service: S,
): Atom.Atom<Option.Option<Context.Service.Shape<S>>> =>
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the tree's atom of `service`'s instance under its key, an Option as the tree sets it
  read(service) as Atom.Atom<Option.Option<Context.Service.Shape<S>>>

/** `service`'s instance as a build the tree does not follow reads it once, an Option. */
const onceRead = <S extends ServiceTag>(
  service: S,
): Effect.Effect<Option.Option<Context.Service.Shape<S>>> =>
  Effect.flatMap(Effect.serviceOption(Subscriber), (subscriber) => {
    const read = Option.flatMap(subscriber, (subscribe) => subscribe(service, true))
    if (Option.isNone(read))
      // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- `service`'s instance, its key's: what the context holds under it
      return Effect.serviceOption(service as unknown as Context.Key<S, Context.Service.Shape<S>>)
    return Effect.succeed(
      read.value === ABSENT
        ? Option.none()
        : // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the tree's instance of `service`, read under its key
          Option.some(read.value as Context.Service.Shape<S>),
    )
  })

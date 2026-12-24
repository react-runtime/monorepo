import { Effect, Function, MutableList, MutableRef, Ref, type Scope } from "effect"
import { Atom, type AtomRegistry } from "effect/reactivity"
import { isClass, isFacade, isPlain } from "#/modules/tree"
import type { Bound } from "./runtime.ts"

// A service's atoms live as long as the service, rather than effect-atom forgetting an atom nothing
// reads: an atom tied to a component's lifecycle is not released for having no subscribers, and
// releasing it at once is opt-in. Every atom in the shape a class `Service` makes returns, and
// every atom a function in it returns (a family's members), is held in the registry that reads it
// from its first read until the service's scope closes: a component's service's for the component
// instance's life, a shared one's while anything holds it. Nothing starts before it is read, so
// building a service asks for nothing. `releaseWhenUnread` opts an atom (or a family) out:
// effect-atom lets it go once nothing reads it, as it does any atom.
//
// Letting a hold go only unmounts: effect-atom removes a node nothing reads on its own next task,
// after the rest of the instance's close (its make's finalizers, the shared services it was built
// over), and never one something still reads. What an atom of the instance runs is therefore bound
// to the instance itself (runtime.ts' Bound: stopped as it closes, before its make's finalizers,
// and refused after), and once its holds are let go, an atom it made that something outside it
// still reads is named in a warning.

/** Marks an atom or a family released once nothing reads it (releaseWhenUnread). */
const RELEASED = Symbol.for("@react-runtime/core/compose/kept/released")

/**
 * `atom` (or a family, `Atom.family(...)`) released as soon as nothing reads it, as effect-atom
 * lets any atom go, rather than held for its service's life: `Atom.make(...).pipe(releaseWhenUnread)`.
 */
export const releaseWhenUnread = <T extends object>(atom: T): T => {
  Reflect.defineProperty(atom, RELEASED, { value: true })
  return atom
}

/** An atom held in a registry, and its release. */
interface Hold {
  readonly registry: AtomRegistry.AtomRegistry
  readonly atom: Atom.Atom<unknown>
  readonly release: () => void
}

/** The binding of the instance a shape was made by, which the shape carries (withBound). */
const BOUND = Symbol.for("@react-runtime/core/compose/kept/bound")

/** `shape`, a make's, carrying the binding of the instance that made it, out of sight. */
export const withBound = <A>(shape: A, bound: Bound): A => {
  if (typeof shape === "object" && shape !== null)
    Reflect.defineProperty(shape, BOUND, { value: bound })
  return shape
}

/** The binding a shape carries, if the instance that made it was bound (withBound). */
const boundOfShape = (shape: object): Bound | undefined => {
  const bound: unknown = Reflect.get(shape, BOUND)
  return isBound(bound) ? bound : undefined
}

/** Whether `value` is a binding, as withBound puts one on a shape: its key and the atoms it made. */
const isBound = (value: unknown): value is Bound =>
  typeof value === "object" &&
  value !== null &&
  "key" in value &&
  typeof value.key === "string" &&
  "made" in value &&
  typeof value.made === "object" &&
  value.made !== null

/** A registry's node, as effect-atom's registry hands it out (getNodes). */
type Node =
  ReturnType<AtomRegistry.AtomRegistry["getNodes"]> extends ReadonlyMap<unknown, infer N>
    ? N
    : never

/**
 * Whether something still reads `node`: a listener of its own (a view, a mount), or an atom
 * reading it that something reads in turn. An atom no one reads, waiting for effect-atom to let it
 * go, counts for nothing.
 */
const isRead = (node: Node): boolean => node.listeners.size > 0 || [...node.children].some(isRead)

/**
 * Once an instance is gone, the atoms it made that something outside it still reads, by the
 * shape's names (else their labels), said in a warning naming the service: they run nothing more
 * (runtime.ts), but whatever still reads them holds a dead instance's state. Looked at on the next
 * task, once the views drawn with the instance have let go too.
 */
const warnReadAfter = (
  bound: Bound,
  registries: ReadonlyArray<AtomRegistry.AtomRegistry>,
  names: ReadonlyMap<Atom.Atom<unknown>, string>,
): void => {
  if (registries.length === 0) return
  setTimeout(() => {
    const made = MutableList.toArray(Ref.getUnsafe(bound.made))
    const read = made.filter((atom) =>
      registries.some((registry) => {
        const node = registry.getNodes().get(atom)
        return node !== undefined && isRead(node)
      }),
    )
    if (read.length === 0) return
    const named = [
      ...new Set(read.map((atom) => names.get(atom) ?? atom.label?.[0] ?? "an unnamed atom")),
    ]
    console.warn(
      `${bound.key} is gone, but ${named.join(", ")} of its atoms ${read.length === 1 ? "is" : "are"} still read outside it. What they run has stopped and runs no more: read a service's atoms inside its instance, or make what has to outlive it a shared service's.`,
    )
  }, 0)
}

// None outlives its instance. effect-atom never lets go of an atom made keepAlive, nor (setIdleTTL)
// of one until its time runs out after its last reader, nor of what such an atom reads: an
// instance's would stay in the registry once the instance was gone, a refresh key would run it
// again only for its run to be refused (runtime.ts' boundEffect), and the warning below would name
// it read outside the instance, its reader its own keep-alive copy. The runtime hands neither on;
// on one made so by hand (Atom.keepAlive, Atom.setIdleTTL, which no-plain-atoms refuses in a make)
// the properties are left out, since the runtime controls the API, with a warning naming it: in the
// shape, as the service is built; a family's member, as it is made. Left out of the atom itself,
// not a copy of it, so an atom of the make reading it reads one let go as the rest are.
// `releaseWhenUnread`, the other way, stays: an atom let go sooner, its own state and what its run
// acquired with it, never a service it read (the instance's node holds those for its life).

/**
 * Why `atom` would outlive the instance that made it: made keepAlive, or given an idle time to
 * live (setIdleTTL); none for any other (setIdleTTL(0), autoDispose: let go at once).
 */
const outliving = (atom: Atom.Atom<unknown>): string | undefined =>
  atom.keepAlive
    ? "it was made keepAlive"
    : atom.idleTTL !== undefined && atom.idleTTL > 0
      ? "it was given an idle time to live (setIdleTTL)"
      : undefined

/**
 * `atom`, `name` of `owner`'s shape, with what would keep it past its instance left out (keepAlive
 * false, no idle time to live, as every atom starts), said in a warning; one with neither as it is.
 */
const lifetimeLeftOut = (owner: string, name: string, atom: Atom.Atom<unknown>): void => {
  const why = outliving(atom)
  if (why === undefined) return
  // The atom's own fields, as effect-atom's combinators set them on the copies they make
  // (keepAlive, setIdleTTL, autoDispose): the one object every reader of it holds.
  Reflect.set(atom, "keepAlive", false)
  Reflect.deleteProperty(atom, "idleTTL")
  console.warn(
    `${name} of ${owner}'s atoms: ${why}, which is left out. A service's atoms live as long as its instance, held from their first read until it closes (releaseWhenUnread lets one go sooner); effect-atom would keep it, and what it reads, after its last reader, past the instance's close.`,
  )
}

/** The atom a seed of `atom` lands on, as the registry follows `initialValueTarget`. */
const targetOf = (atom: Atom.Atom<unknown>): Atom.Atom<unknown> =>
  atom.initialValueTarget === undefined ? atom : targetOf(atom.initialValueTarget)

/**
 * What a stand-in for `atom` takes of its fields: all but its serializable key. With
 * the key, the registry would find the atom's own node under it and never read the stand-in.
 */
const fieldsOf = (atom: Atom.Atom<unknown>): object =>
  Object.fromEntries(
    Reflect.ownKeys(atom)
      .filter(
        (key) =>
          key !== Atom.SerializableTypeId && Object.prototype.propertyIsEnumerable.call(atom, key),
      )
      .map((key) => [key, Reflect.get(atom, key)]),
  )

// The stand-ins kept for a shape's atoms keep each atom's prototype and fields, so an AtomRuntime
// placed in a shape keeps its methods (`atom`, `fn`, `pull`, ...) and its layer, and every atom its
// label. A stand-in is the atom itself over its own prototype, as effect-atom's combinators copy
// one (setIdleTTL, withLabel), its read one reading the atom and holding it, its write and refresh
// going through to it, its seeds landing on it, as Atom.transform's do: a runtime's methods make
// atoms reading the stand-in, which reads the runtime and holds it.
// Its bookkeeping is by identity (Effect's Function.memoize, a WeakMap of its own) and appends in
// place (MutableList), so neither a family member's call nor a read of a held atom scans and
// copies what is kept.

/**
 * What keeps the atoms of the service instance of key `owner`: an atom kept (the same stand-in for
 * the same atom), a value of its shape kept, and its release.
 */
const keeperOf = (owner: string) => {
  const closed = MutableRef.make(false)
  const holds = MutableList.make<Hold>()

  /** `atom` held in `registry` until the instance is gone, once a registry and atom. */
  const heldIn = Function.memoize((registry: AtomRegistry.AtomRegistry) =>
    Function.memoize((atom: Atom.Atom<unknown>): Hold => {
      const hold: Hold = { registry, atom, release: registry.mount(atom) }
      MutableList.append(holds, hold)
      return hold
    }),
  )

  /** `atom` held in `registry`, while the instance lives. */
  const hold = (registry: AtomRegistry.AtomRegistry, atom: Atom.Atom<unknown>): void => {
    if (!MutableRef.get(closed)) heldIn(registry)(atom)
  }

  /**
   * `atom` held from its first read: a stand-in reading it, over its own prototype and fields,
   * which holds it in the registry reading it; its writes, refreshes and seeds going through to
   * it, its server value (effect-atom's withServerValue) its own (a page rendered on a server: read
   * there and as the page hydrates in its place).
   */
  const keep = Function.memoize((atom: Atom.Atom<unknown>): Atom.Atom<unknown> => {
    if (Reflect.has(atom, RELEASED)) return atom
    const read = (get: Atom.AtomContext): unknown => {
      const value = get(atom)
      hold(get.registry, atom)
      return value
    }
    const write = Atom.isWritable(atom)
      ? {
          write: (context: Atom.WriteContext<unknown>, value: unknown): void => {
            context.set(atom, value)
          },
        }
      : {}
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- an atom over the atom's own prototype, with its fields and the read, write and refresh above, as effect-atom's combinators copy one
    return Object.assign(Object.create(Reflect.getPrototypeOf(atom)) as object, {
      ...fieldsOf(atom),
      keepAlive: false,
      idleTTL: 0,
      read,
      ...write,
      refresh: (refresh: (atom: Atom.Atom<unknown>) => void): void => {
        refresh(atom)
      },
      initialValueTarget: targetOf(atom),
    }) as Atom.Atom<unknown>
  })

  /**
   * A value of a service's shape, `name`, kept: an atom, or a function returning atoms (a family),
   * what would keep a member past the instance left out as it is made, called with the `this` it
   * is called with (a method of the shape).
   */
  const keptValue = (name: string, value: unknown): unknown => {
    if (Atom.isAtom(value)) return keep(value)
    if (typeof value !== "function" || Reflect.has(value, RELEASED) || isClass(value)) return value
    // a function of the shape, called as written
    const fn = value
    return function keptCall(this: unknown, ...args: ReadonlyArray<unknown>): unknown {
      const made: unknown = Reflect.apply(fn, this, args)
      if (!Atom.isAtom(made)) return made
      lifetimeLeftOut(owner, `a member of ${name}`, made)
      return keep(made)
    }
  }

  /** Every hold let go, and none taken after: the registries they were in. */
  const release = (): ReadonlyArray<AtomRegistry.AtomRegistry> => {
    MutableRef.set(closed, true)
    const all = MutableList.takeAll(holds)
    all.forEach(({ release: letGo }) => {
      letGo()
    })
    return [...new Set(all.map(({ registry }) => registry))]
  }

  return { keptValue, release }
}

/**
 * A service's shape (the service of key `owner`) with its atoms kept for the service's life, the
 * scope its layer is built in:
 * let go as it closes, among its finalizers before its make's (added after them). Letting go
 * unmounts them; what they run stopped already, its runs bound to the instance (runtime.ts), and
 * an atom it made that something outside it still reads is named in a warning (warnReadAfter). A
 * shape that is no plain object is handed on as it is.
 */
export const keptShape = <A>(shape: A, owner: string): Effect.Effect<A, never, Scope.Scope> =>
  Effect.gen(function* () {
    // A facade (the scope tree's facade.ts) is the framework's own, its atoms forwarding to an implementation's
    // that keeps its own, and its other values read as they are read (copying its entries here
    // would freeze its getters).
    if (!isPlain(shape) || isFacade(shape)) return shape
    const bound = boundOfShape(shape)
    // What would keep an atom of the shape past the instance: left out, said in a warning.
    Object.entries(shape).forEach(([key, value]) => {
      if (Atom.isAtom(value)) lifetimeLeftOut(owner, key, value)
    })
    const { keptValue, release } = keeperOf(owner)
    const names = new Map(
      Object.entries(shape).flatMap(([key, value]) =>
        Atom.isAtom(value) ? [[value, key] as const] : [],
      ),
    )
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        const registries = release()
        if (bound !== undefined) warnReadAfter(bound, registries, names)
      }),
    )
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the same shape, each atom in it one reading the atom it was and keeping it
    return Object.fromEntries(
      Object.entries(shape).map(([key, value]) => [key, keptValue(key, value)]),
    ) as A
  })

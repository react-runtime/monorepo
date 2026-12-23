import { MutableRef } from "effect"
import { Atom } from "effect/reactivity"

// A facade over the implementation a per-instance binding points at, swapping it without
// disposal: what the readers of `configure(Abstract, { service: props.x ? A : B })` read in place
// of the instance. Its readers are never made again (rather than the binding and every reader
// that read it made again in place, and keepAlive builds set aside with the chains they were built
// over): their own atom state is kept, their atoms follow the swap and their calls reach the new
// implementation.
//
// The facade is made from the first implementation's shape, once a binding's node: an atom becomes
// an atom reading (and writing) the current implementation's, a function one calling the current
// implementation's, a function's atom (a family's member) one forwarding to the member the current
// implementation's function makes for that argument, a nested plain object a facade of its own.
// So a reader holds the facade's atoms for good, and each follows what the binding points at. A
// plain value has nothing to follow it by: the types refuse one in an abstract service's shape
// (Service.ts' SwappableShape); one that gets there is read off the current implementation.

// Here, in the scope tree, for root bindings: a binding made in withRootProviders hands its
// declaring component's services a facade the tree keeps for that component instance (scopes.ts'
// Bindings), and a component service's binding (compose's implementation.ts) one its node keeps.

/** Marks a facade: the framework's own object, which keptShape hands on as it is. */
const FACADE = Symbol.for("@react-runtime/core/tree/facade")

/** Whether a value is a plain object, a shape a make returns as a literal. */
export const isPlain = (value: unknown): value is Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Whether a function is a class, which a shape hands on as it is (a wrapper could not be `new`ed). */
export const isClass = (value: (...args: ReadonlyArray<unknown>) => unknown): boolean =>
  // The platform's Function (Effect's module is `Function` here).
  /^class[\s{]/u.test(globalThis.Function.prototype.toString.call(value))

/** Whether `value` is a facade (facadeOf). */
export const isFacade = (value: unknown): boolean =>
  typeof value === "object" && value !== null && Reflect.get(value, FACADE) === true

/**
 * What a facade forwards to: the current implementation's shape, read now, and an atom of it that
 * moves as the binding is pointed at another (`now`: its readers read the new one at once).
 */
export interface Pointer {
  readonly current: () => unknown
  readonly now: Atom.Atom<unknown>
}

/** Where a value sits in a shape: read off a shape, the current implementation's or another. */
type Path = (shape: unknown) => unknown

/** The value at `key` of what `at` reads. */
const under =
  (at: Path, key: string): Path =>
  (shape) => {
    const parent = at(shape)
    return typeof parent === "object" && parent !== null
      ? (Reflect.get(parent, key) as unknown)
      : undefined
  }

/**
 * An atom forwarding to the one at `at` of the current implementation: reading it, writing it if
 * `first` (the first implementation's) is writable, refreshing it.
 */
const forwardAtom = (first: Atom.Atom<unknown>, at: Path, pointer: Pointer): Atom.Atom<unknown> => {
  const target = (shape: unknown): Atom.Atom<unknown> => {
    const atom = at(shape)
    if (!Atom.isAtom(atom))
      throw new TypeError(
        "A swapped-in implementation's shape has no atom where the first implementation's had one: an abstract service's implementations make one shape.",
      )
    return atom
  }
  const read = (get: Atom.AtomContext): unknown => get(target(get(pointer.now)))
  const refresh = (again: <A>(atom: Atom.Atom<A>) => void): void => {
    again(target(pointer.current()))
  }
  return Atom.isWritable(first)
    ? Atom.writable(
        read,
        (context, value: unknown) => {
          const atom = target(pointer.current())
          if (Atom.isWritable(atom)) context.set(atom, value)
        },
        refresh,
      )
    : Atom.readable(read, refresh)
}

/**
 * A function forwarding each call to the one at `at` of the current implementation, called on the
 * object holding it (`parent`); what it makes of one argument, an atom (a family's member), a
 * forwarding atom of its own for that argument, the same for the same argument (Atom.family's), so
 * a member a reader holds follows too.
 */
const forwardFunction = (at: Path, parent: Path, pointer: Pointer): unknown => {
  const call = (shape: unknown, args: ReadonlyArray<unknown>): unknown => {
    const fn: unknown = at(shape)
    if (typeof fn !== "function")
      throw new TypeError(
        "A swapped-in implementation's shape has no function where the first implementation's had one: an abstract service's implementations make one shape.",
      )
    return Reflect.apply(fn, parent(shape), args)
  }
  const members = Atom.family((arg: unknown) => {
    const made = call(pointer.current(), [arg])
    // A member at first is one after: an implementation's family makes atoms.
    return Atom.isAtom(made)
      ? forwardAtom(made, (shape) => call(shape, [arg]), pointer)
      : Atom.readable(() => made)
  })
  return (...args: ReadonlyArray<unknown>): unknown => {
    const made = call(pointer.current(), args)
    return Atom.isAtom(made) && args.length === 1 ? members(args[0]) : made
  }
}

/** The facade of `first`, a value at `at` of the first implementation's shape, under `parent`. */
const facadeOfValue = (first: unknown, at: Path, parent: Path, pointer: Pointer): unknown => {
  if (Atom.isAtom(first)) return forwardAtom(first, at, pointer)
  if (typeof first === "function")
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a function of the shape, told apart from a class by its source
    return isClass(first as (...args: ReadonlyArray<unknown>) => unknown)
      ? first
      : forwardFunction(at, parent, pointer)
  return isPlain(first) ? facadeOfObject(first, at, pointer) : undefined
}

/**
 * The facade of `first`, a plain object at `at` of the first implementation's shape: each atom,
 * function and nested object forwarding, each other value read off the current implementation as
 * it is read (refused by type: SwappableShape), marked a facade and frozen.
 */
const facadeOfObject = (
  first: Readonly<Record<string, unknown>>,
  at: Path,
  pointer: Pointer,
): object =>
  Object.freeze(
    Object.defineProperties(
      {},
      Object.fromEntries([
        [FACADE, { value: true }],
        ...Object.entries(first).map(([key, value]): readonly [string, PropertyDescriptor] => {
          const path = under(at, key)
          const forwarded =
            typeof value === "function" || Atom.isAtom(value) || isPlain(value)
              ? { value: facadeOfValue(value, path, at, pointer) }
              : { get: () => path(pointer.current()) }
          return [key, { ...forwarded, enumerable: true }]
        }),
      ]),
    ),
  )

/**
 * The facade over what `pointer` points at, made from `first`, the first implementation's shape: a
 * plain object's facade (facadeOfObject); any other shape is handed on as it is, as nothing in it
 * can follow.
 */
export const facadeOf = (first: unknown, pointer: Pointer): unknown =>
  isPlain(first) ? facadeOfObject(first, (shape) => shape, pointer) : first

/**
 * A pointer at a current shape, `first` at first, and how it is pointed elsewhere: `point` sets the
 * shape and tells every registry reading `now` at once, so the facade's atoms read the new
 * implementation's before anything of the old one stops.
 */
export const pointerAt = (
  first: unknown,
): { readonly pointer: Pointer; readonly point: (shape: unknown) => void } => {
  const current = MutableRef.make(first)
  const told = MutableRef.make<ReadonlySet<() => void>>(new Set())
  const now = Atom.readable((get) => {
    const tell = (): void => {
      get.setSelf(MutableRef.get(current))
    }
    MutableRef.update(told, (all) => new Set([...all, tell]))
    get.addFinalizer(() => {
      MutableRef.update(told, (all) => new Set([...all].filter((one) => one !== tell)))
    })
    return MutableRef.get(current)
  })
  return {
    pointer: { current: () => MutableRef.get(current), now },
    point: (shape) => {
      MutableRef.set(current, shape)
      ;[...MutableRef.get(told)].forEach((tell) => {
        tell()
      })
    },
  }
}

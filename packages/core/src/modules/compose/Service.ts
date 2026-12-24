import { Context, Effect, Layer, Ref, type Scope } from "effect"
import type { Atom, Reactivity } from "effect/reactivity"
import { subscribeOnRead, type ComponentProps } from "#/modules/tree"
import { keptShape, withBound } from "./kept.ts"
import { boundOf, refusingRuntime, runtimeFor, ScopedRuntime } from "./runtime.ts"

// A service, defined in one class, a factory returning the result of Context.Service:
// `Service<X>()("X", make)` is Effect's `Context.Service<X>()(key)` with `make`, how its instance
// is made, and the static `layer` withService builds from it for each instance drawn, so a
// definition says its key and how its instance is made, reading what it is built on with `yield*`:
//
//   export class ArticleSheetService extends Service<ArticleSheetService>()(
//     "ArticleSheetService",
//     //
//     Effect.gen(function* () {
//       const runtime = yield* ScopedRuntime
//       const articlePage = yield* ArticlePageService
//       return { draftError: yield* runtime.make((get) => ...) }
//     }),
//   ) {}
//
// `make` is an Effect, the layer `Layer.effect(X, make)`, requiring what it yields: the services
// above it, and its component's props through propsRef, as useProps and useServices read them, so
// new props update state inside the existing instance rather than making its layer again. Its atoms
// it makes through its atoms runtime, effect-atom's own API over the services the build sees, each
// method answering an Effect of the atom it makes (runtime.ts): `yield*` in make, what the atom
// reads joins make's requirements. The runtime it reads as it reads its props, `yield*
// ScopedRuntime`, which the factory provides each build, so ScopedRuntime is no requirement of its
// layer. Its key is its class's name, which the types keep (a key's literal type is what tells two
// services apart, in Effect's types and in the composition's checks), and which serviceKeys(), the
// package's Vite plugin (modules/keys), turns into the key of where it is defined as the module is
// compiled: `my-app/ArticlePage/modules/ArticleSheet/services/ArticleSheetService`, the Effect
// language service's default pattern, so a definition names its service alone. So a class's `key`
// reads the name in its type and the full key at run time; without the plugin it is the name at run
// time too.

// One factory for every service, where it is provided deciding what it is: propsRef is among the
// requirements component providers expect and module and root providers do not, so a service that
// reads no props can be used in all three, intentionally. withComponentProviders makes it for each
// instance drawn, withRootProviders for the app and withModuleProviders for its component's
// subtree, the last two refusing one whose layer reads its component's props (propsRef's
// ComponentProps), as a service made for the app sees no component (withRootProviders refusing too
// one reading what its composition does not declare, which withModuleProviders reads from above).
// Its instance type is marked (ServiceMark), which is what a reader's requirement is, so a step's
// checks tell the services among a layer's requirements from what else it needs; a plain
// Context.Service (a library's) carries no mark and is left to the tree.

/** Where a made service's instance type is marked: a type, no value. */
declare const SERVICE: unique symbol

/** The mark of a made service's instance type (Service), which its readers' requirements carry. */
export interface ServiceMark {
  readonly [SERVICE]: true
}

/** Where a made service's instance type keeps its layer's requirements: a type, no value. */
declare const NEEDS: unique symbol

/**
 * What a made service's instance type, a reader's requirement, carries of its layer's requirements
 * (a service read from above has dependencies of its own, which Effect knows at the type level):
 * what the standalone harness reads to work out what a service it rebuilds off-tree needs,
 * transitively. A type alone.
 */
export interface Requires<R> {
  readonly [NEEDS]: () => R
}

/**
 * The requirements a service's instance type carries (Requires): never for one that carries none,
 * a plain Context.Service (an interface bound to a class implementing it, a library's), which
 * nothing can build without a layer given.
 */
export type RequirementsOf<I> = I extends Requires<infer R> ? R : never

/**
 * Effect's service class (Context.ServiceClass) whose instance type, a reader's requirement, carries
 * `Mark`.
 */
export interface MarkedServiceClass<Self, Id extends string, A, Mark> extends Context.Service<
  Self,
  A
> {
  new (_: never): Context.ServiceClass.Shape<Id, A> & Mark
  readonly key: Id
}

/**
 * A service factory's class: Effect's service class of a key, its instance type marked, with the
 * `make` it is made by and the `layer` withComponentProviders builds from it, typed by what `make` makes (A)
 * and needs (R): its own reads and what the atoms it makes through its runtime read, less the
 * runtime itself (ScopedRuntime, which the factory provides); and the providers it carries
 * (`L`, its list, its second argument), as its `providers`, none unless given.
 */
export type MadeService<Self, Id extends string, A, R, Mark, L = never> = MarkedServiceClass<
  Self,
  Id,
  A,
  Mark & Requires<Exclude<R, Scope.Scope | ScopedRuntime>>
> & {
  /** How its instance is made, its runtime (ScopedRuntime) provided. */
  readonly make: Effect.Effect<A, never, Exclude<R, ScopedRuntime>>
  // As Layer.effect types it: a make's Scope is the layer's own (a service's finalizers run as it
  // is let go), no requirement of the layer; nor is its runtime, which its factory provides.
  readonly layer: Layer.Layer<Self, never, Exclude<R, Scope.Scope | ScopedRuntime>>
} & ([L] extends [never]
    ? unknown
    : {
        /** The providers it carries, walked by withRootProviders (its second argument). */
        readonly providers: L
      })

// A shared service's own providers, so a component need not declare every shared service its
// services need (a client's configuration and socket among them), which would couple it to them: a
// service declares what it depends on, checked at the type level, and is walked down recursively,
// in its type and at run time, for the full list, self-sufficient without coupling to what is
// declared with withRootProviders. A service carries the shared services its make reads (each
// carrying its own), the tags it reads bound to the classes answering them (`configure(Tag, {
// service: Concrete })`) and the root options they take, as withRootProviders' own forms say them.
// A component declaring X (withRootProviders, withComponentProviders or withModuleProviders)
// declares all of it, walked down, so it lists only what its own services read directly; the types
// refuse a list whose entries read what it misses (a read of X's make the list leaves out is one
// from above or the composition's to declare, checked where X is provided). A service given no list
// carries none, and its readers' compositions declare what it reads. The list is the service's
// second argument, a plain array of what its make yields, demanded at the type level:
//
//   export class X extends Service<X>()("module/X", [A, configure(B, { keepAlive: true })], make) {}
//
// The class keeps it as its `providers`, what withRootProviders walks at run time and in its type,
// read off any class (a library's too, such as a client carrying the binding its layer reads). An
// entry with options is `configure`'s, a one-entry list of its own.

/** Where a list of providers keeps what it declares: a type, no value. */
declare const PROVIDED: unique symbol

/** Where a list of providers keeps its entries: what withRootProviders walks at run time. */
export const PROVIDERS: unique symbol = Symbol.for("@react-runtime/core/compose/providers")

/** One entry of a list of providers: a service, or a tag bound to one, and its root options. */
export interface ProvidedEntry {
  readonly service: { readonly key: string; readonly layer: Layer.Any }
  readonly options: object
}

/**
 * A list of providers (configure's, an entry of a service's list): its entries at run time, and what it declares (`P`, the
 * services and bindings, each carrying its own) in its type.
 */
export interface Providers<P> {
  readonly [PROVIDED]?: P | undefined
  readonly [PROVIDERS]: ReadonlyArray<ProvidedEntry>
}

/** Whether `value` is a list of providers (configure's). */
export const isProviders = (value: unknown): value is Providers<unknown> =>
  typeof value === "object" && value !== null && Reflect.has(value, PROVIDERS)

/** Where a tag bound to a class keeps the class (withRootProviders' RootBound): a type, no value. */
declare const BINDS: unique symbol

/** A tag bound to class `C`, as a list of providers walks into it. */
export interface Binds<C> {
  readonly [BINDS]: C
}

/** What a list's entry declares: a service or a binding itself, a list (configure's) what it declares. */
export type EntryDeclares<E> = E extends Providers<infer P> ? P : E

/** What a list of providers declares: an array's entries, or a list's (Providers). */
type ListDeclares<L> =
  L extends ReadonlyArray<infer E> ? EntryDeclares<E> : L extends Providers<infer P> ? P : never

/** What a service's class carries: the services and bindings its list declares. */
type ProvidedBy<S> = S extends { readonly providers: infer L } ? ListDeclares<L> : never

/** The class a binding binds its tag to. */
type BoundClass<S> = S extends Binds<infer C> ? C : never

/** One step down from `T`: the classes its bindings bind, and what each of those carries. */
type ClosureStep<T> = BoundClass<T> | ProvidedBy<T> | ProvidedBy<BoundClass<T>>

/**
 * The literal keys of `T`'s members: a class typed with a key of type string (a library's,
 * a generated client's) has none, as `string` would stand for every key. A union handed under NoInfer
 * is not distributed over: what a step's checks read is kept literal-keyed where it is recorded
 * (withComponentProviders' LiteralKeyed).
 */
export type LiteralKeyOf<T> = T extends unknown
  ? KeyOf<T> extends infer K extends string
    ? string extends K
      ? never
      : K
    : never
  : never

/**
 * Those of `T` a walk has not been to: by key, among `Keys`, so no two classes' types are compared
 * whole; one with no literal key by its type, among `Done`.
 */
type NotAmong<T, Keys, Done> = T extends unknown
  ? [LiteralKeyOf<T>] extends [never]
    ? [T] extends [Done]
      ? never
      : T
    : [LiteralKeyOf<T>] extends [Keys]
      ? never
      : T
  : never

/**
 * What declarations `Todo` declare, walked down: each, the class each binding binds, and what each
 * of those carries in turn, each once.
 */
export type ProvidersClosure<Todo, Done = never, Seen = never> = [Todo] extends [never]
  ? Done
  : ProvidersClosure<
      NotAmong<ClosureStep<Todo>, Seen | LiteralKeyOf<Todo>, Done | Todo>,
      Done | Todo,
      Seen | LiteralKeyOf<Todo>
    >

/**
 * What a build has without a declaration: the root's Reactivity, the build's own scope, and the
 * service's runtime (ScopedRuntime), which its factory provides.
 */
type FromRoot = Scope.Scope | Reactivity.Reactivity | ScopedRuntime

/**
 * The requirements a list must answer of its entries: all but what the root gives and a component's
 * props (an entry reading those is refused as an entry, SharedEntries).
 */
type Coverable<R> = R extends FromRoot ? never : R extends ComponentProps<infer _P> ? never : R

/** The requirements among `R` that are a component's props (propsRef's ComponentProps). */
type PropsIn<R> = R extends ComponentProps<infer _P> ? R : never

/** What a class's layer requires. */
type LayerNeedsOf<S> = S extends { readonly layer: Layer.Layer<infer _O, infer _E, infer In> }
  ? In
  : never

/** The keys of service classes, or of the instances they make (a requirement). */
type KeyOf<T> = T extends { readonly key: infer Key extends string } ? Key : never

/** A key's last segment: what a refusal names a service by. */
type ShortName<K> = K extends `${string}/${infer Rest}` ? ShortName<Rest> : K

/** What the layers of `D` make. */
type LayerOuts<D> = D extends { readonly layer: Layer.Layer<infer Out, infer _E, infer _In> }
  ? Out
  : never

/**
 * The requirements among `R` that declarations `Closure` leave unmet: one with a literal key unless
 * one of them is under it (a binding is under its tag's), one with none (a library's client's)
 * unless one of their layers makes it.
 */
type UnmetBy<R, Closure> = R extends unknown
  ? [LiteralKeyOf<R>] extends [never]
    ? [R] extends [LayerOuts<Closure>]
      ? never
      : R
    : [LiteralKeyOf<R>] extends [LiteralKeyOf<Closure>]
      ? never
      : R
  : never

/**
 * What list `P` declares, walked down, requires that the list declares nowhere: its entries are
 * made for the app, so they read nothing from above and the list holds all they read. What the
 * service's own make reads is not among it: a read the list leaves out is from above (inferred,
 * Upstream; or declared by its composition, which the step providing the service checks.
 */
type Uncovered<P> = UnmetBy<Coverable<LayerNeedsOf<ProvidersClosure<P>>>, ProvidersClosure<P>>

/** How a refusal names a requirement: its key's last segment, else that it has none. */
type NameOf<R> = [LiteralKeyOf<R>] extends [never]
  ? "a client with no key of its own"
  : ShortName<LiteralKeyOf<R>>

/**
 * Whether list `P` of service `Id` covers what what it declares reads in turn: unknown when it does,
 * else what it lacks, named, which the list is held to.
 */
export type ProvidersCover<Id extends string, P> = [Uncovered<P>] extends [never]
  ? unknown
  : `${ShortName<Id>}'s providers read ${NameOf<Uncovered<P>>}, which they lack: add it to ${ShortName<Id>}'s providers (its second argument), or bind it there, configure(${NameOf<Uncovered<P>>}, { service: Concrete })`

// An interface is an abstract service of ours, bound with `service:` rather than `layer:`:
// `Service<X, Shape>()("X")`, no make, its own key, its instance type marked, so the step checks
// see what reads it: bound in withComponentProviders (`configure(Transport, { service:
// HttpTransport })`, the class's instance made for each instance drawn) and read below from above,
// or in withRootProviders (a shared service made for the app or found alive), its readers'
// composition binding it. Declared bare it is refused (it has no layer). A concrete class keeps its
// own key (inheriting the abstract's would give every implementation one key: concrete classes are
// named apart, and their keys match their names). A plain Effect tag (a library's) binds the same
// way, unchecked by type.

/** Where an abstract service's class marks itself: a type, no value. */
declare const ABSTRACT: unique symbol

/** Where an abstract service's instance type is marked: a type, no value. */
declare const ABSTRACT_INSTANCE: unique symbol

/**
 * The mark of an abstract service's instance type, which its readers' requirements carry: a step
 * says to bind it, not to declare it.
 */
export interface AbstractMark {
  readonly [ABSTRACT_INSTANCE]: true
}

/**
 * An abstract service's class (`Service<X, Shape>()("X")`): Effect's service class of its key and
 * `Shape`, its instance type marked, with no
 * make or layer: bound to a concrete class by configure (`{ service }`).
 */
export type AbstractService<Self, Id extends string, A, Mark> = MarkedServiceClass<
  Self,
  Id,
  A,
  Mark & AbstractMark & Requires<never>
> & { readonly [ABSTRACT]: true }

/**
 * The members of an abstract service's shape `S` a facade cannot follow, as a binding's class swaps
 * without making its readers again (its shape may hold only atoms, functions, families included,
 * and nested objects of them, a plain value refused by type): its plain values, by their paths, at
 * any depth of plain objects. Its readers read a facade over the class bound now (the scope tree's
 * facade.ts), whose atoms and functions forward to whichever class is swapped in; a plain value
 * would be the first class's for good.
 */
type PlainMembers<S, Path extends string = ""> = {
  readonly [K in keyof S & string]-?: S[K] extends Atom.Atom<unknown>
    ? never
    : S[K] extends (...args: never) => unknown
      ? never
      : S[K] extends object
        ? PlainMembers<S[K], `${Path}${K}.`>
        : `${Path}${K}`
}[keyof S & string]

/** Why an abstract service's shape is refused: its plain values, named (PlainMembers). */
export type SwappableShape<S> = [PlainMembers<S>] extends [never]
  ? unknown
  : `${PlainMembers<S>}: an abstract service's shape holds atoms, functions (families too) and plain objects of them, which follow the class bound to it as another is swapped in; a plain value would stay the first class's. Make it an atom`

/** An abstract service's maker: its key alone. */
export type AbstractServiceMaker<Self, Shape, Mark> = <const Id extends string>(
  id: Id,
) => AbstractService<Self, Id, Shape, Mark>

/** Where no shape is given: a concrete service's factory. */
declare const NO_SHAPE: unique symbol

/** The shape left unset: `Service<X>()` makes a concrete class, `Service<X, Shape>()` an abstract one. */
export interface NoShape {
  readonly [NO_SHAPE]: true
}

/** What a list of providers takes: a class with a layer, or a list of its own (configure's). */
export type ProvidersEntry =
  Providers<unknown> | { readonly key: string; readonly layer: Layer.Any }

/**
 * A list's entries held to be services made for the app: one whose layer reads its component's
 * props (propsRef) refused, named.
 */
type SharedEntries<L extends ReadonlyArray<ProvidersEntry>> = {
  readonly [K in keyof L]: [PropsIn<LayerNeedsOf<L[K]>>] extends [never]
    ? unknown
    : `${KeyOf<L[K]> & string} reads its component's props (propsRef), made for each instance drawn: a list of providers takes services made for the app`
}

/**
 * `Service<X>()`: a service's class, `make` an Effect, its runtime read as ScopedRuntime; second,
 * before it, the providers it carries, the services its make yields made for the app, held by type
 * to read no props and to cover what each entry reads in turn. Its last form is the list's, whose
 * refusal TypeScript 7 prints.
 */
export interface ServiceMaker<Self> {
  <const Id extends string, A, R = never>(
    id: Id,
    make: Effect.Effect<A, never, R>,
  ): MadeService<Self, Id, A, R, ServiceMark>
  <const Id extends string, const L extends ReadonlyArray<ProvidersEntry>, A, R = never>(
    id: Id,
    providers: L & SharedEntries<L> & ProvidersCover<Id, EntryDeclares<L[number]>>,
    make: Effect.Effect<A, never, R>,
  ): MadeService<Self, Id, A, R, ServiceMark, L>
}

/**
 * An abstract service's class: Effect's Context.Service of `id`, no make or layer; its reads in a
 * build ask the build's Subscriber, which resolves it through its component's binding.
 */
const abstractClass = (id: string) => {
  const Tag = Context.Service<unknown, unknown>()(id)
  const Abstract = class extends Tag {}
  subscribeOnRead(Abstract)
  Reflect.defineProperty(Abstract, MADE, { value: true })
  return Abstract
}

/**
 * The class of a service: Effect's Context.Service of `id`, with its `make` and a static `layer`
 * built from it, and the providers it carries (`providers`, its second argument).
 */
const serviceClass = <A, R>(
  id: string,
  make: Effect.Effect<A, never, R>,
  providers?: ReadonlyArray<unknown>,
) => {
  const Tag = Context.Service<unknown, A>()(id)
  // What its atoms' runs find as their ScopedRuntime: one refusing runtime a class.
  const refusing = refusingRuntime(id)
  // Made with its runtime provided (ScopedRuntime), over the services its build sees, its atoms'
  // runs bound to the instance (runtime.ts' Bound), which its shape carries to kept.ts once it made
  // any.
  const made = Effect.flatMap(Effect.context(), (services) => {
    const bound = boundOf(id, services)
    return make.pipe(
      Effect.provideService(ScopedRuntime, runtimeFor(services, bound, refusing)),
      Effect.map((shape) =>
        Ref.getUnsafe(bound.made).length > 0 ? withBound(shape, bound) : shape,
      ),
    )
  })
  const Made = class extends Tag {
    static readonly make = made
    // Its atoms held for its life, the scope its layer is built in (kept.ts).
    static readonly layer = Layer.effect(
      Tag,
      Effect.flatMap(made, (shape) => keptShape(shape, id)),
    )
    // What it carries of the app's, walked by withRootProviders: its list, none unless given.
    static readonly providers: unknown = providers
  }
  // A read of it in a build asks the build's Subscriber first: one provided for the app is a
  // subscription, the reader keeping it alive while it lives (modules/tree/reads.ts).
  subscribeOnRead(Made)
  Reflect.defineProperty(Made, MADE, { value: true })
  return Made
}

/**
 * Marks a class this factory made (Service), which withComponentProviders takes alone, a library's
 * class with a layer of its own going in withRootProviders: a symbol of the registry, so every copy
 * of the package reads one mark.
 */
const MADE = Symbol.for("@react-runtime/core/compose/Service")

/** Whether `value` is a class this factory made (Service), abstract or not. */
export const isMadeService = (value: unknown): boolean =>
  typeof value === "function" && Reflect.get(value, MADE) === true

/** Whether `value` is an array, its entries unknown. */
const isList = (value: unknown): value is ReadonlyArray<unknown> => Array.isArray(value)

/**
 * `providers`, a service's list (its second argument), frozen: services' classes (a library's), and
 * configure's lists; anything else refused naming the service. One reading its component's props
 * the types refuse, and its build in the app's scope, which hands no props.
 */
const listed = (id: string, providers: unknown): ReadonlyArray<unknown> => {
  if (!isList(providers))
    throw new TypeError(
      `${id}: a service's second argument is the list of the services its make yields made for the app, [A, configure(B, { keepAlive: true })], before its make.`,
    )
  providers.forEach((entry: unknown) => {
    if (
      !isProviders(entry) &&
      !(typeof entry === "function" && Reflect.has(entry, "key") && Reflect.has(entry, "layer"))
    )
      throw new TypeError(
        `${id}'s providers take services' classes and configure's entries (configure(Tag, { service: Concrete }) for one with no layer of its own).`,
      )
  })
  return Object.freeze([...providers])
}

/**
 * A service (one factory for every placement): `class X extends Service<X>()("X",
 * make) {}`, or `Service<X>()("X", [A, B], make)` carrying what its make yields made for the app,
 * its atoms made through the runtime its make reads (`yield* ScopedRuntime`); abstract, `class X
 * extends Service<X, Shape>()("X") {}`, bound in configure to a concrete one (`configure(X, {
 * service: Concrete })`). withComponentProviders makes it for each instance drawn, withRootProviders
 * for the app, withModuleProviders for its component's subtree; the last two take one reading no
 * props (propsRef) and nothing from above.
 */
export const Service = <Self, Shape = NoShape>(): [Shape] extends [NoShape]
  ? ServiceMaker<Self>
  : unknown extends SwappableShape<Shape>
    ? AbstractServiceMaker<Self, Shape, ServiceMark>
    : SwappableShape<Shape> =>
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the class's statics and marked instance, typed by its signature; `(id)`, `(id, make)`, or `(id, providers, make)`
  ((
    ...given:
      | readonly [id: string]
      | readonly [id: string, make: Effect.Effect<unknown>]
      | readonly [id: string, providers: unknown, make: Effect.Effect<unknown>]
  ) =>
    given.length === 1
      ? abstractClass(given[0])
      : given.length === 2
        ? serviceClass(given[0], given[1])
        : serviceClass(given[0], given[2], listed(given[0], given[1]))) as unknown as [
    Shape,
  ] extends [NoShape]
    ? ServiceMaker<Self>
    : unknown extends SwappableShape<Shape>
      ? AbstractServiceMaker<Self, Shape, ServiceMark>
      : SwappableShape<Shape>

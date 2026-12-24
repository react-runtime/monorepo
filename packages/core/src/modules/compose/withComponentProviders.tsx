import { type Context, Effect, HashMap, Layer, Option, Ref, type Scope, type Stream } from "effect"
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type FunctionComponent,
  type JSX,
  type JSXElementConstructor,
  type ReactNode,
  type Context as ReactContext,
} from "react"
import {
  bothLevels,
  ComponentPropsHandle,
  refusedHandle,
  sameProps,
  ROOT,
  subscribeOnRead,
  type ComponentProps,
  type Declared as SharedDeclared,
  type Frames,
  type PropsHandle,
  type Owned,
  type RootRuntime,
  type ServiceOptions,
  type Step,
  type StepInput,
  type StepOutput,
  type Tree,
} from "#/modules/tree"
import {
  implementedBy,
  isRootBinding,
  rootBoundBy,
  switchOf,
  type Binding,
  type Implementation,
  type ServiceTag,
  type Switch,
} from "./implementation.ts"
import {
  isMadeService,
  isProviders,
  PROVIDERS,
  type AbstractMark,
  type Binds,
  type ProvidedEntry,
  type Providers,
  type LiteralKeyOf,
  type ProvidersClosure,
  type RequirementsOf,
  type ServiceMark,
} from "./Service.ts"

// A module's view reads its own services on top of it (modules/tree/scopes.ts): the hooks run on
// top to get the instances, which are handed to the actual component. withComponentProviders
// declares them, each a component's Context.Service with its static `layer`,
// `pipe(ThemeEditorView, withComponentProviders(ThemeEditorService))`, a composed component's view
// its name with View appended, which reads them with `ThemeEditor.useService(ThemeEditorService)`,
// its component services alone: the view has no business talking to the services above it, which
// its own service's make yields. A service is defined once and its layer built for each instance
// of its component drawn, the atoms' state its instance's: a separate layer instance of a defined
// service per component instance, the atoms' state tied to that instance.
//
// A service gives access to what is downstream of it: at the root it crosses real system
// boundaries and is available to everything; lower down the tree it offers access to descendants
// alone. Services are singletons at the root, and atom factories downstream (as two containers
// running the same app each have their own singletons): a service is one instance in the scope it
// is provided in. At the root the scope is the
// running app, its services the gateway's (globals.ts), which the app's atoms (src/atoms) are
// built on and everything reaches; down the tree the scope is a component drawn, its service a set
// of atoms for that instance, built on the atoms above it, which its descendants alone reach, as a
// lookup walks up from where it is drawn and never across. Seen across instances, a factory.

/**
 * A service as withComponentProviders takes it: a component's Context.Service class (its key), with the
 * layer that makes its atoms. Its class whole (Effect's
 * service classes fit no intersection with Context.Key: their Unify member is the class's).
 */
export interface LayeredService {
  readonly key: string
  readonly layer: Layer.Any
}

/**
 * The props a service reads of its component (propsRef, named on its layer's requirements), all
 * together: what withComponentProviders makes its component's caller hand. None for a service reading none.
 */
export type LayerProps<S extends LayeredService> =
  RequiredProps<LayerNeeds<S["layer"]>> extends infer P
    ? [P] extends [never]
      ? object
      : P
    : object

/** What a layer requires (its RIn). */
type LayerNeeds<L> = L extends Layer.Layer<infer _Out, infer _Error, infer In> ? In : never

/** The props a layer's requirements name (propsRef's ComponentProps), all together. */
type RequiredProps<R> = Together<R extends ComponentProps<infer P> ? P : never>

/** The requirements of a layer's that are props (propsRef's ComponentProps): never for none. */
type PropsNeeds<R> = R extends ComponentProps<infer _P> ? R : never

/** A union's members as one intersection. */
type Together<U> = (U extends unknown ? (union: U) => void : never) extends (all: infer I) => void
  ? I
  : never

/** Where a composed component's type keeps its providers' service classes: a type, no value. */
declare const PROVIDES: unique symbol

/** Where Unprovided marks itself: a type, no value. */
declare const UNPROVIDED: unique symbol

/**
 * The providers' classes of a component whose type shows none (a view, a named composer before it
 * meets one): every service class fits it, as a named composer meets any composition.
 */
export type Unprovided = LayeredService & { readonly [UNPROVIDED]?: true }

/** The providers' classes a type shows: none for Unprovided. */
type Shown<T> = typeof UNPROVIDED extends keyof T ? never : T

/**
 * A component composed by withComponentProviders: its providers' service classes, on its type and in its
 * props (which React.memo keeps), which its typed service hooks take (createServiceHook).
 */
export interface Provides<T> {
  // Undefined too: a higher-order component copying statics types the ones it copies so.
  readonly [PROVIDES]?: T | undefined
}

/** Where a composed component's type keeps the services its steps read from above: a type, no value. */
declare const UPSTREAM: unique symbol

/** Where UnknownAbove marks itself: a type, no value. */
declare const UNKNOWN_ABOVE: unique symbol

/**
 * What a component whose type shows none reads from above (a view, a named composer before it
 * meets one): every requirement fits it, as Unprovided does for Provides.
 */
export type UnknownAbove = ServiceMark & { readonly [UNKNOWN_ABOVE]?: true }

/** What a type shows read from above: none for UnknownAbove. */
type ShownAbove<U> = typeof UNKNOWN_ABOVE extends keyof U ? never : U

/**
 * What a composed component's services read from above, inferred: the requirements of the
 * services its withComponentProviders and withModuleProviders steps provide (their instance types,
 * as a reader's requirement is) that no step before them, nor their own, provides or declares. On
 * its type and in its props (which React.memo keeps), as Provides is: what a story's standalone
 * drawing holds to the components it names off-tree (OffTreeReady), and the lint rules
 * standalone-covers-descendants and provided-above read.
 */
export interface Upstream<U> {
  readonly [UPSTREAM]?: U | undefined
}

/**
 * How a component's service is made (withComponentProviders' configure): its instance's options
 * (ServiceOptions: disposeAfter, debug) and `eager`, made as its component mounts, whether or not
 * anything reads it, true unset: a component service is built at mount, not when a descendant
 * depends on it. Off, at its
 * composition's first read: its view's hook, or a lookup from below. A composition's component
 * services are made together, so they wait only when none of its services is eager.
 */
export interface ComponentServiceOptions extends ServiceOptions {
  readonly eager?: boolean
}

/**
 * What withComponentProviders' function form is handed: `configure(Service, options)` records the
 * options (ServiceOptions: disposeAfter, debug; new props reach an instance through propsRef) the
 * service is made with, and returns the service itself, so the function returns a tuple of
 * services, typed in their order as the other forms are. It takes a component's services alone,
 * with the options of one: no `root: true` or `keepAlive`, a shared service being
 * withRootProviders'.
 */
export interface ComponentProvidersApi {
  /**
   * `configure(Service, options)`: a component's service with its options; `configure(Abstract,
   * { service: Concrete })`: `Abstract`, a component's abstract service (or a plain Effect tag, or
   * a component's service whose own layer the component overrides), provided for each instance
   * drawn, made by `Concrete`'s make, a component's service making its shape, so it reads its
   * component's props through propsRef as any does; the function form's props may pick the class,
   * and new props picking another make it again in place. Its options follow what it is handed:
   * a class with a layer takes the options alone, an
   * abstract service (or a plain tag) requires `service` too, so neither shows what the other takes.
   * One signature, whose parameters' types say what is wrong (TypeScript 7 prints the last
   * overload's refusal alone).
   */
  readonly configure: <S extends ServiceTag, C = never>(
    service: S,
    options: [S] extends [LayeredService]
      ? ComponentServiceOptions
      : ComponentServiceOptions & {
          readonly service: C & MakesShapeOf<NoInfer<S>, NoInfer<C>>
          /**
           * Each class the binding's props pick kept alive while the component is drawn: picked
           * again, its instance is as it was left, its state with it. Off, one switched
           * away from is let go after its disposeAfter.
           */
          readonly keepAlive?: boolean
        },
  ) => [S] extends [LayeredService] ? S : BoundService<S, ImplementationNeeds<C>>
}
/**
 * Whether the provision `M` is in every list `E` stands for (the lists a function form returns,
 * as a union of tuples, as `cond ? [Foo] : [Foo, Bar]` makes Bar optional). A list whose length is
 * no number known (one built at run time, and what a refused call's types fall back to) tells
 * nothing apart: what it may hold counts as provided.
 */
type InEveryList<E, M> = false extends (
  E extends ReadonlyArray<unknown>
    ? number extends E["length"]
      ? true
      : M extends E[number]
        ? true
        : false
    : never
)
  ? false
  : true

/** The provisions of `E` provided whenever its step applies: in every list. */
type AlwaysOf<E> =
  Members<E> extends infer M
    ? M extends unknown
      ? InEveryList<E, M> extends true
        ? M
        : never
      : never
    : never

/** The provisions of `E` provided at times alone: in some of the lists alone. */
type OptionalOf<E> = Exclude<Members<E>, AlwaysOf<E>>

/** Where a composition's type marks a provider's class provided optionally: a type, no value. */
declare const OPTIONALLY_PROVIDED: unique symbol

/**
 * A component service a composition provides for some props alone: its class, wrapped, so the
 * view's `useService` and a later step's hard read refuse it, optionalService (in a component
 * service's make or atom) taking it. Its class with no key (`key` never), so it fits where any
 * service class does (Unprovided: a named composer meets any composition), counts for no read, and
 * is inferred as its class is wherever a composition's providers are (a plain object beside the
 * classes would be dropped where a step's call failed, losing the refusal's words).
 */
export type OptionallyProvided<S> = S & {
  readonly key: never
  readonly [OPTIONALLY_PROVIDED]: S
}

/** Each provision of `M` as a composition's type keeps it provided optionally (OptionallyProvided). */
type OptionallyProvidedOf<M> = M extends unknown ? OptionallyProvided<TagOf<M>> : never

/** The classes `T` provides optionally (OptionallyProvided), unwrapped. */
type OptionalIn<T> = T extends { readonly [OPTIONALLY_PROVIDED]: infer S } ? S : never

/** Why configure refuses a class whose make does not make the abstract service's shape. */
type MakesShapeOf<S, C> =
  C extends Implementing<S>
    ? unknown
    : `${KeyOf<C>}'s make makes no ${KeyOf<S>}: bind ${KeyOf<S>} to a class making its shape`

/**
 * withComponentProviders' layer override: `service`, the class whose make makes the tag's
 * instance for each instance drawn (any Service), its make's shape the tag's, refused by type
 * otherwise.
 */
export interface ComponentImplementedBy<C> {
  readonly service: C
}

/** A class implementing service `S`: its make makes `S`'s shape (a Service's class). */
interface Implementing<S> {
  readonly key: string
  readonly make: Effect.Effect<Context.Service.Shape<S>, never, unknown>
}

/** What the make of class `C` requires: what its binding's layer does (its Scope its own). */
type ImplementationNeeds<C> = C extends {
  readonly make: Effect.Effect<infer _A, infer _E, infer R>
}
  ? Exclude<R, Scope.Scope>
  : never

/** Where a bound service keeps its tag: a type, no value. */
declare const BOUND: unique symbol

/**
 * A service bound to a class implementing it (configure's `layer`): its tag's key, a layer making
 * the tag's instance and requiring what the class's make does (which the composition's checks
 * read), and the tag, by which its readers read it and its composition's types name it.
 */
export interface BoundService<S, R> {
  readonly key: KeyOf<S>
  readonly layer: Layer.Layer<Context.Service.Identifier<S>, never, R>
  readonly [BOUND]: S
}

/** The tag a provision is read by: a bound service's tag, else the service itself. */
type TagOf<E> = E extends { readonly [BOUND]: infer S }
  ? // A binding with includeIf: its tag conditional as the binding is (a service with includeIf is
    // always typed optional), which a read outright refuses (InstanceRead).
    E extends Conditional
    ? S & Conditional<KeyOf<S>>
    : S
  : E

/**
 * A provision made at the root (withRootProviders' step marks each so): the service made at the
 * root the first time a component declaring it so is drawn, over the root's services alone, and
 * found there by every lookup after; `debug` logs its making.
 */
interface RootOptions extends RootServiceOptions {
  readonly root: true
}

/**
 * A provision scoped to its component's subtree (withModuleProviders' step marks each so): a
 * shared service made where none alike is above, reused below.
 */
interface ModuleOptions extends ServiceOptions, ModuleServiceOptions {
  readonly module: true
}

/**
 * How a module-scoped service is made (withModuleProviders' configure): `eager` makes it as its
 * component mounts, whether or not anything reads it (unset, the first time a service reads it:
 * for a module-scoped service the question is not whether to keep it alive but whether to make it
 * regardless); `disposeAfter`
 * how long it outlives its component, its own instance (one it reuses above is that component's);
 * `debug` logs its life. No keepAlive: its life is its component's.
 */
export interface ModuleServiceOptions {
  readonly eager?: boolean
  readonly disposeAfter?: number
  readonly debug?: boolean
}

/**
 * What withModuleProviders' function form is handed: `configure(Service, options)` records the
 * options it is made with and returns the service.
 */
export interface ModuleProvidersApi {
  readonly configure: <S extends LayeredService>(
    service: S & RootReadable<NoInfer<S>>,
    options: ModuleServiceOptions,
  ) => S
}

/** Whether a provision is module-scoped (withModuleProviders). */
const isModule = (options: ServiceOptions | RootOptions): options is ModuleOptions =>
  "module" in options

/**
 * How a service is made at the root (withRootProviders' configure):
 * `debug` logs its making; `keepAlive` keeps it past its last provider for the app's life, so a
 * component can add a service to the root that outlives its last subscriber: off,
 * it is let go once no component providing it is drawn, made anew when one is.
 */
export interface RootServiceOptions {
  readonly debug?: boolean
  /**
   * Made as its component mounts, held by it like a service read: unset, it is made the first
   * time a service of its composition reads it.
   */
  readonly eager?: boolean
  readonly keepAlive?: boolean
  /**
   * Whether the component holds it now, from its committed props: while false it holds none and its
   * services see none (one reading it fails, naming includeIf); turning true acquires it, false
   * lets it go a moment later, and the component's services that read it, or tried to, are made
   * again. True unset.
   */
  readonly includeIf?: boolean
}

/**
 * What withRootProviders' function form is handed: `configure(Service, options)` records the root
 * options it is made with and returns the service, as withComponentProviders' configure does;
 * `configure(Tag, { service: Class })` binds an abstract shared service or a plain tag to a shared
 * service's class for the services built for this component alone, tied to the declaration.
 */
export interface RootProvidersApi {
  /**
   * `configure(Service, options)`: a shared service with its root options; `configure(Abstract,
   * { service: Concrete })` (a tag a shared service reads is declared in the same
   * withRootProviders, whose entry defines the layer made, or found if it exists): the shared
   * service `Concrete`, made for the app or found alive by its class, read as `Abstract` (a shared
   * abstract service, or a plain Effect tag) by the services built for this component alone, which
   * another component binding it to another class does not share (RootBound). With `includeIf`,
   * marked conditional (Conditional), so a step refuses another declared shared service depending
   * on it (ConditionalRead). One signature, whose parameters' types say what is wrong.
   */
  readonly configure: <S extends ServiceTag, C = never, I extends boolean = never>(
    service: S & RootConfigurable<NoInfer<S>>,
    options: [S] extends [LayeredService]
      ? RootOptionsWith<I>
      : RootOptionsWith<I> & {
          readonly service: C & RootImplementation<NoInfer<S>, NoInfer<C>>
        },
  ) => ([S] extends [LayeredService] ? S : RootBound<S, C>) &
    ([I] extends [never] ? unknown : Conditional<KeyOf<S>>)
}

/** withRootProviders' configure's options, `includeIf` read for whether it is given (`I`). */
interface RootOptionsWith<I> extends Omit<RootServiceOptions, "includeIf"> {
  readonly includeIf?: I
}

/**
 * What withRootProviders' configure takes as its service: a shared service readable at the root
 * (with a layer), else an abstract service or tag it binds (RootBindable: a shared one).
 */
type RootConfigurable<S> = [S] extends [LayeredService] ? RootReadable<S> : RootBindable<S>

/** A class withRootProviders' configure binds a tag to: its kind first, then its shape and layer. */
type RootImplementation<S, C> =
  unknown extends RootImplementedBy<C>
    ? C extends SharedImplementing<S>
      ? unknown
      : MakesShapeOf<S, C>
    : RootImplementedBy<C>

/** A shared service's class implementing tag `S`: its make makes `S`'s shape, and it has a layer. */
interface SharedImplementing<S> extends Implementing<S> {
  readonly layer: Layer.Any
}

/**
 * Why withRootProviders' configure refuses a class for a tag: unknown for one made for the app,
 * reading no component's props.
 */
type RootImplementedBy<C> = C extends { readonly layer: infer L }
  ? [PropsNeeds<LayerNeeds<L>>] extends [never]
    ? unknown
    : `${KeyOf<C>} reads its component's props (propsRef): withRootProviders' configure binds a tag to a class made for the app or found alive, which has no component's props`
  : unknown

/**
 * Why withRootProviders' configure refuses a tag: unknown for an abstract shared service (no layer)
 * or a plain Effect tag.
 */
type RootBindable<S> = S extends { readonly layer: Layer.Any }
  ? `${KeyOf<S>} is a concrete service: withRootProviders' configure binds an abstract service (Service<X, Shape>()("X")) or a plain tag to a class; declare this one itself`
  : unknown

/** Where a binding made in withRootProviders keeps its class: a type, no value. */
declare const ROOT_BOUND: unique symbol

/**
 * A tag bound in withRootProviders to a shared service's class `C`: read by its tag (its key, and
 * TagOf), checked as `C` is (its layer's requirements, its instance's marks), and declaring `C` too,
 * with what `C` carries (Binds: a list of providers walks into it).
 */
export interface RootBound<S, C> extends Binds<C> {
  new (_: never): InstanceOf<C>
  readonly key: KeyOf<S>
  readonly layer: C extends { readonly layer: infer L } ? L : never
  readonly [BOUND]: S
  readonly [ROOT_BOUND]: C
}

/**
 * What declarations `D` declare: each, and the class each binding in withRootProviders binds its tag
 * to (RootBound), conditional as its binding is; and what each of those carries (a shared service's
 * providers, its second argument), walked down (ProvidersClosure).
 */
type Declares<D> = ProvidersClosure<
  | D
  | (D extends { readonly [ROOT_BOUND]: infer C }
      ? D extends Conditional
        ? C & Conditional<KeyOf<C>>
        : C
      : never)
>

/**
 * The instances declarations `S` provide, walked down (Declares): each service's, and each
 * binding's under its tag too.
 */
export type DeclaredInstances<S> = InstancesIn<Declares<S>>

/** What declarations `D`, walked down, provide: each layer's make, each binding's tag's instance. */
type InstancesIn<D> = D extends { readonly layer: infer L }
  ? LayerMakes<L> | (D extends { readonly [BOUND]: infer Tag } ? InstanceOf<Tag> : never)
  : never

/** What a layer makes (its ROut). */
type LayerMakes<L> = L extends Layer.Layer<infer Out, infer _Error, infer _In> ? Out : never

/** What declarations `S` require, walked down, that none of them provides. */
export type DeclaredNeeds<S> = NeedsIn<Declares<S>>

/** What declarations `D`, walked down, require that none of them provides. */
type NeedsIn<D> = Exclude<
  D extends { readonly layer: infer L } ? LayerNeeds<L> : never,
  InstancesIn<D>
>

/** Where a shared service declared with includeIf is marked: a type, no value. */
declare const CONDITIONAL: unique symbol

/**
 * A shared service declared with `includeIf` (withRootProviders' configure): no other shared service
 * its composition declares may depend on it, as withRootProviders guarantees the dependencies of
 * every service it declares.
 */
export interface Conditional<K extends string = string> {
  /**
   * Its key: a step reads what precedes it under NoInfer, a union a conditional type
   * does not distribute over, so which of a union's members are conditional is read off this
   * property by inference over the whole union (ConditionalKeys), never by distributing.
   */
  readonly [CONDITIONAL]: K
}

/**
 * A service withRootProviders and withModuleProviders take (and `root: true`): one reading no
 * component's props (propsRef is a requirement component providers take, module and root
 * providers do not); else the message below, which the argument is held to,
 * refusing it at the configure call (its propsRef would throw at run time).
 */
type RootReadable<S> = S extends { readonly [BOUND]: unknown }
  ? unknown
  : S extends LayeredService
    ? [PropsNeeds<LayerNeeds<S["layer"]>>] extends [never]
      ? unknown
      : RootReadsProps
    : unknown

/** What a service class makes: its instance type, which a reader's requirement is. */
type InstanceOf<S> = S extends abstract new (...args: never) => infer Instance ? Instance : never

/** The keys of service classes or of the instances they make (a requirement). */
type KeyOf<T> = T extends { readonly key: infer Key extends string } ? Key : never

/**
 * The services among requirements: those whose type carries a made service's mark (Service), one
 * factory for every placement.
 */
type ServiceNeeds<R> = R extends ServiceMark ? R : never

/** The services a service class's layer requires. */
type ServiceNeedsOf<S> = S extends LayeredService ? ServiceNeeds<LayerNeeds<S["layer"]>> : never

/** The keys of the services a service class's layer requires. */
type ServiceNeedKeys<S> = KeyOf<ServiceNeedsOf<S>>

/** Those of requirements `R` whose key is none of `Keys`. */
type KeyedOutside<R, Keys> = R extends unknown ? ([KeyOf<R>] extends [Keys] ? never : R) : never

/** A key's last segment: what a refusal names a service by, short enough to be read whole. */
type Named<K> = K extends `${string}/${infer Rest}` ? Named<Rest> : K

/**
 * One withComponentProviders' provider's reads of what is not its own step's (`Head`; `Before`, the
 * providers of the steps before it; `Declarations`, those and what its own step declares for the
 * app, its services' providers walked down): one its composition provides for some props alone
 * refused (ReadItOptionally), one it declares with includeIf too (ReadItWhileIncluded); else
 * unknown. A read nothing before it provides nor declares is read from above (FromAbove), which
 * the composition's type keeps (Upstream) and an ancestor provides as it is drawn.
 */
type InstanceRead<Head, Before, Declarations> = [
  Extract<Exclude<ServiceNeedKeys<Head>, KeyOf<Before>>, KeyOf<OptionalIn<Before>>>,
] extends [never]
  ? [Extract<ServiceNeedKeys<Head>, ConditionalKeys<Declarations>>] extends [never]
    ? unknown
    : ReadItWhileIncluded<
        Named<KeyOf<Head>>,
        Named<Extract<ServiceNeedKeys<Head>, ConditionalKeys<Declarations>>>
      >
  : ReadItOptionally<
      Named<KeyOf<Head>>,
      Named<Extract<Exclude<ServiceNeedKeys<Head>, KeyOf<Before>>, KeyOf<OptionalIn<Before>>>>
    >

/**
 * What one provider of a withComponentProviders or withModuleProviders step reads from above
 * (`Head`; `Declarations`, what the steps before it provide and declare, and what its own step
 * declares, its services' providers walked down): its requirements, as a reader's requirement is
 * (its instance type), none of them provided before it nor declared; never for withRootProviders',
 * whose services see nothing from above (SharedRead refuses one undeclared).
 */
type FromAbove<Head, Declarations, StepName extends string> = StepName extends "withRootProviders"
  ? never
  : KeyedOutside<ServiceNeedsOf<Head>, KeyOf<Declarations>>

/**
 * What a step's providers `E` read from above (FromAbove), together. A withComponentProviders
 * step's own services are no cover: a read of one of them by another is refused (SiblingRead), and
 * by itself, a class bound to a tag it reads (a folder reading its parent folder), starts above its
 * node, the parent's; what they carry for the app covers it. A withModuleProviders step's services
 * read each other beside them.
 */
type StepUpstream<
  E extends ReadonlyArray<LayeredService>,
  Provided,
  StepName extends string,
> = FromAbove<
  E[number],
  | Provided
  | (StepName extends "withComponentProviders"
      ? KeyedOtherThan<LiteralKeyed<Declares<E[number]>>, TagOf<E[number]> | E[number]>
      : LiteralKeyed<Declares<E[number]>>),
  StepName
>

/**
 * Why a component's service is refused for reading outright one its composition provides for some
 * props alone: one message a service.
 */
type ReadItOptionally<Reader extends string, Optional> = Optional extends string
  ? `${Reader} reads ${Optional}, which this composition's withComponentProviders' list leaves out for some props: read it with optionalService(${Optional}), which answers an atom of an Option that follows it as it comes and goes`
  : never

/**
 * Why a component's service is refused for reading outright one its composition declares with
 * includeIf (a service with includeIf is always typed optional): one message a service. A read
 * through optionalService adds no requirement, so it is never refused.
 */
type ReadItWhileIncluded<Reader extends string, Included> = Included extends string
  ? `${Reader} reads ${Included}, which this composition declares with includeIf: read it with optionalService(${Included}), which answers an atom of an Option that follows it as it comes and goes`
  : never

/**
 * One withRootProviders' or withModuleProviders' provider's reads (`Head`, made for the app or its
 * component's subtree; `PerInstance`, what the steps before it provide for each instance drawn;
 * `Shared`, what the steps before it and its own declare for the app or the subtree, walked down):
 * one the composition provides for each instance alone refused outright (made for the app, it sees
 * none); for withRootProviders each other declared, unknown, else what to declare (SharedRead), as
 * a service made for the app sees nothing from above; for withModuleProviders one undeclared is
 * read from above (FromAbove: an ancestor's module-scoped declaration); then the includeIf rule
 * (ConditionalRead).
 */
type SharedProviderRead<Head, PerInstance, Shared, StepName extends string> = [
  Exclude<Extract<ServiceNeedKeys<Head>, KeyOf<PerInstance>>, KeyOf<Shared>>,
] extends [never]
  ? StepName extends "withModuleProviders"
    ? ConditionalRead<Head, Shared>
    : unknown extends SharedRead<Head, Shared>
      ? ConditionalRead<Head, Shared>
      : SharedRead<Head, Shared>
  : `${Named<KeyOf<Head>>} is made for the app and reads ${Named<Exclude<Extract<ServiceNeedKeys<Head>, KeyOf<PerInstance>>, KeyOf<Shared>>>}, which this composition makes for each instance (withComponentProviders): made for the app, it sees none`

/**
 * One provider's reads of services made for the app (`Head`; `Declarations`, the declarations
 * before the step and the step's own, in any order, as a shared service read by another is built
 * as it is read): each declared (withRootProviders), unknown; else what to add, in front of the
 * step (`StepName`), naming them by their short names. A plain Context.Service (a library's) is
 * left unchecked.
 */
type SharedRead<Head, Declarations> = [
  Exclude<ServiceNeedKeys<Head>, KeyOf<Declarations>>,
] extends [never]
  ? unknown
  : DeclareIt<
      Named<KeyOf<Head>>,
      Exclude<ServiceNeedKeys<Head>, KeyOf<Declarations>>,
      AbstractNeedKeys<Head>
    >

/** The keys of the abstract services a service class's layer requires (AbstractMark). */
type AbstractNeedKeys<T> = T extends LayeredService
  ? KeyOf<Extract<LayerNeeds<T["layer"]>, AbstractMark>>
  : never

/**
 * Why a provider made for the app is refused for a service it reads undeclared: one message a
 * service, an abstract one bound, a concrete one declared, beside the reader or in front of its
 * step, as a shared service read by another is built as it is read. withModuleProviders' are not
 * refused: one undeclared is read from above (FromAbove).
 */
type DeclareIt<Reader extends string, Missing, Abstract> = Missing extends string
  ? Missing extends Abstract
    ? `${Reader} reads ${Named<Missing>}, a shared abstract service: bind it in this withRootProviders or one in front of it, configure(${Named<Missing>}, { service: Concrete })`
    : `${Reader} reads ${Named<Missing>}, a shared service: declare ${Named<Missing>} in this withRootProviders or one in front of it, or carry it (${Reader}'s providers, its second argument)`
  : never

/**
 * The keys of the shared services among `D` declared with includeIf (Conditional), inferred off
 * the whole union, a sentinel giving the inference a candidate when none is conditional: what
 * precedes a step is read under NoInfer, a union a conditional type does not distribute over
 * (with a distributive form a withRootProviders list of two would let a later step read
 * its conditional one outright, a list of one refused it).
 */
type ConditionalKeys<D> = [
  Extract<D, object> | (Conditional<never> & { readonly key: never }),
] extends [{ readonly key: unknown; readonly [CONDITIONAL]?: infer K }]
  ? Exclude<K, undefined>
  : never

/** The short names of the declarations among `D` depending on the service keyed `K`. */
type DependentsOf<D, K> = D extends LayeredService
  ? K extends ServiceNeedKeys<D>
    ? Named<KeyOf<D>>
    : never
  : never

/**
 * One provider's place in the includeIf rule (Conditional; `Declarations`, what its composition
 * declares for the app): one made for the app depending on one its composition declares with
 * includeIf, or one declared so that another declared one depends on, refused, naming both; else
 * unknown. Both ways, so whichever step comes last refuses it. A service made for each instance may
 * read one while it holds.
 */
type ConditionalRead<Head, Declarations> = [
  Extract<ServiceNeedKeys<Head>, ConditionalKeys<Declarations>>,
] extends [never]
  ? Head extends Conditional
    ? [DependentsOf<Declarations, KeyOf<Head>>] extends [never]
      ? unknown
      : `${Named<KeyOf<Head>>} is declared with includeIf, and ${DependentsOf<Declarations, KeyOf<Head>>}, declared beside it, depends on it: withRootProviders guarantees the dependencies of the shared services it declares, so declare ${Named<KeyOf<Head>>} without one`
    : unknown
  : `${Named<KeyOf<Head>>} depends on ${Named<Extract<ServiceNeedKeys<Head>, ConditionalKeys<Declarations>>>}, declared with includeIf: withRootProviders guarantees the dependencies of the shared services it declares, so declare ${Named<Extract<ServiceNeedKeys<Head>, ConditionalKeys<Declarations>>>} without one`

/**
 * One withComponentProviders' provider reading another it declares (`Siblings`, the step's providers,
 * a binding by its abstract's key and its class's layer): refused, naming both, at the type level
 * (no dependency order is resolved: component services tied to the same component instance should
 * not depend on each other, several of them separating domains or making a strategy pattern); else
 * unknown. A step's services are its join's, each beside the others (providersStep), so none finds
 * another at run time either. withRootProviders' shared services read each other freely, built as
 * they are read, and so do withModuleProviders': each made by its own declaration as another first
 * reads it, its step's services counted as declared for each other (ProviderRead's `Own`).
 */
type SiblingRead<
  Head,
  Siblings,
  StepName extends string,
> = StepName extends "withComponentProviders"
  ? [Extract<ServiceNeedKeys<Head>, Exclude<KeyOf<Siblings>, KeyOf<Head>>>] extends [never]
    ? unknown
    : SiblingIt<
        Named<KeyOf<Head>>,
        Extract<ServiceNeedKeys<Head>, Exclude<KeyOf<Siblings>, KeyOf<Head>>>
      >
  : unknown

/** Why a component's service is refused for reading a service its own step declares: one message a sibling. */
type SiblingIt<Reader extends string, Sibling> = Sibling extends string
  ? `${Reader} reads ${Named<Sibling>}, declared beside it in this withComponentProviders: the services of one component instance don't depend on each other (each a domain or a strategy of its own); read what both need from a service above (an ancestor's) or a shared one (withRootProviders)`
  : never

/**
 * One provider's checks (`Provided`, the providers of the steps before it, those made for the app
 * or a subtree marked SharedProvided; `Own`, what its own step declares, its services' providers
 * walked down): a component service's reads of the services its own step declares (SiblingRead),
 * then, where it is made for each instance, of what is above it (InstanceRead), else of what it is
 * made over (SharedProviderRead), its own step's services among them for withRootProviders and
 * withModuleProviders. Where it is provided decides which, one factory making every service.
 * What it reads from above is no refusal (FromAbove).
 */
type ProviderRead<Head, Provided, Own, StepName extends string, Siblings = never> =
  unknown extends SiblingRead<Head, Siblings, StepName>
    ? StepName extends "withComponentProviders"
      ? InstanceRead<Head, Provided, Provided | Own>
      : SharedProviderRead<
          Head,
          Exclude<Provided, SharedProvided>,
          Extract<Provided, SharedProvided> | Own,
          StepName
        >
    : SiblingRead<Head, Siblings, StepName>

/**
 * Each of a step's providers' checks (ProviderRead), in order, as an argument's type: a refusal
 * lands on the service it names, not lost in a step's error on the view, its message cut off after
 * the types it is printed with.
 */
type CoveredReads<
  E,
  Provided,
  Own,
  StepName extends string,
  Siblings = Members<E>,
  Out extends ReadonlyArray<unknown> = readonly [],
> = E extends readonly [infer Head, ...infer Rest]
  ? CoveredReads<
      Rest,
      Provided,
      Own,
      StepName,
      Siblings,
      readonly [...Out, ProviderRead<Head, Provided, Own, StepName, Siblings>]
    >
  : Out

/** The first of a step's refusals (ProviderRead), else unknown: a view's type, for a step unplaced. */
type FirstRefusal<
  E,
  Provided,
  Own,
  StepName extends string,
  Siblings = Members<E>,
> = E extends readonly [infer Head, ...infer Rest]
  ? unknown extends ProviderRead<Head, Provided, Own, StepName, Siblings>
    ? FirstRefusal<Rest, Provided, Own, StepName, Siblings>
    : ProviderRead<Head, Provided, Own, StepName, Siblings>
  : unknown

/** The members of a tuple of services. */
type Members<E> = E extends ReadonlyArray<infer Member> ? Member : never

/**
 * Whether a step's call knows what comes before it: pipe inferred the providers of the component
 * it hands the step (its contextual type), for any step after another. A first step and a named
 * composer (`const withC = withComponentProviders(C)`) know none: they are checked on the view, as
 * pipe hands it.
 */
type Placed<T> = typeof UNPROVIDED extends keyof T ? false : true

/** A placed step's providers checked on its arguments (CoveredReads); unknown for an unplaced one. */
type ReadsChecked<E, T, StepName extends string> =
  Placed<T> extends true
    ? CoveredReads<E, Shown<T>, LiteralKeyed<Declares<Members<E>>>, StepName>
    : unknown

/** A placed step's one provider checked where its function form returns it (ProviderRead). */
type ReadChecked<S, T, StepName extends string> =
  Placed<T> extends true ? ProviderRead<S, Shown<T>, LiteralKeyed<Declares<S>>, StepName> : unknown

/**
 * A step's providers checked on its view (FirstRefusal), against what the component pipe hands it
 * provides (PriorProviders): an unplaced step's only check, and a placed one's second, as the
 * providers pipe infers into a placed step's call lose what the steps before it provide for some
 * props alone (OptionallyProvided), which its view's props keep: so a later step's outright read
 * of one meets ReadItOptionally in a pipe too.
 */
type ViewChecked<E, T, Props, StepName extends string> = FirstRefusal<
  E,
  PriorProviders<T, Props>,
  LiteralKeyed<Declares<Members<E>>>,
  StepName
>

/** Each of `E` as withRootProviders takes it: one reading no component's props (RootReadable). */
type RootReadables<E extends ReadonlyArray<LayeredService>> = {
  readonly [K in keyof E]: RootReadable<E[K]>
}

/** Why root: true refuses a service reading props: the message its argument is held to. */
type RootReadsProps =
  "root: true makes the service at the root, where it has no component's props, and its layer reads them (propsRef)"

/** The props the layers of services are made from, together: what their component's caller hands it. */
type ProvisionProps<E> = E extends readonly [infer Head, ...infer Rest]
  ? (Head extends LayeredService ? LayerProps<Head> : object) & ProvisionProps<Rest>
  : object

/**
 * The props every list `E` stands for needs, together: a service any of them holds may be made
 * whenever its props list it.
 */
type ProvisionPropsOf<E> = Together<E extends unknown ? ProvisionProps<E> : never>

/** Where a composed component's type keeps the props its caller hands it, declared: a type, no value. */
declare const DECLARED: unique symbol

/**
 * The props a composed component's caller hands it, as its steps declared them (withProps, a
 * service's layer, the function form's annotated props), on its type and its props' as Provides
 * is: what the next step's function form is handed, typed.
 */
export interface Declared<P> {
  readonly [DECLARED]?: P | undefined
}

/**
 * The props withProps' function form is handed of the component the step composes: those its type
 * says (typed even where the view's parameter type is inferred), the view's own, an earlier step's
 * composed component's (a layer's, withProps'), through React.memo too; none known for a named
 * composer, typed before it meets a view.
 */
type OwnProps<Own> = [Own] extends [never] ? object : Own

/** `T` as one object type, its keys' modifiers kept: what a hover shows. */
type Flat<T> = { [K in keyof T]: T[K] } & {}

/**
 * `T`, from which TypeScript infers nothing: NoInfer's older form, an indexed conditional, which
 * a hover shows as `T` itself once it is known (NoInfer stays in the hover).
 */
type Inert<T> = [T][T extends unknown ? 0 : never]

/**
 * What withComponentProviders' function form is handed, as one object type of the caller's props
 * it knows: the phantoms left out.
 */
type FormPropsOf<Known> = Flat<Omit<Known, Phantom>>

/** The props a component takes from its caller. */
type CallerProps<C> = C extends ComponentType<infer P> ? P : never

/** Whether `T` is any. */
type IsAny<T> = boolean extends (T extends never ? true : false) ? true : false

/** Props without the phantoms they carry: what a caller hands. */
type Handed<P> = Omit<P, typeof PROVIDES | typeof DECLARED | typeof UPSTREAM>

/** Props as a view reads them: no phantom, as one object type. */
type Plain<P> = Flat<Omit<P, Phantom>>

/** The keys of the phantoms a composed component's props carry. */
type Phantom = typeof PROVIDES | typeof DECLARED | typeof UPSTREAM | typeof OFF_TREE_COMPONENTS

/** Whether `T` is a composed component's type or props: one carrying Provides or Declared. */
type Marked<T> = typeof PROVIDES extends keyof T
  ? true
  : typeof DECLARED extends keyof T
    ? true
    : false

// Several higher-order components compose one component, their types accumulating: each one's
// type parameters on its first call (the caller's props declared, the instances, the providers'
// classes) inferred from the component pipe hands it; the composed component carrying them all
// (Declared, Provides), which its own useService reads. Next to each
// other they gather steps in one chain the composed component keeps on itself, which the next
// extends rather than wraps, one component drawing one provider: the higher-order components only
// accumulate state, which is applied all at once, instead of each wrapping a provider. Each step's
// instances are built in nodes under the step's before it, so their layers may require its
// services (`yield* EarlierService`).
//
// Across another higher-order component (React.memo, mobx's observer, react-redux's connect, a
// closure of one's own), the next step cannot see the chain, and needs not: the parts meet
// as they draw, in one frame (modules/tree/compositions.ts; the invariant: any composition adds a
// single provider at its top, and every service it adds is recoverable by downstream consumers,
// which a token in the parts' props would not ensure, a component dropping its props not passing
// it on). A composed component
// applies nothing as it draws. The outermost owns a frame and provides its id; a part drawn inside
// it before its view reads it (React's context reaching it through whatever is between) joins it
// as a member and draws no provider, its steps before those of the part whose token it was handed
// (each draws its view with its instance's token in a prop, which tells a part handed on from one
// a view draws), else after the rest. The steps apply at the frame's first read: its node, by a
// lookup below it (a service step's, a nested module's), or its services, by its hook, each step's
// instance made once for the frame. In `pipe(View, withComponentProviders(A), memo,
// withComponentProviders(B))`: B's component owns the frame, memo's draws A's in it,
// and A's joins, A's step then B's, and draws the view, which reads them applied: the steps in the
// order written, whatever is between them. A part a component between draws twice is one instance
// sharing one instance: the second copy provides an id of its own for its caller's props,
// the steps' instances the frame's. The view is handed its caller's props (and the token) alone:
// what the steps provide it reads with its composition's hook.

/**
 * Where a composed component keeps its chain, as a static property: a string key, enumerable, so
 * that a higher-order component copying its component's statics onto its own carries it (for its
 * hook).
 */
const CHAIN = "withComponentProviders.chain"

/** The prop a composed component hands its view its instance's token in (see above). */
const TOKEN = "withComponentProviders.token"

/** A composition: its view and its steps, in the order written. */
interface Chain {
  readonly View: ComponentType<object>
  readonly steps: ReadonlyArray<Step>
}

/** A composition as kept on its composed component: its chain, its name, the component. */
interface Composition extends Chain {
  readonly name: string
  /** The component drawing its frames, which its hook looks for. */
  readonly component: ComponentType<object>
  /** The composed components it extends, nearest first: read by any of them too (Placing). */
  readonly extending?: ReadonlyArray<object>
}

/** A component that keeps a composition: its own, or one copied onto it. */
interface Chained {
  readonly [CHAIN]: Composition
}

/** Whether `component` keeps a composition. */
const isChained = (component: object): component is Chained => Object.hasOwn(component, CHAIN)

/** A component React.memo made: what it memoizes. */
interface Memo {
  readonly type: unknown
}

/** Whether `component` is one React.memo made. */
const isMemo = (component: object): component is Memo =>
  Reflect.get(component, "$$typeof") === Symbol.for("react.memo")

/** Whether `value` is an object or a function, as components are. */
const isObject = (value: unknown): value is object =>
  (typeof value === "object" || typeof value === "function") && value !== null

/**
 * The composition `component` draws, for its hook: its own, one copied onto it, the one it
 * memoizes, or the one its `WrappedComponent` draws (react-redux's connect; hoist-non-react-statics'
 * convention).
 */
const compositionOf = (component: unknown): Composition | undefined => {
  if (!isObject(component)) return undefined
  if (isChained(component)) return component[CHAIN]
  const memoized = isMemo(component) ? compositionOf(component.type) : undefined
  if (memoized !== undefined) return memoized
  const wrapped: unknown = Reflect.get(component, "WrappedComponent")
  return compositionOf(wrapped)
}

/** A component's name, as React's tools show it. */
const nameOf = (component: object): string => {
  const displayName: unknown = Reflect.get(component, "displayName")
  if (typeof displayName === "string" && displayName !== "") return displayName
  if (isMemo(component) && isObject(component.type)) return `memo(${nameOf(component.type)})`
  const name: unknown = Reflect.get(component, "name")
  return typeof name === "string" && name !== "" ? name : "Component"
}

/** The token a composed component's props carry, handed it by the one above. */
const tokenOf = (props: object): string | undefined => {
  const token: unknown = Reflect.get(props, TOKEN)
  return typeof token === "string" ? token : undefined
}

/** `props` without the token: the caller's. */
const callerOf = (props: object): object =>
  Object.hasOwn(props, TOKEN)
    ? Object.fromEntries(Object.entries(props).filter(([key]) => key !== TOKEN))
    : props

/** React's context: the id of the frame a component is drawn in, ROOT above every one. */
export const NodeContext: ReactContext<string> = createContext(ROOT)
// React's tools name the provider by it.
NodeContext.displayName = "ScopeNode"

/**
 * The app's root, as modules/compose/ServiceRoot.tsx provides it: the runtime it instantiated, and
 * the scope tree and the compositions' frames the runtime built, reused downstream.
 */
export interface Root {
  readonly runtime: RootRuntime
  readonly tree: Tree
  readonly frames: Frames
}

/** React's context: the app's root (modules/compose/ServiceRoot.tsx). */
export const RootContext: ReactContext<Root | undefined> = createContext<Root | undefined>(
  undefined,
)
// React's tools name the provider by it.
RootContext.displayName = "ServiceRoot"

/** The app's root, for a composed component: one drawn under no ServiceRoot throws. */
export const useRoot = (): Root => {
  const root = use(RootContext)
  if (root === undefined)
    throw new Error("A component withComponentProviders composed is drawn under no ServiceRoot.")
  return root
}

/**
 * A frame for node `node`, drawn where this hook is (a test's Provide): its id, to provide, kept
 * while drawn.
 */
export const useNodeFrame = (node: string): string => {
  const { frames } = useRoot()
  const above = use(NodeContext)
  frames.registerFixed(node, above)
  useEffect(() => {
    frames.mounted(node)
    return () => {
      frames.unmounted(node)
    }
  }, [frames, node])
  return node
}

/**
 * `step` after `chain`'s steps, named `name`: one component, whose steps apply as its view is
 * read (see above). It places itself in the frame it is drawn in (the root's Frames): a member
 * draws its view with no provider of its own; an owner, or a copy, provides its token.
 */
const composed = (
  name: string,
  chain: Chain,
  step: Step,
  extending: ReadonlyArray<object> = [],
): ComponentType<object> => {
  const steps = [...chain.steps, step]
  const { View } = chain
  // What withProps makes of the caller's props, if it is handed a mapper: the props its steps, its
  // services and its view take.
  const mapped = steps.find(isPropsStep)?.mapped ?? same
  function Composed(given: object): JSX.Element {
    const { tree, frames } = useRoot()
    const caller = mapped(callerOf(given))
    const above = use(NodeContext)
    // Its instance's token: its frame's id when it owns one, its own when a copy. Held in an object
    // its state keeps, whose collection lets its frame's entry go (Frames' instance).
    const [{ token }] = useState(() => frames.instance())
    const placing = {
      token,
      above,
      handed: tokenOf(given),
      composition: Composed,
      steps,
      caller,
      extending,
    }
    const role = frames.place(placing)
    // Mounting found its frame, or an instance of it, let go while it was not mounted (React's
    // Activity hid it longer than they outlive it, keeping its state): placed again and its readers
    // told, so they read it and its instances are made anew, rather than the closed ones read.
    // Its frame's instances kept while it is drawn: those made before it mounted claimed as it
    // mounts (or is shown again, or StrictMode mounts it again); one made while it is mounted is
    // claimed as it is made (Slot's remember). Once a mount, not at every commit (effects with no
    // dependencies would run at every commit of every composed component).
    useEffect(() => {
      if (!frames.mounted(token)) frames.renewed(placing)
      frames.nodesOf(token).forEach(tree.claimNode)
      return () => {
        frames.unmounted(token)
      }
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- placed again with what its last render drew it with, read only when mounting found it let go
    }, [frames, token])
    // Its commit, as it lands (a layout effect, before the browser paints): what renders of its
    // composition React threw away before it built, in the frame it is drawn in, closed right after
    // it, whatever their disposeAfter (Frames' commit): made again synchronously on commit, the
    // others disposed regardless of configuration.
    useLayoutEffect(() => {
      frames.commit(token)
    }, [frames, token])
    // The caller's props its view is drawn with: those it committed (its frame's), not the
    // render's in progress, sparing a double render. Its view, memoized, is skipped while its
    // caller draws it with new props, and drawn once they are committed, withProps' or not (props
    // flow down to the view under withProps too).
    // One of its instances not made again over a service it read that was (Tree's failureOf) is
    // thrown as it draws, into its own error boundary.
    const committed = useCommitted(frames, token)
    // What it publishes: the props it committed while its caller hands it the same ones again, so
    // the effect below runs at a commit whose props changed (and as it mounts) alone.
    const recorded = frames.callerOf(token)
    const publishing = recorded !== undefined && sameProps(recorded, caller) ? recorded : caller
    // Its caller's props, as it commits: its frame's, its readers told when they changed (a
    // render thrown away leaves the frame as it was). Before the browser paints: drawn again
    // with these within the same tick.
    useLayoutEffect(() => {
      frames.publish(token, publishing)
    }, [frames, token, publishing])
    // The view memoized, so a parent's rerender with the same props does not draw it again: drawn
    // again by its caller only when what it is handed changes, its caller's committed props. The
    // element is kept, not the view wrapped in React.memo: React skips a child handed the same
    // element, as memo would here, the props committed being one object until they change
    // (publish); and Fast Refresh, which runs useMemo again on a swapped component, then draws the
    // edited view in place of the old, keeping its state, where a memo of it, made again with each
    // run of its module, would be another component to React and drawn anew, its state lost. One
    // fiber: the view itself.
    const handed = committed ?? caller
    const view = useMemo(
      () => (
        <View
          {...handed}
          {...{ [TOKEN]: token }}
        />
      ),
      [handed, token],
    )
    return role === "member" ? view : <NodeContext value={token}>{view}</NodeContext>
  }
  kept(Composed, {
    View,
    steps,
    name,
    component: Composed,
    extending,
  })
  // Its own service hook, attached to the composed component, `App.useService(AppService)`: the
  // services its
  // providers declare, read in an instance of it alone (ServiceHooked types it). Enumerable, as its
  // chain is, so a higher-order component copying its statics carries it.
  const useService = (service: ServiceTag | undefined): unknown =>
    useProvided(service, Composed, name)
  Object.defineProperty(Composed, "useService", { value: useService, enumerable: true })
  return Composed
}

/**
 * `step` added to what `View` is: the composition it is, extended; else a composition of `View`,
 * its first step, whatever `View` is (a view, or another higher-order component's component
 * around a composition, whose steps meet as they draw: see above).
 */
const extended = (kind: string, View: object, step: Step): object => {
  if (isChained(View) && Object.is(View[CHAIN].component, View))
    return composed(`${kind}(${nameOf(View)})`, View[CHAIN], step, [
      View,
      ...(View[CHAIN].extending ?? []),
    ])
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the view takes the caller's props, which the higher-order components' signatures check
  const Plain = View as ComponentType<object>
  return composed(`${kind}(${nameOf(View)})`, { View: Plain, steps: [] }, step)
}

/** A composed component's name in React's tools and its chain, kept on it. */
const kept = (component: ComponentType<never>, chain: Composition): void => {
  // React's tools name the component by it.
  component.displayName = chain.name
  // The next higher-order component reads it to extend the chain, its hook to find
  // its frame.
  Object.defineProperty(component, CHAIN, { value: chain, enumerable: true })
}

/**
 * Whether `C`'s type shows a composition made it (Provides or Declared), on it, in its props
 * (which React.memo keeps), through React.memo's `type`, a `WrappedComponent` or a named
 * composer's result: true, else never, as for props typed any (a higher-order component keeping
 * no type of its component).
 */
type Composed<C> =
  IsAny<CallerProps<C>> extends true
    ? never
    : Marked<C> extends true
      ? true
      : [CallerProps<C>] extends [never]
        ? WrappedComposed<C>
        : Marked<CallerProps<C>> extends true
          ? true
          : WrappedComposed<C>

/** Whether the component a higher-order component's result wraps is composed (memo's, connect's). */
type WrappedComposed<C> = C extends { readonly type: infer Memoized }
  ? Composed<Memoized>
  : C extends { readonly WrappedComponent: infer Inner }
    ? Composed<Inner>
    : C extends (View: never) => infer Returned
      ? Marked<Returned> extends true
        ? true
        : never
      : never

/** A service's class as the scope tree looks it up: its key. */
// oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a service is a Context.Service class, its key: LayeredService names no more of it, as an intersection with Context.Key would not hold
const keyOf = (service: { readonly key: string }): Owned => service as unknown as Owned

/** Whether a provision's component includes it now: withRootProviders' includeIf, true unset. */
const includedNow = (options: ServiceOptions | RootOptions): boolean =>
  !("includeIf" in options) || options.includeIf

/** Whether a component's binding keeps each class it picks alive (keepAlive with `service`). */
const keepsClasses = (options: ServiceOptions | RootOptions): boolean =>
  !("root" in options) && "keepAlive" in options && options.keepAlive === true

/** Whether `options` keep their shared service alive now (keepAlive, as the props say). */
const keepsAlive = (options: ServiceOptions | RootOptions): boolean =>
  "keepAlive" in options && options.keepAlive

/** A service as withComponentProviders' step makes it: the service and its options. */
interface Provisioned {
  readonly service: LayeredService
  readonly options: ServiceOptions | RootOptions
}

/**
 * `service`'s layer as withModuleProviders makes it for its component's subtree: over a props
 * handle refusing its propsRef, naming it (propsRef is a requirement component providers take,
 * module and root providers do not), as one made for the app is (the scope tree's entryFor).
 */
const moduleLayerOf = (service: LayeredService): Layer.Layer<unknown> =>
  Layer.provide(
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a service's layer, whose requirements are known at run time alone: the nodes above meet them or the build fails, naming one
    service.layer as Layer.Layer<unknown>,
    Layer.succeed(
      ComponentPropsHandle,
      refusedHandle(
        `${service.key} is module-scoped (withModuleProviders): made for its component's subtree, it has no component's props to read (propsRef).`,
      ),
    ),
  )

/**
 * `service`'s layer, its component's props handed to it (propsRef, through the frame's handle);
 * what else it requires the nodes above meet, or its build fails, naming it.
 */
const layerOf = (service: LayeredService, props: PropsHandle): Layer.Layer<unknown> =>
  Layer.provide(
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a service's layer, whose requirements are known at run time alone: the nodes above meet them (the scope tree hands its build their services) or the build fails, naming one
    service.layer as Layer.Layer<unknown>,
    Layer.succeed(ComponentPropsHandle, props),
  )

/** What makes an instance, by its keys: a class's own, or a binding's tag's and class's. */
const makerKeys = (maker: object): string =>
  `${String(Reflect.get(maker, "key"))} ${String(Reflect.get(maker, "implementation") ?? "")}`

/**
 * Whether `made`, what an instance was made from, is `service`: the same class or binding, or the
 * same one an edited module made anew under Fast Refresh, whose keys are its (Fast Refresh keeps
 * state, so it keeps service instances too); a
 * binding to another class, as its component's props pick it, names another.
 */
const sameMaker = (made: object, service: object): boolean =>
  made === service || makerKeys(made) === makerKeys(service)

/**
 * `service` as its component declares it for the app (withRootProviders): under its own key, its
 * includeIf telling whether another declared shared service may depend on it (none may).
 */
const declaredOf = (
  service: LayeredService,
  options: ServiceOptions | RootOptions,
): SharedDeclared =>
  isRootBinding(service)
    ? {
        key: service.key,
        service: service.implementation,
        conditional: "includeIf" in options,
        tag: service.tag,
        config: { keepAlive: keepsAlive(options) },
      }
    : {
        key: service.key,
        service,
        conditional: "includeIf" in options,
        config: { keepAlive: keepsAlive(options) },
      }

/** Where a step keeps its join among its instances (Slot): no service's key. */
const JOIN = "withComponentProviders.join"

/** Where a step keeps the node holding its eager shared services (Slot): no service's key. */
const EAGER = "withComponentProviders.eager"

/**
 * Whether a provision is made whether or not anything reads it (`eager`), and included now: a
 * component's service unless configured otherwise (ComponentServiceOptions), a shared
 * one (withRootProviders', withModuleProviders') only when configured so.
 */
const isEager = (options: ServiceOptions | RootOptions): boolean =>
  "root" in options || isModule(options)
    ? "eager" in options && options.eager && includedNow(options)
    : Reflect.get(options, "eager") !== false

/** What a providers step does with one provision: links it to the node providing it in its join. */
interface Linked {
  readonly link: readonly [string, string]
  /** Whether it is a module-scoped service made as its step is linked (`eager`). */
  readonly eager?: boolean
}

/**
 * withComponentProviders' step: each provision's instance made once for the frame, for its
 * component's whole life (new props reach it through propsRef, never a new instance), in a node of
 * its own beside the others under the node the step entered (the frame's parent's, or the step's
 * before it), one of the members of the step's join, which the steps after it and the
 * compositions drawn in it hang under: one withComponentProviders' services read none of each
 * other (SiblingRead); one withModuleProviders' do, each built looking up from the join (Tree's
 * realize). A service its props leave out, or whose
 * includeIf is off, is unlinked from the join, provided optionally; what read it, or looked for it
 * and found none, is made again, nothing else (Tree's link). It hands the steps after it the
 * services it provides now. A tag bound to the class its component's props pick (configure's
 * `service`) is read as a facade over that class's instance (implementation.ts): when new props
 * pick another, its frame reapplies its steps with its committed props after the commit that
 * changed them (Frames' publish), and the other class's instance is swapped in behind the facade,
 * the old one let go after (or kept, keepAlive), nothing that read it made again: a dependency
 * swapped without disposal. A copy of a part
 * keeps what its frame made.
 */
const providersStep = (
  provisionsFor: (caller: object) => ReadonlyArray<Provisioned>,
  followsProps: boolean,
  joinsAlways = false,
): Step => ({
  // A function form's provisions follow its component's props (a class a prop picks, an
  // includeIf): applied again after a commit that changed them.
  followsProps,
  // The services it declares for the app, declared as its composition is placed (Frames.place),
  // with every other step's of its composition (in any order): each built only as a service of its
  // composition first reads it (scopes.ts' NodeShared).
  roots: ({ caller }) =>
    provisionsFor(caller)
      .filter(({ options }) => "root" in options)
      .map(({ service, options }) => ({
        service: declaredOf(service, options),
        included: includedNow(options),
      })),
  // Whether it makes something as its component mounts, read or not (`eager`): its frame applies
  // its steps then. Its component services are, unless every one is configured otherwise.
  eager: ({ caller }) => provisionsFor(caller).some(({ options }) => isEager(options)),
  apply: ({
    tree,
    component,
    node: entered,
    caller,
    slot,
    props,
    declared,
    excluded,
    bindings,
    steps,
    drawnIn,
  }) => {
    const provisions = provisionsFor(caller)
    // What its services' builds say of a service read from above that nothing above provides
    // (BuildOrigin's `above`): one a step above leaves out of its list for its props now, read with
    // optionalService; one a component its own pipe names off-tree provides, no story drawing it
    // above, its pipe left unclosed; else the compositions providing it.
    const above = (missing: string): string => {
      const at = tree.absentAt(entered, missing)
      if (at !== undefined)
        return `${at} leaves ${missing} out of its withComponentProviders' list for its props now: one provided for some props alone is read with optionalService in the service's make`
      const named = namedOffTreeFor(steps, drawnIn(), missing)
      const [first] = named
      return first === undefined
        ? providerSaid(missing)
        : `its pipe names ${named.join(", ")} off-tree (withOffTreeComponent), which only a story's standalone() draws above it: close the pipe with standalone(), pipe(Component, withOffTreeComponent(${first}, props), standalone()), and draw what it returns`
    }
    // What it declares for the app `eager` held now, as a read would hold it, by a node of its own
    // beside the chain, let go with its component: made regardless of whether anything needs it
    // right now.
    const eagerRoots = provisions
      .filter(({ options }) => "root" in options && isEager(options))
      .map(({ service, options }) => declaredOf(service, options).key)
    if (eagerRoots.length > 0 && !slot.shared) {
      const heldBefore = Option.filter(
        slot.made(EAGER),
        (made) => made.parent === entered && tree.alive(made.id),
      )
      const holder = Option.match(heldBefore, {
        onNone: () => {
          const id = tree.registerNode(entered, Layer.empty, {
            declared: declared(),
            excluded: excluded(),
            bindings,
            origin: { service: "eager services", component },
          })
          slot.remember(EAGER, { id, parent: entered })
          return id
        },
        onSome: (made) => {
          tree.redeclare([made.id], declared(), excluded())
          return made.id
        },
      })
      tree.holdEager(holder, eagerRoots)
    }
    // What it declares for the app is its frame's to follow (an includeIf turned, a binding moved
    // by its props, a configuration turned: Frames' followIncluded, then Tree's redeclare): none
    // is held up front, each built as a service of its composition first reads it.
    // Its component services, each a member of the step's join: beside the others
    // under the node the step entered, linked while its props list it (and its includeIf holds),
    // so a service listed or left out moves nothing after the step, which hangs under the join.
    const own = provisions.filter(({ options }) => !("root" in options))
    const joined = Option.getOrUndefined(slot.made(JOIN))
    // Services provided for the app alone (withRootProviders): no join, nothing on the chain. A
    // function form of withComponentProviders' or withModuleProviders' has its join whatever its
    // list holds: one empty for some props and not for others would otherwise move what is drawn
    // after it under a join registered as its list fills, every service after it made anew, which
    // nothing but the list's presence changed.
    if (!joinsAlways && joined === undefined && own.length === 0) {
      slot.left(entered, entered, [])
      return { node: entered, owned: [] }
    }
    const join =
      joined?.parent === entered && tree.alive(joined.id)
        ? joined.id
        : (() => {
            const id = tree.registerJoin(entered, component)
            slot.remember(JOIN, { id, parent: entered })
            return id
          })()
    // A module-scoped service (withModuleProviders) declared, a constructor called on demand
    // (a declaration makes nothing until a component service or another module provider depends
    // on it): made by this declaration, with its configuration, the first time a read resolves to
    // it, the nearest declaration of its class from the reader, not the instance available (Tree's
    // realize), a service declared beside it in this step among the readers; made once the step's
    // services are linked if `eager`, so one it reads is found beside it whatever their order. Its
    // declaration follows its component's declarations as they change.
    const moduleDeclared = (service: LayeredService, options: ModuleOptions): string => {
      const settings = {
        ...options,
        declared: declared(),
        excluded: excluded(),
        bindings,
        origin: { service: service.key, component, above },
        join,
      }
      const declaredBefore = Option.filter(
        slot.made(service.key),
        (made) => made.parent === entered && tree.alive(made.id),
      )
      const id = Option.match(declaredBefore, {
        onNone: () => {
          const declaredId = tree.declareModule(entered, service, moduleLayerOf(service), settings)
          slot.remember(service.key, { id: declaredId, parent: entered, from: service })
          return declaredId
        },
        onSome: (made) => {
          if (!slot.shared) tree.redeclareModule(made.id, moduleLayerOf(service), settings)
          return made.id
        },
      })
      return id
    }
    // Each service linked.
    const linked = own.map(({ service, options }): Linked => {
      // A class this component declares for the app too: which instance it reads would be
      // ambiguous, so it is refused outright: pick a different class for the root service.
      if (
        isModule(options) &&
        [...declared(), ...excluded()].some(
          (one) => one.key === service.key || one.service.key === service.key,
        )
      )
        throw new TypeError(bothLevels(service.key, component))
      if (isModule(options))
        return {
          link: [service.key, moduleDeclared(service, options)],
          eager: options.eager === true,
        }
      const reused = Option.filter(
        slot.made(service.key),
        (made) => made.parent === entered && tree.alive(made.id),
      )
      if (Option.isSome(reused)) {
        // Another class picked by its component's props (configure's `service`): swapped in
        // behind the facade its readers read, none of them made again (implementation.ts'
        // Switch): built in a scope of its own, or the one kept for that class (keepAlive: props
        // switch between the classes behind an abstract service without losing their state), the
        // facade pointed at it, and only then the one it pointed at let go, unless kept. A copy
        // keeps its frame's. The same
        // service an edited module made anew under Fast Refresh is no other: kept (sameMaker).
        const { from } = reused.value
        if (
          from !== undefined &&
          !sameMaker(from, service) &&
          !slot.shared &&
          isComponentBinding(service)
        ) {
          switchIn(tree, reused.value.id, service).swap(
            service.concrete,
            keepsClasses(options),
            component,
          )
          // Made from the class picked now, should its node be made again in place (a service it
          // read outright made again: a shared service over a tag its component binds to another
          // class; a presence change read optionally makes nothing again).
          tree.relayer(reused.value.id, layerOf(service, props()))
          slot.remember(service.key, { ...reused.value, from: service })
        }
        // The same service an edited module made anew: its instance kept, built from the edited
        // code from now on (an includeIf turned, a read it depends on made again).
        else if (from !== undefined && from !== service && !slot.shared) {
          tree.relayer(reused.value.id, layerOf(service, props()))
          slot.remember(service.key, { ...reused.value, from: service })
        }
        return { link: [service.key, reused.value.id] }
      }
      const id = tree.registerNode(entered, layerOf(service, props()), {
        ...options,
        declared: declared(),
        excluded: excluded(),
        bindings,
        origin: { service: service.key, component, above },
        join,
      })
      slot.remember(service.key, { id, parent: entered, from: service })
      return { link: [service.key, id] }
    })
    // A copy of a part keeps what its frame links.
    if (!slot.shared) tree.link(join, new Map(linked.map(({ link }) => link)))
    // Its eager module-scoped services made now that what is declared beside them is found.
    linked
      .filter(({ eager }) => eager === true)
      .forEach(({ link }) => {
        tree.realize(link[1])
      })
    // What its view reads with its composition's hook: its component services provided now, never a
    // shared one (a module-scoped one included).
    const keys = own
      .filter(({ options }) => !isModule(options))
      .map(({ service }) => keyOf(service))
    slot.left(
      entered,
      join,
      keys.map((key) => key.key),
    )
    return { node: join, owned: keys }
  },
})

/**
 * A configure of `hoc`'s, which records the options it is handed by service, and those options:
 * what a function form is handed (declaredBy) and configure's, standing alone.
 */
const configurer = (
  hoc: Hoc,
): {
  readonly api: ComponentProvidersApi
  readonly optionsOf: (key: string) => ServiceOptions | RootOptions
} => {
  const configured = Ref.makeUnsafe(HashMap.empty<string, ServiceOptions | RootOptions>())
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- one implementation of configure, whose generic signatures ComponentProvidersApi and RootProvidersApi type
  const api = {
    configure: (service: ServiceTag, options: ServiceOptions | RootOptions) => {
      // A component's service takes a component's options alone (ComponentProvidersApi).
      // keepAlive, a component's, with a binding alone (each class it picks kept alive).
      const shared = ["root", "keepAlive"].filter(
        (key) => Reflect.has(options, key) && (key === "root" || !Reflect.has(options, "service")),
      )
      // A module-scoped service's options are its own (ModuleServiceOptions): its life is its
      // component's, and it binds no tag.
      const notModule = ["root", "keepAlive", "includeIf", "service"].filter((key) =>
        Reflect.has(options, key),
      )
      if (hoc === "withModuleProviders" && notModule.length > 0)
        throw new TypeError(
          `withModuleProviders' configure takes eager, disposeAfter and debug: ${notModule.join(", ")} for ${service.key} is withRootProviders' or withComponentProviders'.`,
        )
      if (hoc === "withComponentProviders" && shared.length > 0)
        throw new TypeError(
          `withComponentProviders' configure takes eager, disposeAfter, debug and service, and keepAlive with service: ${shared.join(", ")} for ${service.key} is a shared service's, which goes in withRootProviders.`,
        )
      Effect.runSync(Ref.update(configured, HashMap.set(service.key, options)))
      // Bound to the class its `service` names: the concrete class implementing the
      // abstract service (or plain tag) it is configured for.
      const concrete: unknown = Reflect.get(options, "service")
      if (concrete === undefined) return service
      // Bound for the app: the shared class made or found alive, read as the tag through this
      // declaration alone (RootBound), as configure's types hold it.
      if (hoc === "withRootProviders") {
        if (!isService(concrete))
          throw new TypeError(
            `withRootProviders' configure binds ${service.key} to a service's class (Service), made for the app or found alive: its service is none.`,
          )
        if (isService(service))
          throw new TypeError(
            `withRootProviders' configure binds an abstract service (Service<X, Shape>()("X")) or a plain tag to a class: ${service.key} is a concrete service; declare it itself.`,
          )
        return rootBoundBy(service, concrete)
      }
      // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- configure's overloads type its options' service: a class implementing the abstract one
      const implementation = concrete as Implementation
      return implementedBy(service, implementation)
    },
  } as unknown as ComponentProvidersApi
  return {
    api,
    optionsOf: (key) =>
      Option.getOrElse(HashMap.get(Effect.runSync(Ref.get(configured)), key), () => ({})),
  }
}

/**
 * The services withComponentProviders' function form declares for an instance, with the options
 * configure recorded for each: the function is handed a configure of its own, which keeps them by
 * service, and, as its second argument, the instance's caller's props, so options may follow them.
 */
const declaredBy = (declare: Declaration, caller: object, hoc: Hoc): ReadonlyArray<Provisioned> => {
  const { api, optionsOf } = configurer(hoc)
  const declared = declare(api, caller)
  // A tuple of services, or one alone.
  const services = isService(declared) ? [declared] : declared
  services.forEach((service) => {
    refuseOther(hoc, service)
  })
  return services.map((service) => ({ service, options: optionsOf(service.key) }))
}

/**
 * withComponentProviders' higher-order component for `E`'s provisions: the composed component requires the
 * props their layers are made from, and carries their instances' types (Owns) after those of the
 * providers before it, and their classes (Provides) beside those of the providers before it.
 */
export type ProvidersHoc<
  E extends ReadonlyArray<LayeredService>,
  Caller extends object = object,
  T = Unprovided,
  FormProps = unknown,
  Own extends object = never,
  U = UnknownAbove,
  StepName extends string = "withComponentProviders",
> = <Props extends object>(
  // For a step that does not know what comes before it, what its providers read: shared ones
  // declared, none read refused (ViewChecked; a placed step checks its arguments). Refused, the
  // view's type is the refusal alone, which TypeScript then prints whole, where intersected with
  // the component's type it would be cut off after it.
  View: unknown extends ViewChecked<E, T, Props, StepName>
    ? ComponentType<Props & Declared<Caller> & Provides<T> & Upstream<U>> &
        Declared<Caller> &
        Provides<T> &
        Upstream<U> &
        JSXElementConstructor<Own>
    : ViewChecked<E, T, Props, StepName>,
) => FunctionComponent<
  Handed<Props> &
    FormProps &
    ProvisionPropsOf<E> &
    Declared<Caller & FormProps & ProvisionPropsOf<E>> &
    Provides<PriorProviders<T, Props> | StepProviders<E, StepName>> &
    Upstream<PriorUpstream<U, Props> | StepUpstream<E, PriorProviders<T, Props>, StepName>>
> &
  Declared<Caller & FormProps & ProvisionPropsOf<E>> &
  Provides<PriorProviders<T, Props> | StepProviders<E, StepName>> &
  Upstream<PriorUpstream<U, Props> | StepUpstream<E, PriorProviders<T, Props>, StepName>> &
  ServiceHooked<PriorProviders<T, Props> | StepProviders<E, StepName>>

/** The providers' classes shown before a step: its type's, and those its component carries. */
type PriorProviders<T, Props> =
  | Shown<T>
  | (IsAny<Props> extends true
      ? never
      : typeof PROVIDES extends keyof Props
        ? Shown<NonNullable<Props[typeof PROVIDES & keyof Props]>>
        : never)

/** What the steps before a step read from above: its type's, and what its component carries. */
type PriorUpstream<U, Props> =
  | ShownAbove<U>
  | (IsAny<Props> extends true
      ? never
      : typeof UPSTREAM extends keyof Props
        ? ShownAbove<NonNullable<Props[typeof UPSTREAM & keyof Props]>>
        : never)

/**
 * withComponentProviders' function form as its step calls it: configure, and the instance's caller's props;
 * a tuple of services, or one.
 */
type Declaration = (
  api: ComponentProvidersApi,
  props: object,
) => LayeredService | ReadonlyArray<LayeredService>

/**
 * What withComponentProviders' function form is handed second: the caller's props (declared by withProps,
 * the view's own, or its annotation).
 */
type DeclarationProps<FormProps, Caller, Own> = FormProps &
  Inert<FormPropsOf<Caller & OwnProps<Own>>>

/**
 * withComponentProviders' forms, each taking services (any Service's), their reads checked, then
 * the refusal of one argument none takes (DiagnosedForm): when no overload matches, TypeScript 7
 * prints the last one's refusal alone, which for a call of one argument is a function form's or a
 * services argument's as handed (the services form last would hide a function form's); a call of
 * several arguments takes the services form's, the last of the
 * forms that many arguments fit. TypeScript 6, the editor's, prints the last of four alone too.
 */
export interface WithComponentProviders {
  /**
   * `withComponentProviders(({ configure }, props) => [A, configure(B, { debug: props.verbose })])`: a function
   * declaring them with options, handed the caller's props; a tuple of services, or one,
   * `withComponentProviders(({ configure }, props) => configure(A, { disposeAfter: props.keep }))`.
   * One overload for both: past three, TypeScript prints only the last overload's refusal, which
   * would hide a services argument's.
   */
  <
    const D extends LayeredService | ReadonlyArray<LayeredService>,
    FormProps = unknown,
    Caller extends object = object,
    Own extends object = never,
    T = Unprovided,
    U = UnknownAbove,
  >(
    declare: (
      api: ComponentProvidersApi,
      props: DeclarationProps<FormProps, Caller, Own>,
    ) => D & ComponentDeclares<NoInfer<D>, NoInfer<T>>,
  ): ProvidersHoc<Listed<D>, Caller, T, FormProps, Own, U>
  /** `withComponentProviders([A, B])`: a tuple of services. */
  <
    const E extends ReadonlyArray<LayeredService>,
    Caller extends object = object,
    T = Unprovided,
    U = UnknownAbove,
  >(
    services: E &
      ServicesOnly<NoInfer<E>> &
      ReadsChecked<NoInfer<E>, NoInfer<T>, "withComponentProviders">,
  ): ProvidersHoc<E, Caller, T, unknown, never, U>
  /** `withComponentProviders(A, B)`: any number of services. */
  <
    const E extends ReadonlyArray<LayeredService>,
    Caller extends object = object,
    T = Unprovided,
    U = UnknownAbove,
  >(
    ...services: E &
      ServicesOnly<NoInfer<E>> &
      ReadsChecked<NoInfer<E>, NoInfer<T>, "withComponentProviders">
  ): ProvidersHoc<E, Caller, T, unknown, never, U>
  /**
   * The refusal of a call of one argument that no form above takes (DiagnosedForm): last, as
   * TypeScript 7 prints the last overload's refusal alone, so a function form's says what its
   * services read unprovided, not the services form's "not assignable to type 'readonly
   * LayeredService[]'". Never chosen for a call one of them takes.
   */
  <
    const D extends LayeredService | ReadonlyArray<LayeredService>,
    const E extends LayeredService | ReadonlyArray<LayeredService>,
    FormProps = unknown,
    Caller extends object = object,
    Own extends object = never,
    T = Unprovided,
    U = UnknownAbove,
  >(
    form: DiagnosedForm<
      ComponentProvidersApi,
      DeclarationProps<FormProps, Caller, Own>,
      D & ComponentDeclares<NoInfer<D>, NoInfer<T>>,
      E & ComponentDeclares<NoInfer<E>, NoInfer<T>>
    >,
  ): ProvidersHoc<Listed<D>, Caller, T, FormProps, Own, U>
}

/**
 * One argument as either form takes it, for the last overload's refusal alone: the function form
 * (`api` and `props` handed, `Returned` its services checked) or a service or tuple of them
 * (`Services`, checked). TypeScript reports a function against the function member, its returned
 * services' refusal, and a class or an array against the other, the services' refusal.
 */
type DiagnosedForm<Api, Props, Returned, Services> =
  ((api: Api, props: Props) => Returned) | Services

/** What a function form returns, as a tuple: its tuple, or the one service it returns. */
type Listed<D> = D extends ReadonlyArray<LayeredService> ? D : readonly [D]

/** What withComponentProviders' function form may return: services, their reads checked. */
type ComponentDeclares<D, T> =
  D extends ReadonlyArray<LayeredService>
    ? ServicesOnly<D> & ReadsChecked<D, T, "withComponentProviders">
    : ServiceOnly<D> & ReadChecked<D, T, "withComponentProviders">

/**
 * A service withComponentProviders takes: any of this package's (Service), or a tag configure
 * binds to one; else
 * the message below, which the argument is held to. A library's class with a layer of its own (a
 * plain Context.Service) is provided for the app, by withRootProviders. Its refusal also keeps a
 * function form's refusal on the member it names: a member typed so makes the last overload's
 * services argument no match for a function (DiagnosedForm).
 */
type ServiceOnly<S> = [S] extends [{ readonly [BOUND]: unknown }]
  ? unknown
  : [S] extends [abstract new (...args: never) => ServiceMark]
    ? unknown
    : `${KeyOf<S>} is no Service of this package's (Service<X>()(key, make)): withComponentProviders makes those for each instance drawn; a library's class with a layer of its own goes in withRootProviders`

/** Each of `E` as withComponentProviders takes it (ServiceOnly): a refusal lands on its member. */
type ServicesOnly<E extends ReadonlyArray<LayeredService>> = {
  readonly [K in keyof E]: ServiceOnly<E[K]>
}

/**
 * Why withRootProviders' function form is refused for lists of different shapes (it provisions
 * only what its shared services or its component's services strictly need, so a ternary of
 * different shapes is always refused): a service declared in some of the lists it
 * returns alone, named; a class picked by props is a binding's (`configure(Tag, { service: cond ?
 * A : B })`), one shape.
 */
type SameLists<D, StepName extends string = "withRootProviders"> = [OptionalOf<Listed<D>>] extends [
  never,
]
  ? unknown
  : `${Named<KeyOf<TagOf<OptionalOf<Listed<D>>>>>} is declared in some of the lists this ${StepName} returns alone: it declares what its component's services and its own shared services need, whatever the props. Declare it in every list, or pick a class by props with configure(Tag, { service: cond ? A : B })`

/** What withModuleProviders' function form may return: shared services, their reads checked. */
type ModuleDeclares<D, T> =
  D extends ReadonlyArray<LayeredService>
    ? RootReadables<D> & ReadsChecked<D, T, "withModuleProviders">
    : RootReadable<D> & ReadChecked<D, T, "withModuleProviders">

/** What withRootProviders' function form may return: services readable at the root, checked. */
type RootDeclares<D, T> =
  D extends ReadonlyArray<LayeredService>
    ? RootReadables<D> & ReadsChecked<D, T, "withRootProviders">
    : RootReadable<D> & ReadChecked<D, T, "withRootProviders">

/**
 * The services a component instantiates, declared apart from those it reads (a service may be
 * attached to a component with no reference to its instance; declaring what is instantiated
 * separately keeps the intent unambiguous), any number of services or a tuple of them:
 * `withComponentProviders(ArticlePageService)`. Each service's
 * instance is made once for each instance of the component drawn, in a node of the scope tree under
 * the one it is drawn in, the services after it under it, reading its component's committed props
 * through propsRef (the composed component requires the props they read), and reached by its view
 * (its typed hook, `X.useService`), and by
 * the services built under it, whatever an ancestor provides of the same service. Its options go through
 * configure: `withComponentProviders(({ configure }) => [ArticlePageService,
 * configure(CommentsService, { debug: true })])`.
 */
/** A service's class, as withComponentProviders is handed it: its key and its layer. */
const isService = (value: unknown): value is LayeredService =>
  (typeof value === "function" || typeof value === "object") &&
  value !== null &&
  "key" in value &&
  "layer" in value

/** withComponentProviders' function form: a function, no service's class (which carries a key). */
const isDeclaration = (value: unknown): value is Declaration =>
  typeof value === "function" && !("key" in value)

/** The services withComponentProviders' arguments name, in any of its forms, with their options. */
const provisionsOf = (
  args: ReadonlyArray<unknown>,
  hoc: Hoc,
): ((caller: object) => ReadonlyArray<Provisioned>) => {
  const [first] = args
  if (isDeclaration(first)) return (caller) => declaredBy(first, caller, hoc)
  const listed: ReadonlyArray<unknown> = Array.isArray(first) ? first : args
  const provisions = listed.map((service): Provisioned => {
    if (!isService(service))
      throw new TypeError(
        typeof service === "function" && "key" in service
          ? `${String(service.key)} has no layer of its own (an abstract service, or a plain tag): bind it to a concrete class in ${hoc}' configure, configure(${String(service.key)}, { service: Concrete }).`
          : `${hoc} takes services: Context.Service classes with a layer.`,
      )
    refuseOther(hoc, service)
    return { service, options: {} }
  })
  return () => provisions
}

/** The higher-order components declaring a component's providers. */
type Hoc = "withComponentProviders" | "withRootProviders" | "withModuleProviders"

/**
 * `service` refused by withComponentProviders unless it is one of this package's services
 * (Service) or a binding configure made, as its types refuse it (ServiceOnly), for a caller its
 * types do not reach: a library's class with a layer of its own is provided for the app.
 */
const refuseOther = (hoc: Hoc, service: LayeredService): void => {
  if (hoc === "withComponentProviders" && !isMadeService(service) && !("tag" in service))
    throw new TypeError(
      `${service.key} is no Service of this package's (Service<X>()(key, make)): withComponentProviders makes those for each instance drawn; a library's class with a layer of its own goes in withRootProviders.`,
    )
}

// What a declared shared service carries, walked down recursively at the type level and at run
// time: its providers (Service's second argument, a list), declared with it, and what
// each of those carries in turn; a binding's, its class's. Each declaration once: the same service,
// or the same binding, reached twice is one, kept alive or made eagerly if either says so
// (keepAlive and eager hold an instance, they make no other); another class for one tag,
// or another includeIf for one service, refused, naming both.

/** The entries a declared service carries: a shared service's own, a binding's class's. */
const carriedBy = (service: LayeredService): ReadonlyArray<ProvidedEntry> => {
  const holder: unknown = isRootBinding(service) ? service.implementation : service
  const providers: unknown =
    typeof holder === "function" || (typeof holder === "object" && holder !== null)
      ? Reflect.get(holder, "providers")
      : undefined
  return entriesOf(providers)
}

/**
 * A class's list as its entries: an array's, each a class with no options or configure's list (a
 * service's second argument, a gateway client's), or a list's own; none for anything else.
 */
const entriesOf = (providers: unknown): ReadonlyArray<ProvidedEntry> =>
  Array.isArray(providers)
    ? providers.flatMap((entry: unknown): ReadonlyArray<ProvidedEntry> => {
        if (isProviders(entry)) return entry[PROVIDERS]
        return isService(entry) ? [{ service: entry, options: {} }] : []
      })
    : isProviders(providers)
      ? providers[PROVIDERS]
      : []

/** What makes a declaration: its key and the class answering it (a binding's). */
const declaredClass = (service: LayeredService): string =>
  isRootBinding(service) ? service.implementation.key : service.key

/** The root options that tell two declarations of one service apart: whether it is included. */
const rootOptionsOf = (options: object): string =>
  `includeIf ${String(Reflect.get(options, "includeIf") !== false)}`

/** The options that hold an instance, which two declarations of one service add up: either's on. */
const HOLDING = ["keepAlive", "eager"] as const

/** `first`'s options with what `twice`'s hold too (HOLDING). */
const holdingBoth = (first: Provisioned, twice: Provisioned): Provisioned => ({
  ...first,
  options: {
    ...first.options,
    ...Object.fromEntries(
      HOLDING.filter((option) => Reflect.get(twice.options, option) === true).map((option) => [
        option,
        true,
      ]),
    ),
  },
})

/** `twice` refused as a second declaration of `first`'s service unless it is the same one. */
const refuseOtherDeclaration = (first: Provisioned, twice: Provisioned): void => {
  if (first.service !== twice.service)
    throw new TypeError(
      `${first.service.key} is declared twice, answered by ${declaredClass(first.service)} and by ${declaredClass(twice.service)}: a composition declares one class for it (a component's withRootProviders, or the providers a service it declares carries).`,
    )
  if (rootOptionsOf(first.options) !== rootOptionsOf(twice.options))
    throw new TypeError(
      `${first.service.key} is declared twice with other options, ${rootOptionsOf(first.options)} and ${rootOptionsOf(twice.options)}: a composition declares it with one set (a component's withRootProviders, or the providers a service it declares carries).`,
    )
}

/** `provisions` and what each carries, walked down: each once, the first's place kept. */
const withCarried = (provisions: ReadonlyArray<Provisioned>): ReadonlyArray<Provisioned> => {
  const walk = (
    pending: ReadonlyArray<Provisioned>,
    found: ReadonlyMap<string, Provisioned>,
  ): ReadonlyMap<string, Provisioned> => {
    const [next, ...rest] = pending
    if (next === undefined) return found
    const before = found.get(next.service.key)
    if (before !== undefined) {
      refuseOtherDeclaration(before, next)
      return walk(rest, new Map([...found, [next.service.key, holdingBoth(before, next)]]))
    }
    return walk(
      [...rest, ...carriedBy(next.service)],
      new Map([...found, [next.service.key, next]]),
    )
  }
  return [...walk(provisions, new Map()).values()]
}

/**
 * `services` and what each carries, walked down, each once: what a test builds an app's root
 * services from (testing's providersLayer), on demand. A binding is its tag, made of its class's
 * instance (read, so a builder on demand makes the class once), and its class. Each is
 * instrumented as the scope tree instruments what a component declares (subscribeOnRead), so a
 * read of a library's class (a gateway client, a bound tag), which no factory of ours made, asks
 * the builder for it too.
 */
export const carriedServices = (
  services: ReadonlyArray<LayeredService>,
): ReadonlyArray<LayeredService> =>
  withCarried(services.map((service) => ({ service, options: {} }))).flatMap(({ service }) => {
    if (!isRootBinding(service)) {
      subscribeOnRead(service)
      return [service]
    }
    subscribeOnRead(service.tag)
    subscribeOnRead(service.implementation)
    return [
      {
        key: service.key,
        layer: Layer.effect(
          service.tag,
          // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the binding's class, an Effect service class: yielded, its instance
          service.implementation as unknown as Effect.Effect<unknown>,
        ),
      },
      service.implementation,
    ]
  })

/**
 * configure, standing alone: a shared service with its root options, or an abstract service (or
 * plain tag) bound to the class answering it, as withRootProviders' configure takes them, made an
 * entry of a list of providers (a service's second argument, a gateway client's), a list of one
 * carrying its options:
 * `[A, configure(B, { keepAlive: true }), configure(Tag, { service: Concrete })]`.
 */
export type ConfigureEntry = <S extends ServiceTag, C = never, I extends boolean = never>(
  service: S & RootConfigurable<NoInfer<S>>,
  options: [S] extends [LayeredService]
    ? RootOptionsWith<I>
    : RootOptionsWith<I> & {
        readonly service: C & RootImplementation<NoInfer<S>, NoInfer<C>>
      },
) => Providers<
  ([S] extends [LayeredService] ? S : RootBound<S, C>) &
    ([I] extends [never] ? unknown : Conditional<KeyOf<S>>)
>

export const configure: ConfigureEntry = (service, options) => {
  const { api, optionsOf } = configurer("withRootProviders")
  // withRootProviders' own configure, its refusals and its binding (RootBound), then its options.
  const made: unknown = Reflect.apply(api.configure, undefined, [service, options])
  if (!isService(made))
    throw new TypeError(
      `configure takes a service (Service), or an abstract service or tag bound to one: ${service.key} is neither.`,
    )
  return Object.freeze({
    [PROVIDERS]: Object.freeze([{ service: made, options: optionsOf(made.key) }]),
  })
}

/**
 * withRootProviders: services made at the root by a component, `withRootProviders(A, B)` or
 * `withRootProviders([A, B])`: withComponentProviders' step with every service configured
 * `root: true`, each refused by type where its layer reads props. Its function form takes their
 * options as withComponentProviders' does: `withRootProviders(({ configure }) => [A, configure(B, {
 * keepAlive: true })])`.
 */
export interface WithRootProviders {
  /**
   * `withRootProviders(({ configure }, props) => [A, configure(B, { keepAlive: true })])`: a
   * function declaring them with their root options, handed the caller's props; a tuple, or one
   * (`withRootProviders(({ configure }) => configure(A, { keepAlive: true }))`), in one overload as
   * withComponentProviders' is.
   */
  <
    const D extends LayeredService | ReadonlyArray<LayeredService>,
    FormProps = unknown,
    Caller extends object = object,
    Own extends object = never,
    T = Unprovided,
    U = UnknownAbove,
  >(
    declare: (
      api: RootProvidersApi,
      props: DeclarationProps<FormProps, Caller, Own>,
    ) => D & RootDeclares<NoInfer<D>, NoInfer<T>> & SameLists<D>,
  ): ProvidersHoc<Listed<D>, Caller, T, FormProps, Own, U, "withRootProviders">
  <
    const E extends ReadonlyArray<LayeredService>,
    Caller extends object = object,
    T = Unprovided,
    U = UnknownAbove,
  >(
    services: E & RootReadables<E> & ReadsChecked<NoInfer<E>, NoInfer<T>, "withRootProviders">,
  ): ProvidersHoc<E, Caller, T, unknown, never, U, "withRootProviders">
  <
    const E extends ReadonlyArray<LayeredService>,
    Caller extends object = object,
    T = Unprovided,
    U = UnknownAbove,
  >(
    ...services: E & RootReadables<E> & ReadsChecked<NoInfer<E>, NoInfer<T>, "withRootProviders">
  ): ProvidersHoc<E, Caller, T, unknown, never, U, "withRootProviders">
  /** The refusal of a call of one argument no form above takes, as withComponentProviders' last. */
  <
    const D extends LayeredService | ReadonlyArray<LayeredService>,
    const E extends LayeredService | ReadonlyArray<LayeredService>,
    FormProps = unknown,
    Caller extends object = object,
    Own extends object = never,
    T = Unprovided,
    U = UnknownAbove,
  >(
    form: DiagnosedForm<
      RootProvidersApi,
      DeclarationProps<FormProps, Caller, Own>,
      D & RootDeclares<NoInfer<D>, NoInfer<T>> & SameLists<D>,
      E & RootDeclares<NoInfer<E>, NoInfer<T>>
    >,
  ): ProvidersHoc<Listed<D>, Caller, T, FormProps, Own, U, "withRootProviders">
}

// oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- one implementation for both forms, which WithRootProviders types
export const withRootProviders = ((...args: ReadonlyArray<unknown>) => {
  // withComponentProviders' provisions, every one made at the root with its options, and what each
  // carries, walked down.
  const provisions = provisionsOf(args, "withRootProviders")
  const rooted = (caller: object): ReadonlyArray<Provisioned> =>
    withCarried(provisions(caller)).map(({ service, options }) => ({
      service,
      options: { ...options, root: true },
    }))
  // withComponentProviders' step; named for React's tools as written.
  return (View: object) =>
    extended("withRootProviders", View, providersStep(rooted, isDeclaration(args[0])))
}) as WithRootProviders

/**
 * withModuleProviders: shared services (Service) scoped to the component's subtree,
 * `withModuleProviders(A, B)` or `withModuleProviders([A, B])`: ordinary Service classes, so a root
 * service can be provided at module level too, which keeps a stateful shared service's state from
 * leaking into consumers far away. Each declaration is a
 * constructor called on demand: a read resolves to the nearest declaration of its class above the
 * reader, which makes it, once, with its own configuration, living as long as its component
 * instance, so a composition below declaring it makes its own for its subtree; an instance provided
 * for the app never sees one. What it reads, and the providers it carries (its second argument), are
 * the app's, declared for the app with it, or module-scoped ones: those declared above, and those
 * declared beside it in the same withModuleProviders, each made by its own declaration as it is
 * first read, in any order, a cycle refused naming it. One composition declaring a class both
 * module-scoped and for the app is refused as ambiguous (pick a different class for the root
 * service); across components the closer wins, a component's own declaration over an ancestor's
 * instance, module-scoped or root-scoped.
 */
export interface WithModuleProviders {
  /**
   * `withModuleProviders(({ configure }, props) => [A, configure(B, { eager: true, disposeAfter:
   * 5000 })])`: a function declaring them with their options, handed the caller's props.
   */
  <
    const D extends LayeredService | ReadonlyArray<LayeredService>,
    FormProps = unknown,
    Caller extends object = object,
    Own extends object = never,
    T = Unprovided,
    U = UnknownAbove,
  >(
    declare: (
      api: ModuleProvidersApi,
      props: DeclarationProps<FormProps, Caller, Own>,
    ) => D & ModuleDeclares<NoInfer<D>, NoInfer<T>> & SameLists<D, "withModuleProviders">,
  ): ProvidersHoc<Listed<D>, Caller, T, FormProps, Own, U, "withModuleProviders">
  <
    const E extends ReadonlyArray<LayeredService>,
    Caller extends object = object,
    T = Unprovided,
    U = UnknownAbove,
  >(
    services: E & RootReadables<E> & ReadsChecked<NoInfer<E>, NoInfer<T>, "withModuleProviders">,
  ): ProvidersHoc<E, Caller, T, unknown, never, U, "withModuleProviders">
  <
    const E extends ReadonlyArray<LayeredService>,
    Caller extends object = object,
    T = Unprovided,
    U = UnknownAbove,
  >(
    ...services: E & RootReadables<E> & ReadsChecked<NoInfer<E>, NoInfer<T>, "withModuleProviders">
  ): ProvidersHoc<E, Caller, T, unknown, never, U, "withModuleProviders">
  /** The refusal of a call of one argument no form above takes, as withRootProviders' last. */
  <
    const D extends LayeredService | ReadonlyArray<LayeredService>,
    const E extends LayeredService | ReadonlyArray<LayeredService>,
    FormProps = unknown,
    Caller extends object = object,
    Own extends object = never,
    T = Unprovided,
    U = UnknownAbove,
  >(
    form: DiagnosedForm<
      ModuleProvidersApi,
      DeclarationProps<FormProps, Caller, Own>,
      D & ModuleDeclares<NoInfer<D>, NoInfer<T>> & SameLists<D, "withModuleProviders">,
      E & ModuleDeclares<NoInfer<E>, NoInfer<T>>
    >,
  ): ProvidersHoc<Listed<D>, Caller, T, FormProps, Own, U, "withModuleProviders">
}

// oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- one implementation for both forms, which WithModuleProviders types
export const withModuleProviders = ((...args: ReadonlyArray<unknown>) => {
  const provisions = provisionsOf(args, "withModuleProviders")
  // Its services module-scoped, what they carry (their providers) declared for the app.
  const scoped = (caller: object): ReadonlyArray<Provisioned> => {
    const listed = provisions(caller)
    const own = new Set(listed.map(({ service }) => service.key))
    return withCarried(listed).map(({ service, options }) =>
      own.has(service.key)
        ? { service, options: { ...options, module: true } satisfies ModuleOptions }
        : { service, options: { ...options, root: true } },
    )
  }
  return (View: object) => {
    const component = extended(
      "withModuleProviders",
      View,
      providersStep(scoped, isDeclaration(args[0]), isDeclaration(args[0])),
    )
    // Noted as a component's services are (noteProviders): what a build reading one from above that
    // nothing above declares says to draw it under (its own services only, never what they carry
    // for the app).
    noteProviders(component, provisions)
    return component
  }
}) as WithModuleProviders

// oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- one implementation for the three forms, which WithComponentProviders types
export const withComponentProviders = ((...args: ReadonlyArray<unknown>) => {
  const provisions = provisionsOf(args, "withComponentProviders")
  // Its services made for each instance, what they carry (their providers) declared for the app,
  // as withRootProviders and withModuleProviders declare it (one factory making every service, so
  // one made for each instance carries a list as any does).
  const ownAndCarried = (caller: object): ReadonlyArray<Provisioned> => {
    const own = provisions(caller)
    const keys = new Set(own.map(({ service }) => service.key))
    const carried = withCarried(own.flatMap(({ service }) => carriedBy(service))).filter(
      ({ service }) => !keys.has(service.key),
    )
    return [
      ...own,
      ...carried.map(({ service, options }) => ({ service, options: { ...options, root: true } })),
    ]
  }
  return (View: object) => {
    const component = extended(
      "withComponentProviders",
      View,
      providersStep(ownAndCarried, isDeclaration(args[0]), isDeclaration(args[0])),
    )
    noteProviders(component, provisions)
    return component
  }
}) as WithComponentProviders

// Which compositions provide each component service, as their pipes run (a registry from service
// key to view name, kept for messages alone, covering at run time what the lint rule cannot
// catch, so the message says which component to add with withOffTreeComponent): a read from above
// no component provides names the composition to draw it under, or to name off-tree in a story.
// It knows the compositions whose modules have run; one whose module nothing imported yet, it
// says so of (the lint rule standalone-covers-descendants finds those in the project's files).
// By view name, so a module run again (Fast Refresh) notes its composition once.

/** The views of the compositions providing each component service, by the service's key. */
const PROVIDED_BY = Ref.makeUnsafe(HashMap.empty<string, ReadonlyArray<string>>())

/** A composition binding a tag to a component service: the tag's key and the composition's view. */
interface BoundBy {
  readonly tag: string
  readonly view: string
}

/**
 * The tags each component service is bound to for an instance (configure's `service`), and by
 * which compositions, by the class's key (a descendant reads an ancestor's component service bound
 * to a concrete class through the abstract tag alone; one that may not be available is never read,
 * as it cannot be made again later): a class read from above that its ancestor
 * binds rather than provides is under the tag alone, so the refusal says to read the tag.
 */
const BOUND_AS = Ref.makeUnsafe(HashMap.empty<string, ReadonlyArray<BoundBy>>())

/** Whether a provision is a tag bound to a component's service for an instance (Binding). */
const isComponentBinding = (service: LayeredService): service is LayeredService & Binding =>
  "implementation" in service && typeof service.implementation === "string"

/**
 * The Switch of binding `binding`'s node `id` (implementation.ts): what points its facade at
 * another class. Its node holds it beside the tag, as its layer made them.
 */
const switchIn = (tree: Tree, id: string, binding: Binding): Switch =>
  Option.getOrThrowWith(
    tree.findFrom(id)(switchOf(binding.tag)),
    () => new Error(`${binding.key}'s binding holds no switch: its node was made by no binding.`),
  )

/**
 * The component services `component`'s step provides, noted as its view's: those its forms name
 * whatever its caller's props (a function form handed none; one that cannot be read so is left out).
 */
const noteProviders = (
  component: object,
  provisions: (caller: object) => ReadonlyArray<Provisioned>,
): void => {
  const chain = compositionOf(component)
  if (chain === undefined) return
  const view = nameOf(chain.View)
  const provided = ((): ReadonlyArray<Provisioned> => {
    try {
      return provisions({})
    } catch {
      return []
    }
  })()
  provided.forEach(({ service }) => {
    Effect.runSync(
      Ref.update(PROVIDED_BY, (noted) => {
        const views = Option.getOrElse(
          HashMap.get(noted, service.key),
          (): ReadonlyArray<string> => [],
        )
        return views.includes(view) ? noted : HashMap.set(noted, service.key, [...views, view])
      }),
    )
  })
  provided
    .map(({ service }) => service)
    .filter(isComponentBinding)
    .forEach((binding) => {
      Effect.runSync(
        Ref.update(BOUND_AS, (noted) => {
          const by = Option.getOrElse(
            HashMap.get(noted, binding.implementation),
            (): ReadonlyArray<BoundBy> => [],
          )
          return by.some((one) => one.tag === binding.key && one.view === view)
            ? noted
            : HashMap.set(noted, binding.implementation, [...by, { tag: binding.key, view }])
        }),
      )
    })
}

/** A composition as a message names it: its view's name less `View`, as views are named. */
const compositionNamed = (view: string): string =>
  /^(?<name>.+)View$/u.exec(view)?.groups?.name ?? `the composition of ${view}`

/**
 * Which composition provides the component service keyed `key`, as a message says it: the one,
 * with how to draw a story over it (withOffTreeComponent), several, or none loaded.
 */
const providerSaid = (key: string): string => {
  const views = Option.getOrElse(
    HashMap.get(Effect.runSync(Ref.get(PROVIDED_BY)), key),
    (): ReadonlyArray<string> => [],
  )
  const [only] = views
  const bound = Option.getOrElse(
    HashMap.get(Effect.runSync(Ref.get(BOUND_AS)), key),
    (): ReadonlyArray<BoundBy> => [],
  )
  if (only === undefined && bound.length > 0)
    return `${key} is no composition's service of its own: ${bound.map(({ tag, view }) => `${compositionNamed(view)} (the composition of ${view}) binds ${tag} to it`).join(", ")}, for its instance. Read ${[...new Set(bound.map(({ tag }) => tag))].join(" or ")} from above, as below it nothing else is there: the class bound to an abstract service is its component's to pick, and a component's service is never made for a component below it`
  if (only === undefined)
    return `no composition providing ${key} is loaded here (its module imported nowhere yet: the lint rule standalone-covers-descendants finds it in the project's files)`
  if (views.length === 1)
    return `${compositionNamed(only)} (the composition of ${only}) provides ${key}: draw it under that one, or, alone in a story (standalone), name it off-tree, withOffTreeComponent(${compositionNamed(only)}), in front of the components it stands above (outermost first)`
  return `${views.map((view) => `${compositionNamed(view)} (the composition of ${view})`).join(", ")} each provide ${key}: draw it under one of them, or, alone in a story (standalone), name one off-tree (withOffTreeComponent), in front of the components it stands above (outermost first)`
}

// Drawing a composition off-tree, for a story or a test: a separate pipe on top of the composed
// component names its ancestor components, one a call, the story depending on each component and
// so reaching its services' references and configuration (its options and its includeIf over its
// props) directly, rather than declaring the shared services an off-tree chain reads:
//
//   const EditorAlone = pipe(
//     ThemeEditor,
//     withOffTreeComponent(ArticlePage, { id: "p1" }),
//     standalone(),
//   )
//
// standalone (modules/testing) builds the services of each component its story names off-tree
// as that component would, from its own pipe, its view never drawn: its component services in
// nodes above the composition drawn, handed the props the story gives it (propsRef), seeing the
// shared services it declares, held with its options (keepAlive) and as its includeIf over those
// props says. What the composition and its descendants read from above is found there as under
// its ancestors in the app; a component one of those reads from above is named too, and stands
// above it. A story names them outermost first, the highest ancestor first, each standing above
// the ones named after it. A story imports the component it names, and no cycle
// follows, as nothing imports a story. The types below hold a story to naming each component its
// composition reads from above (Upstream, inferred), and each in front of the ones reading from it;
// the lint rule standalone-covers-descendants names them, which no type can, and those its
// descendants need.

/**
 * Requirements `Todo` and what they require in turn (RequirementsOf), transitively: each once, so
 * a cycle ends.
 */
type ClosureOf<Todo, Done = never> = [Todo] extends [never]
  ? Done
  : ClosureOf<Exclude<RequirementsOf<Todo>, Done | Todo>, Done | Todo>

/**
 * What `C` reads from above and what those read, transitively (instances and requirements): what
 * the components named off-tree build for it.
 */
export type UpstreamClosure<C> = ClosureOf<UpstreamOf<C>>

/** Where a composed component's props keep the components its story names off-tree: a type, no value. */
declare const OFF_TREE_COMPONENTS: unique symbol

/** The components a story names off-tree (withOffTreeComponent), in its composed component's props. */
export interface OffTreeComponents<O> {
  readonly [OFF_TREE_COMPONENTS]?: O | undefined
}

/** The components a composed component's props say its story names off-tree. */
type OffTreeComponentsOf<C> = typeof OFF_TREE_COMPONENTS extends keyof CallerProps<C>
  ? NonNullable<CallerProps<C>[typeof OFF_TREE_COMPONENTS & keyof CallerProps<C>]>
  : never

/** What each of the components `O` reads from above. */
type AboveOfEach<O> = O extends unknown ? UpstreamOf<O> : never

/**
 * What each of the components `O` provides for what is below it to read from above: its component
 * services and its module-scoped services (withModuleProviders), not those it provides for the app.
 */
type ComponentProvidesOfEach<O> = O extends unknown
  ? Exclude<ProvidesOf<O>, SharedProvided> | Extract<ProvidesOf<O>, ModuleProvided>
  : never

/**
 * The keys of what `C` and the components its story names off-tree read from above that none of
 * those components provides.
 */
type Unowned<C> = Exclude<
  KeyOf<UpstreamOf<C> | AboveOfEach<OffTreeComponentsOf<C>>>,
  KeyOf<ComponentProvidesOfEach<OffTreeComponentsOf<C>>>
>

/**
 * What a standalone drawing of `C` still lacks: a component providing what `C`, or a component its
 * story names off-tree, reads from above (withOffTreeComponent). Unknown when it lacks nothing,
 * else why, naming them. What nothing a component provides or declares makes is its root's to
 * provide, the harness drawing the app's root itself.
 */
export type OffTreeReady<C> = [Unowned<C>] extends [never]
  ? unknown
  : `${Unowned<C>}: read from above, and no component named off-tree provides it: name the one that does (withOffTreeComponent)`

/**
 * The keys of what `O`, a component a story names off-tree, reads from above that none of the
 * components named before it in `C`'s pipe provides: what it would stand above, named in front of
 * it (outermost first), or what no component named provides.
 */
type NamedTooLate<O, C> = Exclude<
  KeyOf<UpstreamOf<O>>,
  KeyOf<ComponentProvidesOfEach<OffTreeComponentsOf<C>>>
>

/**
 * Unknown when each of what `O` reads from above is provided by a component named off-tree before
 * it in `C`'s pipe; else why, naming them: withOffTreeComponent's step holds a story to naming its
 * components outermost first, the highest ancestor first, on the view pipe hands it,
 * as an unplaced providers step is (ViewChecked).
 */
type OffTreeOrdered<O, C> = [NamedTooLate<O, C>] extends [never]
  ? unknown
  : `${Named<NamedTooLate<O, C>>}: read from above by the component this withOffTreeComponent names, and no component named off-tree in front of it provides it: a story names its components outermost first, the highest ancestor first, so name the one that does in a withOffTreeComponent in front of this one`

/** The props a component named off-tree takes from its story: its caller's, as one object. */
type OffTreeProps<O> = Plain<CallerProps<O>>

/**
 * How a parent would change a component's props as time goes on, simulated in a story: a stream of
 * them from those it is given.
 */
type OffTreeChanges<O> = (props: OffTreeProps<O>) => Stream.Stream<OffTreeProps<O>, unknown>

/**
 * withOffTreeComponent's props, optional for a component requiring none, and how they change
 * (optional).
 */
type OffTreePropsArgs<O> =
  object extends OffTreeProps<O>
    ? readonly [props?: OffTreeProps<O>, changes?: OffTreeChanges<O>]
    : readonly [props: OffTreeProps<O>, changes?: OffTreeChanges<O>]

/** Unknown for a composed component; else why withOffTreeComponent refuses it. */
type OffTreeNameable<O> = [Composed<O>] extends [never]
  ? "withOffTreeComponent names a composed component (withComponentProviders): the services the story builds off-tree are its"
  : unknown

/** withOffTreeComponent's step: it makes nothing, keeping its component for the standalone harness. */
interface OffTreeStep extends Step {
  readonly offTree: {
    readonly composition: Composition
    readonly props: object
    readonly changes: ((props: object) => Stream.Stream<object, unknown>) | undefined
  }
}

/** Whether `step` is withOffTreeComponent's. */
const isOffTreeStep = (step: Step): step is OffTreeStep => Object.hasOwn(step, "offTree")

/** A step making nothing: the node it is drawn under left to the steps after it. */
const passing = ({ node, slot }: StepInput): StepOutput => {
  slot.left(node, node, [])
  return { node, owned: [] }
}

/** A composition as a message names it: its view's name less `View` (compositionNamed). */
const offTreeName = (composition: Composition): string => compositionNamed(nameOf(composition.View))

/** Marks a component a story names off-tree as the story draws it (offTreeTwin): what it stands for. */
const TWIN_OF = Symbol.for("@react-runtime/core/compose/offTreeTwin")

/** The composed component `component` stands for, if it is one a story draws off-tree (offTreeTwin). */
const twinOf = (component: object): unknown => Reflect.get(component, TWIN_OF)

/**
 * The names of the components a composition's `steps` name off-tree (withOffTreeComponent) whose
 * compositions provide `key` (as noted, PROVIDED_BY), none of which a story draws above it
 * (`drawnIn`): what its pipe would have drawn, with standalone().
 */
const namedOffTreeFor = (
  steps: ReadonlyArray<Step>,
  drawnIn: ReadonlyArray<object>,
  key: string,
): ReadonlyArray<string> => {
  const views = Option.getOrElse(
    HashMap.get(Effect.runSync(Ref.get(PROVIDED_BY)), key),
    (): ReadonlyArray<string> => [],
  )
  return steps
    .filter(isOffTreeStep)
    .filter(({ offTree }) => drawnIn.every((one) => twinOf(one) !== offTree.composition.component))
    .filter(({ offTree }) => views.includes(nameOf(offTree.composition.View)))
    .map(({ offTree }) => offTreeName(offTree.composition))
}

/** A withOffTreeComponent step's component as the harness reads it (OffTreeComponent). */
const offTreeComponentOf = ({
  composition,
  props,
  changes,
}: OffTreeStep["offTree"]): OffTreeComponent => ({
  name: composition.name,
  steps: composition.steps,
  props,
  changes,
  composition,
})

/**
 * withOffTreeComponent: a component whose services a story's standalone drawing builds off-tree,
 * as that component would, with the props it is given: `withOffTreeComponent(ArticlePage, { id:
 * "p1" })`, on top of the composed component in a story's pipe, one a component, before standalone
 * (see above). The component is a composed one, its props its caller's, typed so (optional when
 * it requires none): what goes into its withProps. `changes`, a stream made from them, changes
 * them as it gives values, as a parent drawing it again with other props would, simulating a
 * parent changing them over time with no parent added: run while the story is drawn, stopped as
 * it goes and started again from the props as they are when it comes back (StrictMode's remount),
 * as a parent's interval in an effect is. Drawn anywhere but in a story's standalone(), which
 * draws the component it names above it, it throws, saying to close the pipe with standalone().
 */
export const withOffTreeComponent =
  <O extends ComponentType<never>>(
    component: O & OffTreeNameable<O>,
    ...props: OffTreePropsArgs<O>
  ) =>
  <C extends ComponentType<never>>(
    // Refused, the view's type is the refusal alone (OffTreeOrdered), as an unplaced providers
    // step's is (ProvidersHoc).
    View: unknown extends OffTreeOrdered<O, C> ? C : OffTreeOrdered<O, C>,
  ): FunctionComponent<
    Omit<CallerProps<C>, typeof OFF_TREE_COMPONENTS> & OffTreeComponents<OffTreeComponentsOf<C> | O>
  > &
    Provides<ProvidesOf<C>> &
    Upstream<UpstreamOf<C>> => {
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the view as pipe hands it, its type the refusal alone when the order fails (OffTreeOrdered), which the types refuse before it runs
    const view = View as unknown as ComponentType<never>
    const composition = compositionOf(component)
    if (composition === undefined)
      throw new TypeError(
        `withOffTreeComponent names a composed component (withComponentProviders): ${nameOf(component)} composes no services.`,
      )
    const [given, changes] = props
    const step: OffTreeStep = {
      offTree: {
        composition,
        props: given ?? {},
        // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the stream of the props it is given, which its type takes
        changes: changes as ((props: object) => Stream.Stream<object, unknown>) | undefined,
      },
      // Refused drawn anywhere but in a story's standalone(), which draws the component it names
      // above it, rather than doing nothing, silently, with what it names not there.
      apply: (input) => {
        if (input.drawnIn().every((one) => twinOf(one) !== composition.component))
          throw new Error(
            `withOffTreeComponent(${offTreeName(composition)}) names ${offTreeName(composition)} off-tree for a story, and ${nameOf(view)} is drawn without one: only standalone() draws ${offTreeName(composition)} above it. Close the pipe with standalone(), pipe(Component, withOffTreeComponent(${offTreeName(composition)}, props), standalone()), and draw what it returns.`,
          )
        return passing(input)
      },
    }
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the composition extended by a step making nothing, which the signature types
    return extended("withOffTreeComponent", view, step) as never
  }

/** A component a story names off-tree, as the harness reads it: its pipe's steps and its props. */
export interface OffTreeComponent {
  readonly name: string
  readonly steps: ReadonlyArray<Step>
  readonly props: object
  /** How its props change as the story is drawn (withOffTreeComponent's `changes`), if they do. */
  readonly changes: ((props: object) => Stream.Stream<object, unknown>) | undefined
  /** Its composition, which the story draws in its place (offTreeTwin). */
  readonly composition: Composition
}

/**
 * What a standalone drawing of a composition reads of it (the standalone harness): the components
 * its story names off-tree (withOffTreeComponent), in the order named, outermost first, the order
 * they stand in one inside another: the order named says which stands above.
 */
export interface OffTree {
  readonly components: ReadonlyArray<OffTreeComponent>
}

/** What `component`'s composition gives a standalone drawing of it: nothing for no composition. */
export const offTreeOf = (component: unknown): OffTree => ({
  components: (compositionOf(component)?.steps ?? [])
    .filter(isOffTreeStep)
    .map(({ offTree }) => offTreeComponentOf(offTree)),
})

/** What a component a story names off-tree draws in place of its view: what the story draws inside it. */
export const OffTreeInsideContext = createContext<ReactNode>(null)
OffTreeInsideContext.displayName = "OffTreeInsideContext"

/**
 * The view of a component a story names off-tree (offTreeTwin): its steps applied as it draws, so
 * its services are made at once, as the app's ancestor's are as its descendants read them, then
 * what the story draws inside it.
 */
function OffTreeView(): ReactNode {
  const { frames } = useRoot()
  frames.node(use(NodeContext))
  return use(OffTreeInsideContext)
}

/**
 * A component a story names off-tree (withOffTreeComponent) as the story draws it: its
 * composition's steps over a view drawing what the story draws inside it (OffTreeInsideContext), a
 * composition of its own placed in the frames as the app's ancestor is, its props the stub the
 * story gives it. Its steps follow its props as any composition's do: its withProps' stream run
 * from the stub (the stub goes into withProps, and a stream on a schedule can flip the class
 * behind a shared service a component service depends on), a function form applied again, its
 * shared services' bindings, includeIf and keepAlive followed.
 */
export const offTreeTwin = ({ composition }: OffTreeComponent): ComponentType<object> => {
  const last = composition.steps.at(-1)
  if (last === undefined)
    throw new TypeError(
      `withOffTreeComponent names a composed component: ${composition.name} has no steps.`,
    )
  const twin = composed(
    `offTree(${composition.name})`,
    { View: OffTreeView, steps: composition.steps.slice(0, -1) },
    last,
    [composition.component, ...(composition.extending ?? [])],
  )
  // What it stands for, which a step of the story's own pipe finds above it (withOffTreeComponent).
  Object.defineProperty(twin, TWIN_OF, { value: composition.component })
  return twin
}

/**
 * The props a composed component's caller hands it, declared: `pipe(View, withProps<Props>(),
 * withComponentProviders(...))`, the composed component requiring them, withComponentProviders'
 * and withRootProviders' function forms handed them typed, its services reading them through
 * propsRef, and its view handed them as any composed component's is: a view taking none ignores
 * them, one taking some takes those withProps declares. A type alone, `View` as it is, unless
 * handed a mapper of them (its argument). Right before the steps, as a higher-order component
 * between would keep no declaration (composition-order).
 */
export const withProps =
  <Props extends object>(
    /**
     * What its composition takes of the props its caller hands it, synchronously (a stream of
     * them would start again with StrictMode's remount): what its steps (function forms: a
     * binding, includeIf, keepAlive), its services (propsRef) and its view are handed, made again
     * as they are: props of the same type (what a service reads of them is required of the caller,
     * as without a mapper), with what it derives filled in. Pure: run at every draw. A component
     * named off-tree in a story is handed its stub, which goes in. Without it, a type alone, `View`
     * as it is.
     */
    mapper?: (props: Props) => NoInfer<Props>,
  ) =>
  // oxlint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- a type parameter, not JSXElementConstructor<Props> itself: pipe then infers what withProps is handed from the step before it, where a parameter type of its own took the place of that step's result
  <View extends JSXElementConstructor<Props>>(
    View: View,
  ): FunctionComponent<Props & Declared<Props>> & Declared<Props> =>
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the view as it is, or its composition with withProps' step, typed by the props it is declared to take (Declared, read by the steps after it)
    (mapper === undefined
      ? View
      : extended("withProps", View, propsStep(mapper))) as unknown as FunctionComponent<
      Props & Declared<Props>
    > &
      Declared<Props>

/** withProps' step for `mapper`. */
const propsStep = <Props extends object>(mapper: (props: Props) => Props): PropsStep => ({
  apply: passing,
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the caller's props, which its type takes
  mapped: mapper as unknown as (props: object) => object,
})

/** withProps' step: it makes nothing, keeping what the composition takes of its caller's props. */
interface PropsStep extends Step {
  readonly mapped: (props: object) => object
}

/** Whether `step` is withProps'. */
const isPropsStep = (step: Step): step is PropsStep => Object.hasOwn(step, "mapped")

/** The caller's props as they are: a composition without withProps' mapper. */
const same = (props: object): object => props

/**
 * The caller's props the instance with token `token` committed, read again whenever they change;
 * and why one of its frame's instances could not be made again as a service it read was (Frames'
 * failed), thrown as it draws, so the reader's own error boundary catches it, not the provider's.
 * One subscription for both, the failure in place of the props in its snapshot, so a failure
 * recorded draws it again (per the per-render benchmark, a second subscription for the failure
 * alone costs each composed component ~6 µs a draw with the same props, ~13 µs with new ones).
 */
const useCommitted = (frames: Frames, token: string): object | undefined => {
  const frameId = frames.partFrame(token)
  const subscribe = useCallback(
    (listener: () => void) =>
      frameId === undefined ? unwatched : frames.subscribe(frameId, listener),
    [frames, frameId],
  )
  // The same read on a server and as the page hydrates (server-side rendering): nothing is
  // published there, so both read none and the view is drawn with its caller's props as drawn.
  const read = () => frames.failed(token) ?? frames.callerOf(token)
  const committed = useSyncExternalStore(subscribe, read, read)
  const failure = frames.failed(token)
  if (failure !== undefined) throw failure.error
  return committed
}

/** Nothing to stop listening to: a reader outside any frame. */
const unwatched = (): void => undefined

/**
 * The reader drawn again whenever frame `frameId`'s version changes (a caller's props published,
 * Frames.publish), whatever draws it or not (React.memo): its snapshot, the version, is what React
 * compares, and the reader reads the frame itself as it draws.
 */
const useFrame = (frames: Frames, frameId: string | undefined): void => {
  const subscribe = useCallback(
    (listener: () => void) =>
      frameId === undefined ? unwatched : frames.subscribe(frameId, listener),
    [frames, frameId],
  )
  const read = () => (frameId === undefined ? "none" : frames.version(frameId))
  // The same read on a server and as the page hydrates (useCommitted's).
  useSyncExternalStore(subscribe, read, read)
}

/** The service classes a composed component's providers declare (Provides), on it or in its props. */
export type ProvidesOf<C> = typeof PROVIDES extends keyof C
  ? NonNullable<C[typeof PROVIDES & keyof C]>
  : typeof PROVIDES extends keyof CallerProps<C>
    ? NonNullable<CallerProps<C>[typeof PROVIDES & keyof CallerProps<C>]>
    : never

/**
 * What a composed component's services read from above (Upstream, inferred), as a reader's
 * requirements are (their instance types), on it or in its props.
 */
export type UpstreamOf<C> = typeof UPSTREAM extends keyof C
  ? ShownAbove<NonNullable<C[typeof UPSTREAM & keyof C]>>
  : typeof UPSTREAM extends keyof CallerProps<C>
    ? ShownAbove<NonNullable<CallerProps<C>[typeof UPSTREAM & keyof CallerProps<C>]>>
    : never

/**
 * A composed component's own service hook, `App.useService(AppService)`: one
 * of the services `T`, its providers' classes, by its tag, its instance in an instance of the
 * component; any other service refused by type, and at run time a read outside an instance of it,
 * or below a composition drawn in it, throws. Called on every render, its argument may say which
 * (a ternary argument):
 * `X.useService(editing ? EditorService : ViewerService)` answers the instance of the one picked,
 * and `undefined` among them answers undefined, for a view reading a service under a condition
 * alone; a hook called conditionally is refused by React's rules.
 */
export interface ServiceHooked<T> {
  readonly useService: <S extends ((HookedBy<T> | OptionalIn<T>) & ServiceTag) | undefined>(
    service: S & ProvidedAlways<S, T>,
  ) => Context.Service.Shape<Exclude<S, undefined>> | (undefined extends S ? undefined : never)
}

/** The keys of the component services `T` provides whenever its composition is drawn. */
type AlwaysKeys<T> = KeyOf<Exclude<HookedBy<T>, OptionallyProvided<unknown>>>

/**
 * Why useService refuses one its composition provides for some props alone (reading it optionally
 * needs an effect closed over in an atom, which a React render cannot do): the message its
 * argument is held to.
 */
type ProvidedAlways<S, T> =
  KeyOf<S> extends AlwaysKeys<T>
    ? unknown
    : `${Named<KeyOf<S>>} is left out of withComponentProviders' list for some props: a view reads the services its composition provides always; read it in a component service of its own with optionalService(${Named<KeyOf<S>>}), closed over in an atom`

/** Where a provider's class withRootProviders declares is marked shared: a type, no value. */
declare const SHARED_PROVIDED: unique symbol

/**
 * A shared service among a composition's providers (withRootProviders'): its class, marked, so its
 * component's hook refuses it while the checks reading what a composition declares still see it.
 */
interface SharedProvided {
  readonly [SHARED_PROVIDED]: true
}

/** Where a provider's class withModuleProviders declares is marked module-scoped: a type, no value. */
declare const MODULE_PROVIDED: unique symbol

/**
 * A module-scoped service among a composition's providers (withModuleProviders' own, besides shared):
 * what a component below reads from above, and a story's off-tree component provides it.
 */
interface ModuleProvided {
  readonly [MODULE_PROVIDED]: true
}

/**
 * The providers' classes a view reads with its composition's hook: its component services, the
 * shared ones left out (a view's shared services reach it through its component's service).
 */
type HookedBy<T> = Exclude<T, SharedProvided>

/**
 * Those of `T` with a literal key: what a step records of the shared services its own carry
 * (Provides), and a step's checks read of its own declarations, by key. A library's client typed
 * with a key of type string (graphqlService's), carried, is left out, as a later step reads what
 * precedes it under NoInfer, a union it does not distribute over, where one string key would
 * swallow every literal one.
 */
type LiteralKeyed<T> = T extends unknown ? ([LiteralKeyOf<T>] extends [never] ? never : T) : never

/**
 * Those of `T` that are none of `E`: by literal key, so no two classes' types are compared whole;
 * one with no literal key (a library's client) by its type.
 */
type KeyedOtherThan<T, E> = T extends unknown
  ? [LiteralKeyOf<T>] extends [never]
    ? [T] extends [E]
      ? never
      : T
    : [LiteralKeyOf<T>] extends [LiteralKeyOf<E>]
      ? never
      : T
  : never

/** A step's providers' classes as its composition's type keeps them: a root step's marked shared. */
type StepProviders<
  E extends ReadonlyArray<LayeredService>,
  StepName extends string,
> = StepName extends "withModuleProviders"
  ? | (TagOf<E[number]> & SharedProvided & ModuleProvided)
    | (LiteralKeyed<KeyedOtherThan<Declares<E[number]>, E[number]>> & SharedProvided)
  : StepName extends "withRootProviders"
    ? (TagOf<E[number]> | LiteralKeyed<KeyedOtherThan<Declares<E[number]>, E[number]>>) &
        SharedProvided
    : | TagOf<AlwaysOf<E>>
      | OptionallyProvidedOf<OptionalOf<E>>
      // What they carry, declared for the app: of those provided always.
      | (LiteralKeyed<KeyedOtherThan<Declares<AlwaysOf<E>>, E[number]>> & SharedProvided)

/**
 * A hook reading one of the services `C`'s providers declare, by its tag: its instance in the
 * composition the hook is read in; any other service refused by type (createServiceHook).
 */
export type ServiceHook<C> = <S extends HookedBy<ProvidesOf<C>> & ServiceTag>(
  service: S,
) => Context.Service.Shape<S>

/**
 * The instance of `service` the composition the component is drawn in provides
 * (withComponentProviders, withRootProviders), the nearest's: none of an ancestor's, which only a
 * component service yields, the view having no business talking to them. With `component`, read
 * in an instance of that composition alone. Read by a view, it marks its frame read: a composed
 * component drawn below it after is a nested module.
 */
const useProvided = (
  service: ServiceTag | undefined,
  component: object | undefined,
  name: string,
): unknown => {
  const { tree, frames } = useRoot()
  const id = use(NodeContext)
  const frameId = frames.frameOf(id)
  useFrame(frames, frameId)
  const own = component === undefined ? frameId : frames.frameOf(id, component)
  if (own === undefined)
    throw new Error(
      `${name}'s services are read outside it: by a component no instance of it draws.`,
    )
  // Below a composition drawn inside it: a descendant's view reaching for its parent's services,
  // which it reads in its own service instead: useService throws in another component's view.
  if (own !== frameId) throw readByDescendant(name)
  // None asked for this render (`undefined` picked by the view's argument): read in its frame, as
  // a read is, for the same hooks every render, and answered so.
  if (service === undefined) {
    frames.read(id)
    return undefined
  }
  const span = frames.read(id)
  // Its own component services alone: a shared service, or one above, reaches the view through
  // them.
  if (span?.provided.has(service.key) !== true)
    throw new Error(
      `${service.key} is not a component service ${name} declares: a view reads its own component services alone (withComponentProviders). A shared service (withRootProviders), or one above it, is read in its component service's make (yield*), which hands the view what it needs.`,
    )
  // Among its own frame's nodes, where it is made: no walk to the root, no shared service's context
  // merged.
  return Option.getOrElse(tree.lookupWithin(span.from, span.to)(keyOf(service)), () =>
    tree.lookupFrom(span.from)(keyOf(service)),
  )
}

/**
 * Why a composition's services are refused in the view of a composition drawn inside it (its hook):
 * a descendant yields them in its own service, never reads them in its view.
 */
const readByDescendant = (name: string): Error =>
  new Error(
    `${name}'s services are read in the view of a composition drawn inside it: a descendant reads them in its own service's make (\`yield*\`, read from above) and hands its view what it needs. (A part behind a component between ${name}'s steps that does not pass its props on is a composition of its own too: read that composition's services there.)`,
  )

/**
 * A hook reading the services composition `C` provides, by their tags, typed by them, the read the
 * nearest composition's: `createServiceHook<typeof Maker>()`. Not exported from the package: a
 * composition's view alone reads its services
 * (`Maker.useService(MakerService)`) and hands the parts it draws what they need as
 * props. Kept for this package's tests, whose views several compositions draw and read the nearest.
 */
export const createServiceHook = <C extends object>(): ServiceHook<C> =>
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the instance of the service handed, its tag's shape, as ServiceHook types it
  useNearestService as ServiceHook<C>

/** The instance of `service` the nearest composition provides: createServiceHook's hook. */
const useNearestService = (service: ServiceTag): unknown =>
  useProvided(service, undefined, "A composition")

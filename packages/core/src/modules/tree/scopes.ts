// A module's atoms as an Effect service, provided down the component tree: each module's atoms
// are a Context.Service whose layer makes them, asking for its ancestors' atoms as requirements
// (`yield* ArticlePageService`). A module's view reads its atoms by its service's tag, with its
// composition's hook (modules/compose/withComponentProviders.tsx: withComponentProviders, after
// react-runtime's withRuntime): the hooks on top get the instances and hand them to the component.
//
// The tree of scopes is a table, as react-runtime's tree map and runtime registry are, so a
// lookup always reaches the scope of its own subtree, never a sibling subtree's: each instance
// drawn is a node, by an id of its own, holding its
// parent's id, a scope forked from its parent's (closing a node closes its subtree's) and the
// services its layer built over its ancestors'. A lookup walks from a node up the parents, so it
// reaches the instances its subtree hangs from and never a sibling's, and last the root's
// services. A node is let go a moment after its instance goes (its disposeAfter), so React's
// StrictMode, which draws and mounts twice in development, and a quick remount keep it, and a node
// drawn but never mounted (StrictMode's extra) is let go the same way.
//
// The tree is a service, ComponentTree, which the app's root runtime builds: one root provider
// for the whole tree, with a runtime reused downstream, below the atoms its services make. Its
// root is the layer's scope,
// closed with the runtime, and the services it was built with (the app's global layer) are under
// every node's, so a component's layer may require them too. modules/compose/ServiceRoot.tsx
// provides it to the components.
//
// Two kinds of node. A component's own service (withComponentProviders) is built
// with a memo map of its own, so one instance for each component instance, what its make needs
// found in the context the tree provides (its ancestors', then the root's). Context is how
// anything reaches a build or a lookup; a memo map only decides that a layer is built once, and
// joins the builders that share no context, the root runtime and effect-atom's registry
// (servicesOnly). A service provided with withRootProviders is one instance for the app,
// available from everywhere for reuse and cleaned up once nothing consumes it, kept in an RcMap
// of the tree's: a global service is a service whose scope is kept alive by how many rely on it,
// so its instance lives in a scope of its own, built through the root runtime's
// memo map (which the app shares with effect-atom's registry, makeAtomRoot), and every one relying
// on it is a scope that acquired it there: a component's service reading it, another shared
// service reading it (modules/tree/reads.ts), the root keeping it (keepAlive). It is built on
// demand, the first time one of them reads it (one kept alive too: nothing is built upfront),
// let go once the last of them closes, those it read after it, and built
// again when one acquires it again. A component's withRootProviders lists
// every shared service it needs, those its shared services read included, in any order (whether
// they depend on each other does not matter: another component may have built one earlier, which
// is then reused and kept alive through the RcMap): they are all declared before any is built, so
// one read by another of them is built as it is read, and a read of one no component declares
// finds none.
import {
  Cause,
  Context,
  Effect,
  Exit,
  Function,
  HashMap,
  Layer,
  MutableRef,
  Option,
  RcMap,
  Ref,
  Scheduler,
  Scope,
} from "effect"
import type { Atom } from "effect/reactivity"
import { buildError, ServiceBuildError, sharedMissing, type BuildOrigin } from "./errors.ts"
import { facadeOf, isFacade, pointerAt, type Pointer } from "./facade.ts"
import { ComponentPropsHandle, refusedHandle } from "./props.ts"
import {
  ABSENT,
  cycleError,
  holdCycleError,
  OptionalReader,
  subscribeOnRead,
  Subscriber,
} from "./reads.ts"

/**
 * An instance's options, set before it is made (modules/compose/withComponentProviders.tsx's
 * `configure`, from its props where it likes), react-runtime's RuntimeConfig's counterparts: as
 * a runtime takes options before it is created, so does an instance.
 */
export interface ServiceOptions {
  /**
   * How long the instance outlives its component, in milliseconds: DISPOSE_AFTER unset. Any length
   * (one past a timer's 2^31-1 ms waited out in steps), Infinity for the app's life; a negative
   * one or NaN refused, naming the service.
   */
  readonly disposeAfter?: number
  /** Its life logged to the console: made, mounted, unmounted, let go, with its id and parent's. */
  readonly debug?: boolean
}

/**
 * How a node is made (Tree's registerNode): its instance's options, the shared services its
 * component declares, and what its build is for, which the error of a failed one names.
 */
export interface NodeSettings extends ServiceOptions {
  /**
   * Whether it is a shared service scoped to its component's subtree (withModuleProviders):
   * reused by a composition below declaring the same service, if built alike.
   */
  readonly module?: boolean
  /** The join of the step it is one of the services of (registerJoin): its scope in the join's. */
  readonly join?: string | undefined
  /** The shared services its component includes now: what it holds. */
  readonly declared?: ReadonlyArray<Declared>
  /** The shared services its component declares and does not include now (includeIf). */
  readonly excluded?: ReadonlyArray<Declared>
  /**
   * The facades its component instance's services read the tags its withRootProviders bind
   * through (Bindings): its frame's, one object for all of them, made as first asked for (a
   * component binding none asks for none: its mount allocates nothing for them).
   */
  readonly bindings?: (() => Bindings) | undefined
  readonly origin?: BuildOrigin
}

// A tag bound in withRootProviders, read through a facade, one per declaring component over the
// variant it holds, so that component's own services follow a flip without rebuilds, while shared
// services over the tag stay matched by variant and are rebuilt: a component instance's services,
// and its module-scoped services and its eager
// holder, read a tag its withRootProviders binds through one facade (facade.ts) the component
// instance keeps, made from the first instance any of them held, and pointed at the one they hold
// now. When its props bind the tag to another class, every node of it holding the tag acquires the
// instance bound now (the one its declaration reuses, alive, else built), the facade is pointed at
// it, and only then are their holds on the one before let go (Tree's redeclare): what read the tag
// keeps its instance and its state, its atoms following the instance bound now. The one before
// lives on while anything else holds it, another component or the root for one kept alive
// (keepAlive), so a class picked again finds that one as it was left. A shared service over the tag
// reads the instance itself, never a facade, as each of its instances is one a resolution of what
// its make read (Variant): a component's hold of it is let go for the one matching now, and what
// read it made again.

/**
 * The facades a component instance reads the tags its withRootProviders bind through: one object
 * a frame (compositions.ts' StepInput.bindings), each tag's made as one of its nodes first holds
 * it.
 */
export interface Bindings {
  readonly facades: MutableRef.MutableRef<ReadonlyMap<string, BoundFacade>>
}

/** A bound tag's facade: what its readers read, how it is pointed, and the instance it points at. */
interface BoundFacade {
  readonly facade: unknown
  readonly point: (shape: unknown) => void
  /** The Variant's id of the instance it points at. */
  readonly instance: string
}

/** A component instance's Bindings, holding no facade yet. */
export const bindingsTable = (): Bindings => ({
  facades: MutableRef.make<ReadonlyMap<string, BoundFacade>>(new Map()),
})

/** A node of the scope tree: an instance drawn. */
interface ScopeNode {
  /** The node it was drawn in, ROOT for none. */
  readonly parent: string
  /** Its scope, forked from its parent's: its layer's resources, closed with its subtree's. */
  readonly scope: Scope.Closeable
  /** What its layer built. */
  readonly services: Context.Context<never>
  /** Its letting go, while it is unmounted or not yet mounted: none while it is kept. */
  readonly disposal: ReturnType<typeof setTimeout> | undefined
  /** How long it outlives its instance. */
  readonly disposeAfter: number
  /** Whether it logs its life. */
  readonly debug: boolean
  /** What it holds, named in the report of a finalizer of its failing as it is let go. */
  readonly label: string
  /** How its instance was built, to build it again in place: a component's (registerNode) alone. */
  readonly build?: NodeBuild
  /** What it links, if it is a step's join (registerJoin). */
  readonly join?: Join
  /** The join it is one of the services of (NodeSettings' join), its scope in the join's. */
  readonly member?: string
  /** What it declares, if it is a module-scoped service's declaration (declareModule). */
  readonly module?: ModuleDeclaration
  /**
   * Why it could not be made again over what it read: its reader's own read throws it
   * (Frames' failed), until it is made again whole or let go.
   */
  readonly failure?: NodeFailure | undefined
}

/**
 * A node's failure to be made again in place as a service it read was (redeclare, link), kept on
 * the node rather than thrown from the provider's commit, where the provider's error boundary
 * would catch a reader's failure, leave the readers after it on the old instance and never let go
 * of the replaced builds. One object while it stands: what a reader's snapshot compares.
 */
export interface NodeFailure {
  readonly error: Error
}

/**
 * A module-scoped service declared by a component (withModuleProviders), a constructor called on
 * demand: a declaration instantiates nothing until a component service or another module provider
 * depends on it. Its own instance, made with its configuration the first time a read resolves to
 * it, the nearest declaration of its class from the reader (that declaration's constructor and
 * configuration, not whatever instance is available), or as its component mounts when configured
 * `eager`. A declaration below overrides it for its subtree, so an instance can be overridden at
 * any level.
 */
interface ModuleDeclaration {
  /** Its class, its key what it is read by. */
  readonly service: object
  readonly key: string
  readonly layer: Layer.Layer<unknown>
  readonly settings: NodeSettings
  /** Whether it has been made: by a read resolving to it (the nearest declaration), or `eager`. */
  readonly made: boolean
}

/**
 * A step's join, for a withComponentProviders list changing with its props (`cond ? [Foo] :
 * [Foo, Bar]`, the only way a component service is optional, its provision added or removed):
 * the node a step's services are found through and what is drawn after the step hangs
 * under. Its services are its members, each a node of its own beside the others under the node the
 * step entered, linked by their keys while the step provides them; one its props leave out is
 * unlinked, and only what read it, or looked for it and found none, is made again. Nothing after
 * the step moves, as it hangs under the join. A withComponentProviders' members look services up
 * from the node the step entered, above the join, so they read none of each other (SiblingRead); a
 * withModuleProviders' from the join itself (lookupOrigin),
 * so each finds those declared beside it, made by their own declarations as first read (realize),
 * a reader's build closing before the sibling it read (closesBefore).
 */
interface Join {
  /** Its members' scopes are forked from it, first in its scope, so what hangs below closes first. */
  readonly members: Scope.Closeable
  /** Each service its step provides now, by key: the member holding it. */
  readonly links: ReadonlyMap<string, string>
  /** Every key it has linked: one not linked now its step's list leaves out for its props now. */
  readonly known: ReadonlySet<string>
}

/**
 * How a component's instance is built (registerNode), kept so it can be built again in place
 * (Tree's redeclare and link, as what it read changes). Its node's scope holds `holder` first, so
 * the nodes drawn below it, forked from the node's scope after it, close before it; each build of
 * the instance is a scope forked
 * from `holder`, after the scope holding its component's shared services, so it closes before them.
 */
interface NodeBuild extends NodeShared {
  /** The layer its instance is made from. */
  readonly layer: Layer.Layer<unknown>
  /** The component it is built for, named in what a shared service it holds says when it fails. */
  readonly component: string | undefined
  /** What its builds' scopes are forked from. */
  readonly holder: Scope.Closeable
  /** Its current instance's scope. */
  readonly current: Scope.Closeable
  /** Its current build: the reads of that build and its atoms are recorded, an earlier one's not. */
  readonly generation: string
  readonly origin: BuildOrigin | undefined
  /** Whether it is a module-scoped shared service (withModuleProviders, NodeSettings' module). */
  readonly module: boolean
}

/**
 * The shared services a node reads, created on demand, never upfront: those its component includes
 * now, each acquired the first time its build or one of its atoms reads it (built if no instance
 * its declaration reuses is alive), and held from then until the node goes or its component no
 * longer includes it as it was (Tree's redeclare). So a shared service only an absent optional
 * service reads is never built.
 */
interface NodeShared {
  /**
   * Those it has acquired, by the key its component declares each under: the node's for its life,
   * whichever of its builds or atoms read them, each held in a scope of its own.
   */
  readonly holds: MutableRef.MutableRef<ReadonlyMap<string, Hold>>
  /** What its holds' scopes are forked from: forked first, so it is let go after its builds. */
  readonly sharedHolder: Scope.Closeable
  /** Those its component includes now, but those the root runtime holds: what a read acquires. */
  readonly wanted: ReadonlyArray<Declared>
  /** What its component declares: what a shared service built for it sees of the others. */
  readonly acquiring: Acquiring
  /** The keys of the shared services its component declares and does not include now. */
  readonly excluded: ReadonlySet<string>
  /** Its component instance's facades over the tags its withRootProviders bind (Bindings). */
  readonly bindings: (() => Bindings) | undefined
}

/** A shared service a node holds: the service, the scope holding it, and what it acquired. */
interface Hold {
  readonly service: Declared
  /** The instance it holds (its Variant's id). */
  readonly instance: string
  readonly scope: Scope.Closeable
  readonly services: Context.Context<never>
}

/**
 * The instance `services` holds under `key`, unknown to the tree until read through its tag:
 * Effect's Context types its table's values `any` (mapUnsafe), which goes no further than here,
 * read as `unknown` rather than assigned from `any`.
 */
const heldIn = (services: Context.Context<never>, key: string): unknown =>
  services.mapUnsafe.get(key) as unknown

/**
 * The instance of the shared service read as `key` among `holds`: by its declaration's key, a bound
 * tag through its component instance's facade (readUnder), or by its bound class's (a binding's
 * class is read under its own key too, the instance itself).
 */
const heldUnder = (
  holds: ReadonlyMap<string, Hold>,
  key: string,
  bindings: (() => Bindings) | undefined,
): Option.Option<unknown> => {
  const hold = holds.get(key)
  if (hold !== undefined) return Option.some(readUnder(bindings, hold))
  const byClass = [...holds.values()].find((one) => one.service.service.key === key)
  return byClass === undefined
    ? Option.none()
    : Option.some(heldIn(byClass.services, byClass.service.service.key))
}

/**
 * What a node reads under the key `hold` was declared under: a bound tag's facade, its component
 * instance's (`bindings`), made the first time from this instance's shape, or pointed at it if it
 * pointed elsewhere; else the instance itself (no binding, no Bindings, or a shape a facade has
 * nothing to follow by, a plain object's alone being one, whose binding's flip makes its readers
 * again).
 */
const readUnder = (bindings: (() => Bindings) | undefined, hold: Hold): unknown => {
  const instance = heldIn(hold.services, hold.service.service.key)
  if (bindings === undefined || hold.service.tag === undefined) return instance
  const table = bindings()
  const known = MutableRef.get(table.facades).get(hold.service.key)
  if (known !== undefined) {
    if (known.instance !== hold.instance) pointedAt(table, hold, known)
    return known.facade
  }
  const { pointer, point } = pointerAt(instance)
  const facade = facadeOf(instance, pointer)
  if (!isFacade(facade)) return instance
  MutableRef.update(
    table.facades,
    (all) => new Map([...all, [hold.service.key, { facade, point, instance: hold.instance }]]),
  )
  return facade
}

/** `known`, the facade of `hold`'s tag in `bindings`, pointed at `hold`'s instance. */
const pointedAt = (bindings: Bindings, hold: Hold, known: BoundFacade): void => {
  known.point(heldIn(hold.services, hold.service.service.key))
  MutableRef.update(
    bindings.facades,
    (all) => new Map([...all, [hold.service.key, { ...known, instance: hold.instance }]]),
  )
}

/** A declaration as what it makes: its key and the class bound to it (its configuration none of it). */
const declaredAs = (one: Declared): string => `${one.key} ${one.service.key}`

/** The tree's root, above every instance: the root's services, its scope the runtime's. */
export const ROOT = "scope-tree-root"

/** How long a node outlives its instance unless configured: React's StrictMode remounts within it. */
const DISPOSE_AFTER = 1000

/**
 * An optional read the tree follows (optionalFor): its build, the reader's node and where it is
 * drawn, what it holds as it is first built, the key read, its atom's value and how it is set
 * (`presence`, an Option), and its stand-in once one is made.
 */
interface Watch {
  readonly generation: string
  readonly reader: string
  readonly parent: string
  readonly initial: NodeShared
  readonly key: string
  readonly presence: { readonly pointer: Pointer; readonly point: (value: unknown) => void }
  readonly standIn: MutableRef.MutableRef<StandIn | undefined>
}

/**
 * An optional read's stand-in: the facade, how it is pointed, the instance it points at, and
 * whether it follows at all (a shape a facade has nothing to follow by is handed as it is).
 */
interface StandIn {
  readonly facade: unknown
  readonly point: (shape: unknown) => void
  readonly instance: unknown
  readonly follows: boolean
}

/**
 * A hold a node moves to the instance its tag is bound to now, behind its component instance's
 * facade (redeclare): the node, its build and what its component declares, the hold,
 * the declaration it moves to, and the node's label.
 */
interface Swap {
  readonly id: string
  readonly build: NodeBuild
  readonly acquiring: Acquiring
  readonly hold: Hold
  readonly to: Declared
  readonly label: string
}

/** A Swap with the instance bound now acquired. */
interface Swapped extends Swap {
  readonly next: Hold
}

/**
 * What redeclare does to one node: the keys of what its component no longer includes as it did
 * (what read one is made again), the holds it lets go of, those it moves behind a facade (Swap),
 * and those it keeps.
 */
interface Plan {
  readonly id: string
  readonly build: NodeBuild
  readonly acquiring: Acquiring
  readonly keys: ReadonlySet<string>
  readonly dropped: ReadonlyArray<Hold>
  readonly swaps: ReadonlyArray<Swap>
  readonly kept: ReadonlyArray<readonly [string, Hold]>
}

/** A build a node made again left behind, and the node's label: let go after what read it. */
interface Replaced {
  readonly scope: Scope.Closeable
  readonly label: string
}

/**
 * The longest a timer waits: setTimeout takes a 32-bit signed delay, and one past it fires at once
 * (Node and browsers alike: a disposeAfter of 30 days would let a node go within 50 ms). A longer
 * letting go is waited out in steps of it.
 */
const LONGEST_TIMER = 2 ** 31 - 1

/** A service out of the services provided: what a typed hook and a step's lookup read with. */
export type Get = <I, S>(tag: Context.Key<I, S>) => S

/** What the scope tree does for the composed components and their steps. */
export interface Tree {
  /**
   * A node drawn in node `parent`: `layer` built in a scope forked from the parent's, over the
   * services of the nodes above it and the root's (what its layer requires of them; one they
   * don't hold fails the build, naming it), with `options`. Let go after its disposeAfter unless
   * its instance mounts (claimNode). Of the services provided for the app it sees those its
   * component declares (`declared`) alone, as a component must be self-sufficient (ref counted
   * or not, they are available over the layer's lifetime), each acquired the first time its build
   * or an atom of its reads it through its class (NodeShared: created on demand, never up front),
   * then held for its whole life; one another component provides is not found, naming it. A build
   * that fails, or waits on something (a build is synchronous), throws a
   * ServiceBuildError naming `origin`'s service and component, its scope closed. `settings` are
   * its instance's options, with `declared` and `origin`.
   */
  readonly registerNode: <ROut, RIn>(
    parent: string,
    layer: Layer.Layer<ROut, never, RIn>,
    settings?: NodeSettings,
  ) => string
  /**
   * The shared services the component of nodes `ids` includes now `declared` (withRootProviders'
   * includeIf: a condition on its props; and the class its props bind an abstract service to):
   * each node lets go of a hold its component no longer includes as it
   * was (left out, bound to another class) a moment later, and the nodes that read one that
   * changed, or tried to, in a build or an atom, are made again in place over what it includes now,
   * with what read them in turn, a node above before a node below, acquiring what they read anew;
   * the others keep their instances. Each instance replaced is let go DISPOSE_AFTER later, once
   * what read it reads its successor. What is newly included is acquired as it is read. A tag bound
   * before and now, read through its component instance's facade, is no such change: each node's
   * hold moves to the instance bound now behind it. What reads optionally follows
   * (optionalFor), made again for none.
   */
  readonly redeclare: (
    ids: ReadonlyArray<string>,
    declared: ReadonlyArray<Declared>,
    excluded: ReadonlyArray<Declared>,
  ) => void
  /** Node `id`'s instance mounted: it stays. */
  readonly claimNode: (id: string) => void
  /**
   * Node `id` let go now, whatever its disposeAfter: one a render React threw away made (Frames'
   * commit), regardless of its configuration. A step's service goes with
   * its join, which closes what hangs below it first, as dispose has it.
   */
  readonly disposeNode: (id: string) => void
  /** Whether node `id` is still in the tree: not let go. */
  readonly alive: (id: string) => boolean
  /**
   * Why node `id` could not be made again over what it read (NodeFailure), if it could not: the
   * same object until it is made again or let go.
   */
  readonly failureOf: (id: string) => NodeFailure | undefined
  /**
   * Whether any node of the tree has failed to be made again, ever: until one has, no reader asks
   * each of its instances (failureOf) as it draws: that ask builds its frame's list of instances,
   * at every draw of every composed component.
   */
  readonly anyFailed: () => boolean
  /**
   * Node `id`'s instance gone: let go after its disposeAfter unless it mounts again. One already
   * being let go keeps its time: a frame's entry dropped a second after its owner went releases
   * its nodes again, and restarting their countdown would let each go a second late.
   */
  readonly releaseNode: (id: string) => void
  /**
   * The lookup from node `id`: `tag`'s service in the nearest node up its parents that holds it,
   * else the root's, or an error naming it when none does.
   */
  readonly lookupFrom: (id: string) => Get
  /**
   * The lookup from node `id` as lookupFrom's, none when no node up its parents nor the root holds
   * `tag`: what a frame reads its instances with.
   */
  readonly findFrom: (id: string) => <I, S>(tag: Context.Key<I, S>) => Option.Option<S>
  /**
   * The lookup in the nodes from node `id` up its parents, the root's services left out: `tag`'s
   * service made for an instance of a component above, none when none holds it (one made for the
   * app elsewhere is not above).
   */
  readonly findAbove: (id: string) => <I, S>(tag: Context.Key<I, S>) => Option.Option<S>
  /**
   * The lookup in the nodes from node `from` up to node `to`, not that one: `tag`'s service in the
   * nearest of them that holds it, none when none does (one composition's own instances).
   */
  readonly lookupWithin: (
    from: string,
    to: string,
  ) => <I, S>(tag: Context.Key<I, S>) => Option.Option<S>
  /**
   * `service` declared for the app, by a component about to provide it: a read of it, in another
   * shared service's build or a component service's, acquires it, building it if nothing holds it.
   */
  readonly declare: (service: Declared) => void
  /**
   * A module-scoped service (withModuleProviders) declared in node `parent` by a component, one of
   * its step's join's members (NodeSettings' join): a node made nothing yet, whose first read
   * through `service` (or realize) makes it.
   */
  readonly declareModule: <ROut, RIn>(
    parent: string,
    service: { readonly key: string },
    layer: Layer.Layer<ROut, never, RIn>,
    settings: NodeSettings,
  ) => string
  /**
   * Declaration `id` made, if nothing has made it yet, by its own layer and configuration, over
   * its component's declarations for the app: what a read resolving to it does first, and an
   * `eager` one's mount.
   */
  readonly realize: (id: string) => void
  /**
   * Declaration `id`'s component's layer and settings now (its declarations, as its props pick
   * them): what it is made with if not made yet (once made, its component's redeclare follows
   * them, as for any of its services).
   */
  readonly redeclareModule: <ROut, RIn>(
    id: string,
    layer: Layer.Layer<ROut, never, RIn>,
    settings: NodeSettings,
  ) => void
  /**
   * The shared services keyed `keys` that node `id`'s component includes acquired now, as a read
   * would, those already held kept: what `eager` declares for the app (withRootProviders'
   * configure): instantiated regardless of whether anything needs it yet.
   */
  readonly holdEager: (id: string, keys: ReadonlyArray<string>) => void
  /**
   * Whether the nearest provider of key `key` above node `from` is a module-scoped service's
   * declaration (withModuleProviders), made or not.
   */
  readonly moduleDeclaredAbove: (from: string, key: string) => boolean
  /**
   * A step's join drawn in node `parent` (Join), named `label` in the tree's reports: what the
   * step's services are found through and what is drawn after it hangs under. Its services are
   * registered with it (NodeSettings' join) and linked by `link`.
   */
  readonly registerJoin: (parent: string, label: string) => string
  /**
   * The services join `id` provides now, by key (`links`, each its member's node): what read one
   * unlinked or looked for one newly linked outright is made again over what is linked now, with
   * what read it in turn; what reads one optionally follows it, made again for none;
   * a member left unlinked is let go.
   */
  readonly link: (id: string, links: ReadonlyMap<string, string>) => void
  /**
   * The step whose list leaves `key` out for its props now, by its join's label, above node `from`:
   * none when a lookup from there finds it, or no step there ever provided it.
   */
  readonly absentAt: (from: string, key: string) => string | undefined
  /**
   * The layer node `id` makes its instance from at its next build in place (an includeIf turned, a
   * read it depends on made again): its instance kept as it is. What an edit
   * under Fast Refresh hands a kept instance, so an instance made after the edit is made from the
   * edited code.
   */
  readonly relayer: (id: string, layer: Layer.Layer<unknown>) => void
}

/**
 * A service the tree provides for the app: a concrete class, its key and its layer
 * (withComponentProviders' LayeredService), found by its class. A tag bound to one in
 * withRootProviders (Declared's `tag`) is read through the declaring component alone, and what read
 * it is one instance a resolution (Variant). The binding is tied to the declaration: a tag is
 * never an injection token on its own, app-wide, which keeps it deterministic.
 */
export interface SharedService {
  readonly key: string
  readonly layer: Layer.Any
}

/**
 * A shared service as a component declares it (withRootProviders): the key its readers read, the
 * class made for it, and whether its includeIf may leave it out, which no shared service built
 * for that component may then read: withRootProviders guarantees it fulfils the dependencies of
 * every other service it declares, so one a shared service depends on may have no includeIf.
 */
export interface Declared {
  readonly key: string
  readonly service: SharedService
  readonly conditional: boolean
  /**
   * The tag it binds, when it is a binding (withRootProviders'
   * `configure(Tag, { service: Class })`,
   * declared in the same withRootProviders as the shared services over the tag, that entry
   * defining the layer created, or resolved if it exists): read under the tag's key, `service`
   * the class made for it, or found alive; the tag
   * found through this declaration alone, never among the app's services by itself.
   */
  readonly tag?: { readonly key: string }
  /**
   * How its component configures it (withRootProviders' configure: keepAlive, for now): what it
   * asks of the instance it holds, never which instance (SharedConfig). Unset, the defaults.
   */
  readonly config?: SharedConfig
}

/**
 * How a component configures a shared service it declares: what it asks of the instance it holds,
 * not part of which instance that is, so a declaration kept alive and another not share one
 * instance. keepAlive: the root holds
 * the instance from the moment a declaration so configured acquires it, new or reused, for the
 * app's life; turning it on holds the one held then, turning it off lets go of nothing.
 */
export interface SharedConfig {
  readonly keepAlive: boolean
}

/** Whether a declaration the component acquiring `service` sees keeps its class's instance alive. */
const keptBy = (service: SharedService, acquiring: Acquiring): boolean =>
  [...acquiring.visible.values()].some(
    (declared) => declared.service.key === service.key && declared.config?.keepAlive === true,
  )

/**
 * A service provided for the app, under the id its instance is kept by in the tree's RcMap: its
 * key, one entry a key. A class an edited module made anew under Fast Refresh, its key the same,
 * takes the entry over, its instances kept, as Fast Refresh keeps state: an instance made later
 * is made from
 * it, the newest code, as `service` and `layer` are its.
 */
interface Shared {
  readonly key: string
  /** The class it was declared as last: the newest, under Fast Refresh. */
  readonly service: object
  readonly layer: Layer.Layer<unknown>
  readonly id: string
  /** Every class it has been declared or read as, the first first: an older one moves it no more. */
  readonly classes: ReadonlyArray<object>
}

/** A live instance of a service provided for the app: its class's id, and what its layer built. */
interface Live {
  readonly id: string
  readonly services: Context.Context<never>
}

/** The shared services a component declares, by key: what a build for it sees of them. */
type Visible = ReadonlyMap<string, Declared>

/** A component a shared service is being acquired for: what it declares, and its name. */
interface Acquiring {
  /** The shared services it declares without includeIf: what a shared service built for it reads. */
  readonly visible: Visible
  /**
   * The keys of those it declares with includeIf, whatever the condition now: a shared service
   * built for it reading one is refused, naming the rule, rather than acquiring it and overriding
   * the condition.
   */
  readonly conditional: ReadonlySet<string>
  /** Named in the error of a build for it failing: unset, "its component". */
  readonly component: string | undefined
}

/**
 * One instance of a class provided for the app, under the id the RcMap keeps it by: what its make
 * read. A component acquiring the class reuses it only if its declaration resolves each service it
 * read, by the key it read it (a tag bound in withRootProviders, its layer, included), to the same
 * instance (matching), all the way down; else it is built anew for it. With no tag bound anywhere
 * every class has one.
 */
interface Variant {
  readonly id: string
  readonly entry: Shared
  /** Each shared service its make read, by the key read (a tag's or a class's): its instance's id. */
  readonly relied: MutableRef.MutableRef<ReadonlyMap<string, string>>
  /** Whether what it read depends on a binding, a tag read or a service that did, at any depth. */
  readonly bound: MutableRef.MutableRef<boolean>
  /**
   * The instances, by their ids, it acquired after its make, in an atom: each held for
   * its life, as `relied`'s are, so a read closing a cycle of holds is refused (holdCycle).
   */
  readonly held: MutableRef.MutableRef<ReadonlySet<string>>
}

/**
 * A shared service reading another after its make, in an atom, while the one it reads is acquired:
 * its key, and how many keys were being built as it started (what a cycle's path is read off).
 */
interface LazyRead {
  readonly key: string
  readonly depth: number
}

/** What the tree keeps of the services it provides for the app. */
interface SharedState {
  /** The entry of each key declared or read: one a key (Shared). */
  readonly classes: Ref.Ref<HashMap.HashMap<string, ReadonlyArray<Shared>>>
  /** The live instances of each key, the newest last: what lookups read. */
  readonly live: Ref.Ref<HashMap.HashMap<string, ReadonlyArray<Live>>>
  /** The keys whose instances are being built, the outermost first: what a cycle is read off. */
  readonly building: Ref.Ref<ReadonlyArray<string>>
  /**
   * Each component whose service is being acquired, the innermost last: what a shared service
   * built for it sees, and whom the error of its build failing names.
   */
  readonly acquiring: Ref.Ref<ReadonlyArray<Acquiring>>
  /** Each instance kept alive (keepAlive), by its id: its key, class and the root's scope holding it. */
  readonly kept: Ref.Ref<
    HashMap.HashMap<
      string,
      { readonly key: string; readonly service: object; readonly scope: Scope.Closeable }
    >
  >
  /** The instances of the classes provided for the app, by their ids (Variant). */
  readonly variants: Ref.Ref<HashMap.HashMap<string, Variant>>
  /**
   * The shared services reading another after their make (in an atom) while it is acquired, the
   * innermost last: one built for such a read and reading the reader in turn closes a cycle of
   * holds.
   */
  readonly lazily: Ref.Ref<ReadonlyArray<LazyRead>>
}

/** What a component declaring `declared` (included or not), named `component`, has a shared build see. */
const acquiringFor = (
  declared: ReadonlyArray<Declared>,
  component: string | undefined,
): Acquiring => {
  // A binding declares its class too, under the class's own key.
  const entries = declared.flatMap((one): ReadonlyArray<Declared> =>
    one.tag === undefined
      ? [one]
      : [one, { key: one.service.key, service: one.service, conditional: one.conditional }],
  )
  const visible: Visible = new Map(
    entries.filter((one) => !one.conditional).map((one) => [one.key, one]),
  )
  return {
    visible,
    conditional: new Set(
      entries.filter((one) => one.conditional && !visible.has(one.key)).map((one) => one.key),
    ),
    component,
  }
}

/**
 * `context` with no automatic yield: what the tree builds and closes in, as it does both
 * synchronously (Effect.runSync). Effect yields a fiber after a budget of operations (2048);
 * closing a page whose parts have services of their own, their atoms' runs bound to them, the
 * closing fiber would yield at its 2049th operation and be found unfinished ("An asynchronous
 * Effect was executed with Effect.runSync"; seen in Chromium, not in jsdom). The context a build
 * runs in reaches the finalizers it registers (Effect.addFinalizer
 * keeps it), so they cannot yield part way either.
 */
const synchronous = <R>(context: Context.Context<R>): Context.Context<R> =>
  Context.add(context, Scheduler.PreventSchedulerYield, true)

/**
 * `effect` run synchronously by the tree, no automatic yield in it (synchronous), its outcome
 * handed back. One that waits on something is interrupted where it stopped: Effect's
 * runSync leaves its fiber suspended, so a build that waited would have finished later, in the
 * background, after the tree had refused it.
 */
export const exitInTree = <A, E>(effect: Effect.Effect<A, E>): Exit.Exit<A, E> => {
  const exit = Effect.runSyncExit(
    Effect.provideService(effect, Scheduler.PreventSchedulerYield, true),
  )
  if (Exit.isFailure(exit)) {
    const error = Cause.squash(exit.cause)
    if (Cause.isAsyncFiberError(error)) error.fiber.interruptUnsafe()
  }
  return exit
}

/**
 * `scope` closed by the tree, so a finalizer that waits (closing a socket gracefully) neither
 * throws from the disposal timer under Effect.runSync nor leaves its node in the tree. Started at
 * once, no automatic yield in it, so finalizers that wait on
 * nothing have run when this returns; one that waits finishes on its own, and one that
 * fails or dies is reported on the console, naming `label`, never thrown: the others run all the
 * same.
 */
export const closeInTree = (scope: Scope.Closeable, label: string): void => {
  Effect.runFork(
    Scope.close(scope, Exit.void).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          console.error(`${label}: a finalizer failed as it was let go.`, Cause.squash(cause))
        }),
      ),
      Effect.provideService(Scheduler.PreventSchedulerYield, true),
    ),
  )
}

/**
 * A scope `outer`'s closing closes, a failing finalizer in it reported naming `label` (as
 * closeInTree reports one), the others run: what a step's service's node holds its instance in,
 * so the join closing it reports its finalizers under the service's name.
 */
const reportingIn = (outer: Scope.Scope, label: string): Scope.Closeable => {
  const inner = Scope.makeUnsafe("sequential")
  Effect.runSync(
    Scope.addFinalizer(
      outer,
      Scope.close(inner, Exit.void).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            console.error(`${label}: a finalizer failed as it was let go.`, Cause.squash(cause))
          }),
        ),
      ),
    ),
  )
  return inner
}

/**
 * A node's disposeAfter, `options`' or DISPOSE_AFTER: any length or Infinity, a negative one or
 * NaN refused, naming `label`'s service (a timer reads either as no wait at all).
 */
const disposeAfterOf = (options: ServiceOptions, label: string): number => {
  const after = options.disposeAfter ?? DISPOSE_AFTER
  if (Number.isNaN(after) || after < 0)
    throw new RangeError(
      `${label}: disposeAfter is how long the instance outlives its component, in milliseconds, 0 or more, or Infinity for the app's life; it was ${String(after)}.`,
    )
  return after
}

/**
 * Why one composition may not declare a class both module-scoped and for the app
 * (withModuleProviders, withRootProviders): ambiguous, so forbidden outright; pick a different
 * class for the root service. Across compositions the closer one wins (nodeSubscriber).
 */
export const bothLevels = (key: string, component: string): string =>
  `${key} is declared by ${component} both module-scoped (withModuleProviders) and for the app (withRootProviders): which instance its services read would be ambiguous. Pick a different class for the service provided for the app.`

/**
 * Why module-scoped services declared beside each other may not read round in a cycle (sibling
 * reads are allowed, a cycle refused naming it): `path`, the keys from one being made
 * through what each read back to it, declared by `component`.
 */
const moduleCycle = (path: ReadonlyArray<string>, component: string | undefined): string =>
  `The module-scoped services ${path.join(" -> ")}${component === undefined ? "" : `, declared by ${component} (withModuleProviders),`} are each built over the next: one of them has to be built without it. Move what both need into a service neither of them reads.`

/**
 * Why a hard read of a service a step's list leaves out now fails: `key`, read by a
 * service of `reader`'s, is left out of `provider`'s withComponentProviders' list for its props
 * now.
 */
const leftOut = (key: string, provider: string, reader = "a component"): string =>
  `${key} is left out of ${provider}'s withComponentProviders' list for its props now, and ${reader} reads it outright: one provided for some props alone is read with optionalService(${key.split("/").at(-1) ?? key}), which answers an atom of an Option that follows it as it comes and goes.`

/** What a build for `origin` is named in the tree's reports: the service and its component. */
const labelOf = (origin: BuildOrigin | undefined): string =>
  origin === undefined ? "A service" : `${origin.service} (${origin.component})`

/**
 * What a build hands the tree: the services its layer provides, without the memo map it was built
 * with, which Layer.buildWithMemoMap adds to the context it returns. The tree's
 * table holds services alone, so no memo map rides on into the builds below, their lookups or the
 * atoms their services make: a layer one of them builds itself starts from a map of its own.
 */
const servicesOnly = (context: Context.Context<never>): Context.Context<never> =>
  Context.omit(Layer.CurrentMemoMap)(context)

/**
 * Which component instance read which, so descendants learn their dependency was invalidated: a
 * component's build, and the atoms its instance makes,
 * read the services of the nodes above through a Subscriber of the tree's (modules/tree/reads.ts:
 * every Service's and bound tag's class is read through it), which hands the
 * instance the node above holds now and records the read, so a node made again tells exactly
 * which made it again in turn. Not seen, as for shared services: Effect.serviceOption, a read of
 * Effect.context(), a class no factory of ours made or bound.
 */
interface NodeReads {
  /** The nodes each node's current instance read, by its id. */
  readonly providers: MutableRef.MutableRef<HashMap.HashMap<string, ReadonlySet<string>>>
  /**
   * The services no node holds each node's current instance read or tried to (the shared services
   * its component declares, the root's, a library's), by key: what a change of what its component
   * includes makes again.
   */
  readonly others: MutableRef.MutableRef<HashMap.HashMap<string, ReadonlySet<string>>>
  /** The builds being made now, by generation: their reads count before their node is added. */
  readonly building: MutableRef.MutableRef<ReadonlySet<string>>
}

/**
 * The scope tree in `nodes`, under `rootScope` and over `rootServices` and the services provided
 * for the app (`shared`), built through `memoMap`, which instance read which in `tracked`.
 */
const treeOf = (
  rootScope: Scope.Scope,
  rootServices: Context.Context<never>,
  memoMap: Layer.MemoMap,
  nodes: MutableRef.MutableRef<HashMap.HashMap<string, ScopeNode>>,
  shared: SharedState,
  tracked: NodeReads,
): Tree => {
  /** Whether a node has kept a failure (madeAgainOrFailed): set once, never cleared. */
  const failing = MutableRef.make(false)
  /**
   * The root's services: the runtime's, over the newest live instance of each provided for the
   * app, of those `visible` names alone when it is given (a build sees the shared services its
   * component declares).
   */
  const rootNow = (visible?: Visible): Context.Context<never> =>
    visible === undefined
      ? everyLive(Ref.getUnsafe(shared.live))
      : rootOver(Ref.getUnsafe(shared.live), visible)

  /** The root's services over `live`'s newest instances, of those `visible` names when given. */
  const rootOver = (
    live: HashMap.HashMap<string, ReadonlyArray<Live>>,
    visible?: Visible,
  ): Context.Context<never> =>
    [...HashMap.entries(live)]
      .filter(([key]) => visible === undefined || visible.has(key))
      .map(([, instances]) => instances.at(-1))
      .reduceRight<Context.Context<never>>(
        (above, instance) => Context.merge(instance?.services ?? Context.empty(), above),
        rootServices,
      )

  /**
   * The root's services over every live shared instance, merged once a change of them (the
   * table is replaced at each), not at every lookup.
   */
  const everyLive = Function.memoize((live: HashMap.HashMap<string, ReadonlyArray<Live>>) =>
    rootOver(live),
  )

  /** Whether the root runtime itself holds the service keyed `key`: its own lives as the app does. */
  const rootHolds = (key: string): boolean => rootServices.mapUnsafe.has(key)

  /** The live instances of the services keyed `key`, the newest last. */
  const liveOf = (key: string): ReadonlyArray<Live> =>
    Option.getOrElse(HashMap.get(Ref.getUnsafe(shared.live), key), () => [])

  /**
   * Whether `variant` answers `service` for a component declaring as `acquiring`: an instance of
   * its class whose every read resolves, under that declaration, to the instance it read
   * (matching), at any depth; however the declaration configures it (SharedConfig).
   */
  const matches = (variant: Variant, service: SharedService, acquiring: Acquiring): boolean =>
    variant.entry.id === entryFor(service).id &&
    [...MutableRef.get(variant.relied)].every(([key, read]) => {
      const declared = acquiring.visible.get(key)
      return declared !== undefined && matching(declared.service, acquiring)?.id === read
    })

  /**
   * The instance of `service`'s class a component declaring as `acquiring` says reuses (Variant):
   * the one that matches. Two never do: one is built only where none matches.
   */
  const matching = (service: SharedService, acquiring: Acquiring): Variant | undefined =>
    [...HashMap.values(Ref.getUnsafe(shared.variants))].find((variant) =>
      matches(variant, service, acquiring),
    )

  /**
   * The root's services over the live instances of the shared services a component declares as
   * `acquiring`, each the one its declaration reuses (matching): what a shared build for it sees.
   */
  const rootFor = (acquiring: Acquiring): Context.Context<never> =>
    [...new Set([...acquiring.visible.values()].map((declared) => declared.service))]
      .map((service) => {
        const reused = matching(service, acquiring)
        return reused === undefined
          ? undefined
          : liveOf(service.key).find((one) => one.id === reused.id)
      })
      .filter((one) => one !== undefined)
      .reduceRight<Context.Context<never>>(
        (above, instance) => Context.merge(instance.services, above),
        rootServices,
      )

  /**
   * `service`'s entry among those provided for the app, kept under an id of its own the first time
   * its key is declared or read: its layer handed props refused (propsRef throws, naming it), as it
   * belongs to no component, built through the memo map, where an atoms runtime over its layer
   * finds it too. A class an edited module made anew under Fast Refresh, of the same key, takes
   * the entry over, so the instances alive stay what reads it finds and one made later is made
   * from its layer; a class it had been before moves it back no more (a hold made before the edit
   * still names the old one).
   */
  const entryFor = (service: SharedService): Shared => {
    const known = Option.getOrUndefined(
      HashMap.get(Ref.getUnsafe(shared.classes), service.key),
    )?.[0]
    if (known?.classes.includes(service) === true) return known
    const entry: Shared = {
      key: service.key,
      service,
      layer: Layer.provide(
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a service's layer, whose requirements are known at run time alone: the root's and the other shared services meet them or the build fails, naming one
        service.layer as Layer.Layer<unknown>,
        Layer.succeed(
          ComponentPropsHandle,
          refusedHandle(
            `${service.key} is provided for the app (withRootProviders): made at the root, it has no component's props to read (propsRef).`,
          ),
        ),
      ),
      id: known?.id ?? `${service.key}#0`,
      classes: [...(known?.classes ?? []), service],
    }
    Effect.runSync(Ref.update(shared.classes, (all) => HashMap.set(all, service.key, [entry])))
    return entry
  }

  /**
   * The instance of the class kept under `id`, as the RcMap builds it, in a scope of its own open
   * while anything acquires it: through the memo map, over the root's services and the shared
   * services the component it is first built for declares, each it reads through its class
   * acquired in a scope forked before it (its Subscriber, building one not built yet), so they are
   * let go after it; in the lookups while it lives.
   */
  const built = (id: string): Effect.Effect<Context.Context<never>, never, Scope.Scope> =>
    Effect.gen(function* () {
      const variant = Option.getOrThrow(HashMap.get(yield* Ref.get(shared.variants), id))
      const { entry } = variant
      const scope = yield* Effect.scope
      // Out of the instances matched as soon as it closes, built or not.
      yield* Scope.addFinalizer(scope, Ref.update(shared.variants, HashMap.remove(id)))
      const held = yield* Scope.fork(scope, "sequential")
      // The component it is built for: the shared services it declares (all it sees of them), and
      // its name, for what a shared service it reads in turn says when it fails.
      const acquiring = (yield* Ref.get(shared.acquiring)).at(-1) ?? acquiringFor([], undefined)
      // Whether its make runs now: what it reads then is what it is built over (Variant).
      const making = MutableRef.make(true)
      yield* Ref.update(shared.building, (building) => [...building, entry.key])
      const services = servicesOnly(
        // A class's first instance through the app's memo map, where an atoms runtime over its
        // layer finds it too; another (one a binding made for others) apart, as the memo map would
        // hand it the first's.
        yield* Layer.buildWithMemoMap(
          entry.layer,
          id === entry.id ? memoMap : Layer.makeMemoMapUnsafe(),
          scope,
        ).pipe(
          Effect.provideContext(
            synchronous(
              Context.add(
                rootFor(acquiring),
                Subscriber,
                subscriber(held, acquiring, entry.key, variant, making),
              ),
            ),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              MutableRef.set(making, false)
            }).pipe(
              Effect.andThen(Ref.update(shared.building, (building) => building.slice(0, -1))),
            ),
          ),
        ),
      )
      const instance: Live = { id, services }
      yield* Ref.update(shared.live, (all) =>
        HashMap.set(all, entry.key, [
          ...Option.getOrElse(HashMap.get(all, entry.key), (): ReadonlyArray<Live> => []),
          instance,
        ]),
      )
      // Added after its build's finalizers, so it runs first: out of the lookups before it closes.
      yield* Scope.addFinalizer(
        scope,
        Ref.update(shared.live, (all) =>
          Option.match(HashMap.get(all, entry.key), {
            onNone: () => all,
            onSome: (instances) => {
              const left = instances.filter((one) => one.id !== id)
              return left.length === 0
                ? HashMap.remove(all, entry.key)
                : HashMap.set(all, entry.key, left)
            },
          }),
        ),
      )
      return services
    })

  /** The services provided for the app, by their classes' ids: each kept while anything acquires it. */
  const provided = Effect.runSync(
    RcMap.make({ lookup: built, idleTimeToLive: 0 }).pipe(Scope.provide(rootScope)),
  )

  /**
   * The instance kept under `id`, of `service`, kept alive by the root too (withRootProviders'
   * keepAlive, so a component can add a service to the root that outlives its last subscriber):
   * acquired in a scope of the root's own, never closed while the app runs, as it is created
   * (acquiredLive), never before anything reads it, as nothing is built upfront. Kept for its
   * class, by its key: a class an edited module made anew (Fast Refresh) is the same, its kept
   * instance kept.
   */
  const keep = (id: string, service: SharedService): void => {
    if (HashMap.has(Ref.getUnsafe(shared.kept), id)) return
    const scope = Scope.forkUnsafe(rootScope, "sequential")
    orClosed(scope, `${service.key}, kept alive`, () => {
      const exit = exitInTree(RcMap.get(provided, id).pipe(Scope.provide(scope)))
      if (Exit.isFailure(exit))
        throw buildError({ service: service.key, component: "the root" }, true, exit.cause)
    })
    Effect.runSync(
      Ref.update(shared.kept, (all) => HashMap.set(all, id, { key: service.key, service, scope })),
    )
  }

  /**
   * The keys of the shared instances from the one `from` names to the one `to` names, both
   * included, along what each holds (what its make read, `relied`, and what its atoms acquired,
   * `held`), when `from` holds `to` at any depth; none when it does not.
   */
  const holdPath = (
    from: string,
    to: string,
    seen: ReadonlySet<string> = new Set(),
  ): ReadonlyArray<string> | undefined => {
    const variant = Option.getOrUndefined(HashMap.get(Ref.getUnsafe(shared.variants), from))
    if (variant === undefined || seen.has(from)) return undefined
    if (from === to) return [variant.entry.key]
    const next = [...MutableRef.get(variant.relied).values(), ...MutableRef.get(variant.held)]
    const after = new Set([...seen, from])
    const found = next.map((one) => holdPath(one, to, after)).find((one) => one !== undefined)
    return found === undefined ? undefined : [variant.entry.key, ...found]
  }

  /**
   * `acquire` run as the shared service keyed `reader` reads another after its make (in an atom):
   * what is built for it meanwhile and reads `reader` in turn is refused (acquiredLive).
   */
  const lazilyFor = <A>(reader: string, acquire: () => A): A => {
    const depth = Ref.getUnsafe(shared.building).length
    Effect.runSync(Ref.update(shared.lazily, (all) => [...all, { key: reader, depth }]))
    try {
      return acquire()
    } finally {
      Effect.runSync(Ref.update(shared.lazily, (all) => all.slice(0, -1)))
    }
  }

  /**
   * `service`'s instance for the app, acquired in `scope` for the component `acquiring` names:
   * built if nothing holds it (over the shared services that component declares),
   * kept until `scope` closes; one being built read again in its own build, a cycle, refused,
   * naming it. A build that fails or waits throws a ServiceBuildError naming the service and the
   * component; the caller closes `scope`, which lets go of what the build had acquired.
   */
  const acquiredLive = (service: SharedService, scope: Scope.Scope, acquiring: Acquiring): Live => {
    const stack = Ref.getUnsafe(shared.building)
    if (stack.includes(service.key)) throw cycleError(stack, service.key)
    // One reading, in an atom, what is being built for it now: its build reading the
    // reader holds it, and the reader holds what it builds, each for the other's whole life.
    const lazy = Ref.getUnsafe(shared.lazily).find((one) => one.key === service.key)
    if (lazy !== undefined)
      throw holdCycleError([lazy.key, ...stack.slice(lazy.depth), service.key])
    const entry = entryFor(service)
    // The instance its declaration reuses, else a new one: the class's first under its own id.
    const reused = matching(service, acquiring)
    const id =
      reused?.id ??
      (HashMap.has(Ref.getUnsafe(shared.variants), entry.id)
        ? `${entry.id}~${crypto.randomUUID()}`
        : entry.id)
    if (reused === undefined)
      Effect.runSync(
        Ref.update(
          shared.variants,
          HashMap.set(id, {
            id,
            entry,
            relied: MutableRef.make<ReadonlyMap<string, string>>(new Map()),
            bound: MutableRef.make(false),
            held: MutableRef.make<ReadonlySet<string>>(new Set()),
          }),
        ),
      )
    Effect.runSync(Ref.update(shared.acquiring, (all) => [...all, acquiring]))
    try {
      const exit = exitInTree(RcMap.get(provided, id).pipe(Scope.provide(scope)))
      if (Exit.isFailure(exit))
        throw buildError(
          { service: service.key, component: acquiring.component ?? "its component" },
          true,
          exit.cause,
        )
      // Acquired for a declaration keeping it alive (keepAlive), built or reused: the root holds it
      // too, from then on, so it outlives the last that read it; never before anything reads it.
      if (keptBy(service, acquiring)) keep(id, service)
      return liveOf(service.key).find((one) => one.id === id) ?? { id, services: exit.value }
    } finally {
      Effect.runSync(Ref.update(shared.acquiring, (all) => all.slice(0, -1)))
    }
  }

  /**
   * What a shared service's build reads services through (modules/tree/reads.ts' Subscriber),
   * acquiring in `scope`: a shared service its component declares (in `acquiring`'s), built if
   * nothing holds it, unless the root runtime holds it (its own lives as the app does). Anything
   * else is read from the build's context, which holds no shared service its component does not
   * declare and no component's service: a hard read of one the root does not hold either is refused
   * here, naming the reader, its component and what it read (sharedMissing: in a make as its build
   * error words it, in an atom alike, rather than a bare "Service not found"); an optional one
   * (optionalService) finds none.
   */
  const subscriber =
    (
      scope: Scope.Scope,
      acquiring: Acquiring,
      reader: string,
      variant: Variant,
      making: MutableRef.MutableRef<boolean>,
    ) =>
    (tag: object, optional?: boolean): Option.Option<unknown> => {
      const key: unknown = Reflect.get(tag, "key")
      if (typeof key === "string" && acquiring.conditional.has(key))
        throw new ServiceBuildError(
          `${reader}, provided for the app, depends on ${key}, which ${acquiring.component ?? "its component"} declares with includeIf: withRootProviders guarantees the dependencies of the shared services it declares, so one another of them depends on takes no includeIf. Declare ${key} without one.`,
        )
      const declared = typeof key === "string" ? acquiring.visible.get(key) : undefined
      if (declared === undefined && typeof key === "string" && optional !== true && !rootHolds(key))
        throw new ServiceBuildError(
          sharedMissing(
            reader,
            acquiring.component ?? "its component",
            key,
            // A class with no layer of its own is bound, not declared.
            "layer" in tag ? "declared" : "bound",
          ),
        )
      if (declared === undefined || rootHolds(declared.service.key)) return Option.none()
      // Acquired in a scope of its own under the reader's, closed if the acquisition fails: in
      // the reader's scope, which a shared service's atoms read through for its whole life, a
      // build that failed would stay RcMap's cached failure while that acquisition held it, every
      // later component declaring the service failing on it, and one that waited would stay
      // building in the background, every later acquisition refused as a cycle. Closed, the
      // acquisition lets go of the entry, which RcMap then drops, interrupting a lookup still
      // running.
      // A tag read after its make (an atom's): what a shared service is built over by its
      // component's bindings is settled as its make reads them, so another component may already
      // share it, matched on what it read then.
      const made = !MutableRef.get(making)
      if (made && declared.tag !== undefined)
        throw new ServiceBuildError(
          `${reader}, provided for the app, reads ${declared.key} after its make (in an atom): ${acquiring.component ?? "its component"} binds it (withRootProviders' configure(${declared.key}, { service: ${declared.service.key} })), and what a shared service is built over by the bindings of its component is settled as its make reads them, so another component may share it. Read ${declared.key} in its make.`,
        )
      // A read in an atom closing a cycle of holds, refused naming it: what it reads already
      // holds the reader, through its make or its atoms,
      // at any depth, so each would hold the other for its whole life, neither ever let go but
      // with the app. One being built for this read is checked as it reads (acquiredLive).
      if (made) {
        const target = matching(declared.service, acquiring)
        const path = target === undefined ? undefined : holdPath(target.id, variant.id)
        if (path !== undefined) throw holdCycleError([reader, ...path.slice(0, -1), reader])
      }
      const own = Scope.forkUnsafe(scope, "sequential")
      const instance = orClosed(own, `${declared.key}, read by ${reader}`, () => {
        const live = made
          ? lazilyFor(reader, () => acquiredLive(declared.service, own, acquiring))
          : acquiredLive(declared.service, own, acquiring)
        const read = HashMap.get(Ref.getUnsafe(shared.variants), live.id)
        const bound = Option.exists(read, (one) => MutableRef.get(one.bound))
        if (made && bound)
          throw new ServiceBuildError(
            `${reader}, provided for the app, reads ${declared.key} after its make (in an atom), and ${declared.key} depends on what ${acquiring.component ?? "its component"} binds (withRootProviders' configure(Tag, { service })): what a shared service is built over by the bindings of its component is settled as its make reads them, so another component may share it. Read ${declared.key} in its make.`,
          )
        return live
      })
      // Held for the reader's life: in its atom, an edge of the holds a later read is checked over.
      if (made) MutableRef.update(variant.held, (held) => new Set([...held, instance.id]))
      else {
        MutableRef.update(
          variant.relied,
          (relied) => new Map([...relied, [declared.key, instance.id]]),
        )
        const read = HashMap.get(Ref.getUnsafe(shared.variants), instance.id)
        if (declared.tag !== undefined || Option.exists(read, (one) => MutableRef.get(one.bound)))
          MutableRef.set(variant.bound, true)
      }
      return Option.some(heldIn(instance.services, declared.service.key))
    }

  /** The node `id`, if the tree holds it. */
  const nodeOf = (id: string): Option.Option<ScopeNode> => HashMap.get(MutableRef.get(nodes), id)

  /** The nodes from `id` up to the root, nearest first. */
  const ancestry = (id: string): ReadonlyArray<ScopeNode> =>
    Option.match(nodeOf(id), {
      onNone: () => [],
      onSome: (node) => [node, ...ancestry(node.parent)],
    })

  /**
   * Every service from `id` up, a nearer node's over a farther one's, over `below` (the root's,
   * and the shared services a build sees).
   */
  const servicesFrom = (id: string, below: Context.Context<never>): Context.Context<never> =>
    ancestry(id).reduceRight<Context.Context<never>>(
      (above, node) => Context.merge(above, node.services),
      below,
    )

  /** Node `id`'s `event` in the console, when it was configured to log. */
  const logged = (id: string, event: string): void => {
    Option.map(nodeOf(id), (node) => {
      if (node.debug) console.debug(`scope ${id} (in ${node.parent}): ${event}`)
    })
  }

  /** Whether node `key` is `id` or below it: a join's members are its, beside it as they are. */
  const inSubtree = (tree: HashMap.HashMap<string, ScopeNode>, key: string, id: string): boolean =>
    key === id ||
    Option.match(HashMap.get(tree, key), {
      onNone: () => false,
      onSome: (node) => {
        const owner = node.member ?? node.parent
        return owner !== ROOT && inSubtree(tree, owner, id)
      },
    })

  /**
   * The node `id` let go: its subtree out of the tree, then its scope closed (its subtree's with
   * it), its finalizers free to wait (closeInTree): out first, so a lookup never finds a node
   * whose services are closing, and a finalizer that fails leaves none behind.
   */
  const dispose = (id: string): void => {
    const node = nodeOf(id)
    // A step's service whose join is being let go too goes with it: its scope is in the join's,
    // which closes what hangs below the join first. Closed alone, on a timer of its own firing
    // first, it would go before the compositions drawn below that were built over it (a folder's
    // service before its subfolders'). One let go while its join stays (made in its place) goes
    // now.
    const join = Option.getOrUndefined(node)?.member
    if (join !== undefined && Option.exists(nodeOf(join), (one) => one.disposal !== undefined)) {
      scheduled(id, undefined)
      return
    }
    closed(id)
  }

  /** Node `id` and its subtree out of the tree and closed now (dispose's, past its join's wait). */
  const closed = (id: string): void => {
    const node = nodeOf(id)
    logged(id, "let go")
    const before = MutableRef.get(nodes)
    // Its subtree's lettings go stopped with it: a node below released before it went would keep
    // its timer, firing later on a node gone (a no-op) and keeping the tree reachable meanwhile,
    // however long its disposeAfter.
    ;[...HashMap.entries(before)]
      .filter(([key, one]) => one.disposal !== undefined && inSubtree(before, key, id))
      .forEach(([, one]) => {
        clearTimeout(one.disposal)
      })
    MutableRef.update(nodes, (tree) => HashMap.filter(tree, (_, key) => !inSubtree(tree, key, id)))
    MutableRef.update(tracked.providers, (all) =>
      HashMap.filter(all, (_, key) => !inSubtree(before, key, id)),
    )
    MutableRef.update(tracked.others, (all) =>
      HashMap.filter(all, (_, key) => !inSubtree(before, key, id)),
    )
    Option.map(node, ({ scope, label }) => {
      closeInTree(scope, label)
    })
  }

  /**
   * Node `id` let go after `after` milliseconds, unless scheduled otherwise first: none for
   * Infinity (it lives as long as the app), and one past a timer's longest wait waited out in
   * steps of it, each step's timer the node's disposal in turn.
   */
  const letGoAfter = (id: string, after: number): ReturnType<typeof setTimeout> | undefined =>
    after === Infinity
      ? undefined
      : setTimeout(
          () => {
            if (after > LONGEST_TIMER) scheduled(id, letGoAfter(id, after - LONGEST_TIMER))
            else dispose(id)
          },
          Math.min(after, LONGEST_TIMER),
        )

  /**
   * The timers of the builds made again that closedLater lets go, each by a token of its own:
   * cleared with the root, as what they would close closes with it.
   */
  const pending = MutableRef.make(new Map<object, ReturnType<typeof setTimeout>>())

  /**
   * `replaced` let go DISPOSE_AFTER later, in the order given, so a build closes before what it was
   * built over: a timer of its own each as it is made again, the provider's set first, would
   * close it before the old builds of its readers, whose finalizers would then run over closed
   * services (and a shared service a component no longer includes before the old builds that read
   * it). Its timer kept in `pending` until it fires, so the root's closing clears it, and no
   * module-level timer keeps a disposed tree reachable.
   */
  const closedLater = (replaced: ReadonlyArray<Replaced>): void => {
    if (replaced.length === 0) return
    const token = {}
    const timer = setTimeout(() => {
      MutableRef.update(pending, (all) => new Map([...all].filter(([one]) => one !== token)))
      replaced.forEach(({ scope, label }) => {
        closeInTree(scope, label)
      })
    }, DISPOSE_AFTER)
    MutableRef.update(pending, (all) => new Map([...all, [token, timer]]))
  }

  /**
   * Every timer the tree holds cleared, as its root closes, so neither a node's letting go nor a
   * build's closing (a long disposeAfter's in steps of LONGEST_TIMER) outlives a disposed root,
   * keeping the tree reachable until it fires. What they would have let go closes with the root's
   * scope, which every node's is forked from.
   */
  const stopped = (): void => {
    ;[...HashMap.values(MutableRef.get(nodes))].forEach((node) => {
      if (node.disposal !== undefined) clearTimeout(node.disposal)
    })
    MutableRef.update(nodes, (tree) =>
      HashMap.map(tree, (node) => ({ ...node, disposal: undefined })),
    )
    ;[...MutableRef.get(pending).values()].forEach((timer) => {
      clearTimeout(timer)
    })
    MutableRef.set(pending, new Map())
  }
  Effect.runSync(Scope.addFinalizer(rootScope, Effect.sync(stopped)))

  /** Node `id`'s letting go: `disposal` in place of the one it had. */
  const scheduled = (id: string, disposal: ScopeNode["disposal"]): void => {
    MutableRef.update(nodes, (tree) =>
      HashMap.modify(tree, id, (node) => {
        if (node.disposal !== undefined) clearTimeout(node.disposal)
        return { ...node, disposal }
      }),
    )
  }

  /** A scope for a node drawn in `parent`: forked from the parent's, closed with its subtree. */
  const scopeIn = (parent: string): Scope.Closeable =>
    Scope.forkUnsafe(
      Option.match(nodeOf(parent), {
        onNone: () => rootScope,
        onSome: (node) => node.scope,
      }),
      "sequential",
    )

  /**
   * Node `id` in the tree below `parent`, let go after `disposeAfter` (disposeAfterOf) unless
   * claimed, `label` naming it in the tree's reports.
   */
  const added = (
    id: string,
    parent: string,
    scope: Scope.Closeable,
    services: Context.Context<never>,
    options: ServiceOptions,
    label: string,
    {
      build,
      ...joined
    }: {
      readonly build?: NodeBuild
      readonly join?: Join
      readonly member?: string
      readonly module?: ModuleDeclaration
    } = {},
  ): void => {
    const disposeAfter = disposeAfterOf(options, label)
    MutableRef.update(nodes, (tree) =>
      HashMap.set(tree, id, {
        parent,
        scope,
        services,
        disposal: letGoAfter(id, disposeAfter),
        disposeAfter,
        debug: options.debug ?? false,
        label,
        ...(build !== undefined && { build }),
        ...joined,
      }),
    )
    logged(id, "made")
  }

  /**
   * `make`'s outcome, `scope` closed when it throws (a build that failed or waited, a shared
   * service it reads that did): what the build had acquired let go, none of it left open.
   */
  const orClosed = <A>(scope: Scope.Closeable, label: string, make: () => A): A => {
    try {
      return make()
    } catch (error) {
      closeInTree(scope, label)
      throw error
    }
  }

  /** The nodes from `id` up to the root, nearest first, by their ids. */
  const ancestorIds = (id: string): ReadonlyArray<string> =>
    Option.match(nodeOf(id), {
      onNone: () => [],
      onSome: (node) => [id, ...ancestorIds(node.parent)],
    })

  /** How deep node `id` sits: its ancestors, itself counted. */
  const depthOf = (id: string): number => ancestorIds(id).length

  /**
   * Where node `node`'s builds look services up from: a module-scoped service's
   * (withModuleProviders) its step's join, whose links find the services declared beside it, then
   * what is above (sibling reads); any other's the node it was drawn in, above its step's join, so
   * the services of one withComponentProviders read none of each other.
   */
  const lookupOrigin = (node: ScopeNode): string =>
    node.module === undefined || node.member === undefined ? node.parent : node.member

  /**
   * How many of its own join's module-scoped members node `id` was built over, one over another:
   * what orders siblings made again (madeAgainInOrder), equally deep, so each is made after what it
   * read. None for any other node; a cycle is refused as it is made (realize), and one walked here
   * all the same ends where it began.
   */
  const siblingDepth = (id: string, seen: ReadonlySet<string> = new Set()): number => {
    const node = Option.getOrUndefined(nodeOf(id))
    if (node?.module === undefined || node.member === undefined) return 0
    const { member } = node
    const read = [
      ...Option.getOrElse(
        HashMap.get(MutableRef.get(tracked.providers), id),
        (): ReadonlySet<string> => new Set(),
      ),
    ].filter(
      (provider) =>
        provider !== id &&
        !seen.has(provider) &&
        Option.exists(nodeOf(provider), (one) => one.member === member && one.module !== undefined),
    )
    return read.length === 0
      ? 0
      : 1 + Math.max(...read.map((provider) => siblingDepth(provider, new Set([...seen, id]))))
  }

  /**
   * The nearest node from `from` up in `tree` holding the service keyed `key`: its id and the
   * instance (one read of the table a lookup: a read through a Subscriber is any atom's). A step's
   * join holds what it links: the member's id and instance, a key it does not link now passed by.
   */
  const providerIn = (
    tree: HashMap.HashMap<string, ScopeNode>,
    from: string,
    key: string,
  ): { readonly id: string; readonly instance: unknown } | undefined =>
    Option.match(HashMap.get(tree, from), {
      onNone: () => undefined,
      onSome: (node) => {
        if (node.join === undefined)
          return node.services.mapUnsafe.has(key)
            ? { id: from, instance: heldIn(node.services, key) }
            : providerIn(tree, node.parent, key)
        const member = node.join.links.get(key)
        const held =
          member === undefined ? undefined : Option.getOrUndefined(HashMap.get(tree, member))
        return member === undefined || held === undefined
          ? providerIn(tree, node.parent, key)
          : { id: member, instance: heldIn(held.services, key) }
      },
    })

  /**
   * The step whose list leaves the service keyed `key` out for its props now, above node `from`,
   * by its join's label: the nearest join from `from` up that linked it once and does not now,
   * before a node providing it.
   */
  const absentIn = (
    tree: HashMap.HashMap<string, ScopeNode>,
    from: string,
    key: string,
  ): string | undefined =>
    Option.match(HashMap.get(tree, from), {
      onNone: () => undefined,
      onSome: (node) => {
        const provides =
          node.join === undefined ? node.services.mapUnsafe.has(key) : node.join.links.has(key)
        if (provides) return
        if (node.join?.known.has(key) === true) return node.label
        return absentIn(tree, node.parent, key)
      },
    })

  /** `key` added to `reader`'s set in `table`, unless it is in it already. */
  const noted = (
    table: MutableRef.MutableRef<HashMap.HashMap<string, ReadonlySet<string>>>,
    reader: string,
    key: string,
  ): void => {
    const known = HashMap.get(MutableRef.get(table), reader)
    if (Option.exists(known, (keys) => keys.has(key))) return
    MutableRef.update(table, (all) =>
      HashMap.set(
        all,
        reader,
        new Set([
          ...Option.getOrElse(HashMap.get(all, reader), (): ReadonlySet<string> => new Set()),
          key,
        ]),
      ),
    )
  }

  /** Node `reader`'s reads forgotten: its instance is made again, or failed to be. */
  const forgotten = (reader: string): void => {
    MutableRef.update(tracked.providers, (all) => HashMap.remove(all, reader))
    MutableRef.update(tracked.others, (all) => HashMap.remove(all, reader))
  }

  /**
   * What a component's node finds under `key` now, drawn in `parent` and holding as `own` says: a
   * node above's instance (a step's member it links, a module-scoped declaration made as a read
   * first resolves to it), a shared service its component includes (held, else acquired now:
   * NodeShared, built if no instance its declaration reuses is alive), one its component declares
   * and does not include now (includeIf), or nothing the tree holds (read from the build's
   * context: the root's).
   */
  /** What a component's node finds under a key now (lookupFor). */
  type Lookup =
    | { readonly kind: "provider"; readonly id: string; readonly instance: unknown }
    | { readonly kind: "shared"; readonly instance: unknown }
    | { readonly kind: "excluded" }
    | { readonly kind: "none" }

  const lookupFor = (parent: string, own: NodeShared, key: string): Lookup => {
    const tree = MutableRef.get(nodes)
    const found = providerIn(tree, parent, key)
    // A class an ancestor provides module-scoped (withModuleProviders) and this component
    // declares for the app (withRootProviders): its own declaration is the closer, and wins (a
    // service yielding itself points at what an ancestor instantiated, module-scoped or for the
    // app, and the closer one always wins). One composition declaring a class both ways
    // is refused as it is placed (withModuleProviders' step: bothLevels).
    const provider =
      found !== undefined &&
      Option.exists(
        HashMap.get(tree, found.id),
        (one) => one.module !== undefined || one.build?.module === true,
      ) &&
      own.wanted.some((one) => one.key === key)
        ? undefined
        : found
    if (provider !== undefined) {
      // The nearest declaration of a module-scoped service made as a read first resolves to it,
      // by its own constructor and configuration.
      if (Option.exists(nodeOf(provider.id), (one) => one.module?.made === false)) {
        realize(provider.id)
        return {
          kind: "provider",
          id: provider.id,
          instance: Option.match(nodeOf(provider.id), {
            onNone: () => undefined,
            onSome: (node) => heldIn(node.services, key),
          }),
        }
      }
      return { kind: "provider", ...provider }
    }
    const held = heldUnder(MutableRef.get(own.holds), key, own.bindings)
    if (Option.isSome(held)) return { kind: "shared", instance: held.value }
    const wanted = own.wanted.find(
      (one) => one.key === key || (one.tag !== undefined && one.service.key === key),
    )
    if (wanted !== undefined) {
      const hold = holdOf(wanted, own.sharedHolder, own.acquiring)
      MutableRef.update(own.holds, (all) => new Map([...all, [wanted.key, hold]]))
      // A bound tag read through its facade, made as it is first held (a read by its class reads
      // the instance itself, and makes it too, so the tag's flip points it).
      const read = readUnder(own.bindings, hold)
      return {
        kind: "shared",
        instance: key === wanted.key ? read : heldIn(hold.services, wanted.service.key),
      }
    }
    return own.excluded.has(key) ? { kind: "excluded" } : { kind: "none" }
  }

  /**
   * What a component's build reads services through (reads.ts' Subscriber), its node `reader`'s,
   * drawn in `parent`, build `generation`. A service a node above holds is that node's instance now
   * (not the one the build's context was made with, which a node made again since replaced); one
   * its component includes now, the instance it holds, acquired as it is first read; one its
   * component declares and does not include now (includeIf), refused, naming it; anything else is
   * read from the build's context (lookupFor). Each read is recorded while `generation` is the
   * node's current build (an instance replaced runs on a moment, its reads no longer its node's),
   * the build in `scope`; a module-scoped service's first read of one declared beside it orders
   * their closing (closesBefore).
   */
  const nodeSubscriber =
    (
      reader: string,
      parent: string,
      generation: string,
      initial: NodeShared,
      component: string | undefined,
      scope: Scope.Closeable,
    ) =>
    (tag: object, optional = false): Option.Option<unknown> => {
      const key: unknown = Reflect.get(tag, "key")
      if (typeof key !== "string") return Option.none()
      const node = Option.getOrUndefined(nodeOf(reader))
      const current =
        node?.build?.generation === generation || MutableRef.get(tracked.building).has(generation)
      // Its node's, once it is in the tree (a redeclare changes them), else its first build's.
      const own = node?.build ?? initial
      const found = lookupFor(parent, own, key)
      if (current) {
        if (found.kind === "provider") {
          const fresh = !Option.exists(
            HashMap.get(MutableRef.get(tracked.providers), reader),
            (ids) => ids.has(found.id),
          )
          noted(tracked.providers, reader, found.id)
          if (fresh && node !== undefined) closesBefore(node, reader, found.id, scope)
        } else noted(tracked.others, reader, key)
      }
      if (found.kind === "provider" || found.kind === "shared") return Option.some(found.instance)
      if (!optional && found.kind === "excluded")
        throw new ServiceBuildError(
          `${key} is declared by ${node?.build?.component ?? component ?? "its component"} with withRootProviders' includeIf, whose condition does not hold now: read it with optionalService(${key.split("/").at(-1) ?? key}), whose atom follows it as it comes and goes, or declare it without one.`,
        )
      // An optional read finding none answers so, rather than read it from the build's context;
      // a hard read of one a step's list leaves out now says so (a read of one provided for some
      // props alone is optionalService's: the lint rule no-upstream-optional-services flags it).
      if (optional) return Option.some(ABSENT)
      const absent = absentIn(MutableRef.get(nodes), parent, key)
      if (absent !== undefined)
        throw new ServiceBuildError(leftOut(key, absent, node?.build?.component ?? component))
      return Option.none()
    }

  /**
   * Module-scoped node `reader`'s build in `scope` closed before the instance of `provider`, a
   * service declared beside it in its withModuleProviders that it read (a sibling read): what was
   * built over a sibling goes first, whichever of the two was declared
   * first (a join closes its members in the reverse of their declaration, as a scope closes what it
   * was given last first). The provider's instance closing closes it, a no-op once it closed with
   * its own node; nothing for any other read, whose order the tree's nesting keeps.
   */
  const closesBefore = (
    node: ScopeNode,
    reader: string,
    provider: string,
    scope: Scope.Closeable,
  ): void => {
    const sibling = Option.getOrUndefined(nodeOf(provider))
    const current = sibling?.build?.current
    if (
      provider === reader ||
      current === undefined ||
      node.module === undefined ||
      node.member === undefined ||
      sibling?.member !== node.member ||
      sibling.module === undefined
    )
      return
    Effect.runSync(
      Scope.addFinalizer(
        current,
        Scope.close(scope, Exit.void).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              console.error(
                `${node.label}: a finalizer failed as it was let go.`,
                Cause.squash(cause),
              )
            }),
          ),
        ),
      ),
    )
  }

  // An optional read is an atom the tree follows, of an optional stand-in: some(standIn) while
  // the service is present and none while absent, the stand-in the same object across absences
  // and returns, pointing at whatever instance is present now, so readers are never rebuilt for a
  // presence change (a service a step's list leaves out or lists, an includeIf turning). The read
  // is no reader's dependency: the tree keeps a watch a build and service (Watch), resolves it
  // as a lookup from the reader would (lookupFor),
  // and after every change of what is linked or included (link, redeclare, and the nodes they make
  // again) resolves every watch again, setting its atom where the answer moved. The stand-in can
  // only be made once an instance exists: it is made from the first instance present (facade.ts),
  // the atom none before that, and pointed at each instance present after; a shape a facade has
  // nothing to follow by (no plain object) is handed as it is, a new one on each return.

  /** The watches of the optional reads of the builds alive, by build and key (optionalFor). */
  const watches = MutableRef.make<ReadonlyMap<string, Watch>>(new Map())

  /**
   * What a component's build reads services optionally through (reads.ts' OptionalReader), node
   * `reader`'s build `generation`, drawn in `parent`, its build's scope `scope`: the watch of `tag`
   * for that build, made the first time, its atom resolved at once; let go as the build's scope
   * closes (its instance's, or one replaced, a moment after).
   */
  const optionalFor =
    (reader: string, parent: string, generation: string, initial: NodeShared, scope: Scope.Scope) =>
    (tag: object): Atom.Atom<unknown> => {
      const key: unknown = Reflect.get(tag, "key")
      const id = `${generation} ${String(key)}`
      const known = MutableRef.get(watches).get(id)
      if (known !== undefined) return known.presence.pointer.now
      if ([...MutableRef.get(watches).values()].every((one) => one.generation !== generation))
        Effect.runSync(
          Scope.addFinalizer(
            scope,
            Effect.sync(() => {
              MutableRef.update(
                watches,
                (all) => new Map([...all].filter(([, one]) => one.generation !== generation)),
              )
            }),
          ),
        )
      const watch: Watch = {
        generation,
        reader,
        parent,
        initial,
        key: String(key),
        presence: pointerAt(Option.none()),
        standIn: MutableRef.make<StandIn | undefined>(undefined),
      }
      MutableRef.update(watches, (all) => new Map([...all, [id, watch]]))
      followed(watch)
      return watch.presence.pointer.now
    }

  /**
   * What `watch`'s atom answers for `instance`, present now: its stand-in, made from it the first
   * time, pointed at it if it pointed elsewhere; the instance itself for a shape a facade cannot
   * follow.
   */
  const standInFor = (watch: Watch, instance: unknown): unknown => {
    const made = MutableRef.get(watch.standIn)
    if (made === undefined) {
      const { pointer, point } = pointerAt(instance)
      const facade = facadeOf(instance, pointer)
      MutableRef.set(watch.standIn, { facade, point, instance, follows: isFacade(facade) })
      return isFacade(facade) ? facade : instance
    }
    if (!made.follows) {
      if (made.instance !== instance) MutableRef.set(watch.standIn, { ...made, instance })
      return instance
    }
    if (made.instance !== instance) {
      made.point(instance)
      MutableRef.set(watch.standIn, { ...made, instance })
    }
    return made.facade
  }

  /**
   * `watch` resolved now (lookupFor, as the reader would read it, acquiring a shared service its
   * component includes), its atom set where the answer moved: a watch whose build is gone is left.
   */
  const followed = (watch: Watch): void => {
    const node = Option.getOrUndefined(nodeOf(watch.reader))
    if (node === undefined && !MutableRef.get(tracked.building).has(watch.generation)) return
    const found = lookupFor(watch.parent, node?.build ?? watch.initial, watch.key)
    const instance: Option.Option<unknown> =
      found.kind === "provider" || found.kind === "shared"
        ? Option.some(found.instance)
        : found.kind === "none" && rootHolds(watch.key)
          ? Option.some(heldIn(rootServices, watch.key))
          : Option.none()
    const next = Option.map(instance, (one) => standInFor(watch, one))
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the presence atom's value: an Option, as it was set
    const now = watch.presence.pointer.current() as Option.Option<unknown>
    const same = Option.isNone(now)
      ? Option.isNone(next)
      : Option.isSome(next) && next.value === now.value
    if (!same) watch.presence.point(next)
  }

  /** Every watch resolved again: after what is linked or included changed. */
  const followWatches = (): void => {
    ;[...MutableRef.get(watches).values()].forEach(followed)
  }

  /**
   * `layer` built in `scope` for node `id` drawn in `parent`, over the nodes above and the shared
   * services `own` holds, acquiring those it reads first (NodeShared), its reads recorded as build
   * `generation`'s: what it built, or a ServiceBuildError naming `origin`.
   */
  const buildIn = (
    id: string,
    parent: string,
    layer: Layer.Layer<unknown>,
    own: NodeShared,
    scope: Scope.Closeable,
    generation: string,
    origin: BuildOrigin | undefined,
  ): Context.Context<never> => {
    MutableRef.update(tracked.building, (all) => new Set([...all, generation]))
    try {
      // A memo map of its own, as Layer.fresh builds: one instance for this component instance.
      // A service's layer is one object, so a map two instances shared, or one inherited from the
      // node above, would hand the second the first's instance (a nested composition providing
      // its ancestor's service would get the ancestor's instance back). What is
      // above reaches it through the context provided, never through a memo map.
      const exit = exitInTree(
        Layer.buildWithMemoMap(layer, Layer.makeMemoMapUnsafe(), scope).pipe(
          Effect.provideContext(
            synchronous(
              Context.add(
                Context.add(
                  servicesFrom(parent, sharedOf(MutableRef.get(own.holds), own.bindings)),
                  Subscriber,
                  nodeSubscriber(id, parent, generation, own, origin?.component, scope),
                ),
                OptionalReader,
                optionalFor(id, parent, generation, own, scope),
              ),
            ),
          ),
        ),
      )
      if (Exit.isFailure(exit)) {
        forgotten(id)
        throw buildError(origin, false, exit.cause)
      }
      return servicesOnly(exit.value)
    } finally {
      MutableRef.update(
        tracked.building,
        (all) => new Set([...all].filter((one) => one !== generation)),
      )
    }
  }

  /**
   * `declared` held for a node in a scope of its own forked from `sharedHolder`, for the component
   * `acquiring` names: the instance its declaration reuses, or one built for it. A build that fails
   * closes the scope and throws (acquiredLive's ServiceBuildError).
   */
  const holdOf = (
    declared: Declared,
    sharedHolder: Scope.Closeable,
    acquiring: Acquiring,
  ): Hold => {
    const scope = Scope.forkUnsafe(sharedHolder, "sequential")
    const { id: instance, services } = orClosed(
      scope,
      `${declared.key}, read by ${acquiring.component ?? "its component"}`,
      () => acquiredLive(declared.service, scope, acquiring),
    )
    return { service: declared, instance, scope, services }
  }

  /**
   * What a node's builds see: the root's services, and the shared services `holds` hold, a bound
   * tag's under the tag too, through its component instance's facade (`bindings`, readUnder).
   */
  const sharedOf = (
    holds: ReadonlyMap<string, Hold>,
    bindings: (() => Bindings) | undefined,
  ): Context.Context<never> =>
    [...holds.values()].reduce<Context.Context<never>>(
      (all, hold) =>
        Context.merge(
          all,
          hold.service.tag === undefined
            ? hold.services
            : Context.add(
                hold.services,
                // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a bound tag is an Effect service class (configure's types hold it), its instance the class's made for it
                hold.service.tag as Context.Key<unknown, unknown>,
                readUnder(bindings, hold),
              ),
        ),
      rootServices,
    )

  /**
   * `layer` built for node `id` drawn in `parent`, in `holder` (first in the node's scope): its
   * services and how it was built, to build it again in place.
   */
  const madeIn = (
    id: string,
    parent: string,
    holder: Scope.Closeable,
    layer: Layer.Layer<unknown>,
    settings: NodeSettings,
  ): { readonly services: Context.Context<never>; readonly build: NodeBuild } => {
    const { declared = [], excluded: unincluded = [], origin } = settings
    // The shared services its component includes, each acquired as its build or an atom of its
    // first reads it (NodeShared), in a scope forked before its instance's, so held from then for
    // its whole life (or until its component no longer includes it) and let go after it (a scope
    // closes what it was given last first). Those the root runtime holds are its own; one a node
    // above provides is that node's, which outlives it (and stands over the shared one, a nearer
    // node's over a farther).
    const own: NodeShared = {
      holds: MutableRef.make<ReadonlyMap<string, Hold>>(new Map()),
      sharedHolder: Scope.forkUnsafe(holder, "sequential"),
      wanted: declared.filter((one) => !rootHolds(one.service.key)),
      acquiring: acquiringFor([...declared, ...unincluded], origin?.component),
      excluded: new Set(unincluded.map((one) => one.key)),
      bindings: settings.bindings,
    }
    const current = Scope.forkUnsafe(holder, "sequential")
    const generation = crypto.randomUUID()
    const services = buildIn(id, parent, layer, own, current, generation, origin)
    const build: NodeBuild = {
      ...own,
      layer,
      component: origin?.component,
      holder,
      current,
      generation,
      origin,
      module: settings.module ?? false,
    }
    return { services, build }
  }

  /**
   * A node's scope and the holder first in it, for node `id` drawn in `parent` with `settings`: a
   * step's service's in its join's members' (Join), so what hangs below the join closes before it,
   * and the join's closing closes it.
   */
  const scopeFor = (parent: string, settings: NodeSettings): Scope.Closeable => {
    const joined =
      settings.join === undefined ? undefined : Option.getOrUndefined(nodeOf(settings.join))?.join
    return joined === undefined ? scopeIn(parent) : Scope.forkUnsafe(joined.members, "sequential")
  }

  /**
   * The holder first in a node's `scope`, so what is drawn below it, forked after, is let go before
   * it; a step's service's in a scope of its own the join's closing closes, its finalizers'
   * failures reported naming it (closing the join would report them under the join's name
   * otherwise).
   */
  const holderIn = (
    scope: Scope.Closeable,
    settings: NodeSettings,
    label: string,
  ): Scope.Closeable =>
    Scope.forkUnsafe(settings.join === undefined ? scope : reportingIn(scope, label), "sequential")

  /**
   * A step's join outlives its component as long as the longest-lived of its services. Its letting
   * go already counting restarts at that length: the count its registration started (added) is at
   * the join's first disposeAfter, 0, and kept so a render that yielded to the event loop before
   * its commit (React's concurrent rendering, in a browser) would lose the join and all under it
   * before the commit claimed them, which would then build them again (a socket opened twice a
   * page load, the first closed before it connected).
   */
  const joinOutlives = (settings: NodeSettings, label: string): void => {
    const { join } = settings
    if (join === undefined) return
    const after = disposeAfterOf(settings, label)
    const node = Option.getOrUndefined(nodeOf(join))
    if (node === undefined || node.disposeAfter >= after) return
    MutableRef.update(nodes, (tree) =>
      HashMap.modify(tree, join, (one) => ({ ...one, disposeAfter: after })),
    )
    if (node.disposal !== undefined) scheduled(join, letGoAfter(join, after))
  }

  const registerNode = <ROut, RIn>(
    parent: string,
    layer: Layer.Layer<ROut, never, RIn>,
    settings: NodeSettings = {},
  ): string => {
    const label = labelOf(settings.origin)
    // Refused before anything is built.
    disposeAfterOf(settings, label)
    const id = crypto.randomUUID()
    const scope = scopeFor(parent, settings)
    const holder = holderIn(scope, settings, label)
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- what the nodes above and the root hold is known only at run time: a requirement they don't meet fails the build, naming it
    const known = layer as Layer.Layer<unknown>
    const made = orClosed(scope, label, () => madeIn(id, parent, holder, known, settings))
    added(
      id,
      parent,
      scope,
      made.services,
      settings,
      label,
      settings.join === undefined
        ? { build: made.build }
        : { build: made.build, member: settings.join },
    )
    joinOutlives(settings, label)
    return id
  }

  const declareModule = <ROut, RIn>(
    parent: string,
    service: { readonly key: string },
    layer: Layer.Layer<ROut, never, RIn>,
    settings: NodeSettings,
  ): string => {
    const label = labelOf(settings.origin)
    disposeAfterOf(settings, label)
    const id = crypto.randomUUID()
    // Its reads asked of the Subscriber whoever made its class (a plain Context.Service's, a
    // library's; Service's are already), so its first read makes it.
    subscribeOnRead(service)
    added(id, parent, scopeFor(parent, settings), Context.empty(), settings, label, {
      ...(settings.join !== undefined && { member: settings.join }),
      module: {
        service,
        key: service.key,
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- what the nodes above and the root hold is known only at run time: a requirement they don't meet fails the build, naming it
        layer: layer as Layer.Layer<unknown>,
        settings,
        made: false,
      },
    })
    joinOutlives(settings, label)
    return id
  }

  /** Declaration `id`'s record changed by `change`, its node kept as it is otherwise. */
  const declarationChanged = (
    id: string,
    change: (declaration: ModuleDeclaration) => ModuleDeclaration,
  ): void => {
    MutableRef.update(nodes, (tree) =>
      HashMap.modify(tree, id, (node) =>
        node.module === undefined ? node : { ...node, module: change(node.module) },
      ),
    )
  }

  /**
   * The module-scoped declarations being made, the outermost first (realize): one asked for again
   * while it is being made is read over itself, through the services declared beside it, a cycle.
   */
  const realizing = MutableRef.make<ReadonlyArray<string>>([])

  const realize = (id: string): void => {
    const node = Option.getOrUndefined(nodeOf(id))
    const declaration = node?.module
    if (node === undefined || declaration === undefined || declaration.made) return
    const stack = MutableRef.get(realizing)
    // Made over what it reads, the services declared beside it among them (sibling reads), each
    // made by its own declaration as it is first read, in any order:
    // one read again as it is being made reads itself, through the others, and is refused, naming
    // the cycle (the types refuse classes each requiring another in their own definitions).
    if (stack.includes(id))
      throw new ServiceBuildError(
        moduleCycle(
          [...stack.slice(stack.indexOf(id)), id].map(
            (one) => Option.getOrUndefined(nodeOf(one))?.module?.key ?? one,
          ),
          declaration.settings.origin?.component,
        ),
      )
    MutableRef.set(realizing, [...stack, id])
    try {
      const holder = holderIn(node.scope, declaration.settings, node.label)
      const made = orClosed(holder, node.label, () =>
        madeIn(id, lookupOrigin(node), holder, declaration.layer, declaration.settings),
      )
      MutableRef.update(nodes, (tree) =>
        HashMap.modify(tree, id, (kept) => ({
          ...kept,
          services: made.services,
          build: made.build,
          ...(kept.module !== undefined && { module: { ...kept.module, made: true } }),
        })),
      )
      if (node.member !== undefined) refreshJoin(node.member)
      logged(id, "made")
    } finally {
      MutableRef.set(realizing, stack)
    }
  }

  const redeclareModule = <ROut, RIn>(
    id: string,
    layer: Layer.Layer<ROut, never, RIn>,
    settings: NodeSettings,
  ): void => {
    declarationChanged(id, (kept) => ({
      ...kept,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- as declareModule's
      layer: layer as Layer.Layer<unknown>,
      settings,
    }))
  }

  /**
   * Join `id`'s services, its linked members', merged: what an untracked lookup through it finds
   * (findFrom, lookupWithin) and a build below it is handed in its context.
   */
  const refreshJoin = (id: string): void => {
    const tree = MutableRef.get(nodes)
    const join = Option.getOrUndefined(HashMap.get(tree, id))?.join
    if (join === undefined) return
    const services = [...join.links.values()].reduce<Context.Context<never>>(
      (all, member) =>
        Option.match(HashMap.get(tree, member), {
          onNone: () => all,
          onSome: (node) => Context.merge(all, node.services),
        }),
      Context.empty(),
    )
    MutableRef.update(nodes, (all) => HashMap.modify(all, id, (node) => ({ ...node, services })))
  }

  /** Node `id`'s join following its instance made again or taken back, if it is a step's service. */
  const joinedAgain = (id: string): void => {
    const member = Option.getOrUndefined(nodeOf(id))?.member
    if (member !== undefined) refreshJoin(member)
  }

  /**
   * Node `id`'s instance made again in place (a binding's class swapped makes nothing again,
   * implementation.ts, nor does a tag bound for the app behind its facade, nor a presence change
   * read optionally, optionalFor; what is left is a service it read outright made again or gone,
   * a shared service over a tag its component binds to another class among them, and a bound
   * class it read itself): built from `layer` or the
   * one it was made from, forked from its holder, its node's services the new instance's; the one
   * it replaces handed back, for its caller to let go once every node is made again. A node no
   * component's build made is left.
   */
  const madeAgain = (id: string, layer?: Layer.Layer<unknown>): Replaced | undefined => {
    const found = Option.getOrUndefined(nodeOf(id))
    const build = found?.build
    if (found === undefined || build === undefined) return undefined
    forgotten(id)
    const using = layer ?? build.layer
    const current = Scope.forkUnsafe(build.holder, "sequential")
    const generation = crypto.randomUUID()
    const services = orClosed(current, found.label, () =>
      buildIn(id, lookupOrigin(found), using, build, current, generation, build.origin),
    )
    MutableRef.update(nodes, (tree) =>
      HashMap.modify(tree, id, (node) => ({
        ...node,
        services,
        failure: undefined,
        build: { ...build, layer: using, current, generation },
      })),
    )
    logged(id, "made again")
    joinedAgain(id)
    return { scope: build.current, label: found.label }
  }

  /**
   * Node `id` made again as madeAgain makes it, a failure kept on it rather than thrown: its
   * frame, read again, has its component throw it (Frames'
   * failed), into its own error boundary, as a failure of its first build is; the others are made
   * again all the same, and what was replaced let go. Its instance stays the one it had.
   */
  const madeAgainOrFailed = (id: string): Replaced | undefined => {
    try {
      return madeAgain(id)
    } catch (error_) {
      const error = error_ instanceof Error ? error_ : new Error(String(error_))
      MutableRef.update(nodes, (tree) =>
        HashMap.modify(tree, id, (node) => ({ ...node, failure: { error } })),
      )
      MutableRef.set(failing, true)
      logged(id, "failed as it was made again")
      return undefined
    }
  }

  /**
   * The nodes whose current instance read one of `ids`, and those that read them in turn, over
   * `found`: every node a node made again leaves on an old instance.
   */
  const readersOf = (ids: ReadonlySet<string>, found: ReadonlySet<string>): ReadonlySet<string> => {
    const next = [...HashMap.entries(MutableRef.get(tracked.providers))]
      .filter(
        ([reader, providers]) =>
          !found.has(reader) && [...providers].some((provider) => ids.has(provider)),
      )
      .map(([reader]) => reader)
    return next.length === 0 ? found : readersOf(new Set(next), new Set([...found, ...next]))
  }

  /**
   * `ids` made again in place as what they read changed, a node above before a node below (a
   * node's providers are the nodes above it, and a module-scoped service's the ones declared beside
   * it that it read: siblingDepth); the builds they replace, a node below before one above, so each
   * closes before what it was built over (closedLater).
   */
  const madeAgainInOrder = (ids: ReadonlySet<string>): ReadonlyArray<Replaced> => {
    const sorted = [...ids].toSorted(
      (one, other) => depthOf(one) - depthOf(other) || siblingDepth(one) - siblingDepth(other),
    )
    return sorted
      .map(madeAgainOrFailed)
      .filter((one) => one !== undefined)
      .toReversed()
  }

  /**
   * A step's services its join no longer links (its props left them out, an includeIf off), taken
   * out of the tree to be let go.
   */
  const unlinkedGone = (): ReadonlyArray<Replaced> => {
    const tree = MutableRef.get(nodes)
    return [...HashMap.entries(tree)]
      .filter(([id, node]) => {
        if (node.member === undefined) return false
        const links = Option.getOrUndefined(HashMap.get(tree, node.member))?.join?.links
        return links === undefined || ![...links.values()].includes(id)
      })
      .map(([id, node]): Replaced => {
        MutableRef.update(nodes, (all) => HashMap.remove(all, id))
        forgotten(id)
        if (node.disposal !== undefined) clearTimeout(node.disposal)
        logged(id, "let go, unlinked")
        return { scope: node.scope, label: node.label }
      })
  }

  /**
   * The instances bound now acquired for `swaps` (redeclare's), each in a scope of its own, before
   * anything else changes: one that fails or waits throws its ServiceBuildError, those acquired
   * before it let go, so the nodes, their holds and their facades are left as they were.
   */
  const acquiredAll = (
    swaps: ReadonlyArray<Swap>,
    done: ReadonlyArray<Swapped> = [],
  ): ReadonlyArray<Swapped> => {
    const [first, ...rest] = swaps
    if (first === undefined) return done
    const next = (() => {
      try {
        return holdOf(first.to, first.build.sharedHolder, first.acquiring)
      } catch (error) {
        done.forEach((one) => {
          closeInTree(one.next.scope, `${one.to.key}, read by ${one.label}`)
        })
        throw error
      }
    })()
    return acquiredAll(rest, [...done, { ...first, next }])
  }

  const redeclare = (
    ids: ReadonlyArray<string>,
    declared: ReadonlyArray<Declared>,
    excluded: ReadonlyArray<Declared>,
  ): void => {
    const wanted = declared.filter((one) => !rootHolds(one.service.key))
    const byKey = new Map(wanted.map((one) => [one.key, one] as const))
    const after = new Set(wanted.map(declaredAs))
    const excludedNow = new Set(excluded.map((one) => one.key))
    // Each node's holds brought to what its component includes now, what changed by key: what
    // it holds that no longer answers its declaration, and every declaration added, gone or bound
    // to another class (what a node tried to read and was refused included); one turned keepAlive
    // changes nothing it holds, the root holding it too from then on. A tag bound before and now,
    // read through its component instance's facade (Bindings), is no change of what its readers
    // read: the instance bound now is swapped in behind the facade.
    const planned = ids
      .map((id): Plan | undefined => {
        const node = Option.getOrUndefined(nodeOf(id))
        const build = node?.build
        if (node === undefined || build === undefined) return undefined
        const acquiring = acquiringFor([...declared, ...excluded], build.component)
        // An instance held that still answers what is wanted: kept. One its component's props
        // moved away from (a binding to another class, or none at all) is let go of, read anew
        // where it is read again, or swapped behind its facade.
        const same = (hold: Hold): boolean => {
          const one = byKey.get(hold.service.key)
          const variant = Option.getOrUndefined(
            HashMap.get(Ref.getUnsafe(shared.variants), hold.instance),
          )
          return (
            one?.service.key === hold.service.service.key &&
            variant !== undefined &&
            matches(variant, one.service, acquiring)
          )
        }
        const facades =
          build.bindings === undefined
            ? new Map<string, BoundFacade>()
            : MutableRef.get(build.bindings().facades)
        // A tag bound before and now, its facade made: its readers follow whatever it is bound to.
        const rebound = (key: string, tag: { readonly key: string } | undefined): boolean =>
          tag !== undefined && facades.has(key) && byKey.get(key)?.tag?.key === tag.key
        const holds = MutableRef.get(build.holds)
        // An instance it holds, its declaration kept alive now (keepAlive turned on): the root
        // holds it too from now on. Turned off, nothing is let go: a kept instance stays.
        ;[...holds.values()]
          .filter((hold) => same(hold) && byKey.get(hold.service.key)?.config?.keepAlive === true)
          .forEach((hold) => {
            keep(hold.instance, hold.service.service)
          })
        const moved = [...holds.values()].filter((hold) => !same(hold))
        const swaps = moved.flatMap((hold): ReadonlyArray<Swap> => {
          const to = byKey.get(hold.service.key)
          return to !== undefined && rebound(hold.service.key, hold.service.tag)
            ? [{ id, build, acquiring, hold, to, label: node.label }]
            : []
        })
        const dropped = moved.filter((hold) => !rebound(hold.service.key, hold.service.tag))
        const before = new Set(build.wanted.map(declaredAs))
        const wasBound = new Map(build.wanted.map((one) => [one.key, one] as const))
        // The classes a tag moved between: a node reading one by its class reads the instance
        // itself, and is made again (its component declares that class while it binds it alone).
        const classes = [
          ...build.wanted.filter(
            (one) => one.tag !== undefined && byKey.get(one.key)?.service.key !== one.service.key,
          ),
          ...wanted.filter(
            (one) =>
              one.tag !== undefined && wasBound.get(one.key)?.service.key !== one.service.key,
          ),
        ].map((one) => one.service.key)
        const keys = new Set([
          ...dropped.map((hold) => hold.service.key),
          ...classes,
          ...build.wanted
            .filter((one) => !after.has(declaredAs(one)) && !rebound(one.key, one.tag))
            .map((one) => one.key),
          ...wanted
            .filter(
              (one) =>
                !before.has(declaredAs(one)) && !rebound(one.key, wasBound.get(one.key)?.tag),
            )
            .map((one) => one.key),
        ])
        if (keys.size === 0 && swaps.length === 0) return undefined
        return {
          id,
          build,
          acquiring,
          keys,
          dropped,
          swaps,
          kept: [...holds].filter(([, hold]) => same(hold)),
        }
      })
      .filter((one) => one !== undefined)
    // The instances bound now, acquired before anything changes: a class that fails leaves every
    // node, hold and facade as it was, thrown into the component's error boundary.
    const swapped = acquiredAll(planned.flatMap(({ swaps }) => swaps))
    // Each facade pointed at the instance bound now, once a component instance, then the holds on
    // the one before let go (closedLater, below): it lives on while anything else holds it
    // (another component, a shared service read over it, the root for one kept alive), as it was
    // left.
    swapped.forEach(({ build, next }) => {
      const table = build.bindings?.()
      const known =
        table === undefined ? undefined : MutableRef.get(table.facades).get(next.service.key)
      if (table === undefined || known === undefined || known.instance === next.instance) return
      pointedAt(table, next, known)
    })
    planned.forEach(({ id, build, acquiring, kept }) => {
      const swappedIn = swapped
        .filter((one) => one.id === id)
        .map(({ next }): readonly [string, Hold] => [next.service.key, next])
      MutableRef.set(build.holds, new Map([...kept, ...swappedIn]))
      MutableRef.update(nodes, (tree) =>
        HashMap.modify(tree, id, (one) => ({
          ...one,
          build: { ...build, wanted, acquiring, excluded: excludedNow },
        })),
      )
    })
    const others = MutableRef.get(tracked.others)
    const made = planned
      .filter(({ id, keys }) =>
        Option.exists(HashMap.get(others, id), (read) => [...read].some((key) => keys.has(key))),
      )
      .map(({ id }) => id)
    const replaced = madeAgainInOrder(readersOf(new Set(made), new Set(made)))
    // The builds replaced first, then the holds dropped, which they may have read through, and
    // those a facade was moved away from: let go a moment later, as any hold a component drops,
    // so a class picked back within it finds the one it left (borrowed back).
    closedLater([
      ...replaced,
      ...planned.flatMap(({ dropped, id }) =>
        dropped.map((hold): Replaced => ({
          scope: hold.scope,
          label: Option.getOrUndefined(nodeOf(id))?.label ?? hold.service.key,
        })),
      ),
      ...swapped.map(({ hold, label }): Replaced => ({ scope: hold.scope, label })),
    ])
    // What reads optionally follows what is included now, made again for none (optionalFor).
    followWatches()
  }

  const findFrom =
    (id: string) =>
    <I, S>(tag: Context.Key<I, S>): Option.Option<S> =>
      // The nearest node holding it, else the root's: walked up only as far as it is found.
      Option.match(nodeOf(id), {
        onNone: () =>
          // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the root's services carry no type: whether they hold `tag` is known only at run time, and checked here
          Context.getOption(rootNow() as Context.Context<I>, tag),
        onSome: (node) =>
          Option.orElse(
            // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a node's services carry no type: which one holds `tag` is known only at run time, and checked here
            Context.getOption(node.services as Context.Context<I>, tag),
            () => findFrom(node.parent)(tag),
          ),
      })

  const findAbove =
    (id: string) =>
    <I, S>(tag: Context.Key<I, S>): Option.Option<S> =>
      Option.flatMap(nodeOf(id), (node) =>
        Option.orElse(
          // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a node's services carry no type: which one holds `tag` is known only at run time, and checked here
          Context.getOption(node.services as Context.Context<I>, tag),
          () => findAbove(node.parent)(tag),
        ),
      )

  const registerJoin = (parent: string, label: string): string => {
    const id = crypto.randomUUID()
    const scope = scopeIn(parent)
    // First in its scope: its members, forked from it, close after what hangs below the join.
    const members = Scope.forkUnsafe(scope, "sequential")
    // Let go after its longest-lived member's disposeAfter, each raising it as it joins
    // (joinOutlives): from none, so members configured shorter than the default go when they say.
    added(id, parent, scope, Context.empty(), { disposeAfter: 0 }, label, {
      join: { members, links: new Map(), known: new Set() },
    })
    return id
  }

  const link = (id: string, links: ReadonlyMap<string, string>): void => {
    const join = Option.getOrUndefined(nodeOf(id))?.join
    if (join === undefined) return
    const unlinked = [...join.links]
      .filter(([key, member]) => links.get(key) !== member)
      .map(([, member]) => member)
    const linked = [...links]
      .filter(([key, member]) => join.links.get(key) !== member)
      .map(([key]) => key)
    if (unlinked.length === 0 && linked.length === 0) return
    MutableRef.update(nodes, (tree) =>
      HashMap.modify(tree, id, (node) => ({
        ...node,
        join: { ...join, links, known: new Set([...join.known, ...links.keys()]) },
      })),
    )
    refreshJoin(id)
    // Made again over what is linked now, with what read them: what read a service unlinked, and
    // what below the join looked for a service linked now and found none (an optional read). Not
    // the join's own services: a withComponentProviders' reads start above it, so what it links is
    // never theirs to find (a folder binding the abstract service its own service reads
    // optionally, for the folders below it, would have that service made again as its own join
    // linked it); a withModuleProviders' start at it, but its lists never differ (SameLists)
    // and its members are made only once linked, so none looked for a key it links later.
    const tree = MutableRef.get(nodes)
    const missed = [...HashMap.entries(MutableRef.get(tracked.others))]
      .filter(
        ([reader, keys]) =>
          reader !== id &&
          Option.getOrUndefined(HashMap.get(tree, reader))?.member !== id &&
          inSubtree(tree, reader, id) &&
          linked.some((key) => keys.has(key)),
      )
      .map(([reader]) => reader)
    const replaced = madeAgainInOrder(
      new Set([
        ...readersOf(new Set(unlinked), new Set()),
        ...readersOf(new Set(missed), new Set(missed)),
      ]),
    )
    closedLater([...replaced, ...unlinkedGone()])
    // What reads optionally follows what is linked now, made again for none (optionalFor).
    followWatches()
  }

  const relayer = (id: string, layer: Layer.Layer<unknown>): void => {
    MutableRef.update(nodes, (tree) =>
      HashMap.modify(tree, id, (node) => ({
        ...node,
        ...(node.build !== undefined && { build: { ...node.build, layer } }),
        ...(node.module !== undefined && { module: { ...node.module, layer } }),
      })),
    )
  }

  return {
    registerNode,
    redeclare,
    registerJoin,
    link,
    absentAt: (from, key) => absentIn(MutableRef.get(nodes), from, key),
    relayer,
    declare: ({ service, tag }) => {
      // A bound tag's reads asked of the Subscriber, which resolves it through the declaration.
      if (tag !== undefined) subscribeOnRead(tag)
      if (rootHolds(service.key)) return
      // Its reads counted whoever made its class: a plain Context.Service or a library's
      // (Service's are already).
      subscribeOnRead(service)
    },
    declareModule,
    realize,
    redeclareModule,
    moduleDeclaredAbove: (from, key) => {
      const tree = MutableRef.get(nodes)
      const found = providerIn(tree, from, key)
      return (
        found !== undefined &&
        Option.exists(HashMap.get(tree, found.id), (node) => node.module !== undefined)
      )
    },
    holdEager: (id, keys) => {
      const build = Option.getOrUndefined(nodeOf(id))?.build
      if (build === undefined) return
      keys.forEach((key) => {
        if (MutableRef.get(build.holds).has(key)) return
        const wanted = build.wanted.find((one) => one.key === key)
        if (wanted === undefined) return
        const hold = holdOf(wanted, build.sharedHolder, build.acquiring)
        MutableRef.update(build.holds, (all) => new Map([...all, [wanted.key, hold]]))
        // A bound tag's facade made with it, so its flip moves this hold too (redeclare).
        readUnder(build.bindings, hold)
      })
    },
    alive: (id) => Option.isSome(nodeOf(id)),
    failureOf: (id) => Option.getOrUndefined(nodeOf(id))?.failure,
    anyFailed: () => MutableRef.get(failing),
    claimNode: (id) => {
      logged(id, "mounted")
      scheduled(id, undefined)
    },
    disposeNode: (id) => {
      const join = Option.getOrUndefined(nodeOf(id))?.member
      const target = join !== undefined && Option.isSome(nodeOf(join)) ? join : id
      scheduled(target, undefined)
      closed(target)
    },
    releaseNode: (id) => {
      Option.map(nodeOf(id), (node) => {
        if (node.disposal !== undefined) return
        logged(id, "unmounted")
        scheduled(id, letGoAfter(id, node.disposeAfter))
      })
    },
    lookupWithin:
      (from, to) =>
      <I, S>(tag: Context.Key<I, S>): Option.Option<S> => {
        const within = (id: string): ReadonlyArray<ScopeNode> =>
          id === to
            ? []
            : Option.match(nodeOf(id), {
                onNone: () => [],
                onSome: (node) => [node, ...within(node.parent)],
              })
        return within(from).reduce<Option.Option<S>>(
          (nearest, node) =>
            Option.orElse(nearest, () =>
              // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a node's services carry no type: which one holds `tag` is known only at run time, and checked here
              Context.getOption(node.services as Context.Context<I>, tag),
            ),
          Option.none(),
        )
      },
    findFrom,
    findAbove,
    lookupFrom:
      (id) =>
      <I, S>(tag: Context.Key<I, S>): S => {
        const found = findFrom(id)(tag)
        if (Option.isNone(found)) throw new Error(`${tag.key} is read outside a provider of it.`)
        return found.value
      },
  }
}

/**
 * The scope tree, a service of the app's root runtime: its root the layer's scope, closed with
 * the runtime, and the services the runtime built it with (the app's global layer) under every
 * node's.
 */
export class ComponentTree extends Context.Service<ComponentTree, Tree>()(
  "@react-runtime/core/tree/scopes/ComponentTree",
) {
  static readonly layer: Layer.Layer<ComponentTree> = Layer.effect(
    ComponentTree,
    Effect.gen(function* () {
      const scope = yield* Effect.scope
      const services = yield* Effect.context()
      // The memo map the root runtime builds with (a build provides it): the app's, shared with
      // effect-atom's registry (makeAtomRoot), else the runtime's own.
      const memoMap = Option.getOrElse(Context.getOption(services, Layer.CurrentMemoMap), () =>
        Layer.makeMemoMapUnsafe(),
      )
      const nodes = MutableRef.make(HashMap.empty<string, ScopeNode>())
      const shared: SharedState = {
        classes: yield* Ref.make(HashMap.empty<string, ReadonlyArray<Shared>>()),
        live: yield* Ref.make(HashMap.empty<string, ReadonlyArray<Live>>()),
        building: yield* Ref.make<ReadonlyArray<string>>([]),
        acquiring: yield* Ref.make<ReadonlyArray<Acquiring>>([]),
        kept: yield* Ref.make(
          HashMap.empty<
            string,
            { readonly key: string; readonly service: object; readonly scope: Scope.Closeable }
          >(),
        ),
        variants: yield* Ref.make(HashMap.empty<string, Variant>()),
        lazily: yield* Ref.make<ReadonlyArray<LazyRead>>([]),
      }
      const tracked: NodeReads = {
        providers: MutableRef.make(HashMap.empty<string, ReadonlySet<string>>()),
        others: MutableRef.make(HashMap.empty<string, ReadonlySet<string>>()),
        building: MutableRef.make<ReadonlySet<string>>(new Set()),
      }
      return treeOf(scope, servicesOnly(services), memoMap, nodes, shared, tracked)
    }),
  )
}

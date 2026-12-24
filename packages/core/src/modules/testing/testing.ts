import {
  Cause,
  Context,
  Effect,
  Exit,
  Fiber,
  Layer,
  ManagedRuntime,
  MutableRef,
  Option,
  Ref,
  Scope,
  Stream,
} from "effect"
import {
  createElement,
  use,
  useEffect,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type FunctionComponent,
  type JSX,
  type ReactNode,
} from "react"
import {
  NodeContext,
  OffTreeInsideContext,
  ServiceRoot,
  offTreeOf,
  offTreeTwin,
  useNodeFrame,
  useRoot,
  carriedServices,
  type DeclaredInstances,
  type DeclaredNeeds,
  type LayeredService,
  type OffTreeComponent,
  type OffTreeReady,
} from "#/modules/compose"
import { AtomServiceRoot, atomRootOver } from "#/modules/atom"
import { cycleError, ROOT_LAYER, Subscriber, type SharedService } from "#/modules/tree"

// What a test builds is let go with the root it is drawn under, so its finalizers run and its
// timers do not outlive the test. A TestRoot's runtime is let go as it unmounts, by the
// ServiceRoot drawing it (which owns the runtime it draws, a render that never committed
// included); the services buildServices built are let go once the last root built over
// its layer is, and what built() made over them with them, before them.

/** Marks built()'s build: the scope a buildServices layer it is built over hands its instance to. */
class BuiltIn extends Context.Service<BuiltIn, Scope.Closeable>()(
  "@react-runtime/core/testing/testing/BuiltIn",
) {}

/**
 * A module's atoms as its layer makes them, for a test (modules/tree/scopes.ts): `tag`'s service out of
 * `layer`, built once, which the test seeds and provides to what it draws as
 * `<Provide layer={Layer.succeed(tag, atoms)}>`. It lives for the test, as an instance lives for
 * its component: what it holds (keep's atoms) is held. Built over a buildServices layer, it is let
 * go with those services, as the root drawn over them unmounts, before them; over none, it is never
 * let go.
 */
export const built = <I, S>(tag: Context.Key<I, S>, layer: Layer.Layer<I>): S => {
  const scope = Effect.runSync(Scope.make())
  return Context.get(buildIn(layer, scope, { context: Context.make(BuiltIn, scope) }), tag)
}

/**
 * `layer` built in `scope` over `context`, left open for the test, as an app's services stay open
 * while it runs (closing it at once would run a service's finalizers before the test used it, and
 * a service keeping atoms would keep none), and let go with the root it is drawn under (above).
 */
const buildIn = <ROut>(
  layer: Layer.Layer<ROut>,
  scope: Scope.Scope,
  {
    context = Context.empty(),
    memoMap = Layer.makeMemoMapUnsafe(),
  }: { readonly context?: Context.Context<never>; readonly memoMap?: Layer.MemoMap } = {},
): Context.Context<ROut> =>
  Effect.runSync(Effect.provideContext(Layer.buildWithMemoMap(layer, memoMap, scope), context))

/**
 * A test's stand-in for an ancestor module (modules/tree/scopes.ts): `layer`, its atoms (usually
 * `Layer.succeed(ArticlePageService, built(...))`), in a node of the scope tree for this drawn
 * instance, under the node above it, for the modules the test draws inside to reach as they reach
 * an ancestor's. Let go a moment after it goes, as a composition's instances are
 * (modules/compose/withComponentProviders.tsx, which makes its own).
 */
export function Provide<ROut, RIn>({
  layer,
  children,
}: {
  readonly layer: Layer.Layer<ROut, never, RIn>
  readonly children: ReactNode
}): JSX.Element {
  return createElement(NodeOf<ROut, RIn>, { layer, declared: NONE }, children)
}

/** No shared service declared. */
const NONE: ReadonlyArray<SharedService> = []

/**
 * A node of the scope tree for this drawn instance, `layer` built in it under the node above
 * (Provide), seeing the shared services `declared` as a composition's builds see those it declares.
 */
function NodeOf<ROut, RIn>({
  layer,
  declared,
  children,
}: {
  readonly layer: Layer.Layer<ROut, never, RIn>
  readonly declared: ReadonlyArray<SharedService>
  readonly children?: ReactNode
}): JSX.Element {
  const { tree, frames } = useRoot()
  const above = use(NodeContext)
  // Its node placed once a drawing, into a holder its state keeps, not in a state initializer,
  // which StrictMode calls twice (building the stand-in's layer twice, the extra node let go only
  // after its disposeAfter). React 19 keeps one state across StrictMode's double render, so its
  // second render finds the node placed.
  const [placed] = useState(() => MutableRef.make(Option.none<string>()))
  const id = Option.getOrElse(MutableRef.get(placed), () => {
    // Each declared before any is built, as a frame's are: one reading another builds it as it reads it.
    const entries = declared.map((service) => ({ key: service.key, service, conditional: false }))
    entries.forEach((entry) => {
      tree.declare(entry)
    })
    const made = tree.registerNode(frames.node(above), layer, { declared: entries })
    MutableRef.set(placed, Option.some(made))
    return made
  })
  useEffect(() => {
    tree.claimNode(id)
    return () => {
      tree.releaseNode(id)
    }
  }, [id, tree])
  // A frame of no composition: its node alone.
  const frame = useNodeFrame(id)
  return createElement(NodeContext, { value: frame }, children)
}

/**
 * A test's root (modules/compose/ServiceRoot.tsx): a runtime of its own for each drawn, the root
 * layer over `layer` (the app's root services under test, which every lookup ends at), so no test
 * shares another's scope tree, frames or services. What a test draws a composed component in:
 * `render(ui, { wrapper: TestRoot })`.
 */
export function TestRoot({
  layer = Layer.empty,
  children,
}: {
  /** Root services of the app's under test (its own root layer's), every lookup ending at them. */
  readonly layer?: Layer.Layer<never>
  readonly children?: ReactNode
}): JSX.Element {
  // Made lazily: built by the ServiceRoot drawing it, which owns it, let go as it unmounts (a
  // microtask later, so StrictMode's remount keeps it, and none of a test's fake timers holds it
  // back), or, its render never committed, once a later root commits or React lets go of it (an
  // effect of this root's own would never run for a render that threw or that React threw away,
  // leaving its runtime built and the retry making another).
  const [runtime] = useState(() => ManagedRuntime.make(ROOT_LAYER.pipe(Layer.provideMerge(layer))))
  return createElement(ServiceRoot, { runtime }, children)
}

/** The app's root services as a test built them (buildServices): each by its tag, and their layer. */
export interface BuiltServices<ROut> {
  /** The instance of `tag`'s service among them: refused once they were let go. */
  readonly get: <I extends ROut, S>(tag: Context.Key<I, S>) => S
  /** A layer providing them as they were built, to a TestRoot (testRootWith) or a module's layer. */
  readonly layer: Layer.Layer<ROut>
}

/**
 * An app's root services built once for a test (as its root runtime builds them): each instance,
 * which the test seeds and reads, and the layer providing those same instances to what it draws
 * and to a module's layer it builds itself (`built(Service, Service.layer.pipe(Layer.provide(
 * services.layer)))`). They live while a root built over `layer` does, as an app's live while it
 * runs: let go once the last root built over it unmounts, what built() made over them first (their
 * layer hands built()'s scope theirs, holding nothing); a test drawing no root never lets them go.
 * Once let go, `get` and a root or a build over `layer` throw, saying to call buildServices again.
 * Built through `options.memoMap` when given, as an app's root runtime builds through the memo map
 * its atoms registry shares (a registry's `Atom.runtime.memoMap`): what both build (a response
 * cache, the Reactivity effect-atom's runtimes are given) one instance.
 */
export const buildServices = <ROut>(
  layer: Layer.Layer<ROut>,
  options: { readonly memoMap?: Layer.MemoMap } = {},
): BuiltServices<ROut> => {
  const scope = Effect.runSync(Scope.make())
  // Whether they were let go (else get would hand out the closed services, and a root built over
  // them later would be handed them too, its unmount closing their closed scope again): once their
  // scope closes, get and every build over them refuse, saying to build them again. Added before
  // they are built: marked once their own finalizers ran.
  const closed = MutableRef.make(false)
  Effect.runSync(
    Scope.addFinalizer(
      scope,
      Effect.sync(() => {
        MutableRef.set(closed, true)
      }),
    ),
  )
  const context = buildIn(layer, scope, options)
  // The roots built over them now: the services let go as the last goes.
  const roots = Ref.makeUnsafe(0)
  return {
    get: (tag) => {
      if (MutableRef.get(closed)) throw letGo(`get(${tag.key})`)
      return Context.get(context, tag)
    },
    layer: Layer.effectContext(
      Effect.gen(function* () {
        if (MutableRef.get(closed)) return yield* Effect.die(letGo("A root or a build over them"))
        const builtIn = yield* Effect.serviceOption(BuiltIn)
        if (Option.isSome(builtIn)) {
          // A module built over them (built()): let go with them, before them.
          yield* Scope.addFinalizer(scope, Scope.close(builtIn.value, Exit.void))
          return context
        }
        yield* Ref.update(roots, (count) => count + 1)
        yield* Effect.addFinalizer(() =>
          Effect.flatMap(
            Ref.updateAndGet(roots, (count) => count - 1),
            (left) => (left === 0 ? Scope.close(scope, Exit.void) : Effect.void),
          ),
        )
        return context
      }),
    ),
  }
}

/** What a use of buildServices' services once they were let go throws: `what` refused, and why. */
const letGo = (what: string): Error =>
  new Error(
    `${what} found buildServices' services let go: they go once the last root built over their layer unmounts, as an app's go with it. Call buildServices again for services of its own.`,
  )

/**
 * The layer providersLayer makes of `S`: an interface naming it rather than the Layer written out
 * at providersLayer's return. Two
 * typescript-eslint rules (no-unsafe-enum-assignment, no-unsafe-class-instance-assignment) compare
 * a function's body with its return type member by member; on the Layer written out, that made
 * TypeScript build and keep 830 MB of types for this function alone (11.2 s), which took the
 * package's lint past Node's 2 GB heap in CI (exit 134); on this interface, 56 MB (2.8 s). A type
 * alias is the same type as the Layer written out and saved nothing (830 MB). Empty, it extends
 * one type, as eslint.config.ts allows.
 */
export interface ProvidersLayer<S extends ReadonlyArray<LayeredService>> extends Layer.Layer<
  DeclaredInstances<S[number]>,
  Layer.Error<S[number]["layer"]>,
  DeclaredNeeds<S[number]>
> {}

/**
 * The layer `services` make together, as withRootProviders provides them: what a test builds an
 * app's root services from (`buildServices(providersLayer(ROOT_SERVICES))`), the list its root
 * component declares, so it is written once. In any order: each built over the ones built so far,
 * and one reading another of the list not built yet has it built first (modules/tree/reads.ts'
 * Subscriber); a cycle among them fails, naming it. Requiring what none of them provides.
 */
export const providersLayer = <const S extends ReadonlyArray<LayeredService>>(
  services: S,
): ProvidersLayer<S> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const scope = yield* Effect.scope
      const outer = yield* Effect.context()
      // With what each carries, walked down (a shared service's providers), built through the
      // memo map this layer is built with, as the app's root shares them. Those handed in are
      // built anew each time.
      // A layer's build hands it the memo map it is built with; one built otherwise, a fresh one.
      const memoMap = Option.getOrElse(yield* Effect.serviceOption(Layer.CurrentMemoMap), () =>
        Layer.makeMemoMapUnsafe(),
      )
      return builtTogether(carriedServices(services), outer, scope, {
        memoMap,
        fresh: new Set(services.map((service) => service.key)),
      })
    }),
  )

/**
 * `services` built in `scope` over `outer`, each over the ones built so far, one reading another
 * of them not built yet having it built first (providersLayer).
 */
const builtTogether = (
  services: ReadonlyArray<LayeredService>,
  outer: Context.Context<never>,
  scope: Scope.Scope,
  shared: Shared,
): Context.Context<never> =>
  builtOnDemand({
    first: services,
    buildable: (tag) => services.find((one) => one === tag || one.key === Reflect.get(tag, "key")),
    outer,
    scope,
    around: (layer) => layer,
    shared,
  })

/** What a builder shares through a memo map: everything but the services it builds `fresh`. */
interface Shared {
  readonly memoMap: Layer.MemoMap
  readonly fresh: ReadonlySet<string>
}

/** What builtOnDemand builds, and how. */
interface OnDemand extends Builder {
  /** What it builds first, in order. */
  readonly first: ReadonlyArray<LayeredService>
}

/** How an on-demand builder builds (onDemand). */
interface Builder {
  /** The service built for a class read in one of its builds, none for one read otherwise. */
  readonly buildable: (tag: object) => LayeredService | undefined
  /** What its builds read anything else from, its Subscriber, if any, asked first. */
  readonly outer: Context.Context<never>
  /** Where everything it builds lives. */
  readonly scope: Scope.Scope
  /** A service's layer as it is built: what more it is handed (props, for the harness). */
  readonly around: (layer: Layer.Layer<unknown>, service: LayeredService) => Layer.Layer<unknown>
  /** Built through a memo map but for those it builds anew (providersLayer); each anew unset. */
  readonly shared?: Shared
}

/**
 * `first` built in `scope` over `outer`, each over the ones built so far, and any class
 * `buildable` answers for, read in one of their builds and not built yet, built first, its own
 * reads the same way (a cycle fails, naming it); a read of anything else asks `outer`'s
 * Subscriber, if it holds one (an open node's: the tree's shared services), else reads the context.
 */
const builtOnDemand = ({ first, ...builder }: OnDemand): Context.Context<never> => {
  const building = onDemand(builder)
  first.forEach(building.provide)
  return building.made()
}

/** An on-demand builder: what it is asked for built, and what it built so far. */
interface Building {
  /** `service` built, if it is not yet, and every class its build reads that it builds, first. */
  readonly provide: (service: LayeredService) => void
  /** What it built so far. */
  readonly made: () => Context.Context<never>
}

/**
 * A builder of services in `scope` over `outer`, each over the ones built so far, any class
 * `buildable` answers for, read in one of their builds and not built yet, built first, its own
 * reads the same way (a cycle fails, naming it); a read of anything else asks `outer`'s
 * Subscriber, if it holds one, else reads the context. It keeps what it built, so a later ask
 * (a harness's descendant drawn late) builds over it.
 */
const onDemand = ({ buildable, outer, scope, around, shared }: Builder): Building => {
  const made = Effect.runSync(Ref.make(Context.empty()))
  // The keys being made, the outermost first: what a cycle is read off.
  const providing = Effect.runSync(Ref.make<ReadonlyArray<string>>([]))
  const above = Context.getOption(outer, Subscriber)
  function provided(service: LayeredService): void {
    if (Effect.runSync(Ref.get(made)).mapUnsafe.has(service.key)) return
    const stack = Effect.runSync(Ref.get(providing))
    if (stack.includes(service.key)) throw cycleError(stack, service.key)
    Effect.runSync(Ref.set(providing, [...stack, service.key]))
    try {
      const over = Context.add(
        Context.merge(outer, Effect.runSync(Ref.get(made))),
        Subscriber,
        subscribe,
      )
      // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a service's layer, its requirements met by the context made so far, the outer one's and the others made on demand, or its build fails, naming one
      const layer = around(service.layer as Layer.Layer<unknown>, service)
      const context = Effect.runSync(
        (shared === undefined || shared.fresh.has(service.key)
          ? Layer.buildWithScope(layer, scope)
          : Layer.buildWithMemoMap(layer, shared.memoMap, scope)
        ).pipe(Effect.provideContext(over)),
      )
      Effect.runSync(Ref.update(made, (so) => Context.merge(so, context)))
    } finally {
      Effect.runSync(Ref.set(providing, stack))
    }
  }
  // A class it builds, built first if it is not yet; anything else the Subscriber above's, if any.
  function subscribe(tag: object): Option.Option<unknown> {
    const service = buildable(tag)
    if (service === undefined) return Option.flatMap(above, (subscribed) => subscribed(tag))
    provided(service)
    return Option.fromNullishOr(Effect.runSync(Ref.get(made)).mapUnsafe.get(service.key))
  }
  return { provide: provided, made: () => Effect.runSync(Ref.get(made)) }
}

/**
 * A TestRoot over `layer` as a component a test draws in: `render(ui, { wrapper:
 * testRootWith(services.layer) })`.
 */
export const testRootWith = <ROut>(layer: Layer.Layer<ROut>) =>
  function ServicesRoot({ children }: { readonly children?: ReactNode }): JSX.Element {
    return createElement(TestRoot, { layer }, children)
  }

// The standalone harness: the last step of a story's or a test's pipe over a composed component,
// drawing it alone (modules/compose/withComponentProviders.tsx' "Drawing a composition off-tree"),
// rather than rendering the app's root to discover a component's ancestry at runtime. It builds
// the services of the components the story names off-tree (withOffTreeComponent) from their own
// pipes, with their components' options.

/** The props a component takes from its caller. */
type CallerProps<C> = C extends ComponentType<infer P> ? P : never

/**
 * A standalone drawing's root: the app's, as its entry draws it (a consumer next to main.tsx),
 * a root runtime of makeAtomRoot's over a memo map of its own and effect-atom's registry over the
 * same (AtomServiceRoot); one a drawing, so no story shares another's services, and let go by its
 * ServiceRoot as it unmounts, as a TestRoot's is. The root holds the framework's own parts alone,
 * so a story needs nothing of the app's beyond what its components declare; a test's stand-ins
 * (`doubles`), which no app holds, besides.
 */
function StandaloneRoot({
  doubles,
  children,
}: {
  readonly doubles: Layer.Layer<never>
  readonly children?: ReactNode
}): JSX.Element {
  // Its runtime the ServiceRoot's inside AtomServiceRoot, which lets it go (TestRoot's, above).
  const [made] = useState(() => {
    const memoMap = Layer.makeMemoMapUnsafe()
    return { memoMap, root: atomRootOver(memoMap, doubles) }
  })
  return createElement(AtomServiceRoot, { root: made.root, memoMap: made.memoMap }, children)
}

/** What standalone is handed. */
export interface StandaloneOptions {
  /**
   * A test's stand-ins at the drawing's root (a recorder, a fake clock): what no app's root holds.
   * The app's own part (its configuration, its transports) is what its components declare
   * (withRootProviders, a service's providers), never here.
   */
  readonly layer?: Layer.Layer<never>
}

/**
 * standalone: `component` drawn alone, as a story or a test draws it, `pipe(ThemeEditor,
 * withOffTreeComponent(ArticlePage, { id: "p1" }), standalone())`: a root of its own, the app's
 * (StandaloneRoot), and above the component the services of each component its story names off-tree,
 * as that component provides them in the app (placeOffTree): its component services handed the
 * props it is given, its shared services held with its options and its includeIf. What the
 * component and the components drawn inside it read from above is found there, the components
 * named outermost first. Refused by type until that covers what the component and the components
 * named read from above (OffTreeReady; each named in front of what reads from it, withOffTreeComponent's
 * step); what a component drawn inside it reads from above no type sees, so a component it lacks
 * fails its service's build as that one is drawn, naming the composition to add, and the lint rule
 * standalone-covers-descendants names it. Its root holds effect-atom's registry, as the app's does,
 * and a test's stand-ins (`options.layer`).
 */
const drawnAlone =
  (doubles: Layer.Layer<never>) =>
  <C extends ComponentType<never>>(
    component: C & OffTreeReady<C>,
  ): FunctionComponent<CallerProps<C>> => {
    const offTree = offTreeOf(component)
    // Each component named off-tree as the story draws it in its place: made once a story.
    const twins = offTree.components.map(offTreeTwin)
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the component drawn with its caller's props, which its type takes
    const drawn = component as unknown as ComponentType<object>
    function Standalone(given: CallerProps<C>): JSX.Element {
      return createElement(
        StandaloneRoot,
        { doubles },
        createElement(OffTreeNodes, {
          components: offTree.components,
          twins,
          // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the caller's props of the component, which its type takes
          caller: given as object,
          component: drawn,
        }),
      )
    }
    const name: unknown = Reflect.get(component, "displayName")
    // React's tools name the component by it.
    Reflect.defineProperty(Standalone, "displayName", {
      value: `standalone(${typeof name === "string" ? name : component.name})`,
    })
    return Standalone
  }

/** standalone's step: what it closes the pipe with (drawnAlone), a test's stand-ins at its root. */
export const standalone = (options: StandaloneOptions = {}): ReturnType<typeof drawnAlone> =>
  drawnAlone(options.layer ?? Layer.empty)

/**
 * The components a standalone drawing's story names off-tree, each drawn in its place as its twin
 * (offTreeTwin: its composition, drawing what the story draws inside it in place of its view), one
 * inside another in the order the story names them, outermost first, `component` drawn with
 * `caller` inside the last. Each a composition placed in the frames, as an ancestor is in the
 * app, its stub its props: its services made as it draws, kept while it is drawn and let go after,
 * once a drawing under StrictMode too, and following its props (its withProps' stream).
 */
function OffTreeNodes({
  components,
  twins,
  caller,
  component: Drawn,
}: {
  readonly components: ReadonlyArray<OffTreeComponent>
  readonly twins: ReadonlyArray<ComponentType<object>>
  readonly caller: object
  readonly component: ComponentType<object>
}): ReactNode {
  return components.reduceRight<ReactNode>(
    (inside, { props, changes }, at) =>
      createElement(
        OffTreeInsideContext,
        { value: inside },
        createElement(OffTreeParent, { twin: twins[at] ?? Drawn, props, changes }),
      ),
    createElement(Drawn, caller),
  )
}

/**
 * What draws a component named off-tree: its props, the story's stub, changed by its stream of
 * them as a parent drawing it again would (withOffTreeComponent's `changes`).
 */
function OffTreeParent({
  twin: Twin,
  props: given,
  changes,
}: {
  readonly twin: ComponentType<object>
  readonly props: object
  readonly changes: ((props: object) => Stream.Stream<object, unknown>) | undefined
}): ReactNode {
  // One a drawing, StrictMode's double render included (React 19 keeps one state across it).
  const [props] = useState(() => changingProps(given, changes))
  return createElement(Twin, useSyncExternalStore(props.subscribe, props.current))
}

/** Props a stream changes: what they are now, and a subscription to their changes. */
interface ChangingProps {
  readonly current: () => object
  readonly subscribe: (listener: () => void) => () => void
}

/**
 * `given`, changed by `changes`, a stream made from them, run while anything is subscribed and
 * stopped with the last subscriber; started again from the props as they are when one subscribes
 * again (StrictMode's remount), as a parent's interval in an effect would be. (A story hidden by
 * React's Activity is not shown again: its root, inside it, lets its runtime go as its effects
 * are cleaned up.)
 */
const changingProps = (
  given: object,
  changes: ((props: object) => Stream.Stream<object, unknown>) | undefined,
): ChangingProps => {
  const current = MutableRef.make(given)
  const listeners = MutableRef.make<ReadonlyArray<() => void>>([])
  const running = MutableRef.make(Option.none<Fiber.Fiber<void>>())
  const changed = (props: object): void => {
    MutableRef.set(current, props)
    MutableRef.get(listeners).forEach((listener) => {
      listener()
    })
  }
  const started = (): void => {
    if (changes === undefined || Option.isSome(MutableRef.get(running))) return
    const fiber = Effect.runFork(
      changes(MutableRef.get(current)).pipe(
        Stream.runForEach((props) =>
          Effect.sync(() => {
            changed(props)
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            console.error(
              `withOffTreeComponent's changes of its props failed; they stay as they were.\n${Cause.pretty(cause)}`,
            )
          }),
        ),
      ),
    )
    MutableRef.set(running, Option.some(fiber))
  }
  const stopped = (): void => {
    Option.map(MutableRef.get(running), (fiber) => Effect.runFork(Fiber.interrupt(fiber)))
    MutableRef.set(running, Option.none())
  }
  return {
    current: () => MutableRef.get(current),
    subscribe: (listener) => {
      MutableRef.update(listeners, (all) => [...all, listener])
      started()
      return () => {
        MutableRef.update(listeners, (all) => all.filter((one) => one !== listener))
        if (MutableRef.get(listeners).length === 0) stopped()
      }
    },
  }
}

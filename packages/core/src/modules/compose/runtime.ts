import {
  Channel,
  Context,
  Effect,
  Exit,
  Fiber,
  Layer,
  MutableHashMap,
  MutableList,
  MutableRef,
  Option,
  Ref,
  Scheduler,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import type { ServiceRuntime } from "#generated/serviceRuntime"

export type { ServiceRuntime } from "#generated/serviceRuntime"

// The atoms runtime a service's make reads (ScopedRuntime, below), one a component instance, so
// every atom inside is built on top of it and keeps effect-atom's own API, each method answering an
// Effect the make yields, so the services its atoms read reach its type:
//
//   Service<X>()("X", Effect.gen(function* () {
//     const runtime = yield* ScopedRuntime
//     const lists = yield* runtime.atom(Effect.map(CatalogService, (catalog) => catalog.lists))
//     ...
//   }))
//
// effect-atom's own runtime API, `atom`, `fn`, `pull` and `subscriptionRef` with their arguments,
// each answering an Effect of the atom it makes, so what the atom's Effect or Stream requires joins
// make's requirements as make's own reads do: one inferred set, whether make or its atoms read it.
// Its type is generated from effect-atom's AtomRuntime as the installed effect declares it
// (scripts/generate.ts into .generated/serviceRuntime.d.ts) rather than written out by hand, and
// every method its runtime's prototype has is handed on.
// Its atoms run over the services the build sees as make runs (the root's, the ancestors', the
// shared services its component declares, held for the service's life; in a shared service's
// build, its read hook too, so an atom's read of a shared service is a subscription held for that
// service's life), the app's Reactivity (refresh keys shared with every other runtime) and each
// atom's own scope; no memo map.
//
// Beside them it hands on the Atom module's own constructors, for atoms used synchronously, each
// answering an Effect of what it makes as the runtime's methods do: `yield* runtime.make(0)` is
// effect-atom's `Atom.make(0)`, a Writable of a number, and a function of get or a writable as
// plain, so a component's service makes every atom through its runtime (no-plain-atoms) and its
// synchronous atoms stay synchronous. A SubscriptionRef handed to `subscriptionRef` directly makes
// a plain Writable, as Atom.subscriptionRef does; `family`'s members are made by an Effect (a
// runtime's constructor) under make's services. Its whole type is generated from effect-atom's
// declarations, so the two never diverge.
//
// Under it is no runtime effect-atom's factory makes: that keeps each runtime's layer in a
// keep-alive atom no registry lets go, so one a component instance would stay behind. It is
// effect-atom's runtime prototype with its value the services, its methods reading it as a
// runtime's do.

/**
 * A runtime of effect-atom's whose value is the app's Reactivity alone, built through the
 * registry's memo map as effect-atom's default runtime builds it, so it is the same instance: what
 * every service's runtime takes its Reactivity from. One a registry.
 */
const REACTIVITY = Atom.context({ memoMap: Atom.runtime.memoMap })(Layer.empty)

/** effect-atom's runtime prototype: `atom`, `fn`, `pull`, `subscriptionRef`, `subscribable`. */
const RUNTIME = Reflect.getPrototypeOf(REACTIVITY)

/**
 * The build's services as atoms are given them: without the build's own scope (effect-atom gives
 * each atom a scope of its own) and without any memo map. An atom reads what it shares with
 * `yield*` from this context; a layer it builds for a resource of its own (Layer.build,
 * Effect.provide) starts from a map of its own, so it is the atom's alone. Without the tree's
 * PreventSchedulerYield either: the tree builds and closes with no automatic yield (tree/scopes.ts'
 * `synchronous`), which the build's context would carry into every atom's run, so an atom's work
 * resumed after an async step would run to its end in one go; an atom's run yields as Effect's
 * fibers do (the registry runs its first part at once either way).
 */
const forAtoms = <R>(services: Context.Context<R>): Context.Context<R> =>
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the same services less the build's scope, memo map and yield setting, which no atom's Effect requires of them
  Context.omit(
    Scope.Scope,
    Layer.CurrentMemoMap,
    Scheduler.PreventSchedulerYield,
  )(services) as Context.Context<R>

/**
 * The app's Reactivity as atoms are given it: what the Reactivity runtime built, without the
 * registry's memo map, which its build adds (and which would carry the app's map into every atom).
 */
const reactivityOf = (context: Context.Context<never>): Context.Context<never> =>
  Context.omit(Layer.CurrentMemoMap)(context)

/** An own, enumerable field, as effect-atom's factory sets a runtime's (an atom spread keeps it). */
const field = (value: unknown): PropertyDescriptor => ({
  value,
  enumerable: true,
  writable: true,
  configurable: true,
})

/** An atoms runtime of effect-atom's over `services`: its value them and the app's Reactivity. */
const runtimeOver = <R>(services: Context.Context<R>): Atom.AtomRuntime<R> => {
  const given = forAtoms(services)
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- effect-atom's runtime prototype and the fields its factory sets on a runtime, its value the services
  return Object.create(RUNTIME, {
    keepAlive: field(false),
    lazy: field(true),
    refresh: field(undefined),
    factory: field(Atom.runtime),
    layer: field(Atom.make(Layer.succeedContext(given))),
    read: field((get: Atom.AtomContext) => {
      const base = get(REACTIVITY)
      return AsyncResult.isSuccess(base)
        ? AsyncResult.success(Context.merge(reactivityOf(base.value), given))
        : base
    }),
  }) as Atom.AtomRuntime<R>
}

// An atom's run bound to the instance that made it. effect-atom lets a node go on its own next
// task, and only once nothing reads it: an instance's atoms would run on past the instance's close,
// after its make's finalizers and the shared services it was built over had closed, and for good
// when something outside the instance still read one. Each run of an Effect or a Stream an atom of
// the instance makes (the runtime's `atom`, `fn` and `make` of one) is bound to the instance's
// scope, the one its service's layer is built in. A run's own finalizers go to a scope of its own
// (closed when the run ends, as effect-atom's would be, or when the instance closes), and the
// instance keeps its live runs: as it closes, one finalizer of its scope (forked from it at the
// first run, so after its make's finalizers, and run before them) interrupts each and closes its
// scope, in a fiber of its own as a run's finalizers may wait and the tree closes an instance
// synchronously. One for all its runs: a finalizer each, hundreds on a large instance, would make
// the close run long enough for Effect to yield part way, which a synchronous close cannot. A run
// asked for once the instance's scope is closing is refused, failing naming the service, so an atom
// something outside still reads runs nothing over what is gone. Synchronous atoms (a value, a
// function of get answering one) hold nothing to stop and are left alone.
//
// `pull` and `subscriptionRef` are bound too. A Stream's run is not kept by the fiber that started
// it alone: a `pull` atom's later pulls each run in a fiber of effect-atom's own, so a Stream is
// bound pull by pull: its scope (a fork of the one its consumer runs it in) is among the instance's
// live runs, and so is each pull's fiber while it pulls, a pull asked once the instance is closing
// refused. A `subscriptionRef` would keep its `changes` subscription and take writes after the
// close: its atom's own life (effect-atom's lifetime, its subscription's finalizers among it) is
// ended as the instance closes, and a read or a write after is refused (boundSubscription). A run
// made `uninterruptible` (effect-atom's option, which it never interrupts, letting it finish
// unseen) is not interrupted either: the close waits for it to end, then closes its scope, before
// the make's finalizers.

/**
 * What binds a service instance's atoms to it: the service's key, the scope its layer is built in
 * (none outside a layer's build) and the atoms its runtime made, for kept.ts' check of who still
 * reads them once it is gone.
 */
export interface Bound {
  readonly key: string
  readonly scope: Scope.Scope | undefined
  /**
   * The atoms its runtime made, appended in place (a list in a Ref, as Service.ts counts them), so
   * an instance making thousands (a family's members) does not spend its time copying.
   */
  readonly made: Ref.Ref<MutableList.MutableList<Atom.Atom<unknown>>>
  /** The instance's live runs by their ids, which its close stops. */
  readonly live: MutableHashMap.MutableHashMap<number, Run>
  /** The id the next run takes. */
  readonly ids: MutableRef.MutableRef<number>
  /** Whether its close stops them yet: its finalizer added at the first run. */
  readonly watched: MutableRef.MutableRef<boolean>
}

/**
 * A live run of an atom of an instance, what its close stops: an Effect's fiber with the scope of
 * its finalizers; a Stream's scope, and each of its pulls' fibers while it pulls; or an atom's own
 * life (`stop`, a subscriptionRef's). One made `uninterruptible` is waited for, not interrupted.
 */
interface Run {
  readonly fiber: Fiber.Fiber<unknown, unknown> | undefined
  readonly scope: Scope.Closeable | undefined
  readonly stop: (() => void) | undefined
  readonly uninterruptible: boolean
}

/** A run of nothing but what is given. */
const run = (part: Partial<Run>): Run => ({
  fiber: undefined,
  scope: undefined,
  stop: undefined,
  uninterruptible: false,
  ...part,
})

/** The binding of the instance of `key` built over `services` (its scope, its build's). */
export const boundOf = (key: string, services: Context.Context<never>): Bound => ({
  key,
  scope: Option.getOrUndefined(Context.getOption(services, Scope.Scope)),
  made: Effect.runSync(Ref.make(MutableList.make<Atom.Atom<unknown>>())),
  live: MutableHashMap.empty(),
  ids: MutableRef.make(0),
  watched: MutableRef.make(false),
})

/** `live` kept among `bound`'s live runs: its id. */
const track = (bound: Bound, live: Run): number => {
  const id = MutableRef.incrementAndGet(bound.ids)
  MutableHashMap.set(bound.live, id, live)
  return id
}

/** The run of `id` no longer among `bound`'s live runs. */
const forget = (bound: Bound, id: number): void => {
  MutableHashMap.remove(bound.live, id)
}

/** Whether `scope` is closing or closed: Effect marks it Closed before its first finalizer runs. */
const isClosing = (scope: Scope.Scope): boolean => scope.state._tag === "Closed"

/** Why a run of a gone instance's atom is refused. */
const gone = (key: string): Error =>
  new Error(
    `An atom of ${key} was asked to run after ${key} was gone: something outside the instance that made it still reads it. Read a service's atoms inside its instance (a component's view, a service built on it), or make what has to outlive it a shared service's.`,
  )

/**
 * The live runs of `bound` stopped: each run interrupted (or its atom's life ended) and its scope
 * closed, in one synchronous step however many there are, an Effect a run taking the close over
 * Effect's budget before it could yield, which the tree's synchronous close cannot have. Its
 * scopes close beside it, as their finalizers may wait (a request's or a socket's goodbye), their
 * synchronous part at once. Then the runs made uninterruptible are waited for, each scope closed as
 * its run ends: the close goes on to the make's finalizers once they have.
 */
const stopped = (bound: Bound): Effect.Effect<void> =>
  Effect.suspend(() => {
    // No run starts after (refused): what is live now is all there is to stop.
    const runs = [...MutableHashMap.values(bound.live)]
    const stopping = runs.filter((one) => !one.uninterruptible)
    stopping.forEach(({ fiber, stop }) => {
      fiber?.interruptUnsafe()
      stop?.()
    })
    stopping.forEach(({ scope }) => {
      if (scope !== undefined) Effect.runFork(Scope.close(scope, Exit.void))
    })
    const waiting = runs.filter((one) => one.uninterruptible)
    // None waited for: the close goes on in the same step, as it always did.
    return waiting.length === 0
      ? Effect.void
      : Effect.forEach(
          waiting,
          ({ fiber, scope }) =>
            Effect.andThen(
              fiber === undefined ? Effect.void : Fiber.await(fiber),
              scope === undefined ? Effect.void : Scope.close(scope, Exit.void),
            ),
          { concurrency: "unbounded", discard: true },
        )
  })

/**
 * The instance's close stopping its live runs, from its first run on: a fork of its scope (made
 * after its make's finalizers, so closing before them) whose one finalizer stops them (stopped).
 */
const watched = (bound: Bound, scope: Scope.Scope): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (MutableRef.getAndSet(bound.watched, true)) return
    const watch = yield* Scope.fork(scope, "sequential")
    yield* Scope.addFinalizer(watch, stopped(bound))
  })

/**
 * `effect`, a run of an atom of `bound`'s instance: refused once the instance is closing; else run
 * with a scope of its own for its finalizers, closed when effect-atom ends the run (the atom's own
 * scope closing) or, the run interrupted first, as the instance closes. Made `uninterruptible`, it
 * stays among the live runs until its fiber ends, whenever effect-atom lets it go, so the
 * instance's close waits for it.
 */
const boundEffect = <A, E, R>(
  bound: Bound,
  scope: Scope.Scope,
  effect: Effect.Effect<A, E, R>,
  uninterruptible: boolean,
): Effect.Effect<A, E, Exclude<R, Scope.Scope>> =>
  Effect.suspend(() =>
    isClosing(scope)
      ? Effect.die(gone(bound.key))
      : Effect.gen(function* () {
          yield* watched(bound, scope)
          const lifetime = yield* Effect.serviceOption(Scope.Scope)
          const own = yield* Scope.make("sequential")
          const [fiber, id] = yield* Effect.withFiber((current) =>
            Effect.succeed([
              current,
              track(bound, run({ fiber: current, scope: own, uninterruptible })),
            ] as const),
          )
          const over = Effect.sync(() => {
            // An uninterruptible one once its fiber has ended too, whenever that is.
            if (uninterruptible)
              fiber.addObserver(() => {
                forget(bound, id)
              })
            else forget(bound, id)
          })
          if (Option.isSome(lifetime))
            yield* Scope.addFinalizer(
              lifetime.value,
              Effect.andThen(over, Scope.close(own, Exit.void)),
            )
          return yield* Effect.provideService(effect, Scope.Scope, own)
        }),
  )

/**
 * `pull`, a pull of a Stream of `bound`'s instance: refused once the instance is closing, its fiber
 * among the instance's live runs while it pulls, so the close interrupts it.
 */
const boundPull = <A, E, R>(
  bound: Bound,
  scope: Scope.Scope,
  pull: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.suspend(() =>
    isClosing(scope)
      ? Effect.die(gone(bound.key))
      : Effect.withFiber((fiber) => {
          const id = track(bound, run({ fiber }))
          return Effect.ensuring(
            pull,
            Effect.sync(() => {
              forget(bound, id)
            }),
          )
        }),
  )

/**
 * `stream`, a run of an atom of `bound`'s instance, pull by pull: refused once the instance is
 * closing; its scope (a fork of the one it is run in, so closed as its consumer lets it go) among
 * the instance's live runs, closed as the instance closes, and each pull bound (boundPull). A
 * `pull` atom's pulls each run in a fiber of effect-atom's own, which the fiber that started the
 * stream never covers.
 */
const boundStream = <A, E, R>(
  bound: Bound,
  scope: Scope.Scope,
  stream: Stream.Stream<A, E, R>,
): Stream.Stream<A, E, R> =>
  Stream.fromChannel(
    Channel.fromTransform((_upstream, consumer) =>
      Effect.suspend(() =>
        isClosing(scope)
          ? Effect.die(gone(bound.key))
          : Effect.gen(function* () {
              yield* watched(bound, scope)
              const own = yield* Scope.fork(consumer, "sequential")
              const id = track(bound, run({ scope: own }))
              yield* Scope.addFinalizer(
                own,
                Effect.sync(() => {
                  forget(bound, id)
                }),
              )
              const pull = yield* Channel.toPullScoped(Stream.toChannel(stream), own)
              // The channel's pull, an Effect, is what the transform answers.
              // @effect-diagnostics-next-line returnEffectInGen:off
              return boundPull(bound, scope, pull)
            }),
      ),
    ),
  )

/**
 * What an atom of `bound`'s instance is made from, bound to the instance (`bound`'s scope): an
 * Effect's or a Stream's run, or a function's (of get, of an argument and get) whose answer is one;
 * a SubscriptionRef and anything else as it is. `uninterruptible`, the atom's option of that name.
 */
const boundRun = (bound: Bound, made: unknown, uninterruptible: boolean): unknown => {
  const { scope } = bound
  if (scope === undefined || SubscriptionRef.isSubscriptionRef(made)) return made
  // An atom's Effect as effect-atom is handed it, typed by the runtime's generated signatures.
  // @effect-diagnostics-next-line anyUnknownInErrorContext:off
  if (Effect.isEffect(made)) return boundEffect(bound, scope, made, uninterruptible)
  if (Stream.isStream(made)) return boundStream(bound, scope, made)
  return isCallable(made)
    ? (...args: ReadonlyArray<unknown>): unknown => boundRun(bound, made(...args), uninterruptible)
    : made
}

/** Whether an atom's options (what a constructor takes after what it is made from) make it uninterruptible. */
const uninterruptibleIn = (options: unknown): boolean =>
  typeof options === "object" &&
  options !== null &&
  Reflect.get(options, "uninterruptible") === true

/** `call` with its first argument, what an atom is made from, bound to `bound`'s instance. */
const boundFirst =
  (bound: Bound, call: Callable): Callable =>
  (...args) => {
    if (args.length === 0) {
      const curried = call()
      // A runtime's method called with nothing (`fn<Arg>()`) answers one taking it.
      return isCallable(curried) ? boundFirst(bound, curried) : curried
    }
    const [made, ...rest] = args
    return call(boundRun(bound, made, uninterruptibleIn(rest[0])), ...rest)
  }

/** An atom's own life, effect-atom's (its read's context), ended: what it holds let go and its updates refused. */
const ended = (get: Atom.AtomContext): void => {
  // effect-atom's own disposal of a read's context, which it runs as it lets the node go; not
  // declared on its type (AtomContext), so read off the object.
  const dispose: unknown = Reflect.get(get, "dispose")
  if (typeof dispose !== "function")
    throw new TypeError(
      "@react-runtime/core: effect-atom's atom context has no dispose: the installed effect changed how an atom's read ends.",
    )
  Reflect.apply(dispose, get, [])
}

/**
 * A subscriptionRef's atom of `bound`'s instance, bound to it whole (not only the Effect making its
 * ref, so its `changes` subscription runs on, and a write lands, after the instance has closed):
 * each read's own life (effect-atom's, holding the subscription) is among the instance's live runs
 * and ended as the instance closes, and a read or a write once it is closing is refused, naming the
 * service, as a run is. A ref given directly likewise. The atom keeps effect-atom's own read and
 * write, called as they are.
 */
const boundSubscription = (bound: Bound, made: unknown): unknown => {
  const { scope } = bound
  if (scope === undefined || !Atom.isAtom(made) || !Atom.isWritable(made)) return made
  const { read, write } = made
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the atom as effect-atom made it, its read and write ours over its own
  return Object.assign(Object.create(Reflect.getPrototypeOf(made)) as object, {
    ...made,
    read: (get: Atom.AtomContext): unknown => {
      if (isClosing(scope)) throw gone(bound.key)
      Effect.runSync(watched(bound, scope))
      const id = track(
        bound,
        run({
          stop: () => {
            ended(get)
          },
        }),
      )
      get.addFinalizer(() => {
        forget(bound, id)
      })
      return read(get)
    },
    write: (context: Atom.WriteContext<unknown>, value: unknown): void => {
      if (isClosing(scope)) throw gone(bound.key)
      write(context, value)
    },
  })
}

/** What a runtime's method made, bound further where the method's own binding falls short. */
const AFTER: ReadonlyMap<string, (bound: Bound, made: unknown) => unknown> = new Map([
  ["subscriptionRef", boundSubscription],
])

/** `made`, noted among the atoms `bound`'s instance made when it is one. */
const noted = (bound: Bound | undefined, made: unknown): unknown => {
  if (bound !== undefined && Atom.isAtom(made)) MutableList.append(Ref.getUnsafe(bound.made), made)
  return made
}

/** A function, called with what it is handed: a function of the Atom module. */
type Callable = (...args: ReadonlyArray<unknown>) => unknown

/** Whether a value is a function, called as it is declared. */
const isCallable = (value: unknown): value is Callable => typeof value === "function"

/** A plain atom's prototype, effect-atom's: what a runtime's prototype has beside its methods. */
const ATOM = Reflect.getPrototypeOf(Atom.readable(() => undefined))

/**
 * The methods of effect-atom's runtime (atom, fn, pull, subscriptionRef in effect 4.1.5): its
 * prototype's functions a plain atom's has not, so one effect-atom adds is handed on too, as the
 * generated ServiceRuntime has it.
 */
const METHODS: ReadonlyArray<string> =
  RUNTIME === null || ATOM === null
    ? []
    : Object.keys(RUNTIME).filter(
        (key) => typeof Reflect.get(RUNTIME, key) === "function" && !Reflect.has(ATOM, key),
      )

/** A function answering an Effect of what it makes, made as it runs; called with nothing, a function answering one (`fn<Arg>()`). */
const effectsOf =
  (call: (...args: ReadonlyArray<unknown>) => unknown, bound?: Bound) =>
  (...args: ReadonlyArray<unknown>): unknown =>
    args.length === 0
      ? // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a runtime's method called with nothing answers a function (the curried `fn<Arg>()`)
        effectsOf(call() as (...args: ReadonlyArray<unknown>) => unknown, bound)
      : Effect.sync(() => noted(bound, call(...args)))

/**
 * The Atom module's functions keeping an atom past its last reader, which the runtime does not hand
 * on (scripts/generate.ts leaves them out of ServiceRuntime). effect-atom never lets go of an atom
 * made keepAlive (setIdleTTL's until its time runs out), nor of anything it reads: one of an
 * instance would stay in the registry once the instance was gone, with what it read, a refresh key
 * would run it again only to be refused (boundEffect), and kept.ts would name it as read outside
 * the instance. A service's atoms live as long as its instance (kept.ts), `releaseWhenUnread`
 * letting one go sooner; kept.ts refuses one made so by hand.
 */
const OUTLIVING: ReadonlySet<string> = new Set(["keepAlive", "setIdleTTL"])

/** The Atom module's functions, by name: its constructors among them, which the runtime hands on. */
const ATOM_FUNCTIONS: ReadonlyArray<readonly [string, Callable]> = Object.entries(Atom).flatMap(
  ([key, value]: readonly [string, unknown]) =>
    isCallable(value) && !METHODS.includes(key) && !OUTLIVING.has(key)
      ? [[key, value] as const]
      : [],
)

/**
 * A family of atoms, each made by the Effect `f` answers for its argument under make's services:
 * Atom.family over the runtime's constructors, as the generated type writes it (a factory of what
 * its argument makes; scripts/generate.ts's FACTORIES).
 */
const family = <Arg, T extends object, R>(
  f: (arg: Arg) => Effect.Effect<T, never, R>,
): Effect.Effect<(arg: Arg) => T, never, R> =>
  Effect.map(Effect.context<R>(), (context) =>
    Atom.family((arg: Arg) => Effect.runSync(Effect.provideContext(f(arg), context))),
  )

/**
 * Atom.make over make's services, an async result when needed and a sync result when possible: a
 * value Atom.make's state, a Writable of it; anything it runs (a function of get, an Effect, a
 * Stream) the runtime's `atom`, whose dispatch (effect-atom's makeRead, Atom.make's own) makes a
 * function's plain value plain and an Effect's or a Stream's an AsyncResult, the Effect run over
 * the services.
 */
const makeOver =
  <R>(runtime: Atom.AtomRuntime<R>, bound?: Bound): Callable =>
  (...args) => {
    const [made, ...rest] = args
    const runs = typeof made === "function" || Effect.isEffect(made) || Stream.isStream(made)
    const maker: unknown = runs ? Reflect.get(runtime, "atom") : Atom.make
    if (!isCallable(maker)) return
    return runs
      ? Reflect.apply(maker, runtime, [
          bound === undefined ? made : boundRun(bound, made, uninterruptibleIn(rest[0])),
          ...rest,
        ])
      : Reflect.apply(maker, Atom, args)
  }

// A make reads its runtime as it reads its props, from the context rather than as a factory's
// argument: `const runtime = yield* ScopedRuntime`, a make an Effect in every form. The factory
// (Service.ts) provides it to each build, so it is no requirement of the service's layer; outside a
// make it stays one, which no layer meets, so a type error says where it was read. A helper Effect
// a make yields reads it as the make does, nothing handed down. An atom's own Effect finds a
// refusing runtime there: its atoms would be made at each of its runs, each noted among its
// instance's for good.

/**
 * The atoms runtime of the service whose make reads it (`const runtime = yield* ScopedRuntime`):
 * effect-atom's runtime over the services its build sees, scoped to the instance (its atoms' runs
 * bound to it), each method answering an Effect of the atom it makes (ServiceRuntime). The service's
 * factory provides it, so it is left out of the service's layer's requirements; in its atoms' runs
 * it refuses to make atoms.
 */
export class ScopedRuntime extends Context.Service<ScopedRuntime, ServiceRuntime>()(
  "@react-runtime/core/compose/runtime/ScopedRuntime",
) {}

/**
 * What an atom of the service of `key` finds as its ScopedRuntime: every member of a runtime
 * refusing, naming the service (a curried `fn<Arg>()` refusing once it is handed its function).
 * One a service class.
 */
export const refusingRuntime = (key: string): ServiceRuntime => {
  const refusal = Effect.suspend(() =>
    Effect.die(
      new Error(
        `An atom of ${key} made an atom through its ScopedRuntime: a service makes its atoms as its make runs (yield* ScopedRuntime in the make, or in an Effect the make yields), never in an atom's run, whose atoms would be made at each run.`,
      ),
    ),
  )
  const refuse: Callable = (...args) => (args.length === 0 ? refuse : refusal)
  const names = [...ATOM_FUNCTIONS.map(([name]) => name), ...METHODS, "make", "family"]
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- every member a runtime has (serviceRuntime's), each refusing
  return Object.fromEntries(names.map((name) => [name, refuse])) as unknown as ServiceRuntime
}

/**
 * The runtime of the instance whose build sees `services`, bound to it (`bound`): what its make is
 * provided as ScopedRuntime, its atoms finding `refusing` there.
 */
export const runtimeFor = (
  services: Context.Context<never>,
  bound: Bound,
  refusing: ServiceRuntime,
): ServiceRuntime => serviceRuntime(Context.add(services, ScopedRuntime, refusing), bound)

/**
 * The runtime a service's make reads (runtimeFor), over the services its build sees (`services`): each
 * method of effect-atom's runtime and each function of the Atom module, answering an Effect of what
 * it makes (ServiceRuntime); `make` over the services, and `family`. With `bound`, the instance's
 * binding: what its atoms run is bound to the instance, and the atoms it makes are noted.
 */
export const serviceRuntime = <R>(services: Context.Context<R>, bound?: Bound): ServiceRuntime => {
  const runtime = runtimeOver(services)
  /**
   * A method of effect-atom's runtime called on it, what it makes from bound to the instance, and
   * what it makes bound further where that falls short (AFTER: a subscriptionRef's).
   */
  const method =
    (key: string): Callable =>
    (...args) => {
      const own: unknown = Reflect.get(runtime, key)
      if (!isCallable(own)) return
      const called: Callable = (...given) => Reflect.apply(own, runtime, given)
      if (bound === undefined) return Reflect.apply(called, undefined, args)
      const made = Reflect.apply(boundFirst(bound, called), undefined, args)
      const after = AFTER.get(key)
      return after === undefined ? made : after(bound, made)
    }
  const members: ReadonlyArray<readonly [string, unknown]> = [
    ...ATOM_FUNCTIONS.map(([key, made]) => [key, effectsOf(made, bound)] as const),
    ...METHODS.map((key) => [key, effectsOf(method(key), bound)] as const),
    ["make", effectsOf(makeOver(runtime, bound), bound)] as const,
    ["family", family] as const,
  ]
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- effect-atom's runtime's methods and the Atom module's functions, typed by the ServiceRuntime generated from their declarations
  return Object.fromEntries(members) as unknown as ServiceRuntime
}

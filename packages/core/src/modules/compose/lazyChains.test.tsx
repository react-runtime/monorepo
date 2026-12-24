import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react"
import { Effect, Option, pipe, type Scope } from "effect"
import type { Atom } from "effect/reactivity"
import {
  createContext,
  lazy,
  Suspense,
  use,
  type ComponentType,
  type JSX,
  type LazyExoticComponent,
  type ReactNode,
} from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { standalone, TestRoot } from "#/modules/testing"
import {
  optionalService,
  Service,
  withComponentProviders,
  withOffTreeComponent,
  withRootProviders,
  ScopedRuntime,
} from "./index.ts"

// Shared services across sibling subtrees drawn lazily in a random, deterministic succession, each
// with its own dependencies, some reusable and some not, some with dependents and some without:
// no shared service is duplicated for the same dependents, and every one is cleaned up once the
// lazily drawn components have unmounted. Abstract classes at several levels, on tree and off
// tree, sibling subtrees configured differently: dependency chains are reused as far as possible,
// a variation at any depth building a new chain on top. Shared services keep state, reused ones
// propagating rebound atoms to components; a global event log tells what is called, how often and
// in which order. Run under StrictMode too, and with Fast Refresh triggering edits at random.
//
// Three levels of shared abstract services, two classes implementing each: Store (MemoryStore,
// DiskStore, reading nothing), Cache (LruCache over Store, NoCache over nothing) and Index
// (TreeIndex over Cache and Store, a diamond, FlatIndex over Cache); above them concrete shared
// services nothing reads (Ledger over Index, Audit over Store, Clock over nothing). Shelf binds one
// chain for its own service; twelve components bind their own combinations, matching Shelf's or one
// another's, or diverging at the bottom, in the middle or at the top, one reading LruCache and one
// MemoryStore directly by their classes, two reading Shelf's service from above, four drawing a
// lazily loaded child of another combination below them. Every instance names its chain, spelled
// out from what it read (`ledger of tree index over lru cache over memory store beside memory
// store`), and keeps a count, an atom made through its runtime, which a function atom of its own
// adds one to. Everything goes into one log, in order: each instance built (its chain, the ids it
// read, the run of the module making it), its count bumped, closed; each component's service
// reading its instances, and letting go.
//
// The code is laid out as an app's is, in modules a dev server runs again on an edit: shared.ts
// holds the shared services; each component (and Shelf) has a service file, its component service,
// and a component file, its view and composition. Each is made here by a function, its run: a run
// makes its classes and components anew, and registers its components as Vite's React plugin does,
// so Fast Refresh, its runtime attached to React as a dev server attaches it, swaps them. An edit
// runs a module again and those an edit of it runs again in a dev server: a component file alone;
// a service file and its component (Shelf's, the two reading its service from above too);
// shared.ts and every service and component file, as none of those is a boundary Fast Refresh stops
// at but the component files.
//
// A seeded sequence draws and takes away siblings, a few at a time, edits a module now and then (in
// the modes with Fast Refresh), bumps an instance through a component's button, and sometimes waits
// past the scope tree's letting go. At every step: each component reads its combination's chain,
// from instances alive, built by the newest shared.ts, through its newest service, drawn by its
// newest view; no instance was ever built while one of its chain from the same shared.ts was alive,
// so a chain is reused wherever one alive matches and built where it diverges, at any depth (f's
// Audit, kept alive as f's keep says, one instance whatever it keeps: reused while one is alive,
// kept by the root once f holds it keeping it, its keep turning making nothing again);
// what was built is read;
// every button shows its instance's bumps, in every component reading it, a component drawn later
// included, an instance built anew from none. After a wait, exactly what is read or kept alive is
// alive. At the end, every instance closed, each once. In the app's tree, Shelf drawn above
// the siblings, and in a story, Shelf named off-tree; as drawn, under StrictMode, with Fast Refresh,
// and with both.

/** The refresh runtime's calls a dev server makes (@vitejs/plugin-react's refresh-runtime.js). */
interface RefreshRuntime {
  readonly injectIntoGlobalHook: (globalObject: typeof globalThis) => void
  readonly register: (type: unknown, id: string) => void
  readonly registerExportsForReactRefresh: (filename: string, moduleExports: object) => void
  readonly validateRefreshBoundaryAndEnqueueUpdate: (
    id: string,
    prevExports: object,
    nextExports: object,
  ) => string | undefined
}

// Attached to React before React DOM loads, which reads it as it starts: Testing Library, and
// React DOM with it, imported after (compose/refresh.test.tsx does the same).
const RUNTIME = "/@react-refresh"
// oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the plugin's own runtime, typed by the calls above
const Refresh = (await import(/* @vite-ignore */ RUNTIME)) as RefreshRuntime
Refresh.injectIntoGlobalHook(globalThis)
const { act, cleanup, fireEvent, render, screen } = await import("@testing-library/react")

/** What the services below tell, in order. */
type Told =
  | {
      readonly type: "built"
      readonly id: string
      readonly name: string
      readonly run: number
      readonly reads: ReadonlyArray<string>
    }
  | { readonly type: "bumped"; readonly id: string; readonly name: string }
  | { readonly type: "closed"; readonly id: string; readonly name: string }
  | {
      readonly type: "read" | "unread"
      readonly label: string
      readonly run: number
      readonly ids: ReadonlyArray<string>
    }

/** The log: every event of every service, in order. */
const told = vi.fn<(event: Told) => void>()

/** What every shared service is: its instance's id, its chain's name, its count and its bump. */
interface Made {
  // Read as they are called (an abstract service's shape holds atoms, functions and objects of
  // them, never a plain value).
  readonly id: () => string
  readonly name: () => string
  readonly count: Atom.Writable<number>
  readonly bump: Atom.Writable<unknown, unknown>
}

// The chains' names, as the services below spell them out from what they read.
const MEMORY = "memory store"
const DISK = "disk store"
const NO_CACHE = "no cache"
const CLOCK = "clock"
/** What h shows while its component is not live, Clock not held for it (includeIf). */
const NO_CLOCK = "(no clock)"
const lru = (store: string): string => `lru cache over ${store}`
const tree = (cache: string, store: string): string => `tree index over ${cache} beside ${store}`
const flat = (cache: string): string => `flat index over ${cache}`
const ledger = (index: string): string => `ledger of ${index}`
const audit = (store: string): string => `audit of ${store}`

/** shared.ts as its `run`th run makes it: every shared service, each instance telling its run. */
const sharedModule = (run: number) => {
  /** An instance named `name` over what it read, its count and bump made through its runtime. */
  const made = (
    name: string,
    ...reads: ReadonlyArray<Made>
  ): Effect.Effect<Made, never, Scope.Scope | ScopedRuntime> =>
    Effect.gen(function* () {
      const runtime = yield* ScopedRuntime
      const id = crypto.randomUUID()
      told({ type: "built", id, name, run, reads: reads.map((read) => read.id()) })
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          told({ type: "closed", id, name })
        }),
      )
      const count = yield* runtime.make(0)
      const bump = yield* runtime.fnSync((_: unknown, get) => {
        told({ type: "bumped", id, name })
        get.set(count, get(count) + 1)
      })
      return { id: () => id, name: () => name, count, bump }
    })

  /** The bottom level: a shared abstract service, and two classes reading nothing. */
  abstract class Store extends Service<Store, Made>()("compose/Store") {}
  class MemoryStore extends Service<MemoryStore>()(
    "compose/MemoryStore",
    //
    made(MEMORY),
  ) {}
  class DiskStore extends Service<DiskStore>()(
    "compose/DiskStore",
    //
    made(DISK),
  ) {}

  /** The middle level: one class reading Store, one reading nothing. */
  abstract class Cache extends Service<Cache, Made>()("compose/Cache") {}
  class LruCache extends Service<LruCache>()(
    "compose/LruCache",
    //
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- a shared service reads the instance bound for its component itself, never a facade (each of its instances one a resolution of what its make read): its value that instance's for good
    Effect.flatMap(Store, (store) => made(lru(store.name()), store)),
  ) {}
  class NoCache extends Service<NoCache>()(
    "compose/NoCache",
    //
    made(NO_CACHE),
  ) {}

  /** The top abstract level: one class reading Cache and Store both, one reading Cache. */
  abstract class Index extends Service<Index, Made>()("compose/Index") {}
  class TreeIndex extends Service<TreeIndex>()(
    "compose/TreeIndex",
    //
    Effect.gen(function* () {
      const cache = yield* Cache
      const store = yield* Store
      // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- a shared service reads the instance bound for its component itself, never a facade (each of its instances one a resolution of what its make read): its value that instance's for good
      return yield* made(tree(cache.name(), store.name()), cache, store)
    }),
  ) {}
  class FlatIndex extends Service<FlatIndex>()(
    "compose/FlatIndex",
    //
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- a shared service reads the instance bound for its component itself, never a facade (each of its instances one a resolution of what its make read): its value that instance's for good
    Effect.flatMap(Cache, (cache) => made(flat(cache.name()), cache)),
  ) {}

  /** Concrete shared services no other reads: over Index, over Store, over nothing. */
  class Ledger extends Service<Ledger>()(
    "compose/Ledger",
    //
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- a shared service reads the instance bound for its component itself, never a facade (each of its instances one a resolution of what its make read): its value that instance's for good
    Effect.flatMap(Index, (index) => made(ledger(index.name()), index)),
  ) {}
  class Audit extends Service<Audit>()(
    "compose/Audit",
    //
    // react-runtime-lint-disable-next-line react-runtime/no-build-time-calls -- a shared service reads the instance bound for its component itself, never a facade (each of its instances one a resolution of what its make read): its value that instance's for good
    Effect.flatMap(Store, (store) => made(audit(store.name()), store)),
  ) {}
  class Clock extends Service<Clock>()(
    "compose/Clock",
    //
    made(CLOCK),
  ) {}

  return {
    Store,
    MemoryStore,
    DiskStore,
    Cache,
    LruCache,
    NoCache,
    Index,
    TreeIndex,
    FlatIndex,
    Ledger,
    Audit,
    Clock,
  }
}
type Shared = ReturnType<typeof sharedModule>

/** What a component's service hands its view: the instances it read, and its file's run. */
interface Seen {
  readonly line: string
  readonly reads: ReadonlyArray<Made>
  readonly run: number
}

/** The component lettered `label` reading `reads`, told, and let go as its service closes. */
const seeing = (
  label: string,
  run: number,
  ...reads: ReadonlyArray<Made>
): Effect.Effect<Seen, never, Scope.Scope> =>
  Effect.gen(function* () {
    const ids = reads.map((read) => read.id())
    told({ type: "read", label, run, ids })
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        told({ type: "unread", label, run, ids })
      }),
    )
    return { line: reads.map((read) => read.name()).join(", "), reads, run }
  })

/** The components drawn below the host, by a letter each; Shelf beside them, by its name. */
const KINDS = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"] as const
type Kind = (typeof KINDS)[number]
const NAMES = ["shelf", ...KINDS] as const
type Name = (typeof NAMES)[number]

// The service files, each as its `run`th run makes it over the shared.ts (and Shelf's service file)
// it imports.

const shelfService = (shared: Shared, run: number) => {
  /**
   * Shelf's service: the index its component binds a chain for, read from below by two; its
   * reading told as a component's is, so an instance of it made anew (by an edit, off-tree too)
   * is seen.
   */
  class ShelfService extends Service<ShelfService>()(
    "compose/ShelfService",
    //
    Effect.flatMap(shared.Index, (index) => Effect.as(seeing("shelf", run, index), { index, run })),
  ) {}
  return { ShelfService }
}
type ShelfServices = ReturnType<typeof shelfService>

const aService = (shared: Shared, run: number) => {
  class ReadsA extends Service<ReadsA>()(
    "compose/ReadsA",
    //
    Effect.flatMap(Effect.all([shared.Ledger, shared.Clock]), (reads) =>
      seeing("a", run, ...reads),
    ),
  ) {}
  return { ReadsA }
}

const bService = (shared: Shared, shelf: ShelfServices, run: number) => {
  class ReadsB extends Service<ReadsB>()(
    "compose/ReadsB",
    //
    Effect.gen(function* () {
      const index = yield* shared.Index
      const above = yield* shelf.ShelfService
      return yield* seeing("b", run, index, above.index)
    }),
  ) {}
  return { ReadsB }
}

const cService = (shared: Shared, run: number) => {
  class ReadsC extends Service<ReadsC>()(
    "compose/ReadsC",
    //
    Effect.flatMap(shared.Ledger, (read) => seeing("c", run, read)),
  ) {}
  return { ReadsC }
}

const dService = (shared: Shared, run: number) => {
  class ReadsD extends Service<ReadsD>()(
    "compose/ReadsD",
    //
    Effect.flatMap(shared.Index, (read) => seeing("d", run, read)),
  ) {}
  return { ReadsD }
}

const eService = (shared: Shared, run: number) => {
  class ReadsE extends Service<ReadsE>()(
    "compose/ReadsE",
    //
    Effect.flatMap(Effect.all([shared.Ledger, shared.Clock]), (reads) =>
      seeing("e", run, ...reads),
    ),
  ) {}
  return { ReadsE }
}

const fService = (shared: Shared, run: number) => {
  class ReadsF extends Service<ReadsF>()(
    "compose/ReadsF",
    //
    Effect.flatMap(Effect.all([shared.Audit, shared.Clock]), (reads) => seeing("f", run, ...reads)),
  ) {}
  return { ReadsF }
}

const gService = (shared: Shared, shelf: ShelfServices, run: number) => {
  class ReadsG extends Service<ReadsG>()(
    "compose/ReadsG",
    //
    Effect.gen(function* () {
      const index = yield* shared.Index
      const above = yield* shelf.ShelfService
      return yield* seeing("g", run, index, above.index)
    }),
  ) {}
  return { ReadsG }
}

const hService = (shared: Shared, run: number) => {
  /**
   * h's service: Clock, which its component holds while live (includeIf), read optionally (an
   * atom of a stand-in that follows it, made again for neither as it turns: a service with
   * includeIf is always typed as optional); what it saw an atom over it.
   */
  class ReadsH extends Service<ReadsH>()(
    "compose/ReadsH",
    //
    Effect.gen(function* () {
      const runtime = yield* ScopedRuntime
      const clock = yield* optionalService(shared.Clock)
      const seen = yield* runtime.make((get): Seen =>
        Option.match(get(clock), {
          onNone: () => ({ line: NO_CLOCK, reads: [], run }),
          onSome: (read) => ({ line: read.name(), reads: [read], run }),
        }),
      )
      yield* seeing("h", run)
      return { seen }
    }),
  ) {}
  return { ReadsH }
}

const iService = (shared: Shared, run: number) => {
  class ReadsI extends Service<ReadsI>()(
    "compose/ReadsI",
    //
    Effect.flatMap(shared.Audit, (read) => seeing("i", run, read)),
  ) {}
  return { ReadsI }
}

const jService = (shared: Shared, run: number) => {
  class ReadsJ extends Service<ReadsJ>()(
    "compose/ReadsJ",
    //
    Effect.flatMap(shared.LruCache, (read) => seeing("j", run, read)),
  ) {}
  return { ReadsJ }
}

const kService = (shared: Shared, run: number) => {
  class ReadsK extends Service<ReadsK>()(
    "compose/ReadsK",
    //
    Effect.flatMap(shared.MemoryStore, (read) => seeing("k", run, read)),
  ) {}
  return { ReadsK }
}

const lService = (shared: Shared, run: number) => {
  class ReadsL extends Service<ReadsL>()(
    "compose/ReadsL",
    //
    Effect.flatMap(shared.Ledger, (read) => seeing("l", run, read)),
  ) {}
  return { ReadsL }
}

/** The service files as they stand. */
interface Services {
  readonly shelf: ShelfServices
  readonly a: ReturnType<typeof aService>
  readonly b: ReturnType<typeof bService>
  readonly c: ReturnType<typeof cService>
  readonly d: ReturnType<typeof dService>
  readonly e: ReturnType<typeof eService>
  readonly f: ReturnType<typeof fService>
  readonly g: ReturnType<typeof gService>
  readonly h: ReturnType<typeof hService>
  readonly i: ReturnType<typeof iService>
  readonly j: ReturnType<typeof jService>
  readonly k: ReturnType<typeof kService>
  readonly l: ReturnType<typeof lService>
}

/** Every service file's `run`th run, over shared.ts. */
const servicesOf = (shared: Shared, run: number): Services => {
  const shelf = shelfService(shared, run)
  return {
    shelf,
    a: aService(shared, run),
    b: bService(shared, shelf, run),
    c: cService(shared, run),
    d: dService(shared, run),
    e: eService(shared, run),
    f: fService(shared, run),
    g: gService(shared, shelf, run),
    h: hService(shared, run),
    i: iService(shared, run),
    j: jService(shared, run),
    k: kService(shared, run),
    l: lService(shared, run),
  }
}

/** The service file `name` run again (its `run`th run), over the modules as they stand. */
const serviceRun = (shared: Shared, services: Services, name: Name, run: number): Services => {
  switch (name) {
    case "shelf": {
      return { ...services, shelf: shelfService(shared, run) }
    }
    case "a": {
      return { ...services, a: aService(shared, run) }
    }
    case "b": {
      return { ...services, b: bService(shared, services.shelf, run) }
    }
    case "c": {
      return { ...services, c: cService(shared, run) }
    }
    case "d": {
      return { ...services, d: dService(shared, run) }
    }
    case "e": {
      return { ...services, e: eService(shared, run) }
    }
    case "f": {
      return { ...services, f: fService(shared, run) }
    }
    case "g": {
      return { ...services, g: gService(shared, services.shelf, run) }
    }
    case "h": {
      return { ...services, h: hService(shared, run) }
    }
    case "i": {
      return { ...services, i: iService(shared, run) }
    }
    case "j": {
      return { ...services, j: jService(shared, run) }
    }
    case "k": {
      return { ...services, k: kService(shared, run) }
    }
    case "l": {
      return { ...services, l: lService(shared, run) }
    }
  }
}

/**
 * What every component drawn below the host is handed, each flipped now and then by a step:
 * whether it is live (h holds Clock while it is: includeIf) and whether it keeps (f keeps Audit
 * alive while it does: keepAlive).
 */
interface Flags {
  readonly live: boolean
  readonly keep: boolean
}

/** A component file as a run makes it: its exports, registered, and its composition. */
interface ViewModule {
  readonly file: string
  readonly exports: object
  readonly Component: ComponentType<Flags>
}

/** A module's components registered as Vite's plugin registers them: its own, then its exports. */
const registered = <E extends object>(
  file: string,
  own: Record<string, unknown>,
  moduleExports: E,
): E => {
  Object.entries(own).forEach(([name, component]) => {
    Refresh.register(component, `${file} ${name}`)
  })
  Refresh.registerExportsForReactRefresh(file, moduleExports)
  return moduleExports
}

/** Each component's lazily loaded module, made anew for each test so each first draw waits. */
type Lazies = Readonly<Record<Kind, LazyExoticComponent<ComponentType<Flags>>>>
const LaziesContext = createContext<Lazies | undefined>(undefined)
// React's tools name the provider by it.
LaziesContext.displayName = "Lazies"

/** Whether the components drawn are live: what the host hands each, its child too. */
const LiveContext = createContext(false)
LiveContext.displayName = "Live"

/** Whether the components drawn keep their services alive: what the host hands each. */
const KeepContext = createContext(false)
KeepContext.displayName = "Keep"

/** What a lazy component shows while its module loads: made once, as a prop. */
const LOADING = <p>loading</p>

/** The component `kind`, drawn once its module loads. */
function Lazily({ kind }: { readonly kind: Kind }): JSX.Element {
  const lazies = use(LaziesContext)
  const live = use(LiveContext)
  const keep = use(KeepContext)
  if (lazies === undefined) throw new Error("Lazily is drawn below Host alone")
  const Drawn = lazies[kind]
  return (
    <Suspense fallback={LOADING}>
      <Drawn
        live={live}
        keep={keep}
      />
    </Suspense>
  )
}

/** An instance's count, and a button bumping it. */
function Count({ instance }: { readonly instance: Made }): JSX.Element {
  const count = useAtomValue(instance.count)
  const bump = useAtomSet(instance.bump)
  return (
    <button
      type="button"
      data-id={instance.id()}
      data-count={count}
      onClick={bump}
    >{`bump ${instance.name()}`}</button>
  )
}

/**
 * A component's line: its letter, then what it read, its view's and its service's runs, a count
 * for each instance; its subtree below it.
 */
function Line({
  label,
  run,
  seen,
  children,
}: {
  readonly label: Kind
  readonly run: number
  readonly seen: Seen
  readonly children?: ReactNode
}): JSX.Element {
  const byId = new Map(seen.reads.map((read) => [read.id(), read]))
  const instances = [...byId.values()]
  return (
    <div>
      <p
        data-label={label}
        data-view-run={run}
        data-service-run={seen.run}
        data-reads={seen.reads.map((read) => read.id()).join(" ")}
      >{`${label}: ${seen.line}`}</p>
      {instances.map((instance) => (
        <Count
          key={instance.id()}
          instance={instance}
        />
      ))}
      {children}
    </div>
  )
}

// The component files, each as its `run`th run makes it over the files it imports.

/** Shelf.tsx: Index to TreeIndex, Cache to LruCache, Store to MemoryStore, for its own service. */
const shelfView = (shared: Shared, services: Services, run: number) => {
  function ShelfView({ children }: { readonly children?: ReactNode }): JSX.Element {
    const shelf = Shelf.useService(services.shelf.ShelfService)
    return (
      <section
        data-index={shelf.index.id()}
        data-view-run={run}
        data-service-run={shelf.run}
      >
        {children}
      </section>
    )
  }
  const Shelf = pipe(
    ShelfView,
    withRootProviders(({ configure }) => [
      configure(shared.Index, { service: shared.TreeIndex }),
      configure(shared.Cache, { service: shared.LruCache }),
      configure(shared.Store, { service: shared.MemoryStore }),
    ]),
    withComponentProviders(services.shelf.ShelfService),
  )
  return { file: "Shelf.tsx", exports: registered("Shelf.tsx", { ShelfView }, { Shelf }), Shelf }
}
type ShelfModule = ReturnType<typeof shelfView>

/** a.tsx: Shelf's combination, with Ledger and Clock; d below it. */
const aView = (shared: Shared, services: Services, run: number): ViewModule => {
  function AView(): JSX.Element {
    return (
      <Line
        label="a"
        run={run}
        seen={A.useService(services.a.ReadsA)}
      >
        <Lazily kind="d" />
      </Line>
    )
  }
  const A = pipe(
    AView,
    withRootProviders(({ configure }) => [
      configure(shared.Index, { service: shared.TreeIndex }),
      configure(shared.Cache, { service: shared.LruCache }),
      configure(shared.Store, { service: shared.MemoryStore }),
      shared.Ledger,
      shared.Clock,
    ]),
    withComponentProviders(services.a.ReadsA),
  )
  return { file: "a.tsx", exports: registered("a.tsx", { AView }, { A }), Component: A }
}

/** b.tsx: Shelf's combination, its Index and Shelf's read side by side. */
const bView = (shared: Shared, services: Services, run: number): ViewModule => {
  function BView(): JSX.Element {
    return (
      <Line
        label="b"
        run={run}
        seen={B.useService(services.b.ReadsB)}
      />
    )
  }
  const B = pipe(
    BView,
    withRootProviders(({ configure }) => [
      configure(shared.Index, { service: shared.TreeIndex }),
      configure(shared.Cache, { service: shared.LruCache }),
      configure(shared.Store, { service: shared.MemoryStore }),
    ]),
    withComponentProviders(services.b.ReadsB),
  )
  return { file: "b.tsx", exports: registered("b.tsx", { BView }, { B }), Component: B }
}

/** c.tsx: Shelf's combination but DiskStore at the bottom, with Ledger; l below it. */
const cView = (shared: Shared, services: Services, run: number): ViewModule => {
  function CView(): JSX.Element {
    return (
      <Line
        label="c"
        run={run}
        seen={C.useService(services.c.ReadsC)}
      >
        <Lazily kind="l" />
      </Line>
    )
  }
  const C = pipe(
    CView,
    withRootProviders(({ configure }) => [
      configure(shared.Index, { service: shared.TreeIndex }),
      configure(shared.Cache, { service: shared.LruCache }),
      configure(shared.Store, { service: shared.DiskStore }),
      shared.Ledger,
    ]),
    withComponentProviders(services.c.ReadsC),
  )
  return { file: "c.tsx", exports: registered("c.tsx", { CView }, { C }), Component: C }
}

/** d.tsx: FlatIndex over NoCache, no Store anywhere in it. */
const dView = (shared: Shared, services: Services, run: number): ViewModule => {
  function DView(): JSX.Element {
    return (
      <Line
        label="d"
        run={run}
        seen={D.useService(services.d.ReadsD)}
      />
    )
  }
  const D = pipe(
    DView,
    withRootProviders(({ configure }) => [
      configure(shared.Index, { service: shared.FlatIndex }),
      configure(shared.Cache, { service: shared.NoCache }),
    ]),
    withComponentProviders(services.d.ReadsD),
  )
  return { file: "d.tsx", exports: registered("d.tsx", { DView }, { D }), Component: D }
}

/** e.tsx: TreeIndex over NoCache beside DiskStore, with Ledger and Clock; j below it. */
const eView = (shared: Shared, services: Services, run: number): ViewModule => {
  function EView(): JSX.Element {
    return (
      <Line
        label="e"
        run={run}
        seen={E.useService(services.e.ReadsE)}
      >
        <Lazily kind="j" />
      </Line>
    )
  }
  const E = pipe(
    EView,
    withRootProviders(({ configure }) => [
      configure(shared.Index, { service: shared.TreeIndex }),
      configure(shared.Cache, { service: shared.NoCache }),
      configure(shared.Store, { service: shared.DiskStore }),
      shared.Ledger,
      shared.Clock,
    ]),
    withComponentProviders(services.e.ReadsE),
  )
  return { file: "e.tsx", exports: registered("e.tsx", { EView }, { E }), Component: E }
}

/**
 * f.tsx: Audit over DiskStore, kept alive past its last declarer once f holds it while its props
 * keep it (keepAlive), and Clock: drawn in one place, its keep turning makes nothing again.
 */
const fView = (shared: Shared, services: Services, run: number): ViewModule => {
  function FView(): JSX.Element {
    return (
      <Line
        label="f"
        run={run}
        seen={F.useService(services.f.ReadsF)}
      />
    )
  }
  const F = pipe(
    FView,
    withRootProviders(({ configure }, props: Flags) => [
      configure(shared.Store, { service: shared.DiskStore }),
      configure(shared.Audit, { keepAlive: props.keep }),
      shared.Clock,
    ]),
    withComponentProviders(services.f.ReadsF),
  )
  return { file: "f.tsx", exports: registered("f.tsx", { FView }, { F }), Component: F }
}

/** g.tsx: FlatIndex over Shelf's cache, and Shelf's index read from above. */
const gView = (shared: Shared, services: Services, run: number): ViewModule => {
  function GView(): JSX.Element {
    return (
      <Line
        label="g"
        run={run}
        seen={G.useService(services.g.ReadsG)}
      />
    )
  }
  const G = pipe(
    GView,
    withRootProviders(({ configure }) => [
      configure(shared.Index, { service: shared.FlatIndex }),
      configure(shared.Cache, { service: shared.LruCache }),
      configure(shared.Store, { service: shared.MemoryStore }),
    ]),
    withComponentProviders(services.g.ReadsG),
  )
  return { file: "g.tsx", exports: registered("g.tsx", { GView }, { G }), Component: G }
}

/** h.tsx: Clock alone, held while it is live (includeIf), which a step flips. */
const hView = (shared: Shared, services: Services, run: number): ViewModule => {
  function HView(): JSX.Element {
    const seen = useAtomValue(H.useService(services.h.ReadsH).seen)
    return (
      <Line
        label="h"
        run={run}
        seen={seen}
      />
    )
  }
  const H = pipe(
    HView,
    withRootProviders(({ configure }, props: Flags) =>
      configure(shared.Clock, { includeIf: props.live }),
    ),
    withComponentProviders(services.h.ReadsH),
  )
  return { file: "h.tsx", exports: registered("h.tsx", { HView }, { H }), Component: H }
}

/** i.tsx: Audit over MemoryStore. */
const iView = (shared: Shared, services: Services, run: number): ViewModule => {
  function IView(): JSX.Element {
    return (
      <Line
        label="i"
        run={run}
        seen={I.useService(services.i.ReadsI)}
      />
    )
  }
  const I = pipe(
    IView,
    withRootProviders(({ configure }) => [
      configure(shared.Store, { service: shared.MemoryStore }),
      shared.Audit,
    ]),
    withComponentProviders(services.i.ReadsI),
  )
  return { file: "i.tsx", exports: registered("i.tsx", { IView }, { I }), Component: I }
}

/** j.tsx: LruCache declared and read by its class, over DiskStore. */
const jView = (shared: Shared, services: Services, run: number): ViewModule => {
  function JView(): JSX.Element {
    return (
      <Line
        label="j"
        run={run}
        seen={J.useService(services.j.ReadsJ)}
      />
    )
  }
  const J = pipe(
    JView,
    withRootProviders(({ configure }) => [
      configure(shared.Store, { service: shared.DiskStore }),
      shared.LruCache,
    ]),
    withComponentProviders(services.j.ReadsJ),
  )
  return { file: "j.tsx", exports: registered("j.tsx", { JView }, { J }), Component: J }
}

/** k.tsx: MemoryStore declared and read by its class; i below it. */
const kView = (shared: Shared, services: Services, run: number): ViewModule => {
  function KView(): JSX.Element {
    return (
      <Line
        label="k"
        run={run}
        seen={K.useService(services.k.ReadsK)}
      >
        <Lazily kind="i" />
      </Line>
    )
  }
  const K = pipe(
    KView,
    withRootProviders(shared.MemoryStore),
    withComponentProviders(services.k.ReadsK),
  )
  return { file: "k.tsx", exports: registered("k.tsx", { KView }, { K }), Component: K }
}

/**
 * l.tsx: TreeIndex over NoCache beside MemoryStore, with Ledger kept alive (keepAlive): a middle
 * diverging, a bottom shared. Drawn in two places configuring it alike, it is kept alive whatever
 * the step: an instance is reused only as its creator configures it (f's turns).
 */
const lView = (shared: Shared, services: Services, run: number): ViewModule => {
  function LView(): JSX.Element {
    return (
      <Line
        label="l"
        run={run}
        seen={L.useService(services.l.ReadsL)}
      />
    )
  }
  const L = pipe(
    LView,
    withRootProviders(({ configure }) => [
      configure(shared.Index, { service: shared.TreeIndex }),
      configure(shared.Cache, { service: shared.NoCache }),
      configure(shared.Store, { service: shared.MemoryStore }),
      configure(shared.Ledger, { keepAlive: true }),
    ]),
    withComponentProviders(services.l.ReadsL),
  )
  return { file: "l.tsx", exports: registered("l.tsx", { LView }, { L }), Component: L }
}

/** The component files by letter. */
const VIEW_OF: Readonly<
  Record<Kind, (shared: Shared, services: Services, run: number) => ViewModule>
> = {
  a: aView,
  b: bView,
  c: cView,
  d: dView,
  e: eView,
  f: fView,
  g: gView,
  h: hView,
  i: iView,
  j: jView,
  k: kView,
  l: lView,
}

/** The runs each module is at, by name. */
type Runs = Readonly<Record<Name, number>>

/** Every module as it stands, and the run each is at. */
interface Modules {
  readonly runs: {
    readonly shared: number
    readonly services: Runs
    readonly views: Runs
  }
  readonly shared: Shared
  readonly services: Services
  readonly shelf: ShelfModule
  readonly views: Readonly<Record<Kind, ViewModule>>
}

/** Every component file's `run`th run, over shared.ts and the service files. */
const viewsOf = (
  shared: Shared,
  services: Services,
  run: number,
): Readonly<Record<Kind, ViewModule>> => ({
  a: aView(shared, services, run),
  b: bView(shared, services, run),
  c: cView(shared, services, run),
  d: dView(shared, services, run),
  e: eView(shared, services, run),
  f: fView(shared, services, run),
  g: gView(shared, services, run),
  h: hView(shared, services, run),
  i: iView(shared, services, run),
  j: jView(shared, services, run),
  k: kView(shared, services, run),
  l: lView(shared, services, run),
})

/** Every module at its first run. */
const ONES: Runs = {
  shelf: 1,
  a: 1,
  b: 1,
  c: 1,
  d: 1,
  e: 1,
  f: 1,
  g: 1,
  h: 1,
  i: 1,
  j: 1,
  k: 1,
  l: 1,
}

/** Every module run once. */
const firstRun = (): Modules => {
  const shared = sharedModule(1)
  const services = servicesOf(shared, 1)
  return {
    runs: { shared: 1, services: ONES, views: ONES },
    shared,
    services,
    shelf: shelfView(shared, services, 1),
    views: viewsOf(shared, services, 1),
  }
}

/** An edit: shared.ts, or a component's service file or component file. */
type Edit = { readonly file: "shared" } | { readonly file: "service" | "view"; readonly name: Name }

/** `runs` with each of `names` a run on. */
const counted = (runs: Runs, names: ReadonlyArray<Name>): Runs => {
  const next = (name: Name): number => (names.includes(name) ? runs[name] + 1 : runs[name])
  return {
    shelf: next("shelf"),
    a: next("a"),
    b: next("b"),
    c: next("c"),
    d: next("d"),
    e: next("e"),
    f: next("f"),
    g: next("g"),
    h: next("h"),
    i: next("i"),
    j: next("j"),
    k: next("k"),
    l: next("l"),
  }
}

/** The component files `names` run again over the modules as they stand. */
const viewsRun = (modules: Modules, names: ReadonlyArray<Name>): Modules => {
  const views = counted(modules.runs.views, names)
  return {
    ...modules,
    runs: { ...modules.runs, views },
    shelf: names.includes("shelf")
      ? shelfView(modules.shared, modules.services, views.shelf)
      : modules.shelf,
    views: viewsOver(modules, names, views),
  }
}

/** The component files of `modules`, those of `names` run again at their runs in `views`. */
const viewsOver = (
  modules: Modules,
  names: ReadonlyArray<Name>,
  views: Runs,
): Readonly<Record<Kind, ViewModule>> => {
  const view = (kind: Kind): ViewModule =>
    names.includes(kind)
      ? VIEW_OF[kind](modules.shared, modules.services, views[kind])
      : modules.views[kind]
  return {
    a: view("a"),
    b: view("b"),
    c: view("c"),
    d: view("d"),
    e: view("e"),
    f: view("f"),
    g: view("g"),
    h: view("h"),
    i: view("i"),
    j: view("j"),
    k: view("k"),
    l: view("l"),
  }
}

/** The service files `names` run again, in order, over the modules as they stand. */
const servicesRun = (modules: Modules, names: ReadonlyArray<Name>): Modules => {
  const services = counted(modules.runs.services, names)
  return {
    ...modules,
    runs: { ...modules.runs, services },
    services: names.reduce<Services>(
      (now, name) => serviceRun(modules.shared, now, name, services[name]),
      modules.services,
    ),
  }
}

/** The service files an edit of one runs again: itself, and Shelf's the two reading it too. */
const IMPORTERS: Readonly<Partial<Record<Name, ReadonlyArray<Name>>>> = {
  shelf: ["shelf", "b", "g"],
}

/** The modules after `edit`, run again as a dev server runs them. */
const edited = (modules: Modules, edit: Edit): Modules => {
  if (edit.file === "view") return viewsRun(modules, [edit.name])
  if (edit.file === "service") {
    const names = IMPORTERS[edit.name] ?? [edit.name]
    return viewsRun(servicesRun(modules, names), names)
  }
  const run = modules.runs.shared + 1
  const shared = sharedModule(run)
  return viewsRun(
    servicesRun({ ...modules, runs: { ...modules.runs, shared: run }, shared }, NAMES),
    NAMES,
  )
}

/** The component files an edit ran again: before and after, by file. */
const rerun = (
  before: Modules,
  after: Modules,
): ReadonlyArray<{ readonly file: string; readonly before: object; readonly after: object }> => [
  ...(before.shelf === after.shelf
    ? []
    : [{ file: before.shelf.file, before: before.shelf.exports, after: after.shelf.exports }]),
  ...KINDS.filter((kind) => before.views[kind] !== after.views[kind]).map((kind) => ({
    file: before.views[kind].file,
    before: before.views[kind].exports,
    after: after.views[kind].exports,
  })),
]

/** The modules as they stand, which the lazily loaded components load from. */
const current = vi.fn<() => Modules>()

/** What each one's line says it read, as its bindings make the chains. */
const SHELF_INDEX = tree(lru(MEMORY), MEMORY)
const EXPECTED: Readonly<Record<Kind, string>> = {
  a: `${ledger(SHELF_INDEX)}, ${CLOCK}`,
  b: `${SHELF_INDEX}, ${SHELF_INDEX}`,
  c: ledger(tree(lru(DISK), DISK)),
  d: flat(NO_CACHE),
  e: `${ledger(tree(NO_CACHE, DISK))}, ${CLOCK}`,
  f: `${audit(DISK)}, ${CLOCK}`,
  g: `${flat(lru(MEMORY))}, ${SHELF_INDEX}`,
  h: CLOCK,
  i: audit(MEMORY),
  j: lru(DISK),
  k: MEMORY,
  l: ledger(tree(NO_CACHE, MEMORY)),
}

/** The child each draws below it, lazily. */
const CHILD: Readonly<Partial<Record<Kind, Kind>>> = { a: "d", c: "l", e: "j", k: "i" }

/** How long each module takes to load, so loads finish in another order than they start. */
const LOAD: Readonly<Record<Kind, number>> = {
  a: 30,
  b: 5,
  c: 20,
  d: 0,
  e: 15,
  f: 35,
  g: 10,
  h: 25,
  i: 40,
  j: 12,
  k: 3,
  l: 18,
}
/**
 * A round of waiting for modules: past every module's load and React's reveal of what a Suspense
 * boundary held back (React 19 shows it no sooner than 300 ms after its fallback, on a timer it
 * sets once an act's work is done, so a reveal takes a round of its own).
 */
const ROUND = 350
/** Past Fast Refresh's runtime, which refreshes 16 ms after the last module run. */
const REFRESHED = 30
/** Past the scope tree's letting go of an instance (a second). */
const LET_GO = 1100

/** The component `kind`'s module, loaded after its LOAD, from the modules as they stand then. */
const lazily = (kind: Kind): LazyExoticComponent<ComponentType<Flags>> =>
  lazy(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, LOAD[kind])
    })
    return { default: current().views[kind].Component }
  })

/** Every component's module, made anew. */
const freshLazies = (): Lazies => ({
  a: lazily("a"),
  b: lazily("b"),
  c: lazily("c"),
  d: lazily("d"),
  e: lazily("e"),
  f: lazily("f"),
  g: lazily("g"),
  h: lazily("h"),
  i: lazily("i"),
  j: lazily("j"),
  k: lazily("k"),
  l: lazily("l"),
})

/** The words in what the host is shown saying the components drawn are live, and keep. */
const LIVE = "live"
const KEEP = "keep"

/** The host: the components named in `shown` side by side, each loaded lazily, live if it says. */
function Host({ shown, lazies }: { readonly shown: string; readonly lazies: Lazies }): JSX.Element {
  const named = new Set(shown.split(" "))
  return (
    <LaziesContext value={lazies}>
      <Flagged
        live={named.has(LIVE)}
        keep={named.has(KEEP)}
      >
        {KINDS.filter((kind) => named.has(kind)).map((kind) => (
          <Lazily
            key={kind}
            kind={kind}
          />
        ))}
      </Flagged>
    </LaziesContext>
  )
}

/** What the host hands every component below it: whether they are live, and keep. */
function Flagged({ live, keep, children }: Flags & { readonly children: ReactNode }): JSX.Element {
  return (
    <LiveContext value={live}>
      <KeepContext value={keep}>{children}</KeepContext>
    </LiveContext>
  )
}

/**
 * A step: components drawn or taken away at once, whether they turn live or not and keep or not
 * (each flag flipped), an edit, a bump, and whether to wait.
 */
interface Step {
  readonly toggle: ReadonlyArray<Kind>
  readonly flipLive: boolean
  readonly flipKeep: boolean
  readonly edit: Edit | undefined
  readonly bump: number
  readonly wait: boolean
}

/**
 * One of f's Audit instances over DiskStore, in the order built: one alive at a time, whatever f's
 * keep says, as keepAlive holds an instance and makes no other (keepAlive false needs no new
 * instance, so it is no immutable configuration option). Whether
 * it is alive the log tells: one nothing holds or keeps is let go a second on, which a few steps
 * without a wait reach as well.
 */
interface AuditInstance {
  /** Kept alive by the root: f held it keeping it, as it acquired it or as its keep turned on. */
  readonly kept: boolean
  /** Whether f, drawn, holds it. */
  readonly held: boolean
}

/**
 * What is drawn: the components below the host, their flags, whether l's Ledger chain was ever
 * built (kept alive from then on), f's Audit instances, and the keep f acquires Audit with this
 * step, if it is drawn now, which instance answers it read off the log once drawn (requested).
 */
interface Drawn {
  readonly shown: ReadonlySet<Kind>
  readonly live: boolean
  readonly keep: boolean
  readonly ledgerKept: boolean
  readonly audits: ReadonlyArray<AuditInstance>
  readonly request: boolean | undefined
}

/** A draw in [0, 1) from `state`, and the state after it (mulberry32, as common-print's). */
const nextRandom = (state: number): readonly [number, number] => {
  const after = (state + 0x6d_2b_79_f5) >>> 0
  const t = Math.imul(after ^ (after >>> 15), after | 1)
  const mixed = t ^ (t + Math.imul(t ^ (t >>> 7), t | 61))
  return [((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296, after]
}

/** `count` draws from `state`, and the state after them. */
const draws = (state: number, count: number): readonly [ReadonlyArray<number>, number] => {
  if (count === 0) return [[], state]
  const [value, next] = nextRandom(state)
  const [rest, after] = draws(next, count - 1)
  return [[value, ...rest], after]
}

/** An edit from three draws: about every fourth step, shared.ts one edit in eight. */
const editOf = (chance: number, file: number, which: number): Edit | undefined => {
  if (chance >= 0.25) return undefined
  if (file < 0.125) return { file: "shared" }
  const name = NAMES[Math.floor(which * NAMES.length)] ?? "shelf"
  return { file: file < 0.56 ? "view" : "service", name }
}

/**
 * `length` steps from `state`: one to three components each, each flag flipped about every
 * fifth, an edit about every fourth (made in the modes with Fast Refresh alone, every mode drawing
 * the same), a wait about every third.
 */
const sequence = (state: number, length: number): ReadonlyArray<Step> => {
  if (length === 0) return []
  const [
    [many = 0, bump = 0, wait = 1, chance = 1, file = 0, which = 0, live = 1, keep = 1, ...picks],
    next,
  ] = draws(state, 11)
  const toggle = picks
    .slice(0, 1 + Math.floor(many * 3))
    .map((pick) => KINDS[Math.floor(pick * KINDS.length)])
    .filter((kind) => kind !== undefined)
  return [
    {
      toggle,
      flipLive: live < 0.2,
      flipKeep: keep < 0.2,
      edit: editOf(chance, file, which),
      bump,
      wait: wait < 0.3,
    },
    ...sequence(next, length - 1),
  ]
}

/** `shown` with each of `toggle` drawn if it was not, taken away if it was. */
const toggled = (shown: ReadonlySet<Kind>, toggle: ReadonlyArray<Kind>): ReadonlySet<Kind> => {
  const flipped = new Set(toggle)
  return new Set(KINDS.filter((kind) => shown.has(kind) !== flipped.has(kind)))
}

/** l's Ledger chain, kept alive once built, and f's Audit, kept alive as f keeps it. */
const KEPT_LEDGER = ledger(tree(NO_CACHE, MEMORY))
const KEPT_AUDIT = audit(DISK)

/** Where each component is drawn for `shown`: its letter, or its parent's and its own. */
const places = (shown: ReadonlySet<Kind>): ReadonlyArray<string> => {
  const drawn = KINDS.filter((kind) => shown.has(kind))
  const children = drawn
    .filter((kind) => CHILD[kind] !== undefined)
    .map((kind) => `${kind}/${CHILD[kind] ?? ""}`)
  return [...drawn, ...children]
}

/**
 * What `drawn` is after `step`: its components and flags, l's chain, and f's Audit instances. Drawn
 * now, f acquires Audit as it keeps it (`request`); drawn still, its keep turning on keeps the one
 * it holds, turning off lets go of nothing, neither making anything again; taken away, it lets go
 * of what it held.
 */
const nextDrawn = (drawn: Drawn, step: Step): Drawn => {
  const shown = toggled(drawn.shown, step.toggle)
  const live = step.flipLive ? !drawn.live : drawn.live
  const keep = step.flipKeep ? !drawn.keep : drawn.keep
  const fNow = shown.has("f")
  const fBefore = drawn.shown.has("f")
  const request = fNow && !fBefore ? keep : undefined
  return {
    shown,
    live,
    keep,
    ledgerKept: drawn.ledgerKept || places(shown).some((place) => place.endsWith("l")),
    audits: fNow
      ? drawn.audits.map((one) => (keep && one.held ? { ...one, kept: true } : one))
      : drawn.audits.map((one) => ({ ...one, held: false })),
    request,
  }
}

/**
 * `drawn` once drawn, the instance answering f's request read off the log and held to the rule:
 * the one alive, else one built for it while none was alive; kept from then on if f keeps it.
 */
const requested = (drawn: Drawn, from: number, where: string): Drawn => {
  const ids = auditIds()
  const { request } = drawn
  if (request === undefined) {
    expect(ids, `${where}: f's Audit instances built\n${trail()}`).toHaveLength(drawn.audits.length)
    return drawn
  }
  const events = log()
  const readAt = events.findLastIndex((event) => event.type === "read" && event.label === "f")
  const read = events[readAt]
  expect(readAt, `${where}: f reading Audit\n${trail()}`).toBeGreaterThanOrEqual(from)
  const held = ids.find((id) => read !== undefined && "ids" in read && read.ids.includes(id))
  /** f's Audit instances still alive as the `at`th event. */
  const alike = (at: number): ReadonlyArray<string> =>
    ids.slice(0, drawn.audits.length).filter((id) => !closedBefore(id, at))
  const fresh = ids.slice(drawn.audits.length)
  expect(fresh.length, `${where}: f's Audit instances built\n${trail()}`).toBeLessThanOrEqual(1)
  const [built] = fresh
  if (built !== undefined) {
    const builtAt = events.findIndex((event) => event.type === "built" && event.id === built)
    expect(alike(builtAt), `${where}: Audit built while one alive\n${trail()}`).toStrictEqual([])
    expect(held, `${where}: f reading the Audit built for it\n${trail()}`).toBe(built)
    return {
      ...drawn,
      request: undefined,
      audits: [...drawn.audits, { kept: request, held: true }],
    }
  }
  // The one alive: two never are.
  expect(alike(readAt), `${where}: f reading the Audit alive\n${trail()}`).toStrictEqual([held])
  return {
    ...drawn,
    request: undefined,
    audits: drawn.audits.map((one, index) =>
      ids[index] === held ? { kept: one.kept || request, held: true } : one,
    ),
  }
}

/** Whether instance `id` was closed before the `at`th event. */
const closedBefore = (id: string, at: number): boolean =>
  log()
    .slice(0, at)
    .some((event) => event.type === "closed" && event.id === id)

/** What the host is shown for `drawn`: the components, and the flags that hold. */
const hostShown = (drawn: Drawn): string =>
  [...drawn.shown, ...(drawn.live ? [LIVE] : []), ...(drawn.keep ? [KEEP] : [])].join(" ")

/** The log as told, from its `from`th event on. */
const log = (from = 0): ReadonlyArray<Told> => told.mock.calls.slice(from).map(([event]) => event)

/** An instance as built. */
interface Built {
  readonly id: string
  readonly name: string
  readonly run: number
  readonly reads: ReadonlyArray<string>
}

/** The instances built, from the `from`th event on. */
const builds = (from = 0): ReadonlyArray<Built> =>
  log(from).filter((event) => event.type === "built")

/** The ids closed. */
const closedIds = (): ReadonlyArray<string> =>
  log()
    .filter((event) => event.type === "closed")
    .map((event) => event.id)

/** The instances alive: built and not closed. */
const alive = (): ReadonlyArray<Built> => {
  const gone = new Set(closedIds())
  return builds().filter((instance) => !gone.has(instance.id))
}

/** Whether, as the `index`th event, an instance of `built`'s chain was alive. */
const aliveAt = (events: ReadonlyArray<Told>, index: number, built: Built): boolean => {
  const before = events.slice(0, index)
  const gone = new Set(before.filter((one) => one.type === "closed").map((one) => one.id))
  return before.some((one) => one.type === "built" && one.name === built.name && !gone.has(one.id))
}

/**
 * Each chain built while an instance of it was alive, whatever shared.ts run made either: none,
 * where chains are reused, a class an edited module made anew sharing its predecessor's instances,
 * f's Audit however it is kept alive.
 */
const builtTwice = (): ReadonlyArray<string> => {
  const events = log()
  return events
    .map((event, index) =>
      event.type === "built" && aliveAt(events, index, event) ? event : undefined,
    )
    .filter((event) => event !== undefined)
    .map((event) => ("name" in event ? `${event.name} (shared.ts run ${String(event.run)})` : ""))
}

/** The log's last events, as a failure shows them. */
const trail = (): string =>
  log()
    .slice(-30)
    .map((event) =>
      "name" in event
        ? `${event.type} ${event.name} ${event.id.slice(0, 8)}`
        : `${event.type} ${event.label} ${event.ids.map((id) => id.slice(0, 8)).join(" ")}`,
    )
    .join("\n")

/** The ids `ids` reach through what they read, themselves included. */
const reach = (ids: ReadonlyArray<string>): ReadonlySet<string> => {
  const byId = new Map(builds().map((instance) => [instance.id, instance]))
  const walked = (from: ReadonlyArray<string>, met: ReadonlySet<string>): ReadonlySet<string> => {
    const fresh = from.filter((id) => !met.has(id))
    return fresh.length === 0
      ? met
      : walked(
          fresh.flatMap((id) => byId.get(id)?.reads ?? []),
          new Set([...met, ...fresh]),
        )
  }
  return walked(ids, new Set())
}

/** The names of the instances `ids` are, with their shared.ts runs, in order. */
const namesOf = (ids: ReadonlySet<string>): ReadonlyArray<string> =>
  builds()
    .filter((instance) => ids.has(instance.id))
    .map((instance) => `${instance.name} (${String(instance.run)})`)
    .toSorted((a, b) => a.localeCompare(b))

/** The lines drawn: each component's letter, what it says, its runs, and the ids it read. */
const lines = (): ReadonlyArray<{
  readonly label: string
  readonly text: string
  readonly viewRun: string
  readonly serviceRun: string
  readonly reads: ReadonlyArray<string>
}> =>
  [...document.querySelectorAll<HTMLElement>("p[data-label]")].map((line) => ({
    label: line.dataset.label ?? "",
    text: line.textContent,
    viewRun: line.dataset.viewRun ?? "",
    serviceRun: line.dataset.serviceRun ?? "",
    reads: (line.dataset.reads ?? "").split(" ").filter((id) => id !== ""),
  }))

/** The count buttons drawn: each one's instance and the count it shows. */
const counts = (): ReadonlyArray<{
  readonly button: HTMLElement
  readonly id: string
  readonly count: string
}> =>
  [...document.querySelectorAll<HTMLElement>("button[data-id]")].map((button) => ({
    button,
    id: button.dataset.id ?? "",
    count: button.dataset.count ?? "",
  }))

/** Shelf's section, drawn in the app's tree, none in a story. */
const shelfSection = (): HTMLElement | null => document.querySelector("section")

/**
 * The ids Shelf holds: its section's index in the app's tree; in a story, where nothing draws it,
 * every one alive of its chain.
 */
const shelfIds = (): ReadonlyArray<string> => {
  const index = shelfSection()?.dataset.index
  return index === undefined
    ? alive()
        .filter((instance) => instance.name === SHELF_INDEX)
        .map((instance) => instance.id)
    : [index]
}

/** What is read now: every line's ids and Shelf's, through what they read. */
const read = (): ReadonlySet<string> =>
  reach([...lines().flatMap((line) => line.reads), ...shelfIds()])

/** The ids of f's Audit instances, in the order built. */
const auditIds = (): ReadonlyArray<string> =>
  builds()
    .filter((instance) => instance.name === KEPT_AUDIT)
    .map((instance) => instance.id)

/** The instances the root keeps alive for `drawn`: l's Ledger, f's Audits kept. */
const keptRoots = (drawn: Drawn): ReadonlyArray<string> => {
  const audits = auditIds()
  return [
    ...builds()
      .filter((instance) => instance.name === KEPT_LEDGER)
      .map((instance) => instance.id),
    ...audits.filter((_id, at) => drawn.audits[at]?.kept === true),
  ]
}

/** The instances the root keeps alive for `drawn`, through what they read. */
const keptIds = (drawn: Drawn): ReadonlySet<string> => reach(keptRoots(drawn))

/** The letters drawn for `shown`: each component, and the child it draws. */
const drawnFor = (shown: ReadonlySet<Kind>): ReadonlyArray<string> =>
  KINDS.flatMap((kind) => (shown.has(kind) ? [kind, CHILD[kind]] : []))
    .filter((kind) => kind !== undefined)
    .toSorted((a, b) => a.localeCompare(b))

/** The line the component lettered `label` draws, its bindings' chains. */
const expectedLine = (label: string, live: boolean): string => {
  const kind = KINDS.find((one) => one === label)
  if (kind === undefined) return `no component ${label}`
  return `${kind}: ${kind === "h" && !live ? NO_CLOCK : EXPECTED[kind]}`
}

/** The run the component lettered `label` is at, of its view or its service file. */
const runOf = (runs: Runs, label: string): string => {
  const name = NAMES.find((one) => one === label)
  return name === undefined ? "none" : String(runs[name])
}

/** How often `id` was bumped, as the log tells it. */
const bumps = (id: string): string =>
  String(log().filter((event) => event.type === "bumped" && event.id === id).length)

/** Rounds of waiting until no module is loading, at most `left` more. */
const settle = async (left = 8): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ROUND)
  })
  if (left > 0 && screen.queryAllByText("loading").length > 0) await settle(left - 1)
}

/** Every count shown is its instance's bumps, in every component reading it. */
const expectCounts = (where: string): void => {
  const shown = counts()
  expect(
    shown.map((count) => count.count),
    `${where}: the counts shown\n${trail()}`,
  ).toStrictEqual(shown.map((count) => bumps(count.id)))
}

/** `edit` made as a dev server makes it: its modules run again, Fast Refresh swapping them. */
const refreshed = async (edit: Edit): Promise<void> => {
  const before = current()
  const after = edited(before, edit)
  current.mockReturnValue(after)
  await act(async () => {
    rerun(before, after).forEach((file) => {
      expect(
        Refresh.validateRefreshBoundaryAndEnqueueUpdate(file.file, file.before, file.after),
        `${file.file}: a boundary Fast Refresh updates`,
      ).toBeUndefined()
    })
    await vi.advanceTimersByTimeAsync(REFRESHED)
  })
  await settle()
}

/** What the drawn lines and Shelf read, held to the modules as they stand. */
const expectNewest = (where: string): void => {
  const { runs } = current()
  // Every line drawn by its newest view: React swaps an edited one at once.
  expect(
    lines().map((line) => `${line.label}: ${line.viewRun}`),
    `${where}: the views drawn`,
  ).toStrictEqual(lines().map((line) => `${line.label}: ${runOf(runs.views, line.label)}`))
  const section = shelfSection()
  if (section !== null) {
    expect(section.dataset.viewRun, `${where}: Shelf's view`).toBe(String(runs.views.shelf))
  }
}

/**
 * What was made since the `from`th event made by the newest code: each instance built by the
 * newest shared.ts, each component's service read anew by its newest service file.
 */
const expectMadeNewest = (from: number, where: string): void => {
  /** A component's service reading, or letting go of, what it read. */
  type Reading = Extract<Told, { readonly label: string }>
  const { runs } = current()
  expect(
    builds(from)
      .filter((instance) => instance.run !== runs.shared)
      .map((instance) => `${instance.name} (${String(instance.run)})`),
    `${where}: instances built by an older shared.ts\n${trail()}`,
  ).toStrictEqual([])
  expect(
    log(from)
      .filter((event): event is Reading => event.type === "read")
      .filter((event) => runOf(runs.services, event.label) !== String(event.run))
      .map((event) => `${event.label} (${String(event.run)})`),
    `${where}: services made by an older service file\n${trail()}`,
  ).toStrictEqual([])
}

/** The lines as drawn: each component's letter, the instances it reads, its service's run. */
const reading = (): ReadonlyArray<string> =>
  lines()
    .map((line) => `${line.label}: ${line.reads.join(" ")} (service ${line.serviceRun})`)
    .toSorted((a, b) => a.localeCompare(b))

/** An edit as a failure names it: the file edited. */
const describeEdit = (edit: Edit): string =>
  edit.file === "shared"
    ? "shared.ts"
    : `${edit.name}${edit.file === "service" ? ".service.ts" : ".tsx"}`

/** How a step is drawn: the draw, whether edits are made, and where, for its failures. */
interface Run {
  readonly draw: (shown: string) => void
  readonly refresh: boolean
  readonly where: string
}

/**
 * What is drawn checked: each component, and the child it draws, reading its combination's chain
 * through its newest code; what it reads alive; no chain ever built while one of it was alive;
 * what was built since the `from`th event read.
 */
const expectDrawn = (drawn: Drawn, from: number, where: string): void => {
  expect(
    lines()
      .map((line) => line.label)
      .toSorted((a, b) => a.localeCompare(b)),
    `${where}: the lines drawn`,
  ).toStrictEqual(drawnFor(drawn.shown))
  expect(
    lines().map((line) => line.text),
    `${where}: the chains the lines read`,
  ).toStrictEqual(lines().map((line) => expectedLine(line.label, drawn.live)))
  expectNewest(where)
  const living = new Set(alive().map((instance) => instance.id))
  // Every instance the root keeps alive (keepAlive) alive, read or not: l's Ledger once built.
  expect(
    keptRoots(drawn).filter((id) => !living.has(id)),
    `${where}: instances kept alive let go\n${trail()}`,
  ).toStrictEqual([])
  expect(
    builds().some((instance) => instance.name === KEPT_LEDGER),
    `${where}: l's Ledger built`,
  ).toBe(drawn.ledgerKept)
  // f reading the Audit instance it holds.
  const held = auditIds()[drawn.audits.findIndex((one) => one.held)]
  expect(
    lines()
      .filter((line) => line.label === "f")
      .map((line) => held !== undefined && line.reads.includes(held)),
    `${where}: f reading the Audit it holds\n${trail()}`,
  ).toStrictEqual(drawn.shown.has("f") ? [true] : [])
  const now = read()
  expect(
    [...now].filter((id) => !living.has(id)),
    `${where}: instances read after they closed\n${trail()}`,
  ).toStrictEqual([])
  expect(builtTwice(), `${where}: chains built while one alive\n${trail()}`).toStrictEqual([])
  expect(
    builds(from)
      .filter((instance) => !now.has(instance.id))
      .map((instance) => instance.name),
    `${where}: chains built and not read\n${trail()}`,
  ).toStrictEqual([])
}

/**
 * Draws `shown` and lets the modules load, checked; makes the step's edit, checked again (what the
 * draw built and the edit then replaced is let go later, so each check counts its own builds);
 * bumps one instance; maybe waits past letting go.
 */
const stepTo = async (
  step: {
    readonly drawn: Drawn
    readonly edit: Edit | undefined
    readonly bump: number
    readonly wait: boolean
  },
  run: Run,
): Promise<Drawn> => {
  const { where } = run
  const drawnFrom = told.mock.calls.length
  await act(async () => {
    run.draw(hostShown(step.drawn))
    await vi.advanceTimersByTimeAsync(ROUND)
  })
  await settle()
  const drawn = requested(step.drawn, drawnFrom, where)
  expectDrawn(drawn, drawnFrom, where)
  expectMadeNewest(drawnFrom, where)
  if (run.refresh && step.edit !== undefined) {
    const editedAt = `${where}, ${describeEdit(step.edit)} edited`
    const before = reading()
    const editedFrom = told.mock.calls.length
    await refreshed(step.edit)
    expectDrawn(drawn, editedFrom, editedAt)
    // Fast Refresh keeps every instance: the edit builds nothing and makes no component's service
    // anew (a component taken away this step may be let go meanwhile, its release on schedule),
    // every component reading what it read, through the service instance it had.
    expect(
      log(editedFrom)
        .filter((event) => event.type === "built" || event.type === "read")
        .map((event) =>
          "name" in event ? `${event.type} ${event.name}` : `${event.type} ${event.label}`,
        ),
      `${editedAt}: made by the edit\n${trail()}`,
    ).toStrictEqual([])
    expect(reading(), `${editedAt}: what each component reads`).toStrictEqual(before)
  }
  // Every count as its instance's bumps; one bumped, every reader of it showing it.
  expectCounts(where)
  const shown = counts()
  const picked = shown[Math.floor(step.bump * shown.length)]
  if (picked !== undefined) {
    // A click as the browser sends it, at once: user-event waits on timers of its own.
    fireEvent.click(picked.button)
    expectCounts(`${where}, ${picked.button.textContent} bumped`)
  }
  if (!step.wait) return drawn
  await act(async () => {
    await vi.advanceTimersByTimeAsync(LET_GO)
  })
  // Past letting go, exactly what is read or kept alive (keepAlive) is alive, its counts kept.
  expect(
    namesOf(new Set(alive().map((instance) => instance.id))),
    `${where}, waited: the chains alive\n${trail()}`,
  ).toStrictEqual(namesOf(new Set([...read(), ...keptIds(drawn)])))
  expectCounts(`${where}, waited`)
  return drawn
}

/** Plays `steps` from `drawn`, step by step, and answers what is drawn after them. */
const play = async (
  steps: ReadonlyArray<Step>,
  drawn: Drawn,
  run: Run,
  index = 1,
): Promise<Drawn> => {
  const [step, ...rest] = steps
  if (step === undefined) return drawn
  const next = await stepTo(
    { drawn: nextDrawn(drawn, step), edit: step.edit, bump: step.bump, wait: step.wait },
    { ...run, where: `${run.where}, step ${String(index)}` },
  )
  return play(rest, next, run, index + 1)
}

/** Every instance built closed, each once; every component's reading let go. */
const expectAllClosed = (where: string): void => {
  expect(
    alive().map((instance) => instance.name),
    `${where}: the chains alive\n${trail()}`,
  ).toStrictEqual([])
  const ids = closedIds()
  const distinct = new Set(ids)
  expect(ids, `${where}: closes`).toHaveLength(distinct.size)
  expect(distinct, `${where}: closed`).toStrictEqual(
    new Set(builds().map((instance) => instance.id)),
  )
  expect(
    log().filter((event) => event.type === "unread"),
    `${where}: readings let go`,
  ).toHaveLength(log().filter((event) => event.type === "read").length)
}

afterEach(async () => {
  cleanup()
  // A test stopped part way leaves what its root lets go on the test's clock: run it, so the next
  // test's log holds the next test's events alone.
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(LET_GO)
  vi.useRealTimers()
  told.mockClear()
})

/** The sequences played, by their seeds. */
const SEEDS = [1, 2, 3, 4]
/** Steps a sequence. */
const STEPS = 40
/** Shelf's chain, by name, as the first shared.ts builds it. */
const SHELF_CHAIN = [`${lru(MEMORY)} (1)`, `${MEMORY} (1)`, `${SHELF_INDEX} (1)`]
/**
 * Every sequence drawn as it is, under StrictMode, which
 * draws each component twice and runs its effects, a mount's cleanup included, twice (Testing
 * Library's option wraps the whole render in it, the test's root as an app's), with modules edited
 * under Fast Refresh, and with both.
 */
const MODES = [
  { mode: "as drawn", strict: false, refresh: false },
  { mode: "under StrictMode", strict: true, refresh: false },
  { mode: "with Fast Refresh edits", strict: false, refresh: true },
  { mode: "with Fast Refresh edits under StrictMode", strict: true, refresh: true },
]

/** What is drawn first: nothing below the host, live and keeping. */
const FIRST: Drawn = {
  shown: new Set(),
  live: true,
  keep: true,
  ledgerKept: false,
  audits: [],
  request: undefined,
}

/** `drawn` with every component taken away, the chains kept alive kept. */
const emptied = (drawn: Drawn): Drawn =>
  nextDrawn(drawn, {
    toggle: [...drawn.shown],
    flipLive: false,
    flipKeep: false,
    edit: undefined,
    bump: 0,
    wait: true,
  })

/** Shelf's service, made once whatever is drawn or edited: in the tree, or off-tree in a story. */
const expectShelfOnce = (where: string): void => {
  expect(
    log().filter((event) => event.type === "read" && event.label === "shelf"),
    `${where}: Shelf's service made\n${trail()}`,
  ).toHaveLength(1)
}

/** How a run is drawn: its mode, and where it is, for its failures. */
interface Setting {
  readonly strict: boolean
  readonly refresh: boolean
  readonly where: string
}

/** `steps` played in the app's tree, Shelf drawn above the siblings, then everything taken away. */
const inTree = async (steps: ReadonlyArray<Step>, setting: Setting): Promise<void> => {
  vi.useFakeTimers()
  const first = firstRun()
  current.mockReturnValue(first)
  const lazies = freshLazies()
  // The app's root module, never run again: the first Shelf, swapped by Fast Refresh.
  const { Shelf } = first.shelf
  const ui = (shown: string): JSX.Element => (
    <RegistryProvider>
      <Shelf>
        <Host
          shown={shown}
          lazies={lazies}
        />
      </Shelf>
    </RegistryProvider>
  )
  const { rerender, unmount } = render(ui(""), {
    wrapper: TestRoot,
    reactStrictMode: setting.strict,
  })
  const run: Run = {
    draw: (shown) => {
      rerender(ui(shown))
    },
    refresh: setting.refresh,
    where: setting.where,
  }
  // Shelf alone: its chain.
  expect(namesOf(read())).toStrictEqual(SHELF_CHAIN)
  const last = await play(steps, FIRST, run)
  // Every sibling taken away: Shelf's chain and the chains kept alive alone, past letting go.
  const empty = await stepTo(
    { drawn: emptied(last), edit: undefined, bump: 0, wait: true },
    { ...run, where: `${run.where}, every sibling gone` },
  )
  expectShelfOnce(run.where)
  // Shelf gone too: the chains kept alive alone, for the root's life. Its unmount runs as
  // rerender's act ends, the clock moved after.
  rerender(null)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(LET_GO)
  })
  expect(
    namesOf(new Set(alive().map((instance) => instance.id))),
    `${run.where}, Shelf gone: the chains alive`,
  ).toStrictEqual(namesOf(keptIds(empty)))
  // The root gone: nothing.
  unmount()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(LET_GO)
  })
  expectAllClosed(`${run.where}, the root gone`)
}

/** `steps` played in a story, Shelf named off-tree, then the story taken away. */
const inStory = async (steps: ReadonlyArray<Step>, setting: Setting): Promise<void> => {
  vi.useFakeTimers()
  const first = firstRun()
  current.mockReturnValue(first)
  const lazies = freshLazies()
  // The story's module, never run again: the first Shelf named off-tree.
  const Story = pipe(Host, withOffTreeComponent(first.shelf.Shelf), standalone())
  const story = (shown: string): JSX.Element => (
    <RegistryProvider>
      <Story
        shown={shown}
        lazies={lazies}
      />
    </RegistryProvider>
  )
  const { rerender, unmount } = render(story(""), { reactStrictMode: setting.strict })
  const run: Run = {
    draw: (shown) => {
      rerender(story(shown))
    },
    refresh: setting.refresh,
    where: setting.where,
  }
  // Shelf named off-tree: its chain, for the story's life.
  expect(namesOf(read())).toStrictEqual(SHELF_CHAIN)
  const last = await play(steps, FIRST, run)
  await stepTo(
    { drawn: emptied(last), edit: undefined, bump: 0, wait: true },
    { ...run, where: `${run.where}, every sibling gone` },
  )
  expectShelfOnce(run.where)
  // The story gone: Shelf's chain with it.
  unmount()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(LET_GO)
  })
  expectAllClosed(`${run.where}, the story gone`)
}

describe.each(MODES)(
  "shared services across sibling subtrees drawn lazily in a random succession, $mode",
  ({ mode, strict, refresh }) => {
    it.each(SEEDS)(
      "reuses chains, builds what diverges and keeps their state, in the app's tree (sequence %i)",
      async (seed) => {
        await inTree(sequence(seed, STEPS), {
          strict,
          refresh,
          where: `sequence ${String(seed)} in the tree, ${mode}`,
        })
        expect(alive(), "instances alive after it").toStrictEqual([])
      },
    )

    it.each(SEEDS)(
      "reuses chains, builds what diverges and keeps their state, in a story with Shelf named off-tree (sequence %i)",
      async (seed) => {
        await inStory(sequence(seed, STEPS), {
          strict,
          refresh,
          where: `sequence ${String(seed)} in a story, ${mode}`,
        })
        expect(alive(), "instances alive after it").toStrictEqual([])
      },
    )
  },
)

/**
 * Every edit touching Shelf, in order, beside the random ones, covering the cases off tree (no
 * sequence edits Shelf.tsx): b drawn, reading Shelf from above; Shelf.tsx
 * edited, then Shelf.service.ts (b's and g's service files run again with it), then shared.ts;
 * g loaded for the first time after them, reading the Shelf kept; b taken away and Shelf's service
 * file edited again with g drawn. Each edit keeps every instance, Shelf's own off-tree too (its
 * service made once), g's own made by the newest code over the chain kept.
 */
const SHELF_EDITS: ReadonlyArray<Step> = [
  { toggle: ["b"], flipLive: false, flipKeep: false, edit: undefined, bump: 0, wait: false },
  {
    toggle: [],
    flipLive: false,
    flipKeep: false,
    edit: { file: "view", name: "shelf" },
    bump: 0.5,
    wait: false,
  },
  {
    toggle: [],
    flipLive: false,
    flipKeep: false,
    edit: { file: "service", name: "shelf" },
    bump: 0.5,
    wait: false,
  },
  {
    toggle: [],
    flipLive: false,
    flipKeep: false,
    edit: { file: "shared" },
    bump: 0.5,
    wait: false,
  },
  { toggle: ["g"], flipLive: false, flipKeep: false, edit: undefined, bump: 0.9, wait: true },
  {
    toggle: ["b"],
    flipLive: false,
    flipKeep: false,
    edit: { file: "service", name: "shelf" },
    bump: 0,
    wait: true,
  },
]

describe.each(MODES.filter(({ refresh }) => refresh))(
  "shared.ts and Shelf's files edited, in order, $mode",
  ({ mode, strict }) => {
    it("keeps every instance, Shelf's own included, in the app's tree", async () => {
      await inTree(SHELF_EDITS, {
        strict,
        refresh: true,
        where: `Shelf edited in the tree, ${mode}`,
      })
      expect(alive(), "instances alive after it").toStrictEqual([])
    })

    it("keeps every instance, Shelf's own off-tree included, in a story", async () => {
      await inStory(SHELF_EDITS, {
        strict,
        refresh: true,
        where: `Shelf edited in a story, ${mode}`,
      })
      expect(alive(), "instances alive after it").toStrictEqual([])
    })
  },
)

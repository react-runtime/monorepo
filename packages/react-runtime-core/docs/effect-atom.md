# With effect-atom

Services whose instances hold effect-atom atoms (`effect/reactivity`, `@effect/atom-react`) take
their root from `@react-runtime/core/atom`. The app makes one memo map and hands it to both
sides: `makeAtomRoot` builds the root runtime through it, the framework's own parts alone (the
scope tree and effect-atom's Reactivity, one instance for the services and the atoms), and
`AtomServiceRoot` draws effect-atom's registry, its atoms runtimes building through it, around the
`ServiceRoot`, the memo map held in the registry as long as the root is drawn, whatever reads it.
So a layer built for the app, by `withRootProviders` or an atoms runtime, is one instance
whichever builds it first, freed once neither holds it. The root holds nothing of the app's: its
configuration and its transports (a gateway's socket) are shared services, declared, or carried
by the services reading them (their lists). A story's root (`standalone`) is this same root.
`AtomServiceRoot`'s runtime is its `ServiceRoot`'s, let go with it ([The root](./root)): `makeAtomRoot` once a
drawing, at the app's entry or in a page's root component's `useState`.

```tsx
import { Layer } from "effect"
import { AtomServiceRoot, makeAtomRoot } from "@react-runtime/core/atom"

const memoMap = Layer.makeMemoMapUnsafe()
const root = makeAtomRoot({ memoMap })

createRoot(element).render(
  <AtomServiceRoot
    root={root}
    memoMap={memoMap}
  >
    <App />
  </AtomServiceRoot>,
)

// App declares what its own service reads, as no component's services see what it does not
// declare; the session carries its client, the gateway's socket and the page's configuration.
export const App = pipe(
  AppView,
  withRootProviders(RoutingService, SessionService),
  withComponentProviders(AppService),
)
```

## Server rendering

A page rendered on a server and hydrated in the browser (Next.js, vinext) renders its compositions
there as a browser does: each service built for the render, its atoms read there. Its root is made
by the page's own root component, once a render (`useState(() => makeAtomRoot({ memoMap }))`), so
no two requests share a service, where a module's own root would be the server process's. What
only a browser has is read in two ways. An atom a component reads itself takes effect-atom's
server value (`yield* runtime.withServerValue(atom, () => "auto")`), on the server and as the page
hydrates, so the two agree; a service's hold on the atom keeps it. An atom another atom reads is
read through that atom's own read, which takes no server value, so an atom touching a browser's
globals (`document`, `location`, listeners) does nothing where there are none
(`if (!("document" in globalThis)) ...`). A composition reads its frame the same on the server and
as it hydrates.

No effect runs on a server, so a root there never commits or unmounts, and nothing tells a client
component that a request's render is over (vinext's `after()` reaches one, undocumented for it, and
can run before React's stream stops). A server render's root keeps nothing of it: its
runtime is the collector's with the rest of the request, its component services let go by their own
timers (never claimed), its root's own finalizers not run. No FinalizationRegistry is used
there: Workers promise no call of its callbacks, so it would keep every request's runtime
for the isolate's life.

A service's atoms live as long as the service: each atom in the shape its `make` returns, and each
atom a function in it returns (a family's members), is held in the registry reading it from its
first read until the service is gone, read or not in between. Each is held through a stand-in made over the atom's own prototype and fields, which reads, writes, refreshes and seeds through to it, so an `AtomRuntime` or a labelled atom in a shape keeps its members; a function in the shape is called with its caller's `this`. A component's service's atoms live
as long as its instance: one made for each component instance as long as that, one made for the
app while anything holds it. Nothing starts
before it is read, so building a service asks for nothing. `releaseWhenUnread` opts an atom or a
family out, `(yield* runtime.make(...)).pipe(releaseWhenUnread)`: effect-atom lets it go once nothing reads it,
and makes it again at its next read. An atom made in `make` but not in the shape lives as long as
an atom reading it. This holds for the classes `Service` makes; a class
writing its own `layer` keeps nothing. What must live as long as a service is yielded or acquired in its `make`; what must live
as long as an atom is made or read in that atom (its Effect, a `get` of another atom, a
finalizer). No atom of a service outlives it: the runtime has no `keepAlive` or `setIdleTTL`; on
an atom of the shape made so by hand (a family's member, as it is made) both are left out, the atom
itself let go as any other, with a warning naming it; and `no-plain-atoms` refuses `Atom.keepAlive` and `Atom.setIdleTTL` in any service's `make`, called or
handed on. effect-atom keeps such an atom, and everything it reads, after its last reader: an
instance's would stay in the registry once the instance was gone (a shared service's atoms with
it, after that service closed), a refresh key would run it again only for its run to be refused,
and its close would warn of it as read outside. `releaseWhenUnread` is the one way an atom's life differs from
its service's: it lets go sooner of the atom's own state and what its run acquired, never of a
service it read, which the instance holds for its life whether its `make` or an atom read it.

What a service's atoms run is bound to the service instance. Each run of an Effect or a Stream an
atom made through its runtime starts (`atom`, `fn`, `pull`, `subscriptionRef`, `make` of one) is
kept among the instance's live runs: every pull of a `pull` atom, not its first alone, and a
`subscriptionRef`'s subscription to its ref, given or made. As the instance
closes they are interrupted and their own finalizers run, before the `make`'s finalizers and the
shared services it was built over; a run marked `{ uninterruptible: true }` is waited for instead,
and the `make`'s finalizers run once it ends. A run asked for once the instance is gone (a pull, a
`subscriptionRef`'s read or write) is refused, failing with a message naming the service. So an
atom something outside its instance still reads (a component it was handed to, a shared service it
was registered with) runs nothing over what is gone, and once the instance is gone, a warning
names the atoms still read outside it:

```text
MyService is gone, but live of its atoms is still read outside it. What they run has stopped and
runs no more: read a service's atoms inside its instance, or make what has to outlive it a shared
service's.
```

Synchronous atoms (a value, a function of `get` answering one) hold nothing to stop and are left
as they are. Atoms run without the tree's no-yield setting: a service's build runs
synchronously in the tree, but work an atom resumes after an async step yields as Effect's fibers
do (effect-atom still runs an atom's first part synchronously, in the read).

A service made for the app sees no component's services: the types refuse, where it is declared
(`withRootProviders`, `withModuleProviders`), a `yield*` of one its composition makes for each
instance or of one it does not declare, and its build, or its atom reading one, fails at run time
naming the reader, its component and what it read. (A read the step's types do not see,
`Effect.serviceOption`, is `reads-in-requirements`' to refuse.)

A service's `make` reads its atoms runtime from its context, `const runtime = yield* ScopedRuntime`:
effect-atom's own
runtime API (`runtime.atom`, `runtime.fn`, `runtime.pull`,
`runtime.subscriptionRef`) and every constructor of the Atom module (`runtime.make`,
`runtime.writable`, `runtime.fnSync`, `runtime.family`, `runtime.debounce`, `runtime.map`,
`runtime.withLabel`, ...), with their arguments, each answering an Effect of the atom it makes,
which `make` yields for the atom. Atom's constructors make the atoms they make in Atom, and
`runtime.make` chooses as Atom.make does, by what it is handed: synchronous when it can be, an
`AsyncResult` when it must. `yield* runtime.make(0)` is a `Writable<number>`, a function of `get`
answering a value a plain derived atom, so a service's synchronous atoms stay synchronous and its
views read them with `useAtomValue`; an Effect or a Stream, or a function of `get` answering one,
makes an atom holding an `AsyncResult`, run over `make`'s services, so it may read them. What an
atom's Effect or Stream reads (`runtime.make`, `runtime.atom`, `runtime.fn`, `runtime.pull`) joins
`make`'s requirements as `make`'s own reads do: one inferred set, nothing written.
`runtime.family(f)` takes `f` answering an Effect of the member (`(key) => runtime.make(...)`),
each member made under `make`'s services; `runtime.subscriptionRef(ref)` of a SubscriptionRef given
directly is a plain `Writable`, as Atom's is.

```ts
export class PickerService extends Service<PickerService>()(
  "…/PickerService",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const session = yield* SessionService
    const lists = yield* runtime.atom(Effect.map(CatalogService, (catalog) => catalog.lists))
    const pick = yield* runtime.fn((name: string) => Effect.gen(function* () { … }))
    return { account: session.account, lists, pick }
  }),
) {}
// PickerService.layer requires SessionService | CatalogService, not the runtime.
```

`ScopedRuntime` is a service the factory provides each build (the runtime of that instance, its
atoms' runs bound to it), so it is no requirement of the service's layer.
Outside a make it stays a requirement no layer meets, a type error where the Effect is run or
provided. An Effect the make yields reads the make's runtime as the make does, so a helper making
atoms takes no runtime argument:

```ts
// A count and its bump, for any service whose make yields it.
const counter = Effect.gen(function* () {
  const runtime = yield* ScopedRuntime
  const count = yield* runtime.make(0)
  const bump = yield* runtime.fnSync((_: unknown, get) => get.set(count, get(count) + 1))
  return { count, bump }
})
```

An atom's own Effect may not make atoms through it (its atoms would be made at each run, each kept
among its instance's for good): it finds a runtime there that dies, saying so.

Its atoms run over the services the build sees: the root's, the ancestors' and the shared services
its component declares, held for the service's life. One the component does not declare fails as
the atom runs (`Service not found`), and the types refuse a `Service` the component does not
declare (above). Each atom
runs in a scope of its own; the runtime's Reactivity is the app's, so a key one invalidates
refreshes every other runtime's atoms. In a shared service its atoms' reads are subscriptions held
for that service's life, as its `make`'s are. It is not a runtime effect-atom's factory makes: that
keeps each runtime's layer in an atom no registry lets go, so one per instance would stay behind. Its type, `ServiceRuntime`, is generated
whole from effect-atom's declarations as the installed effect has them (`pnpm run generate`,
scripts/generate.ts, into `.generated/serviceRuntime.d.ts`, which the published package carries):
`AtomRuntime`'s methods, and every function of the Atom module that makes an atom, found by
TypeScript's checker (but `Atom.runtime` and `Atom.context`: a service's atoms run on its runtime);
the runtime hands on every method effect-atom's runtime has and every function of the Atom
module, so an effect-atom upgrade needs nothing written here.

`answered(atom, value)` seeds a registry (`RegistryProvider`'s `initialValues`) with an atom's
value, skipping its first run. effect-atom lets a seeded node go at the registry's next task
when nothing reads it, so a seed read later runs the atom instead. `SeededRegistry` is
`RegistryProvider` holding every answered seed while it is drawn, for a test whose seeds must
answer whenever they are read:
`<SeededRegistry initialValues={[answered(app.catalog.catalog, catalog)]}>`. A seed added on a
later render is seeded into the live registry once and held; a later value for an
atom already seeded is ignored, as `RegistryProvider` ignores its later `initialValues`; a seed for
an atom the registry has already read throws, its first run done.

## Props as atoms: Bound and useBound

A component may take a prop as a value or as an atom it reads itself: `Bound<A>` is `A |
Atom.Atom<A>`, and `useBound(prop)` its value, an atom's read and followed in the registry it is
drawn in, a value handed through (one hook either way). A view handing its controls the atoms its
service makes, and reading none itself, is drawn once; a change draws again the control whose
value it is and nothing else, as MobX's observer components dereference what they are handed:

```tsx
function SettingsView() {
  const settings = Settings.useService(SettingsService)
  const setCols = useAtomSet(settings.setCols)
  return (
    <Range
      value={settings.cols}
      min={5}
      max={50}
      onChange={setCols}
    />
  )
}

function Range({ value, ...rest }: { readonly value: Bound<number> } & InputProps) {
  return (
    <input
      type="range"
      {...rest}
      value={useBound(value)}
    />
  )
}
```

An atom handed as a prop is the same object at every draw (a service's atoms are made once an
instance, a family's member once a key), so a memoized component handed it is not drawn again
when its parent is. A component that redraws
itself from an atom is handed the very same atom again. A value a reader shows is best an atom of
that value alone, compared by value where it is made again (`withEquality(atom, Equal.equals)`), so
an unchanged value tells no reader anything.

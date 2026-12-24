# @react-runtime/core

Dependency injection for React on [Effect](https://effect.website). A component declares the
services it uses. Each drawn instance of the component gets its own instance of them, built over
whatever the components above it provide, and its descendants can read it. The app's root services
are built once, by a root runtime the app makes. Everything lives in a scope tree in that runtime,
so a component always reaches the instance of its own subtree, never a sibling's.

```sh
npm install @react-runtime/core effect react
```

Peer dependencies: `effect` ^4.1.5 and `react` ^19.3.1. The `./atom` entry also needs
`@effect/atom-react`, and the `./vite` entry `vite`. The lint rules (below) are a package of their
own, [`@react-runtime/lint`](https://github.com/react-runtime/react-runtime/tree/master/packages/lint), whose peers are
`@typescript/native` (TypeScript 7) and `effect`; its opt-in ESLint plugin also needs `eslint`,
`@typescript-eslint/utils` and `typescript`.
TypeScript users need `moduleResolution` set to `bundler`, `node16` or `nodenext`, as Effect 4
does.

## Defining a service

A service is one class: its name (its module and class), and how its instance is made,
`Service<X>()(name, make)`. Where it is provided decides what it is: `withComponentProviders`
makes it for each instance of a component drawn, `withRootProviders` once for the app,
`withModuleProviders` for a component's subtree (one factory for every placement).
Its `make` is an Effect: it reads the services it is built on with `yield*`, its atoms runtime
with `yield* ScopedRuntime` (in every placement, its atoms living as long as its instance), and its
component's props with `propsRef`; its layer requires what it reads. A service reading its
component's props is made for each instance alone: `withRootProviders` and `withModuleProviders`
refuse it by type, and its build where it would be made for the app or a subtree. Any other may be
provided in all three.

```ts
import { Effect } from "effect"
import { propsRef, ScopedRuntime, Service } from "@react-runtime/core"

// Made for the whole app where a component declares it with withRootProviders
// (src/services/greeting/Greeter.ts).
export class Greeter extends Service<Greeter>()(
  "greeting/Greeter",
  //
  Effect.sync(() => ({ greet: (name: string) => `hello ${name}` })),
) {}

// Made for each Card drawn (withComponentProviders), over the app's, following its props
// (src/modules/Card/Card.service.ts, beside the Card component).
export class CardService extends Service<CardService>()(
  "Card/CardService",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const greeter = yield* Greeter
    const props = yield* runtime.subscriptionRef(yield* propsRef<{ readonly name: string }>())
    return { title: yield* runtime.make((get) => greeter.greet(get(props).name)) }
  }),
) {}
```

### What a service carries: its second argument

A service lists the services its `make` yields that are made for the app as its second argument,
before `make`, so a component declaring it, in any placement, declares all of it:
`Service<X>()(key, [A, B], make)`. The list names the shared services `make` reads, a library's classes (a gateway client), tags bound to the classes
answering them and entries with root options, both through `configure` (`configure(Tag, { service:
Concrete })`, `configure(B, { keepAlive: true })`, imported from the package, each an entry of its
own). Each service in it carries its own in turn, so a list names only what its service reads
directly. Any class can carry a list as its `providers`: a library's client its binding, so a
service reading the client names the client alone:

```ts
// What an app binds its gateway clients to, once (src/services/socket/gateway.ts): each client
// carries it, with the cache it carries of its own (a client library's graphqlServices).
const GATEWAY = [
  configure(GraphQLProtocol.GraphQLProtocol, {
    service: SocketService,
    eager: true,
    keepAlive: true,
  }),
  configure(GraphQLCache, { eager: true, keepAlive: true }),
]
export const gatewayClient = graphqlServices(GATEWAY)

export const ArticlesClient = gatewayClient(ArticlesGraphQLGroup)

// What its make yields, declared above the class and passed as its second argument.
const requirements = [ArticlesClient, SessionService, ActivityService] as const

export class ArticlesService extends Service<ArticlesService>()(
  "articles/ArticlesService",
  requirements,
  Effect.gen(function* () {
    /* yield* ArticlesClient, SessionService, ActivityService */
  }),
) {}

// A component lists what its own services read; the rest comes with it.
export const Library = pipe(
  LibraryView,
  withRootProviders(ArticlesService),
  withComponentProviders(LibraryService),
)
```

The list may be written in place or, as above, declared above the class and passed by name;
the factory refuses by type, where the list is passed, an entry reading its component's props
(made for each instance alone), and a list missing what a service, class or binding in it reads in
turn (`ArticlesService's providers read ActivityService, which they lack: ...`): what is in a list is
made for the app, so it reads nothing from above. What `make` itself reads the list need not hold:
a read it leaves out comes from above or from what the service's composition declares: made for
the app, the step providing it refuses one undeclared (`ArticlesService reads ActivityService, a
shared service: declare ActivityService in this withRootProviders ...`); made for each instance or
for a subtree, it is read from above (below). Naming exactly what `make` yields
made for the app is the convention. `withRootProviders(X)`, `withModuleProviders(X)` and
`withComponentProviders(X)` walk what `X` carries, down every level, at the type level (the step's
checks count it declared) and at run time, each service once; a tag the walk finds bound to two
classes, or a service given two `includeIf`s, is refused, naming both. A service given no list
carries none: its readers' compositions declare what it reads.

### Names and keys

A definition's first argument is its name: its module and its class, `"Card/CardService"`. Its
module is found by walking up from the file to the nearest `modules` folder (else `services`
folder) inside its package: the folder below it (`src/modules/Card/Card.service.ts`: `Card`;
`src/services/greeting/Greeter.ts`: `greeting`); a file with neither above it takes the package's
name. The file's own name, and any folder between the module and the file, play no part. The name is what the types see, so two services
are told apart by it there (Effect's types and the composition's checks compare a service's key
literal): one class name in two modules is two services.

The plugin `serviceKeys()` (from `@react-runtime/core/vite`) writes each service's key in its
name's place as the module is compiled: the package's name, the path to its module, and its class
(`my-app/Card/CardService`; `src/modules/` and the like left out), unique by path at run time. Add
it to the Vite config, which Vitest reads too:

```ts
import { defineConfig } from "vite"
import { serviceKeys } from "@react-runtime/core/vite"

export default defineConfig({ plugins: [serviceKeys()] })
```

The plugin refuses a name that is not its module and class, and a class without one; the
`service-name` lint rule (below) does in the editor, its fix writing the name. A project laid out
otherwise names its module folders in both, `serviceKeys({ moduleFolders })` and
`composition({ moduleFolders })` (`modules`, then `services`, unset); `skipLeadingPath` sets the
leading folders a key leaves out (`src/modules/`, `src/services/`, `src/` unset). The Effect
language service's key check is for `Context.Service`'s own keys: its key patterns all begin with
the package's name. Without the plugin a service's key is its name.

`CardService.layer` is the layer built for each instance, requiring `Greeter` and the props it
reads. `CardService.make` is the `make` it was given (handed its runtime). The class is Effect's
own `Context.Service`, so it works anywhere Effect takes a service.

The factory marks its instance type, which is what a reader's requirement is, so a step's checks
tell the services among a layer's requirements from the rest, and check them by where the reader
is provided. In `withComponentProviders` and `withModuleProviders` each service a provider reads
that is no earlier step's nor declared for the app (`withRootProviders`, or carried) is read from
above: the composed component's type keeps it (`UpstreamOf<typeof Card>`), an ancestor provides it
as it is drawn, and the lint rule `provided-above` holds the component to being drawn under one.
In `withRootProviders` each is declared before the
step or in it, as a service made for the app sees nothing from above, and none is one the
composition makes for each instance (`X is made for the app and reads Y, which this composition makes for each
instance (withComponentProviders): made for the app, it sees none`). Which ancestor provides one
read from above is the tree's to find, so the types build no graph of the components above. A
plain `Context.Service` (a library's) carries no mark and is not checked; the tree still refuses
one undeclared as it builds.

An instance lives as long as its component, and no prop is taken to stay as it was, an id
included. `propsRef<P>()` hands its component's props as one `SubscriptionRef`, as its view is
handed them: the props it is first drawn with from that first render on (so an instance has them
as it is made), then written after each commit where they changed shallowly. Its atoms read them
through `runtime.subscriptionRef(ref)` (`get(props).name`, above), which tells its readers only when
what they read changed; `SubscriptionRef.changes(ref)` is a stream of them. A service reads them
and never writes them; its component's caller does, through the props it hands. A prop that
picks among things the view shows (a selected id over external data) is better an `Atom.family`
the view reads by the prop: no write, one render.

## Composing and reading

A component declares the services it makes with `withComponentProviders`, and its view reads them
with its composed component's hook, `Component.useService(Service)`: its own component services
alone, one by its tag. What is above it, a parent's services, the root's, or the shared services
its `withRootProviders` declares, is reached only in its own service's `make`
(`yield* ParentService`), which hands the view the atoms it needs.

```tsx
import { pipe } from "effect"
import { withProps, withComponentProviders } from "@react-runtime/core"

export const Card = pipe(CardView, withComponentProviders(CardService)) // <Card name="ada" />

function CardView() {
  const card = Card.useService(CardService)
  return <h2>{card.title}</h2>
}

export const Badge = pipe(BadgeView, withComponentProviders(BadgeService, ExtraService))

function BadgeView() {
  const badge = Badge.useService(BadgeService)
  return <b>{badge.label}</b>
}
```

`withComponentProviders(A, B)` makes an instance of each service for every instance of the component
drawn, once, each built over the services above it and the ones it lists before it (so a layer may
require them), and handed its component's props (`propsRef`): the composed component requires the
props its services read (`<Card name="ada" />`). A component providing a service an ancestor
provides too gets its own. It also takes a tuple, `withComponentProviders([A, B])`, and a function declaring
the services with options, handed the caller's props as its second argument, returning a tuple or
one service: `withComponentProviders(({ configure }, props) => [A, configure(B, { debug: props.verbose })])`,
`withComponentProviders(({ configure }) => configure(A, { disposeAfter: 5000 }))`. `configure` returns the
service itself, so what the function returns is typed in order as the other forms are; it runs for
each instance as it is made, so options may follow its caller's props. The options are how long an
instance outlives its component (`disposeAfter`, 1 s unset), its life logged (`debug`) and whether
it is made as its component mounts (`eager`, true unset), a component's service's alone. A
component's services are made as it mounts, whether or not anything reads them, as Effect cannot
tell whether a service's atoms will be read; `configure(A, { eager: false })` waits for its
composition's first read, its view's hook or a lookup from below. A composition's component
services are made together, so they wait only when none of them is eager. A part of the
composition that loads later (behind `lazy`, with a component between the steps, which
`composition-order` refuses) joins after its eager services were made, which are then made again
under it; `eager: false` on them waits for it. Several `withComponentProviders` steps compose one component in the order
written, each one's services built under the ones before.

It takes this package's services, any of them, the ones `withRootProviders` takes too: a class
with a layer of its own (a library's) is a type error in any of its forms, and a `TypeError`
naming it at run time; it goes in `withRootProviders`, below.

An interface is an abstract service: the factory given the shape and no make,
`abstract class Transport extends Service<Transport, Transported>()("Transport") {}` (the
`abstract` keyword optional, the factory making it abstract either way): its own key, the factory's mark, no layer, so it is never declared bare (a type error, and a
`TypeError` saying to bind it). A concrete class implementing it keeps its own key (inheriting the
abstract's would give every implementation one) and is tied to it by `configure`'s `service`
option, which `configure` offers for an abstract service (or a plain tag) alone, and requires
there: a class with a layer takes the other options alone, so the editor never offers it `service`.
`configure(Transport, { service: HttpTransport })` in `withComponentProviders` provides
`Transport` for each instance drawn, made by `HttpTransport`'s `make`, a service whose make's shape
fits `Transport`'s, built for the instance and reading its component's props through `propsRef` as
any service made for each instance does; in `withRootProviders` it binds one for the app (below),
any service reading no props. The view reads it by its abstract class
(`Player.useService(Transport)`), a component's service below by `yield* Transport`, read from
above as any service is. A class whose
shape does not fit, or a concrete service bound so, is a type error saying which. Handed the caller's props, the function form may
pick the class: `withComponentProviders(({ configure }, props) => configure(Transport, { service:
props.offline ? OfflineTransport : HttpTransport }))`. New props that pick another class swap
it in behind the binding, once the draw that changed them commits, and make nothing else again.
What reads `Transport`, the view and a service after it or below it,
holds a facade, made once from the first class's shape: its atoms read (and write) the class
bound now, its functions call it, and a function's atom (a family's member) forwards to the member
the class bound now makes for that argument. So every reader keeps its instance and its own
atoms' state, its atoms follow the swap at once, and its calls reach the new class. The class
picked is built over what the first was (the nodes above, the component's props, the shared
services its component declares) before the facade points at it, and the class switched away from
is let go after, its finalizers and its atoms' runs with it; one that fails as it is built is
thrown into the binding's component's error boundary, the facade still pointing at the class it
had. New props that pick the same class change nothing. A class over another component's abstract
service reads that one's facade and follows its swaps the same way.

A reader made again for no swap holds what the facade hands it for good, so an abstract service's
shape holds atoms, functions (families too) and plain objects of them, which follow the class
bound now: `Service<X, Shape>()` refuses a shape holding a plain value by type, naming it
(`port: an abstract service's shape holds atoms, functions (families too) and plain objects of
them, ...`). A value a reader takes from one of its functions as it is built, in its `make`, is the
first class's for good too: `no-build-time-calls` (below) reports that call, which belongs in an
atom or in a function the `make` hands on.

With `keepAlive: true` beside `service`, the binding keeps each class it picks alive while its
component is drawn: `configure(Transport, { service: props.offline ? OfflineTransport :
HttpTransport, keepAlive: true })`. The class switched away from keeps its instance, its atoms
running and its component's props reaching it (`propsRef`), and picking it again points the facade
back at it as it was left, its state with it; nothing is built again. Not kept, a class switched
away from is let go once the facade points at the next, with any the binding kept before. All of
them go with the component. `keepAlive` takes `service`; a class configured by itself has nothing
to keep.

The binding's own node is made again only when a service its classes read outright is made again
(a shared service over a tag its component's props bind to another class, below), from the class
picked then, with a facade of its own; its readers are made again over it as they are over any
service made again, and the classes it kept are let go. A service its classes read optionally
coming or going makes nothing again (`optionalService`, below). A shared
abstract service is bound in `withRootProviders` (below), where a class picked by props is swapped
in too, behind a facade the component instance keeps over the shared instance it holds.
A plain Effect tag (a library's, `Context.Service<X, Shape>()(key)`) binds the same way in either,
but carries no mark, so the types do not check what reads it.

What a service shares reaches it as context: a service's `make` and the atoms it makes read the
services they are built on with `yield*` (the root's, an ancestor's, the shared services their
component declares), and the tree supplies each by where the component is drawn. A layer is never
how they get one: composing `ParentService.layer` or a shared service's layer into a service's
own (`Layer.provide`, `Effect.provide`) builds a copy of its own instead. What a service owns it may
build as a layer (a client for an endpoint its component is given, say), in its `make`, living
as long as the instance, or in an atom, living as long as the atom; every instance builds its
services, and every such layer, anew (a fresh memo map; atoms carry none), so the copy is that
instance's alone, a composition drawn inside it providing the same service included. What such a
layer should share it leaves as a requirement, which context meets.

`withRootProviders(A, B)`, or `withRootProviders([A, B])`, provides services for the whole app
instead: one instance, shared by everything that relies on it. Its instance lives in a scope of its
own (the tree keeps it in Effect's `RcMap`). It is built only when something first reads it and
no instance its declaration reuses is alive, never as its component is placed: a shared service
that only a service absent for the props drawn needs is declared and never built. It is kept alive
while anything relies on it, let go once the last is gone, and built again when something reads
it again. What relies on it:

- each of the declaring component's own services that has read it (in its `make` or an atom), from
  that read for as long as that instance lives, which is let go first;
- another shared service whose `make` reads it, or whose atoms do, as long as that one lives, which
  is let go first;
- the root, for one configured `keepAlive` (below), from its creation.

A build that fails or waits leaves nothing behind: the next to need the service builds it again.

A component is self-sufficient: its `withRootProviders` declares every shared service it needs, in
any order, and a build sees no other. It lists those its own services read; each carries what it
is built over (its list, above), which is declared with it. Its own
services see the shared services it declares alone, each acquired as the service first reads it
through its class and held from then as long as the service lives; a shared service built for it
sees those it declares too. One another component declares, even one drawn
above it, is not found (`Service not found`), so a component drawn alone (a story, a test) behaves
as it does in the app. They are all declared before any is built, so one read by another is built
as it is read, and a cycle among them fails, naming it. So does a cycle of holds through their atoms: a shared service whose atom reads another that already holds it, through its `make` or an atom at any depth, or one built for that read whose `make` reads the reader back, would keep both for the app's life; the read fails naming the cycle (`A -> B -> A`). Another component may have built one
already: it is reused. Modules provide what their services read (`pipe(View,
withRootProviders(CatalogService, SessionService), withComponentProviders(MakerService))`), so whatever is
drawn holds what it uses. A shared service is built over the root's own parts (the scope tree,
Reactivity) and the other shared services its component declares, carried ones included, alone (a
component's service it requires fails its build, naming it), and reads no component's
props: it refuses by type a service whose layer reads them, and its `propsRef` throws, naming it.
It is built through the root runtime's memo map, which an app with effect-atom shares with the
registry (below), so an atoms runtime over the same layer gets the same instance, and a resource it
builds (a transport in its layer) is one with the atoms' too.
What a component declares is built as its services first read it, so a module whose parts need
different services (each under a tab, say) may declare them all or leave each to the part's own
module; nothing is built for a part not drawn.

In a shared service's `make`, a read counts when it runs the class: `yield* A`,
`Effect.all({ a: A })`, `Effect.service(A)`, `A.use(f)` and `A.useSync(f)`, building `A` if it is
not built yet. That holds for a class `Service` made and for any other one a component declares as
shared (a plain `Context.Service`, a library's), whose evaluation and Effect's own `use` and
`useSync` the tree takes over as it declares it; a library's own `use` is left as it is.
`Effect.serviceOption(A)` and a read of `Effect.context()` take the service out of the context
without running the class, so they acquire nothing: they find `A` only once a read through its
class acquired it there (`reads-in-requirements` refuses them in a make).

Shared is the default. `withRootProviders(({ configure }) => [A, configure(B, { keepAlive: true
})])` keeps `B` alive with nothing relying on it: the root holds the instance from the moment a
declaration keeping it alive acquires it, built then or already alive, for the app's life, so a page
left and drawn again finds the same instance, and what it reads stays alive with it. `keepAlive`
holds an instance and makes no other: every declaration of `B`, kept alive or not, shares the one
built alike (what it read resolving to the same instances), and in one composition two declarations
of `B` keep it alive if either does. It follows props (`configure(B, { keepAlive: props.keep })`):
turned on, the instance the component holds is kept from then on; turned off, nothing is let go,
one kept staying kept; neither makes anything again. With `eager: true` it is made as its
composition is placed rather than at its first read. Together they suit what has to outlive every
reader whatever React draws, a connection or a response cache, under services that hold no state of
their own and are made as they are read and let go with their readers; a shared service with state
of its own, not to be shared across the app, is a module's (`withModuleProviders`). It takes `debug`
too, as `withComponentProviders`' function form does.

A shared service is found by its concrete class: readers inject that class (`yield*
HttpTransport`), one instance for the app. A shared abstract service (or a plain Effect tag) is
bound to one in the same `withRootProviders`: `configure(Transport, { service: HttpTransport })`
declares `HttpTransport`,
made for the app or found alive by its class, and makes `Transport` read as it by what is built
for this component (its shared services and its own). The tag is never found by itself: a
component reading it binds it, and every shared service declared beside it that depends on it
reads it through that binding. What read a tag is shared only with components resolving it the
same way: each instance of a shared service is reused only by a declaration that resolves what
its make read (the tags, and the shared services it read in turn, at any depth) to the same
instances, and is built again for another. So `Feed`, reading `Transport`, is one instance for
the components binding `Transport` to `HttpTransport` and another for those binding it to
`OfflineTransport`, and so is a `Board` reading `Feed`; `HttpTransport` and `OfflineTransport`
are one instance each, and a service reading neither is one for all. A component declaring a
service it reuses declares what that service read too, as the types require for shared services
(a plain class they leave unchecked: one not declared is not found, as when the component is
drawn alone). A shared service reads its tags in its make: one read later, in an atom (of a tag,
or of a service depending on one), is refused, as others may already share the instance matched
on what its make read. The bound class must be a shared service making the abstract service's
shape, and the abstract service a shared one (a component's is bound in `withComponentProviders`),
refused by type and at run time. A shared service reading a shared abstract service its composition
does not bind is a type error saying to bind it (`Timer reads Clock, a shared abstract service:
bind it in this withRootProviders or one in front of it, …`); one reading a plain tag is seen at
run time alone. Bindings are the declaring component's alone, so a component bringing in a shared
service binds every abstract service in the chain below it, at any depth (`Head` over `Middle` over
`Source`: both bound): nothing else can, not an ancestor, nor another component with the same
chain alive, and one missing is refused by type and at run time. A binding follows the
component's props (`configure(Source, { service: props.fast ? FastSource : SlowSource })`), and its
component's own services follow it without being made again: they, and its module-scoped services, read the tag through one facade the
component instance keeps, over the shared instance it holds, as a per-instance binding's readers
do (above). Picking another class acquires the instance bound now (found alive, the same chain
kept alive by a component since taken away included, or built), points the facade at it, and only
then lets go of the component's hold on the one before, a moment later as any hold it drops: that
one lives on while anything else holds it, another component or the root for one kept alive
(`keepAlive`), so picking it again finds it as it was left, and picked back within the moment it
is borrowed back. What read the tag keeps its instance and its own state, its atoms following the
instance bound now; a value taken from one of its functions as it was built stays the first one's
(`no-build-time-calls`, below). A shared service read over the tag is no facade's reader: it
reads the instance bound for its component itself, and each of its instances is one a resolution
of what its make read, so the component's hold of it moves to the one matching now (found alive
or built), and the component's services that read it are made again over that one, and what reads
them. A class picked that fails as it is built is thrown into the component's error boundary, the
facade left on the one before. A service reading the bound class itself (`yield* SlowSource`)
reads that instance, no facade, and is made again once the tag is bound to another (its component
declares the class while it binds it alone). A shape a facade cannot follow (no plain object, a
plain Effect tag's say) is read as it is, and a flip makes its readers again as before. A
component binds a tag for each instance with `withComponentProviders` (above). A test or a story
hands a stand-in for a class through its root's layer, which the components' declarations then
use.

`configure(S, { includeIf: condition })` holds `S` only while the condition, read off the
component's committed props, holds: `withRootProviders(({ configure }, props) =>
configure(LiveSocket, { includeIf: props.live }))`. Its component's services read it optionally,
with `optionalService(LiveSocket)`: an atom of an `Option` of a stand-in that follows it, some while the condition holds and
none while it does not (below, "Optional component services"), made again for neither. A read
outright (`yield* LiveSocket`) is refused by type, whatever the step declares it beside (`Reader
reads LiveSocket, which this composition declares with includeIf: read it with optionalService(…)`),
and at run time while the condition does not hold, naming `includeIf`. Turning true builds what a
reader's optional read holds (the instance another component or shared service holds already is
reused, else it is built). Turning false lets go of the component's holds a moment later: the
instance lives on while anything else holds it (another component declaring it, a shared service
another component declares that read it), and goes after the last; the readers' atoms answer none
at once. A
shared service that another shared service declared beside it depends on
takes no `includeIf`: `withRootProviders` guarantees the dependencies of the shared services it
declares, so a step declaring both is refused by type (`Socket is declared with includeIf, and
Mirror, declared beside it, depends on it`), and a shared service reading one at run time is refused
too, whatever the condition (a plain class the types do not see). A component's own services may
read a conditional one, while it holds.

| The view reads                                      | With                            |
| --------------------------------------------------- | ------------------------------- |
| one of its composition's component services, by tag | `Component.useService(Service)` |
| the props its caller hands                          | its own parameter               |

Every composed component carries its own hook, `useService`, typed by its composition: a service
its `withComponentProviders` does not declare is a type error, a shared one its
`withRootProviders` declares included (a component service of its own yields it and hands the view
what it needs), and at run time it refuses the same, and throws, naming the composition, when read
outside an instance of it, or in the view of a composition drawn inside it: a descendant never reads its parent's
services in its view, it reads them in its own service's `make` (`yield*`, read from above) and
hands its view what it needs. Only the view reads them: a component the view draws that reads
state is a composition of its own, its service yielding the one above it, in the `modules/` folder of the module whose file draws it; a list's items take
props from it when the list's length is unknown or above 100, and are compositions of their own
otherwise (the `view-reads-own-services` rule holds it). A component that only
attaches a service for its descendants writes `withComponentProviders(Service)` alone, naming it nowhere:
its view need read nothing, and each composed component drawn inside it is a descendant, its own
instance built over the attached one.

The hook is called on every render, as any hook is (one called under a condition is refused by
React's rules); its argument may say what it reads, a ternary of services, or `undefined` for none:

```tsx
function EditorView({ editing }: { readonly editing: boolean }) {
  // The editor's service while editing, the viewer's otherwise.
  const panel = Editor.useService(editing ? EditorService : ViewerService)
  // A service read under a condition alone: undefined otherwise.
  const draft = Editor.useService(editing ? DraftService : undefined)
  // ...
}
```

It answers the instance of the one picked, typed as the union of their shapes, and `undefined`
where `undefined` is picked. What it may pick are its composition's services provided always.

A service built over another (`yield* ParentService` in its `make`) is built over the instance its
ancestor has for its whole life, as no instance is made again while its component is drawn: a
chain of services across compositions cannot go stale. A component hidden by React's `Activity`
keeps its React state while its effects are cleaned up: shown again within `disposeAfter` it keeps
its instances, past it they were let go, and it makes them anew (its descendants reading them
again), never showing a closed one. Its composition is kept as long as React keeps the component,
however long it is hidden: its parts, a component between its steps included, are placed again
as they were, in their order, its view's state kept. It goes once React lets go of the component
(gone for good, or a render that never committed).

Fast Refresh (Vite's React plugin, or any setup on React's refresh runtime) works on a module
defining a composition, and keeps state as React does: edited, its view keeps its React state and
draws the edited code at once, and every service instance is kept, a component's and a shared one
(`withRootProviders`) alike, with its atoms and their state. Edited service code reaches the
instances made after the edit: a component drawn later, a chain of shared services no instance
alive matches, one let go and made again. A module not run again that still holds the old composed
component reads the same instances through it, and a story's component named off-tree
(`withOffTreeComponent`) keeps its instances the same way.

### Optional component services

A component service is provided for some props alone when its step's function form leaves it out
of the lists it returns, a ternary's (or an `if`'s) branches differing:

```tsx
pipe(
  View,
  withComponentProviders((_, props) => (props.extra ? [Base, Extra] : [Base])),
)
```

That is the one way: a component service takes no `includeIf`, and behaviour that changes with
props goes in what `service:` is handed (`configure(Transport, { service: props.offline ?
OfflineTransport : HttpTransport })`). The types read it off the lists: a service in every list the
function can return is always provided, one in some of them alone is not (a list built at run time,
which no type tells apart, counts as providing all it may hold). Such a service is read with
`optionalService(Extra)` in a component service's `make` (or one of its atoms), which answers an
atom of an `Option`: some while a component above provides it, none while it does not. Nothing that
read it is made again as it comes and goes: the scope tree follows the read and sets the atom.
What it answers while present is a stand-in, a facade made from the first instance present (none
before: a stand-in is made from an instance) and pointed at whichever instance is present now, the
same object across absences and returns, so an atom derived from its members keeps its identity
and follows the instance made anew; a shape a facade cannot follow (no plain object) is handed as
it is, a new object at each return. Its value is read in an atom, closed over from the `make`:

```ts
class Status extends Service<Status>()(
  "chat/Status",
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const clock = yield* optionalService(Clock) // Atom<Option<Clock's shape>>
    const time = yield* runtime.make((get) =>
      Option.match(get(clock), { onNone: () => "no clock", onSome: (c) => get(c.now) }),
    )
    return { time }
  }),
) {}
```

The view's `Component.useService(Extra)` is refused (a view reads the services its composition
provides always, and a service of its own hands it what follows Extra), and so is a later step's
service reading it outright (`yield* Extra`). A descendant's read of it is what the lint rule
`no-upstream-optional-services` flags (all a descendant's service holds
is the class, so no type sees it); at run time such a read fails, saying so, while the list leaves
it out, and is found while it does not. `optionalService` adds no requirement. One atom a reader's
build and service (asked again, the same atom), followed while that build lives. A shared service's
`make` reading one optionally reads what its component declares once, for its life (an atom of that).

A step's services are its join's: nodes beside each other under the node the step entered, linked
while provided, with what is drawn after the step hanging under the join, whatever its list holds
(a function form's list empty for some props has its join all the same). A service
listed or left out therefore moves nothing: what read it optionally follows it, the rest keep their
instances. One left out is let go, with what was built over it, and made anew if listed again.

`withRootProviders` declares what its component's services and its own shared services need,
whatever the props, with no exception: one that only an optional component service needs is
declared all the same, and built only once that service is listed and reads it. A function form
whose lists differ in what they hold is refused by type (`Ledger is declared in some of the lists
this withRootProviders returns alone`); a ternary of one shape, or a binding picking a class by
props, is taken.

### Module-scoped shared services: withModuleProviders

`withRootProviders` shares one instance of a service across the app, so a stateful one leaks its
state into every component declaring it, however far apart. `withModuleProviders` scopes a shared
service (a `Service`, the same classes `withRootProviders` takes) to a component's subtree:

```tsx
pipe(
  EditorView,
  withRootProviders(({ configure }) => [configure(Source, { service: HttpSource })]),
  withModuleProviders(({ configure }) => [Draft, configure(History, { disposeAfter: 5000 })]),
  withComponentProviders(EditorService),
)
```

A declaration is a constructor called on demand: nothing is made until a service reads it, a
component service of the composition or below, or another module-scoped one. A read resolves to
the nearest declaration of the class above the reader, and that declaration makes it, once, with
its own configuration and over its own component's declarations for the app, living as long as its
component instance (siblings each their own). So a composition below declaring the class makes its
own, which its subtree reads in place of the one above: any level overrides; a module-scoped
service never reuses an instance above it, its declaration's or the app's. What a module-scoped
service reads, and what it carries (its list), is the app's, declared for the app with it, or
module-scoped: declared in a `withModuleProviders` in front of it, or in its own. An instance
provided for the app never sees a module-scoped one. Drawn alone, in a story, a component is its
own module.

The services of one `withModuleProviders` read each other, in any order, as `withRootProviders`'
shared services do:

```tsx
pipe(
  EditorView,
  withModuleProviders(History, Draft), // Draft's make yields History
  withComponentProviders(EditorService),
)
```

Each is made by its own declaration, with its own configuration, the first time it is read, by a
component below or by another declared beside it, so a read beside it resolves to the very instance
a component below would get. The one reading is built over it, in its `make` or in an atom
(`ScopedRuntime`), and let go before it when their component goes, whichever was written first. A
cycle (`Draft` reading `History` reading `Draft`, directly or through more) is refused naming it,
`The module-scoped services .../Draft -> .../History -> .../Draft ... are each built over the next`,
as the first of them is made; the types refuse it before that, at the classes' definitions (each is
referenced in its own base expression, TS2506), so it is met only through a read the types cannot
see. `withComponentProviders` keeps its rule: one step's component services read none of each
other.

Its configure takes `eager` (made as its component mounts, whether or not anything reads it),
`disposeAfter` (how long it outlives its component) and `debug`; no `keepAlive`, its life being its
component's. `withRootProviders`' configure takes `eager` too: the service provided for the app made
as the component mounts, held by it as a read would hold it.

A class is one or the other in one composition: declaring it both with `withRootProviders` (or
carried by a service it declares) and with `withModuleProviders` is refused, as which instance its
services read would be ambiguous; pick another class for the one provided for the app. Across
components the closer wins: a component declaring for the app a class an ancestor declares
module-scoped reads the app's, its own declaration being the closer, and one declaring module-scoped
a class an ancestor declares for the app reads its own.

A composition below reads an ancestor's module-scoped service without declaring it (declared, it
would make its own): its service yields it (`yield* Draft`), and the scope tree finds the nearest
declaration of `Draft` above, which makes it as it is first read. Its type keeps it as read from
above (`UpstreamOf`, next section), as a component's service read from above is kept, and a story
of such a component names the component declaring it off-tree (`withOffTreeComponent(Editor)`),
which its types and `standalone-covers-descendants` ask for.

### What a service reads from above

What a composition's services read that no step of it provides nor declares is read from above,
an ancestor's: a component service of a component it is drawn under, or a module-scoped service an
ancestor declares. Nothing names it in the pipe; the types infer it from the services' requirements
(their makes' `yield*`s) and keep it on the composed component's type:

```ts
export const ThemeEditor = pipe(
  ThemeEditorView,
  withRootProviders(ThemesService),
  withComponentProviders(ThemeEditorService), // its make yields ArticlePageService and ThemesService
)
// UpstreamOf<typeof ThemeEditor>: ArticlePageService's instance (ThemesService is declared).
```

A step's services read from above what no step before theirs provides and neither their step nor a
step before it declares for the app; a later step providing it covers nothing above the reader. A
`withRootProviders` service reads nothing from above: one it reads undeclared is refused there,
naming it (`"Reads reads Shared, a shared service: declare Shared in this withRootProviders or one
in front of it, or carry it"`). The services one `withComponentProviders` declares read none of each
other, in either order and through a binding (`configure(Abstract, { service })`, read by the
abstract): the services of one component instance are each a domain or a strategy of their own, so
what two of them need comes from a service above or a shared one (`withRootProviders`), and their
order is never resolved for them. A read of one a step before it provides for some props alone is
refused by type (`optionalService`, Optional component services). The view never reads what comes
from above: its own hook reads its own composition's services.

Where it is drawn decides whether something above provides it. As it is drawn, the nearest
ancestor providing each is found; a build reading one none provides fails, naming the reader, its
component and the compositions that provide it (or that one is left out of a list above for its
props now). Before anything runs, the lint rule `provided-above` walks up from each composition to
the root drawing it and reports, at the service reading it, a path on which nothing provides it,
naming the path and the compositions providing it, or, none providing it, that one meant for the app
is declared or carried (a `withRootProviders` declaration forgotten is met so, read from above where
nothing provides it). A story holds the components it names off-tree to it (Drawing a component
alone, below).

A service's instance type carries its layer's requirements, so the types know what a service read
from above reads in turn, transitively: what `standalone`'s checks (Testing, below) and the lint
rule `standalone-covers-descendants` follow. Two service classes each reading the other are refused
by type as they are declared.

A component drawing itself below (a folder tree, each folder's service reading the folder it is in)
reads its parent through an abstract service it binds to its own service: a class cannot read
itself in its own `make` (TypeScript refuses it as "referenced directly or indirectly in its own
base expression"), and a service's own reads start above its node, so each finds its parent's,
never its own or a sibling's (the binding its own step makes covers nothing it reads: read from
above, its parent's):

```ts
abstract class ParentFolder extends Service<ParentFolder, FolderShape>()("…") {}
// Read optionally (optionalService(ParentFolder), an atom): the top folder finds none.
const Folder = pipe(
  FolderView,
  withComponentProviders(({ configure }) => configure(ParentFolder, { service: FolderService })),
)
// Or read outright (yield* ParentFolder), from above: the top drawn under a component providing it.
const MarkedFolder = pipe(
  FolderView,
  withComponentProviders(({ configure }) =>
    configure(ParentFolder, { service: MarkedFolderService }),
  ),
)
```

### The caller's props

The caller's props reach the view as its parameter, as any component's do, and its services
through `propsRef`. `withProps<Props>()` declares them for a view that takes none (or only some of
them): the composed component requires `Props`, the steps' function forms are handed them typed,
and the view is handed them too; a view taking a prop `Props` does not declare is a type error.

```tsx
interface Props {
  readonly title: string
}

function TitledView({ title }: Props) {
  const badge = Titled.useService(BadgeService)
  return <h2>{`${title} ${badge.label}`}</h2>
}
export const Titled = pipe(TitledView, withProps<Props>(), withComponentProviders(BadgeService)) // <Titled title="hello" />
```

`withProps(mapper)` derives what the steps, the services and the view are handed from what the
caller hands, each time the caller's props are drawn: a synchronous function from the props to the
same props (a label worked out of a count, say), typed by them alone. The props a binding,
`includeIf` or `keepAlive` reads are then the mapper's:

```tsx
const labelled = (props: Props): Props => ({ ...props, label: props.label ?? `${props.count} new` })

export const Badge = pipe(BadgeView, withProps(labelled), withComponentProviders(LabelService))
```

The props reach the view as the caller commits them. React may render a component with props and
then discard that render (a transition, Suspense); a discarded render never reaches the view, nor
its services. A composition memoizes its view and draws it with the props its caller has
committed, in a second synchronous commit before the browser paints, once when they change and
not at all when its caller draws again with the same props. A parent's layout effect in the first
commit still sees the view's previous output. `withProps` goes right before the first step
(`withComponentProviders` or `withRootProviders`), after any other higher-order component, whose
type would keep no declaration.

Other higher-order components (`memo`, `observer`, `connect`) go before the first step. One
after the last step is another component, which carries `useService` only where it copies its
component's statics: `connect` and hoist-non-react-statics in their types too, mobx's `observer` at
run time alone; `memo`, a closure and `React.lazy` leave none, a type error. Between the steps the composition stays the last step's, its hook typed with every
step's services. Wherever
they end up, a composition whose other components pass their props on still draws one provider and
builds each instance once. One that draws its component without its props splits it: what it
draws is a composition of its own, below the steps after it, as its type says when it is typed
honestly (returning a component that takes no props). That part's view reads the part's hook, and
a service after the split cannot yield one before it. The lint rule `composition-order` keeps
them in their place. An `observer` tracks the component it wraps, so it goes on
the view itself (first in the pipe) to re-render the view on what it reads; props a higher-order
component like `connect` injects reach the view as its own props.

## The root

The app makes one root runtime over `ROOT_LAYER` and its root services, and draws its tree under
`ServiceRoot`:

```tsx
import { Layer, ManagedRuntime } from "effect"
import { ROOT_LAYER, ServiceRoot } from "@react-runtime/core"

const runtime = ManagedRuntime.make(ROOT_LAYER.pipe(Layer.provideMerge(Greeter.layer)))

createRoot(element).render(
  <ServiceRoot runtime={runtime}>
    <App />
  </ServiceRoot>,
)
```

Every lookup in the tree ends at the root services, so any component's layer may require them.

`ServiceRoot` owns the runtime it draws: it lets it go a microtask after it unmounts,
so StrictMode's remount keeps it, and with it every service drawn below it at once, whatever keeps
one alive otherwise (`keepAlive`, `eager`, `disposeAfter: Infinity`, module-scoped ones), and what
their atoms run. Unmounting the component that draws the root lets everything go. A root whose render never commits (it threw, or React threw the
render away) is let go by a later root's first commit, or, with none after it, once React lets go
of its state (a FinalizationRegistry, whose callbacks no runtime promises to call). A runtime let
go is not drawn again (Effect refuses a disposed `ManagedRuntime`), so make one where its root is
drawn, once a drawing; a root hidden by React's `Activity` is let go with the rest and needs one
made anew. Two mounted roots over one runtime keep it until the last goes, and a runtime handed on
a later render is not taken.

## With effect-atom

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
`AtomServiceRoot`'s runtime is its `ServiceRoot`'s, let go with it (above): `makeAtomRoot` once a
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

### Server rendering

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

### Props as atoms: Bound and useBound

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

## Testing

From `@react-runtime/core/testing`:

- `TestRoot`: a root of its own for each render, over an optional `layer` of root services.
  Example: `render(ui, { wrapper: TestRoot })`. Unmounted (Testing Library's `cleanup`, or the
  test's own `unmount()`), it lets everything go: every component's service, its root services,
  their finalizers run. To watch a component's own letting go (`disposeAfter`), remove the
  component and keep the root: `rerender(null)`. A render that throws, or that React throws
  away, before it commits is let go too (its own `ServiceRoot`'s).
- `buildServices(layer)`: the app's root services, built once for a test and kept while a root
  drawn over them lives, as an app's are while it runs: let go once the last such root
  unmounts. `get(Tag)` returns an instance to seed or read, and `layer` provides those same
  instances. Once they are let go, `get`, a root or a `built()` over `layer` throws, saying to call
  `buildServices` again.
- `testRootWith(layer)`: a `TestRoot` over that layer as a wrapper.
  Example: `render(ui, { wrapper: testRootWith(services.layer) })`.
- `providersLayer(services)`: the layer a list of services makes, in any order, as
  `withRootProviders` builds them, with what each carries (its list): an app's root services
  from the list its root component declares. Those handed in are built anew each time; what they
  carry, through the memo map the layer is built with (a client and its cache found again).
  Example: `buildServices(providersLayer(ROOT_SERVICES))`.
- `built(Service, layer)`: a service's instance out of its layer, kept for the test. Built over
  a `buildServices` layer, it is let go with those services, before them.
- `propsLayer(props)`: the props a service reads with `propsRef`, where no component draws it.
  Example: `built(CardService, CardService.layer.pipe(Layer.provide(propsLayer({ name: "ada" })), Layer.provide(app.layer)))`.
- `Provide`: a stand-in for an ancestor's service.
  Example: `<Provide layer={Layer.succeed(PageService, page)}>`. Built once a drawing, under
  StrictMode too.
- `standalone(options?)`: the last step of a story's or a test's pipe over a composed component,
  drawing it alone (below).

### Drawing a component alone: standalone

A story file builds a pipe on top of the enhanced component, naming the components above it whose
services it reads:

```ts
export const EditorAlone = pipe(
  ThemeEditor,
  withOffTreeComponent(ArticlePage, { id: "p1" }),
  standalone(),
)
```

`standalone()` draws the component under a root of its own, the app's (`makeAtomRoot`'s, with
effect-atom's registry, one a drawing, let go as it unmounts), and
above it each component its story names with `withOffTreeComponent`, drawn as a composition of its
own from its pipe with what the story draws inside it in place of its view: its component
services, handed the props the story gives it (typed by the component's caller props, optional when
it requires none), and the shared services it declares, with their `configure` options, `keepAlive`
and an `includeIf` over those props among them. Those props are what goes into its `withProps`
(its mapper runs on them, as in the app). A parent changing them over time, which the story does
not draw, is a third argument: an Effect `Stream` of the props, made from the ones given, run while
the story is drawn, each value handed to the named component as a parent's new props are (a
binding flipped on a schedule rebinds its services, and what reads them below):

```ts
const flapping = (props: OwnerProps) =>
  Stream.iterate({ ...props, fast: !props.fast }, (now) => ({ ...now, fast: !now.fast })).pipe(
    Stream.schedule(Schedule.spaced("1 second")), // waits before every value, the first too
  )

export const ReaderAlone = pipe(
  Reader,
  withOffTreeComponent(Owner, { fast: true }, flapping),
  standalone(),
)
```

Until its first value the props given stand; a stream that fails says so and leaves them as they
were. What the component and the components drawn inside it read from above is found there, as
under its ancestors in the app. A story names its components outermost first, the highest ancestor
first, each standing inside the ones named before it:

```ts
export const EditorAlone = pipe(
  Editor,
  withOffTreeComponent(App, { app: "demo" }), // provides AppService
  withOffTreeComponent(Page, { id: "p1" }), // reads AppService, provides PageService
  standalone(),
)
```

It is refused by type until nothing is missing and the order holds, naming what is wrong:

- a service a component named reads from above that no component named in front of it provides,
  at its `withOffTreeComponent` (named too late, or not named): name the one that does in front of
  it;
- a service the component reads from above that no component named provides, at `standalone()`:
  `withOffTreeComponent`.

Two components named that provide one service stand one inside the other as named, the later one
nearer, as in the app. `withOffTreeComponent` works only in a story: in a pipe `standalone()` does
not close it throws as it is drawn, saying to close the pipe with `standalone()`, and
`composition-order` reports such a pipe.

What the app needs beyond that is what its components declare, so a story needs nothing else.
`standalone({ layer })` puts a test's stand-ins at the drawing's root (a recorder, a fake clock),
which no app's root holds.

The types cannot name the component to add (a service does not know its component), nor see what
a component drawn inside reads (a JSX tag's component is in no type): the lint rule
`standalone-covers-descendants` names both, at `standalone()`, found in the project, what the story
is handed where it is drawn included (its children, a component passed as a prop). One it cannot
reach (a component picked at run time, from a map read by a key) fails its service's build as it is
drawn, naming the service and the composition providing it, as the compositions whose pipes have
run know it:

```text
app/BookService, made for withComponentProviders(BookView), reads app/ShelfService, which nothing
it is built over provides. A shared service: declare it with withRootProviders in
withComponentProviders(BookView). An ancestor's service: Shelf (the composition of ShelfView)
provides app/ShelfService: draw it under that one, or, alone in a story (standalone), name it
off-tree, withOffTreeComponent(Shelf), in front of the components it stands above (outermost
first).
```

(several are listed to choose from; one whose module nothing has imported yet is said to be none
loaded, which the lint rule finds). In StrictMode each named component's services are built once. A story importing the components it names makes
no import cycle, as nothing imports a story. The story's steps extend the component's composition,
which its view still reads by its own name (`ThemeEditor.useService(...)`). Atoms read in it need a
registry around it (`RegistryProvider`, `SeededRegistry`).

## composition-order

The rules come from `@react-runtime/lint`
(`npm install -D @react-runtime/lint`). The command line, `react-runtime-lint`, judges the rules
reading types (below). The rules reading no types, this one among them, are ESLint rules, from the
opt-in `./eslint` entry, for a flat config:

```ts
import reactRuntime, { composition } from "@react-runtime/lint/eslint"

export default [
  // ...
  reactRuntime.configs.recommended, // the same as composition()
  // or composition({ steps: ["withPage"], providers: ["withOwn"], declarations: ["withProps"], composers: ["pipe"], files })
]
```

Once a step (`withComponentProviders`, `withRootProviders`, `withModuleProviders` or `withOffTreeComponent`)
appears in a `pipe`, every function after it must be a step too, but a closer (`standalone`) may end
it. Another higher-order component goes before the first step, on the view, and `withProps` right
before the first step:

```ts
pipe(View, observer, withComponentProviders(A), withComponentProviders(B)) // allowed
pipe(View, withComponentProviders(A), memo, withComponentProviders(B)) // memo: between the steps
pipe(View, withComponentProviders(A), (c) => memo(c)) // after them
pipe(View, withProps<P>(), memo, withComponentProviders(A)) // memo: between withProps and the steps
```

One between the steps hands the next step a component it cannot see into. One after them hides
the composition from its hook. The composition still holds together when a component between the
steps draws its part again under a new key (the new instance takes the old one's place, its props
followed by the services), but not when it draws a composition reading the outer steps before the
part: those steps are built for it before the part joins, and again under the part's once it does,
and a step reading what the part provides fails, saying it was built early. A step is a call of one, or a name a `const` in scope binds to
such a call. Its options name a project's own: `providers` (`withComponentProviders` unset), `rootProviders`
(`withRootProviders` unset), `steps` (other step HOCs, none unset; `withModuleProviders` and
`withOffTreeComponent` always count), `declarations` (`withProps` unset) and `composers` (`pipe`
unset); the rule itself takes `closers` (`standalone` unset). The plugin is the default export (also `plugin`) and the rule is
`react-runtime/composition-order`, for configs that register them by hand.

It also refuses `withOffTreeComponent` in a pipe no `standalone()` closes ("withOffTreeComponent(X)
works only in a story: close the pipe with standalone()."), unless the pipe is a `const` of its
file, not exported, read only as the first argument of a closed pipe (a story split in two);
`components` (`withOffTreeComponent` unset) names it.

### atom-service-depth

Judged on TypeScript 7, as `provided-above` is (below): `composition()` leaves its ESLint rule off; the bridge answers it once turned on. An ancestor hands its descendants
lifted state: the chain behind an atom a descendant reads goes up once, into the ancestor's
service, and stays there. Domain state comes from the root services, read directly where it is
needed, never passed on through an ancestor. It is reported at the read, at the consumer.

The rule follows every atom read (`get(x)`, `get.once(x)`, and in a view `useAtomValue(x)`) to
the atom's definition with TypeScript's program, across files: a `const` made by one of Effect's
atom constructors or a runtime's (every method `ServiceRuntime` or effect-atom's `AtomRuntime` declares, read off their types: `yield* runtime.make(…)`, `runtime.fnSync`, `runtime.family`, ...; `.atom`, `.fn`, `.pull`, `.subscribable`, `.subscriptionRef` and the rest), an atom made in a service's returned object, a
property naming one, a family called with its key, or a factory function returning one. Reading
an atom another component's service defines, it counts the services the chain behind it reaches,
each once however many of its atoms the chain passes, and refuses more than `maxServices` (1):

```text
ParentService.fromUser reaches 3 services (ParentService, UserService, SessionService:
ParentService.fromUser → UserService.user, UserService.user → SessionService.session)
```

A service is a folder: one root service's folder in `src/services/`, a module's `services/`
folder where it has one, else the module's own folder, its `<Module>.service.ts` beside its
component, so a helper file beside a service is the same service. A service file's atoms are named
by its class (`Card.service.ts`: `CardService.title`). Root services are exempt as domain state:
their files match `singletons` (`src/services/**` unset). A module's own atoms (its folder, its
components/ and its `services/` folder) are its own to build on, and a test's reads are not
checked. A read it cannot follow (an atom handed in as a parameter) is never refused.

An atom utility, a function that makes an atom over the atoms it is handed and returns it, is
followed too: the atom a call makes is the caller's (in the caller's file), each call an atom of
its own, reading what the call hands its parameters, and handing another component's atom to one
is a read of it, refused as a `get` is. So a module can keep the logic its services share in
utilities, and each service make its own atoms with them over the root services it reads itself:
parallel short chains rather than one long chain through an ancestor. An atom handed to a
constructor making one over it (`runtime.withEquality(atom, …)`, `runtime.map(atom, …)`) is read
there, reported at that argument; an atom made inside a utility's call (`yield* byValue(yield*
runtime.make(…))`) is the utility's own.

### atom-chain-depth

Judged on TypeScript 7, as `atom-service-depth` is; `composition()` leaves its ESLint rule off.
How long a chain of atoms runs inside one service, reported inside the service. A chain is counted
from its first atom, one reading none of the service's, as 1: each atom reading the one before
it adds one, and a read of another service's atom ends the chain. It may hold `maxDepth` atoms,
and every atom past that is marked, at its definition, with its place in the chain: with
`maxDepth` 5, the 6th (where to split the chain or lift its state), the 7th built on it, and so
on. It has no limit of its own: it judges only when the package's package.json gives one
(`maxDepth`, below).

A long chain inside one service comes from two habits, and three rules keep chains short:

- **State loaded from async data is set by an action, not derived.** An `Atom.fn` waits for the
  data (`get.result`) and sets a state atom, rather than an atom deriving the state from the data
  and holding onto it with `get.self`.
- **A step is an atom of its own only when it has to be:** another atom or a view reads it, it is
  async, or it must not be made again when the rest of what reads it changes (a memo of something
  expensive). Otherwise it is a function call inside the atom that reads it.
- **Debounce state, not what is derived from it.** `Atom.debounce` needs an atom on either side, so
  a debounce of a derived step splits a pipeline in two; a debounce of its state feeds one atom
  building the rest.

Both take their options from the package's package.json, its `react-runtime-lint` field, which
which the command line and the ESLint bridge read: `maxServices` 1, `maxDepth` none, `getters` `["get"]` and `hooks`
`["useAtomValue", "useAtom", "useAtomSuspense"]` unset, and `singletons` (`["src/services/**"]`).

```json
"react-runtime-lint": { "atoms": { "maxServices": 5, "maxDepth": 5 } }
```

### no-plain-atoms

`composition()` turns it on, without type information. A service makes every atom through the
runtime its `make` reads, wherever it is provided: inside a `Service`'s `make`, no function of
effect-atom's Atom module is called but its readers and writers (`Atom.get`, `Atom.set`,
`Atom.refresh`, `Atom.mount`, ...), so `Atom.make(0)` is refused where `yield* runtime.make(0)`
stands, and an Atom runtime (`Atom.runtime`, `Atom.context`) too. Its readers are listed rather
than its constructors, so a constructor a later effect adds is refused as the runtime's generated
type hands it on. Atom is read through its imports (`import { Atom } from "effect/reactivity"`, a
namespace import of `effect/reactivity/Atom`, or a function imported from it by name); the
factories are an option, `factories` (`Service` unset; `composition({ factories })`).
`Atom.keepAlive` and `Atom.setIdleTTL` it refuses with words of their own, called or handed on
uncalled (`.pipe(Atom.keepAlive)`): they keep an atom past its instance (above). It holds every
service's `make` alike, whichever placement provides it.

### no-root-services-in-pipes

Judged on TypeScript 7 (below): `composition()` leaves its ESLint rule off; the bridge answers it once turned on. A component's pipe provides component
services only: `CatalogService` in any form of `withComponentProviders` (listed, in a tuple, in the
function form's array or through `configure`) is refused when the class is declared in a root
service's file (`singletons`): the app's root provides a root service once, a component its own
services alone. `withRootProviders` declares root services and is left alone; `configure(S, { root: true })` is refused as any other form (`withComponentProviders`' `configure` takes no `root`). The component's own service reads it in its
`make` (`yield* CatalogService`) and hands the view the atoms it needs, so a view depends on its
own service alone.

The root services' files are the package's package.json's `singletons` (`react-runtime-lint`,
below; `src/services/**` unset). The rules reading types run on TypeScript 7's API, its peer
`@typescript/native`.

### standalone-covers-descendants

Judged on TypeScript 7, as `provided-above` is (below): `composition()` leaves its ESLint rule off; the bridge answers it once turned on. At a `standalone()` closing a pipe, it
follows the component to its view and each JSX tag there to its component, its view or body,
through the files they are declared in, and finds what the component and those drawn inside it
read from above (their types' `Upstream`, inferred) that nothing above them provides: no composition on the way down,
nor a component the story names off-tree; what the story is handed wherever it is drawn, in its
file or another (a JSX element's children and attributes, a `createElement`'s children and props),
walked as drawn inside its component, each such reader said to be handed there ("Book (handed to
the story at src/Framing.tsx:5) reads …"); and what the components named read from above that
none of them provides. For each it names the components the story lacks, found in the project as the
composition providing the service (`withComponentProviders`), with the props it requires and its
file, and those it reads from above in turn, transitively:

```text
Chair reads RoomService from above, which nothing above it provides here, and the story lacks what
standalone needs to provide it: name Room off-tree, withOffTreeComponent(Room) (src/Room.tsx);
name Hall off-tree, withOffTreeComponent(Hall, { hall }) (src/Hall.tsx).
```

A service several compositions provide is reported with all of them to choose from, one none
provides as such. Besides JSX tags it follows `React.lazy(() => import("./X"))` (the module's
default export, or what `.then((module) => ({ default: module.X }))` reads), a table of components
read by a tag (`const Route = ROUTES[to]`, every entry), components handed on as values
(`panels={[Book]}`, `createElement(X)`) and render helpers the view calls in its own file
(`renderRow()`). It cannot follow a component picked at run time (a map read by a key, an import
of a computed path), a story drawn through a variable, nor a story tool's own objects (Storybook's
`args`); a component drawn there that lacks something says so as it is drawn, naming the
composition to add. Its options: `closers` (`standalone` unset), `composers` (`pipe`
unset), `providers` (`withComponentProviders` unset), `components` (`withOffTreeComponent` unset).
The components a story names are read off its closing pipe, the named composers
among its steps (imported ones too) and the drawn composition's own type, so a story split in two
(`const Base = pipe(Editor, withPage)`, then `pipe(Base, standalone())`) is read whole; an owner
whose provider is a named composer is found; and a component drawn in two places is judged at
each, by what is provided above it there.

It reads the project's compositions only for a story with a read from above nothing above provides, and then
only those whose value names what may hold the service's class: the class, a variable holding it
(`const SERVICES = [Reads]`, `const Outer = pipe(Inner, ...)`) and the names imports and exports
rename them to, found by their text and resolved by symbol; every composition when one is a
default export. Where a story is drawn is found the same way from its name and its renames.

### view-reads-own-services

Judged on TypeScript 7 (below): `composition()` leaves its ESLint rule off; the bridge answers it once turned on. A composition's services are read in its
own view alone: `X.useService(S)` is refused in the view of another
composition, with what to do instead:

```text
ChildView, the view of Child, reads Parent's services: a descendant reads them in its own
service's make (`yield*`, read from above) and hands its view what it needs.
```

and anywhere else, a plain component or a hook, with:

```text
Panel reads Parent's services, which Parent's view alone reads: the view hands the parts it draws
what they need as props.
```

A view is the function a composition beside it composes. A composition built on its own
(`pipe(Inner, ..., withComponentProviders(...))`) is its own too. The run time refuses a
descendant's read as it is drawn; a plain component's read of the composition it is drawn in only
this rule refuses (the run time sees one instance). Its options: `steps`, `composers`. A step
may be a named composer (imported ones too), and a view wrapped as the pipe's first argument
(`pipe(memo(View), ...)`, `const View = memo(() => ...)`) is the view.

### no-upstream-bound-services

Judged on TypeScript 7, as `provided-above` is (below): `composition()` leaves its ESLint rule off; the bridge answers it once turned on. A component that binds an abstract service
for its instance, `configure(Transport, { service: HttpTransport })`, provides `Transport` alone:
below it no `HttpTransport` is there, and nothing below can make an ancestor's component service.
The rule walks up the drawn tree from a composition (where it is drawn: a JSX element or
`createElement` of it, or a module-level value holding it, a `lazy` component or a route table; a
plain component walked through; in a story, the components it names off-tree), and a composition
above binding an abstract service to the class (one its props pick among included) refuses a
component service's make reading it from a composition providing that service, the providing
composition's own binding counted. A
composition providing the class as itself, nearer, ends that path. A class the service's own
providers list carries (`Service<X>()(key, [providers], make)`) is made for the app, never read from
above, and is left alone; `no-upstream-optional-services` leaves it alone too, its composition's
type counting it provided.

```text
ReadsHttp reads HttpTransport, which a component providing ReadsHttp, or one above it, binds an
abstract service to (src/Player.tsx:11, configure(Transport, { service })): it provides the
abstract service alone, never HttpTransport itself. Read Transport.
```

It walks only for a read of a class some `configure(…, { service })` binds, so it costs little
where nothing is bound. A component it cannot follow (picked at run time, handed in from where it
is not drawn) is not walked; the run time refuses the read as it is drawn, naming the binder. Its
options: `providers`, `composers`, `component` and `offTree`, the names of `withComponentProviders`,
`pipe`, `Service` and `withOffTreeComponent`.

### no-upstream-optional-services

Judged on TypeScript 7, as `provided-above` is (below): `composition()` leaves its ESLint rule off; the bridge answers it once turned on. Walking up the drawn tree from a composition,
as `no-upstream-bound-services` does, the nearest composition above providing a class says how:
always, in every list its `withComponentProviders` function form returns, which ends that path, or
for some props alone, which is reported. A component service's `make` reading one outright (any
reference outside a type and outside an `optionalService` call) is refused at the read:

```text
Grabber reads Extra outright, which Parent (src/Parent.tsx:8), providing Grabber or above it,
leaves out of its withComponentProviders list for some props: read it with optionalService(Extra),
which answers an atom of an Option that follows it as it comes and goes.
```

How a composition provides a class is read off its type (the same inference the view's hook
refuses by), so the rule and the types agree; the services a function form leaves out of a list are
found from the source first, so only a read of one is walked. Its options: `providers`,
`composers`, `component`, `offTree`, `optionalReads` (`optionalService` unset).

### provided-above

Judged on TypeScript 7 (below): `composition()` leaves its ESLint rule off; the bridge answers it
once turned on. What a composition's services read from
above (its type's `Upstream`, inferred) must be provided by a component above it wherever a root
draws it. For each composition a file declares, it walks up the drawn tree as
`no-upstream-bound-services` does, to each top a root draws (a `.render(...)`, a createRoot root's,
or one of `roots`: `hydrateRoot`, `renderToString` and React's other server renderers), and reports,
at the service of the composition's step that reads it, each read that no composition above it on
a path provides for what is below it (its component services and its module-scoped ones; not what
it declares for the app):

```text
ToolbarService reads PageService from above, and no component above Toolbar provides it where it
is drawn: App > Toolbar. Page (src/Page.tsx:7) provides it: draw Toolbar under it.
```

A read nothing in the project provides is a shared service declared nowhere, said so: "No component
provides it: one meant for the app is declared with withRootProviders in Clocked, or carried in
ReadsClock's providers (its second argument)." A path through a story is
`standalone-covers-descendants`', and one whose top no root draws (a test's `render`, a component a
framework draws from its route files, one picked at run time) is not judged. A class bound above,
and one provided for some props alone, count as provided, as `no-upstream-bound-services` and
`no-upstream-optional-services` report reading them. So does every service of the root runtime
(The root, above): a root's `<ServiceRoot runtime={runtime}>` (or `AtomServiceRoot`'s) provides the
services of its runtime's type, the `R` of `ManagedRuntime<R, E>`, to everything drawn inside it,
there or through a plain component. A top two roots draw counts what both provide. It asks for a
composition's type only once a root draws it. Its options: `composers`, `providers`
(`withComponentProviders` and `withModuleProviders` unset), `offTree`, `closers`, `roots`,
`serviceRoots` (`ServiceRoot` and `AtomServiceRoot` unset).

The rules reading types run on TypeScript 7, from `@react-runtime/lint` (its peer
`@typescript/native`, TypeScript 7's JavaScript API). Its drawn tree is built once a snapshot, and
its questions are asked together. Run them with the command line, `react-runtime-lint`, the main
route, or with `analyze()` from code. Both start a fresh TypeScript 7 server by default. Either can
use a server that is already running instead (`--server`, `REACT_RUNTIME_LINT_SERVER`, or `server`
and `connect` in the API). Then the server's owner tells it of file changes; the run sends none. The
lint package's README says more. They judge `provided-above`, `no-upstream-bound-services`,
`no-upstream-optional-services`, `standalone-covers-descendants`, `atom-service-depth`,
`atom-chain-depth`, `no-root-services-in-pipes`, `unique-service-names`, `view-reads-own-services`,
`no-unread-declarations` (a service `withRootProviders` declares that none of its composition's
services reads), `reads-in-requirements` and `no-build-time-calls`, and, when asked for information
(`info: true`, an editor's), `atom-service-chain-info`.

The opt-in ESLint plugin, `@react-runtime/lint/eslint`, answers the same rules under the same names
through a bridge: a worker thread judges each file on TypeScript 7, and ESLint's disable comments
and severities apply. `composition()` leaves them off. With `eslint --cache`, put
`fingerprint(roots)` in the config's settings, or a change to another file goes unseen; any change
then re-lints every file.

Each finding is named in full (`react-runtime/provided-above`). A rule is turned off for some of a
package's files in its package.json, as an ESLint config's files-scoped block would (globs from the
package's folder, braces among them; the rules by their full names):

```json
"react-runtime-lint": {
  "off": [
    {
      "files": ["src/**/*.test.{ts,tsx}"],
      "rules": ["react-runtime/unique-service-names"]
    }
  ]
}
```

The command line suppresses a package's findings in bulk by its
`react-runtime-lint-suppressions.json`, in ESLint's suppressions format and by its rules. A finding
is silenced by a directive of the command line's own: a comment first on its line naming the rules
by their full names, comma-separated, with a reason after `--`.
`react-runtime-lint-disable-next-line` silences them on the next line holding code (lines holding
only a comment between are passed over, so it stacks with a `// @ts-expect-error`);
`react-runtime-lint-disable`, in a comment before any code, in the whole file, as ESLint's
`eslint-disable` at a file's top (one after code is reported). One silencing nothing is reported, as
ESLint reports its own. In ESLint, use `eslint-disable` comments instead.

```ts
Effect.gen(function* () {
  // react-runtime-lint-disable-next-line react-runtime/no-upstream-bound-services -- read on purpose: the run time's refusal is what this pins
  const channel = yield* RadioChannel
  return { channel }
})
```

### no-build-time-calls

Judged on TypeScript 7 (below): `composition()` leaves its ESLint rule off; the bridge answers it once turned on. What reads an abstract service bound for
each instance reads a facade that follows the class swapped in behind it (above, "Composing and
reading"), but a value a reader takes from one of its functions as it is built is the first
class's for good. So a call of an abstract service's function while its reader is built is
reported: the instance read by `yield* X` or as an Effect or Option combinator hands it to its
callback (`Effect.map(X, (x) => ...)`), called in the `make`'s own body or a callback that runs
with it. `optionalService(X)` answers an atom, whose instance is read in an atom alone,
so nothing it answers is called as the reader is built:

```text
transport.endpoint() calls a function of Transport, an abstract service, as its reader is built:
a class swapped in behind Transport later is not seen by what this call made. Call it inside an
atom (runtime.make, runtime.atom) or runtime.fn/fnSync, or hand the function on.
```

A call inside an atom, `runtime.fn`/`fnSync` or a function the `make` hands on runs later, through
the facade, and is left alone; so is a call answering an atom (a family's member), which the facade
answers with an atom forwarding to the class bound now. A component's (or a module-scoped)
service reading a tag its component binds in `withRootProviders` reads a facade too.
A shared service reads the instance bound for its component itself, never a facade, and a binding
never moved by props holds its class, which the rule cannot tell: a call there is disabled at its
line with its reason. Effect's own tags (`Context.Service<X, Shape>()(key)`) and a
`make` written elsewhere and handed in by a variable are not followed. Its option: `factories`, the
factories' names (`Service` unset).

### reads-in-requirements

Judged on TypeScript 7 (below): `composition()` leaves its ESLint rule off; the bridge answers it once turned on. A service's requirements are what
everything over it learns what it needs from: its layer's type, the `Requires` its instance type
carries, which `OffTreeReady` and `standalone-covers-descendants` walk up an off-tree chain, a
step's checks. So inside a `Service`'s `make`, atoms made through its
runtime included, a read that adds no requirement is refused:

```text
Optional reads Clock through Effect.serviceOption, which leaves it out of Optional's requirements:
no type, no step check and no standalone check sees that Optional needs it. Read it with
`yield* Clock`.
```

and `Effect.context()` naming no service, whose services read off it no requirement shows (name
them, `Effect.context<A | B>()`, or read each with `yield*`). A read off a named context of a
service its type does not name (`Context.get`, `getOption`, `getOrElse`, `getOrUndefined`,
`getUnsafe`, data-first, data-last or in a pipe) is refused too, as is `Effect.contextWith`.
Effect's own references
(`Scope.Scope`, `Layer.CurrentMemoMap`) are no services a make is built over and are left alone; a
make written as a variable elsewhere is not followed. Its option: `factories`, the factories'
names (`Service` unset).

### service-name

A class extending `Service<X>()(name, ...)` is named, and
its `name` is a string literal of its module and class (above, "Names and keys"), which
`serviceKeys()` turns into its key. Its fix writes that name in place of another (a bare class name,
a full key) or as the first argument where there is none. `moduleFolders` names the folders a module
is found below, as the plugin's option. The factories are matched by the name
called (`factories`, `Service` unset); called on a namespace, only one
imported from `@react-runtime/core`, as Effect's `Context.Service` shares the name. It needs
no type information.

### unique-service-names

Judged on TypeScript 7 (below): `composition()` leaves its ESLint rule off; the bridge answers it once turned on. No two service classes of one name (module and class) in a package: the types see a service's name
(its key's literal, before `serviceKeys()` writes the path), so two of one name are one type to
Effect when their shapes match and to the composition's checks always. One class name in two modules
is two names. It reports at the class, naming where the other is,
and reads the package's other files from TypeScript's program, so it needs type information; the
package is the folder of the nearest `package.json`. Two packages may share a name, which their
keys keep apart at run time but which the types do not where an app uses both. Classes declared
inside functions are not counted. Test files that are apps of their own can turn it off for them
in package.json (`react-runtime-lint`'s `off`, above).

### atom-service-chain-info

Information for the editor: every atom read whose chain crosses a service, at the read itself (an
atom of another service) or below it, is reported at the read with that chain, as a tree of the
atoms its paths enter a service at, under the atom read:

```text
ArticleService.page reaches 6 services:
    → ThemesService.printFont
→ ArticlePageService.themeCss
    → CatalogService.catalog
    → ThemesService.myPrintThemes
    → LayoutService.themeCss
→ ArticlePageService.editor
→ ArticlePageService.list
    → ArticlesService.feed
```

Each atom sits in the column of its service's level in the module tree, counted from the atom
read: a nested module's service reading its parent's moves one column, reading a root service
(`src/services/`) two, so root services and component services never share one; a root service
reading another moves one. Under each atom the ones furthest up come first, so a line belongs to
the nearest line above it set further left. The columns are four spaces each, as the editor's
hover draws a message as plain text in its proportional font (no Markdown, so no diagram, and
box-drawing lines would not align). An atom two paths reach is drawn once, and written
`(as above)` where it comes again. A module nests in its parent's `modules/` folder.

It refuses nothing and has no limit (`atom-service-depth` holds one). Judged on TypeScript 7 and
shown in the editor alone, as information: the analysis judges it only when asked (`info: true`),
which the command line never does, so no check ever sees it. `composition()` leaves its ESLint rule
off; turned on, the bridge reports it only under the config's settings
`{ "react-runtime": { info: true } }`, which an editor's ESLint override sets. The colour
of information is every information diagnostic's, whatever its source, as VS Code colours by
severity alone (`workbench.colorCustomizations`' `editorInfo.foreground`).

## Tooling

- **Service keys**: `serviceKeys()`, from `@react-runtime/core/vite` (above), writes the keys
  of `Service`'s classes, so the Effect language service's key check (`deterministicKeys`) is for
  `Context.Service`'s own keys alone: give `keyPatterns` no `custom` target, which would ask the
  factories' name for a full key.
- **Lint rules**: `react-runtime-lint`, the command line of `@react-runtime/lint`, judges the rules
  reading types on TypeScript 7, its options read from each package's `react-runtime-lint` field;
  `analyze()` does the same from code.
- **ESLint**: `@react-runtime/lint/eslint`'s `configs.recommended` (or `composition()`) turns on
  the rules reading no types; the plugin, its default export, holds every rule, those reading types
  answered by the bridge, for a config that turns them on.
- **React refresh**: count `pipe`, `withComponentProviders` and `withRootProviders` as making
  components, as `eslint-plugin-react-refresh`'s `extraHOCs` does.

To work on the packages themselves, in a clone of
[github.com/react-runtime/react-runtime](https://github.com/react-runtime/react-runtime): `pnpm install`,
then `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build` (the runtime's build generates
`.generated/serviceRuntime.d.ts` first).

## Licence

MIT, see [LICENSE.md](LICENSE.md).

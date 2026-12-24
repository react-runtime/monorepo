# Composing and reading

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
any service made for each instance does; in `withRootProviders` it binds one for the app ([The root](./root)),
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
first class's for good too: [`no-build-time-calls`](./rules#no-build-time-calls) reports that call, which belongs in an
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
abstract service is bound in `withRootProviders` ([The root](./root)), where a class picked by props is swapped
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
- the root, for one configured `keepAlive` ([The root](./root)), from its creation.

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
registry ([With effect-atom](./effect-atom)), so an atoms runtime over the same layer gets the same instance, and a resource it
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
([`no-build-time-calls`](./rules#no-build-time-calls)). A shared service read over the tag is no facade's reader: it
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

## Optional component services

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

## Module-scoped shared services: withModuleProviders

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

## What a service reads from above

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
nothing provides it). A story holds the components it names off-tree to it ([Drawing a component
alone](./testing#drawing-a-component-alone-standalone)).

A service's instance type carries its layer's requirements, so the types know what a service read
from above reads in turn, transitively: what `standalone`'s checks ([Testing](./testing)) and the lint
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

## The caller's props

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

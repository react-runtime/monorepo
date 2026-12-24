# Defining a service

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

## What a service carries: its second argument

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
for a subtree, it is read from above ([What a service reads from above](./composing#what-a-service-reads-from-above)). Naming exactly what `make` yields
made for the app is the convention. `withRootProviders(X)`, `withModuleProviders(X)` and
`withComponentProviders(X)` walk what `X` carries, down every level, at the type level (the step's
checks count it declared) and at run time, each service once; a tag the walk finds bound to two
classes, or a service given two `includeIf`s, is refused, naming both. A service given no list
carries none: its readers' compositions declare what it reads.

## Names and keys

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
[`service-name`](./rules#service-name) lint rule does in the editor, its fix writing the name. A project laid out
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

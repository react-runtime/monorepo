# Lint rules

The rules come from `@react-runtime/lint`
(`npm install -D @react-runtime/lint`). The command line, `react-runtime-lint`, judges the rules
reading types (below). The rules reading no types, `composition-order` among them, are ESLint rules, from the
opt-in `./eslint` entry, for a flat config:

```ts
import reactRuntime, { composition } from "@react-runtime/lint/eslint"

export default [
  // ...
  reactRuntime.configs.recommended, // the same as composition()
  // or composition({ steps: ["withPage"], providers: ["withOwn"], declarations: ["withProps"], composers: ["pipe"], files })
]
```

## composition-order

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

## atom-service-depth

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

## atom-chain-depth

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

## no-plain-atoms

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
uncalled (`.pipe(Atom.keepAlive)`): they keep an atom past its instance ([With effect-atom](./effect-atom)). It holds every
service's `make` alike, whichever placement provides it.

## no-root-services-in-pipes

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

## standalone-covers-descendants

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

## view-reads-own-services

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

## no-upstream-bound-services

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

## no-upstream-optional-services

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

## provided-above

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
([The root](./root)): a root's `<ServiceRoot runtime={runtime}>` (or `AtomServiceRoot`'s) provides the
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

## no-build-time-calls

Judged on TypeScript 7 (below): `composition()` leaves its ESLint rule off; the bridge answers it once turned on. What reads an abstract service bound for
each instance reads a facade that follows the class swapped in behind it ([Composing and
reading](./composing)), but a value a reader takes from one of its functions as it is built is the first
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

## reads-in-requirements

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

## service-name

A class extending `Service<X>()(name, ...)` is named, and
its `name` is a string literal of its module and class ([Names and keys](./services#names-and-keys)), which
`serviceKeys()` turns into its key. Its fix writes that name in place of another (a bare class name,
a full key) or as the first argument where there is none. `moduleFolders` names the folders a module
is found below, as the plugin's option. The factories are matched by the name
called (`factories`, `Service` unset); called on a namespace, only one
imported from `@react-runtime/core`, as Effect's `Context.Service` shares the name. It needs
no type information.

## unique-service-names

Judged on TypeScript 7 (below): `composition()` leaves its ESLint rule off; the bridge answers it once turned on. No two service classes of one name (module and class) in a package: the types see a service's name
(its key's literal, before `serviceKeys()` writes the path), so two of one name are one type to
Effect when their shapes match and to the composition's checks always. One class name in two modules
is two names. It reports at the class, naming where the other is,
and reads the package's other files from TypeScript's program, so it needs type information; the
package is the folder of the nearest `package.json`. Two packages may share a name, which their
keys keep apart at run time but which the types do not where an app uses both. Classes declared
inside functions are not counted. Test files that are apps of their own can turn it off for them
in package.json (`react-runtime-lint`'s `off`, see [the lint README](https://github.com/react-runtime/react-runtime/tree/master/packages/react-runtime-lint#readme)).

## atom-service-chain-info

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

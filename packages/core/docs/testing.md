# Testing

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

## Drawing a component alone: standalone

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

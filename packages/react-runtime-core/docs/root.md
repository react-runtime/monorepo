# The root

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

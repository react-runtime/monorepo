import { Context, Effect, Layer, pipe, type Scope } from "effect"
import { useReducer, type JSX, type ReactNode } from "react"
import { afterEach, expect, test, vi } from "vitest"
import { TestRoot } from "#/modules/testing"
import { withComponentProviders, withRootProviders } from "./withComponentProviders.tsx"
import { Service } from "./Service.ts"

// Fast Refresh of a module defining a composition. Vite's React plugin
// registers each component a module defines and exports; when an edit runs the module again, React
// draws the new components in place of the old, keeping their state. Its refresh runtime, which
// the plugin serves at /@react-refresh, drives that here as a dev server does: each "run" of a
// module below makes its services and compositions anew and registers them under the same names,
// and the runtime has React swap them. As Fast Refresh keeps state, an edit keeps every service
// instance, component and shared, the edited service code reaching the instances made after it
// alone. compose/lazyChains.test.tsx edits at random, at length.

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

// Attached to React before React DOM loads, which reads it as it starts: React DOM, and Testing
// Library with it, imported after. Its path by a name, as TypeScript resolves an import's literal
// path, and none is there for the plugin's virtual one.
const RUNTIME = "/@react-refresh"
// oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the plugin's own runtime, typed by the calls above
const Refresh = (await import(/* @vite-ignore */ RUNTIME)) as RefreshRuntime
Refresh.injectIntoGlobalHook(globalThis)
const { act, cleanup, render, screen } = await import("@testing-library/react")
const { userEvent } = await import("@testing-library/user-event")

afterEach(() => {
  cleanup()
})

/** `ms` milliseconds of real time: the runtime and the instances' letting go run on timers. */
const wait = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })
}

/**
 * File `file` run again after an edit, its exports `after` where they were `before`: the runtime
 * refreshes 16 ms after the last run, then the frames read again in a microtask.
 */
const edited = async (file: string, before: object, after: object): Promise<void> => {
  await act(async () => {
    expect(Refresh.validateRefreshBoundaryAndEnqueueUpdate(file, before, after)).toBeUndefined()
    await wait(60)
  })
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

/** What the services below tell as they are closed: a test's recorder. */
class Lives extends Context.Service<Lives, { readonly closed: (label: string) => void }>()(
  "@react-runtime/core/compose/refresh.test/Lives",
) {}

/** A root of its own telling `closed` what is closed. */
const livesIn = (closed: (label: string) => void): Layer.Layer<Lives> =>
  Layer.succeed(Lives, { closed })

/** A service telling Lives `label` once it is closed. */
const closing = (label: string): Effect.Effect<void, never, Lives | Scope.Scope> =>
  Effect.gen(function* () {
    const lives = yield* Lives
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        lives.closed(label)
      }),
    )
  })

/** Counter.tsx as one run of it makes it: its service, edited with the module, and its composition. */
const counterModule = (edit: string) => {
  class Counted extends Service<Counted>()(
    "compose/Counted",
    //
    Effect.gen(function* () {
      yield* closing(edit)
      return { label: edit }
    }),
  ) {}

  function CounterView({ children }: { readonly children?: ReactNode }): JSX.Element {
    const [count, bump] = useReducer((n: number) => n + 1, 0)
    const counted = Counter.useService(Counted)
    return (
      <>
        <button
          type="button"
          onClick={bump}
        >
          {`${edit} view: ${counted.label} ${String(count)}`}
        </button>
        {children}
      </>
    )
  }
  const Counter = pipe(
    CounterView,
    withComponentProviders(({ configure }) => configure(Counted, { disposeAfter: 50 })),
  )
  // Its service handed out beside its exports, which register components alone.
  return { ...registered("Counter.tsx", { CounterView }, { Counter }), Counted }
}

type CounterModule = ReturnType<typeof counterModule>

/**
 * A component of another module, not run again, drawn in the composition's view, reading it by
 * the export it holds.
 */
function Reader({
  of,
  counted,
}: {
  readonly of: CounterModule["Counter"]
  readonly counted: CounterModule["Counted"]
}): JSX.Element {
  // oxlint-disable-next-line react-hooks/hooks -- older than the rule
  return <p>{`read ${of.useService(counted).label}`}</p>
}

test("keeps its view's state and its service's instance through an edit, the edited view drawn", async () => {
  const closed = vi.fn<(label: string) => void>()
  const first = counterModule("first")
  render(
    <TestRoot layer={livesIn(closed)}>
      <first.Counter>
        <Reader
          of={first.Counter}
          counted={first.Counted}
        />
      </first.Counter>
    </TestRoot>,
  )
  await userEvent.click(screen.getByRole("button"))
  expect(screen.getByRole("button")).toHaveTextContent("first view: first 1")

  // The module's exports alone: its service handed out beside them is no export of it.
  await edited(
    "Counter.tsx",
    { Counter: first.Counter },
    { Counter: counterModule("edited").Counter },
  )

  // The edited view, over the instance the first run's service made, the view's state kept.
  expect(screen.getByRole("button")).toHaveTextContent("edited view: first 1")
  expect(screen.getByText("read first")).toBeInTheDocument()
  await wait(100)
  expect(closed).not.toHaveBeenCalled()
  expect(screen.getByRole("button")).toHaveTextContent("edited view: first 1")
})

/** A parent's service, its module not edited: a new instance for each, telling its id. */
class ParentService extends Service<ParentService>()(
  "compose/ParentService",
  //
  Effect.gen(function* () {
    const id = `parent-${crypto.randomUUID()}`
    yield* closing(id)
    return { id }
  }),
) {}

/** A nested module's service over its parent's, its module not edited either. */
class ChildService extends Service<ChildService>()(
  "compose/ChildService",
  //
  Effect.gen(function* () {
    const parent = yield* ParentService
    const id = `child-${crypto.randomUUID()}`
    yield* closing(id)
    return { id, over: parent.id }
  }),
) {}

function ChildView(): JSX.Element {
  const child = Child.useService(ChildService)
  return <p>{`child over ${child.over}`}</p>
}
const Child = pipe(
  ChildView,
  withComponentProviders(({ configure }) => configure(ChildService, { disposeAfter: 50 })),
)

/** Parent.tsx as one run of it makes it: an edit of its view alone, its service as it was. */
const parentModule = () => {
  function ParentView({ children }: { readonly children?: ReactNode }): JSX.Element {
    const parent = Parent.useService(ParentService)
    return (
      <>
        <p>{parent.id}</p>
        {children}
      </>
    )
  }
  const Parent = pipe(
    ParentView,
    withComponentProviders(({ configure }) => configure(ParentService, { disposeAfter: 50 })),
  )
  return registered("Parent.tsx", { ParentView }, { Parent })
}

test("keeps a parent's instance through an edit of its module, a nested module's over it", async () => {
  const closed = vi.fn<(label: string) => void>()
  const first = parentModule()
  render(
    <TestRoot layer={livesIn(closed)}>
      <first.Parent>
        <Child />
      </first.Parent>
    </TestRoot>,
  )
  const before = screen.getByText(/^parent-/u).textContent
  expect(screen.getByText(`child over ${before}`)).toBeInTheDocument()

  await edited("Parent.tsx", first, parentModule())

  expect(screen.getByText(/^parent-/u).textContent).toBe(before)
  expect(screen.getByText(`child over ${before}`)).toBeInTheDocument()
  await wait(100)
  expect(closed).not.toHaveBeenCalled()
})

/** Sharing.tsx as one run of it makes it: a service shared for the app, edited with the module. */
const sharingModule = (edit: string, keepAlive: boolean) => {
  class Shared extends Context.Service<Shared, { readonly label: string }>()(
    "@react-runtime/core/compose/refresh.test/Shared",
  ) {
    static readonly layer = Layer.effect(
      Shared,
      Effect.gen(function* () {
        yield* closing(edit)
        return { label: edit }
      }),
    )
  }

  // The view reads its component services alone: this one hands it the shared service.
  class Showing extends Service<Showing>()(
    "compose/Showing",
    //
    Effect.map(Shared, ({ label }) => ({ label })),
  ) {}

  function SharingView(): JSX.Element {
    return <p>{`shared ${Sharing.useService(Showing).label}`}</p>
  }
  const Sharing = pipe(
    SharingView,
    withRootProviders(({ configure }) => configure(Shared, { keepAlive })),
    withComponentProviders(Showing),
  )
  return registered("Sharing.tsx", { SharingView }, { Sharing })
}

/** How long a component's hold on a shared service outlives it: the scope tree's default. */
const HOLD_OUTLIVES = 1000

test.for([false, true])(
  "keeps a shared service's instance through an edit of its module, the edited code making the next (kept alive: %s)",
  async (keepAlive) => {
    const closed = vi.fn<(label: string) => void>()
    const first = sharingModule("first", keepAlive)
    const layer = livesIn(closed)
    const { rerender } = render(
      <TestRoot layer={layer}>
        <first.Sharing />
      </TestRoot>,
    )
    expect(screen.getByText("shared first")).toBeInTheDocument()

    const second = sharingModule("edited", keepAlive)
    await edited("Sharing.tsx", first, second)

    // The instance the first run made, kept: the edited code made none.
    expect(screen.getByText("shared first")).toBeInTheDocument()
    await wait(HOLD_OUTLIVES + 100)
    expect(closed).not.toHaveBeenCalled()
    // Its provider gone, the root kept (unmounting it lets everything go): let go unless kept alive.
    rerender(<TestRoot layer={layer}>{null}</TestRoot>)
    await wait(HOLD_OUTLIVES + 100)
    expect(closed.mock.calls).toStrictEqual(keepAlive ? [] : [["first"]])
    // Drawn again: the edited code makes the next instance, one kept alive still the first.
    rerender(
      <TestRoot layer={layer}>
        <second.Sharing />
      </TestRoot>,
    )
    expect(screen.getByText(keepAlive ? "shared first" : "shared edited")).toBeInTheDocument()
  },
)

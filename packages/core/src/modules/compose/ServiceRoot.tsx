import { Cause, Context, Effect, MutableRef } from "effect"
import { useEffect, useLayoutEffect, useState, type JSX, type ReactNode } from "react"
import { ComponentTree, Compositions, type RootRuntime } from "#/modules/tree"
import { RootContext, type Root } from "./withComponentProviders.tsx"

// The root that draws a runtime owns it, so an app's root services, the scope tree's nodes and
// their finalizers do not outlive it, and a render React throws away before its first commit does
// not leave a runtime built for good. A ServiceRoot lets its runtime go as it unmounts, a microtask
// after its effects are cleaned up, so StrictMode's remount keeps it; one whose render never
// commits (it threw, or React threw the render away: it suspended, it was interrupted) is let go by
// a later root's first commit, as the frames let go of a composition's renders thrown away
// (modules/tree/compositions.ts' commit), and, where no root commits after it (a server's render,
// which runs no effect), once React lets go of the state it was drawn with (a FinalizationRegistry,
// which no runtime promises to call: Workers may never).

/**
 * Whether this realm renders on a server: one with no DOM can do nothing else (a Worker, Node's
 * renderToString), and runs no effect, so none of its roots commits or unmounts.
 */
const ON_A_SERVER = typeof document === "undefined"

/** A runtime as a ServiceRoot drew it: one each time its state is made (StrictMode's two too). */
interface Drawing {
  readonly token: string
  readonly runtime: RootRuntime
  /** Its place among the drawings: one placed before another was drawn by a render before it. */
  readonly placed: number
  /** Whether its ServiceRoot has committed. */
  readonly committed: boolean
  /** Whether its ServiceRoot is mounted now. */
  readonly mounted: boolean
}

/** What a ServiceRoot's state holds: its root, and what lets its runtime go once collected. */
interface Held {
  readonly token: string
  readonly root: Root
  /** Held by the state alone: its collection says React let go of the drawing. */
  readonly keeper: object
  /**
   * The roots it was drawn among, which its effects tell: the module's when it was drawn, so an
   * edit of this module under Fast Refresh (which keeps the state, makes the module's roots anew
   * and runs the effects again, the cleanup's closures the old module's) tells one registry.
   */
  readonly roots: Roots
}

/** The roots drawn, and their drawings told as they land and go. */
interface Roots {
  /** `runtime` drawn by a ServiceRoot's state, as it is made: its root built, its drawing kept. */
  readonly drawn: (runtime: RootRuntime) => Held
  /** Drawing `token` committed, as its layout effects run. */
  readonly committed: (token: string) => void
  /** Drawing `token` mounted, as its effects run. */
  readonly mounted: (token: string) => void
  /** Drawing `token` of `runtime` unmounted, as its effects are cleaned up. */
  readonly unmounted: (token: string, runtime: RootRuntime) => void
}

/** The roots drawn in `drawings`, in the order placed. */
const rootsOf = (): Roots => {
  const drawings = MutableRef.make<ReadonlyArray<Drawing>>([])
  /** How many drawings have been placed: each one's place among them (Drawing's placed). */
  const placings = MutableRef.make(0)
  const drawingOf = (token: string): Drawing | undefined =>
    MutableRef.get(drawings).find((drawing) => drawing.token === token)
  const changed = (token: string, change: (drawing: Drawing) => Drawing): void => {
    MutableRef.update(drawings, (all) =>
      all.map((drawing) => (drawing.token === token ? change(drawing) : drawing)),
    )
  }
  const removed = (token: string): void => {
    MutableRef.update(drawings, (all) => all.filter((drawing) => drawing.token !== token))
  }
  /** Whether another drawing of `runtime` is mounted: it keeps the runtime. */
  const mountedElsewhere = (runtime: RootRuntime): boolean =>
    MutableRef.get(drawings).some((drawing) => drawing.runtime === runtime && drawing.mounted)
  /**
   * `runtime` let go: every drawing of it out first (so nothing lets it go twice), then disposed,
   * its scope tree's nodes and its root services let go, their finalizers run; a failure said.
   */
  const letGo = (runtime: RootRuntime): void => {
    MutableRef.update(drawings, (all) => all.filter((drawing) => drawing.runtime !== runtime))
    Effect.runFork(
      runtime.disposeEffect.pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            console.error(
              "A ServiceRoot's services failed as they were let go.",
              Cause.squash(cause),
            )
          }),
        ),
      ),
    )
  }
  /**
   * The drawings React let go of: each out, its runtime let go unless another drawing of it is
   * left (StrictMode's discarded state shares its runtime with the one kept). A committed one was
   * let go as it unmounted, unless its whole React root was dropped unmounted: let go now.
   */
  const collected = new FinalizationRegistry<string>((token) => {
    const drawing = drawingOf(token)
    if (drawing === undefined) return
    removed(token)
    if (MutableRef.get(drawings).some((other) => other.runtime === drawing.runtime)) return
    letGo(drawing.runtime)
  })
  /**
   * The runtimes of the drawings React threw away before drawing `placed` committed: placed before
   * it, never committed, and no committed drawing of theirs. One placed after it is left: a
   * sibling committing with it, or a render begun after.
   */
  const thrownAway = (placed: number): ReadonlyArray<RootRuntime> => {
    const all = MutableRef.get(drawings)
    const kept = new Set(
      all.filter((drawing) => drawing.committed).map((drawing) => drawing.runtime),
    )
    return [
      ...new Set(
        all
          .filter(
            (drawing) =>
              !drawing.committed && drawing.placed < placed && !kept.has(drawing.runtime),
          )
          .map((drawing) => drawing.runtime),
      ),
    ]
  }
  const roots: Roots = {
    drawn: (runtime) => {
      const token = crypto.randomUUID()
      const keeper = {}
      // Kept before its runtime is built: a build that throws leaves its drawing to be let go too.
      // Not on a server, where no root ever commits or unmounts, so only the FinalizationRegistry
      // would let one go: Workers promise no call of its callbacks, and every request's runtime
      // would stay in `drawings` for the isolate's life. A server render's runtime is left to the
      // collector with the rest of its request instead: its component services let go by their
      // own timers (never claimed), its root's finalizers not run.
      if (!ON_A_SERVER) {
        MutableRef.update(drawings, (all) => [
          ...all,
          {
            token,
            runtime,
            placed: MutableRef.incrementAndGet(placings),
            committed: false,
            mounted: false,
          },
        ])
        collected.register(keeper, token)
      }
      const services = runtime.runSync(runtime.contextEffect)
      return {
        token,
        keeper,
        roots,
        root: {
          runtime,
          tree: Context.get(services, ComponentTree),
          frames: Context.get(services, Compositions),
        },
      }
    },
    committed: (token) => {
      const drawing = drawingOf(token)
      if (drawing === undefined || drawing.committed) return
      changed(token, (kept) => ({ ...kept, committed: true }))
      // Right after the commit: every layout effect of it has run, so a root committing with it is
      // marked committed, wherever it stands.
      queueMicrotask(() => {
        thrownAway(drawing.placed).forEach(letGo)
      })
    },
    mounted: (token) => {
      changed(token, (kept) => ({ ...kept, mounted: true }))
    },
    unmounted: (token, runtime) => {
      changed(token, (kept) => ({ ...kept, mounted: false }))
      // A microtask later, unless mounted again (StrictMode unmounts and mounts its effects once,
      // at once), and none of a test's fake timers holding it back.
      queueMicrotask(() => {
        const drawing = drawingOf(token)
        if (drawing === undefined || drawing.mounted) return
        removed(token)
        if (!mountedElsewhere(runtime)) letGo(runtime)
      })
    },
  }
  return roots
}

/** Every root drawn in this module's JavaScript realm: roots share no parent to scope them by. */
const ROOTS = rootsOf()

/**
 * The app's root: `runtime`, which the app instantiates (main.tsx: the root layer over its global
 * layer; a test's own, modules/testing), its scope tree and compositions built from it once and
 * provided to every composed component below, with the runtime itself for whatever below reuses it,
 * rather than each importing it from the top. It owns the runtime (above): let go as it unmounts,
 * or, its render never committed, once a later root commits or React lets go of it; a runtime let
 * go is not drawn again (Effect refuses a disposed ManagedRuntime), so a root drawn anew is handed
 * a runtime made anew. A runtime it is handed again on a later render is not taken: it keeps the
 * one it was first drawn with.
 */
export function ServiceRoot({
  runtime,
  children,
}: {
  readonly runtime: RootRuntime
  readonly children?: ReactNode
}): JSX.Element {
  const [held] = useState(() => ROOTS.drawn(runtime))
  // Its commit, as it lands: the roots React threw away before it let go.
  useLayoutEffect(() => {
    held.roots.committed(held.token)
  }, [held])
  useEffect(() => {
    held.roots.mounted(held.token)
    return () => {
      held.roots.unmounted(held.token, held.root.runtime)
    }
  }, [held])
  return <RootContext value={held.root}>{children}</RootContext>
}

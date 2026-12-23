import { Layer, ManagedRuntime } from "effect"
import { Atom, Reactivity } from "effect/reactivity"
import { useState, type JSX, type ReactNode } from "react"
import { ServiceRoot } from "#/modules/compose"
import { ROOT_LAYER, type RootRuntime } from "#/modules/tree"
import { SeededRegistry } from "./SeededRegistry.tsx"
import { answered } from "./seeds.ts"

/** An app's root for services whose instances hold effect-atom atoms (makeAtomRoot): its runtime. */
export interface AtomRoot {
  readonly runtime: RootRuntime
}

/**
 * The root of an app whose services hold atoms, made once at its entry: its root runtime, the
 * framework's own parts alone, the app's domain declared by its components rather than the root
 * (its configuration and transports in withRootProviders): the scope tree and the compositions'
 * frames (ROOT_LAYER) and effect-atom's
 * Reactivity, built through `memoMap`. `memoMap` is the app's one memo map, which the app makes and
 * hands to AtomServiceRoot too, explicitly to both sides, so the memo map is the source of truth:
 * Reactivity is built through it as effect-atom builds it (Reactivity.layer, one object), so a
 * service built in the tree (a response cache) hears the keys the registry's atoms invalidate, and
 * what withRootProviders provides and an atoms runtime builds is one instance whichever builds it
 * first. Everything an app's services need beyond that, its configuration and its transports
 * among them, is a service the components reading it declare (withRootProviders), so a story's
 * root (standalone) is this one too.
 */
export const makeAtomRoot = ({ memoMap }: { readonly memoMap: Layer.MemoMap }): AtomRoot =>
  atomRootOver(memoMap, Layer.empty)

/**
 * makeAtomRoot's root over `doubles` too: a test's stand-ins at a story's root (standalone's
 * `layer`), which an app's root never holds.
 */
export const atomRootOver = (memoMap: Layer.MemoMap, doubles: Layer.Layer<never>): AtomRoot => ({
  runtime: ManagedRuntime.make(
    ROOT_LAYER.pipe(Layer.provideMerge(Reactivity.layer), Layer.provideMerge(doubles)),
    { memoMap },
  ),
})

/**
 * What an app whose services hold atoms draws its tree in: effect-atom's registry, its atoms
 * runtimes building through `memoMap` (the one `root` was made with), around the ServiceRoot of
 * `root`'s runtime. The memo map is held in the registry while the root is drawn: seeded through a
 * plain RegistryProvider, effect-atom would let it go at its next task when nothing reads it (a
 * root whose first commit read no runtime's atom, or a moment no atom of a runtime was read), the
 * next runtime building through a fresh memo map: what withRootProviders built and an atoms
 * runtime builds no longer one instance (a second socket). Its first run skipped, so no
 * memo map of effect-atom's own is ever made. `root`'s runtime is its ServiceRoot's: let go as it
 * unmounts, or, its render never committed (a page's server render among them, which commits
 * nothing), once a later root commits or React lets go of it, so a root drawn anew
 * is handed a root made anew (makeAtomRoot), as the app's entry, a page's root component or a
 * story makes one a drawing.
 */
export function AtomServiceRoot({
  root,
  memoMap,
  children,
}: {
  readonly root: AtomRoot
  readonly memoMap: Layer.MemoMap
  readonly children?: ReactNode
}): JSX.Element {
  // The registry reads its initial values once, as it is made: kept from the first render.
  const [initialValues] = useState(() => [answered(Atom.runtime.memoMap, memoMap)])
  return (
    <SeededRegistry initialValues={initialValues}>
      <ServiceRoot runtime={root.runtime}>{children}</ServiceRoot>
    </SeededRegistry>
  )
}

import { RegistryContext, RegistryProvider } from "@effect/atom-react"
import { Function, MutableRef, Option } from "effect"
import type { Atom, AtomRegistry } from "effect/reactivity"
import { use, useLayoutEffect, type JSX, type ReactNode } from "react"
import type { Seed } from "./seeds.ts"

/** What SeededRegistry is given: RegistryProvider's seeds, and what it draws. */
interface Props {
  readonly initialValues: ReadonlyArray<Seed>
  readonly children?: ReactNode
}

/**
 * A registry whose answered seeds hold while it is drawn: RegistryProvider, each seed
 * that skips its first run (answered's) mounted from the first commit until it unmounts.
 * effect-atom lets a seeded node nothing reads go at the registry's next task, so a seed a test
 * meant for the whole test would last only while something read it at once (services keep no atom
 * alive): an atom first read a task later would run offline and fail. A seed that does not skip
 * its first run is not held, since mounting it would run it (a stream asking the gateway).
 *
 * A seed added on a rerender is seeded too: RegistryProvider reads its seeds once, as it makes its
 * registry, and the holds below mount every answered seed of each render's list, so one added
 * later would be mounted unseeded and run what it would ask for.
 * Each seed is applied once a registry and atom, as RegistryProvider applies them (its first run
 * skipped when it says so), before anything drawn below reads it: the first render's, and one
 * added on any later render. Within one list the last seed of an atom wins, as RegistryProvider's;
 * a value handed on a later render for an atom already seeded is ignored, as RegistryProvider
 * ignores its later seeds. A seed of an atom the registry has already read is
 * refused: its first run has run, so there is nothing left to answer.
 */
export function SeededRegistry({ initialValues, children }: Props): JSX.Element {
  return (
    <RegistryProvider>
      <SeededRegistryView initialValues={initialValues}>{children}</SeededRegistryView>
    </RegistryProvider>
  )
}

/** The seeds applied to and held in the registry RegistryProvider made, and what SeededRegistry draws. */
function SeededRegistryView({ initialValues, children }: Props): JSX.Element {
  const registry = use(RegistryContext)
  // As it renders, before what it draws reads them: once a registry and atom however often it is
  // drawn (StrictMode's second render, a rerender handing the same seeds again).
  seed(registry, initialValues)
  // In the first commit, the same task as the first render: before the registry's next task.
  useLayoutEffect(() => {
    const held = initialValues
      .filter((one) => one[2]?.skipInitialRun === true)
      .map(([atom]) => registry.mount(targetOf(atom)))
    return () => {
      held.forEach((unmount) => {
        unmount()
      })
    }
  }, [registry, initialValues])
  return <>{children}</>
}

/** The atom a seed of `atom` lands on: its `initialValueTarget`'s, as the registry follows it. */
const targetOf = (atom: Atom.Atom<unknown>): Atom.Atom<unknown> =>
  atom.initialValueTarget === undefined ? atom : targetOf(atom.initialValueTarget)

/** Whether a registry has had a seed of an atom applied: one flag a registry and atom, by identity. */
const appliedIn = Function.memoize((_registry: AtomRegistry.AtomRegistry) =>
  Function.memoize((_atom: Atom.Atom<unknown>) => MutableRef.make(false)),
)

/** A registry node as effect-atom's registry seeds it: its value and whether its first run is skipped. */
interface Seedable {
  readonly setInitialValue: (value: unknown, skipInitialRun?: boolean) => void
}

/**
 * Each of `seeds` not yet applied in `registry` applied, as effect-atom's registry applies its
 * initial values (AtomRegistry.make): on the node of the atom it lands on, its first run skipped
 * when it says so, the last of a list's seeds of one atom winning. One of an atom the registry has
 * already read is refused.
 */
const seed = (registry: AtomRegistry.AtomRegistry, seeds: ReadonlyArray<Seed>): void => {
  // One seed an atom, the list's last, as RegistryProvider's loop leaves it (each seed set over the
  // one before): a list giving an atom a default and then a test's own value seeds the test's.
  const lastOf = new Map(seeds.map((one) => [targetOf(one[0]), one] as const))
  lastOf.forEach(([, value, options], target) => {
    const applied = appliedIn(registry)(target)
    if (MutableRef.get(applied)) return
    const node = registry.ensureNode(target)
    if (Option.isSome(node.valueOption()))
      throw new Error(
        `SeededRegistry: a seed of ${target.label?.[0] ?? "an unnamed atom"} came after the registry had read it, so its first run has run and there is nothing left to answer. Seed it from the first render on, or set its value (registry.set, useAtomSet).`,
      )
    // effect-atom's registry seeds its initial values so (AtomRegistry.make); the type it declares
    // for a node leaves out the run skipped.
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the registry's node as the registry itself seeds it
    ;(node as unknown as Seedable).setInitialValue(value, options?.skipInitialRun)
    MutableRef.set(applied, true)
  })
}

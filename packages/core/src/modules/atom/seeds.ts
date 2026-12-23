import type { Atom } from "effect/reactivity"

/**
 * An atom's starting value in a registry (RegistryProvider's initialValues), with
 * Atom.InitialValueOptions: a registry still runs a seeded atom's read when it is first read,
 * keeping the seed, and its effect too, unless it is told to skip that run.
 */
export type Seed = readonly [Atom.Atom<unknown>, unknown, Atom.InitialValueOptions?]

/**
 * `atom` starting at `value`, its first run skipped: what it would ask for, answered (a test's
 * registry offline; a page's data hydrated). A
 * stand-in a service kept (keep) passes its seed to the atom it stands in for (the registry follows
 * its `initialValueTarget`).
 */
export const answered = <A>(atom: Atom.Atom<A>, value: A): Seed => [
  atom,
  value,
  { skipInitialRun: true },
]

import { useAtomValue } from "@effect/atom-react"
import { Atom } from "effect/reactivity"

/**
 * A prop a component takes as a value or as an atom it reads itself (as MobX hands an observer
 * component a function it calls in its own render): handed an atom, the component that shows the
 * value reads it, so a change
 * draws that component again alone and not the view that handed it over, which reads nothing.
 */
export type Bound<A> = A | Atom.Atom<A>

/** What a value handed as itself is read through: an atom that never changes. */
const UNBOUND = Atom.make<unknown>(undefined)

/**
 * A Bound prop's value: an atom's, read (and followed) in the registry the component is drawn in,
 * or the value as it was handed. One hook either way, so a prop may be either from draw to draw.
 */
export const useBound = <A>(bound: Bound<A>): A => {
  const atom = Atom.isAtom(bound) ? bound : UNBOUND
  const read = useAtomValue(atom)
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- an atom handed for a Bound<A> is an Atom<A>, and a value an A
  return (atom === UNBOUND ? bound : read) as A
}

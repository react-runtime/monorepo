// The atom module's entry: services whose instances hold effect-atom atoms, an app's root for
// them, seeding a registry, holding its seeds (a test's), and props a component takes as a value
// or an atom it reads itself (Bound, useBound).
export { AtomServiceRoot, atomRootOver, makeAtomRoot, type AtomRoot } from "./AtomServiceRoot.tsx"
export { useBound, type Bound } from "./bound.ts"
export { SeededRegistry } from "./SeededRegistry.tsx"
export { answered, type Seed } from "./seeds.ts"

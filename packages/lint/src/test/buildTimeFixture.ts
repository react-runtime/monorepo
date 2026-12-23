// no-build-time-calls's fixture: a typed project, judged by the rule tests on TypeScript 7
// (src/rules) and by the ESLint bridge's (src/eslint).
import path from "node:path"

/**
 * The services' file of a typed project over @react-runtime/core's sources: an abstract service whose
 * shape holds a function and an atom, read every way the rule follows (`yield*`, destructured, a
 * combinator's callback, an Effect callback nested in the make), its function called as each reader
 * is built; and the calls it leaves alone (in an atom, in runtime.fnSync, in a function the make
 * hands on, in a finalizer, a concrete service's, an Effect tag's, the atom read through `get`, a
 * family's member taken as built, an atom the facade forwards, and an optional read's instance,
 * read through its atom).
 */
export const buildTimeServices: ReadonlyArray<string> = Object.freeze([
  'import { Context, Effect, Option } from "effect"',
  'import type { Atom } from "effect/reactivity"',
  'import { optionalService, ScopedRuntime, Service } from "@react-runtime/core"',
  "interface Shape { readonly name: () => string; readonly named: Atom.Atom<string>; readonly line: (at: number) => Atom.Atom<string> }",
  'export abstract class Clock extends Service<Clock, Shape>()("fixture/Clock") {}',
  'export class Concrete extends Service<Concrete>()("fixture/Concrete", Effect.succeed({ name: () => "c" })) {}',
  'export class Tag extends Context.Service<Tag, { readonly name: () => string }>()("fixture/Tag") {}',
  'export class Yielded extends Service<Yielded>()("fixture/Yielded", Effect.gen(function* () { const clock = yield* Clock; return { at: clock.name() } })) {}',
  'export class Destructured extends Service<Destructured>()("fixture/Destructured", Effect.gen(function* () { const { name } = yield* Clock; return { at: name() } })) {}',
  'export class Mapped extends Service<Mapped>()("fixture/Mapped", Effect.map(Clock, (clock) => ({ at: clock.name() }))) {}',
  'export class Optional extends Service<Optional>()("fixture/Optional", Effect.gen(function* () { const runtime = yield* ScopedRuntime; const found = yield* optionalService(Clock); return { at: yield* runtime.make((get) => Option.match(get(found), { onNone: () => "none", onSome: (clock) => clock.name() })) } })) {}',
  'export class Synced extends Service<Synced>()("fixture/Synced", Effect.gen(function* () { const clock = yield* Clock; return { at: yield* Effect.sync(() => clock.name()) } })) {}',
  'export class InAtom extends Service<InAtom>()("fixture/InAtom", Effect.gen(function* () { const runtime = yield* ScopedRuntime; const clock = yield* Clock; return { at: yield* runtime.make(() => clock.name()), read: yield* runtime.make((get) => get(clock.named)) } })) {}',
  'export class InFn extends Service<InFn>()("fixture/InFn", Effect.gen(function* () { const runtime = yield* ScopedRuntime; const clock = yield* Clock; return { tick: yield* runtime.fnSync(() => clock.name()) } })) {}',
  'export class HandedOn extends Service<HandedOn>()("fixture/HandedOn", Effect.gen(function* () { const clock = yield* Clock; return { at: () => clock.name() } })) {}',
  'export class Finalized extends Service<Finalized>()("fixture/Finalized", Effect.gen(function* () { const clock = yield* Clock; yield* Effect.addFinalizer(() => Effect.sync(() => clock.name())); return {} })) {}',
  'export class ReadsConcrete extends Service<ReadsConcrete>()("fixture/ReadsConcrete", Effect.map(Concrete, (concrete) => ({ at: concrete.name() }))) {}',
  'export class Family extends Service<Family>()("fixture/Family", Effect.map(Clock, (clock) => ({ line: clock.line(0) }))) {}',
  'export class ReadsTag extends Service<ReadsTag>()("fixture/ReadsTag", Effect.map(Tag, (tag) => ({ at: tag.name() }))) {}',
])

/** The files of the typed project, the services' file buildTimeServices. */
export const buildTimeFiles = (PACKAGE: string): Readonly<Record<string, string>> => ({
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      target: "ES2023",
      module: "ESNext",
      moduleResolution: "bundler",
      jsx: "react-jsx",
      lib: ["ES2023", "DOM"],
      allowImportingTsExtensions: true,
      customConditions: ["react-runtime-source"],
      paths: {
        "@react-runtime/core": [
          path.join(PACKAGE, "node_modules/@react-runtime/core/src/index.ts"),
        ],
      },
    },
    include: ["src/**/*.ts"],
  }),
  "src/services.ts": buildTimeServices.join("\n"),
})

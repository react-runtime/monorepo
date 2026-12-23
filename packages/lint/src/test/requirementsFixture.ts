// reads-in-requirements's fixture: a typed project, judged by the rule tests on TypeScript 7
// (src/rules) and by the ESLint bridge's (src/eslint).
import path from "node:path"

/**
 * The services' file of a typed project over @react-runtime/core's sources: services of both factories
 * reading a shared clock and a component's service optionally (through Effect's namespace, its
 * module's own export, in an atom), their whole context and a named one, Effect's own references,
 * and reads outside any make; Effect.contextWith, and reads off a named context of a service it
 * names and of one it does not (data-first, in a pipe, applied), and of Effect's own reference.
 */
export const requirementsServices: ReadonlyArray<string> = Object.freeze([
  'import { Context, Effect, Layer } from "effect"',
  'import { serviceOption } from "effect/Effect"',
  'import { Service, ScopedRuntime } from "@react-runtime/core"',
  'export class Clock extends Service<Clock>()("fixture/Clock", Effect.succeed({ now: 0 })) {}',
  'export class Local extends Service<Local>()("fixture/Local", Effect.succeed({ n: 1 })) {}',
  'export class Yields extends Service<Yields>()("fixture/Yields", Effect.map(Clock, (clock) => ({ at: clock.now }))) {}',
  'export class Optional extends Service<Optional>()("fixture/Optional", Effect.map(Effect.serviceOption(Clock), (o) => ({ o }))) {}',
  'export class OptionalShared extends Service<OptionalShared>()("fixture/OptionalShared", Effect.map(Effect.serviceOption(Clock), (o) => ({ o }))) {}',
  'export class Imported extends Service<Imported>()("fixture/Imported", Effect.map(serviceOption(Local), (o) => ({ o }))) {}',
  'export class InAtom extends Service<InAtom>()("fixture/InAtom", Effect.flatMap(ScopedRuntime, (runtime) => Effect.map(runtime.atom(Effect.serviceOption(Local)), (atom) => ({ atom })))) {}',
  'export class Whole extends Service<Whole>()("fixture/Whole", Effect.map(Effect.context(), (context) => ({ context }))) {}',
  'export class Named extends Service<Named>()("fixture/Named", Effect.map(Effect.context<Clock>(), (context) => ({ context }))) {}',
  'export class EffectsOwn extends Service<EffectsOwn>()("fixture/EffectsOwn", Effect.map(Effect.serviceOption(Layer.CurrentMemoMap), (o) => ({ o }))) {}',
  'export class WithContext extends Service<WithContext>()("fixture/WithContext", Effect.contextWith((context: Context.Context<Clock>) => Effect.succeed({ context }))) {}',
  'export class OffContext extends Service<OffContext>()("fixture/OffContext", Effect.map(Effect.context<Clock>(), (context) => ({ local: Context.getOption(context, Local) }))) {}',
  'export class OffPiped extends Service<OffPiped>()("fixture/OffPiped", Effect.map(Effect.context<Clock>(), (context) => ({ local: context.pipe(Context.getOrUndefined(Local)) }))) {}',
  'export class OffApplied extends Service<OffApplied>()("fixture/OffApplied", Effect.map(Effect.context<Clock>(), (context) => ({ local: Context.getUnsafe(Local)(context) }))) {}',
  'export class OffNamed extends Service<OffNamed>()("fixture/OffNamed", Effect.map(Effect.context<Clock | Local>(), (context) => ({ clock: Context.get(context, Clock), local: Context.getOrElse(context, Local, () => undefined) }))) {}',
  'export class OffOwn extends Service<OffOwn>()("fixture/OffOwn", Effect.map(Effect.context<Clock>(), (context) => ({ memo: Context.getOption(context, Layer.CurrentMemoMap) }))) {}',
  "export const loose = Effect.serviceOption(Clock)",
  "export const whole = Effect.context()",
])

/** The files of the typed project, the services' file requirementsServices. */
export const requirementsFiles = (PACKAGE: string): Readonly<Record<string, string>> => ({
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
  "src/services.ts": requirementsServices.join("\n"),
})

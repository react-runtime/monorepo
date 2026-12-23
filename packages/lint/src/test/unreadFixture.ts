// no-unread-declarations's fixture: a typed project, judged by the rule tests on TypeScript 7
// (src/rules) and by the ESLint bridge's (src/eslint).
import path from "node:path"

/**
 * The files of a typed project over @react-runtime/core's sources: components' services reading a
 * parent's service, an abstract transport's, a shared clock, ledger or source, or nothing; shared
 * services reading a clock or nothing; and compositions declaring shared services their services
 * read, another declaration reads, or none reads (a holder's, one kept alive, a binding's).
 */
export const unreadFiles = (PACKAGE: string): Readonly<Record<string, string>> => ({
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
    include: ["src/**/*.ts", "src/**/*.tsx"],
  }),
  "src/services.ts": [
    'import { Effect } from "effect"',
    'import { Service } from "@react-runtime/core"',
    'export class Parent extends Service<Parent>()("fixture/Parent", Effect.succeed({ id: 1 })) {}',
    'export class Other extends Service<Other>()("fixture/Other", Effect.succeed({ id: 2 })) {}',
    'export abstract class Transport extends Service<Transport, { readonly name: () => string }>()("fixture/Transport") {}',
    'export class Plain extends Service<Plain>()("fixture/Plain", Effect.succeed({ n: 1 })) {}',
    'export class Child extends Service<Child>()("fixture/Child", Effect.map(Parent, (parent) => ({ parent }))) {}',
    'export class OverParent extends Service<OverParent>()("fixture/OverParent", Effect.map(Parent, (parent) => ({ name: () => String(parent.id) }))) {}',
    'export class ReadsTransport extends Service<ReadsTransport>()("fixture/ReadsTransport", Effect.map(Transport, (transport) => ({ via: transport.name }))) {}',
    'export class Clock extends Service<Clock>()("fixture/Clock", Effect.succeed({ now: 0 })) {}',
    'export class Store extends Service<Store>()("fixture/Store", Effect.succeed({ items: 0 })) {}',
    'export class Ledger extends Service<Ledger>()("fixture/Ledger", Effect.map(Clock, (clock) => ({ at: clock.now }))) {}',
    'export abstract class Source extends Service<Source, { readonly n: () => number }>()("fixture/Source") {}',
    'export class SourceA extends Service<SourceA>()("fixture/SourceA", Effect.succeed({ n: () => 1 })) {}',
    'export class Timed extends Service<Timed>()("fixture/Timed", Effect.map(Clock, (clock) => ({ now: clock.now }))) {}',
    'export class ReadsLedger extends Service<ReadsLedger>()("fixture/ReadsLedger", Effect.map(Ledger, (ledger) => ({ at: ledger.at }))) {}',
    'export class ReadsSource extends Service<ReadsSource>()("fixture/ReadsSource", Effect.map(Source, (source) => ({ n: source.n }))) {}',
    'export class Module extends Service<Module>()("fixture/Module", Effect.map(Clock, (clock) => ({ at: clock.now }))) {}',
    'export class ReadsModule extends Service<ReadsModule>()("fixture/ReadsModule", Effect.map(Module, (module) => ({ at: module.at }))) {}',
  ].join("\n"),
  "src/compositions.tsx": [
    'import { pipe } from "effect"',
    'import { withComponentProviders, withModuleProviders, withRootProviders } from "@react-runtime/core"',
    'import { Child, Clock, Ledger, Module, Other, OverParent, Parent, Plain, ReadsLedger, ReadsModule, ReadsSource, ReadsTransport, Source, SourceA, Store, Timed, Transport } from "./services"',
    "function View() { return <p>view</p> }",
    "export const SharedRead = pipe(View, withRootProviders(Clock), withComponentProviders(Timed))",
    "export const SharedStale = pipe(View, withRootProviders(Clock, Store), withComponentProviders(Timed))",
    "export const ByDeclaration = pipe(View, withRootProviders(Ledger, Clock), withComponentProviders(ReadsLedger))",
    "export const Holder = pipe(View, withRootProviders(Clock))",
    "export const KeptAlive = pipe(View, withRootProviders(({ configure }) => [Clock, configure(Store, { keepAlive: true })]), withComponentProviders(Timed))",
    "export const SourceBound = pipe(View, withRootProviders(({ configure }) => configure(Source, { service: SourceA })), withComponentProviders(ReadsSource))",
    "export const SourceUnread = pipe(View, withRootProviders(({ configure }) => [Clock, configure(Source, { service: SourceA })]), withComponentProviders(Timed))",
    "export const ReadByModule = pipe(View, withRootProviders(Clock), withModuleProviders(Module))",
    "export const EagerUnread = pipe(View, withRootProviders(({ configure }) => configure(Store, { eager: true })))",
  ].join("\n"),
})

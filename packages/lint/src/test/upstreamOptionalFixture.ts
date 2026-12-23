// no-upstream-optional-services' fixture: a typed project over @react-runtime/core's sources,
// judged by the rule tests on TypeScript 7 (src/rules) and by the ESLint bridge's (src/eslint).
import path from "node:path"

/**
 * The files of a typed project over @react-runtime/core's sources: a parent providing Extra for some
 * props alone (a ternary's lists), another doing so through an if's returns, and below them
 * compositions reading Extra outright, reading it optionally (optionalService, in a make and in an
 * atom), reading Base (always provided), and one under a nearer component providing Extra always;
 * one reading Extra drawn under nothing; and one whose service carries what its make yields (`(key,
 * providers, make)`), its make reading Extra outright, and one carrying Extra itself (a configure
 * entry), made for the app (no read from above: its composition's type counts it provided).
 */
export const upstreamOptionalFiles = (PACKAGE: string): Readonly<Record<string, string>> => ({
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
        "@react-runtime/core/testing": [
          path.join(PACKAGE, "node_modules/@react-runtime/core/src/testing.ts"),
        ],
      },
    },
    include: ["src/**/*.ts", "src/**/*.tsx"],
  }),
  "src/services.ts": [
    'import { Effect, Option } from "effect"',
    'import { configure, Service, optionalService, ScopedRuntime } from "@react-runtime/core"',
    'export class Base extends Service<Base>()("fixture/Base", Effect.succeed({ base: 1 })) {}',
    'export class Extra extends Service<Extra>()("fixture/Extra", Effect.succeed({ extra: 1 })) {}',
    'export class Reads extends Service<Reads>()("fixture/Reads", Effect.succeed({ n: 1 })) {}',
    'export class Grabber extends Service<Grabber>()("fixture/Grabber", Effect.map(Extra, (extra) => ({ got: extra.extra }))) {}',
    'export class Soft extends Service<Soft>()("fixture/Soft", Effect.map(optionalService(Extra), Option.isSome)) {}',
    'export class SoftAtom extends Service<SoftAtom>()("fixture/SoftAtom", Effect.flatMap(ScopedRuntime, (runtime) => Effect.map(runtime.atom(optionalService(Extra)), (seen) => ({ seen })))) {}',
    'export class ReadsBase extends Service<ReadsBase>()("fixture/ReadsBase", Effect.map(Base, (base) => ({ base: base.base }))) {}',
    'export class GrabsElsewhere extends Service<GrabsElsewhere>()("fixture/GrabsElsewhere", Effect.map(Extra, (extra) => ({ got: extra.extra }))) {}',
    'export class CarriesGrabbing extends Service<CarriesGrabbing>()("fixture/CarriesGrabbing", [Reads], Effect.flatMap(Reads, () => Effect.map(Extra, (extra) => ({ got: extra.extra })))) {}',
    'export class CarriesExtra extends Service<CarriesExtra>()("fixture/CarriesExtra", [configure(Extra, { keepAlive: true })], Effect.map(Extra, (extra) => ({ got: extra.extra }))) {}',
  ].join("\n"),
  "src/Parent.tsx": [
    'import { pipe } from "effect"',
    'import { withComponentProviders } from "@react-runtime/core"',
    'import { CarryingExtra, Grabbing, GrabbingCarrying, Marking, ReadingBase, Shielding, Softly } from "./Below"',
    'import { Base, Extra } from "./services"',
    "function ParentView() {",
    "  return <div><Marking /><Grabbing /><Softly /><ReadingBase /><Shielding /><GrabbingCarrying /><CarryingExtra /></div>",
    "}",
    "export const Parent = pipe(ParentView, withComponentProviders((_, props: { readonly extra: boolean }) => (props.extra ? [Base, Extra] : [Base])))",
    "function IffedView() {",
    "  return <div><Marking /></div>",
    "}",
    "export const Iffed = pipe(IffedView, withComponentProviders((_, props: { readonly extra: boolean }) => {",
    "  if (props.extra) return [Base, Extra]",
    "  return [Base]",
    "}))",
  ].join("\n"),
  "src/Below.tsx": [
    'import { pipe } from "effect"',
    'import { withComponentProviders } from "@react-runtime/core"',
    'import { Base, CarriesExtra, CarriesGrabbing, Extra, GrabsElsewhere, Grabber, Reads, ReadsBase, Soft, SoftAtom } from "./services"',
    "function BelowView() { return <p>below</p> }",
    "export const Marking = pipe(BelowView, withComponentProviders(Reads))",
    "export const Grabbing = pipe(BelowView, withComponentProviders(Grabber))",
    "export const Softly = pipe(BelowView, withComponentProviders(Soft, SoftAtom))",
    "export const ReadingBase = pipe(BelowView, withComponentProviders(ReadsBase))",
    "function ShieldingView() { return <Shielded /> }",
    "export const Shielding = pipe(ShieldingView, withComponentProviders(Extra))",
    "export const Shielded = pipe(BelowView, withComponentProviders(Reads))",
    "export const Elsewhere = pipe(BelowView, withComponentProviders(GrabsElsewhere))",
    "export const GrabbingCarrying = pipe(BelowView, withComponentProviders(CarriesGrabbing))",
    "export const CarryingExtra = pipe(BelowView, withComponentProviders(CarriesExtra))",
  ].join("\n"),
})

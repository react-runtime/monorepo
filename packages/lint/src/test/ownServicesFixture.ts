// view-reads-own-services's fixture: a typed project, judged by the rule tests on TypeScript 7
// (src/rules) and by the ESLint bridge's (src/eslint).
import path from "node:path"

/**
 * The files of a typed project over @react-runtime/core's sources: a parent composition whose view
 * hands a plain component its service as a prop, a plain component and a hook reading the parent's
 * services themselves, and a child composition whose view reads the parent's services two ways
 * besides its own.
 */
export const ownServicesFiles = (PACKAGE: string): Readonly<Record<string, string>> => ({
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
    'export class ParentService extends Service<ParentService>()("fixture/ParentService",',
    '  Effect.succeed({ id: "p" }),',
    ") {}",
    'export class ChildService extends Service<ChildService>()("fixture/ChildService",',
    "  Effect.map(ParentService, (parent) => ({ parent: parent.id })),",
    ") {}",
  ].join("\n"),
  "src/Panel.tsx": [
    'import { Parent } from "./Parent"',
    'import { ParentService } from "./services"',
    "export function Panel() {",
    "  return <b>{Parent.useService(ParentService).id}</b>",
    "}",
    "export function useParent() {",
    "  return Parent.useService(ParentService)",
    "}",
  ].join("\n"),
  "src/Label.tsx": [
    'import type { ParentService } from "./services"',
    "export function Label({ parent }: { readonly parent: ParentService }) {",
    "  return <b>{parent.id}</b>",
    "}",
  ].join("\n"),
  "src/Parent.tsx": [
    'import { pipe } from "effect"',
    'import { withComponentProviders } from "@react-runtime/core"',
    'import { Child } from "./Child"',
    'import { Label } from "./Label"',
    'import { Panel } from "./Panel"',
    'import { ParentService } from "./services"',
    "function ParentView() {",
    "  const own = Parent.useService(ParentService)",
    "  return <div>{own.id}<Child /><Panel /><Label parent={own} /></div>",
    "}",
    "export const Parent = pipe(ParentView, withComponentProviders(ParentService))",
  ].join("\n"),
  "src/Extended.tsx": [
    'import { pipe } from "effect"',
    'import { withComponentProviders } from "@react-runtime/core"',
    'import { ChildService, ParentService } from "./services"',
    "function InnerView() {",
    "  return <i>{Outer.useService(ChildService).parent}{Inner.useService(ParentService).id}</i>",
    "}",
    "const Inner = pipe(InnerView, withComponentProviders(ParentService))",
    "export const Outer = pipe(Inner, withComponentProviders(ChildService))",
  ].join("\n"),
  // A composition through a named composer (imported), read in its view and outside
  // it; views wrapped in memo, as the composer's argument and as the view's value.
  "src/composers.ts": [
    'import { withComponentProviders } from "@react-runtime/core"',
    'import { ParentService } from "./services"',
    "export const withParent = withComponentProviders(ParentService)",
  ].join("\n"),
  "src/Named.tsx": [
    'import { pipe } from "effect"',
    'import { withParent } from "./composers"',
    'import { ParentService } from "./services"',
    "function NamedView() {",
    "  return <b>{Named.useService(ParentService).id}</b>",
    "}",
    "export const Named = pipe(NamedView, withParent)",
  ].join("\n"),
  "src/ReadsNamed.tsx": [
    'import { Named } from "./Named"',
    'import { ParentService } from "./services"',
    "export function Reader() {",
    "  return <b>{Named.useService(ParentService).id}</b>",
    "}",
  ].join("\n"),
  "src/Memoized.tsx": [
    'import { pipe } from "effect"',
    'import { memo } from "react"',
    'import { withComponentProviders } from "@react-runtime/core"',
    'import { ParentService } from "./services"',
    "function MemoView() {",
    "  return <b>{Memoized.useService(ParentService).id}</b>",
    "}",
    "export const Memoized = pipe(memo(MemoView), withComponentProviders(ParentService))",
    "const WrappedView = memo(() => <b>{Wrapped.useService(ParentService).id}</b>)",
    "export const Wrapped = pipe(WrappedView, withComponentProviders(ParentService))",
  ].join("\n"),
  "src/Child.tsx": [
    'import { pipe } from "effect"',
    'import { withComponentProviders } from "@react-runtime/core"',
    'import { Parent } from "./Parent"',
    'import { ChildService, ParentService } from "./services"',
    "function ChildView() {",
    "  const byStatic = Parent.useService(ParentService)",
    "  const own = Child.useService(ChildService)",
    "  return <p>{byStatic.id}{own.parent}</p>",
    "}",
    "export const Child = pipe(ChildView, withComponentProviders(ChildService))",
  ].join("\n"),
})

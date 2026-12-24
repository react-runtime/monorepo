// provided-above's fixture: a typed project over @react-runtime/core's sources, judged by the rule
// tests on TypeScript 7 (src/rules) and by the ESLint bridge's (src/eslint).
import path from "node:path"

/**
 * The files of a typed project over @react-runtime/core's sources, an app a root draws (main.tsx,
 * through a plain component): a page providing its service, drawing a toolbar reading it directly
 * and through a plain panel; settings drawing the same toolbar, nothing above providing the page's
 * service; a composition reading a shared clock it declares nowhere; an editor declaring a draft
 * module-scoped, a reader of it drawn under the editor and under the app alone; a player binding
 * Transport to a class a composition below reads (no-upstream-bound-services' to report); and the
 * toolbar drawn by nothing a root draws: a composition drawn nowhere, a story naming the page
 * off-tree, a test's render.
 */
export const providedAboveFiles = (PACKAGE: string): Readonly<Record<string, string>> => ({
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
    'import { Effect } from "effect"',
    'import { Service } from "@react-runtime/core"',
    'export class PageService extends Service<PageService>()("fixture/PageService", Effect.succeed({ id: 1 })) {}',
    'export class ToolbarService extends Service<ToolbarService>()("fixture/ToolbarService", Effect.map(PageService, (page) => ({ page: page.id }))) {}',
    'export class AppService extends Service<AppService>()("fixture/AppService", Effect.succeed({ app: true })) {}',
    'export class Clock extends Service<Clock>()("fixture/Clock", Effect.succeed({ now: 0 })) {}',
    'export class ReadsClock extends Service<ReadsClock>()("fixture/ReadsClock", Effect.map(Clock, (clock) => ({ at: clock.now }))) {}',
    'export class Draft extends Service<Draft>()("fixture/Draft", Effect.succeed({ text: "" })) {}',
    'export class EditorService extends Service<EditorService>()("fixture/EditorService", Effect.succeed({ editing: true })) {}',
    'export class DraftReader extends Service<DraftReader>()("fixture/DraftReader", Effect.map(Draft, (draft) => ({ text: draft.text }))) {}',
    'export abstract class Transport extends Service<Transport, { readonly name: string }>()("fixture/Transport") {}',
    'export class HttpTransport extends Service<HttpTransport>()("fixture/HttpTransport", Effect.succeed({ name: "http" })) {}',
    'export class ReadsHttp extends Service<ReadsHttp>()("fixture/ReadsHttp", Effect.map(HttpTransport, (transport) => ({ via: transport.name }))) {}',
  ].join("\n"),
  "src/Toolbar.tsx": [
    'import { pipe } from "effect"',
    'import { withComponentProviders } from "@react-runtime/core"',
    'import { ToolbarService } from "./services"',
    "function ToolbarView() { return <p>toolbar</p> }",
    "export const Toolbar = pipe(ToolbarView, withComponentProviders(ToolbarService))",
    "export const Orphan = pipe(ToolbarView, withComponentProviders(ToolbarService))",
  ].join("\n"),
  "src/Page.tsx": [
    'import { pipe } from "effect"',
    'import { withComponentProviders } from "@react-runtime/core"',
    'import { PageService } from "./services"',
    'import { Toolbar } from "./Toolbar"',
    "function Panel() { return <aside><Toolbar /></aside> }",
    "function PageView() { return <main><Toolbar /><Panel /></main> }",
    "export const Page = pipe(PageView, withComponentProviders(PageService))",
  ].join("\n"),
  "src/Settings.tsx": [
    'import { Toolbar } from "./Toolbar"',
    "export function Settings() { return <section><Toolbar /></section> }",
  ].join("\n"),
  "src/Clocked.tsx": [
    'import { pipe } from "effect"',
    'import { withComponentProviders } from "@react-runtime/core"',
    'import { ReadsClock } from "./services"',
    "function ClockedView() { return <p>clocked</p> }",
    "export const Clocked = pipe(ClockedView, withComponentProviders(ReadsClock))",
  ].join("\n"),
  "src/Editor.tsx": [
    'import { pipe } from "effect"',
    'import { withComponentProviders, withModuleProviders } from "@react-runtime/core"',
    'import { Draft, DraftReader, EditorService } from "./services"',
    "function DraftView() { return <p>draft</p> }",
    "export const DraftBar = pipe(DraftView, withComponentProviders(DraftReader))",
    "function EditorView() { return <div><DraftBar /></div> }",
    "export const Editor = pipe(EditorView, withModuleProviders(Draft), withComponentProviders(EditorService))",
  ].join("\n"),
  "src/Player.tsx": [
    'import { pipe } from "effect"',
    'import { withComponentProviders } from "@react-runtime/core"',
    'import { HttpTransport, ReadsHttp, Transport } from "./services"',
    "function ReadingView() { return <p>reading</p> }",
    "export const Reading = pipe(ReadingView, withComponentProviders(ReadsHttp))",
    "function PlayerView() { return <div><Reading /></div> }",
    "export const Player = pipe(PlayerView, withComponentProviders(({ configure }) => configure(Transport, { service: HttpTransport })))",
  ].join("\n"),
  "src/App.tsx": [
    'import { pipe } from "effect"',
    'import { withComponentProviders } from "@react-runtime/core"',
    'import { Clocked } from "./Clocked"',
    'import { DraftBar, Editor } from "./Editor"',
    'import { Page } from "./Page"',
    'import { Player } from "./Player"',
    'import { AppService } from "./services"',
    'import { Settings } from "./Settings"',
    "function AppView() { return <div><Page /><Settings /><Clocked /><Editor /><DraftBar /><Player /></div> }",
    "export const App = pipe(AppView, withComponentProviders(AppService))",
  ].join("\n"),
  "src/main.tsx": [
    'import { createRoot } from "react-dom/client"',
    'import { App } from "./App"',
    "function Root() { return <App /> }",
    "createRoot(document.body).render(<Root />)",
  ].join("\n"),
  "src/stories.tsx": [
    'import { pipe } from "effect"',
    'import { standalone, withOffTreeComponent } from "@react-runtime/core/testing"',
    'import { Page } from "./Page"',
    'import { Toolbar } from "./Toolbar"',
    "export const Alone = pipe(Toolbar, withOffTreeComponent(Page), standalone())",
  ].join("\n"),
  "src/Toolbar.test.tsx": [
    'import { render } from "@testing-library/react"',
    'import { Orphan } from "./Toolbar"',
    "export const drawn = () => render(<Orphan />)",
  ].join("\n"),
})

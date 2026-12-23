// provided-above's root runtime fixture: an app whose root runtime provides a service
// (`<ServiceRoot runtime={…}>`, the runtime made over ROOT_LAYER and the service's layer), judged by
// the rule tests on TypeScript 7 (src/rules) and by the ESLint bridge's (src/eslint).
import { providedAboveFiles } from "./providedAboveFixture.ts"

/**
 * The files of a typed project over @react-runtime/core's sources: Greeter provided by the root
 * runtime, read by Greeting drawn right under the root and by Shelf drawn through a plain App
 * holding the root; Parting provided by nothing, read by Farewell drawn under the same root.
 */
export const rootRuntimeFiles = (PACKAGE: string): Readonly<Record<string, string>> => ({
  "tsconfig.json": providedAboveFiles(PACKAGE)["tsconfig.json"] ?? "",
  "src/services.ts": [
    'import { Effect } from "effect"',
    'import { Service } from "@react-runtime/core"',
    'export class Greeter extends Service<Greeter>()("fixture/Greeter", Effect.succeed({ hello: "hi" })) {}',
    'export class Parting extends Service<Parting>()("fixture/Parting", Effect.succeed({ bye: "bye" })) {}',
    'export class GreetingService extends Service<GreetingService>()("fixture/GreetingService", Effect.map(Greeter, (greeter) => ({ text: greeter.hello }))) {}',
    'export class ShelfService extends Service<ShelfService>()("fixture/ShelfService", Effect.map(Greeter, (greeter) => ({ text: greeter.hello }))) {}',
    'export class FarewellService extends Service<FarewellService>()("fixture/FarewellService", Effect.map(Parting, (parting) => ({ text: parting.bye }))) {}',
  ].join("\n"),
  "src/compositions.tsx": [
    'import { pipe } from "effect"',
    'import { withComponentProviders } from "@react-runtime/core"',
    'import { FarewellService, GreetingService, ShelfService } from "./services"',
    "function View() { return <p>view</p> }",
    "export const Greeting = pipe(View, withComponentProviders(GreetingService))",
    "export const Shelf = pipe(View, withComponentProviders(ShelfService))",
    "export const Farewell = pipe(View, withComponentProviders(FarewellService))",
  ].join("\n"),
  "src/runtime.ts": [
    'import { Layer, ManagedRuntime } from "effect"',
    'import { ROOT_LAYER } from "@react-runtime/core"',
    'import { Greeter } from "./services"',
    "export const runtime = ManagedRuntime.make(ROOT_LAYER.pipe(Layer.provideMerge(Greeter.layer)))",
  ].join("\n"),
  "src/App.tsx": [
    'import { ServiceRoot } from "@react-runtime/core"',
    'import { Shelf } from "./compositions"',
    'import { runtime } from "./runtime"',
    "export function App() {",
    "  return (",
    "    <ServiceRoot runtime={runtime}>",
    "      <Shelf />",
    "    </ServiceRoot>",
    "  )",
    "}",
  ].join("\n"),
  "src/main.tsx": [
    'import { ServiceRoot } from "@react-runtime/core"',
    'import { App } from "./App"',
    'import { Farewell, Greeting } from "./compositions"',
    'import { runtime } from "./runtime"',
    "declare const root: { readonly render: (node: unknown) => void }",
    "root.render(<ServiceRoot runtime={runtime}><Greeting /><Farewell /></ServiceRoot>)",
    "root.render(<App />)",
  ].join("\n"),
})

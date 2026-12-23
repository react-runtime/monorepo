// no-upstream-bound-services' fixture: a typed project over @react-runtime/core's sources, judged
// by the rule tests on TypeScript 7 (src/rules) and by the ESLint bridge's (src/eslint).
import path from "node:path"

/**
 * The files of a typed project over @react-runtime/core's sources: a player binding Transport for its
 * instance to the class its props pick, and providing its own service as itself, drawing below it
 * compositions (directly, behind lazy, through a plain component), one whose service reads the
 * class it binds; one binding a class in its own pipe, its service reading that class; and one
 * drawn by a story alone, naming the player off-tree; and below the player one whose service
 * carries what its make yields (`(key, providers, make)`), its make reading the class the player
 * binds, and one carrying that class itself, made for the app (no read from above).
 */
export const upstreamBoundFiles = (PACKAGE: string): Readonly<Record<string, string>> => ({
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
    'export abstract class Transport extends Service<Transport, { readonly name: string }>()("fixture/Transport") {}',
    'export class HttpTransport extends Service<HttpTransport>()("fixture/HttpTransport", Effect.succeed({ name: "http" })) {}',
    'export class OfflineTransport extends Service<OfflineTransport>()("fixture/OfflineTransport", Effect.succeed({ name: "offline" })) {}',
    'export class PlayerService extends Service<PlayerService>()("fixture/PlayerService", Effect.succeed({ id: 1 })) {}',
    'export abstract class Socket extends Service<Socket, { readonly open: boolean }>()("fixture/Socket") {}',
    'export class OwnSocket extends Service<OwnSocket>()("fixture/OwnSocket", Effect.succeed({ open: true })) {}',
    'export class Reads extends Service<Reads>()("fixture/Reads", Effect.succeed({ n: 1 })) {}',
    'export class ReadsHttp extends Service<ReadsHttp>()("fixture/ReadsHttp", Effect.map(HttpTransport, (transport) => ({ via: transport.name }))) {}',
    'export class ReadsTransport extends Service<ReadsTransport>()("fixture/ReadsTransport", Effect.map(Transport, (transport) => ({ via: transport.name }))) {}',
    'export class ReadsOwnSocket extends Service<ReadsOwnSocket>()("fixture/ReadsOwnSocket", Effect.map(OwnSocket, (socket) => ({ open: socket.open }))) {}',
    'export class ReadsHttpElsewhere extends Service<ReadsHttpElsewhere>()("fixture/ReadsHttpElsewhere", Effect.map(HttpTransport, (transport) => ({ via: transport.name }))) {}',
    'export class CarriesReadingHttp extends Service<CarriesReadingHttp>()("fixture/CarriesReadingHttp", [Reads], Effect.flatMap(Reads, () => Effect.map(HttpTransport, (transport) => ({ via: transport.name })))) {}',
    'export class CarriesHttp extends Service<CarriesHttp>()("fixture/CarriesHttp", [HttpTransport], Effect.map(HttpTransport, (transport) => ({ via: transport.name }))) {}',
  ].join("\n"),
  "src/Player.tsx": [
    'import { pipe } from "effect"',
    'import { lazy } from "react"',
    'import { withComponentProviders } from "@react-runtime/core"',
    'import { ByClass, ByPicked, ByTag, ReadingCarriedHttp, ReadingHttp, ReadingHttpCarrying, Shielding } from "./Below"',
    'import { Panel } from "./Panel"',
    'import { HttpTransport, OfflineTransport, PlayerService, Transport } from "./services"',
    "const LazyPicked = lazy(() => Promise.resolve({ default: ByPicked }))",
    "function PlayerView() {",
    "  return <div><ByClass /><LazyPicked /><ByTag /><Panel /><Shielding /><ReadingHttp /><ReadingHttpCarrying /><ReadingCarriedHttp /></div>",
    "}",
    "export const Player = pipe(PlayerView, withComponentProviders(({ configure }, props: { readonly offline: boolean }) => [PlayerService, configure(Transport, { service: props.offline ? OfflineTransport : HttpTransport })]))",
  ].join("\n"),
  "src/Panel.tsx": [
    'import { ByClassDeep } from "./Below"',
    "export function Panel() {",
    "  return <section><ByClassDeep /></section>",
    "}",
  ].join("\n"),
  "src/Below.tsx": [
    'import { pipe } from "effect"',
    'import { withComponentProviders } from "@react-runtime/core"',
    'import { CarriesHttp, CarriesReadingHttp, HttpTransport, OfflineTransport, OwnSocket, PlayerService, Reads, ReadsHttp, ReadsHttpElsewhere, ReadsOwnSocket, Socket, Transport } from "./services"',
    "function BelowView() { return <p>below</p> }",
    "export const ByClass = pipe(BelowView, withComponentProviders(Reads))",
    "export const ByPicked = pipe(BelowView, withComponentProviders(Reads))",
    "export const ByTag = pipe(BelowView, withComponentProviders(Reads))",
    "export const ByClassDeep = pipe(BelowView, withComponentProviders(Reads))",
    "export const Elsewhere = pipe(BelowView, withComponentProviders(Reads))",
    "function ShieldingView() { return <Shielded /> }",
    "export const Shielding = pipe(ShieldingView, withComponentProviders(HttpTransport))",
    "export const Shielded = pipe(BelowView, withComponentProviders(Reads))",
    "export const ReadingHttp = pipe(BelowView, withComponentProviders(ReadsHttp))",
    "export const ReadingElsewhere = pipe(BelowView, withComponentProviders(ReadsHttpElsewhere))",
    "export const Self = pipe(BelowView, withComponentProviders(({ configure }) => configure(Socket, { service: OwnSocket })), withComponentProviders(ReadsOwnSocket))",
    "export const StoryOnly = pipe(BelowView, withComponentProviders(Reads))",
    "export const ReadingHttpCarrying = pipe(BelowView, withComponentProviders(CarriesReadingHttp))",
    "export const ReadingCarriedHttp = pipe(BelowView, withComponentProviders(CarriesHttp))",
  ].join("\n"),
  "src/stories.tsx": [
    'import { pipe } from "effect"',
    'import { standalone, withOffTreeComponent } from "@react-runtime/core/testing"',
    'import { StoryOnly } from "./Below"',
    'import { Player } from "./Player"',
    "export const Alone = pipe(StoryOnly, withOffTreeComponent(Player, { offline: false }), standalone())",
  ].join("\n"),
})

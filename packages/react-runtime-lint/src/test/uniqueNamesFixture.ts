// unique-service-names's fixture: a typed project, judged by the rule tests on TypeScript 7
// (src/rules) and by the ESLint bridge's (src/eslint).

/**
 * The files of a typed project of two packages: the fixture's, with Panel in two modules (apart:
 * board/Panel, library/Panel), board/Panel written twice in the board module, and Gauge twice
 * through the package's namespace; Effect's own service class of a name the fixture's services
 * have, and a class inside a function; and a package inside it with a name the fixture's has too.
 */
export const uniqueNamesFiles: Readonly<Record<string, string>> = Object.freeze({
  "package.json": JSON.stringify({ name: "fixture" }),
  "tsconfig.json": JSON.stringify({
    compilerOptions: { strict: true, noEmit: true, target: "ES2023", module: "ESNext" },
    include: ["src/**/*.ts", "other/src/**/*.ts"],
  }),
  "src/factories.ts": [
    "export declare const Service: <A>() => (name: string, make: unknown) => new () => A",
    "export declare const Service: <A>() => (name: string, make: unknown) => new () => A",
  ].join("\n"),
  "src/modules/board/a.ts": [
    'import { Service } from "../../factories"',
    'export class Panel extends Service<Panel>()("board/Panel", 0) {}',
    'export class Clock extends Service<Clock>()("board/Clock", 0) {}',
  ].join("\n"),
  "src/modules/board/b.ts": [
    'import { Context } from "effect"',
    'import { Service } from "../../factories"',
    'export class Panel extends Service<Panel>()("board/Panel", 0) {}',
    'export class Clock extends Context.Service<Clock, object>()("board/Clock") {}',
  ].join("\n"),
  "src/modules/library/a.ts": [
    'import { Service } from "../../factories"',
    'export class Panel extends Service<Panel>()("library/Panel", 0) {}',
  ].join("\n"),
  "src/modules/gauge/c.ts": [
    'import * as React from "@react-runtime/core"',
    'export class Gauge extends React.Service<Gauge>()("gauge/Gauge", 0) {}',
  ].join("\n"),
  "src/modules/gauge/d.ts": [
    'import { Service } from "../../factories"',
    'export class Gauge extends Service<Gauge>()("gauge/Gauge", 0) {}',
    "export const made = () => {",
    '  class Clock extends Service<Clock>()("board/Clock", 0) {}',
    "  return Clock",
    "}",
  ].join("\n"),
  "other/package.json": JSON.stringify({ name: "other" }),
  "other/src/modules/board/a.ts": [
    'import { Service } from "../../../../src/factories"',
    'export class Panel extends Service<Panel>()("board/Panel", 0) {}',
  ].join("\n"),
})

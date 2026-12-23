// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Linter } from "eslint"
import { parser } from "typescript-eslint"
import { afterAll, describe, expect, it } from "vitest"
import { composition } from "./plugin.ts"

// service-name: a definition's name is its module and class, made from its path, which the rule
// checks and its fix writes. The cases are linted at paths inside a package of their own.

/** A package for the cases: its package.json names it, the files linted need not exist. */
const PACKAGE = mkdtempSync(path.join(tmpdir(), "service-name-"))
writeFileSync(path.join(PACKAGE, "package.json"), JSON.stringify({ name: "app" }))

afterAll(() => {
  rmSync(PACKAGE, { recursive: true, force: true })
})

/** A service file of the Board module, linted at its place. */
const BOARD = path.join(PACKAGE, "src/modules/Maker/modules/Board/Board.service.ts")

/** What every case imports and declares, so the files parse and name what they call. */
const HEAD = [
  'import { Context, Effect } from "effect"',
  'import * as React from "@react-runtime/core"',
  "declare const Service: <A, S = never>() => (name?: string, make?: unknown) => new () => A",
  "declare const Service: <A, S = never>() => (name?: string, make?: unknown) => new () => A",
]

/** The lint config the cases are read with: TypeScript's parser, composition()'s rules. */
const CONFIG: ReadonlyArray<Linter.Config> = [
  { files: ["**/*.ts"], languageOptions: { parser } },
  { ...composition(), files: ["**/*.ts"] },
]

/** One linter for the cases. */
const LINTER = new Linter({ cwd: PACKAGE })

/** service-name's findings in `lines` linted in the Board module, by line and message. */
const findings = (lines: ReadonlyArray<string>): ReadonlyArray<string> =>
  LINTER.verify([...HEAD, ...lines].join("\n"), [...CONFIG], BOARD)
    .filter((message) => message.ruleId === "react-runtime/service-name")
    .map((message) => `${String(message.line - HEAD.length)} ${message.message}`)

/** `lines` as service-name's fixes leave them, linted at `file`. */
const fixed = (lines: ReadonlyArray<string>, file = BOARD): string =>
  LINTER.verifyAndFix([...HEAD, ...lines].join("\n"), [...CONFIG], file)
    .output.split("\n")
    .slice(HEAD.length)
    .join("\n")

describe("service-name", () => {
  it("takes a class named by its module and class, through a namespace too, and leaves Effect's own classes alone", () => {
    expect(
      findings([
        'export class BoardService extends Service<BoardService>()("Board/BoardService", Effect.succeed({})) {}',
        'export abstract class Clock extends Service<Clock, { n: number }>()("Board/Clock") {}',
        'export class Panel extends React.Service<Panel>()("Board/Panel", Effect.succeed({})) {}',
        'export class Tag extends Context.Service<Tag, { n: number }>()("app/Tag") {}',
      ]),
    ).toStrictEqual([])
  })

  it("refuses another name, a bare class name and a full key among them, and fixes it to its module and class", () => {
    const lines = [
      'export class BoardService extends Service<BoardService>()("BoardService", Effect.succeed({})) {}',
      'export class Clock extends Service<Clock>()("app/Maker/modules/Board/Clock", Effect.succeed({})) {}',
      'export class Panel extends Service<Panel>()("Maker/Panel", Effect.succeed({})) {}',
    ]
    expect(findings(lines)).toStrictEqual([
      '1 BoardService is defined with the name "BoardService": write "Board/BoardService" (its module and class), which serviceKeys() turns into its key.',
      '2 Clock is defined with the name "app/Maker/modules/Board/Clock": write "Board/Clock" (its module and class), which serviceKeys() turns into its key.',
      '3 Panel is defined with the name "Maker/Panel": write "Board/Panel" (its module and class), which serviceKeys() turns into its key.',
    ])
    expect(fixed(lines)).toBe(
      [
        'export class BoardService extends Service<BoardService>()("Board/BoardService", Effect.succeed({})) {}',
        'export class Clock extends Service<Clock>()("Board/Clock", Effect.succeed({})) {}',
        'export class Panel extends Service<Panel>()("Board/Panel", Effect.succeed({})) {}',
      ].join("\n"),
    )
  })

  it("refuses no name, writing it in, and a class without a name", () => {
    const lines = [
      "export class BoardService extends Service<BoardService>()(Effect.succeed({})) {}",
      "export abstract class Clock extends Service<Clock, { n: number }>()() {}",
      'export const Anonymous = class extends Service<unknown>()("Board/Anonymous") {}',
    ]
    expect(findings(lines)).toStrictEqual([
      '1 BoardService is defined without its name: write "Board/BoardService" (its module and class) as the factory\'s first argument, which serviceKeys() turns into its key.',
      '2 Clock is defined without its name: write "Board/Clock" (its module and class) as the factory\'s first argument, which serviceKeys() turns into its key.',
      "3 A service's class needs a name: its key is made from it.",
    ])
    expect(fixed(lines)).toBe(
      [
        'export class BoardService extends Service<BoardService>()("Board/BoardService", Effect.succeed({})) {}',
        'export abstract class Clock extends Service<Clock, { n: number }>()("Board/Clock") {}',
        'export const Anonymous = class extends Service<unknown>()("Board/Anonymous") {}',
      ].join("\n"),
    )
  })

  it("names a root service by its folder, and one at the package's top by the package", () => {
    const catalog = path.join(PACKAGE, "src/services/catalog/CatalogService.ts")
    expect(
      fixed(
        [
          'export class CatalogService extends Service<CatalogService>()("x", Effect.succeed({})) {}',
        ],
        catalog,
      ),
    ).toBe(
      'export class CatalogService extends Service<CatalogService>()("catalog/CatalogService", Effect.succeed({})) {}',
    )
    const top = path.join(PACKAGE, "src/AppService.ts")
    expect(
      fixed(
        ['export class AppService extends Service<AppService>()("x", Effect.succeed({})) {}'],
        top,
      ),
    ).toBe(
      'export class AppService extends Service<AppService>()("app/AppService", Effect.succeed({})) {}',
    )
  })
})

// @vitest-environment node
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { build, parseSync } from "vite"
import { describe, expect, it } from "vitest"
import { serviceKey, serviceName, SKIP_LEADING_PATH } from "./key.ts"
import { serviceKeys } from "./serviceKeys.ts"
import { writeKeys, type KeysContext, type Written } from "./writeKeys.ts"

// The names a definition writes (`module/Service`) and the keys serviceKeys() writes in their
// place (the full path up to the module, the service's own name appended): both made from the path
// alone, walking up to the folder below `modules`, the module.

/** A definition's place in a package `app` at /work/app. */
const place = (file: string, className: string) => ({
  packageName: "app",
  packageFolder: "/work/app",
  file: `/work/app/${file}`,
  className,
  skipLeadingPath: SKIP_LEADING_PATH,
})

/** A definition's name and key, `name -> key`. */
const placed = (file: string, className: string): string =>
  `${serviceName(place(file, className))} -> ${serviceKey(place(file, className))}`

describe("a service's name and key", () => {
  it("are its module and class, and the path to its module and its class", () => {
    expect(placed("src/modules/Maker/modules/Board/Board.service.ts", "BoardService")).toBe(
      "Board/BoardService -> app/Maker/modules/Board/BoardService",
    )
    expect(placed("src/services/catalog/CatalogService.ts", "CatalogService")).toBe(
      "catalog/CatalogService -> app/catalog/CatalogService",
    )
    expect(placed("src/AppService.ts", "AppService")).toBe("app/AppService -> app/AppService")
  })

  it("leave the file's name out, and anything between the module and the file", () => {
    expect(placed("src/modules/Content/services/ContentService.ts", "PageContentService")).toBe(
      "Content/PageContentService -> app/Content/PageContentService",
    )
    expect(placed("src/modules/Board/services/deep/inner/Deep.ts", "DeepService")).toBe(
      "Board/DeepService -> app/Board/DeepService",
    )
    expect(placed("src/modules/compose/memoMap.test.tsx", "Clock")).toBe(
      "compose/Clock -> app/compose/Clock",
    )
  })

  it("take a module below the folders named, the first found, and none above the package", () => {
    expect(
      serviceName({
        ...place("src/features/cards/state/Deck.ts", "DeckService"),
        moduleFolders: ["features"],
      }),
    ).toBe("cards/DeckService")
    expect(
      serviceName({
        packageName: "app",
        packageFolder: "/modules/app",
        file: "/modules/app/src/Top.ts",
        className: "TopService",
      }),
    ).toBe("app/TopService")
  })
})

/** A context over `files` (package.json files by path), resolving `@react-runtime/core`'s own files. */
const contextOver = (files: Readonly<Record<string, string>>): KeysContext => ({
  parse: (code, lang) => parseSync(`module.${lang}`, code, { lang }).program,
  resolve: (source, importer) =>
    source.startsWith(".") ? path.posix.resolve(path.posix.dirname(importer), source) : undefined,
  readFile: (file) => {
    const text = files[file]
    if (text === undefined) throw new Error(`no ${file}`)
    return text
  },
  skipLeadingPath: SKIP_LEADING_PATH,
})

/** The app's package.json, and one naming nothing below it. */
const PACKAGES = {
  "/work/app/package.json": JSON.stringify({ name: "app" }),
  "/work/app/src/modules/package.json": JSON.stringify({ type: "module" }),
}

/** A module of the app at `file`, written. */
const written = async (
  code: string,
  file = "/work/app/src/modules/Board/services/BoardService.ts",
) => writeKeys(code, file, contextOver(PACKAGES))

/** The module `written` gave, failing when it gave none. */
const moduleOf = (outcome: Awaited<ReturnType<typeof writeKeys>>): Written => {
  if (outcome === undefined || "refused" in outcome)
    throw new Error(`no module written: ${JSON.stringify(outcome)}`)
  return outcome
}

/** Why `written` refused, failing when it did not. */
const refusalOf = (outcome: Awaited<ReturnType<typeof writeKeys>>): string => {
  if (outcome === undefined || !("refused" in outcome))
    throw new Error(`nothing refused: ${JSON.stringify(outcome)}`)
  return outcome.refused
}

/** The text `written` gave, failing when it gave none. */
const textOf = (outcome: Awaited<ReturnType<typeof writeKeys>>): string => moduleOf(outcome).code

describe(writeKeys, () => {
  it("writes a class's key in place of its name, the nearest package naming one", async () => {
    const code = [
      'import { Effect } from "effect"',
      'import { Service } from "@react-runtime/core"',
      "// … a comment of characters past one UTF-16 unit each 🧩 before the class",
      "export class BoardService extends Service<BoardService>()(",
      '  "Board/BoardService",',
      "  //",
      "  () => Effect.succeed({}),",
      ") {}",
    ].join("\n")
    const outcome = await written(code)
    expect(textOf(outcome)).toBe(code.replace('"Board/BoardService",', '"app/Board/BoardService",'))
    expect(moduleOf(outcome).map.sources).toStrictEqual([
      "/work/app/src/modules/Board/services/BoardService.ts",
    ])
  })

  it("writes abstract services' keys, through a namespace and an import resolving into the package", async () => {
    const code = [
      'import * as React from "@react-runtime/core"',
      'import { Service as Shared } from "../../../../../@react-runtime/core/src/modules/compose/Service.ts"',
      "interface Shape { readonly n: number }",
      'export abstract class Board extends React.Service<Board, Shape>()("app/Board") {}',
      'export class Clock extends Shared<Clock>()("app/Clock", Effect.succeed({ n: 1 })) {}',
    ].join("\n")
    const text = textOf(await written(code, "/work/app/src/board.ts"))
    expect(text).toContain('React.Service<Board, Shape>()("app/Board")')
    expect(text).toContain('Shared<Clock>()("app/Clock",')
  })

  it("leaves Effect's own service classes and other modules alone", async () => {
    await expect(
      written(
        'import { Context } from "effect"\nclass A extends Context.Service<A, {}>()("a/A") {}',
      ),
    ).resolves.toBeUndefined()
    await expect(
      written('import { Service } from "elsewhere"\nclass A extends Service<A>()("A", make) {}'),
    ).resolves.toBeUndefined()
  })

  it("refuses a name not its module and class, a bare class name, a full key and no name, at the name", async () => {
    const head = 'import { Service } from "@react-runtime/core"\n'
    await expect(
      written(`${head}class A extends Service<A>()("Board/B", make) {}`),
    ).resolves.toStrictEqual({
      refused:
        'A is defined with the name "Board/B": write "Board/A" (its module and class), which serviceKeys() turns into its key.',
      position: head.length + "class A extends Service<A>()(".length,
    })
    expect(refusalOf(await written(`${head}class A extends Service<A>()("A", make) {}`))).toMatch(
      'with the name "A": write "Board/A"',
    )
    expect(
      refusalOf(await written(`${head}class A extends Service<A>()("app/Board/A", make) {}`)),
    ).toMatch('with the name "app/Board/A"')
    expect(refusalOf(await written(`${head}class A extends Service<A>()(make) {}`))).toMatch(
      'A is defined without its name: write "Board/A"',
    )
  })
})

describe(serviceKeys, () => {
  it("writes the keys in a Vite build", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "service-keys-"))
    try {
      await mkdir(path.join(folder, "src", "modules", "board", "services"), { recursive: true })
      await writeFile(path.join(folder, "package.json"), JSON.stringify({ name: "built-app" }))
      await writeFile(
        path.join(folder, "src", "modules", "board", "services", "BoardService.ts"),
        [
          'import { Effect } from "effect"',
          'import { Service } from "@react-runtime/core"',
          'export class BoardService extends Service<BoardService>()("board/BoardService", () =>',
          "  Effect.succeed({}),",
          ") {}",
        ].join("\n"),
      )
      const output = await build({
        root: folder,
        logLevel: "silent",
        configFile: false,
        plugins: [serviceKeys()],
        build: {
          write: false,
          minify: false,
          lib: {
            entry: path.join(folder, "src", "modules", "board", "services", "BoardService.ts"),
            formats: ["es"],
          },
          rolldownOptions: { external: ["effect", "@react-runtime/core"] },
        },
      })
      const chunks = (Array.isArray(output) ? output : [output]).flatMap((one) =>
        "output" in one ? one.output : [],
      )
      const code = chunks.map((chunk) => ("code" in chunk ? chunk.code : "")).join("\n")
      expect(code).toContain('"built-app/board/BoardService"')
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })
})

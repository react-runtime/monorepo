// @vitest-environment node
import { rmSync } from "node:fs"
import path from "node:path"
import { ESLint } from "eslint"
import { parser } from "typescript-eslint"
import { afterAll, describe, expect, it } from "vitest"
import { hostFiles, written } from "#/test/hostFixture"
import { BRIDGED_RULES } from "./bridge.ts"
import { plugin } from "./rules/plugin.ts"

// The ESLint bridge on a server that cannot be reached, in a file of its own: a worker keeps the
// backend its first file named.

const folder = written("bridge-required-", hostFiles())
const NOWHERE = path.join(folder, "nothing-here.sock")

afterAll(() => {
  rmSync(folder, { recursive: true, force: true })
})

describe("the ESLint bridge on a server that cannot be reached", () => {
  it("fails each file with serverRequired, naming the server", async () => {
    const eslint = new ESLint({
      cwd: folder,
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ["**/*.ts"],
          languageOptions: { parser },
          plugins: { "react-runtime": plugin },
          rules: Object.fromEntries(
            BRIDGED_RULES.map((rule) => [`react-runtime/${rule}`, "error"]),
          ),
          settings: { "react-runtime": { server: NOWHERE, serverRequired: true } },
        },
      ],
    })
    const results = await eslint.lintFiles(["src"])
    const said = results
      .flatMap((result) =>
        result.messages.map(
          (message) => [path.relative(folder, result.filePath), message] as const,
        ),
      )
      .toSorted(([left], [right]) => left.localeCompare(right))
    expect(said.map(([file, message]) => [file, message.line])).toStrictEqual([
      ["src/factories.ts", 1],
      ["src/modules/board/a.ts", 1],
      ["src/modules/board/b.ts", 1],
    ])
    expect(said[0]?.[1].message).toContain(
      `TypeScript 7 could not judge this file: Error: the TypeScript 7 server at ${NOWHERE} could not be reached`,
    )
  }, 120_000)
})

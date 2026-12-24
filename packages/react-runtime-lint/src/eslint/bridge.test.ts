// @vitest-environment node
import { rmSync, symlinkSync, unlinkSync } from "node:fs"
import path from "node:path"
import { ESLint, type Linter } from "eslint"
import { parser } from "typescript-eslint"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { ATOM_RULES_FILES } from "#/test/atomRulesFixture"
import { hostFiles, PANEL, RULE, servicesFile, written } from "#/test/hostFixture"
import { providedAboveFiles } from "#/test/providedAboveFixture"
import { rootRuntimeFiles } from "#/test/rootRuntimeFixture"
import { unreadFiles } from "#/test/unreadFixture"
import { analyze } from "../host/analyze.ts"
import { BRIDGED_RULES } from "./bridge.ts"
import { plugin } from "./rules/plugin.ts"

// The ESLint bridge: the rules on TypeScript 7 answered through ESLint under their own names, the
// same findings as analyze() on the rules' fixtures, with ESLint's disable comments and severities
// applied, on the backend its settings name.

/** The package's folder: the typed projects read its sources, its node_modules linked. */
const PACKAGE = path.resolve(import.meta.dirname, "../..")

/** A fixture's project written to a folder of its own, a package of its own. */
const fixture = (
  prefix: string,
  files: Readonly<Record<string, string>>,
  { link = true }: { readonly link?: boolean } = {},
) => {
  const folder = written(prefix, { "package.json": JSON.stringify({ name: "fixture" }), ...files })
  const linked = path.join(folder, "node_modules")
  if (link) symlinkSync(path.join(PACKAGE, "node_modules"), linked, "dir")
  afterAll(() => {
    // The link first, so nothing follows it into the package's node_modules.
    if (link) unlinkSync(linked)
    rmSync(folder, { recursive: true, force: true })
  })
  return folder
}

/** ESLint over `folder` with every bridged rule on, as `severity`, under `settings`. */
const eslintIn = (
  folder: string,
  settings: Readonly<Record<string, unknown>> = {},
  severity: Linter.RuleSeverity = "error",
): ESLint =>
  new ESLint({
    cwd: folder,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.ts", "**/*.tsx"],
        // No type information: the bridge reads types on TypeScript 7.
        languageOptions: { parser },
        plugins: { "react-runtime": plugin },
        rules: Object.fromEntries(BRIDGED_RULES.map((rule) => [`react-runtime/${rule}`, severity])),
        settings,
      },
    ],
  })

/** A finding as [file, line from 1, column from 1, rule, message], in order. */
type Said = readonly [string, number, number, string, string]

const ordered = (said: ReadonlyArray<Said>): ReadonlyArray<Said> =>
  said.toSorted(
    (left, right) => left[0].localeCompare(right[0]) || left[1] - right[1] || left[2] - right[2],
  )

/** What ESLint reports in `folder`'s src/. */
const linted = async (
  folder: string,
  settings: Readonly<Record<string, unknown>> = {},
): Promise<ReadonlyArray<Said>> => {
  const results = await eslintIn(folder, settings).lintFiles(["src"])
  return ordered(
    results.flatMap((result) =>
      result.messages.map((message): Said => [
        path.relative(folder, result.filePath),
        message.line,
        message.column,
        message.ruleId ?? "",
        message.message,
      ]),
    ),
  )
}

/** What analyze() finds in `folder`'s src/, with no directives (ESLint has its own). */
const analyzed = async (folder: string): Promise<ReadonlyArray<Said>> => {
  const { findings } = await analyze({ cwd: folder, files: ["src"], directives: false })
  return ordered(
    findings.map((one): Said => [
      path.relative(folder, one.fileName),
      one.start.line + 1,
      one.start.character + 1,
      one.rule,
      one.message,
    ]),
  )
}

describe("the ESLint bridge", () => {
  const fixtures = [
    ["provided-above", fixture("bridge-provided-", providedAboveFiles(PACKAGE))],
    ["the root runtime", fixture("bridge-root-runtime-", rootRuntimeFiles(PACKAGE))],
    ["no-unread-declarations", fixture("bridge-unread-", unreadFiles(PACKAGE))],
    ["the atom rules", fixture("bridge-atoms-", ATOM_RULES_FILES, { link: false })],
  ] as const

  it.each(fixtures)(
    "reports the same findings as analyze() on %s' fixture",
    async (_, folder) => {
      const expected = await analyzed(folder)
      expect(expected.length).toBeGreaterThan(0)
      await expect(linted(folder)).resolves.toStrictEqual(expected)
    },
    180_000,
  )
})

describe("the ESLint bridge's own parts", () => {
  const folder = fixture("bridge-host-", hostFiles(), { link: false })

  beforeAll(async () => {
    // The worker's server started, and the project's program built, outside the tests' limits.
    await linted(folder)
  }, 120_000)

  it("leaves a finding to ESLint's disable comments, and to its severities", async () => {
    const comments = written("bridge-comments-", {
      ...hostFiles(),
      "src/modules/board/a.ts": servicesFile([`// eslint-disable-next-line ${RULE}`, PANEL]),
    })
    try {
      const said = await linted(comments)
      expect(said.map(([file, line, , rule]) => [file, line, rule])).toStrictEqual([
        ["src/modules/board/b.ts", 2, RULE],
      ])
      const [result] = await eslintIn(comments, {}, "warn").lintFiles(["src/modules/board/b.ts"])
      expect(result?.messages.map((message) => message.severity)).toStrictEqual([1])
    } finally {
      rmSync(comments, { recursive: true, force: true })
    }
  }, 120_000)

  it("refuses a connect that is no module, saying why, on the file", async () => {
    const said = await linted(folder, { "react-runtime": { connect: () => undefined } })
    // One report a file, by its first rule.
    expect(said.map(([file]) => file)).toStrictEqual([
      "src/factories.ts",
      "src/modules/board/a.ts",
      "src/modules/board/b.ts",
    ])
    expect(said[0]?.[4]).toContain("connect names a module")
  }, 120_000)
})

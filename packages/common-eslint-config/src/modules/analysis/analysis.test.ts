// The host on TypeScript 7: a
// rule set's findings named in full, the directives and the rules a package turns off for some
// files applied to them, the command line over a package's analyze.config.ts. A rule set of the
// test's own judges here (every `flagged()` call, by its text), as the directives and `off` are
// the host's whatever the rules.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, test } from "node:test"
import { API, type Project } from "@typescript/native/async"
import {
  DIRECTIVE,
  FILE_DIRECTIVE,
  judging,
  trees,
  UNUSED_DIRECTIVE,
  type Finding,
  type RuleFinding,
  type RuleSet,
} from "./index.ts"

/** The package's folder. */
const PACKAGE = path.resolve(import.meta.dirname, "../../..")

/** The workspace's TypeScript 7, Effect's build (the root postinstall's link). */
const TYPESCRIPT_7 = path.resolve(PACKAGE, "../../node_modules/.typescript7/tsc")

/** Every `flagged()` call in `fileName`'s text, a finding of rule `flag`. */
const flagsIn = async (project: Project, fileName: string): Promise<ReadonlyArray<RuleFinding>> => {
  const file = await project.program.getSourceFile(fileName)
  if (file === undefined) return []
  return [...file.text.matchAll(/flagged\(\)/gu)].map((found) => ({
    rule: "flag",
    fileName,
    start: file.getLineAndCharacterOfPosition(found.index),
    end: file.getLineAndCharacterOfPosition(found.index + found[0].length),
    message: "flagged",
  }))
}

/** The test's rule set: `test/flag`, on every `flagged()` call. */
const flagging: RuleSet = Object.freeze({
  name: "test",
  analysis: async (project: Project) => {
    const names = await project.program.getSourceFileNames()
    return {
      findingsIn: async (fileName: string) => flagsIn(project, fileName),
      findings: async (keep: (fileName: string) => boolean) => {
        const found = await Promise.all(
          names.filter(keep).map(async (name) => flagsIn(project, name)),
        )
        return found.flat()
      },
    }
  },
})

/** A typed project of `files` in a folder of its own, judged by the test's rule set. */
const fixture = (files: Readonly<Record<string, string>>) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "analysis-host-"))
  Object.entries({
    "tsconfig.json": JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
    ...files,
  }).forEach(([file, text]) => {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true })
    fs.writeFileSync(path.join(folder, file), text)
  })
  const api = new API({ cwd: folder, tsserverPath: TYPESCRIPT_7 })
  after(async () => {
    await api.close()
    fs.rmSync(folder, { recursive: true, force: true })
  })
  const tsconfig = path.join(folder, "tsconfig.json")
  /** The judging of the project as a new snapshot holds it. */
  const judged = async () => {
    const snapshot = await api.createSnapshot({ openProjects: [tsconfig], ensurePrograms: true })
    const project = snapshot.getConfiguredProject(tsconfig)
    assert.ok(project !== undefined, `${tsconfig} was not opened`)
    return judging(project, [flagging], { cwd: folder, trees: trees(), info: false })
  }
  /** Findings as [file, line from 1, rule, message], in order. */
  const said = (
    found: ReadonlyArray<Finding>,
  ): ReadonlyArray<readonly [string, number, string, string]> =>
    found
      .map((one): readonly [string, number, string, string] => [
        path.relative(folder, one.fileName),
        one.start.line + 1,
        one.rule,
        one.message,
      ])
      .toSorted(([file, line], [otherFile, otherLine]) =>
        file === otherFile ? line - otherLine : file.localeCompare(otherFile),
      )
  return { folder, judged, said }
}

const {
  folder: hostFolder,
  judged,
  said,
} = fixture({
  "package.json": JSON.stringify({
    name: "fixture",
    "workspace-analyze": { off: [{ files: ["src/off/**"], rules: ["test/flag"] }] },
  }),
  "src/next.ts": [
    `// ${DIRECTIVE} test/flag -- on purpose`,
    "// a line holding only a comment, passed over",
    "flagged()",
    "flagged()",
    `// ${DIRECTIVE} test/other`,
    "export const kept = 1",
  ].join("\n"),
  "src/whole.ts": [
    `// ${FILE_DIRECTIVE} test/flag -- the whole file`,
    "flagged()",
    "flagged()",
  ].join("\n"),
  "src/late.ts": ["flagged()", `// ${FILE_DIRECTIVE} test/flag`].join("\n"),
  "src/off/turned.ts": "flagged()",
})

test("names a rule set's findings in full, and applies the directives and what a package turns off", async () => {
  const judgingNow = await judged()
  const found = await judgingNow.findings((fileName) => fileName.includes(`${hostFolder}/src`))
  assert.deepEqual(said(found), [
    ["src/late.ts", 1, "test/flag", "flagged"],
    [
      "src/late.ts",
      2,
      UNUSED_DIRECTIVE,
      `${FILE_DIRECTIVE} comes before any code, where it silences the whole file: move it to the top.`,
    ],
    ["src/next.ts", 4, "test/flag", "flagged"],
    [
      "src/next.ts",
      5,
      UNUSED_DIRECTIVE,
      `Unused ${DIRECTIVE} directive (no problems were reported from 'test/other').`,
    ],
  ])
})

test("judges one file alike, as the editor asks", async () => {
  const judgingNow = await judged()
  assert.deepEqual(said(await judgingNow.findingsIn(path.join(hostFolder, "src/next.ts"))), [
    ["src/next.ts", 4, "test/flag", "flagged"],
    [
      "src/next.ts",
      5,
      UNUSED_DIRECTIVE,
      `Unused ${DIRECTIVE} directive (no problems were reported from 'test/other').`,
    ],
  ])
  assert.deepEqual(
    said(await judgingNow.findingsIn(path.join(hostFolder, "src/off/turned.ts"))),
    [],
  )
})

/**
 * A package inside the workspace, so the command finds the workspace's TypeScript 7 link above it,
 * outside node_modules, where Node strips no TypeScript (its analyze.config.ts is imported).
 */
const CLI_PACKAGE = path.join(PACKAGE, `.analysis-cli-test-${String(process.pid)}`)

/** workspace-analyze run in the test's package with `flags`. */
const analyzeIn = (flags: ReadonlyArray<string>) =>
  spawnSync(process.execPath, [path.join(PACKAGE, "bin/analyze.ts"), ...flags], {
    cwd: CLI_PACKAGE,
    encoding: "utf8",
    timeout: 120_000,
  })

after(() => {
  fs.rmSync(CLI_PACKAGE, { recursive: true, force: true })
})

test("workspace-analyze judges a package by its analyze.config.ts, as ESLint prints, 1 on a finding", () => {
  const files: Readonly<Record<string, string>> = {
    "package.json": JSON.stringify({ name: "fixture-cli", type: "module" }),
    "tsconfig.json": JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
    "analyze.config.ts": [
      "const flag = {",
      '  name: "test",',
      "  analysis: async (project: { program: { getSourceFile: (f: string) => Promise<any>; getSourceFileNames: () => Promise<string[]> } }) => {",
      "    const flagsIn = async (fileName: string) => {",
      "      const file = await project.program.getSourceFile(fileName)",
      "      return [...String(file?.text ?? '').matchAll(/flagged\\(\\)/gu)].map((found) => ({",
      '        rule: "flag", fileName, message: "flagged",',
      "        start: file.getLineAndCharacterOfPosition(found.index),",
      "        end: file.getLineAndCharacterOfPosition(found.index + found[0].length),",
      "      }))",
      "    }",
      "    return {",
      "      findingsIn: flagsIn,",
      "      findings: async (keep: (f: string) => boolean) => (await Promise.all((await project.program.getSourceFileNames()).filter(keep).map(flagsIn))).flat(),",
      "    }",
      "  },",
      "}",
      "export default [flag]",
    ].join("\n"),
    "src/index.ts": "flagged()\nexport const fine = 1\n",
  }
  Object.entries(files).forEach(([file, text]) => {
    fs.mkdirSync(path.dirname(path.join(CLI_PACKAGE, file)), { recursive: true })
    fs.writeFileSync(path.join(CLI_PACKAGE, file), text)
  })
  const flagged = analyzeIn([])
  assert.equal(flagged.stdout, "src/index.ts:1:1  error  flagged  test/flag\n", flagged.stderr)
  assert.equal(flagged.status, 1)
  fs.writeFileSync(path.join(CLI_PACKAGE, "src/index.ts"), "export const fine = 1\n")
  const clean = analyzeIn([])
  assert.equal(clean.stdout, "", clean.stderr)
  assert.equal(clean.status, 0)
})

test("workspace-analyze applies, writes and prunes the package's suppressions with ESLint's flags", () => {
  const source = path.join(CLI_PACKAGE, "src/index.ts")
  const suppressions = path.join(CLI_PACKAGE, "analyze-suppressions.json")
  const counted = () => fs.readFileSync(suppressions, "utf8")
  fs.writeFileSync(source, "flagged()\nflagged()\n")

  const suppressed = analyzeIn(["--suppress-all"])
  assert.equal(suppressed.stdout, "", suppressed.stderr)
  assert.equal(suppressed.status, 0)
  assert.deepEqual(JSON.parse(counted()), { "src/index.ts": { "test/flag": { count: 2 } } })
  assert.equal(analyzeIn([]).status, 0)

  // One more than counted: all three reported, as ESLint reports them.
  fs.writeFileSync(source, "flagged()\nflagged()\nflagged()\n")
  const over = analyzeIn([])
  assert.equal(over.stdout.split("\n").filter(Boolean).length, 3, over.stderr)
  assert.equal(over.status, 1)

  // One fewer: nothing reported, the entry unused, the run failed as ESLint fails it.
  fs.writeFileSync(source, "flagged()\n")
  const unused = analyzeIn([])
  assert.equal(unused.stdout, "")
  assert.match(unused.stderr, /--prune-suppressions/u)
  assert.equal(unused.status, 2)
  assert.equal(analyzeIn(["--pass-on-unpruned-suppressions"]).status, 0)

  const prunedRun = analyzeIn(["--prune-suppressions"])
  assert.equal(prunedRun.status, 0, prunedRun.stderr)
  assert.deepEqual(JSON.parse(counted()), { "src/index.ts": { "test/flag": { count: 1 } } })

  const refused = analyzeIn(["--suppress-all", "--prune-suppressions"])
  assert.match(refused.stderr, /cannot be used together/u)
  assert.equal(refused.status, 2)
})

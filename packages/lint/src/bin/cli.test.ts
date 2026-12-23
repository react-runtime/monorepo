// @vitest-environment node
import { spawnSync } from "node:child_process"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { hostFiles, PANEL, RULE, servicesFile, written } from "#/test/hostFixture"
import { DIRECTIVE, FILE_DIRECTIVE, UNUSED_DIRECTIVE } from "../host/directives.ts"
import { SUPPRESSIONS_FILE } from "../host/suppressions.ts"

// react-runtime-lint over a package: its output and exit code, the directives, the rules a package
// turns off for some files, and the bulk suppressions with ESLint's flags.

/** The command, run from its source. */
const BIN = path.join(import.meta.dirname, "react-runtime-lint.ts")

const folders: Array<string> = []

afterAll(() => {
  folders.forEach((folder) => {
    rmSync(folder, { recursive: true, force: true })
  })
})

/** A package of the host's fixture, `files` written over it: its folder. */
const fixture = (
  field: Readonly<Record<string, unknown>> = {},
  files: Readonly<Record<string, string>> = {},
): string => {
  const folder = written("cli-", { ...hostFiles(field), ...files })
  folders.push(folder)
  return folder
}

/** react-runtime-lint run in `folder` with `flags`. */
const lint = (
  folder: string,
  flags: ReadonlyArray<string> = [],
  env: Readonly<Record<string, string>> = {},
) =>
  spawnSync(process.execPath, [BIN, ...flags], {
    cwd: folder,
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, ...env },
  })

/** The findings printed, as `file line:column rule`. */
const printed = (stdout: string): ReadonlyArray<string> => {
  let file = ""
  return stdout.split("\n").flatMap((line) => {
    const found = /^ {2}(?<place>\d+:\d+)\s+error\s+.*\s{2}(?<rule>\S+)$/u.exec(line)
    if (found === null) {
      if (/^\S/u.test(line) && !line.startsWith("✖")) file = line
      return []
    }
    return [`${file} ${found.groups?.place ?? ""} ${found.groups?.rule ?? ""}`]
  })
}

describe("react-runtime-lint", () => {
  it("prints the findings as ESLint's stylish output, exit code 1 on one and 0 on none", () => {
    const folder = fixture()
    const flagged = lint(folder)
    expect(printed(flagged.stdout)).toStrictEqual([
      `src/modules/board/a.ts 2:14 ${RULE}`,
      `src/modules/board/b.ts 2:14 ${RULE}`,
    ])
    expect(flagged.stdout).toContain("✖ 2 problems (2 errors, 0 warnings)")
    expect(flagged.status).toBe(1)
    writeFileSync(path.join(folder, "src/modules/board/b.ts"), servicesFile([]))
    const clean = lint(folder)
    expect(clean.stdout, clean.stderr).toBe("")
    expect(clean.status).toBe(0)
  }, 120_000)

  it("lints the files and folders given, from the current folder", () => {
    const folder = fixture()
    const one = lint(folder, ["src/modules/board/b.ts"])
    expect(printed(one.stdout)).toStrictEqual([`src/modules/board/b.ts 2:14 ${RULE}`])
    const both = lint(path.join(folder, "src"), ["modules"])
    expect(printed(both.stdout)).toStrictEqual([
      `modules/board/a.ts 2:14 ${RULE}`,
      `modules/board/b.ts 2:14 ${RULE}`,
    ])
  }, 120_000)

  it("applies the directives, and reports one silencing nothing", () => {
    const folder = fixture(
      {},
      {
        "src/modules/board/a.ts": servicesFile([
          `// ${DIRECTIVE} ${RULE} -- on purpose`,
          "// a line holding only a comment, passed over",
          PANEL,
        ]),
        "src/modules/board/b.ts": [
          `// ${FILE_DIRECTIVE} ${RULE}, react-runtime/provided-above -- the whole file`,
          servicesFile([PANEL]),
        ].join("\n"),
      },
    )
    const run = lint(folder)
    expect(printed(run.stdout)).toStrictEqual([`src/modules/board/b.ts 1:1 ${UNUSED_DIRECTIVE}`])
    expect(run.stdout).toContain(
      `Unused ${FILE_DIRECTIVE} directive (no problems were reported from 'react-runtime/provided-above').`,
    )
    expect(run.status).toBe(1)
  }, 120_000)

  it("turns rules off for the files the package's field names", () => {
    const folder = fixture({ off: [{ files: ["src/**/b.{ts,tsx}"], rules: [RULE] }] })
    expect(printed(lint(folder).stdout)).toStrictEqual([`src/modules/board/a.ts 2:14 ${RULE}`])
  }, 120_000)

  it("applies, writes and prunes the package's suppressions with ESLint's flags", () => {
    const folder = fixture()
    const suppressions = path.join(folder, SUPPRESSIONS_FILE)
    const counted = (): unknown => JSON.parse(readFileSync(suppressions, "utf8"))
    const b = path.join(folder, "src/modules/board/b.ts")

    const suppressed = lint(folder, ["--suppress-all"])
    expect(suppressed.stdout, suppressed.stderr).toBe("")
    expect(suppressed.status).toBe(0)
    expect(counted()).toStrictEqual({
      "src/modules/board/a.ts": { [RULE]: { count: 1 } },
      "src/modules/board/b.ts": { [RULE]: { count: 1 } },
    })
    expect(lint(folder).status).toBe(0)

    // One more than counted in b.ts: both of its reported, as ESLint reports them.
    writeFileSync(b, servicesFile([PANEL, PANEL]))
    const over = lint(folder)
    expect(printed(over.stdout)).toStrictEqual([
      `src/modules/board/b.ts 2:14 ${RULE}`,
      `src/modules/board/b.ts 3:14 ${RULE}`,
    ])
    expect(over.status).toBe(1)

    // None in b.ts: its entry unused, the run failed as ESLint fails it.
    writeFileSync(b, servicesFile([]))
    writeFileSync(path.join(folder, "src/modules/board/c.ts"), servicesFile([PANEL]))
    const unused = lint(folder)
    expect(printed(unused.stdout)).toStrictEqual([`src/modules/board/c.ts 2:14 ${RULE}`])
    expect(unused.stderr).toMatch(/--prune-suppressions/u)
    expect(unused.status).toBe(2)
    expect(lint(folder, ["--pass-on-unpruned-suppressions"]).status).toBe(1)

    const pruned = lint(folder, ["--prune-suppressions"])
    expect(pruned.status, pruned.stderr).toBe(1)
    expect(counted()).toStrictEqual({ "src/modules/board/a.ts": { [RULE]: { count: 1 } } })

    const ruled = lint(folder, ["--suppress-rule", RULE])
    expect(ruled.status, ruled.stderr).toBe(0)

    const refused = lint(folder, ["--suppress-all", "--prune-suppressions"])
    expect(refused.stderr).toMatch(/cannot be used together/u)
    expect(refused.status).toBe(2)
  }, 240_000)

  it("falls back to a fresh server from an unreachable one, unless --server-required", () => {
    const folder = fixture()
    const nowhere = path.join(folder, "nothing-here.sock")
    const fallen = lint(folder, [], { REACT_RUNTIME_LINT_SERVER: nowhere })
    expect(printed(fallen.stdout)).toHaveLength(2)
    expect(fallen.stderr.trim().split("\n")).toHaveLength(1)
    expect(fallen.stderr).toContain(`the TypeScript 7 server at ${nowhere} could not be reached`)
    expect(fallen.status).toBe(1)
    const required = lint(folder, ["--server", nowhere, "--server-required"])
    expect(required.stdout).toBe("")
    expect(required.stderr).toContain("could not be reached")
    expect(required.status).toBe(2)
  }, 120_000)
})

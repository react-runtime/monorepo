// The host's bulk suppressions, held to
// ESLint 10.15's SuppressionsService: a file's findings of a rule suppressed while no more than its
// count and all reported past it, unused entries counted as ESLint counts them, the file written
// and pruned as ESLint writes and prunes it (in Prettier's format).
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, describe, test } from "node:test"
import { UNUSED_DIRECTIVE } from "./directives.ts"
import type { Finding } from "./finding.ts"
import {
  applied,
  pruned,
  suppressing,
  suppressionsOf,
  SUPPRESSIONS_FILE,
  written,
} from "./suppressions.ts"

/** The package's folder of the tests' findings. */
const CWD = "/package"

/** A finding of `rule` in `file` (from CWD), on `line`. */
const finding = (file: string, rule: string, line = 0, severity?: "information"): Finding => ({
  rule,
  fileName: `${CWD}/${file}`,
  start: { line, character: 0 },
  end: { line, character: 1 },
  message: rule,
  ...(severity !== undefined && { severity }),
})

/** Findings as `file rule line`, for comparing. */
const lines = (found: ReadonlyArray<Finding>): ReadonlyArray<string> =>
  found.map((one) => `${one.fileName.slice(CWD.length + 1)} ${one.rule} ${String(one.start.line)}`)

describe("applied", () => {
  const found = [
    finding("a.ts", "set/x", 1),
    finding("a.ts", "set/x", 2),
    finding("a.ts", "set/y", 3),
    finding("b.ts", "set/x", 1),
  ]

  test("suppresses a file's findings of a rule while they are no more than its count", () => {
    const { reported, unused } = applied(
      { "a.ts": { "set/x": { count: 2 } }, "b.ts": { "set/x": { count: 3 } } },
      CWD,
      ["/package/a.ts", "/package/b.ts"],
      found,
    )
    assert.deepEqual(lines(reported), ["a.ts set/y 3"])
    // b.ts counts one more than it has: unused by that one.
    assert.deepEqual(unused, { "b.ts": { "set/x": { count: 2 } } })
  })

  test("reports all of them once there are more than its count", () => {
    const { reported, unused } = applied(
      { "a.ts": { "set/x": { count: 1 } } },
      CWD,
      ["/package/a.ts", "/package/b.ts"],
      found,
    )
    assert.deepEqual(lines(reported), [
      "a.ts set/x 1",
      "a.ts set/x 2",
      "a.ts set/y 3",
      "b.ts set/x 1",
    ])
    assert.deepEqual(unused, {})
  })

  test("counts an entry whose rule found nothing in a judged file unused, whole", () => {
    const { unused } = applied(
      {
        "a.ts": { "set/z": { count: 4 } },
        "c.ts": { "set/x": { count: 1 } },
        "gone.ts": { "set/x": { count: 1 } },
      },
      CWD,
      ["/package/a.ts", "/package/c.ts"],
      found,
    )
    // gone.ts was not judged: ESLint's apply leaves it to the prune, as here.
    assert.deepEqual(unused, {
      "a.ts": { "set/z": { count: 4 } },
      "c.ts": { "set/x": { count: 1 } },
    })
  })

  test("never suppresses information or the host's reports on directives", () => {
    const { reported } = applied(
      { "a.ts": { "set/info": { count: 5 }, [UNUSED_DIRECTIVE]: { count: 5 } } },
      CWD,
      ["/package/a.ts"],
      [finding("a.ts", "set/info", 1, "information"), finding("a.ts", UNUSED_DIRECTIVE, 2)],
    )
    assert.deepEqual(lines(reported), ["a.ts set/info 1", `a.ts ${UNUSED_DIRECTIVE} 2`])
  })
})

describe("suppressing", () => {
  const found = [
    finding("b.ts", "set/y", 1),
    finding("a.ts", "set/x", 1),
    finding("a.ts", "set/x", 2),
    finding("a.ts", "set/y", 3),
    finding("a.ts", "set/info", 4, "information"),
  ]

  test("counts every rule's findings in, replacing a file's count for a rule, keeping the rest", () => {
    const made = suppressing(
      {
        "a.ts": { "set/x": { count: 9 }, "set/w": { count: 1 } },
        "z.ts": { "set/x": { count: 1 } },
      },
      CWD,
      found,
    )
    assert.deepEqual(made, {
      "a.ts": { "set/w": { count: 1 }, "set/x": { count: 2 }, "set/y": { count: 1 } },
      "b.ts": { "set/y": { count: 1 } },
      "z.ts": { "set/x": { count: 1 } },
    })
    // Files and rules in order of their names, as ESLint writes them.
    assert.deepEqual(Object.keys(made), ["a.ts", "b.ts", "z.ts"])
    assert.deepEqual(Object.keys(made["a.ts"]), ["set/w", "set/x", "set/y"])
  })

  test("counts in only the rules named (--suppress-rule)", () => {
    assert.deepEqual(suppressing({}, CWD, found, new Set(["set/y"])), {
      "a.ts": { "set/y": { count: 1 } },
      "b.ts": { "set/y": { count: 1 } },
    })
  })
})

describe("the file", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "analysis-suppressions-"))
  after(() => {
    fs.rmSync(folder, { recursive: true, force: true })
  })

  test("prunes what is unused, and files no longer on disk", () => {
    fs.writeFileSync(path.join(folder, "kept.ts"), "")
    const left = pruned(
      {
        "kept.ts": { "set/x": { count: 3 }, "set/y": { count: 1 } },
        "gone.ts": { "set/x": { count: 1 } },
      },
      { "kept.ts": { "set/x": { count: 1 }, "set/y": { count: 1 } } },
      folder,
    )
    assert.deepEqual(left, { "kept.ts": { "set/x": { count: 2 } } })
  })

  test("is written in Prettier's format of ESLint's, read back, and {} with nothing left", () => {
    written(folder, { "b.ts": { "set/x": { count: 1 } }, "a.ts": { "set/y": { count: 2 } } })
    assert.equal(
      fs.readFileSync(path.join(folder, SUPPRESSIONS_FILE), "utf8"),
      [
        "{",
        '  "a.ts": {',
        '    "set/y": {',
        '      "count": 2',
        "    }",
        "  },",
        '  "b.ts": {',
        '    "set/x": {',
        '      "count": 1',
        "    }",
        "  }",
        "}",
        "",
      ].join("\n"),
    )
    assert.deepEqual(suppressionsOf(folder), {
      "a.ts": { "set/y": { count: 2 } },
      "b.ts": { "set/x": { count: 1 } },
    })
    written(folder, {})
    assert.equal(fs.readFileSync(path.join(folder, SUPPRESSIONS_FILE), "utf8"), "{}\n")
  })

  test("refuses a file that is no count by file and rule, naming it", () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "analysis-suppressions-bad-"))
    fs.writeFileSync(path.join(other, SUPPRESSIONS_FILE), '{ "a.ts": { "set/x": 1 } }')
    assert.throws(() => suppressionsOf(other), /analyze-suppressions\.json: not a count/u)
    fs.rmSync(other, { recursive: true, force: true })
  })
})

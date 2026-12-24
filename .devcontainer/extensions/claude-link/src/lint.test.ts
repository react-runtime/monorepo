import assert from "node:assert/strict"
import path from "node:path"
import { test } from "node:test"
import { answerOf, configOf, OXLINT_CONFIG_FILES, oxlintMessages } from "./lint.ts"

/** A file system holding `files` alone. */
const holding =
  (...files: ReadonlyArray<string>) =>
  (file: string): boolean =>
    files.includes(file)

test("a file's ESLint config is the nearest above it, as ESLint looks it up", () => {
  const root = path.join(path.sep, "work")
  const web = path.join(root, "packages", "web")
  const exists = holding(path.join(root, "eslint.config.js"), path.join(web, "eslint.config.ts"))
  assert.equal(
    configOf(path.join(web, "src", "modules"), exists),
    path.join(web, "eslint.config.ts"),
  )
  assert.equal(
    configOf(path.join(root, "packages", "other"), exists),
    path.join(root, "eslint.config.js"),
  )
  assert.equal(configOf(path.join(root, "packages"), holding()), undefined)
})

test("a folder holding two configs is linted by the one ESLint takes first", () => {
  const folder = path.join(path.sep, "work")
  assert.equal(
    configOf(
      folder,
      holding(path.join(folder, "eslint.config.ts"), path.join(folder, "eslint.config.mjs")),
    ),
    path.join(folder, "eslint.config.mjs"),
  )
})

test("the worker's answers are read without trusting them", () => {
  assert.deepEqual(answerOf({ id: 1, kind: "skipped" }), { id: 1, kind: "skipped" })
  assert.deepEqual(answerOf({ id: 2, kind: "failed", error: "no eslint" }), {
    id: 2,
    kind: "failed",
    error: "no eslint",
  })
  assert.deepEqual(
    answerOf({
      id: 3,
      kind: "linted",
      messages: [
        { source: "eslint", ruleId: "r", severity: 2, message: "m", line: 1, column: 1 },
        { ruleId: "r", severity: 2, message: "no source", line: 1, column: 1 },
        { message: "not one" },
      ],
    }),
    {
      id: 3,
      kind: "linted",
      messages: [{ source: "eslint", ruleId: "r", severity: 2, message: "m", line: 1, column: 1 }],
    },
  )
  assert.equal(answerOf({ kind: "linted" }), undefined)
  assert.equal(answerOf("linted"), undefined)
})

test("a file's Oxlint config is its package's, the root's .mts one never", () => {
  const root = path.join(path.sep, "work")
  const client = path.join(root, "packages", "client")
  const exists = holding(
    path.join(root, "oxlint.config.mts"),
    path.join(client, "oxlint.config.ts"),
  )
  assert.equal(
    configOf(path.join(client, "src"), exists, OXLINT_CONFIG_FILES),
    path.join(client, "oxlint.config.ts"),
  )
  assert.equal(configOf(path.join(root, "scripts"), exists, OXLINT_CONFIG_FILES), undefined)
})

test("Oxlint's report is read as messages: its first label's span, by UTF-8 offset", () => {
  // As Oxlint 1.99 reported it, `await` on line 2, with an é before it.
  const text = "// é\nconst value = await 1\n"
  const offset = Buffer.byteLength("// é\nconst value = ", "utf8")
  assert.deepEqual(
    oxlintMessages(
      {
        diagnostics: [
          {
            message: "Unexpected `await` on a non-Promise value",
            code: "unicorn(no-unnecessary-await)",
            severity: "error",
            labels: [{ span: { offset, length: 5, line: 2, column: 15 } }],
          },
          {
            message: "Unused oxlint-disable directive (no problems were reported).",
            severity: "warning",
            labels: [{ span: { offset: 0, length: 3 } }],
          },
          { message: "no label" },
        ],
      },
      text,
    ),
    [
      {
        source: "oxlint",
        ruleId: "unicorn(no-unnecessary-await)",
        severity: 2,
        message: "Unexpected `await` on a non-Promise value",
        line: 2,
        column: 15,
        endLine: 2,
        endColumn: 20,
      },
      {
        source: "oxlint",
        ruleId: null,
        severity: 1,
        message: "Unused oxlint-disable directive (no problems were reported).",
        line: 1,
        column: 1,
        endLine: 1,
        endColumn: 4,
      },
    ],
  )
  assert.deepEqual(oxlintMessages("not a report", text), [])
})

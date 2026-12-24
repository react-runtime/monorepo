import assert from "node:assert/strict"
import { test } from "node:test"

import { applyEdits, changedLines, findColumn, lineList } from "./text.ts"

test("an identifier matches only as a whole word", () => {
  const line = "cells = cell + cell_weights(cell)"
  assert.deepEqual(findColumn(line, "cell"), { column: 8, count: 2 })
  assert.deepEqual(findColumn(line, "cell", 2), { column: 28, count: 2 })
  assert.deepEqual(findColumn(line, "cell", 3), { column: -1, count: 2 })
  assert.deepEqual(findColumn("const $x = x$", "x"), { column: -1, count: 0 })
})

test("other text matches anywhere", () => {
  assert.deepEqual(findColumn("total = a + b + (a + b)", "a + b", 2), { column: 17, count: 2 })
  assert.deepEqual(findColumn("x.y.z", ".y"), { column: 1, count: 1 })
})

test("edits land in any order and may not overlap", () => {
  const text = "alpha beta alpha"
  const edits = [
    { start: 11, end: 16, newText: "gamma" },
    { start: 0, end: 5, newText: "gamma" },
  ]
  assert.equal(applyEdits(text, edits), "gamma beta gamma")
  assert.equal(applyEdits("ab", [{ start: 1, end: 1, newText: "-" }]), "a-b")
  assert.throws(
    () =>
      applyEdits(text, [
        { start: 0, end: 5, newText: "" },
        { start: 3, end: 8, newText: "" },
      ]),
    /overlapping/u,
  )
})

test("changed lines are numbered as they read after the edits", () => {
  // a rename on lines 1 and 3
  const renamed = "def f():\n    pass\nf()\n"
  assert.deepEqual(
    changedLines(renamed, [
      { start: 4, end: 5, newText: "g" },
      { start: 18, end: 19, newText: "g" },
    ]),
    [
      { line: 1, text: "def g():" },
      { line: 3, text: "g()" },
    ],
  )
  // an extraction: a line inserted above, the expression replaced below it
  const text = "a\nx = f(2) + z\n"
  const at = text.indexOf("f(2) + z")
  assert.deepEqual(
    changedLines(text, [
      { start: 2, end: 2, newText: "const n = f(2) + z\n" },
      { start: at, end: at + 8, newText: "n" },
    ]),
    [
      { line: 2, text: "const n = f(2) + z" },
      { line: 3, text: "x = n" },
    ],
  )
  // a deletion marks the line it leaves
  assert.deepEqual(changedLines("one\ntwo\n", [{ start: 3, end: 7, newText: "" }]), [
    { line: 1, text: "one" },
  ])
})

test("line lists join runs", () => {
  assert.equal(lineList([40, 3, 10, 11, 12, 3]), "3, 10-12, 40")
  assert.equal(lineList([7]), "7")
})

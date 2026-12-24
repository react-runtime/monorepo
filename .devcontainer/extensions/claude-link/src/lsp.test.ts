// lsp.ts: VS Code's answers copied into the protocol's shapes, on plain stand-ins for VS Code's
// objects (a Uri is anything written as a string).
import assert from "node:assert/strict"
import { test } from "node:test"

import {
  callHierarchyItem,
  diagnostic,
  editorDiagnostic,
  lintDiagnostic,
  documentSymbols,
  hover,
  keyOf,
  location,
  rulesErrors,
  symbolInformation,
} from "./lsp.ts"

const uri = (text: string): { readonly toString: () => string } => ({ toString: () => text })
const at = (line: number, from: number, to: number) => ({
  start: { line, character: from },
  end: { line, character: to },
})

test("a Location is copied, and a LocationLink becomes the Location of its name", () => {
  assert.deepEqual(location({ uri: uri("file:///a.ts"), range: at(1, 2, 3) }), {
    uri: "file:///a.ts",
    range: at(1, 2, 3),
  })
  assert.deepEqual(
    location({
      targetUri: uri("file:///b.ts"),
      targetRange: at(0, 0, 40),
      targetSelectionRange: at(0, 9, 12),
    }),
    { uri: "file:///b.ts", range: at(0, 9, 12) },
  )
  assert.deepEqual(location({ targetUri: uri("file:///b.ts"), targetRange: at(4, 0, 1) }), {
    uri: "file:///b.ts",
    range: at(4, 0, 1),
  })
})

test("every provider's hover is one Markdown hover, code fenced in its language, the first range", () => {
  assert.deepEqual(
    hover([
      { contents: [{ value: "```typescript\nconst a: number\n```" }], range: at(2, 6, 7) },
      { contents: ["", { language: "ts", value: "type B = 1" }] },
    ]),
    {
      contents: {
        kind: "markdown",
        value: "```typescript\nconst a: number\n```\n\n---\n\n```ts\ntype B = 1\n```",
      },
      range: at(2, 6, 7),
    },
  )
  assert.equal(hover([]), null)
  assert.equal(hover([{ contents: [" "] }]), null)
})

test("a document's symbols stay a tree when VS Code answered one, kinds counted from 1", () => {
  const tree = {
    name: "Board",
    detail: "",
    kind: 4,
    range: at(0, 0, 9),
    selectionRange: at(0, 6, 11),
    // VS Code answers both shapes at once: the place is left out of the tree.
    location: { uri: uri("file:///a.ts"), range: at(0, 0, 9) },
    children: [
      {
        name: "size",
        kind: 6,
        tags: [1],
        range: at(1, 2, 8),
        selectionRange: at(1, 2, 6),
        children: [],
      },
    ],
  }
  assert.deepEqual(documentSymbols([tree]), [
    {
      name: "Board",
      kind: 5,
      range: at(0, 0, 9),
      selectionRange: at(0, 6, 11),
      children: [
        {
          name: "size",
          kind: 7,
          tags: [1],
          range: at(1, 2, 8),
          selectionRange: at(1, 2, 6),
          children: [],
        },
      ],
    },
  ])
  assert.deepEqual(
    documentSymbols([
      {
        name: "f",
        kind: 11,
        containerName: "m",
        location: { uri: uri("file:///a.ts"), range: at(3, 0, 1) },
      },
    ]),
    [
      {
        name: "f",
        kind: 12,
        location: { uri: "file:///a.ts", range: at(3, 0, 1) },
        containerName: "m",
      },
    ],
  )
})

test("a workspace symbol is the protocol's SymbolInformation", () => {
  assert.deepEqual(
    symbolInformation({
      name: "relay",
      kind: 11,
      containerName: "",
      location: { uri: uri("file:///r.ts"), range: at(9, 13, 18) },
    }),
    { name: "relay", kind: 12, location: { uri: "file:///r.ts", range: at(9, 13, 18) } },
  )
})

test("a call hierarchy item carries the key this window keeps it by, and gives it back", () => {
  const item = callHierarchyItem(
    {
      name: "answer",
      kind: 11,
      detail: "link.ts",
      uri: uri("file:///l.ts"),
      range: at(5, 0, 30),
      selectionRange: at(5, 8, 14),
    },
    "7",
  )
  assert.deepEqual(item, {
    name: "answer",
    kind: 12,
    detail: "link.ts",
    uri: "file:///l.ts",
    range: at(5, 0, 30),
    selectionRange: at(5, 8, 14),
    data: { link: "7" },
  })
  assert.equal(keyOf(item), "7")
  assert.equal(keyOf({ data: { other: 1 } }), undefined)
  assert.equal(keyOf(undefined), undefined)
})

test("the rules' errors are taken from eslint-link's findings, in the relay's shape", () => {
  assert.deepEqual(
    rulesErrors([
      {
        rule: "react-runtime/provided-above",
        message: "x",
        severity: "error",
        start: { line: 3, character: 2 },
        end: { line: 3, character: 9 },
      },
      {
        rule: "react-runtime/atom-service-chain-info",
        message: "info",
        severity: "information",
        start: { line: 4, character: 0 },
        end: { line: 4, character: 1 },
      },
    ]),
    [
      {
        range: at(3, 2, 9),
        severity: 1,
        source: "react-runtime",
        code: "provided-above",
        message: "x",
      },
    ],
  )
})

test("an API diagnostic is the protocol's: its category as severity, its tags", () => {
  assert.deepEqual(
    diagnostic(
      {
        startPosition: { line: 1, character: 13 },
        endPosition: { line: 1, character: 17 },
        category: 1,
        code: 2322,
      },
      "Type 'string' is not assignable to type 'number'.",
    ),
    {
      range: at(1, 13, 17),
      severity: 1,
      code: 2322,
      source: "ts",
      message: "Type 'string' is not assignable to type 'number'.",
    },
  )
  assert.deepEqual(
    diagnostic(
      {
        startPosition: { line: 0, character: 6 },
        endPosition: { line: 0, character: 7 },
        category: 2,
        code: 6133,
        reportsUnnecessary: true,
      },
      "'a' is declared but its value is never read.",
    ),
    {
      range: at(0, 6, 7),
      severity: 4,
      code: 6133,
      source: "ts",
      message: "'a' is declared but its value is never read.",
      tags: [1],
    },
  )
  assert.deepEqual(diagnostic({ category: 0, code: 377_013 }, "w"), {
    range: at(0, 0, 0),
    severity: 2,
    code: 377_013,
    source: "ts",
    message: "w",
  })
})

test("a diagnostic VS Code holds is the protocol's: its severity from 1, its code's value", () => {
  assert.deepEqual(
    editorDiagnostic({
      range: at(111, 2, 14),
      message: 'Cannot query field "setup" on type "Query".',
      severity: 0,
      source: "GraphQL: Validation",
    }),
    {
      range: at(111, 2, 14),
      severity: 1,
      source: "GraphQL: Validation",
      message: 'Cannot query field "setup" on type "Query".',
    },
  )
  assert.deepEqual(
    editorDiagnostic({
      range: at(0, 6, 7),
      message: "unused",
      severity: 3,
      code: { value: "no-unused" },
      tags: [1],
    }),
    { range: at(0, 6, 7), severity: 4, code: "no-unused", message: "unused", tags: [1] },
  )
})

test("one of ESLint's messages is the protocol's: 0-based, an error for 2, its rule as the code", () => {
  assert.deepEqual(
    lintDiagnostic({
      source: "eslint",
      ruleId: "css/no-invalid-properties",
      severity: 2,
      message: "Unknown property 'colr' found",
      line: 2,
      column: 3,
      endLine: 2,
      endColumn: 7,
    }),
    {
      range: at(1, 2, 6),
      severity: 1,
      code: "css/no-invalid-properties",
      source: "eslint",
      message: "Unknown property 'colr' found",
    },
  )
  // A parse error: no rule, no end.
  assert.deepEqual(
    lintDiagnostic({
      source: "eslint",
      ruleId: null,
      severity: 1,
      message: "Parsing error",
      line: 3,
      column: 1,
    }),
    { range: at(2, 0, 0), severity: 2, source: "eslint", message: "Parsing error" },
  )
  // Oxlint's, under its own name.
  assert.deepEqual(
    lintDiagnostic({
      source: "oxlint",
      ruleId: "typescript(await-thenable)",
      severity: 2,
      message: "Unexpected `await` of a non-Promise value.",
      line: 2,
      column: 17,
      endLine: 2,
      endColumn: 22,
    }),
    {
      range: at(1, 16, 21),
      severity: 1,
      code: "typescript(await-thenable)",
      source: "oxlint",
      message: "Unexpected `await` of a non-Promise value.",
    },
  )
})

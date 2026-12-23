// @vitest-environment node
import { Linter } from "eslint"
import { parser } from "typescript-eslint"
import { describe, expect, it } from "vitest"
import { composition } from "./plugin.ts"

/** What every case declares, so the files parse and name what they call. */
const DECLARATIONS = [
  "declare const pipe: (...functions: Array<unknown>) => unknown",
  "declare const Function: { pipe: (...functions: Array<unknown>) => unknown }",
  "declare const withComponentProviders: (...parts: Array<unknown>) => (component: unknown) => unknown",
  "declare const withRootProviders: (...parts: Array<unknown>) => (component: unknown) => unknown",
  "declare const withModuleProviders: (...parts: Array<unknown>) => (component: unknown) => unknown",
  "declare const withPage: (...parts: Array<unknown>) => (component: unknown) => unknown",
  "declare const withOffTreeComponent: (...parts: Array<unknown>) => (component: unknown) => unknown",
  "declare const standalone: () => (component: unknown) => unknown",
  "declare const memo: (component: unknown) => unknown",
  "declare const withProps: () => (component: unknown) => unknown",
  "declare const observer: (component: unknown) => unknown",
  "declare const View: unknown",
  "declare const A: unknown",
  "declare const B: unknown",
]

/** The composition order's findings in `lines`, linted under `config`, by line. */
const findings = (lines: ReadonlyArray<string>, config = composition()): ReadonlyArray<number> => {
  const linter = new Linter()
  return linter
    .verify(
      [...DECLARATIONS, ...lines].join("\n"),
      [
        { files: ["**/*.ts"], languageOptions: { parser } },
        { ...config, files: ["**/*.ts"] },
      ],
      "case.ts",
    )
    .filter((message) => message.ruleId === "react-runtime/composition-order")
    .map((message) => message.line - DECLARATIONS.length)
}

describe(composition, () => {
  it("allows other higher-order components before the steps, and none at all", () => {
    expect(
      findings([
        "export const before = pipe(View, observer, (c: unknown) => memo(c), withComponentProviders(A), withComponentProviders(B))",
        "export const plain = pipe(View, observer, memo)",
        "export const alone = pipe(View, withComponentProviders(A))",
        "const withB = withComponentProviders(B)",
        "export const named = pipe(View, memo, withB)",
      ]),
    ).toStrictEqual([])
  })

  it("refuses one between the steps or after them, through members and named steps", () => {
    expect(
      findings([
        "export const between = pipe(View, withComponentProviders(A), memo, withComponentProviders(B))",
        "export const after = pipe(View, withComponentProviders(A), withComponentProviders(B), (c: unknown) => memo(c))",
        "export const member = Function.pipe(View, withComponentProviders(B), observer)",
        "export const method = { pipe }.pipe(withComponentProviders(A), observer, withComponentProviders(B))",
        "const withA = withComponentProviders(A)",
        "export const named = pipe(View, withA, memo)",
      ]),
    ).toStrictEqual([1, 2, 3, 4, 6])
  })

  it("takes withComponentProviders for a step, any number of them, as with what a component provides", () => {
    expect(
      findings([
        "export const together = pipe(View, observer, withComponentProviders(A), withComponentProviders())",
        "export const alone = pipe(View, withProps(), withComponentProviders(A, B))",
        "export const between = pipe(View, withComponentProviders(A), memo, withComponentProviders(B))",
        "export const after = pipe(View, withComponentProviders(A), observer)",
        "export const declared = pipe(View, withComponentProviders(A), withProps())",
      ]),
    ).toStrictEqual([3, 4, 5])
  })

  it("takes withRootProviders for a step too", () => {
    expect(
      findings([
        "export const together = pipe(View, observer, withRootProviders(A), withComponentProviders(B))",
        "export const between = pipe(View, withRootProviders(A), memo, withComponentProviders(B))",
        "export const after = pipe(View, withRootProviders([A, B]), observer)",
      ]),
    ).toStrictEqual([2, 3])
  })

  it("takes withOffTreeComponent for a step, and standalone to close a story's pipe", () => {
    expect(
      findings([
        "export const declared = pipe(View, withModuleProviders(A), withComponentProviders(B))",
        "export const story = pipe(View, withRootProviders(A), withOffTreeComponent(B, {}), standalone())",
        "export const between = pipe(View, withModuleProviders(A), memo, withComponentProviders(B))",
        "export const notLast = pipe(View, withModuleProviders(A), standalone(), withComponentProviders(B))",
        "export const closed = pipe(View, standalone())",
      ]),
    ).toStrictEqual([3, 4])
  })

  it("keeps withProps right before the first step", () => {
    expect(
      findings([
        "export const right = pipe(View, observer, withProps(), withComponentProviders(A), withComponentProviders(B))",
        "export const alone = pipe(View, withProps())",
        "export const after = pipe(View, withComponentProviders(A), withProps())",
        "export const between = pipe(View, withProps(), memo, withComponentProviders(A))",
        "export const last = pipe(View, withProps(), observer)",
      ]),
    ).toStrictEqual([3, 4, 5])
  })

  it("refuses withOffTreeComponent in a pipe no standalone() closes, a story split across two pipes taken", () => {
    expect(
      findings([
        "export const story = pipe(View, withOffTreeComponent(B, {}), standalone())",
        "export const open = pipe(View, withOffTreeComponent(B, {}))",
        "const withB = withOffTreeComponent(B)",
        "export const named = pipe(View, withB, standalone())",
        "export const namedOpen = pipe(View, withComponentProviders(A), withB)",
        "const base = pipe(View, withOffTreeComponent(A))",
        "export const split = pipe(base, standalone())",
        "const drawn = pipe(View, withOffTreeComponent(A))",
        "export const used = [drawn]",
      ]),
    ).toStrictEqual([2, 5, 8])
    const linter = new Linter()
    const message = linter
      .verify(
        [...DECLARATIONS, "export const open = pipe(View, withOffTreeComponent(B))"].join("\n"),
        [
          { files: ["**/*.ts"], languageOptions: { parser } },
          { ...composition(), files: ["**/*.ts"] },
        ],
        "case.ts",
      )
      .find((found) => found.ruleId === "react-runtime/composition-order")
    expect(message?.message).toBe(
      "withOffTreeComponent(B) works only in a story: close the pipe with standalone().",
    )
  })

  it("hands composition-order the project's own steps and providers", () => {
    const { rules = {} } = composition({ providers: ["withMine"], steps: ["withPage"] })
    expect(rules["react-runtime/composition-order"]).toStrictEqual([
      "error",
      {
        steps: [
          "withMine",
          "withRootProviders",
          "withModuleProviders",
          "withOffTreeComponent",
          "withPage",
        ],
      },
    ])
  })

  it("leaves off the rules reading types, which react-runtime-lint judges on TypeScript 7", () => {
    const { rules = {} } = composition()
    expect(
      [
        "provided-above",
        "no-upstream-bound-services",
        "no-upstream-optional-services",
        "standalone-covers-descendants",
        "atom-service-depth",
        "atom-chain-depth",
        "atom-service-chain-info",
        "no-root-services-in-pipes",
        "unique-service-names",
        "view-reads-own-services",
        "no-unread-declarations",
        "reads-in-requirements",
        "no-build-time-calls",
      ].map((rule) => rules[`react-runtime/${rule}`]),
    ).toStrictEqual(Array.from({ length: 13 }, () => "off"))
  })

  it("takes a project's own steps", () => {
    const lines = ["export const page = pipe(View, withPage(A), memo)"]
    expect(findings(lines)).toStrictEqual([])
    expect(findings(lines, composition({ steps: ["withPage"] }))).toStrictEqual([1])
  })
})

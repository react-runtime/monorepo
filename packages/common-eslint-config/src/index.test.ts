// Each layer's rules fire where they should and stay quiet where they should not, linted on
// small projects written into a temporary folder.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, test } from "node:test"
import { ESLint, type Linter } from "eslint"
import { parser } from "typescript-eslint"

import {
  browser,
  css,
  imports,
  javascript,
  node,
  nodeTests,
  PROJECT_SERVICE,
  react,
  strict,
  tests,
  typescript,
} from "./index.ts"

/** The tests' temporary folder, which holds each project they lint, removed when they end. */
const FOLDER = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "workspace-eslint-config-"))
after(() => {
  fs.rmSync(FOLDER, { recursive: true, force: true })
})

/** A temporary project of `files` (path -> text), with a package.json and a tsconfig.json. */
function project(files: Readonly<Record<string, string>>): string {
  const root = fs.mkdtempSync(path.join(FOLDER, "project-"))
  const all = {
    "package.json": JSON.stringify({ name: "fixture", private: true, type: "module" }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        strict: true,
        module: "ESNext",
        moduleResolution: "bundler",
        allowImportingTsExtensions: true,
        noEmit: true,
      },
      include: ["src"],
    }),
    ...files,
  }
  Object.entries(all).forEach(([name, text]) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), text)
  })
  return root
}

/** The rule ids reported for each linted file, by its path in the project. */
type Found = Readonly<Record<string, ReadonlyArray<string>>>

/** That `rule` is reported for `file` (each layer is a whole set: other rules may be too). */
function reports(found: Found, file: string, rule: string): void {
  assert.ok(
    found[file]?.includes(rule) === true,
    `${file}: ${rule} expected among ${String(found[file])}`,
  )
}

/** The level `rule` has in a config ESLint calculated for a file (undefined when it has none). */
function level(config: unknown, rule: string): unknown {
  const rules: unknown =
    typeof config === "object" && config !== null ? Reflect.get(config, "rules") : undefined
  const entry: unknown =
    typeof rules === "object" && rules !== null ? Reflect.get(rules, rule) : undefined
  return Array.isArray(entry) ? (entry[0] as unknown) : entry
}

/** That `rule` is not reported for `file`. */
function spares(found: Found, file: string, rule: string): void {
  assert.ok(found[file]?.includes(rule) !== true, `${file}: ${rule} not expected`)
}

/** The rule ids reported for each linted file, by its path in the project. */
async function lint(
  root: string,
  config: Linter.Config | Array<Linter.Config>,
  patterns: Array<string>,
): Promise<Found> {
  const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: config })
  const results = await eslint.lintFiles(patterns)
  return Object.fromEntries(
    results.map((result) => [
      path.relative(root, result.filePath),
      result.messages.map((message) => message.ruleId ?? message.message),
    ]),
  )
}

test("the core guards: loose equality but against null, a reassigned parameter", async () => {
  const root = project({
    "src/a.js": "export const f = (a) => a == 1\nexport const g = (a) => a == null\n",
    "src/b.js": "export function h(a) {\n  a = 2\n  return a\n}\n",
    "src/c.js": 'export const t = (a) => "x" + a\n',
    "src/d.js": "export const email = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/\n",
  })
  const found = await lint(root, [...strict, ...javascript()], ["src"])
  reports(found, "src/a.js", "eqeqeq")
  assert.equal(found["src/a.js"]?.filter((rule) => rule === "eqeqeq").length, 1)
  reports(found, "src/b.js", "no-param-reassign")
  reports(found, "src/c.js", "prefer-template")
  reports(found, "src/d.js", "regexp/no-super-linear-backtracking")
})

test("a package's generated files, in its .generated/, are not linted", async () => {
  const root = project({
    "src/a.js": "export const f = (a) => a == 1\n",
    ".generated/b.js": "export const g = (a) => a == 1\n",
  })
  const found = await lint(root, [...strict, ...javascript()], ["."])
  reports(found, "src/a.js", "eqeqeq")
  assert.deepEqual(Object.keys(found), ["src/a.js"])
})

test("the TypeScript guards, with type information from the project's tsconfig", async () => {
  const root = project({
    "src/a.ts": [
      'type Kind = "a" | "b"',
      "export function name(kind: Kind): string {",
      "  switch (kind) {",
      '    case "a":',
      '      return "A"',
      "  }",
      '  return "?"',
      "}",
      "",
    ].join("\n"),
    "src/b.ts": [
      "export function twice(a: number): number {",
      "  const once = (a: number): number => a",
      "  return once(a) * 2",
      "}",
      "",
    ].join("\n"),
  })
  const found = await lint(root, [...javascript(), ...typescript(root)], ["src"])
  reports(found, "src/a.ts", "@typescript-eslint/switch-exhaustiveness-check")
  reports(found, "src/b.ts", "@typescript-eslint/no-shadow")
  spares(found, "src/b.ts", "no-shadow")
})

test("no cycle; no undeclared package; the zones left to TypeScript 7", async () => {
  const root = project({
    "src/modules/a/index.ts": 'export { inner } from "./inner.ts"\n',
    "src/modules/a/inner.ts": "export const inner = 1\n",
    "src/modules/b/index.ts": 'import { inner } from "../a/inner.ts"\nexport const b = inner\n',
    "src/modules/b/through.ts": 'import { inner } from "../a/index.ts"\nexport const c = inner\n',
    "src/main.ts": 'import { inner } from "./modules/a/inner.ts"\nexport const d = inner\n',
    "src/x.ts": 'import { y } from "./y.ts"\nexport const x = () => y\n',
    "src/y.ts": 'import { x } from "./x.ts"\nexport const y = () => x\n',
    "src/z.ts": 'import pad from "left-pad-not-declared"\nexport const z = pad\n',
  })
  fs.mkdirSync(path.join(root, "node_modules", "left-pad-not-declared"), { recursive: true })
  fs.writeFileSync(
    path.join(root, "node_modules", "left-pad-not-declared", "package.json"),
    JSON.stringify({ name: "left-pad-not-declared", main: "index.js" }),
  )
  fs.writeFileSync(path.join(root, "node_modules", "left-pad-not-declared", "index.js"), "")
  // Linted with ESLint's cwd the project's and the process's this package's, as an editor
  // linting from the repository would: the zones must still be the project's paths.
  const found = await lint(root, imports(root), ["src"])
  // A module reached only through its index.ts is the generic rule set's no-restricted-paths on
  // TypeScript 7 (modules/rules/rules.test.ts judges these fixtures): ESLint's
  // is off.
  spares(found, "src/modules/b/index.ts", "import-x/no-restricted-paths")
  spares(found, "src/main.ts", "import-x/no-restricted-paths")
  reports(found, "src/x.ts", "import-x/no-cycle")
  reports(found, "src/z.ts", "import-x/no-extraneous-dependencies")
})

test("imports with component modules: what is in a module's own folder by ./, an ancestor's by #/", async () => {
  const root = project({
    "src/modules/Page/index.ts": 'export { page } from "./Page.ts"\n',
    "src/modules/Page/Page.service.ts": 'export { s } from "./Page.state.ts"\n',
    "src/modules/Page/Page.state.ts": "export const s = 1\n",
    "src/modules/Page/Page.ts": 'import { s } from "./Page.service.ts"\nexport const page = s\n',
    "src/modules/Page/Own.ts":
      'import { s } from "#/modules/Page/Page.service"\nexport const own = s\n',
    "src/modules/Page/Down.ts":
      'import { c } from "./modules/Card/Card.service.ts"\nexport const d = c\n',
    "src/modules/Page/DownAlias.ts":
      'import { c } from "#/modules/Page/modules/Card/Card.service"\nexport const d = c\n',
    "src/modules/Page/Draws.ts":
      'import { card } from "./modules/Card/index.ts"\nexport const draws = card\n',
    "src/modules/Page/DrawsAlias.ts":
      'import { card } from "#/modules/Page/modules/Card"\nexport const draws = card\n',
    "src/modules/Page/StyledAlias.ts":
      'import styles from "#/modules/Page/Page.module.css"\nexport const styled = styles\n',
    "src/modules/Page/modules/Card/index.ts": 'export { card } from "./Card.ts"\n',
    "src/modules/Page/modules/Card/Card.ts":
      'import { s } from "#/modules/Page/Page.service"\nimport { c } from "./Card.service.ts"\nexport const card = s + c\n',
    "src/modules/Page/modules/Card/Card.service.ts":
      'import { s } from "#/modules/Page/Page.service"\nexport const c = s\n',
    "src/modules/Page/modules/Card/Up.ts":
      'import { s } from "../../Page.service.ts"\nexport const up = s\n',
    "src/modules/Page/modules/Card/Bypass.ts":
      'import { s } from "../../Page.state.ts"\nexport const b = s\n',
    "src/modules/Page/Page.module.css": ".page {}\n",
    "src/modules/Page/modules/Card/Styled.ts":
      'import styles from "../../Page.module.css"\nexport const styled = styles\n',
    "src/modules/Page/modules/Card/Drawn.ts":
      'import { page } from "../../Page.ts"\nexport const drawn = page\n',
  })
  const found = await lint(root, imports(root, { componentModules: true }), ["src"])
  const named = "no-restricted-imports"
  // A module's own service by `./`, an ancestor's by `#/` (from a component or from a service).
  ;[
    "src/modules/Page/Page.ts",
    "src/modules/Page/Page.service.ts",
    "src/modules/Page/modules/Card/Card.ts",
    "src/modules/Page/modules/Card/Card.service.ts",
  ].forEach((file) => {
    spares(found, file, named)
  })
  // A nested module it draws by `./`.
  spares(found, "src/modules/Page/Draws.ts", named)
  // Anything in its own folder by `#/` (its service, a nested module, its stylesheet); a nested
  // module's service from above; `../`.
  reports(found, "src/modules/Page/Own.ts", named)
  reports(found, "src/modules/Page/DrawsAlias.ts", named)
  reports(found, "src/modules/Page/StyledAlias.ts", named)
  reports(found, "src/modules/Page/Down.ts", named)
  reports(found, "src/modules/Page/DownAlias.ts", named)
  reports(found, "src/modules/Page/modules/Card/Up.ts", named)
  // From below, an ancestor's top is its service file alone, and its stylesheet: the zones,
  // judged on TypeScript 7 (modules/rules/rules.test.ts).
})

test("imports: no `../`; the package's own `#/` aliases instead, wherever they land", async () => {
  const root = project({
    "package.json": JSON.stringify({
      name: "fixture",
      private: true,
      type: "module",
      imports: { "#/modules/*": "./src/modules/*/index.ts", "#/*": "./src/*.ts" },
    }),
    "src/utils/format.ts": "export const format = 1\n",
    "src/modules/a/index.ts": 'export { a } from "./a.ts"\n',
    "src/modules/a/a.ts": 'import { format } from "#/utils/format"\nexport const a = format\n',
    "src/modules/b/index.ts": 'import { a } from "#/modules/a"\nexport const b = a\n',
    "src/modules/c/index.ts":
      'import { format } from "../../utils/format.ts"\nexport const c = format\n',
    "src/modules/a/late.ts":
      'import { a } from "./a.ts"\nimport { format } from "#/utils/format"\nexport const late = a + format\n',
  })
  const found = await lint(root, imports(root), ["src"])
  reports(found, "src/modules/c/index.ts", "no-restricted-imports")
  spares(found, "src/modules/a/a.ts", "no-restricted-imports")
  spares(found, "src/modules/b/index.ts", "no-restricted-imports")
  // The package's own aliases come before a folder's own files.
  reports(found, "src/modules/a/late.ts", "import-x/order")
  spares(found, "src/modules/a/a.ts", "import-x/order")
})

test("imports: what the workspace's root declares counts as declared", async () => {
  const workspace = project({
    "pnpm-workspace.yaml": "packages:\n  - pkg\n",
    "package.json": JSON.stringify({
      name: "workspace",
      private: true,
      devDependencies: { "root-tool": "1.0.0" },
    }),
    "pkg/package.json": JSON.stringify({ name: "pkg", private: true, type: "module" }),
    "pkg/tsconfig.json": JSON.stringify({
      compilerOptions: {
        strict: true,
        module: "ESNext",
        moduleResolution: "bundler",
        noEmit: true,
      },
      include: ["src"],
    }),
    "pkg/src/w.ts": 'import tool from "root-tool"\nexport const w = tool\n',
    "pkg/src/v.ts": 'import pad from "left-pad-not-declared"\nexport const v = pad\n',
  })
  const installed = ["root-tool", "left-pad-not-declared"]
  installed.forEach((name) => {
    fs.mkdirSync(path.join(workspace, "node_modules", name), { recursive: true })
    fs.writeFileSync(
      path.join(workspace, "node_modules", name, "package.json"),
      JSON.stringify({ name, main: "index.js" }),
    )
    fs.writeFileSync(path.join(workspace, "node_modules", name, "index.js"), "")
  })
  const pkg = path.join(workspace, "pkg")
  const found = await lint(pkg, imports(pkg), ["src"])
  spares(found, "src/w.ts", "import-x/no-extraneous-dependencies")
  reports(found, "src/v.ts", "import-x/no-extraneous-dependencies")
})

test("tests: a focused test, a skipped one, a test without an assertion", async () => {
  const root = project({
    "src/a.test.js": [
      'import { expect, test } from "vitest"',
      'test.only("one", () => { expect(1).toBe(1) })',
      'test.skip("two", () => { expect(2).toBe(2) })',
      'test("three", () => {})',
      'test("four", () => { expect(4, "a message beside the value").toBe(4) })',
      "",
    ].join("\n"),
  })
  const found = await lint(root, tests(), ["src"])
  const expected = ["vitest/expect-expect", "vitest/no-disabled-tests", "vitest/no-focused-tests"]
  expected.forEach((rule) => {
    reports(found, "src/a.test.js", rule)
  })
  spares(found, "src/a.test.js", "vitest/valid-expect")
})

test("react: a leaked listener, a click without keys, the repeats off, refresh when asked", async () => {
  const root = project({
    "src/b.tsx": "export function B() {\n  return <div onClick={() => {}}>b</div>\n}\n",
    "src/a.tsx": [
      'import { useEffect } from "react"',
      "export function A() {",
      "  useEffect(() => {",
      '    window.addEventListener("resize", () => {})',
      "  }, [])",
      "  return null",
      "}",
      "",
    ].join("\n"),
  })
  // @eslint-react's rules read types: a TypeScript parser with the fixture's tsconfig.
  const parsed = {
    files: ["**/*.tsx"],
    languageOptions: {
      parser,
      parserOptions: { projectService: PROJECT_SERVICE, tsconfigRootDir: root },
    },
  }
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { jsx: "react-jsx", noEmit: true }, include: ["src"] }),
  )
  const found = await lint(root, [parsed, ...react()], ["src"])
  reports(found, "src/a.tsx", "@eslint-react/web-api-no-leaked-event-listener")
  reports(found, "src/b.tsx", "jsx-a11y-x/click-events-have-key-events")
  reports(found, "src/b.tsx", "jsx-a11y-x/no-static-element-interactions")
  const plainLinter = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: react() })
  const plain: unknown = await plainLinter.calculateConfigForFile("src/a.tsx")
  assert.equal(level(plain, "react-hooks/rules-of-hooks"), 2)
  assert.equal(level(plain, "@eslint-react/rules-of-hooks"), 0)
  assert.equal(level(plain, "@typescript-eslint/promise-function-async"), 0)
  assert.equal(level(plain, "react-refresh/only-export-components"), undefined)
  const refreshedLinter = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: react({ refresh: true }),
  })
  const refreshed: unknown = await refreshedLinter.calculateConfigForFile("src/a.tsx")
  assert.equal(level(refreshed, "react-refresh/only-export-components"), 2)
})

test("react: a component file's one component, its export named as the file, its view <Name>View, no new function as a prop", async () => {
  const root = project({
    "src/Board.tsx": [
      "declare const pipe: <A, B>(a: A, f: (a: A) => B) => B",
      "declare const withServices: () => <C>(view: C) => C",
      "export const Board = pipe(BoardView, withServices())",
      "function BoardView() {",
      "  return <div />",
      "}",
      "",
    ].join("\n"),
    "src/Maker.tsx": [
      "function Settings() {",
      "  return <aside />",
      "}",
      "function MakerView() {",
      "  return <Settings />",
      "}",
      "export const Maker = MakerView",
      "",
    ].join("\n"),
    "src/Controls.tsx": "export const Panel = () => <aside />\n",
    "src/Card.tsx": [
      "export const Card = ({ onPick }: { readonly onPick: () => void }) => (",
      "  <form onSubmit={() => {",
      "    onPick()",
      "  }} />",
      ")",
      "",
    ].join("\n"),
    "src/page.tsx": "export default function Page() {\n  return <main />\n}\n",
  })
  const parsed = {
    files: ["**/*.tsx"],
    languageOptions: {
      parser,
      parserOptions: { projectService: PROJECT_SERVICE, tsconfigRootDir: root },
    },
  }
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { jsx: "react-jsx", noEmit: true }, include: ["src"] }),
  )
  const found = await lint(root, [parsed, ...react()], ["src"])
  // The enhanced component (a higher-order component's call) and its view: one component, named so.
  spares(found, "src/Board.tsx", "react/no-multi-comp")
  spares(found, "src/Board.tsx", "filename-export/match-named-export")
  spares(found, "src/Board.tsx", "workspace/component-view-name")
  // A second component in the file, named otherwise than the view.
  reports(found, "src/Maker.tsx", "react/no-multi-comp")
  reports(found, "src/Maker.tsx", "workspace/component-view-name")
  spares(found, "src/Maker.tsx", "filename-export/match-named-export")
  // An export named otherwise than its file (filename-export, through @eslint/compat on ESLint 10).
  reports(found, "src/Controls.tsx", "filename-export/match-named-export")
  // A function made in the render handed to a prop.
  reports(found, "src/Card.tsx", "react-perf/jsx-no-new-function-as-prop")
  // Next's route file: no component file (its default export and lowercase name are Next's).
  spares(found, "src/page.tsx", "filename-export/match-named-export")
  spares(found, "src/page.tsx", "workspace/component-view-name")
})

test("css: an unknown property and !important refused, a named enhancement allowed", async () => {
  const root = project({
    "src/a.css": ".a {\n  colr: red;\n  margin: 0 !important;\n}\n",
    "src/b.css": ".b {\n  line-clamp: 2;\n  color: var(--defined-elsewhere);\n}\n",
  })
  const found = await lint(root, css(), ["src"])
  reports(found, "src/a.css", "css/no-important")
  reports(found, "src/a.css", "css/no-invalid-properties")
  spares(found, "src/b.css", "css/use-baseline")
  spares(found, "src/b.css", "css/no-invalid-properties")
})

test("node: an API newer than the package's Node, a deprecated one; the environment allowed", async () => {
  const root = project({
    "package.json": JSON.stringify({
      name: "fixture",
      private: true,
      type: "module",
      engines: { node: ">=20.0.0" },
    }),
    "src/a.js": [
      'import fs from "node:fs"',
      'export const found = fs.globSync("*.md")',
      "export const buffer = new Buffer(1)",
      "export const home = process.env.HOME",
      'export const text = fs.readFileSync("a.md", "utf8")',
      "",
    ].join("\n"),
  })
  const found = await lint(root, node(), ["src"])
  reports(found, "src/a.js", "n/no-unsupported-features/node-builtins")
  reports(found, "src/a.js", "n/no-deprecated-api")
  spares(found, "src/a.js", "n/no-process-env")
  spares(found, "src/a.js", "n/no-sync")
})

test("browser: beyond Baseline, a Node module, a confusing global; globalThis's allowed", async () => {
  const root = project({
    "src/a.js": [
      'import path from "node:path"',
      "export const later = Promise.try(() => path.sep)",
      "export const who = name",
      "export const where = globalThis.location.href",
      "",
    ].join("\n"),
  })
  const found = await lint(root, [...imports(root), ...browser()], ["src"])
  reports(found, "src/a.js", "baseline-js/use-baseline")
  reports(found, "src/a.js", "import-x/no-nodejs-modules")
  assert.equal(found["src/a.js"]?.filter((rule) => rule === "no-restricted-globals").length, 1)
  // globalThis is how a confusing global is reached: javascript()'s no-unnecessary-global-this
  // stays quiet on it under browser().
  const both = await lint(root, [...javascript(), ...imports(root), ...browser()], ["src"])
  spares(both, "src/a.js", "unicorn/no-unnecessary-global-this")
})

test("node tests: a focused, a skipped and a todo test refused, a plain one not", async () => {
  const root = project({
    "src/a.test.js": [
      'import { test } from "node:test"',
      'test.only("one", () => {})',
      'test.skip("two", () => {})',
      'test.todo("three")',
      'test("four", () => {})',
      "",
    ].join("\n"),
  })
  const found = await lint(root, nodeTests(), ["src"])
  assert.equal(
    found["src/a.test.js"]?.filter((rule) => rule === "no-restricted-properties").length,
    3,
  )
})

test("the state rule: frozen module constants, state changed only by its own class", async () => {
  const root = project({
    "src/module.ts": [
      "export let counter = 0",
      "export const CACHE = new Map<string, number>()",
      'export const NAMES = ["a"]',
      'export const FROZEN = Object.freeze({ a: Object.freeze([1, 2]), b: "x" })',
      "export const PAIR = Object.freeze([1, 2] as const)",
      "export const LIMITS = Object.freeze({ low: 1 } satisfies Record<string, number>)",
      "export const LIMIT = 3",
      "export const DATE = new Intl.DateTimeFormat()",
      "export class Counter {",
      "  public static count = 0",
      "  public static readonly NONE = Object.freeze([])",
      "}",
      "",
    ].join("\n"),
    "src/free.ts": [
      'import { counter } from "./module.ts"',
      "export function fill(items: ReadonlyArray<number>): ReadonlyArray<number> {",
      "  const out: Array<number> = []",
      "  for (const item of items) out.push(item)",
      "  return out",
      "}",
      "export function total(items: ReadonlyArray<number>): number {",
      "  let sum = counter",
      "  for (const item of items) sum += item",
      "  return sum",
      "}",
      "export function doubled(items: ReadonlyArray<number>): ReadonlyArray<number> {",
      "  return items.map((item) => item * 2)",
      "}",
      "",
    ].join("\n"),
    "src/method.ts": [
      "class Stats {",
      "  public total = 0",
      "  public bump(): void {",
      "    this.total += 1",
      "  }",
      "}",
      "export class Tally {",
      "  private readonly items: Array<number> = []",
      "  private readonly stats = new Stats()",
      "  public add(item: number, others: Array<number>, other: Tally): number {",
      "    this.items.push(item)",
      "    const seen: Array<number> = []",
      "    seen.push(item)",
      "    let count = seen.length",
      "    count += 1",
      "    this.stats.total += 1",
      "    others.push(item)",
      "    other.items.push(item)",
      "    this.stats.bump()",
      "    return count",
      "  }",
      "}",
      "",
    ].join("\n"),
    "src/library.ts": [
      "export function paint(element: HTMLElement): void {",
      '  element.style.color = "red"',
      '  element.dataset.state = "painted"',
      "}",
      "",
    ].join("\n"),
  })
  const found = await lint(root, [...javascript(), ...typescript(root)], ["src"])
  const count = (file: string, rule: string): number =>
    found[file]?.filter((reported) => reported === rule).length ?? 0
  // let, a Map, a bare array, a mutable static field; not the frozen ones nor a formatter
  assert.equal(count("src/module.ts", "workspace/no-module-state"), 4)
  // a free function's push and reassignment
  assert.equal(count("src/free.ts", "workspace/no-foreign-mutation"), 2)
  // another class's field and an argument's array; not its own, a local's or its own kind's
  assert.equal(count("src/method.ts", "workspace/no-foreign-mutation"), 2)
  assert.equal(count("src/library.ts", "workspace/no-foreign-mutation"), 0)
})

test("the state rule: the process's facilities at entry points, a library's containers anywhere", async () => {
  const root = project({
    "src/platform.d.ts": [
      "declare const process: {",
      "  env: Record<string, string | undefined>",
      "  exitCode: number | undefined",
      "  on(signal: string, handler: () => void): void",
      "}",
      "interface ExtensionContext {",
      "  readonly subscriptions: Array<{ dispose(): void }>",
      "}",
      "",
    ].join("\n"),
    "src/extension.ts": [
      "export function activate(context: ExtensionContext): void {",
      "  context.subscriptions.push({ dispose: () => undefined })",
      '  process.on("SIGTERM", () => undefined)',
      "}",
      "export function helper(context: ExtensionContext): void {",
      "  context.subscriptions.push({ dispose: () => undefined })",
      "  process.exitCode = 1",
      '  process.env["MODE"] = "x"',
      '  process.on("SIGINT", () => undefined)',
      "}",
      'process.on("SIGHUP", () => undefined)',
      "function main(): void {",
      "  process.exitCode = 2",
      "  const later = (): void => {",
      '    process.env["LATER"] = "1"',
      "  }",
      "  later()",
      "}",
      "main()",
      "",
    ].join("\n"),
    "src/setup.test.ts": ['process.env["MODE"] = "test"', "export {}", ""].join("\n"),
  })
  const found = await lint(root, [...javascript(), ...typescript(root)], ["src"])
  const count = (file: string): number =>
    found[file]?.filter((reported) => reported === "workspace/no-foreign-mutation").length ?? 0
  // helper()'s exit code, environment and signal handler; not activate()'s, main()'s (nested
  // too), the module's top's, nor either function's push into the context's subscriptions
  assert.equal(count("src/extension.ts"), 3)
  // the process's facilities are the state rule's to place, and immutable-data leaves them
  // (judged on TypeScript 7: modules/rules/rules.test.ts)
  // a test sets the environment freely
  assert.equal(count("src/setup.test.ts"), 0)
})

test("the state rule narrowed: a project on React, Effect or Next is checked for module state alone", async () => {
  const root = project({
    "package.json": JSON.stringify({
      name: "fixture",
      private: true,
      type: "module",
      dependencies: { react: "*" },
    }),
    "src/module.ts": [
      "export let counter = 0",
      "export const CACHE = new Map<string, number>()",
      'export const NAMES = ["a"]',
      "export function bump(): void {",
      "  counter += 1",
      "  CACHE.set(String(counter), counter)",
      "}",
      "export class Counter {",
      "  public static count = 0",
      "}",
      "",
    ].join("\n"),
    "src/free.ts": [
      "export function fill(items: ReadonlyArray<number>): ReadonlyArray<number> {",
      "  const out: Array<number> = []",
      "  for (const item of items) out.push(item)",
      "  let total = 0",
      "  for (const item of out) total += item",
      "  return total > 0 ? out : []",
      "}",
      "",
    ].join("\n"),
  })
  const found = await lint(root, [...javascript(), ...typescript(root)], ["src"])
  const count = (file: string, rule: string): number =>
    found[file]?.filter((reported) => reported === rule).length ?? 0
  // the module's let and the class's mutable static field; not the unfrozen constants
  assert.equal(count("src/module.ts", "workspace/no-module-state"), 2)
  // bump()'s two changes of module state; a function's own locals are not checked
  assert.equal(count("src/module.ts", "workspace/no-foreign-mutation"), 2)
  assert.equal(count("src/free.ts", "workspace/no-foreign-mutation"), 0)
})

test("functional: no class but the platform's, no this, let, mutation or loop, no needless wrapper", async () => {
  const root = project({
    "src/platform.d.ts": [
      "declare const Context: {",
      "  Service: <A, B>() => (key: string) => new () => { readonly self?: A; readonly shape?: B }",
      "}",
      "declare const Service: <A>() => (key: string, make: object) => new () => { readonly self?: A }",
      "declare const GraphQLMiddleware: {",
      "  Service: <A>() => (key: string) => new () => { readonly self?: A }",
      "}",
      "declare const Base: new () => object",
      "",
    ].join("\n"),
    "src/functional.ts": [
      "export class Counter {",
      "  public readonly start = 0",
      "  public next(): number {",
      "    return this.start + 1",
      "  }",
      "}",
      "export class Failure extends Error {}",
      'export class Accounts extends Context.Service<Accounts, object>()("Accounts") {}',
      'export class Catalog extends Service<Catalog>()("Catalog", {}) {}',
      'export class Picker extends Service<Picker>()("Picker", {}) {}',
      'export class Transport extends Service<Transport, Shape>()("Transport") {}',
      'export class Clock extends Service<Clock, Shape>()("Clock") {}',
      'export abstract class Socket extends Service<Socket, Shape>()("Socket") {}',
      'export abstract class Feed extends Service<Feed, Shape>()("Feed") {}',
      "export abstract class Wrapped extends Service<",
      "  Wrapped,",
      "  Shape",
      '>()("Wrapped") {}',
      'export class Cache extends GraphQLMiddleware.Service<Cache>()("Cache") {}',
      "export class Plain extends Base {}",
      "export function total(items: ReadonlyArray<number>): number {",
      "  let sum = 0",
      "  for (const item of items) sum += item",
      "  return sum",
      "}",
      "export function fill(items: ReadonlyArray<number>): ReadonlyArray<number> {",
      "  const out: Array<number> = []",
      "  out.push(...items)",
      "  return out",
      "}",
      "export function paint(element: HTMLElement): void {",
      '  element.style.color = "red"',
      '  element.dataset["shade"] = "dark"',
      "}",
      "const double = (n: number): number => n * 2",
      "export const doubled = (items: ReadonlyArray<number>): ReadonlyArray<number> =>",
      "  items.map((item) => double(item))",
      "export const logged = (items: ReadonlyArray<string>): void => {",
      "  items.forEach((item) => {",
      "    console.info(item)",
      "  })",
      "}",
      "",
    ].join("\n"),
  })
  const found = await lint(root, [...javascript(), ...typescript(root)], ["src"])
  const count = (rule: string): number =>
    found["src/functional.ts"]?.filter((reported) => reported === rule).length ?? 0
  // Counter and Plain: an Error's subclass, an Effect service, an Effect GraphQL middleware and a
  // service of a Service<X> factory, or an abstract one (`Service<X, Shape>`), are the platform's
  assert.equal(count("functional/no-classes"), 2)
  assert.equal(count("functional/no-class-inheritance"), 1)
  assert.equal(count("functional/no-this-expressions"), 1)
  assert.equal(count("functional/no-let"), 1)
  assert.equal(count("functional/no-loop-statements"), 1)
  // the array filled in place is immutable-data's, judged on TypeScript 7
  // (modules/rules/rules.test.ts): ESLint's is off
  assert.equal(count("functional/immutable-data"), 0)
  assert.equal(count("functional/prefer-tacit"), 1)
  // forEach runs a side effect per element; an arrow calling a function is prefer-tacit's
  spares(found, "src/functional.ts", "unicorn/no-for-each")
  spares(found, "src/functional.ts", "unicorn/no-array-callback-reference")
  spares(found, "src/functional.ts", "functional/no-mixed-types")
})

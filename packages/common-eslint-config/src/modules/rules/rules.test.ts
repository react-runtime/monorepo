// The lint config's generic rules on TypeScript 7: the fixtures ESLint's
// import-x/no-restricted-paths and functional/immutable-data judged, judged by the rule
// set over a project of TypeScript 7's API, with the same verdicts. Each fixture is a small
// project written into a temporary folder.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, test } from "node:test"
import { API } from "@typescript/native/async"
import { trees } from "#/modules/analysis/index"
import { generic, type GenericOptions } from "./index.ts"

/** The workspace's TypeScript 7, Effect's build (the root postinstall's link). */
const TYPESCRIPT_7 = path.resolve(
  import.meta.dirname,
  "../../../../../node_modules/.typescript7/tsc",
)

/** The tests' temporary folder, removed when they end. */
const FOLDER = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-generic-rules-"))
after(() => {
  fs.rmSync(FOLDER, { recursive: true, force: true })
})

/** A temporary project of `files` (path -> text), with a package.json and a tsconfig.json. */
const project = (files: Readonly<Record<string, string>>): string => {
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

/** The rules reported for each judged file, by its path in the project, a finding each. */
type Found = Readonly<Record<string, ReadonlyArray<string>>>

/** The project at `root` judged by the generic rules with `options`. */
const judged = async (root: string, options: GenericOptions = {}): Promise<Found> => {
  await using api = new API({ cwd: root, tsserverPath: TYPESCRIPT_7 })
  const tsconfig = path.join(root, "tsconfig.json")
  const snapshot = await api.createSnapshot({ openProjects: [tsconfig], ensurePrograms: true })
  const opened = snapshot.getConfiguredProject(tsconfig)
  assert.ok(opened !== undefined, `${tsconfig} was not opened`)
  const analysis = await generic(root, options).analysis(opened, {
    cwd: root,
    trees: trees(),
    info: false,
  })
  const found = await analysis.findings((fileName) => fileName.startsWith(`${root}/src/`))
  return Object.fromEntries(
    [...Map.groupBy(found, (one) => path.relative(root, one.fileName))].map(([file, ones]) => [
      file,
      ones.map((one) => one.rule),
    ]),
  )
}

/** The zones' rule, and the mutations'. */
const ZONED = "no-restricted-paths"
const MUTATION = "immutable-data"

/** That a zone is reported for `file`. */
const reports = (found: Found, file: string): void => {
  assert.ok(
    found[file]?.includes(ZONED) === true,
    `${file}: ${ZONED} expected among ${String(found[file])}`,
  )
}

/** That no zone is reported for `file`. */
const spares = (found: Found, file: string): void => {
  assert.ok(found[file]?.includes(ZONED) !== true, `${file}: ${ZONED} not expected`)
}

/** How many mutations `file` has reported. */
const count = (found: Found, file: string): number =>
  found[file]?.filter((one) => one === MUTATION).length ?? 0

test("a module is reached only through its index.ts", async () => {
  const root = project({
    "src/modules/a/index.ts": 'export { inner } from "./inner.ts"\n',
    "src/modules/a/inner.ts": "export const inner = 1\n",
    "src/modules/b/index.ts": 'import { inner } from "../a/inner.ts"\nexport const b = inner\n',
    "src/modules/b/through.ts": 'import { inner } from "../a/index.ts"\nexport const c = inner\n',
    "src/main.ts": 'import { inner } from "./modules/a/inner.ts"\nexport const d = inner\n',
  })
  const found = await judged(root)
  reports(found, "src/modules/b/index.ts")
  spares(found, "src/modules/b/through.ts")
  spares(found, "src/modules/a/index.ts")
  reports(found, "src/main.ts")
})

test("imports with component modules: modules apart, the services below them", async () => {
  const files = {
    "src/services/index.ts": [
      'export * as S from "./s/index.ts"',
      'export * as T from "./t/index.ts"',
      "",
    ].join("\n"),
    "src/services/s/index.ts": 'export { s } from "./s.ts"\n',
    "src/services/s/s.ts": "export const s = 1\n",
    "src/services/t/index.ts": 'import { s } from "../s/index.ts"\nexport const t = s\n',
    "src/services/u/index.ts": 'import { s } from "../s/s.ts"\nexport const u = s\n',
    "src/services/v/index.ts":
      'import { page } from "../../modules/Page/index.ts"\nexport const v = page\n',
    "src/services/w/index.ts":
      'import { card } from "../../components/Card.ts"\nexport const w = card\n',
    "src/services/x/index.ts": 'import { S } from "../index.ts"\nexport const x = S\n',
    "src/components/Card.ts": 'import { S } from "../services/index.ts"\nexport const card = S.s\n',
    "src/components/Bad.ts":
      'import { page } from "../modules/Page/index.ts"\nexport const bad = page\n',
    "src/modules/Page/index.ts": 'export { page } from "./Page.ts"\n',
    "src/modules/Page/Page.ts": [
      'import { card } from "../../components/Card.ts"',
      'import { S, T } from "../../services/index.ts"',
      "export const page = card + S.s + T.t",
      "",
    ].join("\n"),
    "src/modules/Page/through.ts":
      'import { s } from "../../services/s/index.ts"\nexport const p = s\n',
    "src/modules/Other/index.ts":
      'import { page } from "../Page/index.ts"\nexport const other = page\n',
    "src/App.ts": 'import { page } from "./modules/Page/index.ts"\nexport const app = page\n',
  }
  const found = await judged(project(files), { componentModules: true })
  // A module reads the services through their entry and the shared components; a service reads
  // another through its own entry; App reads the modules.
  ;[
    "src/modules/Page/Page.ts",
    "src/App.ts",
    "src/components/Card.ts",
    "src/services/s/s.ts",
    "src/services/t/index.ts",
    "src/services/index.ts",
  ].forEach((file) => {
    spares(found, file)
  })
  // A module imports no other module, and the services only through their entry; a component
  // imports no module; a service imports no module or component, another service only through
  // its entry, never the services' entry.
  ;[
    "src/modules/Other/index.ts",
    "src/modules/Page/through.ts",
    "src/components/Bad.ts",
    "src/services/u/index.ts",
    "src/services/v/index.ts",
    "src/services/w/index.ts",
    "src/services/x/index.ts",
  ].forEach((file) => {
    reports(found, file)
  })
  // Without it (src/modules/ holding modules of any kind), modules import each other's entries.
  const without = await judged(project(files))
  spares(without, "src/modules/Other/index.ts")
  spares(without, "src/services/v/index.ts")
})

test("imports with component modules: from below, an ancestor's service file and stylesheet alone", async () => {
  const root = project({
    "src/modules/Page/index.ts": 'export { page } from "./Page.ts"\n',
    "src/modules/Page/Page.service.ts": 'export { s } from "./Page.state.ts"\n',
    "src/modules/Page/Page.state.ts": "export const s = 1\n",
    "src/modules/Page/Page.ts": 'import { s } from "./Page.service.ts"\nexport const page = s\n',
    "src/modules/Page/Draws.ts":
      'import { card } from "./modules/Card/index.ts"\nexport const draws = card\n',
    "src/modules/Page/modules/Card/index.ts": 'export { card } from "./Card.ts"\n',
    "src/modules/Page/modules/Card/Card.ts":
      'import { c } from "./Card.service.ts"\nexport const card = c\n',
    "src/modules/Page/modules/Card/Card.service.ts": "export const c = 1\n",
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
  const found = await judged(root, { componentModules: true })
  ;[
    "src/modules/Page/Page.ts",
    "src/modules/Page/Page.service.ts",
    "src/modules/Page/Draws.ts",
    "src/modules/Page/modules/Card/Card.ts",
    "src/modules/Page/modules/Card/Up.ts",
    // A stylesheet TypeScript does not resolve, judged as the file it names.
    "src/modules/Page/modules/Card/Styled.ts",
  ].forEach((file) => {
    spares(found, file)
  })
  reports(found, "src/modules/Page/modules/Card/Bypass.ts")
  reports(found, "src/modules/Page/modules/Card/Drawn.ts")
})

test("imports: a package's own `#/` aliases are resolved, and judged where they land", async () => {
  const root = project({
    "package.json": JSON.stringify({
      name: "fixture",
      private: true,
      type: "module",
      imports: { "#/*": "./src/*.ts" },
    }),
    "src/modules/a/index.ts": 'export { a } from "./a.ts"\n',
    "src/modules/a/a.ts": "export const a = 1\n",
    "src/modules/b/index.ts": 'import { a } from "#/modules/a/index"\nexport const b = a\n',
    "src/modules/c/index.ts": 'import { a } from "#/modules/a/a"\nexport const c = a\n',
  })
  const found = await judged(root)
  spares(found, "src/modules/b/index.ts")
  reports(found, "src/modules/c/index.ts")
})

test("immutable-data: the process's facilities and a library's object left alone, a fixture's own container not", async () => {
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
      "}",
      "",
    ].join("\n"),
  })
  // Only the two pushes into the fixture's own context type (VS Code's is a package's, which it
  // leaves too).
  assert.equal(count(await judged(root), "src/extension.ts"), 2)
})

test("immutable-data: an array filled in place, not a DOM element through its own interface", async () => {
  const root = project({
    "src/functional.ts": [
      "export function fill(items: ReadonlyArray<number>): ReadonlyArray<number> {",
      "  const out: Array<number> = []",
      "  out.push(...items)",
      "  return out",
      "}",
      "export function sorted(items: ReadonlyArray<number>): ReadonlyArray<number> {",
      "  return [...items].sort()",
      "}",
      "export function paint(element: HTMLElement): void {",
      '  element.style.color = "red"',
      '  element.dataset["shade"] = "dark"',
      "}",
      "export function mark(seen: Map<string, number>, at: { count: number }): void {",
      '  seen.set("a", 1)',
      "  at.count += 1",
      "  delete at.count",
      "  Object.assign(at, { count: 2 })",
      "}",
      "export class Box {",
      "  public value = 0",
      "  public constructor() {",
      "    this.value = 1",
      "  }",
      "}",
      "",
    ].join("\n"),
  })
  // The push, the map's set, the counter and the delete; not the copy sorted, the DOM element, the
  // field a constructor sets, nor Object.assign, whose root, `Object`, is the lib's
  // ObjectConstructor (as ESLint's functional/immutable-data judged this fixture).
  assert.equal(count(await judged(root), "src/functional.ts"), 4)
})

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, test } from "node:test"

import {
  commandLine,
  configuredScripts,
  projectFolders,
  projectLabel,
  readProjects,
  scriptKey,
  shellWord,
  stripJsonc,
  workspaceEntries,
} from "./scripts.ts"

const REPO = path.resolve(import.meta.dirname, "../../../..")

/** The folder each test's repository is made in, removed once the tests are done. */
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-scripts-"))
const byText = (a: string, b: string): number => a.localeCompare(b)
after(() => {
  fs.rmSync(SCRATCH, { recursive: true, force: true })
})

test("the packages block's entries, comments and other keys left out", () => {
  const text = [
    "# a comment",
    "packages:",
    "  - e2e",
    "  # a comment inside",
    "",
    "  - packages/a # with a comment",
    "  - 'packages/b'",
    '  - "packages/c/*"',
    "# another",
    "allowBuilds:",
    "  - esbuild",
  ].join("\n")
  assert.deepEqual(workspaceEntries(text), ["e2e", "packages/a", "packages/b", "packages/c/*"])
})

/** A temporary repository of `files` (path -> text). */
function scratchRepo(files: Readonly<Record<string, string>>): string {
  const root = fs.mkdtempSync(path.join(SCRATCH, "repo-"))
  Object.entries(files).forEach(([file, text]) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  })
  return root
}

test("dir/* is read one level deep, !path leaves one out, other globs are reported", () => {
  const root = scratchRepo({
    "tools/x/package.json": "{}",
    "tools/y/package.json": "{}",
    "tools/z/README.md": "",
  })
  const { folders, warnings } = projectFolders(root, ["./tools/*", "!tools/y", "lib/**", "e2e/"])
  assert.deepEqual(folders.toSorted(byText), ["e2e", "tools/x"])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0] ?? "", /lib\/\*\*/u)
})

test("projects with scripts, the root first, labelled without the prefix", () => {
  const root = scratchRepo({
    "pnpm-workspace.yaml":
      "packages:\n  - packages/acme-a\n  - packages/b\n  - packages/none\n  - packages/missing\n",
    "package.json": JSON.stringify({
      name: "acme-site",
      scripts: { check: "turbo run check" },
    }),
    "packages/acme-a/package.json": JSON.stringify({
      name: "acme-a",
      scripts: { dev: "vite", "view:png": "node scripts/runs.js view:png" },
    }),
    "packages/b/package.json": JSON.stringify({ name: "b", scripts: { test: "node --test" } }),
    "packages/none/package.json": JSON.stringify({ name: "none" }),
  })
  const { projects, warnings } = readProjects(root)
  assert.deepEqual(
    projects.map((project) => [project.dir, project.label, project.scripts.map(([name]) => name)]),
    [
      ["", "workspace", ["check"]],
      ["packages/acme-a", "a", ["dev", "view:png"]],
      ["packages/b", "b", ["test"]],
    ],
  )
  assert.equal(warnings.length, 1)
  assert.match(warnings[0] ?? "", /packages\/missing\/package\.json/u)
  assert.equal(projectLabel("x", undefined), "x")
  assert.equal(projectLabel("packages/w", "acme-site-web", "acme-site"), "web")
  assert.equal(projectLabel("packages/w", "other-web", "acme-site"), "other-web")
})

test("tasks.json's comments and trailing commas go, strings stay whole", () => {
  const text = `{
    // a comment "with a quote
    "version": "2.0.0", /* block */
    "tasks": [
      { "type": "npm", "script": "dev", "path": "packages/a/", "detail": "http://x // not a comment, \\"quoted\\"", },
      { "label": "x", "type": "shell", "command": "echo", },
      { "type": "npm", "script": "check", },
    ],
  }`
  const parsed: unknown = JSON.parse(stripJsonc(text))
  assert.deepEqual(parsed, {
    version: "2.0.0",
    tasks: [
      {
        type: "npm",
        script: "dev",
        path: "packages/a/",
        detail: 'http://x // not a comment, "quoted"',
      },
      { label: "x", type: "shell", command: "echo" },
      { type: "npm", script: "check" },
    ],
  })
  assert.deepEqual(
    [...configuredScripts(text)].toSorted(byText),
    [scriptKey("", "check"), scriptKey("packages/a", "dev")].toSorted(byText),
  )
})

test("a command line quotes the script's name and keeps the arguments as typed", () => {
  assert.equal(shellWord("view:navigate"), "view:navigate")
  assert.equal(shellWord("it's"), String.raw`'it'\''s'`)
  assert.equal(
    commandLine("view:navigate", "  --run run-0-96 --hash '#job' "),
    "pnpm run view:navigate --run run-0-96 --hash '#job'",
  )
  assert.equal(commandLine("check"), "pnpm run check")
})

test("this repository's workspace reads without warnings", () => {
  const { projects, warnings } = readProjects(REPO)
  assert.deepEqual(warnings, [])
  assert.ok(projects.length >= 5, `only ${projects.length} projects`)
  assert.equal(projects[0]?.dir, "")
})

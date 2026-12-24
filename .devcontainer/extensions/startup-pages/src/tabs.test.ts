import assert from "node:assert/strict"
import { test } from "node:test"

import { findPageTabs, isSimpleBrowser, plan, showsPage } from "./tabs.ts"

/**
 * A tab's input as tabs.ts reads it, by its fields alone: a webview's viewType (VS Code's
 * TabInputWebview), a text file's uri (its TabInputText).
 */
interface WebviewInput {
  readonly viewType: string
}
const webviewInput = (viewType: string): WebviewInput => Object.freeze({ viewType })
const textInput = (uri: string): { readonly uri: string } => Object.freeze({ uri })

const runs = Object.freeze({ url: "http://localhost:8765/", title: "My app", port: "8765" })
/** The plain Simple Browser's one tab, as VS Code describes it. */
const simpleBrowser = (): { readonly label: string; readonly input: WebviewInput } => ({
  label: "Simple Browser",
  input: webviewInput("mainThreadWebview-simpleBrowser.view"),
})

test("a tab titled with the page or its address shows the page", () => {
  assert.equal(showsPage({ label: "My app" }, runs), true)
  assert.equal(showsPage({ label: "localhost:8765" }, runs), true)
  assert.equal(showsPage({ label: "http://127.0.0.1:8765/" }, runs), true)
  assert.equal(showsPage(simpleBrowser(), runs), true)
})

test("other tabs do not", () => {
  const notes = { label: "notes.md", input: textInput("file:///notes.md") }
  assert.equal(showsPage(notes, runs), false)
  assert.equal(showsPage({ label: "My app.md" }, runs), false)
  assert.equal(showsPage({ label: "localhost:87650" }, runs), false)
  const preview = { label: "Preview README.md", input: webviewInput("markdown.preview") }
  assert.equal(showsPage(preview, runs), false)
})

test("a page without a title or an explicit port matches only what it has", () => {
  const docs = { url: "http://localhost/", title: "Docs", port: "" }
  assert.equal(showsPage({ label: "My app" }, { ...runs, title: "" }), false)
  assert.equal(showsPage({ label: "localhost:8765" }, { ...runs, title: "" }), true)
  assert.equal(showsPage({ label: "Docs" }, docs), true)
  assert.equal(showsPage({ label: "localhost:80" }, docs), false)
})

test("the Simple Browser tab counts only when a single page is configured", () => {
  assert.equal(showsPage(simpleBrowser(), runs, { onlyPage: false }), false)
  assert.equal(showsPage({ label: "My app" }, runs, { onlyPage: false }), true)
})

test("findPageTabs looks through every group", () => {
  const groups = [
    { tabs: [{ label: "solver.py", input: textInput("file:///solver.py") }] },
    { tabs: [{ label: "notes.md" }, { label: "My app" }] },
    { tabs: [{ label: "My app" }] },
  ]
  assert.deepEqual(
    findPageTabs(groups, runs).map((tab) => tab.label),
    ["My app", "My app"],
  )
  assert.deepEqual(findPageTabs([{ tabs: [{ label: "notes.md" }] }], runs), [])
})

test("plan: keep a tab that loaded the page, replace tabs still labelled with its address", () => {
  const loaded = { label: "My app" }
  const failed = { label: "127.0.0.1:8765" }
  assert.deepEqual(plan(runs, []), { close: [], open: true })
  assert.deepEqual(plan(runs, [loaded]), { close: [], open: false })
  assert.deepEqual(plan(runs, [failed]), { close: [failed], open: true })
  assert.deepEqual(plan(runs, [failed, loaded]), { close: [failed], open: false })
  const browser = simpleBrowser()
  assert.deepEqual(plan(runs, [browser]), { close: [browser], open: true })
  assert.deepEqual(plan({ ...runs, title: "" }, [failed]), { close: [failed], open: true })
})

test("only the plain Simple Browser's webview is a Simple Browser tab", () => {
  assert.equal(isSimpleBrowser(simpleBrowser()), true)
  assert.equal(isSimpleBrowser({ label: "My app" }), false)
  const notes = { label: "notes.md", input: textInput("file:///notes.md") }
  assert.equal(isSimpleBrowser(notes), false)
})

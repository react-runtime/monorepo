import assert from "node:assert/strict"
import { test } from "node:test"

import { readPages } from "./pages.ts"

test("a page reads its url, title and port, and probes localhost at 127.0.0.1", () => {
  const { pages, problems } = readPages([{ url: "http://localhost:8765/", title: "My app" }])
  assert.deepEqual(problems, [])
  assert.deepEqual(pages, [
    {
      url: "http://localhost:8765/",
      title: "My app",
      port: "8765",
      probe: "http://127.0.0.1:8765/",
      forward: true,
      startup: true,
      theme: "",
      space: "",
      focus: "",
    },
  ])
})

test("a page opens at startup unless startup is false", () => {
  const { pages } = readPages([
    { url: "http://localhost:8765/" },
    { url: "http://localhost:8765/api/docs", startup: false },
    { url: "http://localhost:8765/graphql", startup: true },
  ])
  assert.deepEqual(
    pages.map((page) => page.startup),
    [true, false, true],
  )
})

test("a page's port is forwarded unless forward is false", () => {
  const { pages } = readPages([
    { url: "http://localhost:8765/", forward: false },
    { url: "http://localhost:1/", forward: true },
    { url: "http://localhost:2/" },
  ])
  assert.deepEqual(
    pages.map((page) => page.forward),
    [false, true, true],
  )
})

test("a theme address is kept, and one that is not http(s) is reported and dropped", () => {
  const { pages, problems } = readPages([
    { url: "http://localhost:8765/", theme: "http://127.0.0.1:8765/api/vscode-theme" },
    { url: "http://localhost:1/", theme: "file:///tmp/theme" },
    { url: "http://localhost:2/", theme: "not an address" },
  ])
  assert.deepEqual(
    pages.map((page) => page.theme),
    ["http://127.0.0.1:8765/api/vscode-theme", "", ""],
  )
  assert.equal(problems.length, 2)
})

test("a space address is kept, and one that is not http(s) is reported and dropped", () => {
  const { pages, problems } = readPages([
    { url: "http://localhost:8765/", space: "http://127.0.0.1:8765/api/view/key" },
    { url: "http://localhost:1/", space: "ftp://127.0.0.1/key" },
  ])
  assert.deepEqual(
    pages.map((page) => page.space),
    ["http://127.0.0.1:8765/api/view/key", ""],
  )
  assert.equal(problems.length, 1)
})

test("a focus address is kept, and one that is not http(s) is reported and dropped", () => {
  const { pages, problems } = readPages([
    { url: "http://localhost:8765/", focus: "http://127.0.0.1:8765/api/view/focus" },
    { url: "http://localhost:1/", focus: "not an address" },
  ])
  assert.deepEqual(
    pages.map((page) => page.focus),
    ["http://127.0.0.1:8765/api/view/focus", ""],
  )
  assert.equal(problems.length, 1)
})

test("an explicit probe is kept, and other hosts are probed as given", () => {
  const { pages } = readPages([
    { url: "http://localhost:3000/app", probe: "http://127.0.0.1:3000/health" },
    { url: "https://dev.example.test/" },
  ])
  const [explicit, other] = pages
  assert.equal(explicit?.probe, "http://127.0.0.1:3000/health")
  assert.equal(explicit.title, "")
  assert.equal(other?.probe, "https://dev.example.test/")
  assert.equal(other.port, "")
})

test("entries without a usable url are skipped and reported, the rest kept", () => {
  const { pages, problems } = readPages([
    { title: "no url" },
    { url: "not a url" },
    { url: "file:///tmp/x.html" },
    null,
    { url: "http://localhost:1/" },
  ])
  assert.deepEqual(
    pages.map((page) => page.url),
    ["http://localhost:1/"],
  )
  assert.equal(problems.length, 4)
})

test("a setting that is not a list reads as no pages", () => {
  assert.deepEqual(readPages(undefined), { pages: [], problems: [] })
  assert.deepEqual(readPages({ url: "http://localhost:1/" }), { pages: [], problems: [] })
})

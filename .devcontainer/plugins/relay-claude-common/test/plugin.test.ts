// What Claude Code reads to start the relay, pinned: the plugins' manifests, the marketplace they
// are in, and the project settings that declare one and switch the others on, in place of the
// official TypeScript plugin.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { Predicate } from "effect"

const MARKETPLACE = path.join(import.meta.dirname, "../..")
const ROOT = path.join(import.meta.dirname, "../../../..")
const RELAY = path.join(import.meta.dirname, "../dist/relay.mjs")

// Claude Code's own placeholders, which it fills in a manifest's paths: no template strings.
// oxlint-disable-next-line no-template-curly-in-string -- Claude Code's placeholder, as written
const PLUGIN_ROOT = "${CLAUDE_PLUGIN_ROOT}"
// oxlint-disable-next-line no-template-curly-in-string -- Claude Code's placeholder, as written
const PROJECT_DIR = "${CLAUDE_PROJECT_DIR}"

/**
 * The relay as every plugin names it: this package's bundle (dist/relay.mjs, built as the container
 * is created and by `pnpm run build`), beside the plugins.
 */
const MAIN = `${PLUGIN_ROOT}/../relay-claude-common/dist/relay.mjs`

/**
 * The plugins the window answers alone, each its server's name and the files it takes: the
 * project's file extensions that the VS Code window has tooling reporting errors for.
 */
const WINDOW_ONLY: Readonly<
  Record<string, readonly [server: string, files: Readonly<Record<string, string>>]>
> = {
  "relay-claude-vscode": [
    "vscode",
    {
      ".graphql": "graphql",
      ".graphqls": "graphql",
      ".css": "css",
      ".json": "json",
      ".jsonc": "jsonc",
      ".md": "markdown",
      ".html": "html",
    },
  ],
}

/** A JSON file's content, as data to read into. */
const json = (file: string): unknown => JSON.parse(fs.readFileSync(file, "utf8"))

/** The value at `keys` in `value`, undefined where one is missing. */
const at = (value: unknown, ...keys: ReadonlyArray<string>): unknown =>
  keys.reduce<unknown>(
    (inside, key) => (Predicate.isObject(inside) ? inside[key] : undefined),
    value,
  )

/** The plugin `name`'s folder. */
const folderOf = (name: string): string => path.join(MARKETPLACE, name)

/** The plugin `name`'s manifest. */
const manifestOf = (name: string): unknown =>
  json(path.join(folderOf(name), ".claude-plugin/plugin.json"))

/** A `${CLAUDE_PLUGIN_ROOT}` or `${CLAUDE_PROJECT_DIR}` path as Claude Code makes it for `name`. */
const resolved = (name: string, value: unknown): string =>
  path.resolve(String(value).split(PLUGIN_ROOT).join(folderOf(name)).split(PROJECT_DIR).join(ROOT))

const marketplace = json(path.join(MARKETPLACE, ".claude-plugin/marketplace.json"))
const PLUGINS = ["relay-claude-typescript", ...Object.keys(WINDOW_ONLY)]

describe("the plugins as Claude Code reads them", () => {
  it("runs the relay with Node in front of the workspace's TypeScript 7 for TypeScript", () => {
    const manifest = manifestOf("relay-claude-typescript")
    assert.equal(at(manifest, "lspServers", "typescript", "command"), "node")
    const args = at(manifest, "lspServers", "typescript", "args")
    const [conditions, main, link, typescript7, ...rest] = Array.isArray(args)
      ? args.map(String)
      : []
    // react-runtime/analysis read from its sources, as the workspace reads them.
    assert.equal(conditions, "--conditions=workspace-source")
    assert.equal(main, MAIN)
    assert.equal(resolved("relay-claude-typescript", main), RELAY)
    // The VS Code window's TypeScript 7 when its claude-link answers (port 8890, .mcp.json's).
    assert.equal(link, "--link=8890")
    assert.equal(typescript7, `${PROJECT_DIR}/node_modules/.typescript7/tsc`)
    assert.ok(
      fs.existsSync(resolved("relay-claude-typescript", typescript7)),
      "the root's postinstall makes the link",
    )
    assert.deepEqual(rest, ["--lsp", "--stdio"])
  })

  it("handles every TypeScript file the official TypeScript plugin did", () => {
    assert.deepEqual(
      at(manifestOf("relay-claude-typescript"), "lspServers", "typescript", "extensionToLanguage"),
      {
        ".ts": "typescript",
        ".tsx": "typescriptreact",
        ".js": "javascript",
        ".jsx": "javascriptreact",
        ".mts": "typescript",
        ".cts": "typescript",
        ".mjs": "javascript",
        ".cjs": "javascript",
      },
    )
  })

  it("runs the relay on the window alone for each other language, no server of its own", () => {
    Object.entries(WINDOW_ONLY).forEach(([name, [server, files]]) => {
      const manifest = manifestOf(name)
      assert.equal(at(manifest, "name"), name)
      assert.deepEqual(Object.keys(at(manifest, "lspServers") ?? {}), [server], name)
      assert.equal(at(manifest, "lspServers", server, "command"), "node")
      const args = at(manifest, "lspServers", server, "args")
      assert.deepEqual(
        Array.isArray(args) ? args.map(String) : [],
        ["--conditions=workspace-source", MAIN, "--link=8890"],
        name,
      )
      assert.equal(resolved(name, MAIN), RELAY)
      assert.deepEqual(at(manifest, "lspServers", server, "extensionToLanguage"), files, name)
    })
  })

  it("claims each file extension once", () => {
    const claimed = PLUGINS.flatMap((name) =>
      Object.values(at(manifestOf(name), "lspServers") ?? {}).flatMap((server) =>
        Object.keys(at(server, "extensionToLanguage") ?? {}),
      ),
    )
    assert.deepEqual(claimed, [...new Set(claimed)])
  })

  it("lists every plugin in the marketplace under its name, its source its folder", () => {
    const plugins = at(marketplace, "plugins")
    assert.ok(Array.isArray(plugins))
    assert.deepEqual(
      plugins.map((plugin) => at(plugin, "name")),
      ["dev-container", ...PLUGINS],
    )
    PLUGINS.forEach((name) => {
      const entry: unknown = plugins.find((plugin) => at(plugin, "name") === name)
      assert.equal(path.resolve(MARKETPLACE, String(at(entry, "source"))), folderOf(name))
    })
  })

  it("is installed by the container's setup", () => {
    const setup = fs.readFileSync(path.join(ROOT, ".devcontainer/bin/setup.sh"), "utf8")
    const installed = /for plugin in (?<names>[^;]+);/u.exec(setup)?.groups?.names?.split(" ")
    assert.deepEqual(installed, ["dev-container", ...PLUGINS])
  })
})

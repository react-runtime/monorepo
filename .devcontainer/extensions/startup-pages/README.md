# Startup Pages

This small VS Code extension opens web pages in editor tabs when the window starts, the
way VS Code opens `README.md` at startup. It skips a page when a tab already shows it,
which is usually a tab VS Code restored from the last session. It does nothing until
pages are configured:

```jsonc
"startupPages.pages": [
    { "url": "http://localhost:8765/", "title": "My app" }
]
```

In a dev container, put this under `customizations.vscode.settings` in
`devcontainer.json`, next to the extension's entry in `customizations.vscode.extensions`.

- **`url`:** the address to open.
- **`title`:** the page's `<title>`. VS Code's integrated browser labels a loaded page's tab
  with it. Without a title, no tab counts as loaded, so the page is opened afresh at every
  startup.
- **`probe`** (optional): the address polled until it answers 200. It defaults to `url`
  with `localhost` replaced by `127.0.0.1`, because a server bound to 127.0.0.1 alone
  refuses `localhost` when it resolves to `::1`.
- **`forward`** (optional, default `true`): wait for VS Code to forward the page's port to
  the local machine before opening it, which creates the forward. Set it to `false` for a
  port that reaches the local machine some other way, such as one Docker publishes (a
  dev container's `ports` in its compose file): then VS Code is not asked to forward it,
  and a restored tab can load the page as soon as the container is up.
- **`startup`** (optional, default `true`): open the page when the window starts. Set it to
  `false` for a page opened only by hand, from **Startup Pages: Open Page**; it is still
  listed there and its tab reloaded by **Startup Pages: Reload Page**. Such pages are left
  out when deciding whether the plain Simple Browser's one tab counts as the startup page
  (**Matching a tab** below).
- **`theme`** (optional): an address on the page's server that is told VS Code's color
  theme, as a JSON POST of `{"kind": "light"}` (or `"dark"`, `"high-contrast"`,
  `"high-contrast-light"`), once the server answers and again on every theme change. VS
  Code's browser tab reports the system's color scheme to a page, not VS Code's theme, so
  this is how a page can follow the theme. Startup or not, it is told. The extension also
  waits on the same address with a GET, answered `{"version": N, "kind": ...}` at once and,
  with `?since=N`, once the version is not `N` (or unchanged after a while), and tells the
  server again whenever it answers with no kind: a server that restarted, which starts with
  none, is told as soon as it answers, not at the theme's next change.
- **`space`** (optional): an address on the page's server that is told Space, as a JSON
  POST of `{"key": " "}`, when it is pressed in the page's integrated browser tab while VS
  Code, not the page, has the keyboard. That happens after a click on the tab's own
  toolbar, such as its reload button: the browser does not hand the page the keyboard
  back, so the page never sees the press. The keybinding fires only then (`browserFocused`,
  outside the address bar). Keys typed in the page itself stay with the page.
- **`focus`** (optional): an address on the page's server that the extension waits on for
  the page to ask for the keyboard. VS Code's toolbar buttons never take focus, so after a
  click on the tab's reload button the keyboard stays in the terminal or editor it was in.
  A page that wants it after such a reload asks its server, which answers this address's
  GET, `?since=N`, with `{"version": M}`, the count of requests, once it passes N (or
  unchanged after a while). On each new request the extension focuses the page's tab,
  which hands the page the keyboard.

It runs in the workspace's extension host, in the container.

- **Waiting:** it waits up to 20 minutes for each page's server to answer, and then (unless
  `forward` is off) for VS Code to forward its port to the local machine, before it opens
  the page. Pairing it with
  `"waitFor"` on the command that starts the server in `devcontainer.json` makes the window
  open only once the server is listening.
- **Opening:** it runs `simpleBrowser.show` only when no tab has loaded the page. VS Code's
  integrated browser takes over from there where it exists.
- **Stale tabs:** VS Code restores a page's tab before it forwards the port, so a restored
  tab can load only an error page even when the server is already up (a port Docker
  publishes, with `forward` off, avoids this). A tab labelled with
  the page's title has loaded it and is kept. Any other tab showing the page is closed and
  replaced with a fresh one, including the plain Simple Browser's tab, which never shows the
  title.
- **Matching a tab:** by the page's title, or by its port in a tab still labelled with the
  address. The plain Simple Browser labels its one tab "Simple Browser" whatever it shows,
  so that tab counts as the page only when a single page opens at startup. It also keeps only
  one tab, so with several pages it ends up showing only the last one opened.

- **Startup Pages: Open Page** opens a page by hand, with a pick list when there are several,
  as the startup open does: a tab that has loaded the page is brought to the front instead of a
  fresh one opened, a tab that has not is replaced, and a page whose server does not answer is not
  opened. The `open_page` tool does the same but leaves the keyboard where it is.
- **Startup Pages: Reload Page** reloads a page's tab, with the same pick list. It runs the
  integrated browser's own reload (`workbench.action.browser.reload`) on the tab, made the
  active editor of its group. Where that command is missing, the tab is replaced by a
  fresh one on the page's `url`. A Simple Browser tab is shown the page again, which
  reloads it, and with no tab the page is opened.
- `startupPages.openOnStartup` set to `false` turns the startup open off.
- Each decision, and the tabs it saw, is logged to the "Startup Pages" output.

## For Claude Code

The extension serves its pages to Claude Code as an MCP server on
`http://127.0.0.1:8891/mcp`, registered in the project's `.mcp.json` as `startup-pages`,
with the protocol code shared by every local extension (common-mcp's `src/mcp.ts`,
bundled into the extension):

- **`list_pages`**: each configured page, whether its server answers and whether a tab has
  loaded it.
- **`open_page`**: opens a page as at startup, unless a tab has loaded it; refused while its
  server does not answer.
- **`reload_page`**: reloads a page's tab as **Startup Pages: Reload Page** does; with no
  tab, opens the page.

No VS Code setting can open a URL at startup. Port forwarding's
`onAutoForward: "openPreview"` opened a new tab on every port forward, so a reload or a
server restart duplicated it. Only an extension can check which tabs are open.

## Building

The sources are TypeScript, in `src/`, checked against the Node VS Code's extension host runs, its
own Node 24 (`engines.node`), and the `vscode` module's types. Its MCP protocol is common-mcp's
`src/mcp.ts`, imported by the package's name and bundled with them, so the protocol code stays one
copy. Rolldown bundles them into one CommonJS file, `dist/extension.cjs`, the extension's `main`,
with the options in `rolldown.config.ts` (`rolldown -c`): unminified, every comment but a legal one
left out. The `.vsix` holds that file, `package.json`, this README and the licence alone
(`package.json`'s `files`).

```sh
pnpm run check     # tsc, ESLint, Prettier and node --test
pnpm run package   # builds dist/extension.cjs and writes startup-pages-<version>.vsix
```

No `.vsix` is committed: the dev container's `Dockerfile` builds every local extension from source. A change to the sources reaches a running container by `pnpm run package`, then `code --install-extension` of the `.vsix` in a VS Code terminal and **Developer: Restart Extension Host**; a rebuilt container has it anyway.

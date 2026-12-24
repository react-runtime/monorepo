# Claude Link

This small VS Code extension gives Claude Code the editor itself: its refactorings as tools, and its
language servers as Claude Code's TypeScript language server. It runs a server on `127.0.0.1:8890`:

- **`/mcp`**, the MCP server the project's `.mcp.json` registers as `claude-link`: the editor's
  own refactorings as tools, so a rename or a move changes exactly what the language servers say
  it should, instead of what a text search finds.
- **`/link`**, a WebSocket that the relays of
  relay-claude-common speak to instead of starting language servers of their own when this window
  has their folder open (the relay's `--link=8890`). Each request `{ id, method, params, text? }`
  is answered `{ id, result }` or `{ id, error }`, and every change of a file's diagnostics in the
  window is sent to every relay as `{ event: "changed", uris }`; the relay asks again the files it
  has open, so a server's report that comes after an answer, or an edit in VS Code, reaches Claude
  Code all the same. An upgrade is checked as a request to `/mcp` is (no browser's `Origin`, this
  server's own `Host`).
  - **Queries**: definitions, implementations, references, hovers, a document's and the
    workspace's symbols and the call hierarchy, through VS Code's commands for them
    (`src/link.ts`, in the protocol's shapes by `src/lsp.ts`).
  - **A TypeScript file's diagnostics**: asked of the TypeScript 7 server itself over an API
    session of claude-link's (syntactic, semantic, Effect's among them, and suggestions, of
    Claude Code's copy, laid over the server's snapshot when the server has not read it yet, so
    answered at once; VS Code's own reports cover files in tabs alone), with
    ESLint's and Oxlint's findings from the lint worker below (ESLint's typed rules on
    eslint-link's sessions; Oxlint run from the file's package on the file on disk, while the disk
    reads Claude Code's copy), and our rules' errors as eslint-link judges the file (its
    `eslint-link.findings` command). Nothing is opened in the window for it. A file gone from
    disk, which Claude Code may still hold open, has no diagnostics, answered at once. The files
    its imports resolve to are looked for on disk, and those gone are told to the snapshot the
    answer reads (`src/typescript.ts`), as the server hears of a deletion only from VS Code's
    watcher, a moment later. A file a relay was answered about whose imports lose a file
    afterwards (another agent's move or deletion) is told to that relay alone as changed, so it
    asks again, once every writer is done with the file and what it imports (none of them created
    or changed for 60 s, by anyone: VS Code's watcher, as Claude Code tells its language servers
    only of its Edit and Write tools' saves, not of what it writes through Bash) and the deletion
    settled for 2 s, and only if what was deleted is still gone and the file reads on disk as it
    was answered (`src/deletions.ts`). If the window goes away, the TypeScript relay starts
    TypeScript 7 itself and carries on, with TypeScript's errors and our rules' alone.
  - **Any other file's diagnostics** (relay-claude-vscode's: GraphQL, CSS, JSON, Markdown, HTML):
    answered at once with what VS Code holds of it, every extension's, the file opened in the
    window (no tab) so its servers read it; those that push (GraphQL's, markdownlint, flake8)
    report as it opens or changes, and their reports reach the relay as changes. Beside them,
    ESLint's findings from claude-link's own lint worker (`src/linter.ts`, `src/lintWorker.ts`,
    built to `dist/lintWorker.cjs`; Oxlint's too for JavaScript and TypeScript, each run 0.3 s
    and up to 180 MB, then gone): Claude Code's copy linted with the ESLint of the file's
    package, wherever its config lints it (CSS, JSON and HTML, and TypeScript above), in a child
    process forked with VS Code's Node, so a lint config's V8 settings and plugins stay out of the
    extension host, one for the window (about 0.37 GB with a package's config loaded, 0.54 GB once
    it linted TypeScript), ended after a minute with no file asked about and forked again by the
    next, `ESLINT_LINK_PORT` set so typed linting uses eslint-link's sessions. VS Code's own JSON,
    CSS and HTML servers and its ESLint and Oxc extensions are asked for their reports by VS Code,
    for files in an editor alone, so a file in none has none of theirs (Oxc's server pushes only
    to a client that cannot ask; VS Code's can, so it waits to be asked). Without the
    window, that relay refuses, and asks again on the next request.

Both answer through the language servers this window already runs (Pylance, TypeScript 7) with
the workspace's own settings. The protocol code is the one every local extension shares,
common-mcp's `src/mcp.ts`, bundled into the extension (Building, below).

| Tool                | What it does                                                                 |
| ------------------- | ---------------------------------------------------------------------------- |
| `rename_symbol`     | Renames an identifier everywhere it is referenced (VS Code's F2).            |
| `rename_file`       | Moves or renames a file or folder and updates the imports that name it.      |
| `code_actions`      | Lists the refactorings, quick fixes and source actions at a symbol or lines. |
| `apply_code_action` | Applies one of them by its title.                                            |

A location is a file, a 1-based line and the text on that line (`symbol`). Each tool that
writes takes `dry_run`, which shows every line it would write, numbered as the file would read.

## What gets written, and how

No edit goes through VS Code's save. This workspace formats on save and runs code actions on save
(black, organize imports, remove unused imports), and VS Code's own save of a refactoring
(`files.refactoring.autoSave`) runs them too: a rename made with F2 here reformatted both files it
touched and dropped an unused import. The extension asks the language server for the edits, writes
them into the files itself, as Claude's own edits are written, and waits until VS Code's copies read
the new text, so the language servers have it before the next call.

- **Unsaved changes.** A tool refuses to touch a file VS Code holds with unsaved changes. It
  also waits, up to 5 s, for VS Code to catch up with a file just changed on disk, so a
  rename right after one of Claude's edits works on the text Claude wrote.
- **TypeScript moves.** TypeScript's import updates for a move are asked for by renaming
  an import of the module (written in this extension's storage folder, outside the
  workspace), which gives TypeScript's own `getEditsForFileRename` over every project it has
  loaded, the moved file's own relative imports included. They are written to disk before
  the move. A folder moves this way only if it has an index module.
- **Python moves.** Pylance updates a Python move's imports as VS Code moves the file. The
  first time, VS Code asks whether to let Pylance make the changes ("Extension 'Pylance'
  wants to make refactoring changes with this file move"); **OK** with **Do not ask me
  again** stops it asking (your own moves in the Explorer included). VS Code saves those
  edits without the save actions, or leaves them unsaved; an unsaved one is saved here with
  VS Code's Save without Formatting, which needs the document briefly shown in a preview
  tab: it is closed again and the editor you had is shown again.
- **Code actions.** Only an action whose edits come with it is applied. One that works through
  a command (Pylance's Extract function, TypeScript's Move to file, anything that asks for
  input) is listed but refused. An extraction keeps its default name (`newLocal`,
  `newFunction`); `rename_symbol` names it afterwards.

## Limits

- It works while a VS Code window is connected to the container. With two windows on it,
  the second cannot take the port and serves nothing (its Output channel says so).
- A TypeScript rename or move reaches the projects TypeScript has loaded: the file's own
  project, and others whose files are open. Imports that go through a package name
  (`@react-runtime/core`) are not rewritten by a move.
- Language servers do not track paths in configs, docs, compose files, Dockerfiles,
  `sys.path` setups or `parents[N]` lookups. Those still need a search.

## Security

The server listens on 127.0.0.1 inside the container. It refuses a request with an `Origin`
header (any browser's), a `Host` other than `127.0.0.1:8890` or `localhost:8890`, and a
body that is not JSON. `devcontainer.json` tells VS Code never to forward the port.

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
pnpm run package   # builds dist/extension.cjs and writes claude-link-<version>.vsix
```

No `.vsix` is committed: the dev container's `Dockerfile` builds every local extension from source. A change to the sources reaches a running container by `pnpm run package`, then `code --install-extension` of the `.vsix` in a VS Code terminal and **Developer: Restart Extension Host**; a rebuilt container has it anyway. Its log is the **Claude Link** Output channel.

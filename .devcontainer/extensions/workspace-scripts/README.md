# Workspace Scripts

This small VS Code extension lists every npm script of the pnpm workspace's projects in
**Tasks: Run Task**, under `pnpm`, each as `<project>: <script>`, and adds **pnpm: Run Script
with Arguments…** to run one with arguments typed in.

VS Code's own npm task detection is off in this repository: it searches the whole workspace for
`package.json` files, honouring `files.exclude` alone, which is slow through Docker's file sharing. This extension
reads only the projects `pnpm-workspace.yaml` lists, and the root's `package.json`: a dozen files,
read afresh each time Run Task asks, so a script added to a `package.json` is listed at once.

- **The list:** every script of every project with scripts, the root first (labelled
  `workspace`), then `pnpm-workspace.yaml`'s order; a project's label is its package name
  without the `@react-runtime/` scope. A task's detail is the script's command line.
- **Declared tasks first:** a script `.vscode/tasks.json` already declares as an npm task
  (`"type": "npm"`, `"script"`, `"path"`), with its problem matcher or background pattern,
  is not listed again.
- **Running:** a task runs `pnpm run <script>` in its project's folder, in a terminal of its
  own. Scripts are run as they are; deploys and npm lifecycle scripts are listed too.
- **Arguments:** **pnpm: Run Script with Arguments…** picks a script, asks for its arguments
  as typed after `pnpm run <script>` in a terminal (shell quoting applies; no `--`, which pnpm
  hands on to the script), and runs it as a task. The last arguments typed for a script come
  back as the next default. A task with arguments can also be written in `tasks.json`:
  `{"type": "pnpm", "path": "packages/react-runtime-core", "script": "test",
"args": "--run"}`.
- **Globs:** `pnpm-workspace.yaml` entries are read as plain paths, `dir/*` (one level, each
  subfolder with a `package.json`) and `!path`; any other glob is left out and logged.
- What it read, left out or could not parse goes to the "Workspace Scripts" output.

It runs in the workspace's extension host, in the container.

## Building

The sources are TypeScript, in `src/`, checked against the Node VS Code's extension host runs, its
own Node 24 (`engines.node`), and the `vscode` module's types. Rolldown bundles them into one
CommonJS file, `dist/extension.cjs`, the extension's `main`, with the options in
`rolldown.config.ts` (`rolldown -c`): unminified, every comment but a legal one left out. The
`.vsix` holds that file, `package.json`, this README and the licence alone (`package.json`'s
`files`).

```sh
pnpm run check     # tsc, ESLint, Prettier and node --test
pnpm run package   # builds dist/extension.cjs and writes workspace-scripts-<version>.vsix
```

No `.vsix` is committed: the dev container's `Dockerfile` builds every local extension from source. A change to the sources reaches a running container by `pnpm run package`, then `code --install-extension` of the `.vsix` in a VS Code terminal and **Developer: Restart Extension Host**; a rebuilt container has it anyway.

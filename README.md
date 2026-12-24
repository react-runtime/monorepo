# react-runtime

Dependency injection for React on [Effect](https://effect.website) 4.

| Package | |
| --- | --- |
| [`@react-runtime/core`](packages/react-runtime-core) | Services declared per component, module and root, built in a scope tree of the app's runtime; effect-atom integration, testing helpers and a Vite plugin. |
| [`@react-runtime/lint`](packages/react-runtime-lint) | The lint rules for react-runtime compositions on TypeScript 7: a command line, an API and an opt-in ESLint plugin. |
| [`examples/hello-world`](examples/hello-world) | A minimal Vite app. |

Version 2 is a rewrite on Effect 4 and React 19; the 1.x API (Effect 3) is replaced. See
[the package README](packages/react-runtime-core/README.md) for the API.

## Development

The repository is a pnpm workspace (`pnpm@11`, Node 24 or later).

```sh
pnpm install
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

### Dev container

Open the repository in VS Code and pick **Dev Containers: Reopen in Container**. The image is built on your machine from `.devcontainer/` alone, with no login; the first build takes a few minutes. It brings Node, pnpm, GitHub's CLI, Claude Code, and this repository's own tooling, built from source:

- **`.devcontainer/extensions/`**: VS Code extensions. `claude-link` shares the window's language servers with Claude Code, `eslint-link` shows the TypeScript 7 rules in the editor, `claude-sessions` resumes sessions left open, `startup-pages` opens configured pages, `workspace-scripts` lists every package's scripts under **Run Task**, and `late-start` starts extensions that VS Code gave up on while its window was hidden.
- **`.devcontainer/plugins/`**: Claude Code plugins. `dev-container` holds the extensions' MCP servers and the hooks; the `relay-claude-*` plugins report the editor's errors to Claude Code.

They are private packages of the workspace, so `pnpm run check` covers them and nothing publishes them. Rebuild the container after changing one. Logins and caches are kept in Docker volumes named after the folder.

### Releasing

Push conventional commits to `master`: CI releases each package with semantic-release and publishes
it with npm's trusted publishing. A machine needs access to push to GitHub, and no npm login.

A **new public package** needs one step by hand first, as npm lets a package trust CI only once it
exists. The dev container says so when it opens. A maintainer with two-factor authentication on npm:

1. adds the package's folder to the `for pkg in` lists in `.github/workflows/ci.yml` and to the
   root's `release` script;
2. runs `pnpm run npm:setup`, which logs in to npm, publishes a placeholder and has the package
   trust `ci.yml`, asking before each;
3. releases from CI **within two days**: a trust setting not used by then expires. Then, or when npm
   says one exists already: `npm trust list <package>`, `npm trust revoke <package> --id <id>`, and
   run the setup again.

## Licence

MIT, see [LICENSE.md](LICENSE.md).

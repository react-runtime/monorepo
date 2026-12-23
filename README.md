# react-runtime

Dependency injection for React on [Effect](https://effect.website) 4.

| Package | |
| --- | --- |
| [`@react-runtime/core`](packages/core) | Services declared per component, module and root, built in a scope tree of the app's runtime; effect-atom integration, testing helpers and a Vite plugin. |
| [`@react-runtime/lint`](packages/lint) | The lint rules for react-runtime compositions on TypeScript 7: a command line, an API and an opt-in ESLint plugin. |
| [`examples/hello-world`](examples/hello-world) | A minimal Vite app. |

Version 2 is a rewrite on Effect 4 and React 19; the 1.x API (Effect 3) is replaced. See
[the package README](packages/core/README.md) for the API.

## Development

The repository is a pnpm workspace (`pnpm@11`, Node 24 or later).

```sh
pnpm install
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

Releases are made by semantic-release from conventional commits on `master`.

## Licence

MIT, see [LICENSE.md](LICENSE.md).

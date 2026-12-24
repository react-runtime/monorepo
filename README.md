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

# @react-runtime/core

Dependency injection for React on [Effect](https://effect.website). A component declares the
services it uses. Each drawn instance of the component gets its own instance of them, built over
whatever the components above it provide, and its descendants can read it. The app's root services
are built once, by a root runtime the app makes. Everything lives in a scope tree in that runtime,
so a component always reaches the instance of its own subtree, never a sibling's.

```sh
npm install @react-runtime/core effect react
```

Peer dependencies: `effect` ^4.1.5 and `react` ^19.3.1. The `./atom` entry also needs
`@effect/atom-react`, and the `./vite` entry `vite`. The lint rules are a package of their
own, [`@react-runtime/lint`](https://www.npmjs.com/package/@react-runtime/lint), whose peers are
`@typescript/native` (TypeScript 7) and `effect`; its opt-in ESLint plugin also needs `eslint`,
`@typescript-eslint/utils` and `typescript`.
TypeScript users need `moduleResolution` set to `bundler`, `node16` or `nodenext`, as Effect 4
does.

## Where to go next

- [Defining a service](./services): declaring a service, what it carries, names and keys.
- [Composing and reading](./composing): providers, optional and module-scoped services, reading
  from above, the caller's props.
- [The root](./root): the root runtime and its services.
- [With effect-atom](./effect-atom): atoms, server rendering, props as atoms.
- [Testing](./testing): testing components, and drawing one alone with `standalone`.
- [Lint rules](./rules): every rule of `@react-runtime/lint`.
- [Tooling](./tooling): service keys, lint, ESLint, React refresh, working on the repo.

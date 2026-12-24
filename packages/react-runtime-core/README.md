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
own, [`@react-runtime/lint`](https://github.com/react-runtime/react-runtime/tree/master/packages/react-runtime-lint), whose peers are
`@typescript/native` (TypeScript 7) and `effect`; its opt-in ESLint plugin also needs `eslint`,
`@typescript-eslint/utils` and `typescript`.
TypeScript users need `moduleResolution` set to `bundler`, `node16` or `nodenext`, as Effect 4
does.

## Documentation

The guide lives at **[react-runtime.github.io/react-runtime](https://react-runtime.github.io/react-runtime/)**, and its sources are in
[`docs/`](docs/).

- [Defining a service](https://react-runtime.github.io/react-runtime/services): declaring a service, what it carries, names and keys
- [Composing and reading](https://react-runtime.github.io/react-runtime/composing): providers, optional and module-scoped services, reading from above, props
- [The root](https://react-runtime.github.io/react-runtime/root): the root runtime and its services
- [With effect-atom](https://react-runtime.github.io/react-runtime/effect-atom): atoms, server rendering, props as atoms
- [Testing](https://react-runtime.github.io/react-runtime/testing): testing components and drawing one alone with `standalone`
- [Lint rules](https://react-runtime.github.io/react-runtime/rules): every rule of `@react-runtime/lint`
- [Tooling](https://react-runtime.github.io/react-runtime/tooling): service keys, lint, ESLint, React refresh, working on the repo

## Rules

Each rule of `@react-runtime/lint` is documented under [Lint rules](https://react-runtime.github.io/react-runtime/rules):

- <a id="composition-order"></a>[`composition-order`](https://react-runtime.github.io/react-runtime/rules#composition-order)
- <a id="atom-service-depth"></a>[`atom-service-depth`](https://react-runtime.github.io/react-runtime/rules#atom-service-depth)
- <a id="atom-chain-depth"></a>[`atom-chain-depth`](https://react-runtime.github.io/react-runtime/rules#atom-chain-depth)
- <a id="no-plain-atoms"></a>[`no-plain-atoms`](https://react-runtime.github.io/react-runtime/rules#no-plain-atoms)
- <a id="no-root-services-in-pipes"></a>[`no-root-services-in-pipes`](https://react-runtime.github.io/react-runtime/rules#no-root-services-in-pipes)
- <a id="standalone-covers-descendants"></a>[`standalone-covers-descendants`](https://react-runtime.github.io/react-runtime/rules#standalone-covers-descendants)
- <a id="view-reads-own-services"></a>[`view-reads-own-services`](https://react-runtime.github.io/react-runtime/rules#view-reads-own-services)
- <a id="no-upstream-bound-services"></a>[`no-upstream-bound-services`](https://react-runtime.github.io/react-runtime/rules#no-upstream-bound-services)
- <a id="no-upstream-optional-services"></a>[`no-upstream-optional-services`](https://react-runtime.github.io/react-runtime/rules#no-upstream-optional-services)
- <a id="provided-above"></a>[`provided-above`](https://react-runtime.github.io/react-runtime/rules#provided-above)
- <a id="no-build-time-calls"></a>[`no-build-time-calls`](https://react-runtime.github.io/react-runtime/rules#no-build-time-calls)
- <a id="reads-in-requirements"></a>[`reads-in-requirements`](https://react-runtime.github.io/react-runtime/rules#reads-in-requirements)
- <a id="service-name"></a>[`service-name`](https://react-runtime.github.io/react-runtime/rules#service-name)
- <a id="unique-service-names"></a>[`unique-service-names`](https://react-runtime.github.io/react-runtime/rules#unique-service-names)
- <a id="atom-service-chain-info"></a>[`atom-service-chain-info`](https://react-runtime.github.io/react-runtime/rules#atom-service-chain-info)

## Licence

MIT, see [LICENSE.md](LICENSE.md).

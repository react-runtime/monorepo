# Tooling

- **Service keys**: `serviceKeys()`, from `@react-runtime/core/vite` ([Names and keys](./services#names-and-keys)), writes the keys
  of `Service`'s classes, so the Effect language service's key check (`deterministicKeys`) is for
  `Context.Service`'s own keys alone: give `keyPatterns` no `custom` target, which would ask the
  factories' name for a full key.
- **Lint rules**: `react-runtime-lint`, the command line of `@react-runtime/lint`, judges the rules
  reading types on TypeScript 7, its options read from each package's `react-runtime-lint` field;
  `analyze()` does the same from code.
- **ESLint**: `@react-runtime/lint/eslint`'s `configs.recommended` (or `composition()`) turns on
  the rules reading no types; the plugin, its default export, holds every rule, those reading types
  answered by the bridge, for a config that turns them on.
- **React refresh**: count `pipe`, `withComponentProviders` and `withRootProviders` as making
  components, as `eslint-plugin-react-refresh`'s `extraHOCs` does.

To work on the packages themselves, in a clone of
[github.com/react-runtime/react-runtime](https://github.com/react-runtime/react-runtime): `pnpm install`,
then `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build` (the runtime's build generates
`.generated/serviceRuntime.d.ts` first).

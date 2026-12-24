# @react-runtime/common-eslint-config

The lint rules every TypeScript project of this workspace uses, defined once (`src/index.ts`, which
Node runs as it is). Private: not published. A package's `eslint.config.ts` composes the layers it
needs (`strict`, `javascript()`, `typescript(root)`, `react()`, `imports(root)`, `node()`,
`browser()`, `tests()`, `json()`, `prettier`, …) and adds only what is its own.

A package's `lint` is three runs:

- `oxlint` (`oxlint.config.ts`): the rules Oxlint implements, converted from the ESLint layers.
  Silence one with `oxlint-disable-next-line <rule> -- <why>`.
- `eslint`: the rest. Silence one with `eslint-disable-next-line <rule> -- <why>`.
- `workspace-analyze` (`analyze.config.ts`): `no-restricted-paths` and `immutable-data` on
  TypeScript 7. Silence one with `workspace-analyze-disable-next-line <rule> -- <why>`.

Findings older than the rules are in `eslint-suppressions.json` and `analyze-suppressions.json`,
which should only shrink: after fixing one, run the tool with `--prune-suppressions`.

The workspace's own rules are prefixed `workspace/` (`react-runtime/` is @react-runtime/lint's):

## no-module-state

A module holds constants alone: see `src/state.ts`.

## no-foreign-mutation

Only a class's own members change its instances: see `src/state.ts`.

## component-view-name

A component file's view is named after the file: see `src/component.ts`.

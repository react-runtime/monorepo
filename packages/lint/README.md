# @react-runtime/lint

Lint rules for apps built on [`@react-runtime/core`](https://www.npmjs.com/package/@react-runtime/core).
They check the drawn component tree's types: a service read from above that nothing provides, a
story that does not cover its descendants, an atom chain that reaches too far, and so on. The rules
run on TypeScript 7's API.

```sh
npm install -D @react-runtime/lint @typescript/native@npm:typescript@~7.1.2 effect
```

Peer dependencies: `@typescript/native` (TypeScript 7.1, installed under that name) and `effect`
^4.1.5. The `./eslint` entry also needs `eslint` ^9 or ^10, `@typescript-eslint/utils` ^8 and
`typescript` ~6.0. Those three are optional.

## The command line

`react-runtime-lint` is the main route, for `lint` scripts and CI.

```sh
react-runtime-lint                      # the package holding the current folder
react-runtime-lint src/modules/Board    # the files under a folder
react-runtime-lint packages/app packages/ui
```

It opens each package's projects (its `tsconfig.json`, or the projects its `references` name),
judges every own file and prints the findings as ESLint's stylish output. It exits with 1 on a
finding, 2 on an unused suppression or a failed run, and 0 otherwise.

| Flag | What it does |
| --- | --- |
| `--server <address>` | Use a running TypeScript 7 server (see Backends). `REACT_RUNTIME_LINT_SERVER` sets it too. |
| `--server-required` | Fail when that server cannot be reached, rather than using a fresh one. |
| `--suppress-all` | Write every finding to the suppressions file. |
| `--suppress-rule <rule>` | Write one rule's findings to it. Repeatable. |
| `--prune-suppressions` | Remove the suppressions nothing uses any more. |
| `--pass-on-unpruned-suppressions` | Do not fail on unused suppressions. |

### Options, and rules off for some files

A package sets the rules' options in its `package.json`, under `react-runtime-lint`. The same field
turns rules off for some files: globs from the package's folder, and the rules by their full names.

```json
"react-runtime-lint": {
  "atoms": { "maxServices": 5, "maxDepth": 5 },
  "singletons": ["src/services/**"],
  "off": [{ "files": ["src/**/*.test.{ts,tsx}"], "rules": ["react-runtime/unique-service-names"] }]
}
```

### Directives

A comment first on its line silences rules by their full names, comma-separated, with a reason
after `--`:

```ts
// react-runtime-lint-disable-next-line react-runtime/no-upstream-bound-services -- on purpose
const channel = yield* RadioChannel
```

`react-runtime-lint-disable-next-line` covers the next line that holds code. Lines holding only a
comment are passed over, so it stacks with `// @ts-expect-error`. `react-runtime-lint-disable`, in
a comment before any code, covers the whole file. A directive that silences nothing is reported, as
`react-runtime-lint/unused-directive`.

### Bulk suppressions

`react-runtime-lint-suppressions.json`, in the package's folder, uses ESLint's suppressions format
and rules. A file's findings of a rule are suppressed while there are no more than its count. Once
there are more, all of them are reported. An entry nothing uses fails the run until you prune it.

## Backends

Each run needs a TypeScript 7 server. There are three ways to get one.

1. **A fresh server** (the default). The run starts its own `tsc`, and stops it when done.
2. **An address** (`--server`, or `server` in the API). This is the socket path or Windows named
   pipe of an API session on a server that is already running. A language server hands one out for
   `custom/initializeAPISession`. The run opens its session there and closes it when done. It never
   starts or stops the server. TypeScript 7 takes one connection per address, so hand out a new one
   for each run.
3. **A connection** (`connect` in the API). A function that answers an `API` connected to your
   server. The run disposes of the snapshots it took and leaves the connection open.

If the address or `connect` fails, the run prints one warning line and falls back to a fresh
server. With `--server-required` (`serverRequired: true`) it fails instead.

### If you run the server

With an address or a connection, the server is yours. You start it, you keep it alive and you stop
it. You must also tell it about file changes. TypeScript 7.1's language server does not watch files
on Linux without an editor, and the run sends no change notices itself. Send
`workspace/didChangeWatchedFiles` for every file created, changed or deleted. The run always asks
for fresh programs (`ensurePrograms: true`), so a change the server has been told about is seen.

## The API

```ts
import { analyze } from "@react-runtime/lint"

const { findings, packages } = await analyze({
  files: ["src"], // files and folders; the current package unset
  cwd: process.cwd(), // where `files` are read from
  options: { atoms: { maxServices: 5 } }, // replaces each package's `react-runtime-lint` field
  directives: true, // apply react-runtime-lint-disable comments
  server: process.env.REACT_RUNTIME_LINT_SERVER, // or connect: async () => myApi
  serverRequired: false,
  warn: (line) => console.warn(line), // where the fallback warning goes
})
```

`findings` have the rule's full name, the file and the place (lines and characters from 0).
`packages` lists every package judged with all its judged files. Suppressions are the command
line's.

The root entry also exports `rules`, a rule set for a host that runs rule sets over a TypeScript 7
project, and `analysis` and `trees`, which judge one project.

## ESLint (opt-in)

`@react-runtime/lint/eslint` is an ESLint plugin. Use it to see findings in an editor's ESLint, or
with ESLint's disable comments and severities. It is slower than the command line.

```ts
// eslint.config.ts
import reactRuntime from "@react-runtime/lint/eslint"

export default [
  reactRuntime.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      "react-runtime/provided-above": "error",
      "react-runtime/no-upstream-bound-services": "error",
    },
  },
]
```

`configs.recommended` (the same as `composition()`) registers the plugin as `react-runtime`. It
turns on the three rules that need no types: `composition-order`, `service-name` and
`no-plain-atoms`. They run on ESLint's own syntax trees. The rules that read types are off. Turn
them on, and a worker thread judges each file on TypeScript 7 for them. Their names are the same as
the command line's. ESLint's parser needs no type information for them. They take no ESLint
options: they read the package's `react-runtime-lint` field. They ignore the
`react-runtime-lint-disable` comments; use `eslint-disable` comments in ESLint.

The bridge uses a fresh server by default. `settings["react-runtime"]` can change that:

```ts
settings: {
  "react-runtime": {
    server: "/path/to/session.sock", // REACT_RUNTIME_LINT_SERVER unset
    serverRequired: false,
    connect: "./tools/connect.mjs", // a module whose default export answers an API
    info: true, // atom-service-chain-info reports (for an editor)
  },
}
```

`connect` names a module, not a function. ESLint's rules run in one thread and TypeScript 7 in
another, and a function cannot cross between them. The path is read from ESLint's working folder.

### `--cache`

ESLint caches a file's results while its text and the config stay the same. These rules also
depend on other files: removing a provider from a parent breaks a child. Put `fingerprint(roots)`
in the config's settings to make the cache see those changes:

```ts
import { fingerprint } from "@react-runtime/lint/eslint"

export default [
  // ...
  { settings: { "react-runtime/files": fingerprint(["src"]) } },
]
```

The trade-off: any change under those roots re-lints every file. The cache then only helps when
nothing changed.

## Rules

| Rule | Command line and API | ESLint |
| --- | --- | --- |
| `provided-above` | yes | bridge |
| `no-upstream-bound-services` | yes | bridge |
| `no-upstream-optional-services` | yes | bridge |
| `standalone-covers-descendants` | yes | bridge |
| `atom-service-depth` | yes | bridge |
| `atom-chain-depth` | yes | bridge |
| `atom-service-chain-info` | information, `info: true` | bridge, under `info: true` |
| `no-root-services-in-pipes` | yes | bridge |
| `unique-service-names` | yes | bridge |
| `view-reads-own-services` | yes | bridge |
| `no-unread-declarations` | yes | bridge |
| `reads-in-requirements` | yes | bridge |
| `no-build-time-calls` | yes | bridge |
| `composition-order` | no | ESLint only |
| `service-name` | no | ESLint only |
| `no-plain-atoms` | no | ESLint only |

Each rule is documented in
[the react-runtime README](https://github.com/react-runtime/react-runtime/blob/master/packages/core/README.md#composition-order),
under its own name.

## Licence

MIT, see [LICENSE.md](LICENSE.md).

// The ESLint rules every TypeScript project of the workspace lints with, defined once. Every plugin's whole rule set is on (core's, typescript-eslint's, unicorn's, regexp's,
// Vitest's, @eslint-react's, Testing Library's, import-x's, react-hooks', @eslint/css's), less
// EXCLUDED below, each rule there with the reason it is out. Each project's eslint.config.ts
// composes the layers it needs, in this order, and adds only what is its own (its ignores, its
// globals, its framework's plugins):
//
//   strict, javascript(), typescript(root), react(), imports(root), node(), browser(),
//   tests(), nodeTests(), css(), prettier
//
// Where the code runs has its own layer: node for what Node runs (eslint-plugin-n's whole set,
// against the Node its package.json's engines names), browser for what browsers run (Baseline
// "widely available", as css's use-baseline holds the stylesheets to; no Node module; no global a
// typo reaches). Code a Cloudflare Worker runs takes neither: workerd is neither Node nor a
// browser, and TypeScript's workers-types say what it has.
//
// Every rule here is an error: a project's `lint` runs `eslint . --max-warnings 0`.

import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import v8 from "node:v8"
import cssPlugin from "@eslint/css"
import jsonPlugin from "@eslint/json"
import htmlPlugin from "@html-eslint/eslint-plugin"
import js from "@eslint/js"
import eslintReact from "@eslint-react/eslint-plugin"
import { fixupPluginRules } from "@eslint/compat"
import vitest from "@vitest/eslint-plugin"
import prettierOff from "eslint-config-prettier/flat"
import {
  createTypeScriptImportResolver,
  defaultConditionNames,
} from "eslint-import-resolver-typescript"
import { importX } from "eslint-plugin-import-x"
import jsxA11y from "eslint-plugin-jsx-a11y-x"
import filenameExport from "eslint-plugin-filename-export"
import reactPlugin from "eslint-plugin-react"
import reactHooks from "eslint-plugin-react-hooks"
import { reactRefresh } from "eslint-plugin-react-refresh"
import regexp from "eslint-plugin-regexp"
import testingLibrary from "eslint-plugin-testing-library"
import unicorn from "eslint-plugin-unicorn"
import confusingBrowserGlobals from "confusing-browser-globals"
import functional from "eslint-plugin-functional"
import type { ESLint, Linter } from "eslint"
import baselineJs from "eslint-plugin-baseline-js"
import n from "eslint-plugin-n"
import globals from "globals"
import { configs as typescriptEslint } from "typescript-eslint"
import { apiOptions } from "./eslintLink.ts"
import { plugin as workspacePlugin } from "./plugin.ts"
import { moduleFolders, SOURCES, TYPESCRIPT } from "./modules/rules/index.ts"

export { SOURCES, TYPESCRIPT } from "./modules/rules/index.ts"

// V8 collects ESLint's old space once it holds 1.5x what was in use after the last collection,
// not the default's ~4x, so each linted file's trees and types do not pile up uncollected. Set
// here, every ESLint that loads the config has it (each package's lint, CI, VS Code's ESLint
// server); Node refuses the flag in NODE_OPTIONS, and set after start it works as on the command
// line.
v8.setFlagsFromString("--heap-growing-percent=50")

export { default as globals } from "globals"

/** A layer: the configs a project's eslint.config.ts spreads into its own. */
export type Layer = Array<Linter.Config>

/**
 * `value` frozen, typed as it is: ESLint's config types ask for mutable arrays and objects (a
 * layer, a `files` list), though ESLint only reads a config, so the module's constants below are
 * frozen (the state rule) and still go where those types ask, in each project's eslint.config.ts.
 */
function frozen<T extends object>(value: T): T {
  return Object.freeze(value)
}

export const TESTS = frozen(["**/*.test.{js,mjs,ts,tsx}", "**/test/**/*.{js,mjs,ts,tsx}"])

/**
 * The rules left out of the plugins' whole sets, by why (measured on every project the day the
 * sets came on: what each would find, what it would cost).
 */
export const EXCLUDED = Object.freeze({
  // One of two rules that cannot both hold, the other kept: no-ternary (unicorn's prefer-ternary),
  // one-var and sort-vars (one declaration a line), sort-imports (import-x's order), no-eq-null
  // (`== null`, the one loose equality eqeqeq allows), default-case (switch-exhaustiveness-check),
  // the core's no-nested-ternary and no-negated-condition (unicorn's), require-unicode-regexp and
  // prefer-named-capture-group (regexp's), no-duplicate-imports (a type import beside a value one),
  // import-x's three export styles (the code exports by name, default only where a framework asks)
  // and its top-level type imports (the inline `import { type A, B }`), Vitest's two rules on
  // importing its globals (none runs with globals, TypeScript refuses one not imported, and the
  // importing rule's fix imported from vitest what @effect/vitest gave), the `v` flag (the `u`
  // flag's rule kept: browsers a site serves lack `v`), unicorn's arrow return style (core's
  // arrow-body-style kept: their fixes undid each other), Vitest's boolean matchers both ways
  // (truthy and falsy weaken a boolean's check; the strict ones' fix turned a string's toBeTruthy
  // into toBe(true), failing two tests), and consistent-return (every finding an exhaustive switch
  // whose cases all return, an Effect generator's `return yield*`, a React effect returning its
  // cleanup on one path), typescript-eslint's member order (unicorn's kept, in JavaScript too: the
  // two put a class's private methods on opposite sides of its public ones), and Testing Library's
  // implicit assertion (the explicit kept: `expect(getByText(…)).toBeInTheDocument` says what it
  // checks, and each refuses the other's form), and unicorn's useless recursion (the state rule's
  // no-foreign-mutation kept: outside a class a function reassigns nothing, so it walks a chain by
  // recursion, which that rule would turn back into a loop), and unicorn's no-array-reduce (the
  // state rule kept: a function outside a class changes nothing, so reduce is how it accumulates,
  // where recursion or a class was all that rule left it), unicorn's no-for-each
  // (eslint-plugin-functional's no-loop-statements kept: with `for` and `for…of` refused, forEach
  // is how a side effect runs per element), unicorn's no-array-callback-reference (functional's
  // prefer-tacit kept: it passes a function as it is only when the function declares exactly the
  // arguments the arrow handed it, the index leak unicorn's rule guards against), and functional's
  // no-mixed-types (a type holding data and functions both is a React component's props with their
  // callbacks, or a record carrying functions as values, FP's own way of passing behaviour).
  contradiction: Object.freeze([
    "unicorn/no-useless-recursion",
    "unicorn/no-array-reduce",
    "unicorn/no-for-each",
    "unicorn/no-array-callback-reference",
    "functional/no-mixed-types",
    "no-ternary",
    "func-style",
    "one-var",
    "sort-vars",
    "sort-imports",
    "no-eq-null",
    "default-case",
    "no-nested-ternary",
    "no-negated-condition",
    "require-unicode-regexp",
    "prefer-named-capture-group",
    "no-duplicate-imports",
    "import-x/no-named-export",
    "import-x/no-default-export",
    "import-x/prefer-default-export",
    "import-x/consistent-type-specifier-style",
    "import-x/no-namespace",
    "import-x/avoid-namespace-import",
    "vitest/no-importing-vitest-globals",
    "vitest/prefer-importing-vitest-globals",
    "unicorn/consistent-arrow-return-style",
    "vitest/prefer-to-be-truthy",
    "vitest/prefer-to-be-falsy",
    "vitest/prefer-strict-boolean-matchers",
    "regexp/require-unicode-sets-regexp",
    "consistent-return",
    "@typescript-eslint/consistent-return",
    "@typescript-eslint/member-ordering",
    "testing-library/prefer-implicit-assert",
  ]),
  // The repository's structure and conventions: a module's index.ts is its one entry (barrels,
  // parent and internal paths are how modules are reached; a parent's path is written as the
  // package's own `#/` alias, which no-restricted-imports holds in imports, as import-x's
  // no-relative-parent-imports judges where an import resolves and refused the aliases too),
  // imports name their `.ts` extensions, workers and scripts use Node and CommonJS where they run
  // there, a stylesheet is imported for its effect; comments are prose as written (capitals,
  // wrapping, asterisks, their words); Effect's constructors are capitalised, its schemas a const
  // and a type of one name; `_` marks an unused name, `void` a promise left to run; a script ends
  // its process with its exit code and awaits at its top; TypeScript's module setting decides
  // whether an import names its extension (NodeNext: it must; a bundler's: it may not); no package
  // is published from its sources, so nothing is "unpublished".
  structure: Object.freeze([
    "import-x/avoid-barrel-files",
    "import-x/avoid-importing-barrel-files",
    "unicorn/no-barrel-files",
    "import-x/no-internal-modules",
    "import-x/no-relative-parent-imports",
    "import-x/extensions",
    "import-x/group-exports",
    "import-x/exports-last",
    "import-x/no-unresolved",
    "import-x/no-nodejs-modules",
    "import-x/no-commonjs",
    "import-x/unambiguous",
    "import-x/no-unassigned-import",
    "import-x/dynamic-import-chunkname",
    "capitalized-comments",
    "no-inline-comments",
    "unicorn/no-manually-wrapped-comments",
    "unicorn/comment-content",
    "unicorn/single-line-block-comment-style",
    "unicorn/no-asterisk-prefix-in-documentation-comments",
    "new-cap",
    "@typescript-eslint/no-redeclare",
    "no-underscore-dangle",
    "no-void",
    "no-console",
    "no-empty-function",
    "strict",
    "no-implicit-globals",
    "unicorn/no-top-level-assignment-in-function",
    "unicorn/prefer-module",
    "unicorn/no-process-exit",
    "unicorn/prefer-top-level-await",
    "unicorn/no-keyword-prefix",
    "n/no-process-exit",
    "n/no-top-level-await",
    "n/file-extension-in-import",
    "n/no-unpublished-import",
    "n/no-unpublished-require",
    "n/no-unpublished-bin",
  ]),
  // Formatting, Prettier's.
  formatting: Object.freeze([
    "curly",
    "unicorn/indent",
    "vitest/padding-around-all",
    "vitest/padding-around-expect-groups",
    "vitest/padding-around-test-blocks",
    "vitest/padding-around-after-each-blocks",
    "vitest/padding-around-before-each-blocks",
    // HTML's layout: Prettier writes the attributes, indents, quotes, closing tags
    // and empty lines of the .html files.
    "html/attrs-newline",
    "html/element-newline",
    "html/indent",
    "html/no-extra-spacing-tags",
    "html/no-extra-spacing-text",
    "html/no-multiple-empty-lines",
    "html/no-trailing-spaces",
    "html/quotes",
    "html/require-closing-tags",
  ]),
  // A change of a contract or of behaviour: null is GraphQL's, JSON's and React's (refs);
  // snake_case names are the servers' fields; an `on…` handler replaced is not a listener
  // added; abbreviations renamed would rename names others read; `undefined` is how an optional
  // field is left out (exactOptionalPropertyTypes); names follow no one convention to enforce;
  // a package's default export is imported by the name its documentation gives it (`react()`
  // for Vite's React plugin, not its own `viteReactWithPreamble`); a server, a script and CI
  // are configured through the environment (process.env).
  contract: Object.freeze([
    "unicorn/no-null",
    "camelcase",
    "unicorn/prefer-add-event-listener",
    "unicorn/name-replacements",
    "no-undefined",
    "@typescript-eslint/naming-convention",
    "import-x/no-rename-default",
    "n/no-process-env",
    "html/id-naming-convention",
  ]),
  // Tags for search engines and link previews: any HTML linted is a shell nothing indexes.
  pages: Object.freeze(["html/require-meta-description", "html/require-open-graph-protocol"]),
  // Thresholds and tastes with no measure behind a value: magic numbers, name lengths, key order,
  // sizes and counts, return types written where TypeScript infers them, readonly on every
  // parameter, test timeouts and assertion counts, file-name cases (components are PascalCase, the
  // rest kebab- or camelCase), a sync read where a script or a tool reads a small file once (52
  // across the Node code, each in sequence with what follows it), and eslint-plugin-functional's
  // types deeply readonly (every parameter, return and variable, and every declared type: 4,142 and
  // 167 findings).
  taste: Object.freeze([
    "functional/prefer-immutable-types",
    "functional/type-declaration-immutability",
    "no-magic-numbers",
    "@typescript-eslint/no-magic-numbers",
    // Key and attribute order: a package.json's and a tsconfig's keys are in the
    // order their tools document, an element's attributes as written; an element depth.
    "json/sort-keys",
    "html/sort-attrs",
    "html/max-element-depth",
    "id-length",
    "sort-keys",
    "func-names",
    "max-lines",
    "max-lines-per-function",
    "max-statements",
    "max-params",
    "@typescript-eslint/max-params",
    "max-depth",
    "complexity",
    "max-classes-per-file",
    "unicorn/max-nested-calls",
    "unicorn/try-complexity",
    "import-x/max-dependencies",
    "vitest/max-expects",
    "no-plusplus",
    "no-continue",
    "no-bitwise",
    "init-declarations",
    "no-use-before-define",
    "@typescript-eslint/no-use-before-define",
    "@typescript-eslint/explicit-function-return-type",
    "@typescript-eslint/explicit-member-accessibility",
    "@typescript-eslint/prefer-readonly-parameter-types",
    "unicorn/consistent-boolean-name",
    "unicorn/filename-case",
    "vitest/prefer-expect-assertions",
    "vitest/require-test-timeout",
    "vitest/no-hooks",
    "vitest/require-hook",
    "vitest/require-top-level-describe",
    "n/no-sync",
  ]),
  // APIs newer than browsers a site serves: Temporal, Uint8Array's base64, iterator helpers and
  // Iterator.concat, Error.isError (whose fix also lost TypeScript's narrowing).
  runtime: Object.freeze([
    "unicorn/prefer-temporal",
    "unicorn/prefer-uint8array-base64",
    "unicorn/prefer-iterator-helpers",
    "unicorn/prefer-iterator-concat",
    "unicorn/prefer-iterator-to-array",
    "unicorn/prefer-error-is-error",
  ]),
  // The React Compiler's notices of what it cannot compile yet, not faults of the code.
  compiler: Object.freeze(["react-hooks/todo", "react-hooks/invariant"]),
  // A heuristic that refused only correct code: require-atomic-updates (a name read before an
  // await and written after) flagged 21 writes across the tree, every one state settled after
  // its await (a flag cleared in `finally`, a cache filled, state behind a token's check, a
  // local `let`), not one an update lost.
  unsound: Object.freeze(["require-atomic-updates"]),
  // A rule another kept rule already enforces: TypeScript resolves every import (n's missing
  // imports), import-x's no-extraneous-dependencies holds the declared packages, unicorn's
  // prefer-node-protocol the `node:` prefix; typescript-eslint's array-type the readonly array's
  // form (functional's readonly-type) and method-signature-style a member's (functional's
  // prefer-property-signatures); typescript-eslint's no-deprecated every use of a deprecated name,
  // imports included, from types (import-x's no-deprecated, among the costliest rules).
  repeat: Object.freeze([
    "functional/readonly-type",
    "functional/prefer-property-signatures",
    "import-x/no-deprecated",
    "n/no-missing-import",
    "n/no-missing-require",
    "n/no-extraneous-import",
    "n/no-extraneous-require",
    "n/prefer-node-protocol",
  ]),
  // eslint-plugin-functional's rules on statements and exceptions (of the plugin's presets: its
  // other paradigms', no `let` and no mutation, no loops and the tacit style taken, these not): an
  // `if`, a call made for its effect, a function returning nothing or taking no parameter, `throw`,
  // `try` and Promise.reject are how Node's, React's and Effect's own code is written (an Effect's
  // thunk, a React handler, a test's expect, a script's exit), and the plugin takes no form of
  // them.
  statements: Object.freeze([
    "functional/no-conditional-statements",
    "functional/no-expression-statements",
    "functional/no-return-void",
    "functional/functional-parameters",
    "functional/no-throw-statements",
    "functional/no-try-statements",
    "functional/no-promise-reject",
  ]),
  // Cost without a finding: import-x's namespace check (7 s over the workspace) repeats
  // TypeScript's; a rule that cannot run without a pattern no project has (test ids).
  cost: Object.freeze(["import-x/namespace", "testing-library/consistent-data-testid"]),
})

const EXCLUDED_RULES: ReadonlyArray<string> = Object.values(EXCLUDED).flat()
const isOff = (setting: Linter.RuleEntry): boolean => {
  const level: unknown = Array.isArray(setting) ? setting[0] : setting
  return level === "off" || level === 0
}

/** A preset's rules, each an error: the warnings it marks would fail the lint all the same. */
function errors(rules: Partial<Linter.RulesRecord> | undefined): Linter.RulesRecord {
  return Object.fromEntries(
    Object.entries(rules ?? {}).flatMap(([rule, setting]): Array<[string, Linter.RuleEntry]> => {
      if (setting === undefined) return []
      if (isOff(setting)) return [[rule, setting]]
      return [[rule, Array.isArray(setting) ? ["error", ...setting.slice(1)] : "error"]]
    }),
  )
}

/** `key` of `value` when it is an object: the plugins' rules, read without trusting a shape. */
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined

/** Every rule of `plugin` for `language`, as `prefix/name`, but the deprecated and the excluded. */
function everyRule(
  plugin: { readonly rules?: Readonly<Record<string, unknown>> | undefined },
  prefix: string,
  language = "js/js",
): Linter.RulesRecord {
  return Object.fromEntries(
    Object.entries(plugin.rules ?? {})
      .filter(([, rule]) => {
        const deprecated = field(field(rule, "meta"), "deprecated")
        return deprecated === undefined || deprecated === false
      })
      .filter(([, rule]) => {
        const languages = field(field(rule, "meta"), "languages")
        return !Array.isArray(languages) || languages.includes(language) || languages.includes("*")
      })
      .map(([name]) => `${prefix}/${name}`)
      .filter((id) => !EXCLUDED_RULES.includes(id))
      .map((id): [string, Linter.RuleEntry] => [id, "error"]),
  )
}

/**
 * The excluded rules of the plugins named by `prefixes` ("" the core's), off: some come with a
 * preset a layer takes whole. A layer switches off only its own plugins' rules: ESLint refuses a
 * rule, even off, of a plugin no config gives the file.
 */
const excludedOff = (...prefixes: ReadonlyArray<string>): Linter.RulesRecord =>
  Object.fromEntries(
    EXCLUDED_RULES.filter((id) =>
      prefixes.includes(id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : ""),
    ).map((id): [string, Linter.RuleEntry] => [id, "off"]),
  )

/**
 * A stale eslint-disable or inline config fails the lint (ESLint 10 only warns of them), and no
 * package's generated files are linted: each package writes them into its untracked .generated/,
 * which ESLint's flat config would otherwise read, dot folders included.
 */
export const strict: Layer = frozen([
  frozen({ name: "workspace/generated", ignores: frozen(["**/.generated/"]) }),
  frozen({
    name: "workspace/strict",
    linterOptions: frozen({
      reportUnusedDisableDirectives: "error",
      reportUnusedInlineConfigs: "error",
    }),
  }),
])

/**
 * Every core rule, unicorn's and regexp's on `files` (every source file by default), less the
 * excluded, with the options the code takes.
 */
export function javascript(files: Linter.Config["files"] = SOURCES): Layer {
  return [
    {
      name: "workspace/javascript",
      files,
      plugins: { unicorn, regexp },
      rules: {
        ...errors(js.configs.all.rules),
        ...everyRule(unicorn, "unicorn"),
        ...everyRule(regexp, "regexp"),
        ...excludedOff("", "unicorn", "regexp"),
        eqeqeq: ["error", "always", { null: "ignore" }],
        // An arrow returning undefined types its result `undefined`, which ` => {}` (the rule's
        // fix) turns into void: an Effect's fallback typed by it broke.
        "unicorn/no-useless-undefined": ["error", { checkArrowFunctionBody: false }],
        // An Effect Atom of a mutation is named after the mutation it runs (createItemAtom), whose
        // verbs the rule lacks.
        "unicorn/no-non-function-verb-prefix": ["error", { ignore: ["Atom$"] }],
        "no-promise-executor-return": ["error", { allowVoid: true }],
      },
    },
  ]
}

/** The frameworks that keep a project's state their own way (React's hooks, Effect's
 * primitives and atoms): a project depending on one is checked for module-level state alone. */
const STATE_FRAMEWORKS: ReadonlyArray<string> = Object.freeze(["effect", "next", "react"])

/** The state rule's scope for the project at `root`, by what its package.json depends on. */
function stateScope(root: string): "all" | "module" {
  const manifest: unknown = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
  const used = [field(manifest, "dependencies"), field(manifest, "peerDependencies")]
  return used.some(
    (dependencies) =>
      typeof dependencies === "object" &&
      dependencies !== null &&
      STATE_FRAMEWORKS.some((name) => Object.hasOwn(dependencies, name)),
  )
    ? "module"
    : "all"
}

/**
 * Every typescript-eslint rule with type information, from the tsconfig files under `root`
 * (the project's folder, its config's import.meta.dirname), less the excluded, with the
 * options the code takes.
 */
/**
 * The classes TypeScript keeps, none of them state: those Effect asks for (its services and GraphQL
 * middleware, its schemas' and data's classes), a service made by a `Service<X>(key, make)`
 * factory, an abstract one (`Service<X, Shape>(key)`, written `abstract class` or not:), Effect's
 * own service class, and errors. TypeScript is functional, its state in Effect's primitives or
 * React's.
 */
const PLATFORM_CLASSES = String.raw`^(?:abstract class \w+ extends Service(?=<\s*\w+,\s*[\w.]+,?\s*>\(\))|class \w+ extends (?:(?:Context|ServiceMap)\.(?:Service|Tag|Reference|Key)|GraphQLMiddleware\.Service|Service(?=<\s*\w+(?:,\s*[\w.]+)?,?\s*>\(\))|Schema\.(?:TaggedError|TaggedClass|Class|TaggedRequest|ErrorClass)|Data\.(?:TaggedError|TaggedClass|Class|Error)|\w*Error))\b`

/**
 * Where ESLint's types come from: TypeScript 7, through typescript-eslint's experimental tsgo
 * backend, which starts @typescript/native's TypeScript 7 as its server: Effect's build, as the
 * root postinstall patches it (`effect-tsgo patch --typescript`). Its adapter is patched
 * (patches/@typescript-eslint__typescript-estree@8.76.0.patch, pnpm's patchedDependencies) where
 * the plugins ESLint runs read classic TypeScript's shapes (scope-manager's lib names,
 * functional's `target`, baseline-js's `escapedName` and getRootSymbols, unicorn's
 * getPromisedTypeOfPromise), and to take a caller's transport (`api`). TypeScript 6 stays its
 * parser. In VS Code's ESLint server it works on a session of the editor's own TypeScript 7
 * server, which eslint-link hands out (eslintLink.ts); its own server wherever none is.
 */
export const PROJECT_SERVICE = frozen({
  EXPERIMENTAL_backend: frozen({ type: "tsgo", api: apiOptions } as const),
})

export function typescript(root: string, files: Linter.Config["files"] = TYPESCRIPT): Layer {
  return [
    ...[typescriptEslint.all].flat().map((config): Linter.Config => {
      const typed = config as Linter.Config
      return { ...typed, files: typed.files ?? files }
    }),
    {
      name: "workspace/typescript",
      files,
      plugins: { workspace: workspacePlugin, functional },
      languageOptions: {
        // TypeScript 7's types (PROJECT_SERVICE).
        parserOptions: { projectService: PROJECT_SERVICE, tsconfigRootDir: root },
      },
      // Vitest's rules read types where there are some: a describe() titled by the function it
      // tests (valid-title) is known to be one.
      settings: { vitest: { typecheck: true } },
      rules: {
        ...excludedOff("@typescript-eslint"),
        "@typescript-eslint/no-unused-vars": [
          "error",
          { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
        ],
        "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
        // ReadonlyArray<A>, as Effect and the generated GraphQL operations write it.
        "@typescript-eslint/array-type": ["error", { default: "generic" }],
        // A string split into its code points ([...word], what Array.from(word) does), as
        // unicorn's prefer-spread writes it: the boards' letters; every other misused spread is
        // still refused.
        "@typescript-eslint/no-misused-spread": [
          "error",
          { allow: [{ from: "lib", name: "string" }] },
        ],
        // `import { type A, B }`, as the code writes a type beside a value.
        "@typescript-eslint/consistent-type-imports": [
          "error",
          { fixStyle: "inline-type-imports" },
        ],
        // State lives in instance fields, changed by its own class's members; every other variable
        // is a frozen constant (src/state.ts). A project on Effect, React or Next keeps state its
        // own way: there module-level state alone is checked.
        "workspace/no-module-state": ["error", { scope: stateScope(root) }],
        "workspace/no-foreign-mutation": ["error", { scope: stateScope(root) }],
        // eslint-plugin-functional's whole set less the excluded (its other paradigms', no `let`
        // and no mutation, no loops and the tacit style): no class but the platform's, no `this`,
        // no `let`, no data changed but a library's object through its own interface, no loop, no
        // function wrapped only to be called.
        ...everyRule(functional, "functional"),
        "functional/no-classes": ["error", { ignoreCodePattern: PLATFORM_CLASSES }],
        "functional/no-class-inheritance": ["error", { ignoreCodePattern: PLATFORM_CLASSES }],
        // Judged on TypeScript 7 by the generic rule set's immutable-data with these options
        // (modules/rules/immutableData.ts: its LIBRARY_TYPES, PROCESS_FACILITIES), which a package
        // names in its analyze.config.ts: the same findings, faster.
        "functional/immutable-data": "off",
      },
    },
  ]
}

// @eslint-react's whole set with type information, less the rules that repeat react-hooks'
// (its own way out turns react-hooks' off; react-hooks, the React team's, with the compiler's
// rules, stays the one).
/** `value`, which the plugin's own shape promises: a missing one is a plugin that changed. */
function present<T>(value: T | undefined, what: string): T {
  if (value === undefined)
    throw new Error(`@react-runtime/common-eslint-config: ${what} is missing`)
  return value
}

/**
 * eslint-plugin-react-perf's four rules: the package ships no declarations, so it is loaded as
 * ESLint's plugin (an ambient declaration would reach only the programs including it, and a
 * project type-checking its eslint.config reads this file from its own).
 */
// oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- an untyped package's export, ESLint's plugin at run time
const reactPerf = createRequire(import.meta.url)("eslint-plugin-react-perf") as ESLint.Plugin

/** filename-export's rules, declared with typescript-eslint's rule type, read as ESLint's plugin. */
// oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- typescript-eslint's RuleModule is ESLint's rule at run time; their declared types differ in the context's
const filenameExportPlugin = filenameExport as unknown as ESLint.Plugin

const REACT_X = present(
  [eslintReact.configs["all-type-checked"]].flat()[0],
  "@eslint-react's all-type-checked",
)
const REACT_X_REPEATS = Object.keys(
  present(
    [eslintReact.configs["disable-conflict-eslint-plugin-react-hooks"]].flat()[0]?.rules,
    "@eslint-react's react-hooks conflicts",
  ),
)
  .map((rule) => rule.replace("react-hooks/", ""))
  .filter((name) => Object.hasOwn(present(eslintReact.rules, "@eslint-react's rules"), name))
  .map((name): [string, Linter.RuleEntry] => [`@eslint-react/${name}`, "off"])

/**
 * React: every react-hooks rule on `files`; @eslint-react's whole set on the TypeScript files (it
 * reads types); jsx-a11y's strict rules (e18e's fork for ESLint 10) on JSX; every Testing Library
 * rule on the tests that render; react-refresh's for a Vite app when `refresh` is set, counting as
 * components what Effect's `pipe` and the app's own higher-order components (`hocs`) make: `export
 * const ItemPage = pipe(PageView, withServices(...))`. The order they go in a pipe is not checked
 * here.
 *
 * A component file holds one component, its named export named as the file, and its view named as
 * the file with View appended: react/no-multi-comp (eslint-plugin-react, whose peer range stops at
 * ESLint 9.7; the enhanced component, a higher-order component's call, is no component to it) and
 * filename-export's match-named-export, both written for ESLint 9 and calling context.getFilename,
 * which ESLint 10 removed (eslint-plugin-react as it detects React's version), so @eslint/compat's
 * fixupPluginRules gives it back to both and the workspace plugin's component-view-name (no plugin
 * has one). No function, object, array or element made in a render goes to a prop
 * (eslint-plugin-react-perf's four rules, the React Compiler beside them).
 */
export function react({
  files = ["**/*.{ts,tsx}"],
  refresh = false,
  hocs = [],
}: {
  readonly files?: Linter.Config["files"]
  readonly refresh?: boolean
  readonly hocs?: ReadonlyArray<string>
} = {}): Layer {
  const a11y = jsxA11y.configs.strict
  return [
    {
      name: "workspace/react-hooks",
      files,
      plugins: { "react-hooks": { meta: reactHooks.meta, rules: reactHooks.rules } },
      rules: { ...everyRule(reactHooks, "react-hooks"), ...excludedOff("react-hooks") },
    },
    {
      name: "workspace/react-x",
      files: ["**/*.{ts,tsx}"],
      ...(REACT_X.plugins && { plugins: REACT_X.plugins }),
      ...(REACT_X.settings && { settings: REACT_X.settings }),
      ...(REACT_X.languageOptions && { languageOptions: REACT_X.languageOptions }),
      rules: {
        ...errors(REACT_X.rules),
        ...Object.fromEntries(REACT_X_REPEATS),
        ...excludedOff("@eslint-react"),
      },
    },
    {
      name: "workspace/jsx-a11y",
      files: ["**/*.{tsx,jsx}"],
      plugins: a11y.plugins,
      languageOptions: a11y.languageOptions,
      rules: errors(a11y.rules),
    },
    {
      name: "workspace/testing-library",
      files: ["**/*.test.{tsx,jsx}"],
      plugins: { "testing-library": testingLibrary },
      rules: {
        ...everyRule(testingLibrary, "testing-library"),
        ...excludedOff("testing-library"),
        // Vitest runs here without globals, so Testing Library cannot register its own
        // afterEach cleanup: the tests call cleanup themselves.
        "testing-library/no-manual-cleanup": "off",
      },
    },
    {
      name: "workspace/react-component-files",
      files: ["**/*.{tsx,jsx}"],
      ignores: ["**/*.test.{tsx,jsx}", "**/test/**"],
      plugins: {
        react: fixupPluginRules(reactPlugin),
        "filename-export": fixupPluginRules(filenameExportPlugin),
        workspace: workspacePlugin,
      },
      settings: { react: { version: "detect" } },
      rules: {
        "react/no-multi-comp": "error",
        "filename-export/match-named-export": ["error", { casing: "strict" }],
        "workspace/component-view-name": "error",
      },
    },
    {
      name: "workspace/react-perf",
      files: ["**/*.{tsx,jsx}"],
      plugins: { "react-perf": reactPerf },
      rules: {
        "react-perf/jsx-no-new-function-as-prop": "error",
        "react-perf/jsx-no-new-object-as-prop": "error",
        "react-perf/jsx-no-new-array-as-prop": "error",
        "react-perf/jsx-no-jsx-as-prop": "error",
      },
    },
    {
      // React 19's ReactNode includes a Promise, so this rule took a component, and a render
      // callback, for functions returning promises and its fix made them async, which no client
      // component may be.
      name: "workspace/react-components",
      files: ["**/*.{tsx,jsx}"],
      rules: { "@typescript-eslint/promise-function-async": "off" },
    },
    ...(refresh
      ? [
          {
            ...reactRefresh.configs.vite({ extraHOCs: ["pipe", ...hocs] }),
            name: "workspace/react-refresh",
            files,
          },
        ]
      : []),
  ]
}

// TypeScript files' extensions and parser, without which no-cycle reads no .ts file.
const importXTypeScript = present(
  importX.flatConfigs.typescript.settings,
  "import-x's TypeScript settings",
)

/**
 * The pnpm workspace's root at or above `root`, the nearest folder holding pnpm-workspace.yaml;
 * undefined outside a workspace.
 */
function workspaceRoot(root: string): string | undefined {
  if (fs.existsSync(path.join(root, "pnpm-workspace.yaml"))) return root
  const parent = path.dirname(root)
  return parent === root ? undefined : workspaceRoot(parent)
}

export interface ImportOptions {
  /** The files the layer applies to: every source file by default. */
  readonly files?: Linter.Config["files"]
  /**
   * An app whose modules are its components. Each folder of root/src/modules/ is a component module
   * and imports no other module. root/src/components/ holds the components several modules reuse,
   * and imports no module. Each folder of root/src/services/ is the domain layer's, a service whose
   * layer makes its atoms, built once at the app's root (src/atoms/, its atoms built off runtimes
   * over what src/services/ then held), reached from outside src/services/
   * only through src/services/index.ts, from another folder through its own index.ts, and importing
   * no module or component. A module's own service is its `<Module>.service.ts` file
   * (serviceImports). Off by default: elsewhere src/modules/ holds modules of any kind, which
   * import each other through their entries.
   */
  readonly componentModules?: boolean
}

/** `../`, refused everywhere: what is outside a folder goes through the package's `#/` alias. */
const PARENT_IMPORT = Object.freeze({
  regex: String.raw`^\.\./`,
  message:
    "Import what is outside this folder through the package's `#/` alias (package.json `imports`), not `../`.",
})

/**
 * Every import-x rule, less the excluded: no import cycle among the project's own files, no package
 * it does not declare, and each folder of root/src/modules/ a module, reached from outside it only
 * through its index.ts; its own files and tests import its files directly; with `componentModules`,
 * an app's layers (ImportOptions). A package the workspace's root declares counts as declared: the
 * tools every project runs, its test runner among them, are the root's devDependencies.
 */
export function imports(
  root: string,
  { files = SOURCES, componentModules = false }: ImportOptions = {},
): Layer {
  const workspace = workspaceRoot(root)
  const packageDir = workspace === undefined || workspace === root ? [root] : [root, workspace]
  return [
    {
      name: "workspace/imports",
      files,
      plugins: { "import-x": importX },
      settings: {
        "import-x/extensions": importXTypeScript["import-x/extensions"],
        "import-x/parsers": importXTypeScript["import-x/parsers"],
        // A workspace package is read from its sources, its `source` export condition first, as
        // tsc reads it (customConditions) and Vite does, never its built dist/ (a name
        // added to a package read as missing until a build otherwise).
        "import-x/resolver-next": [
          createTypeScriptImportResolver({
            project: root,
            conditionNames: ["react-runtime-source", ...defaultConditionNames],
          }),
        ],
        // A package's own aliases (package.json `imports`: `#/`, `#generated/`) are its own
        // code, ordered after the packages it imports and before a folder's own files.
        "import-x/internal-regex": "^#",
      },
      rules: {
        ...everyRule(importX, "import-x"),
        ...excludedOff("import-x"),
        // It needs ESLint's file enumeration, which ESLint 10's flat config no longer offers.
        "import-x/no-unused-modules": "off",
        // What is outside a folder is imported through the package's own `#/` aliases (its
        // package.json `imports`), never by `../`: the specifier as written, so an alias resolving
        // to a parent folder passes.
        "no-restricted-imports": ["error", { patterns: [PARENT_IMPORT] }],
        // The platform's, then packages', then the package's own aliases, then a folder's own.
        "import-x/order": [
          "error",
          { groups: ["builtin", "external", "internal", "parent", "sibling", "index"] },
        ],
        // Cycles among the project's own files: following packages too made the lint 3x slower.
        "import-x/no-cycle": ["error", { ignoreExternal: true }],
        // The project's own package.json and the workspace root's (above).
        "import-x/no-extraneous-dependencies": ["error", { packageDir }],
        // The zones (modules/rules/zones.ts) are judged on TypeScript 7 by the generic rule set's
        // no-restricted-paths, which a package names in its analyze.config.ts with this layer's
        // `files` and `componentModules`: the same findings, faster.
        "import-x/no-restricted-paths": "off",
      },
    },
    {
      // A named import TypeScript checks itself (TS2305, TS2614), so import-x/named judges the
      // JavaScript files alone (typescript-eslint's advice for TypeScript): it resolves every
      // import's module to read its exports, among the costliest rules.
      name: "workspace/imports-typescript",
      files: files.map((pattern) => [...[pattern].flat(), ...TYPESCRIPT]),
      rules: { "import-x/named": "off" },
    },
    ...(componentModules ? serviceImports(root) : []),
  ]
}

/** `text` as a regular expression's literal. */
const literal = (text: string): string => text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`)

/**
 * Where a component module's code reads a module's service (ImportOptions.componentModules): its
 * own by `./<Module>.service.ts`, an ancestor's by `#/modules/<path>/<Module>.service`, which shows
 * where it lives (of its atoms folder then; a services folder each, `./services` and
 * `#/modules/<path>/services`; a service file beside the component); never `../`; never a nested
 * module's service (`./modules/<Name>/<Name>.service.ts`,
 * `#/modules/<path>/modules/<Name>/<Name>.service`), as services are read downward. Whatever lies
 * in a module's own folder it imports by `./`, never its own `#/modules/<path>/`: its service, its
 * stylesheet, its nested modules (`./modules/<Name>/index.ts`); `#/` is for what is above it. One
 * block a module, its top's files, as which folder is its own depends on where a file is.
 */
function serviceImports(root: string): Layer {
  return moduleFolders(root).map((folder) => {
    const own = `#/${folder.slice("src/".length)}`
    const name = path.basename(folder)
    return {
      name: `workspace/service-imports/${folder.slice("src/modules/".length)}`,
      files: [`${folder}/*.{ts,tsx}`],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              PARENT_IMPORT,
              {
                regex: `^${literal(own)}/`,
                message: `Import what is in this module's own folder by \`./\` (its service \`./${name}.service.ts\`, a nested module \`./modules/<Name>/index.ts\`); \`#/\` is for what is above it.`,
              },
              {
                regex: String.raw`^(?:\./modules/.+|${literal(own)}/modules/.+)\.service(?:\.ts)?$`,
                message:
                  "A module reads its own service (`./<Module>.service.ts`) and its ancestors' (`#/modules/<path>/<Module>.service`), never a nested module's: services are read downward.",
              },
            ],
          },
        ],
      },
    }
  })
}

/**
 * Every Vitest rule on test files, less the excluded: valid expects take a message beside the
 * value (Vitest's own), and unbound-method stays typescript-eslint's (Vitest's crashed).
 */
export function tests(files: Linter.Config["files"] = TESTS): Layer {
  return [
    {
      name: "workspace/tests",
      files,
      plugins: { vitest },
      rules: {
        ...everyRule(vitest, "vitest"),
        ...excludedOff("vitest"),
        "vitest/valid-expect": ["error", { maxArgs: 2 }],
        "vitest/unbound-method": "off",
      },
    },
  ]
}

/**
 * CSS: every rule of @eslint/css and unicorn's for CSS on `files`. A custom property defined in
 * another file (the tokens) is taken as it is. use-baseline names the features the stylesheets use
 * that are not yet widely available, each one that a browser without it skips, leaving the page as
 * it was: anything else new is caught.
 */
export function css(files: Linter.Config["files"] = ["**/*.css"]): Layer {
  return [
    {
      name: "workspace/css",
      files,
      language: "css/css",
      plugins: { css: cssPlugin, unicorn },
      rules: {
        ...everyRule(cssPlugin, "css", "css/css"),
        ...everyRule(unicorn, "unicorn", "css/css"),
        "css/no-invalid-properties": ["error", { allowUnknownVariables: true }],
        // Font sizes relative to the root or to their parent, as the stylesheets write them.
        "css/relative-font-units": ["error", { allowUnits: ["rem", "em", "%"] }],
        // overflow-x and -y: their logical forms are not yet widely available (use-baseline).
        "css/prefer-logical-properties": [
          "error",
          { allowProperties: ["overflow-x", "overflow-y"] },
        ],
        "css/use-baseline": [
          "error",
          {
            allowProperties: [
              "content-visibility",
              "line-clamp",
              "overscroll-behavior",
              "resize",
              "user-select",
            ],
            allowPropertyValues: { "font-family": ["ui-monospace"] },
            allowSelectors: ["marker"],
          },
        ],
      },
    },
  ]
}

/** The JSON files that allow comments and trailing commas: TypeScript's, Wrangler's, VS Code's. */
export const JSONC = frozen([
  "**/tsconfig*.json",
  "**/*.jsonc",
  "**/.vscode/*.json",
  "**/.devcontainer/devcontainer.json",
])

/**
 * JSON: every rule of @eslint/json on `files`, strict JSON but for `jsonc`, the files their tools
 * read with comments and trailing commas.
 */
export function json(
  files: Linter.Config["files"] = ["**/*.json"],
  jsonc: Linter.Config["files"] = JSONC,
): Layer {
  const rules = everyRule(jsonPlugin, "json", "json/json")
  return [
    {
      name: "workspace/json",
      files,
      ignores: jsonc.flat(),
      language: "json/json",
      plugins: { json: jsonPlugin },
      rules,
    },
    {
      name: "workspace/jsonc",
      files: jsonc,
      language: "json/jsonc",
      languageOptions: { allowTrailingCommas: true },
      plugins: { json: jsonPlugin },
      rules: everyRule(jsonPlugin, "json", "json/jsonc"),
    },
  ]
}

/**
 * HTML: every rule of @html-eslint on `files`, but its layout, Prettier's (EXCLUDED's
 * formatting).
 */
export function html(files: Linter.Config["files"] = ["**/*.html"]): Layer {
  return [
    {
      name: "workspace/html",
      files,
      language: "html/html",
      plugins: { html: htmlPlugin },
      rules: everyRule(htmlPlugin, "html", "html/html"),
    },
  ]
}

/**
 * What Node runs: every eslint-plugin-n rule on `files`, less the excluded, and Node's globals. Its
 * version is the one the package's package.json names in `engines.node` (n reads it there), so an
 * API newer than the Node the code runs on is refused: the workspace's Node for its scripts,
 * servers' tools and tests, VS Code's own Node for the extensions. An experimental API is refused
 * too (n's default): a disable says why one is used.
 */
export function node(files: Linter.Config["files"] = SOURCES): Layer {
  return [
    {
      name: "workspace/node",
      files,
      plugins: { n },
      languageOptions: { globals: globals.node },
      rules: { ...everyRule(n, "n"), ...excludedOff("n") },
    },
  ]
}

/** The JavaScript features beyond Baseline "widely available", whichever way they are found. */
const baseline = (preset: "auto" | "type-aware"): Linter.RuleEntry => [
  "error",
  { available: "widely", includeWebApis: { preset }, includeJsBuiltins: { preset } },
]

/**
 * What browsers run: no syntax, built-in or web API beyond Baseline "widely available"
 * (eslint-plugin-baseline-js, from web-features' data, as css's use-baseline holds the stylesheets
 * to the same browsers; with type information on TypeScript, so an instance's method is known too),
 * no Node module, and none of the browser's globals whose names a missing declaration falls through
 * to (confusing-browser-globals: `name`, `event`, `status`, `length`, `top`, `location`, …), each
 * reached through globalThis when meant. Browsers' globals.
 */
export function browser(files: Linter.Config["files"] = SOURCES): Layer {
  // The TypeScript files among `files`: each pattern and TypeScript's, both matching.
  const typed = files.map((pattern) => [...[pattern].flat(), ...TYPESCRIPT])
  return [
    {
      name: "workspace/browser",
      files,
      plugins: {
        "baseline-js": { meta: baselineJs.meta, rules: baselineJs.rules },
        "import-x": importX,
        unicorn,
      },
      languageOptions: { globals: globals.browser },
      rules: {
        "baseline-js/use-baseline": baseline("auto"),
        "import-x/no-nodejs-modules": "error",
        "no-restricted-globals": ["error", ...confusingBrowserGlobals],
        // The confusing globals are reached through globalThis (`globalThis.location`), which
        // unicorn's no-unnecessary-global-this would refuse as it refuses `window.location`
        // (prefer-global-this): one of the three has to give way where the code runs in a browser.
        "unicorn/no-unnecessary-global-this": "off",
      },
    },
    {
      name: "workspace/browser-typed",
      files: typed,
      rules: { "baseline-js/use-baseline": baseline("type-aware") },
    },
  ]
}

/**
 * Node's own test runner's tests (node --test; Vitest's are tests()'): a focused or skipped
 * test fails the lint, as Vitest's no-focused-tests and no-disabled-tests make it there.
 */
export function nodeTests(files: Linter.Config["files"] = TESTS): Layer {
  const message = "A focused or skipped test leaves the others unrun: remove the modifier."
  const runners = ["test", "it", "describe", "suite"]
  return [
    {
      name: "workspace/node-tests",
      files,
      rules: {
        "no-restricted-properties": [
          "error",
          ...runners.flatMap((object) =>
            ["only", "skip", "todo"].map((property) => ({ object, property, message })),
          ),
        ],
      },
    },
    {
      // node:test's test() and describe() return a promise the runner awaits itself.
      name: "workspace/node-tests-typed",
      files: files.map((pattern) => [...[pattern].flat(), ...TYPESCRIPT]),
      rules: {
        "@typescript-eslint/no-floating-promises": [
          "error",
          {
            allowForKnownSafeCalls: [{ from: "package", package: "node:test", name: runners }],
          },
        ],
      },
    },
  ]
}

/**
 * A project on Effect: what Effect's own idioms make a finding (each project turned them off itself
 * until then). Its generators yield effects, and an Effect.gen body need not yield at all; its
 * services are classes with static layers and no instance members.
 */
export function effect(files: Linter.Config["files"] = TYPESCRIPT): Layer {
  return [
    {
      name: "workspace/effect",
      files,
      rules: {
        "require-yield": "off",
        "@typescript-eslint/no-extraneous-class": "off",
      },
    },
  ]
}

/**
 * A local VS Code extension's whole config (the four extensions under .devcontainer/packages/
 * (.devcontainer/extensions/) wrote the same list each until then): its bundle (dist/, Rolldown's)
 * left out, the JavaScript, TypeScript and import layers over `root`, `vscode` taken as the
 * platform's module the extension host provides, Node's layer and node:test's, and Prettier last.
 */
export function vscodeExtension(root: string): Layer {
  return [
    { name: "workspace/vscode-extension-ignores", ignores: ["dist/"] },
    ...strict,
    ...javascript(),
    ...typescript(root),
    ...imports(root),
    { name: "workspace/vscode-extension", settings: { "import-x/core-modules": ["vscode"] } },
    ...node(),
    ...nodeTests(),
    ...json(),
    prettier,
  ]
}

/** Last: Prettier owns formatting, so every rule that would fight it is off. */
export const prettier: Linter.Config = prettierOff

export { converted, eslintNames, KEPT_IN_ESLINT, oxlint, withoutOxlintRules } from "./oxlint.ts"
export { cachedOxlint, oxlintRoot, RUN_OPTIONS } from "./oxlintRun.ts"

// The rules Oxlint runs in ESLint's place: Oxlint, with tsgolint for the type-aware ones on TypeScript 7, runs every rule of a
// package's ESLint layers it implements with the same findings, and ESLint turns those off. One
// source for both: a package's eslint.config.ts composes its layers as before and exports them;
// its oxlint.config.ts is `cachedOxlint(import.meta.dirname)`, @oxlint/migrate's conversion of them, less
// KEPT_IN_ESLINT; its ESLint config is `withoutOxlintRules(layers)`, the layers with every rule that
// conversion runs turned off. So a rule moves, or comes back, in one place.
//
// Each side answers to its own directives: Oxlint to `oxlint-disable…` comments alone
// (respectEslintDisableDirectives off), ESLint to `eslint-disable…` alone, each reporting its own
// unused ones; and to its own bulk suppressions (oxlint-suppressions.json beside a package's
// eslint-suppressions.json, the same format).
import migrate from "@oxlint/migrate"
import type { Linter } from "eslint"
import type { OxlintConfig } from "oxlint"
import { withRunOptions } from "./oxlintRun.ts"

/** A layer: the configs a project's eslint.config.ts spreads into its own (index.ts's). */
type Layer = Array<Linter.Config>

/**
 * The rules Oxlint implements that stay in ESLint, by why. Measured (Oxlint 1.99.0, tsgolint
 * 7.1.2000) with Oxlint on the converted config against ESLint with exactly those rules on, inline
 * comments honoured, findings compared by file, line and rule; and, for every file, the rules each
 * reaches. The rest found the same everywhere.
 */
export const KEPT_IN_ESLINT: Readonly<Record<string, string>> = Object.freeze({
  // Findings differ in at least one package: Oxlint's implementation judges otherwise (a
  // parameter named `document` taken for the global, a function as a test's title refused, an
  // empty catch ESLint's options allow), or the conversion widened a layer whose `ignores` Oxlint
  // cannot express (react/no-multi-comp on a test file the browser layer leaves out).
  // strict-boolean-expressions, no-unsafe-assignment (Oxlint's stricter: an `any` put into an
  // `unknown` property) and preserve-manual-memoization are Oxlint's.
  ...Object.fromEntries(
    [
      "@typescript-eslint/explicit-module-boundary-types",
      "@typescript-eslint/no-floating-promises",
      "@typescript-eslint/no-inferrable-types",
      "@typescript-eslint/prefer-nullish-coalescing",
      "init-declarations",
      "jsx-a11y-x/click-events-have-key-events",
      "jsx-a11y-x/label-has-associated-control",
      "jsx-a11y-x/no-autofocus",
      "jsx-a11y-x/no-noninteractive-element-interactions",
      "jsx-a11y-x/no-static-element-interactions",
      "no-empty",
      "no-param-reassign",
      "no-restricted-globals",
      "no-shadow",
      "react-perf/jsx-no-jsx-as-prop",
      "react-perf/jsx-no-new-array-as-prop",
      "react-perf/jsx-no-new-function-as-prop",
      "react-perf/jsx-no-new-object-as-prop",
      "react/exhaustive-effect-dependencies",
      "react/no-multi-comp",
      "unicorn/consistent-function-scoping",
      "unicorn/explicit-length-check",
      "unicorn/no-abusive-eslint-disable",
      "unicorn/no-array-method-this-argument",
      "unicorn/no-document-cookie",
      "unicorn/no-immediate-mutation",
      "unicorn/no-useless-switch-case",
      "unicorn/no-useless-undefined",
      "unicorn/prefer-array-index-of",
      "unicorn/prefer-default-parameters",
      "unicorn/prefer-export-from",
      "unicorn/prefer-modern-dom-apis",
      "unicorn/prefer-number-properties",
      "unicorn/prefer-single-call",
      "unicorn/prefer-string-raw",
      "unicorn/prefer-ternary",
      "unicorn/require-post-message-target-origin",
      "unicorn/throw-new-error",
      "vitest/no-conditional-expect",
      "vitest/no-conditional-in-test",
      "vitest/no-standalone-expect",
      "vitest/prefer-called-times",
      "vitest/prefer-describe-function-title",
      "vitest/prefer-hooks-in-order",
      "vitest/prefer-lowercase-title",
      "vitest/valid-title",
    ].map((rule) => [rule, "findings differ"]),
  ),
  // Options Oxlint refuses, so the rule cannot run as configured.
  "jsx-a11y-x/control-has-associated-label": "options refused: includeRoles",
  "react-refresh/only-export-components": "options refused: extraHOCs",
  "no-restricted-imports": "options refused: a pattern its regex engine cannot parse",
  // Reaches files ESLint leaves out (a layer's `ignores`, lost in the conversion): no finding
  // there today, but it would be stricter than ESLint was.
  "import-x/no-nodejs-modules": "reaches the tests the browser layer leaves out",
  "@typescript-eslint/dot-notation": "reaches scripts the TypeScript layer leaves out",
  // Oxlint's prefer-destructuring is the core rule alone, which the layers run on JavaScript;
  // typescript-eslint's extension, which they run on TypeScript, it has not.
  "@typescript-eslint/prefer-destructuring": "Oxlint has the core rule alone",
})

/** Our ESLint prefixes for each Oxlint scope (the forks import-x and jsx-a11y-x among them). */
const PREFIXES: Readonly<Record<string, ReadonlyArray<string>>> = Object.freeze({
  typescript: Object.freeze(["@typescript-eslint/"]),
  import: Object.freeze(["import-x/"]),
  unicorn: Object.freeze(["unicorn/"]),
  node: Object.freeze(["n/"]),
  vitest: Object.freeze(["vitest/"]),
  react: Object.freeze(["react/", "react-hooks/", "react-refresh/"]),
  "react-perf": Object.freeze(["react-perf/"]),
  "jsx-a11y": Object.freeze(["jsx-a11y-x/"]),
  nextjs: Object.freeze(["@next/next/"]),
})

/**
 * The ESLint names an Oxlint rule stands for in our layers: a core rule's typescript-eslint
 * extension too (Oxlint's no-unused-vars is both), React's scope across the React plugins.
 */
export const eslintNames = (rule: string): ReadonlyArray<string> => {
  const slash = rule.indexOf("/")
  if (slash === -1) return [rule, `@typescript-eslint/${rule}`]
  const scope = rule.slice(0, slash)
  const name = rule.slice(slash + 1)
  return (PREFIXES[scope] ?? [`${scope}/`]).map((prefix) => `${prefix}${name}`)
}

/** The severities that leave a rule off. */
const OFF: ReadonlyArray<unknown> = Object.freeze([undefined, 0, "off"])

/** Whether a rule's setting turns it on. */
const isOn = (setting: unknown): boolean =>
  !OFF.includes(Array.isArray(setting) ? setting[0] : setting)

/** The rules KEPT_IN_ESLINT names. */
const KEPT: ReadonlyArray<string> = Object.freeze(Object.keys(KEPT_IN_ESLINT))

/** Whether an Oxlint rule is one KEPT_IN_ESLINT names, under any of its names. */
const isKept = (rule: string): boolean =>
  KEPT.includes(rule) || eslintNames(rule).some((name) => KEPT.includes(name))

/** A block's rules less those kept in ESLint, the block as it was otherwise. */
const withoutKept = <B extends { readonly rules?: OxlintConfig["rules"] }>(block: B): B =>
  block.rules === undefined
    ? block
    : {
        ...block,
        rules: Object.fromEntries(Object.entries(block.rules).filter(([rule]) => !isKept(rule))),
      }

/** The conversion's reporter. */
type Reporter = NonNullable<NonNullable<Parameters<typeof migrate>[2]>["reporter"]>

/** Reports nothing: the conversion's notes are the measurement's (above), not a run's. */
const silent: Reporter = Object.freeze({
  addWarning: (): void => undefined,
  getWarnings: (): Array<string> => [],
  markSkipped: (): void => undefined,
  removeSkipped: (): void => undefined,
  getSkippedRulesByCategory: () => ({
    "js-plugins": [],
    "not-implemented": [],
    nursery: [],
    "type-aware": [],
    unsupported: [],
  }),
})

/**
 * A package's ESLint layers converted for Oxlint (type-aware rules included, on tsgolint), less
 * KEPT_IN_ESLINT, without a run's options: what oxlintRun.ts keeps in node_modules/.cache/oxlint.json.
 */
export async function converted(layers: Layer): Promise<OxlintConfig> {
  const result = await migrate(layers, undefined, { typeAware: true, reporter: silent })
  const { $schema: _schema, ...rest } = withoutKept(result)
  return {
    ...rest,
    ...(result.overrides !== undefined && { overrides: result.overrides.map(withoutKept) }),
  }
}

/**
 * A package's Oxlint config converted anew, with a run's options as Oxlint run from `folder`
 * (oxlintRun.ts' withRunOptions); a package's oxlint.config.ts reads it kept (cachedOxlint).
 */
export async function oxlint(layers: Layer, folder: string): Promise<OxlintConfig> {
  return withRunOptions(await converted(layers), folder)
}

/** The ESLint names of every rule a package's Oxlint config turns on, anywhere. */
const ranByOxlint = (config: OxlintConfig): ReadonlySet<string> =>
  new Set(
    [config, ...(config.overrides ?? [])]
      .flatMap((block) => Object.entries(block.rules ?? {}))
      .filter(([, setting]) => isOn(setting))
      .flatMap(([rule]) => eslintNames(rule)),
  )

/**
 * A package's ESLint config: its layers, every rule its Oxlint config runs turned off after them
 * (only names the layers configure: a plugin refuses a rule it has not).
 */
export async function withoutOxlintRules(layers: Layer): Promise<Layer> {
  const ran = ranByOxlint(await converted(layers))
  // Each name once, as the layers configure it (not Set#intersection: the extensions' lib lacks it).
  const configured = Object.keys(
    Object.fromEntries(layers.flatMap((layer) => Object.entries(layer.rules ?? {}))),
  )
  const off = configured.filter((rule) => ran.has(rule))
  return [
    ...layers,
    {
      name: "workspace/oxlint",
      rules: Object.fromEntries(off.map((rule): [string, Linter.RuleEntry] => [rule, "off"])),
    },
  ]
}

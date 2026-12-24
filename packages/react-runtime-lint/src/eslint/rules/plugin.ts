import type { ESLint, Linter } from "eslint"
import { BRIDGED_RULES, bridgedRules } from "../bridge.ts"
import { compositionOrderRule } from "./compositionOrder.ts"
import { noPlainAtomsRule } from "./noPlainAtoms.ts"
import { serviceNameRule } from "./serviceName.ts"

/**
 * The package's ESLint plugin, registered as `react-runtime`: the three rules reading no types,
 * `react-runtime/composition-order`, `service-name` and `no-plain-atoms`, on ESLint's syntax trees;
 * and the rules reading types, answered on TypeScript 7 by the bridge (bridge.ts), under the same
 * names: `provided-above`, `no-upstream-bound-services`, `no-upstream-optional-services`,
 * `atom-service-depth`, `atom-chain-depth`, `atom-service-chain-info`,
 * `standalone-covers-descendants`, `no-root-services-in-pipes`, `unique-service-names`,
 * `view-reads-own-services`, `no-unread-declarations`, `reads-in-requirements` and
 * `no-build-time-calls`. typescript-eslint's rule module is ESLint's rule at run time; their
 * declared types differ in the context's.
 */
// oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- typescript-eslint's RuleModule is ESLint's rule at run time; their declared types differ in the context's
export const plugin = Object.freeze({
  meta: Object.freeze({ name: "react-runtime" }),
  rules: Object.freeze({
    "composition-order": compositionOrderRule,
    "no-plain-atoms": noPlainAtomsRule,
    "service-name": serviceNameRule,
    ...bridgedRules,
  }),
}) as unknown as ESLint.Plugin

/** What the composition's rules are asked over: the files, and the names they read. */
export interface CompositionOptions {
  /** The files they read; JavaScript and TypeScript files unset (a project's CSS has no pipe). */
  readonly files?: Linter.Config["files"]
  /** Other higher-order components counted as steps, beside the providers; none unset. */
  readonly steps?: ReadonlyArray<string>
  /**
   * The higher-order components declaring what a component provides; withComponentProviders unset.
   */
  readonly providers?: ReadonlyArray<string>
  /**
   * The ones declaring services made at the root; withRootProviders unset: steps to
   * composition-order.
   */
  readonly rootProviders?: ReadonlyArray<string>
  /** The ones declaring the caller's props; withProps unset. */
  readonly declarations?: ReadonlyArray<string>
  /** The composers they are piped in; Effect's pipe unset. */
  readonly composers?: ReadonlyArray<string>
  /**
   * The folders a service's module is named after (`modules`, then `services`, unset):
   * service-name's option, which serviceKeys() in the Vite config takes too.
   */
  readonly moduleFolders?: ReadonlyArray<string>
  /**
   * The services' factories, whose makes make no plain atom and keep none past their instance
   * (no-plain-atoms); Service unset.
   */
  readonly factories?: ReadonlyArray<string>
}

/**
 * A flat config block turning the composition's rules on, the plugin registered with them:
 * `export default [..., composition()]` in an eslint.config. composition-order (the steps
 * together and last, withProps right before them, a component named off-tree only in a pipe
 * standalone() closes); service-name (a service class's first argument its class's name, fixed
 * so); and no-plain-atoms (a service makes its atoms through its runtime, no Atom constructor in
 * its make, none kept past its instance by Atom.keepAlive or Atom.setIdleTTL): none of them needs
 * type information. Every rule reading types it leaves off: the command line, react-runtime-lint,
 * judges them on TypeScript 7, and a config turns them on to have the bridge answer them in ESLint.
 */
export const composition = ({
  files,
  steps,
  providers,
  rootProviders,
  declarations,
  composers,
  factories,
  moduleFolders,
}: CompositionOptions = {}): Linter.Config => {
  // composition-order's steps are every kind, providers first.
  const ordered =
    steps === undefined && providers === undefined && rootProviders === undefined
      ? {}
      : {
          steps: [
            ...(providers ?? ["withComponentProviders"]),
            ...(rootProviders ?? ["withRootProviders"]),
            "withModuleProviders",
            "withOffTreeComponent",
            ...(steps ?? []),
          ],
        }
  const named = {
    ...(declarations !== undefined && { declarations }),
    ...(composers !== undefined && { composers }),
  }
  return {
    name: "react-runtime/composition",
    files: files ?? ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    plugins: { "react-runtime": plugin },
    rules: {
      "react-runtime/composition-order": ["error", { ...named, ...ordered }],
      "react-runtime/no-plain-atoms": [
        "error",
        {
          ...(factories !== undefined && { factories }),
        },
      ],
      "react-runtime/service-name": ["error", moduleFolders === undefined ? {} : { moduleFolders }],
      // Off: the rules reading types are judged on TypeScript 7 by react-runtime-lint, their
      // options in each package's package.json (`react-runtime-lint`). Each stays the plugin's to
      // turn on, answered by the bridge.
      ...Object.fromEntries(BRIDGED_RULES.map((rule) => [`react-runtime/${rule}`, "off"])),
    },
  }
}

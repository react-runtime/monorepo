// The plugin the typescript() layer registers as `workspace`: the repository's own rules, the
// state rule's two (src/state.ts), and a component file's view's name (src/component.ts, the
// react() layer's).

import type { ESLint } from "eslint"
import { componentViewName } from "./component.ts"
import { noForeignMutation, noModuleState } from "./state.ts"

/** The plugin the typescript() layer registers as `workspace`: typescript-eslint's rule
 * modules, read as ESLint's own config type reads a plugin. */
// oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- typescript-eslint's RuleModule is ESLint's rule at run time; their declared types differ in the context's
export const plugin = Object.freeze({
  meta: Object.freeze({ name: "workspace" }),
  rules: Object.freeze({
    "component-view-name": componentViewName,
    "no-foreign-mutation": noForeignMutation,
    "no-module-state": noModuleState,
  }),
}) as unknown as ESLint.Plugin

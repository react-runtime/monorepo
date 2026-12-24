// A package's rule sets: its analyze.config.ts's
// default export, a list of rule sets (ruleSet.ts) the package names as its eslint.config.ts names
// its layers (the lint config's generic ones), none
// without the file. The host loads it wherever it runs: the command line (bin/analyze.ts), the
// editor's extension host (eslint-link) and Claude Code's relay.
//
// The file is TypeScript importing workspace packages by name, which resolve to their sources
// only under the workspace's `react-runtime-source` condition, which no host process starts with
// but the relay. So every resolution from inside the workspace gets the condition, by a resolve
// hook registered once a process (`registerHooks`, synchronous and in the thread: `register`'s is
// deprecated on Node 26); one from outside it (another VS Code extension's) resolves as before.
// It works on VS Code's Node 24.22 and the workspace's Node 26.
import fs from "node:fs"
// eslint-disable-next-line n/no-unsupported-features/node-builtins -- experimental on Node 24 and 26, the one in-thread resolve hook: register() is deprecated on 26
import { registerHooks } from "node:module"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { MutableHashMap, MutableRef, Option } from "effect"
import { isRuleSet, type RuleSet } from "./ruleSet.ts"

/** A package's rule sets' file, in its folder. */
export const CONFIG_FILE = "analyze.config.ts"

/** The export condition under which a workspace package resolves to its sources. */
const CONDITION = "react-runtime-source"

/** The folder of the workspace holding `folder`: the nearest one above with pnpm-workspace.yaml. */
const workspaceOf = (folder: string): string | undefined => {
  if (fs.existsSync(path.join(folder, "pnpm-workspace.yaml"))) return folder
  const parent = path.dirname(folder)
  return parent === folder ? undefined : workspaceOf(parent)
}

/** The workspaces the hook adds the condition in, by their folder's URL: one hook a process. */
const hooked = MutableRef.make<ReadonlySet<string>>(new Set())

/** The condition added to every resolution from inside the workspace holding `folder`. */
const hookFor = (folder: string): void => {
  const workspace = workspaceOf(folder)
  if (workspace === undefined) return
  const root = pathToFileURL(`${workspace}${path.sep}`).href
  const before = MutableRef.get(hooked)
  if (before.has(root)) return
  MutableRef.set(hooked, new Set([...before, root]))
  if (before.size > 0) return
  registerHooks({
    resolve: (specifier, context, next) =>
      next(
        specifier,
        context.parentURL !== undefined &&
          [...MutableRef.get(hooked)].some((one) => context.parentURL?.startsWith(one) === true) &&
          !context.conditions.includes(CONDITION)
          ? { ...context, conditions: [...context.conditions, CONDITION] }
          : context,
      ),
  })
}

/** A package's rule sets as last loaded, with the time its file had then. */
const loaded = MutableHashMap.empty<
  string,
  { readonly changed: number; readonly sets: ReadonlyArray<RuleSet> }
>()

/**
 * The rule sets of the package at `folder`: its analyze.config.ts's default export, read again
 * once the file changed; none without the file. A default export that is not a list of rule sets
 * is an error, naming the file.
 */
export const ruleSetsOf = async (folder: string): Promise<ReadonlyArray<RuleSet>> => {
  const file = path.join(folder, CONFIG_FILE)
  if (!fs.existsSync(file)) return []
  const changed = fs.statSync(file).mtimeMs
  const kept = Option.getOrUndefined(MutableHashMap.get(loaded, folder))
  if (kept?.changed === changed) return kept.sets
  hookFor(folder)
  // The file's time in its URL: a changed file is imported anew rather than read from the cache.
  const module: unknown = await import(`${pathToFileURL(file).href}?changed=${String(changed)}`)
  const sets: unknown =
    typeof module === "object" && module !== null ? Reflect.get(module, "default") : undefined
  if (!Array.isArray(sets) || !sets.every(isRuleSet))
    throw new TypeError(`${file}: its default export is not a list of rule sets`)
  MutableHashMap.set(loaded, folder, { changed, sets })
  return sets
}

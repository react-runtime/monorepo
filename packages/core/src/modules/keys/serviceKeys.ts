import type { Plugin } from "vite"
import { SKIP_LEADING_PATH } from "./key.ts"
import { writeKeys } from "./writeKeys.ts"

// The Vite plugin writing each service class's key: a definition writes its class's name,
// `Service<BoardService>()("BoardService", make)`, and the plugin, as each module is
// compiled (dev, build and Vitest alike, which reads the Vite config), puts the key of where it is
// defined in its place (key.ts): `"my-app/Editor/modules/EditorPage/modules/Board/
// services/BoardService"`. Its types keep the name, which is what tells services apart in them; at
// run time a key is unique by its module's path. A run without the plugin keeps the names as keys,
// unique only by class name. It runs first (`pre`), on a module's own text, so its source map is
// the module's; a Rolldown build takes it too (its hooks are Rolldown's).

/** serviceKeys' options. */
export interface ServiceKeysOptions {
  /**
   * Leading folders of a file's path in its package left out of its keys, the first that matches
   * (`src/modules/`, `src/services/`, `src/` unset, as the projects' effect.json leaves out of
   * Effect's own service keys).
   */
  readonly skipLeadingPath?: ReadonlyArray<string>
  /**
   * The folders a service's module is the folder after, the first found wins (`modules`, then
   * `services`, unset): what its written name's module must be, as service-name's same option.
   */
  readonly moduleFolders?: ReadonlyArray<string>
}

/** The modules the plugin reads: JavaScript and TypeScript sources, none of node_modules. */
const SOURCES = /\.[cm]?[jt]sx?(?:\?.*)?$/u

/** A dependency's module, left alone. */
const DEPENDENCIES = /[/\\]node_modules[/\\]/u

/** What a plugin's transform hook is handed as its context, by Vite or Rolldown. */
type HookContext = ThisParameterType<
  Extract<NonNullable<Plugin["transform"]>, (...args: never) => unknown>
>

/** `id` without its query. */
const fileOf = (id: string): string => {
  const query = id.indexOf("?")
  return query === -1 ? id : id.slice(0, query)
}

/** A module transformed with its keys written, through the hook's context; none when it has none. */
const transformed = async (
  hook: HookContext,
  code: string,
  id: string,
  skipLeadingPath: ReadonlyArray<string>,
  moduleFolders: ReadonlyArray<string> | undefined,
) => {
  const outcome = await writeKeys(code, fileOf(id), {
    parse: (text, lang) => hook.parse(text, { lang }),
    resolve: async (source, importer) => {
      const resolved = await hook.resolve(source, importer)
      return resolved?.id
    },
    readFile: async (path) => hook.fs.readFile(path, { encoding: "utf8" }),
    skipLeadingPath,
    moduleFolders,
  })
  if (outcome === undefined) return
  if ("refused" in outcome) return hook.error(outcome.refused, outcome.position)
  return outcome
}

/** The plugin writing each service class's key in place of its name. */
export const serviceKeys = (options: ServiceKeysOptions = {}): Plugin => ({
  name: "@react-runtime/core:service-keys",
  enforce: "pre",
  transform: {
    filter: { id: { include: SOURCES, exclude: DEPENDENCIES }, code: "Service" },
    async handler(code, id) {
      // The hook's context, which Vite and Rolldown hand a plugin's hook as `this`.
      return transformed(
        this,
        code,
        id,
        options.skipLeadingPath ?? SKIP_LEADING_PATH,
        options.moduleFolders,
      )
    },
  },
})

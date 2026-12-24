// Which extensions are still waiting for a file of the workspace, and whether it is there.

/** What an extension's activation event for a file of the workspace starts with. */
const CONTAINS = "workspaceContains:"

/** An extension, as far as starting it goes. */
export interface Startable {
  readonly id: string
  readonly isActive: boolean
  readonly packageJSON: unknown
}

/** Whether the workspace has a file, by its path from a folder's root or by a glob. */
export interface Workspace {
  readonly exists: (path: string) => Promise<boolean>
  readonly matches: (glob: string) => Promise<boolean>
}

/** The files, paths or globs, one of which starts the extension `manifest` describes. */
export const awaited = (manifest: unknown): ReadonlyArray<string> => {
  const events: unknown =
    typeof manifest === "object" && manifest !== null
      ? Reflect.get(manifest, "activationEvents")
      : undefined
  return Array.isArray(events)
    ? events
        .filter((event): event is string => typeof event === "string" && event.startsWith(CONTAINS))
        .map((event) => event.slice(CONTAINS.length))
    : []
}

/** Whether `pattern` is a glob, as VS Code tells one from a path. */
const isGlob = (pattern: string): boolean => /[*?]/u.test(pattern)

/** The first of `ordered` the workspace has, looked for one at a time: a search reads all of it. */
const first = async (
  [pattern, ...rest]: ReadonlyArray<string>,
  workspace: Workspace,
): Promise<string | undefined> => {
  if (pattern === undefined) return undefined
  if (await (isGlob(pattern) ? workspace.matches(pattern) : workspace.exists(pattern))) {
    return pattern
  }
  return first(rest, workspace)
}

/** The first of `patterns` the workspace has: the paths first, which need no search. */
export const found = async (
  patterns: ReadonlyArray<string>,
  workspace: Workspace,
): Promise<string | undefined> =>
  first([...patterns.filter((one) => !isGlob(one)), ...patterns.filter(isGlob)], workspace)

/** The extensions not running that wait for a file, those in `searched` left out. */
export const waiting = <E extends Startable>(
  extensions: ReadonlyArray<E>,
  searched: ReadonlySet<string>,
): ReadonlyArray<E> =>
  extensions.filter(
    (one) => !one.isActive && !searched.has(one.id) && awaited(one.packageJSON).length > 0,
  )

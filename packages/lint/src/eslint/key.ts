// The service-name rules' naming, as @react-runtime/core/vite's serviceKeys() writes keys: a copy
// of the runtime's src/modules/keys/key.ts (pure, no imports), kept in step with it, so the plugin
// needs no dependency on the runtime.
// A service's name and key, made from where it is defined: a short name in the definition,
// `module/Service`, almost always unique (a type-level separation by path is out of reach without
// compiling TypeScript ourselves), turned into the full path at run time.
//
// A definition writes its name, its module and class, `"Board/BoardService"`, which its types keep
// (a service's key literal is what tells two services apart in Effect's types and in the
// composition's checks: two of one class name in different modules are apart). serviceKeys()
// writes its key in the name's place as the module is compiled: the package, the path up to the
// module's folder, and the class, unique by path at run time. Both are made from the path alone,
// walking up from the file to the nearest `modules` folder (else `services` folder): the folder
// below it is the module; the file's own name (`Board.service.ts` beside the component) and
// anything between the module and the file play no part.

/** Where a definition sits: its package, its file and its class's name. */
export interface NamePlace {
  /** The package's name, its package.json's `name`. */
  readonly packageName: string
  /** The package's folder, with `/` between folders. */
  readonly packageFolder: string
  /** The file defining the class, with `/` between folders. */
  readonly file: string
  /** The class's name. */
  readonly className: string
  /** The folders a module is the folder below, the first found wins (MODULE_FOLDERS unset). */
  readonly moduleFolders?: ReadonlyArray<string> | undefined
}

/** Where a definition sits, and what its key leaves out. */
export interface KeyPlace extends NamePlace {
  /** Leading folders of the module's path in its package left out of the key, the first that matches. */
  readonly skipLeadingPath: ReadonlyArray<string>
}

/**
 * The folders a service's module is the folder below, the first found wins: a component module's
 * (`modules/Board/…`), else a root service's (`services/catalog/…`).
 */
export const MODULE_FOLDERS: ReadonlyArray<string> = Object.freeze(["modules", "services"])

/** What a key leaves out of a module's path by default: the same as the projects' effect.json. */
export const SKIP_LEADING_PATH: ReadonlyArray<string> = Object.freeze([
  "src/modules/",
  "src/services/",
  "src/",
])

/** A definition's module: its folder's name, and the path to it inside the package. */
interface Module {
  readonly name: string
  /** The folders from the package's top to the module's, the module's included. */
  readonly path: ReadonlyArray<string>
}

/**
 * The module of a definition: walking up from its file inside its package, the folder below the
 * nearest of the first of `moduleFolders` found (`…/modules/Board/Board.service.ts`:
 * `Board`; `src/services/catalog/CatalogService.ts`: `catalog`); none when the path has none.
 */
const moduleOf = (place: NamePlace): Module | undefined => {
  const inPackage = place.file.startsWith(`${place.packageFolder}/`)
    ? place.file.slice(place.packageFolder.length + 1)
    : place.file
  const folders = inPackage.split("/").slice(0, -1)
  const below = (place.moduleFolders ?? MODULE_FOLDERS)
    .map((anchor) => folders.lastIndexOf(anchor) + 1)
    .find((index) => index > 0 && index < folders.length)
  return below === undefined
    ? undefined
    : { name: folders[below] ?? "", path: folders.slice(0, below + 1) }
}

/** A service's name: its module and its class, `module/Class`; the package's name for no module. */
export const serviceName = (place: NamePlace): string =>
  `${moduleOf(place)?.name ?? place.packageName}/${place.className}`

/**
 * A service's key: the package's name, the path to its module (less the first leading path that
 * matches), and the class's name, joined by `/`.
 */
export const serviceKey = (place: KeyPlace): string => {
  const path = moduleOf(place)?.path ?? []
  const joined = path.length === 0 ? "" : `${path.join("/")}/`
  const skipped = place.skipLeadingPath.find((prefix) => joined.startsWith(prefix))
  const sub = skipped === undefined ? joined : joined.slice(skipped.length)
  return [place.packageName, sub.replace(/\/$/u, ""), place.className]
    .filter((part) => part.length > 0)
    .join("/")
}

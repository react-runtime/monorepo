// The zones of a package's imports (the lint config's imports layer): each folder
// of root/src/modules/ a module reached from outside it only through its index.ts, and an app's
// layers when its modules are its components (ImportOptions.componentModules in index.ts). Judged
// on TypeScript 7 by the rule set's no-restricted-paths; here, not in index.ts, so the rule set
// loads none of ESLint's plugins.
import fs from "node:fs"
import path from "node:path"

/** The names of the folders in `folder`; none when it is not there. */
export function foldersIn(folder: string): ReadonlyArray<string> {
  return fs.existsSync(folder)
    ? fs
        .readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    : []
}

/** What is outside root/src/`base`/: the rest of src/, its top's files, and the package's top. */
function outside(base: string): ReadonlyArray<string> {
  return [`./src/!(${base})/**`, "./src/*", "./!(src)/**", "./*"]
}

/** Each folder `name` of root/src/`base`/ reached from outside it only through its index.ts. */
function entryZones(base: string, names: ReadonlyArray<string>): ReadonlyArray<Zone> {
  return names.map((name) => ({
    target: [`./src/${base}/!(${name})/**`, ...outside(base)],
    from: `./src/${base}/${name}`,
    except: ["./index.ts"],
    message: `Import ${name} through src/${base}/${name}/index.ts.`,
  }))
}

/**
 * Each folder of root/src/`base`/ (a service) reached from another of them through its
 * index.ts, and from outside src/`base`/ only through src/`base`/index.ts, which hands them all
 * out and which none of them imports (it imports every one, that one among them).
 */
function entryFolderZones(base: string, names: ReadonlyArray<string>): ReadonlyArray<Zone> {
  return [
    ...names.map((name) => ({
      target: `./src/${base}/!(${name})/**`,
      from: `./src/${base}/${name}`,
      except: ["./index.ts"],
      message: `Import ${name} through its entry, src/${base}/${name}/index.ts (#/${base}/${name}).`,
    })),
    ...names.map((name) => ({
      target: outside(base),
      from: `./src/${base}/${name}`,
      message: `Import ${name} through src/${base}/index.ts: import { … } from "#/${base}".`,
    })),
    {
      target: `./src/${base}/*/**`,
      from: `./src/${base}/index.ts`,
      message: `Inside src/${base}/, import another through its own entry (#/${base}/<name>): src/${base}/index.ts imports every one, this one among them.`,
    },
  ]
}

/** The zones of an app whose modules are its components (ImportOptions.componentModules). */
function componentModuleZones(root: string): ReadonlyArray<Zone> {
  const modules = foldersIn(path.join(root, "src", "modules"))
  return [
    // A module's service file (`<Module>.service.ts`, beside its component) is the single entry
    // for what is below it: its nested modules reach the files at its top through it alone, never
    // its component (its index.ts would make a cycle) or the helpers its service re-exports, as
    // `index.ts` is the module's entry for whoever draws it; its stylesheet,
    // `<Module>.module.css`, which its nested modules may share, as well.
    ...moduleFolders(root).map((folder) => {
      const name = path.basename(folder)
      return {
        target: `./${folder}/modules/**`,
        from: `./${folder}`,
        except: [`./${name}.service.ts`, `./${name}.module.css`, "./modules", "./components"],
        message: `Import ${folder}'s service layer through its entry, ${name}.service.ts (\`#/${folder.slice("src/".length)}/${name}.service\`): the one way in from below.`,
      }
    }),
    ...entryFolderZones("services", foldersIn(path.join(root, "src", "services"))),
    ...modules.map((name) => ({
      target: `./src/modules/!(${name})/**`,
      from: `./src/modules/${name}`,
      message: `A module imports no other module (${name}): what two modules share is a service (src/services/) or a component (src/components/).`,
    })),
    {
      target: "./src/components/**",
      from: "./src/modules",
      message: "A component imports no module: modules use the components they share.",
    },
    {
      target: "./src/services/**",
      from: "./src/modules",
      message: "A service imports no module: modules read the services, never the other way round.",
    },
    {
      target: "./src/services/**",
      from: "./src/components",
      message: "A service imports no component: components read the services.",
    },
  ]
}

/** A zone: what `target`'s files may not import from `from` (import-x/no-restricted-paths' shape). */
export interface Zone {
  readonly target: string | ReadonlyArray<string>
  readonly from: string
  readonly except?: ReadonlyArray<string>
  readonly message: string
}

/** Every component module under root/src/modules/, nested ones included, as a path from root. */
export function moduleFolders(root: string, folder = "src/modules"): ReadonlyArray<string> {
  return foldersIn(path.join(root, folder)).flatMap((name) => [
    `${folder}/${name}`,
    ...moduleFolders(root, `${folder}/${name}/modules`),
  ])
}

/** A package's zones: its modules' entries, and an app's layers with `componentModules`. */
export function zonesOf(root: string, componentModules: boolean): ReadonlyArray<Zone> {
  return [
    ...entryZones("modules", foldersIn(path.join(root, "src", "modules"))),
    ...(componentModules ? componentModuleZones(root) : []),
  ]
}

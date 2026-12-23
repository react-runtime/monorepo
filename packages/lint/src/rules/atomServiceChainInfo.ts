// atom-service-chain-info on TypeScript 7: the eslint module's atomServiceChainInfo.ts judged over
// atoms.ts' reading of the program, the same judgement and the same message. See it for what it
// shows and why: the chain across services behind an atom read, at the read, drawn as a tree.
// Information for the editor alone: the analysis judges it when its host asks (`info`), which an
// editor's host does and the command line does not, as ESLint's ran only when the editor's config's
// settings asked (a hover or inlay hint instead is still an open question).
import fs from "node:fs"
import { isCallExpression, type Expression, type SourceFile } from "@typescript/native/ast"
import { MutableHashMap } from "effect"
import {
  labelOf,
  moduleOf,
  readArguments,
  serviceOf,
  SERVICES_FOLDER,
  slashed,
  TEST_FILE,
  type Atoms,
  type Definition,
} from "./atoms.ts"
import { findingAt, type Finding } from "./finding.ts"
import { memo, nodeKey } from "./tree.ts"

/** What atom-service-chain-info reads, as its ESLint options name them. */
export interface ServiceChainNames {
  readonly getters: ReadonlySet<string>
  readonly hooks: ReadonlySet<string>
}

const folders = MutableHashMap.empty<string, boolean>()
/** Whether `folder` is a folder on disk, looked up once a folder (not once a read). */
const isFolder = (folder: string): boolean =>
  memo(folders, folder, () => {
    try {
      return fs.statSync(folder).isDirectory()
    } catch {
      return false
    }
  })

/**
 * The service a file belongs to: the services folder it is in; for a file outside one, its
 * module's services folder where the module has one, else its module.
 */
const homeOf = (file: string): string => {
  if (slashed(file).split("/").slice(0, -1).includes(SERVICES_FOLDER)) return serviceOf(file)
  const folder = `${moduleOf(file)}/${SERVICES_FOLDER}`
  return isFolder(folder) ? folder : serviceOf(file)
}

/** The folder a module keeps the modules nested in it in. */
const MODULES_FOLDER = "modules"

/** How deep a service sits in the module tree: the modules folders above it. */
const levelOf = (home: string): number =>
  slashed(home)
    .split("/")
    .filter((part) => part === MODULES_FOLDER).length

/** A path of reads across services: the atoms it enters a service at, the atom read first. */
type Chain = ReadonlyArray<Definition>

/** Every path of reads below `definition`, each named by the atoms it enters a service at. */
const chainsOf = async (atoms: Atoms, definition: Definition): Promise<ReadonlyArray<Chain>> => {
  const walk = async (
    at: Definition,
    chain: Chain,
    seen: ReadonlySet<string>,
  ): Promise<ReadonlyArray<Chain>> => {
    const all = await atoms.readsOf(at)
    const reads = all.filter((read) => !seen.has(nodeKey(read.node)))
    if (reads.length === 0) return [chain]
    const further = await Promise.all(
      reads.map(async (read) =>
        walk(
          read,
          homeOf(read.file) === homeOf(at.file) ? chain : [...chain, read],
          new Set([...seen, nodeKey(read.node)]),
        ),
      ),
    )
    return further.flat()
  }
  return walk(definition, [definition], new Set([nodeKey(definition.node)]))
}

/** An atom a chain enters a service at: its label, and its service's level in the module tree. */
interface Entry {
  readonly label: string
  readonly level: number
}

/** The atoms a chain enters a service at below the atom read, and what each reaches in turn. */
interface Branch extends Entry {
  readonly below: ReadonlyArray<Branch>
}

/** The paths below the atom read as a tree: each atom once under the one it is reached from. */
const branchesOf = (paths: ReadonlyArray<ReadonlyArray<Entry>>): ReadonlyArray<Branch> =>
  [...new Map(paths.flatMap((path) => path.slice(0, 1)).map((entry) => [entry.label, entry]))].map(
    ([label, entry]) => ({
      ...entry,
      below: branchesOf(
        paths.filter((path) => path[0]?.label === label).map((path) => path.slice(1)),
      ),
    }),
  )

/** What a tree's lines are made of: the lines so far, and the atoms whose branches they show. */
interface Drawn {
  readonly lines: ReadonlyArray<string>
  readonly shown: ReadonlySet<string>
}

/** How many columns an atom sits right of the one reading it: the levels its service is up. */
const stepOf = (from: number, to: Entry): number => Math.max(1, from - to.level)

/** A tree's lines, each atom on its own, in the column of its level from the atom read. */
const drawn = (
  branches: ReadonlyArray<Branch>,
  from: Entry & { readonly column: number },
  above: Drawn,
): Drawn =>
  branches
    .toSorted((one, other) => stepOf(from.level, other) - stepOf(from.level, one))
    .reduce<Drawn>((sofar, branch) => {
      const column = from.column + stepOf(from.level, branch)
      const line = `${" ".repeat((column - 1) * 4)}→ ${branch.label}`
      if (branch.below.length === 0) return { lines: [...sofar.lines, line], shown: sofar.shown }
      if (sofar.shown.has(branch.label))
        return { lines: [...sofar.lines, `${line} (as above)`], shown: sofar.shown }
      return drawn(
        branch.below,
        { ...branch, column },
        { lines: [...sofar.lines, line], shown: new Set([...sofar.shown, branch.label]) },
      )
    }, above)

/** An atom as a chain's entry. */
const entryOf = (entry: Definition): Entry => ({
  label: labelOf(entry),
  level: levelOf(homeOf(entry.file)),
})

/** atom-service-chain-info's judge: the chains behind the atom reads a file makes. */
export const atomServiceChainInfo = (
  atoms: Atoms,
  names: ServiceChainNames,
): ((file: SourceFile) => Promise<ReadonlyArray<Finding>>) => {
  /** A read of `argument`'s atom, shown with its chains when they cross a service. */
  const show = async (
    file: SourceFile,
    reader: string,
    argument: Expression,
  ): Promise<ReadonlyArray<Finding>> => {
    const definition = await atoms.definitionOf(argument)
    if (definition === undefined) return []
    const chains = await chainsOf(atoms, definition)
    if (homeOf(definition.file) === reader && chains.every((chain) => chain.length === 1)) return []
    const reached = new Set(chains.flatMap((chain) => chain.map((entry) => homeOf(entry.file))))
    const { lines } = drawn(
      branchesOf(chains.map((chain) => chain.slice(1).map(entryOf))),
      { ...entryOf(definition), column: 0 },
      { lines: [], shown: new Set() },
    )
    return [
      findingAt(
        "atom-service-chain-info",
        file,
        argument,
        `${labelOf(definition)} reaches ${String(reached.size)} ${reached.size === 1 ? "service" : "services"}${lines.length === 0 ? "" : `:\n${lines.join("\n")}`}`,
        "information",
      ),
    ]
  }

  return async (file) => {
    // A test reads what it checks.
    if (TEST_FILE.test(slashed(file.fileName))) return []
    const reader = homeOf(file.fileName)
    const read = await Promise.all(
      atoms
        .nodesIn(file)
        .filter(isCallExpression)
        .map(async (call) => readArguments(atoms, call, names)),
    )
    const found = await Promise.all(
      read.flat().map(async (argument) => show(file, reader, argument)),
    )
    return found.flat()
  }
}

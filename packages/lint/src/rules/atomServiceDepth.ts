// atom-service-depth on TypeScript 7: the eslint module's atomServiceDepth.ts judged over atoms.ts'
// reading of the program, the same judgement and the same message. See it for what it judges and
// why: an atom read of another component's service's atom is refused, at the read, when the chain
// behind it reaches more services than `maxServices`.
import { isCallExpression, type Expression, type SourceFile } from "@typescript/native/ast"
import {
  labelOf,
  moduleOf,
  readArguments,
  serviceOf,
  slashed,
  TEST_FILE,
  type Atoms,
  type Definition,
} from "./atoms.ts"
import { findingAt, relativeTo, type Finding } from "./finding.ts"
import { nodeKey } from "./tree.ts"

/** What atom-service-depth reads, as its ESLint options name them. */
export interface ServiceDepthNames {
  readonly getters: ReadonlySet<string>
  readonly hooks: ReadonlySet<string>
  /** How many services the chain behind an atom read from another component's service may reach. */
  readonly maxServices: number
  /** The root services' files, domain state, as patterns over paths from the project's folder. */
  readonly singletons: ReadonlyArray<RegExp>
}

/** The path of reads below an atom reaching the most services, each counted once. */
interface ServiceChain {
  /** The services it reaches, each once, in the order met. */
  readonly services: ReadonlyArray<string>
  /** Its atoms, each with its service. */
  readonly atoms: ReadonlyArray<readonly [label: string, service: string]>
}

/** The path of reads below `definition` reaching the most services, each counted once. */
const serviceChainOf = async (
  atoms: Atoms,
  definition: Definition,
  above: ReadonlySet<string> = new Set(),
): Promise<ServiceChain> => {
  const service = serviceOf(definition.file)
  const own: ServiceChain = { services: [service], atoms: [[labelOf(definition), service]] }
  const key = nodeKey(definition.node)
  if (above.has(key)) return own
  const seen = new Set([...above, key])
  const reads = await atoms.readsOf(definition)
  const chains = await Promise.all(
    reads
      .filter((read) => !seen.has(nodeKey(read.node)))
      .map(async (read): Promise<ServiceChain> => {
        const chain = await serviceChainOf(atoms, read, seen)
        return {
          services: [service, ...chain.services.filter((other) => other !== service)],
          atoms: [...own.atoms, ...chain.atoms],
        }
      }),
  )
  return chains.reduce(
    (best, chain) => (chain.services.length > best.services.length ? chain : best),
    own,
  )
}

/** A service as a message names it: the service file's name the chain met it at. */
const serviceName = (chain: ServiceChain, service: string): string => {
  const [label] = chain.atoms.find(([, at]) => at === service) ?? [service]
  return label.includes(".") ? label.slice(0, label.indexOf(".")) : label
}

/** A chain's boundary steps: each atom read from another service, after the one reading it. */
const boundaries = (chain: ServiceChain): string =>
  chain.atoms
    .map(([label, service], index) => {
      const [before, beforeService] = chain.atoms[index - 1] ?? ["", service]
      return beforeService === service ? "" : `${before} → ${label}`
    })
    .filter((step) => step !== "")
    .join(", ")

/** atom-service-depth's judge: the findings of the atom reads a file makes. */
export const atomServiceDepth = (
  atoms: Atoms,
  names: ServiceDepthNames,
  cwd: string,
): ((file: SourceFile) => Promise<ReadonlyArray<Finding>>) => {
  /**
   * A read of `argument`'s atom, refused when it is another component's reaching too many services.
   */
  const check = async (
    file: SourceFile,
    reader: string,
    argument: Expression,
  ): Promise<ReadonlyArray<Finding>> => {
    const definition = await atoms.definitionOf(argument)
    if (
      definition === undefined ||
      names.singletons.some((pattern) => pattern.test(relativeTo(cwd, definition.file))) ||
      moduleOf(definition.file) === reader
    )
      return []
    const chain = await serviceChainOf(atoms, definition)
    if (chain.services.length <= names.maxServices) return []
    return [
      findingAt(
        "atom-service-depth",
        file,
        argument,
        `${labelOf(definition)} reaches ${String(chain.services.length)} services (${chain.services.map((service) => serviceName(chain, service)).join(", ")}: ${boundaries(chain)}): an atom read from another component's service may reach ${String(names.maxServices)}. Hand down lifted state, and read domain state from a root service where it is needed.`,
      ),
    ]
  }

  return async (file) => {
    // A test reads what it checks: no dependency of the design's.
    if (TEST_FILE.test(slashed(file.fileName))) return []
    const reader = moduleOf(file.fileName)
    const read = await Promise.all(
      atoms
        .nodesIn(file)
        .filter(isCallExpression)
        .map(async (call) => readArguments(atoms, call, names)),
    )
    const found = await Promise.all(
      read.flat().map(async (argument) => check(file, reader, argument)),
    )
    return found.flat()
  }
}

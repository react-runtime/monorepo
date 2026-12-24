// no-unread-declarations on TypeScript 7: the eslint module's noUnreadDeclarations.ts asked of
// TypeScript 7, the same judgement and message. See it for what it judges and why: a shared service
// withRootProviders declares that none of its composition's services reads (their layers'
// requirements), nor another declaration, is refused at its declaration. Types are compared by
// their ids, which the server keeps one a type, and what is asked of a type is asked once (a large
// app's App asked 2,347 questions otherwise, most of them again for every service and step; an
// array is asked about only when its type is a reference, as every array's is).
import {
  isArrayLiteralExpression,
  isArrowFunction,
  isCallExpression,
  isFunctionExpression,
  isIdentifier,
  isObjectLiteralExpression,
  isOmittedExpression,
  isPropertyAssignment,
  isVariableDeclaration,
  SyntaxKind,
  type CallExpression,
  type Node,
  type SourceFile,
} from "@typescript/native/ast"
import type { Type } from "@typescript/native/async"
import { MutableHashMap } from "effect"
import { findingAt, type Finding } from "./finding.ts"
import { below, calleeName, memo, type DrawnTree } from "./tree.ts"

/** What no-unread-declarations reads, as its ESLint options name them. */
export interface UnreadNames {
  /** The steps declaring a component's services and its module-scoped ones. */
  readonly providers: ReadonlySet<string>
  /** The steps declaring shared services. */
  readonly rootProviders: ReadonlySet<string>
  readonly composers: ReadonlySet<string>
}

/** A step of the pipe calling one of `names`, if it does: the call. */
const stepCalling = (step: Node, names: ReadonlySet<string>): CallExpression | undefined =>
  isCallExpression(step) && names.has(calleeName(step) ?? "") ? step : undefined

/**
 * The first arguments of the `configure(S, { eager: true, ... })` calls in `node`: the services it
 * makes whether or not anything reads them.
 */
const eagerIn = (node: Node): ReadonlyArray<Node> =>
  below(node, node.getSourceFile())
    .filter(isCallExpression)
    .flatMap((call) => {
      const [service, options] = call.arguments
      return service !== undefined &&
        options !== undefined &&
        calleeName(call) === "configure" &&
        isObjectLiteralExpression(options) &&
        options.properties.some(
          (property) =>
            isPropertyAssignment(property) &&
            isIdentifier(property.name) &&
            property.name.text === "eager" &&
            property.initializer.kind === SyntaxKind.TrueKeyword,
        )
        ? [service]
        : []
    })

/** A call's arguments, an array literal's elements in place of it. */
const listed = (call: CallExpression): ReadonlyArray<Node> =>
  call.arguments.flatMap((argument): ReadonlyArray<Node> =>
    isArrayLiteralExpression(argument)
      ? argument.elements.filter((element) => !isOmittedExpression(element))
      : [argument],
  )

/** The name a message gives the composition a pipe makes: its variable's, else none. */
const compositionName = (pipe: CallExpression): string =>
  isVariableDeclaration(pipe.parent) && isIdentifier(pipe.parent.name)
    ? pipe.parent.name.text
    : "the composition"

/** no-unread-declarations' judge: the findings of the compositions a file composes. */
export const noUnreadDeclarations = (
  tree: DrawnTree,
  { providers, rootProviders, composers }: UnreadNames,
): ((file: SourceFile) => Promise<ReadonlyArray<Finding>>) => {
  const { checker, typeOfSymbol, typeAt } = tree

  const keys = MutableHashMap.empty<number, Promise<string | undefined>>()
  /** The key a service class or instance names (its `key`), if it names one. */
  const keyOf = async (type: Type): Promise<string | undefined> =>
    memo(keys, type.id, async () => {
      const property = await checker.getPropertyOfType(type, "key")
      const key = property === undefined ? undefined : await typeOfSymbol(property)
      return key?.isStringLiteralType() === true ? key.value : undefined
    })

  const members = MutableHashMap.empty<number, Promise<ReadonlyArray<Type>>>()
  /** The members of a union, a tuple's or an array's elements, or the type alone. */
  const membersOf = async (type: Type): Promise<ReadonlyArray<Type>> =>
    memo(members, type.id, async () => {
      if (type.isUnionType()) {
        const types = await type.getTypes()
        const each = await Promise.all(types.map(membersOf))
        return each.flat()
      }
      if (!type.isTypeReference()) return [type]
      if (type.isTupleType() || (await checker.isArrayType(type))) {
        const typeArguments = await checker.getTypeArguments(type)
        const elements = await Promise.all(typeArguments.map(membersOf))
        return elements.flat()
      }
      return [type]
    })

  /**
   * A layer type argument of a service's `layer` (Layer<ROut, E, RIn>: 0 what it provides, 2 what
   * it requires), its members; undefined when its layer is no Layer its types show.
   */
  const layers = MutableHashMap.empty<number, Promise<ReadonlyArray<Type> | undefined>>()
  const layerArgument = async (
    service: Type,
    at: number,
  ): Promise<ReadonlyArray<Type> | undefined> => {
    const layer = await memo(layers, service.id, async () => {
      const property = await checker.getPropertyOfType(service, "layer")
      const type = property === undefined ? undefined : await typeOfSymbol(property)
      return type?.isTypeReference() === true ? checker.getTypeArguments(type) : undefined
    })
    if (layer === undefined) return undefined
    const argument = layer.at(at)
    return argument === undefined ? [] : membersOf(argument)
  }

  const requirementKeys = MutableHashMap.empty<number, Promise<string | undefined>>()
  /** The key a requirement names: its own `key`, else its class's. */
  const requirementKey = async (requirement: Type): Promise<string | undefined> =>
    memo(requirementKeys, requirement.id, async () => {
      const own = await keyOf(requirement)
      if (own !== undefined) return own
      const symbol = await requirement.getSymbol()
      return symbol === undefined ? undefined : keyOf(await typeOfSymbol(symbol))
    })

  const instances = MutableHashMap.empty<number, Promise<Type | undefined>>()
  /** A class's instance: its first construct signature's return type, asked once a type. */
  const instanceOf = async (service: Type): Promise<Type | undefined> =>
    memo(instances, service.id, async () => {
      const [signature] = await service.getConstructSignatures()
      return signature === undefined ? undefined : signature.getReturnType()
    })

  /**
   * Whether `service` is among `requirements`: what its layer provides, its instance, or its key.
   */
  const isRead = async (service: Type, requirements: ReadonlyArray<Type>): Promise<boolean> => {
    const [provided, instance, key] = await Promise.all([
      layerArgument(service, 0),
      instanceOf(service),
      keyOf(service),
    ])
    const providedIds = new Set((provided ?? []).map((type) => type.id))
    const keyed = await Promise.all(
      requirements.map(async (requirement) =>
        key === undefined ? undefined : requirementKey(requirement),
      ),
    )
    return requirements.some(
      (requirement, index) =>
        providedIds.has(requirement.id) ||
        requirement.id === instance?.id ||
        (key !== undefined && keyed[index] === key),
    )
  }

  const provided = MutableHashMap.empty<number, Promise<ReadonlyArray<Type>>>()
  /**
   * What a providers step's argument provides: the services listed, or those a function form
   * returns.
   */
  const provisionsOf = async (argument: Node): Promise<ReadonlyArray<Type>> => {
    const type = await typeAt(argument)
    return memo(provided, type.id, async () => {
      const [signature] = await type.getCallSignatures()
      return signature === undefined ? [type] : membersOf(await signature.getReturnType())
    })
  }

  /** The findings of one composer's call. */
  const judgePipe = async (
    file: SourceFile,
    pipe: CallExpression,
  ): Promise<ReadonlyArray<Finding>> => {
    const stepsOf = (names: ReadonlySet<string>): ReadonlyArray<Node> =>
      pipe.arguments
        .map((step) => stepCalling(step, names))
        .filter((call) => call !== undefined)
        .flatMap(listed)
    const rootSteps = stepsOf(rootProviders)
    // One configured eager is made whether or not anything reads it: never unread.
    const eagerKeys = await Promise.all(
      rootSteps.flatMap(eagerIn).map(async (service) => keyOf(await typeAt(service))),
    )
    const eager = new Set(eagerKeys)
    const declaredBySteps = await Promise.all(
      rootSteps.map(async (argument) => {
        const provisions = await provisionsOf(argument)
        return provisions.map((provision) => ({ argument, provision }))
      }),
    )
    const declared = declaredBySteps.flat()
    const declaredKeys = await Promise.all(declared.map(async (one) => keyOf(one.provision)))
    const shared = declared.filter((_, index) => !eager.has(declaredKeys[index]))
    if (shared.length === 0) return []
    const componentProvisions = await Promise.all(stepsOf(providers).map(provisionsOf))
    const fromProviders = await Promise.all(
      componentProvisions.flat().map(async (provision) => layerArgument(provision, 2)),
    )
    const fromShared = await Promise.all(
      shared.map(async ({ provision }) => layerArgument(provision, 2)),
    )
    // A service whose layer the types do not show: what it reads is not known.
    if (fromProviders.includes(undefined) || fromShared.includes(undefined)) return []
    const read = [...fromProviders, ...fromShared].flatMap((types) => types ?? [])
    const composition = compositionName(pipe)
    const judged = await Promise.all(
      shared.map(async ({ argument, provision }) => {
        const key = await keyOf(provision)
        if (key === undefined || (await isRead(provision, read))) return []
        // As written where it is listed; in a function form by its key's last segment.
        const service =
          isArrowFunction(argument) || isFunctionExpression(argument)
            ? key.replace(/^.*\//u, "")
            : argument.getText(file)
        return [
          findingAt(
            "no-unread-declarations",
            file,
            argument,
            `${service} is declared with withRootProviders, and none of ${composition}'s services read it: take it out of withRootProviders.`,
          ),
        ]
      }),
    )
    return judged.flat()
  }

  return async (file) => {
    // A file naming no declaring step has nothing to check.
    if ([...rootProviders].every((name) => !file.text.includes(name))) return []
    const found = await Promise.all(
      tree
        .nodesIn(file)
        .filter(isCallExpression)
        .filter((call) => composers.has(calleeName(call) ?? ""))
        .map(async (pipe) => judgePipe(file, pipe)),
    )
    return found.flat()
  }
}

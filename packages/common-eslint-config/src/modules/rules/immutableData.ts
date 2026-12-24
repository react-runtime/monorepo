// immutable-data on TypeScript 7: eslint-plugin-functional's
// functional/immutable-data (10.0.1) ported for the options the lint config gives it (accessor
// patterns left alone, a type's location turning it off; its other options at their defaults:
// classes, maps and sets judged, an immediate mutation of a new array allowed, `let` and
// parameters judged as `const`), its findings and messages the same. A change to an existing
// object or array is reported: a property assigned, deleted or counted up or down, an array's,
// map's or set's mutator called, Object.assign and its kin on a variable; never a property set in
// a class's constructor, nor a mutator called on what a chain has just made (`[...xs].sort()`). A
// change is left alone when the expression's root (its leftmost name, else the expression) has a
// type the specifiers name, by where the type is declared (ts-declaration-location: a package, the
// platform's lib, the program's own files) and its printed name. Only what would be reported has
// its types asked, together, once a type; the plugin asked the root's type of every assignment,
// update and call in a file.
import fs from "node:fs"
import {
  isArrayLiteralExpression,
  isAsExpression,
  isBinaryExpression,
  isCallExpression,
  isClassDeclaration,
  isClassExpression,
  isConstructorDeclaration,
  isDeleteExpression,
  isElementAccessExpression,
  isGetAccessorDeclaration,
  isIdentifier,
  isMethodDeclaration,
  isModuleDeclaration,
  isNewExpression,
  isNonNullExpression,
  isParenthesizedExpression,
  isPostfixUnaryExpression,
  isPrefixUnaryExpression,
  isPrivateIdentifier,
  isPropertyAccessExpression,
  isSetAccessorDeclaration,
  isStringLiteral,
  isTypeOfExpression,
  isVoidExpression,
  SyntaxKind,
  type CallExpression,
  type ElementAccessExpression,
  type Expression,
  type Identifier,
  type Node,
  type PropertyAccessExpression,
  type SourceFile,
} from "@typescript/native/ast"
import {
  isTypeReference,
  TypeFlags,
  TypeFormatFlags,
  type Project,
  type SourceFileMetadata,
  type Type,
} from "@typescript/native/async"
import { MutableHashMap, Option } from "effect"
import type { RuleFinding } from "#/modules/analysis/index"

/** The rule's name in its set. */
export const IMMUTABLE_DATA = "immutable-data"

/**
 * A type's location and name, as eslint-plugin-functional's type specifiers give them: where it
 * is declared (`package`, `lib`, the program's own `file`), and, for a `lib` one, the names and
 * patterns its printed name must match (`name`, `pattern`) and must not (`ignoreName`,
 * `ignorePattern`).
 */
export interface TypeSpecifier {
  readonly from: "package" | "lib" | "file"
  readonly name?: string | ReadonlyArray<string>
  readonly pattern?: string | ReadonlyArray<string>
  readonly ignoreName?: string | ReadonlyArray<string>
  readonly ignorePattern?: string | ReadonlyArray<string>
}

/** What the rule reads: the accessors left alone, and the types it is off for. */
export interface ImmutableDataOptions {
  /** Accessor patterns (`process.env.*`) whose changes are left alone: ignoreAccessorPattern. */
  readonly ignoreAccessorPattern: ReadonlyArray<string>
  /** A root of these types turns it off: overrides' `{ specifiers, disable: true }`. */
  readonly disableFor: ReadonlyArray<TypeSpecifier>
}

/**
 * What immutable-data leaves to the state rule: a library's object, changed through its own
 * interface wherever code holds one, a value of a type a package declares (a React
 * ref, VS Code's objects) or the platform's lib does (a DOM element, a URL), but the language's
 * containers (arrays, tuples, maps, sets, records, object types), which are data; and the
 * process's facilities, which no-foreign-mutation keeps to tests and entry points.
 */
export const LIBRARY_TYPES: ReadonlyArray<TypeSpecifier> = Object.freeze([
  Object.freeze({ from: "package" }),
  Object.freeze({
    from: "lib",
    pattern: "^",
    ignorePattern: Object.freeze([
      String.raw`^(?:Readonly)?(?:Array|Map|Set|WeakMap|WeakSet)\b`,
      String.raw`^(?:Record|Partial|Required|Pick|Omit|Object)\b`,
      String.raw`\[\]$`,
      "^readonly ",
      "^[[{]",
    ]),
  }),
])
export const PROCESS_FACILITIES: ReadonlyArray<string> = Object.freeze([
  "process.env.*",
  "process.exitCode",
  "process.title",
])

/** The plugin's messages. */
const MESSAGES = Object.freeze({
  generic: "Modifying an existing object/array is not allowed.",
  object: "Modifying properties of existing object not allowed.",
  array: "Modifying an array is not allowed.",
  map: "Modifying a map is not allowed.",
  set: "Modifying a set is not allowed.",
})

/** The plugin's method sets: what changes an array, a map, a set, an object. */
const ARRAY_MUTATORS = Object.freeze([
  "copyWithin",
  "fill",
  "pop",
  "push",
  "reverse",
  "shift",
  "sort",
  "splice",
  "unshift",
])
const MAP_MUTATORS = Object.freeze(["clear", "delete", "set"])
const SET_MUTATORS = Object.freeze(["add", "clear", "delete"])
const OBJECT_MUTATORS = Object.freeze([
  "assign",
  "defineProperties",
  "defineProperty",
  "setPrototypeOf",
])

/** And what makes a new one, after which a mutator changes nothing existing. */
const ARRAY_MAKERS = Object.freeze(["concat", "slice", "filter", "map", "reduce", "reduceRight"])
const ARRAY_CONSTRUCTORS = Object.freeze(["from", "of"])
const SET_MAKERS = Object.freeze(["difference", "intersection", "symmetricDifference", "union"])
const OBJECT_MAKERS = Object.freeze([
  "create",
  "entries",
  "fromEntries",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "getOwnPropertyNames",
  "getOwnPropertySymbols",
  "groupBy",
  "keys",
  "values",
])

/** How the plugin prints a type to match its patterns. */
const TYPE_FORMAT: TypeFormatFlags =
  TypeFormatFlags.AddUndefined |
  TypeFormatFlags.NoTruncation |
  TypeFormatFlags.OmitParameterModifiers |
  TypeFormatFlags.UseFullyQualifiedType |
  TypeFormatFlags.WriteArrayAsGenericType |
  TypeFormatFlags.WriteArrowStyleSignature |
  TypeFormatFlags.WriteTypeArgumentsOfSignature

/** The types TypeScript's getBaseConstraintOfType answers for; every other has none. */
const CONSTRAINED =
  TypeFlags.InstantiableNonPrimitive |
  TypeFlags.UnionOrIntersection |
  TypeFlags.TemplateLiteral |
  TypeFlags.StringMapping |
  TypeFlags.Index

/** A member expression, ESTree's MemberExpression: `a.b` or `a[b]`. */
type Member = PropertyAccessExpression | ElementAccessExpression

const isMember = (node: Node): node is Member =>
  isPropertyAccessExpression(node) || isElementAccessExpression(node)

/** `node` without its parentheses, which ESTree does not keep. */
const bare = (node: Expression): Expression =>
  isParenthesizedExpression(node) ? bare(node.expression) : node

/** Whether `kind` is an assignment's operator (`=`, `+=`, `??=` and the rest). */
const assigns = (kind: SyntaxKind): boolean =>
  kind >= SyntaxKind.FirstAssignment && kind <= SyntaxKind.LastAssignment

/** The leftmost name of a member chain: the plugin's findRootIdentifier. */
const rootIdentifier = (node: Expression): Identifier | undefined => {
  const inner = bare(node)
  if (isIdentifier(inner)) return inner
  return isMember(inner) ? rootIdentifier(inner.expression) : undefined
}

/** A member's name when ESTree's property is an identifier: `a.push`, `a[push]`. */
const memberName = (member: Member): string | undefined => {
  if (isPropertyAccessExpression(member))
    return isIdentifier(member.name) ? member.name.text : undefined
  return isIdentifier(member.argumentExpression) ? member.argumentExpression.text : undefined
}

/**
 * An expression's text as the plugin's getNodeIdentifierText reads it (`process.env.FOO`): names
 * joined by dots, a part it cannot name `undefined`.
 */
const textOf = (node: Node): string | undefined => {
  if (isParenthesizedExpression(node) || isAsExpression(node) || isNonNullExpression(node))
    return textOf(node.expression)
  if (isIdentifier(node) || isPrivateIdentifier(node)) return node.text
  if (node.kind === SyntaxKind.ThisKeyword) return "this"
  if (isBinaryExpression(node) && assigns(node.operatorToken.kind)) return textOf(node.left)
  if (isPropertyAccessExpression(node))
    return `${String(textOf(node.expression))}.${String(textOf(node.name))}`
  if (isElementAccessExpression(node))
    return `${String(textOf(node.expression))}.${String(textOf(node.argumentExpression))}`
  if (isDeleteExpression(node) || isTypeOfExpression(node) || isVoidExpression(node))
    return textOf(node.expression)
  if (
    isPrefixUnaryExpression(node) &&
    node.operator !== SyntaxKind.PlusPlusToken &&
    node.operator !== SyntaxKind.MinusMinusToken
  )
    return textOf(node.operand)
  return undefined
}

/** The plugin's escape of an accessor pattern's part (escape-string-regexp). */
const escaped = (text: string): string =>
  text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`).replaceAll("-", String.raw`\x2d`)

/** The plugin's accessorPatternMatch: a pattern's parts against a text's, `*` one, `**` any. */
const accessorMatches = (
  [pattern, ...rest]: ReadonlyArray<string>,
  parts: ReadonlyArray<string>,
  allowExtra = false,
): boolean => {
  if (pattern === undefined) return allowExtra || parts.length === 0
  if (pattern === "**")
    return parts.length === 0
      ? accessorMatches(rest, [], allowExtra)
      : parts.some((_, offset) => accessorMatches(rest, parts.slice(offset), true))
  if (pattern === "*") return parts.length > 0 && accessorMatches(rest, parts.slice(1), allowExtra)
  const part = new RegExp(`^${escaped(pattern).replaceAll(String.raw`\*`, ".*")}$`, "u")
  return part.test(String(parts[0])) && accessorMatches(rest, parts.slice(1), allowExtra)
}

/** Whether a change of `node` is left alone by the accessor patterns (shouldIgnorePattern). */
const ignoredBy = (patterns: ReadonlyArray<string>, node: Node): boolean => {
  const text = textOf(node)
  return (
    text !== undefined &&
    patterns.some((pattern) => accessorMatches(pattern.split("."), text.split(".")))
  )
}

/** A change the rule may report: what changes, and where its root is read from. */
type Candidate =
  | {
      readonly kind: "assign" | "delete" | "update"
      readonly node: Node
      readonly target: Member
      readonly inConstructor: boolean
    }
  | {
      readonly kind: "call"
      readonly node: CallExpression
      readonly callee: Member
      readonly name: string
    }

/** Whether `name` is one a call is judged for. */
const judgedName = (name: string): boolean =>
  [ARRAY_MUTATORS, MAP_MUTATORS, SET_MUTATORS, OBJECT_MUTATORS].some((names) =>
    names.includes(name),
  )

/** `node`'s change, if it is one the rule judges. */
const candidateOf = (node: Node, inConstructor: boolean): Candidate | undefined => {
  if (isBinaryExpression(node) && assigns(node.operatorToken.kind)) {
    const target = bare(node.left)
    return isMember(target) ? { kind: "assign", node, target, inConstructor } : undefined
  }
  if (isDeleteExpression(node)) {
    const target = bare(node.expression)
    return isMember(target) ? { kind: "delete", node, target, inConstructor } : undefined
  }
  if (
    (isPrefixUnaryExpression(node) || isPostfixUnaryExpression(node)) &&
    (node.operator === SyntaxKind.PlusPlusToken || node.operator === SyntaxKind.MinusMinusToken)
  ) {
    const target = bare(node.operand)
    return isMember(target) ? { kind: "update", node, target, inConstructor } : undefined
  }
  if (!isCallExpression(node)) return undefined
  const callee = bare(node.expression)
  if (!isMember(callee)) return undefined
  const name = memberName(callee)
  return name !== undefined && judgedName(name) ? { kind: "call", node, callee, name } : undefined
}

/** Whether `node` is a class's method or accessor: ESTree's MethodDefinition, not a constructor. */
const isClassMethod = (node: Node): boolean =>
  (isMethodDeclaration(node) || isGetAccessorDeclaration(node) || isSetAccessorDeclaration(node)) &&
  (isClassDeclaration(node.parent) || isClassExpression(node.parent))

/** Every change below `node` the rule judges, each knowing whether a constructor holds it. */
const candidatesIn = (node: Node, inConstructor: boolean): ReadonlyArray<Candidate> => {
  const inside = isConstructorDeclaration(node) || (!isClassMethod(node) && inConstructor)
  const own = candidateOf(node, inside)
  const below = [...node.childrenIter()].flatMap((child) => candidatesIn(child, inside))
  return own === undefined ? below : [own, ...below]
}

/** A specifier's names and patterns, as the plugin upgrades them. */
interface Names {
  readonly include: ReadonlyArray<string | RegExp>
  readonly exclude: ReadonlyArray<string | RegExp>
}

const listed = (value: string | ReadonlyArray<string> | undefined): ReadonlyArray<string> =>
  value === undefined ? [] : [value].flat()

const namesOf = (specifier: TypeSpecifier): Names => ({
  include: [
    ...listed(specifier.name),
    ...listed(specifier.pattern).map((one) => new RegExp(one, "u")),
  ],
  exclude: [
    ...listed(specifier.ignoreName),
    ...listed(specifier.ignorePattern).map((one) => new RegExp(one, "u")),
  ],
})

/** Whether `text` is a name or matches a pattern. */
const named = (text: string, patterns: ReadonlyArray<string | RegExp>): boolean =>
  patterns.some((pattern) => (typeof pattern === "string" ? pattern === text : pattern.test(text)))

/** Answers kept once asked, by key (a type's by its id, a file's by its path), for one judging. */
const kept = <V>() => {
  const store = MutableHashMap.empty<string | number, Promise<V>>()
  return async (key: string | number, ask: () => Promise<V>): Promise<V> => {
    const held = Option.getOrUndefined(MutableHashMap.get(store, key))
    if (held !== undefined) return held
    const asked = ask()
    MutableHashMap.set(store, key, asked)
    return asked
  }
}

/** The rule's judge of a project: a file's findings. */
export const immutableData = (
  project: Project,
  { ignoreAccessorPattern, disableFor }: ImmutableDataOptions,
): ((file: SourceFile) => Promise<ReadonlyArray<RuleFinding>>) => {
  const { checker, program } = project
  const specifiers = disableFor.map((specifier) => ({ specifier, names: namesOf(specifier) }))
  const ignored = (node: Node): boolean => ignoredBy(ignoreAccessorPattern, node)

  const symbols = kept<Awaited<ReturnType<Type["getSymbol"]>>>()
  const metadata = kept<SourceFileMetadata | undefined>()
  const printed = kept<string>()
  const aliased = kept<string | undefined>()
  const declaresModules = kept<boolean>()

  /** The type of `node` as the plugin reads it: its base constraint, else itself. */
  const typeOf = async (node: Node): Promise<Type> => {
    const type = await checker.getTypeAtLocation(node)
    return (type.flags & CONSTRAINED) === 0
      ? type
      : ((await checker.getBaseConstraintOfType(type)) ?? type)
  }
  const symbolOf = async (type: Type) => symbols(type.id, async () => type.getSymbol())

  /** The declarations of `type`'s symbol, with their files' metadata. */
  const declarationsOf = async (type: Type) => {
    const symbol = await symbolOf(type)
    const declarations = symbol?.declarations ?? []
    const files = await Promise.all(
      declarations.map(async (one) =>
        metadata(one.path, async () => program.getSourceFileMetadataByPath(one.path)),
      ),
    )
    return { declarations, files }
  }

  /** Whether one of `type`'s declarations is in a `declare module "…"` block. */
  const inDeclaredModule = async (type: Type): Promise<boolean> => {
    const { declarations } = await declarationsOf(type)
    const found = await Promise.all(
      declarations.map(async (one) => {
        // A file whose text declares no module by a name holds none: its tree is never asked.
        const declares = await declaresModules(one.path, async () =>
          /\bmodule\s*["'`]/u.test(await fs.promises.readFile(one.path, "utf8")),
        )
        if (!declares) return false
        const node = await one.resolve(project)
        const moduleOf = (above: Node | undefined): boolean =>
          above !== undefined &&
          above.kind !== SyntaxKind.SourceFile &&
          ((isModuleDeclaration(above) && isStringLiteral(above.name)) || moduleOf(above.parent))
        return moduleOf(node)
      }),
    )
    return found.some(Boolean)
  }

  /** ts-declaration-location's typeMatchesSpecifier, for a specifier's `from`. */
  const declaredIn = async (from: TypeSpecifier["from"], type: Type): Promise<boolean> => {
    const { declarations, files } = await declarationsOf(type)
    // An intrinsic type (string, number) declares nothing: the lib's.
    const lib = declarations.length === 0 || files.some((file) => file?.isDefaultLibrary === true)
    if (from === "lib") return lib
    if (lib) return false
    const inPackage =
      files.some((file) => file?.isFromExternalLibrary === true) || (await inDeclaredModule(type))
    return from === "package"
      ? inPackage
      : !inPackage && declarations.some((one) => !one.path.includes("/node_modules/"))
  }

  /** The plugin's typeMatchesSpecifierDeep: `type`, or a type argument of its alias, at any depth. */
  const declaredDeep = async (from: TypeSpecifier["from"], type: Type): Promise<boolean> => {
    if (await declaredIn(from, type)) return true
    const typeArguments = await type.getAliasTypeArguments()
    const found = await Promise.all(
      typeArguments.map(async (argument) => declaredDeep(from, argument)),
    )
    return found.some(Boolean)
  }

  /** The plugin's typeMatchesPattern for a type read off an expression (no type node). */
  const matchesNames = async (type: Type, { include, exclude }: Names): Promise<boolean> => {
    if (include.length === 0) return false
    const alias = await aliased(type.id, async () => {
      // The plugin reads a type reference's target's alias, which an interface or class has not.
      const holder = isTypeReference(type) ? await type.getTarget() : type
      const symbol = await holder.getAliasSymbol()
      return symbol?.name
    })
    if (alias !== undefined && named(alias, exclude)) return false
    const value = await printed(type.id, async () =>
      checker.typeToString(type, undefined, TYPE_FORMAT),
    )
    if (named(value, exclude)) return false
    const generic = /^(?<name>[^<]+)<.+>$/u.exec(value)?.groups?.name
    return generic !== undefined && named(generic, exclude)
      ? false
      : (alias !== undefined && named(alias, include)) ||
          named(value, include) ||
          (generic !== undefined && named(generic, include))
  }

  /** Whether a change rooted at `target` is off: its root's type is one the specifiers name. */
  const offFor = async (target: Expression): Promise<boolean> => {
    const type = await typeOf(rootIdentifier(target) ?? target)
    const found = await Promise.all(
      specifiers.map(
        async ({ specifier, names }) =>
          (await declaredDeep(specifier.from, type)) &&
          (names.include.length === 0 || (await matchesNames(type, names))),
      ),
    )
    return found.some(Boolean)
  }

  /** The plugin's typeMatches: the lib's type of that name, or a union holding one. */
  const isLibType = async (type: Type, name: string): Promise<boolean> => {
    const symbol = await symbolOf(type)
    if (symbol?.name === name && (await declaredIn("lib", type))) return true
    // A union alone, as the plugin's isUnionType compares the flags whole.
    if (type.flags !== TypeFlags.Union || !type.isUnionType()) return false
    const members = await type.getTypes()
    const found = await Promise.all(members.map(async (member) => isLibType(member, name)))
    return found.some(Boolean)
  }
  const nodeIs = async (node: Node, name: string): Promise<boolean> =>
    isLibType(await typeOf(node), name)

  /** The plugin's isInChainCallAndFollowsNew: the chain starts at what was just made. */
  const followsNew = async (node: Expression): Promise<boolean> => {
    const inner = bare(node)
    if (isMember(inner) || isAsExpression(inner)) return followsNew(inner.expression)
    if (isArrayLiteralExpression(inner)) return true
    if (isNewExpression(inner)) {
      const type = await typeOf(inner.expression)
      const made = await Promise.all(
        ["ArrayConstructor", "MapConstructor", "SetConstructor"].map(async (one) =>
          isLibType(type, one),
        ),
      )
      return made.some(Boolean)
    }
    if (!isCallExpression(inner)) return false
    const callee = bare(inner.expression)
    if (!isMember(callee)) return false
    const name = memberName(callee)
    if (name === undefined) return false
    if (ARRAY_CONSTRUCTORS.includes(name) && (await nodeIs(callee.expression, "ArrayConstructor")))
      return true
    if (ARRAY_MAKERS.includes(name) || SET_MAKERS.includes(name)) return true
    if (OBJECT_MAKERS.includes(name) && (await nodeIs(callee.expression, "ObjectConstructor")))
      return true
    if (name !== "split") return false
    const split = await typeOf(callee.expression)
    return (split.flags & TypeFlags.StringLiteral) !== 0
  }

  /** The message a call is reported with, or none. */
  const callMessage = async (
    candidate: Extract<Candidate, { kind: "call" }>,
  ): Promise<string | undefined> => {
    const { node, callee, name } = candidate
    if (ignored(callee.expression)) return undefined
    const mutates = async (names: ReadonlyArray<string>, type: string): Promise<boolean> =>
      names.includes(name) && !(await followsNew(callee)) && (await nodeIs(callee.expression, type))
    if (await mutates(ARRAY_MUTATORS, "Array")) return MESSAGES.array
    if (await mutates(SET_MUTATORS, "Set")) return MESSAGES.set
    if (await mutates(MAP_MUTATORS, "Map")) return MESSAGES.map
    const [first] = node.arguments
    const changed = first === undefined ? undefined : bare(first)
    return changed !== undefined &&
      OBJECT_MUTATORS.includes(name) &&
      node.arguments.length >= 2 &&
      (isIdentifier(changed) || isMember(changed)) &&
      !ignored(changed) &&
      (await nodeIs(callee.expression, "ObjectConstructor"))
      ? MESSAGES.object
      : undefined
  }

  /** The message `candidate` is reported with, its root's type aside; none when it is not. */
  const messageOf = async (candidate: Candidate): Promise<string | undefined> => {
    if (candidate.kind === "call") return callMessage(candidate)
    if (ignored(candidate.target)) return undefined
    // A property set in a constructor initializes the object (assignments alone).
    return candidate.kind === "assign" && candidate.inConstructor ? undefined : MESSAGES.generic
  }

  return async (file) => {
    const found = await Promise.all(
      candidatesIn(file, false).map(async (candidate): Promise<RuleFinding | undefined> => {
        const message = await messageOf(candidate)
        if (message === undefined) return undefined
        const root = candidate.kind === "call" ? candidate.callee : candidate.target
        if (await offFor(root)) return undefined
        return {
          rule: IMMUTABLE_DATA,
          fileName: file.fileName,
          start: file.getLineAndCharacterOfPosition(candidate.node.getStart(file)),
          end: file.getLineAndCharacterOfPosition(candidate.node.end),
          message,
        }
      }),
    )
    return found.filter((one) => one !== undefined)
  }
}

// standalone-covers-descendants on TypeScript 7: the eslint module's standaloneCoversDescendants.ts
// asked through TypeScript 7's API, the same judgement and the same message. See it for what it
// judges and why: at a `standalone()` closing a composer's pipe, what the component and those drawn
// inside it read from above that nothing above them provides is reported with the components the
// story lacks. The walk below a story is threaded in order, as the ESLint rule's is, so what it
// visits and reports is the same.
import {
  findAncestor,
  isArrayLiteralExpression,
  isArrowFunction,
  isAsExpression,
  isBinaryExpression,
  isCallExpression,
  isClassDeclaration,
  isConditionalExpression,
  isElementAccessExpression,
  isExportAssignment,
  isExportDeclaration,
  isExportSpecifier,
  isFunctionDeclaration,
  isFunctionExpression,
  isFunctionLike,
  isIdentifier,
  isImportDeclaration,
  isImportSpecifier,
  isJsxAttribute,
  isJsxElement,
  isJsxExpression,
  isJsxFragment,
  isJsxOpeningElement,
  isJsxSelfClosingElement,
  isNamedExports,
  isNamedImports,
  isNonNullExpression,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isSatisfiesExpression,
  isShorthandPropertyAssignment,
  isSourceFile,
  isSpreadElement,
  isVariableDeclaration,
  SyntaxKind,
  type ArrowFunction,
  type CallExpression,
  type Expression,
  type ExportSpecifier,
  type FunctionExpression,
  type Identifier,
  type ImportSpecifier,
  type JsxTagNameExpression,
  type Node,
  type PropertyAccessExpression,
  type SourceFile,
  type TypeAssertion,
  type VariableDeclaration,
} from "@typescript/native/ast"
import {
  SymbolFlags,
  TypeFlags,
  type Symbol as TsSymbol,
  type Type,
} from "@typescript/native/async"
import { MutableHashMap } from "effect"
import { findingAt, relativeTo, type Finding } from "./finding.ts"
import { below, calleeName, memo, nodeAt, nodeKey, same, type DrawnTree } from "./tree.ts"

/** The names standalone-covers-descendants reads, as its ESLint options name them. */
export interface StandaloneNames {
  readonly closers: ReadonlySet<string>
  readonly composers: ReadonlySet<string>
  /** The steps declaring a component's services: what owns one. */
  readonly providers: ReadonlySet<string>
  /** The steps naming a component off-tree in a story. */
  readonly offTree: ReadonlySet<string>
}

/** Whether a JSX tag names an intrinsic element (`div`), no component. */
const isIntrinsic = (tag: JsxTagNameExpression): boolean =>
  isIdentifier(tag) && /^[a-z]/u.test(tag.text)

/** Whether a node is a type assertion (`<T>x`). */
const isTypeAssertion = (node: Node): node is TypeAssertion =>
  node.kind === SyntaxKind.TypeAssertionExpression

/** An expression without what changes nothing it names: parentheses, `as`, `satisfies`, `!`. */
const unwrapped = (expression: Expression): Expression =>
  isParenthesizedExpression(expression) ||
  isAsExpression(expression) ||
  isSatisfiesExpression(expression) ||
  isNonNullExpression(expression) ||
  isTypeAssertion(expression)
    ? unwrapped(expression.expression)
    : expression

/** The operators an expression picks one of two values with (`a ?? b`, `a || b`, `a && b`). */
const PICKING: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.QuestionQuestionToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.AmpersandAmpersandToken,
])

/** The components an expression names as a value, each a reference to resolve. */
const namedIn = (expression: Expression): ReadonlyArray<Node> => {
  const inner = unwrapped(expression)
  if (isIdentifier(inner) || isPropertyAccessExpression(inner)) return [inner]
  if (isArrayLiteralExpression(inner))
    return inner.elements.flatMap((element) =>
      namedIn(isSpreadElement(element) ? element.expression : element),
    )
  if (isObjectLiteralExpression(inner))
    return inner.properties.flatMap((property) => {
      if (isPropertyAssignment(property)) return namedIn(property.initializer)
      return isShorthandPropertyAssignment(property) ? [property.name] : []
    })
  if (isConditionalExpression(inner))
    return [...namedIn(inner.whenTrue), ...namedIn(inner.whenFalse)]
  if (isBinaryExpression(inner) && PICKING.has(inner.operatorToken.kind))
    return [...namedIn(inner.left), ...namedIn(inner.right)]
  return isElementAccessExpression(inner) ? namedIn(inner.expression) : []
}

/** What a body may draw, to resolve; `local`, a function it calls, followed in its own file. */
interface Reference {
  readonly node: Node
  readonly local: boolean
}

/** What a body may draw (Reference), found anywhere in it. */
const referencesIn = (node: Node, file: SourceFile): ReadonlyArray<Reference> => {
  const own = ((): ReadonlyArray<Reference> => {
    if (isJsxSelfClosingElement(node) || isJsxOpeningElement(node))
      return isIntrinsic(node.tagName) ? [] : [{ node: node.tagName, local: false }]
    if (
      isJsxAttribute(node) &&
      node.initializer !== undefined &&
      isJsxExpression(node.initializer) &&
      node.initializer.expression !== undefined
    )
      return namedIn(node.initializer.expression).map((named) => ({ node: named, local: false }))
    if (!isCallExpression(node)) return []
    const [first] = node.arguments
    if (first !== undefined && calleeName(node) === "createElement")
      return namedIn(first).map((named) => ({ node: named, local: false }))
    return isIdentifier(node.expression) ? [{ node: node.expression, local: true }] : []
  })()
  return [...own, ...node.getChildren(file).flatMap((child) => referencesIn(child, file))]
}

/** The calls a lazy component's factory imports its module with: `import("./Panel")`. */
const importsIn = (node: Node, file: SourceFile): ReadonlyArray<CallExpression> =>
  below(node, file)
    .filter(isCallExpression)
    .filter((call) => call.expression.kind === SyntaxKind.ImportKeyword)

/** The property reads in a lazy component's factory: `module.Panel` in `.then(...)`. */
const propertyReadsIn = (node: Node, file: SourceFile): ReadonlyArray<PropertyAccessExpression> =>
  below(node, file).filter(isPropertyAccessExpression)

/** Whether a node is a function's expression, its body what it draws. */
const isFunction = (node: Node): node is ArrowFunction | FunctionExpression =>
  isArrowFunction(node) || isFunctionExpression(node)

/** A reader's mark (the service's instance) that nothing above the reader provides. */
interface Unprovided {
  readonly reader: string
  readonly instance: Type
}

/**
 * What the walk below a story's component threads: each declaration visited, and its placements.
 */
interface Walk {
  readonly visited: ReadonlyMap<string, ReadonlySet<string>>
  readonly unprovided: ReadonlyArray<Unprovided>
}

/** A component service sought: its key, and its class's symbol. */
interface Sought {
  readonly key: string
  readonly symbol: TsSymbol | undefined
}

/** What may hold a class as a value: the symbols' ids and the names they are written under. */
interface Reach {
  readonly symbols: ReadonlySet<number>
  readonly names: ReadonlySet<string>
}

/** The identifiers `file` writes as one of `names` (within `node`), in the order they come. */
const identifiersNamed = (
  file: SourceFile,
  names: ReadonlySet<string>,
  node: Node = file,
): ReadonlyArray<Identifier> =>
  [...names]
    .flatMap((name) =>
      [
        ...file.text.matchAll(
          new RegExp(String.raw`(?<![\w$])${name.replaceAll("$", String.raw`\$`)}(?![\w$])`, "gu"),
        ),
      ].map((found) => found.index),
    )
    .filter((index) => index >= node.pos && index < node.end)
    .toSorted((first, second) => first - second)
    .map((index) => nodeAt(file, index))
    .filter(isIdentifier)

/** Whether `text` mentions one of `names`. */
const mentions = (text: string, names: ReadonlySet<string>): boolean =>
  [...names].some((name) => text.includes(name))

/** A composition in the project providing a component service: what naming it off-tree takes. */
interface Owner {
  readonly name: string
  readonly file: string
  readonly props: ReadonlyArray<string>
  readonly marks: ReadonlyArray<Sought>
  readonly provides: ReadonlyArray<string>
}

/** What a story lacks for one service: the one composition providing it, several, or none. */
type Need =
  | { readonly owner: Owner }
  | { readonly choice: string; readonly owners: ReadonlyArray<Owner> }
  | { readonly none: string }

/** Where a story is drawn and what it is handed there. */
interface Handed {
  readonly bodies: ReadonlyArray<Node>
  readonly components: ReadonlyArray<Node>
  readonly where: string
}

/** What one reader's mark lacks in the story. */
interface Lack {
  readonly reader: string
  readonly service: string
  readonly needs: ReadonlyArray<Need>
}

/** How a story names `owner` off-tree. */
const naming = (owner: Owner): string =>
  owner.props.length === 0
    ? `withOffTreeComponent(${owner.name})`
    : `withOffTreeComponent(${owner.name}, { ${owner.props.join(", ")} })`

/** A service's key as a message names it: its last segment, its class's name. */
const shortName = (key: string): string => key.replace(/^.*\//u, "")

/** A need as the message says it. */
const said = (need: Need): string => {
  if ("owner" in need)
    return `name ${need.owner.name} off-tree, ${naming(need.owner)} (${need.owner.file})`
  if ("choice" in need)
    return `name one of ${need.owners.map((owner) => `${owner.name} (${owner.file})`).join(", ")} off-tree, each providing ${shortName(need.choice)} (withOffTreeComponent)`
  return `a composition providing ${shortName(need.none)} (withComponentProviders), which none in the project does`
}

/** The name a JSX tag or a createElement's first argument draws by, if it is a name. */
const drawnName = (node: Node): string | undefined => {
  if (isIdentifier(node)) return node.text
  return isPropertyAccessExpression(node) ? node.name.text : undefined
}

/**
 * Whether `identifier`, naming something that holds a class, is a default export, or the variable
 * whose value holds it (no function or JSX between them), if one does.
 */
const holderOf = (identifier: Identifier): VariableDeclaration | "default" | undefined => {
  if (isExportSpecifier(identifier.parent) && identifier.parent.name.text === "default")
    return "default"
  const above = findAncestor(
    identifier.parent,
    (node) =>
      isVariableDeclaration(node) ||
      isExportAssignment(node) ||
      isFunctionLike(node) ||
      isJsxElement(node) ||
      isJsxSelfClosingElement(node) ||
      isJsxFragment(node),
  )
  if (above !== undefined && isExportAssignment(above)) return "default"
  return above !== undefined &&
    isVariableDeclaration(above) &&
    above.initializer !== undefined &&
    identifier.pos >= above.initializer.pos &&
    identifier.end <= above.initializer.end
    ? above
    : undefined
}

/** A story: its composer's call, the component it draws, and the closer ending it. */
interface Story {
  readonly call: CallExpression
  readonly subject: Expression
  readonly closer: Expression
}

/** Runs `step` over `items` in order, each on what the one before it left. */
const inOrder = async <T, S>(
  items: ReadonlyArray<T>,
  start: S,
  step: (sofar: S, item: T) => Promise<S>,
): Promise<S> =>
  items.reduce<Promise<S>>(async (sofar, item) => step(await sofar, item), Promise.resolve(start))

/** The first of `items` `test` accepts, tried in order. */
const firstOf = async <T>(
  items: ReadonlyArray<T>,
  test: (item: T) => Promise<boolean>,
): Promise<T | undefined> => {
  const [item, ...rest] = items
  if (item === undefined) return undefined
  return (await test(item)) ? item : firstOf(rest, test)
}

/** standalone-covers-descendants' judge over `tree`: the findings at the stories a file closes. */
export const standaloneCoversDescendants = (
  tree: DrawnTree,
  { closers, composers, providers, offTree }: StandaloneNames,
  cwd: string,
): ((file: SourceFile) => Promise<ReadonlyArray<Finding>>) => {
  const { checker, files, symbolOf, symbolsOf, nodesIn, nodeOf, typeOfSymbol, typeAt } = tree

  /** The members of a union, or the type alone; undefined and never left out. */
  const members = async (type: Type): Promise<ReadonlyArray<Type>> =>
    (type.isUnionType() ? await type.getTypes() : [type]).filter(
      (member) => (member.flags & (TypeFlags.Undefined | TypeFlags.Never)) === 0,
    )

  /**
   * A service's instance type: a class's, what its construct signature returns; an instance as it
   * is.
   */
  const instanceOf = async (type: Type): Promise<Type | undefined> => {
    const [signature] = await type.getConstructSignatures()
    return signature === undefined ? type : signature.getReturnType()
  }

  const propertiesOf = MutableHashMap.empty<number, Promise<ReadonlyArray<TsSymbol>>>()
  const properties = async (type: Type): Promise<ReadonlyArray<TsSymbol>> =>
    memo(propertiesOf, type.id, async () => checker.getPropertiesOfType(type))

  /** A unique symbol's property of `type` named `name` (`__@name@id`), if it has one. */
  const phantomProperty = async (type: Type, name: string): Promise<TsSymbol | undefined> => {
    const all = await properties(type)
    return all.find((one) => one.escapedName.startsWith(`__@${name}@`))
  }

  /**
   * The members of the type of a unique symbol's property of `type`, if it has one: its declared
   * type's, undefined, null and never left out, as the members of its non-nullable type were,
   * without asking for that (as provided-above's).
   */
  const phantomMembers = async (
    type: Type,
    name: string,
  ): Promise<ReadonlyArray<Type> | undefined> => {
    const property = await phantomProperty(type, name)
    if (property === undefined) return undefined
    const all = await members(await typeOfSymbol(property))
    return all.filter((member) => (member.flags & TypeFlags.Null) === 0)
  }

  const phantomsAt = MutableHashMap.empty<string, Promise<ReadonlyArray<Type>>>()
  /** A component type's phantom, once a type and name. */
  const componentPhantom = async (type: Type, name: string): Promise<ReadonlyArray<Type>> =>
    memo(phantomsAt, `${String(type.id)}:${name}`, async () => componentPhantomOf(type, name))

  /** A component type's phantom: on the type itself, else on its props (its first parameter). */
  const componentPhantomOf = async (type: Type, name: string): Promise<ReadonlyArray<Type>> => {
    const own = await phantomMembers(type, name)
    if (own !== undefined) return own
    const [signature] = await type.getCallSignatures()
    const [parameter] = signature === undefined ? [] : await signature.getParameters()
    if (parameter === undefined) return []
    const props = await phantomMembers(await typeOfSymbol(parameter), name)
    return props ?? []
  }

  const keysAt = MutableHashMap.empty<number, Promise<string | undefined>>()
  /** The key a service class or instance names (its `key`), if it names one. */
  const keyOf = async (type: Type): Promise<string | undefined> =>
    memo(keysAt, type.id, async () => {
      const property = await checker.getPropertyOfType(type, "key")
      const key = property === undefined ? undefined : await typeOfSymbol(property)
      return key?.isStringLiteralType() === true ? key.value : undefined
    })

  /** The keys of the service classes a phantom lists. */
  const keysOf = async (classes: ReadonlyArray<Type>): Promise<ReadonlyArray<string>> => {
    const keys = await Promise.all(classes.map(keyOf))
    return keys.filter((key) => key !== undefined)
  }

  /** The declaration `symbol` names, through an import's alias. */
  const declarationOfSymbol = async (symbol: TsSymbol | undefined): Promise<Node | undefined> => {
    const target =
      symbol === undefined || (symbol.flags & SymbolFlags.Alias) === 0
        ? symbol
        : await checker.getAliasedSymbol(symbol)
    const handle = target?.valueDeclaration ?? target?.declarations[0]
    return handle === undefined ? undefined : nodeOf(handle)
  }

  const declarationsAt = MutableHashMap.empty<string, Promise<Node | undefined>>()
  /** The declaration a reference names, through an import's alias. */
  const declarationOf = async (reference: Node): Promise<Node | undefined> =>
    memo(declarationsAt, nodeKey(reference), async () => {
      // A table's `{ Book }` names the value Book, not the property.
      const { parent } = reference
      const symbol =
        isShorthandPropertyAssignment(parent) && same(parent.name, reference)
          ? await checker.getShorthandAssignmentValueSymbol(parent)
          : await symbolOf(reference)
      return declarationOfSymbol(symbol)
    })

  /** A composition's type and what it reads and provides, asked ahead of the walk reaching it. */
  const warmed = async (declaration: Node): Promise<void> => {
    if (!isVariableDeclaration(declaration) || declaration.initializer === undefined) return
    const init = unwrapped(declaration.initializer)
    if (!isCallExpression(init) || !composers.has(calleeName(init) ?? "")) return
    const type = await typeAt(declaration.name)
    const [marks, provides] = await Promise.all([
      componentPhantom(type, "UPSTREAM"),
      componentPhantom(type, "PROVIDES"),
    ])
    await Promise.all([...marks, ...provides].map(keyOf))
  }

  /**
   * The marks unprovided below `top` in a story's drawing, then those of what the story is handed
   * where it is drawn, each reader said to be handed there; a component found twice reported once.
   */
  const unprovidedBelow = async (
    top: Node,
    provided: ReadonlySet<string>,
    handed: ReadonlyArray<Handed>,
  ): Promise<ReadonlyArray<Unprovided>> => {
    /** A body's components, drawn with `above` above them. */
    const drawn = async (body: Node, above: ReadonlySet<string>, walk: Walk): Promise<Walk> => {
      const file = body.getSourceFile()
      const references = referencesIn(body, file)
      // The body's names asked together before it is walked in order: one request, where the walk
      // would ask one a step (408 messages for a large package's stories).
      await symbolsOf(references.map((reference) => reference.node))
      // And what its compositions read and provide, together: the walk then finds them asked
      // (453 messages for a large package's stories otherwise, one composition's questions after
      // another).
      const declarations = await Promise.all(
        references.map(async (reference) => declarationOf(reference.node)),
      )
      await Promise.all(declarations.filter((one) => one !== undefined).map(warmed))
      return inOrder(references, walk, async (so, reference) => {
        if (reference.local) {
          const declaration = await declarationOf(reference.node)
          if (declaration?.getSourceFile().fileName !== file.fileName) return so
        }
        return component(reference.node, above, so)
      })
    }
    /** The component a reference names, drawn with `above` above it. */
    const component = async (
      reference: Node,
      above: ReadonlySet<string>,
      walk: Walk,
    ): Promise<Walk> => {
      const declaration = await declarationOf(reference)
      return declaration === undefined ? walk : visit(declaration, above, walk)
    }
    /** A declaration, walked once a placement: under what is provided above it there. */
    const visit = async (
      declaration: Node,
      above: ReadonlySet<string>,
      walk: Walk,
    ): Promise<Walk> => {
      const placement = [...above].toSorted((one, other) => one.localeCompare(other)).join("\n")
      const key = nodeKey(declaration)
      const placements = walk.visited.get(key) ?? new Set<string>()
      if (placements.has(placement)) return walk
      return declared(declaration, above, {
        ...walk,
        visited: new Map([...walk.visited, [key, new Set([...placements, placement])]]),
      })
    }
    /** What `inner` draws: a function's body, or the component it names. */
    const inside = async (inner: Node, above: ReadonlySet<string>, walk: Walk): Promise<Walk> =>
      isFunction(inner) ? drawn(inner.body, above, walk) : component(inner, above, walk)
    /** The components an expression names as a value, each drawn. */
    const named = async (
      expression: Expression,
      above: ReadonlySet<string>,
      walk: Walk,
    ): Promise<Walk> =>
      inOrder(namedIn(expression), walk, async (so, reference) => component(reference, above, so))
    /** A lazy component's module: what its factory reads off it, else its default export. */
    const lazily = async (factory: Node, above: ReadonlySet<string>, walk: Walk): Promise<Walk> => {
      const file = factory.getSourceFile()
      const reads = propertyReadsIn(factory, file).filter((read) => read.name.text !== "then")
      if (reads.length > 0)
        return inOrder(reads, walk, async (so, read) => component(read, above, so))
      return inOrder(importsIn(factory, file), walk, async (so, imported) => {
        const module = await checker.getAwaitedType(await typeAt(imported))
        const exported =
          module === undefined ? undefined : await checker.getPropertyOfType(module, "default")
        const declaration = await declarationOfSymbol(exported)
        return declaration === undefined ? so : visit(declaration, above, so)
      })
    }
    /**
     * A component's declaration: a function; a variable holding a function, a composition, a lazy
     * or wrapped component, or a value naming components; a table's entry.
     */
    const declared = async (
      declaration: Node,
      above: ReadonlySet<string>,
      walk: Walk,
    ): Promise<Walk> => {
      if (isFunctionDeclaration(declaration))
        return declaration.body === undefined ? walk : drawn(declaration.body, above, walk)
      if (isPropertyAssignment(declaration)) return named(declaration.initializer, above, walk)
      if (!isVariableDeclaration(declaration) || declaration.initializer === undefined) return walk
      const init = unwrapped(declaration.initializer)
      if (isFunction(init)) return drawn(init.body, above, walk)
      if (!isCallExpression(init)) return named(init, above, walk)
      const [inner] = init.arguments
      if (inner === undefined) return walk
      const name = calleeName(init) ?? ""
      if (name === "lazy") return lazily(inner, above, walk)
      // A wrapped component (memo, forwardRef, observer): the component it wraps.
      if (!composers.has(name)) return inside(inner, above, walk)
      // A composition: its marks nothing above provides lacking, what it provides and marks
      // above what it draws.
      const type = await typeAt(declaration.name)
      const reader = isIdentifier(declaration.name) ? declaration.name.text : "A component"
      const [marks, provides] = await Promise.all([
        componentPhantom(type, "UPSTREAM"),
        componentPhantom(type, "PROVIDES"),
      ])
      const markKeys = await Promise.all(marks.map(keyOf))
      const instances = await Promise.all(
        marks.filter((_, index) => !above.has(markKeys[index] ?? "")).map(instanceOf),
      )
      const found = instances
        .filter((instance) => instance !== undefined)
        .map((instance) => ({ reader, instance }))
      const underneath = new Set([...above, ...(await keysOf(marks)), ...(await keysOf(provides))])
      return inside(inner, underneath, { ...walk, unprovided: [...walk.unprovided, ...found] })
    }
    const fromTop = await component(top, provided, { visited: new Map(), unprovided: [] })
    const all = await inOrder<Handed, Walk>(handed, fromTop, async (walk, site) => {
      const bodies = await inOrder<Node, Walk>(
        site.bodies,
        { visited: walk.visited, unprovided: [] },
        async (so, body) => drawn(body, provided, so),
      )
      const walked = await inOrder<Node, Walk>(site.components, bodies, async (so, reference) =>
        component(reference, provided, so),
      )
      return {
        visited: walked.visited,
        unprovided: [
          ...walk.unprovided,
          ...walked.unprovided.map((one) => ({
            ...one,
            reader: `${one.reader} (handed to the story at ${site.where})`,
          })),
        ],
      }
    })
    // A reader lacking the same at two placements, said once.
    const keys = await Promise.all(all.unprovided.map(async (one) => keyOf(one.instance)))
    return all.unprovided.filter(
      (one, index) =>
        all.unprovided.findIndex(
          (other, at) => other.reader === one.reader && keys[at] === keys[index],
        ) === index,
    )
  }

  /**
   * The names `names` may be drawn under, those imports and exports rename them to; undefined by
   * default.
   */
  const namesOf = (names: ReadonlySet<string>): ReadonlySet<string> | undefined => {
    const mentioning = files.filter((file) => [...names].some((name) => file.text.includes(name)))
    const statements = mentioning.flatMap((file) => [...file.statements])
    const renamed = statements
      .flatMap((statement): ReadonlyArray<ImportSpecifier | ExportSpecifier> => {
        if (isImportDeclaration(statement)) {
          const bindings = statement.importClause?.namedBindings
          return bindings !== undefined && isNamedImports(bindings) ? [...bindings.elements] : []
        }
        return isExportDeclaration(statement) &&
          statement.exportClause !== undefined &&
          isNamedExports(statement.exportClause)
          ? [...statement.exportClause.elements]
          : []
      })
      .filter((specifier) => names.has((specifier.propertyName ?? specifier.name).text))
      .map((specifier) => specifier.name.text)
    const byDefault =
      renamed.includes("default") ||
      statements.some(
        (statement) =>
          isExportAssignment(statement) &&
          isIdentifier(statement.expression) &&
          names.has(statement.expression.text),
      )
    if (byDefault) return undefined
    const grown = new Set([...names, ...renamed])
    return grown.size === names.size ? names : namesOf(grown)
  }

  /** Where the story `story` names is drawn in the project, and what it is handed there. */
  const handedTo = async (story: TsSymbol): Promise<ReadonlyArray<Handed>> => {
    const names = namesOf(new Set([story.name]))
    const sitesIn = async (file: SourceFile): Promise<ReadonlyArray<Handed>> => {
      const where = (node: Node): string =>
        `${relativeTo(cwd, file.fileName)}:${String(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1)}`
      // Exported as a default, it may be drawn under any name: every identifier is looked at.
      const identifiers =
        names === undefined ? nodesIn(file).filter(isIdentifier) : identifiersNamed(file, names)
      // A tag or createElement's first argument names it, or a namespace's member does.
      const candidates = identifiers
        .map((identifier) =>
          isPropertyAccessExpression(identifier.parent) && same(identifier.parent.name, identifier)
            ? identifier.parent
            : identifier,
        )
        .filter((drawnOne) => {
          const name = drawnName(drawnOne)
          return name !== undefined && (names === undefined || names.has(name))
        })
      const symbols = await symbolsOf(candidates)
      return candidates
        .filter((_, index) => symbols[index]?.id === story.id)
        .flatMap((drawnOne): ReadonlyArray<Handed> => {
          const { parent } = drawnOne
          if (isJsxOpeningElement(parent) && same(parent.tagName, drawnOne))
            return [
              {
                bodies: [
                  ...(isJsxElement(parent.parent) ? parent.parent.children : []),
                  ...parent.attributes.properties,
                ],
                components: [],
                where: where(parent.parent),
              },
            ]
          if (isJsxSelfClosingElement(parent) && same(parent.tagName, drawnOne))
            return [
              { bodies: [...parent.attributes.properties], components: [], where: where(parent) },
            ]
          const [first, props, ...children] = isCallExpression(parent) ? parent.arguments : []
          if (
            first === undefined ||
            !isCallExpression(parent) ||
            calleeName(parent) !== "createElement" ||
            !same(first, drawnOne)
          )
            return []
          return [
            {
              bodies: children,
              components: props === undefined ? [] : namedIn(props),
              where: where(parent),
            },
          ]
        })
    }
    const found = await Promise.all(
      files
        .filter(
          (file) => names === undefined || [...names].some((name) => file.text.includes(name)),
        )
        .map(sitesIn),
    )
    return found.flat()
  }

  /** Whether a provider's class is one provided for the app: none below reads it from above. */
  const appProvider = async (provider: Type): Promise<boolean> => {
    // Their presence alone read.
    const [shared, scoped] = await Promise.all([
      phantomProperty(provider, "SHARED_PROVIDED"),
      phantomProperty(provider, "MODULE_PROVIDED"),
    ])
    return shared !== undefined && scoped === undefined
  }

  /** What a composed component's type says it provides for what is below it to read from above. */
  const componentProvides = async (type: Type): Promise<ReadonlyArray<Type>> => {
    const provided = await componentPhantom(type, "PROVIDES")
    const forApp = await Promise.all(provided.map(appProvider))
    return provided.filter((_, index) => forApp[index] !== true)
  }

  /** The props a component's type requires of its caller, by name, the phantoms left out. */
  const requiredProps = async (type: Type): Promise<ReadonlyArray<string>> => {
    const [signature] = await type.getCallSignatures()
    const [parameter] = signature === undefined ? [] : await signature.getParameters()
    if (parameter === undefined) return []
    const all = await checker.getPropertiesOfType(await typeOfSymbol(parameter))
    return all
      .filter(
        (property) =>
          !property.escapedName.startsWith("__@") && (property.flags & SymbolFlags.Optional) === 0,
      )
      .map((property) => property.name)
  }

  /** A service class or instance as sought: its key and its class's symbol. */
  const soughtOf = async (type: Type): Promise<Sought | undefined> => {
    const key = await keyOf(type)
    return key === undefined ? undefined : { key, symbol: await type.getSymbol() }
  }

  /** The sought of each of `types`, those naming a key. */
  const soughtAll = async (types: ReadonlyArray<Type>): Promise<ReadonlyArray<Sought>> => {
    const sought = await Promise.all(types.map(soughtOf))
    return sought.filter((one) => one !== undefined)
  }

  /** A composed component as an owner of the component services it provides. */
  const ownerOf = async (name: string, file: string, type: Type): Promise<Owner> => {
    const [provided, props, marks] = await Promise.all([
      componentProvides(type),
      requiredProps(type),
      componentPhantom(type, "UPSTREAM"),
    ])
    return {
      name,
      file: relativeTo(cwd, file),
      props,
      marks: await soughtAll(marks),
      provides: await keysOf(provided),
    }
  }

  /** The call a composer's argument is, or the one a `const` binds the name it is to. */
  const stepCall = async (expression: Expression): Promise<CallExpression | undefined> => {
    const inner = unwrapped(expression)
    if (isCallExpression(inner)) return inner
    if (!isIdentifier(inner)) return undefined
    const declaration = await declarationOf(inner)
    const value =
      declaration !== undefined &&
      isVariableDeclaration(declaration) &&
      declaration.initializer !== undefined
        ? unwrapped(declaration.initializer)
        : undefined
    return value !== undefined && isCallExpression(value) ? value : undefined
  }

  /** Whether an expression calls one of the providers, or names one. */
  const callsProvider = async (expression: Expression): Promise<boolean> => {
    const call = await stepCall(expression)
    return call !== undefined && providers.has(calleeName(call) ?? "")
  }

  /** The component a step names off-tree: its type. */
  const namedOffTreeBy = async (step: Expression): Promise<ReadonlyArray<Type>> => {
    const call = await stepCall(step)
    const [component] = call === undefined ? [] : call.arguments
    return call === undefined ||
      component === undefined ||
      isSpreadElement(component) ||
      !offTree.has(calleeName(call) ?? "")
      ? []
      : [await typeAt(component)]
  }

  /**
   * The identifiers in `file` (within `node`) naming what `reach` holds: by text, then by symbol.
   */
  const reachedIn = async (
    node: Node,
    file: SourceFile,
    reach: Reach,
  ): Promise<ReadonlyArray<Identifier>> => {
    const named = identifiersNamed(file, reach.names, node)
    const symbols = await symbolsOf(named)
    return named.filter((_, index) => {
      const symbol = symbols[index]
      return symbol !== undefined && reach.symbols.has(symbol.id)
    })
  }

  /** What may hold the class `start` as a value, followed to a fixpoint; undefined by default. */
  const reachOf = async (start: TsSymbol): Promise<Reach | undefined> => {
    const grow = async (reach: Reach): Promise<Reach | undefined> => {
      const reached = await Promise.all(
        files
          .filter((file) => mentions(file.text, reach.names))
          .map(async (file) => reachedIn(file, file, reach)),
      )
      const found = reached.flat()
      const holders = found.map(holderOf)
      if (holders.includes("default")) return undefined
      const held = holders.filter(
        (holder): holder is VariableDeclaration =>
          holder !== undefined && holder !== "default" && isIdentifier(holder.name),
      )
      const renamed = found
        .map((identifier) => identifier.parent)
        .filter(
          (parent): parent is ExportSpecifier | ImportSpecifier =>
            isImportSpecifier(parent) || isExportSpecifier(parent),
        )
        .map((specifier) => specifier.name.text)
      const heldSymbols = await symbolsOf(held.map((holder) => holder.name))
      const symbols = new Set([
        ...reach.symbols,
        ...heldSymbols.map((symbol) => symbol?.id).filter((id) => id !== undefined),
      ])
      const names = new Set([
        ...reach.names,
        ...renamed,
        ...held.map((holder) => holder.name.getText()),
      ])
      return symbols.size === reach.symbols.size && names.size === reach.names.size
        ? reach
        : grow({ symbols, names })
    }
    const declarations = await Promise.all(start.declarations.map(nodeOf))
    // A class or function declared `export default` (its own modifier; a variable cannot be).
    const exportedAsDefault = declarations.some(
      (declaration) =>
        declaration !== undefined &&
        (isClassDeclaration(declaration) || isFunctionDeclaration(declaration)) &&
        (declaration.modifiers?.some((modifier) => modifier.kind === SyntaxKind.DefaultKeyword) ??
          false),
    )
    return exportedAsDefault
      ? undefined
      : grow({ symbols: new Set([start.id]), names: new Set([start.name]) })
  }

  /** Whether `node` is a variable composing a component with a providers step. */
  const isComposition = async (node: Node): Promise<boolean> => {
    if (!isVariableDeclaration(node) || !isIdentifier(node.name) || node.initializer === undefined)
      return false
    const init = unwrapped(node.initializer)
    if (!isCallExpression(init) || !composers.has(calleeName(init) ?? "")) return false
    const steps = await Promise.all(init.arguments.map(callsProvider))
    return steps.includes(true)
  }

  /** The compositions a file declares, those naming what `reach` holds alone when given. */
  const compositionsIn = async (
    file: SourceFile,
    reach: Reach | undefined,
  ): Promise<ReadonlyArray<Owner>> => {
    const candidates = await (async (): Promise<ReadonlyArray<Node>> => {
      if (reach === undefined) {
        const all = nodesIn(file)
        const composing = await Promise.all(all.map(isComposition))
        return all.filter((_, index) => composing[index] === true)
      }
      // With a reach, the nearest composition above each identifier naming what it holds.
      const reached = await reachedIn(file, file, reach)
      const nearest = await Promise.all(
        reached.map(async (identifier) => {
          const ancestors = [identifier, ...ancestorsOf(identifier)]
          return firstOf(ancestors, isComposition)
        }),
      )
      const byKey = new Map(
        nearest
          .filter((composition) => composition !== undefined)
          .map((composition) => [nodeKey(composition), composition]),
      )
      return [...byKey.values()]
    })()
    return Promise.all(
      candidates
        .filter(isVariableDeclaration)
        .map(async (composition) =>
          ownerOf(composition.name.getText(), file.fileName, await typeAt(composition.name)),
        ),
    )
  }

  const ownersAt = MutableHashMap.empty<string, Promise<ReadonlyArray<Owner>>>()
  /** The compositions in the project providing the component service `sought`. */
  const ownersOf = async (sought: Sought): Promise<ReadonlyArray<Owner>> =>
    // By class too: two classes may share a key (each test file's HubService), each its owners.
    memo(ownersAt, `${sought.key}:${String(sought.symbol?.id ?? "")}`, async () => {
      const reach = sought.symbol === undefined ? undefined : await reachOf(sought.symbol)
      const found = await Promise.all(
        files
          .filter((file) => mentions(file.text, reach === undefined ? providers : reach.names))
          .map(async (file) => compositionsIn(file, reach)),
      )
      return found.flat().filter((owner) => owner.provides.includes(sought.key))
    })

  /**
   * What a story needs for `pending`, `known` provided: each composition providing one, in turn.
   */
  const needs = async (
    pending: ReadonlyArray<Sought>,
    known: ReadonlySet<string>,
    found: ReadonlyArray<Need> = [],
  ): Promise<ReadonlyArray<Need>> => {
    const [sought, ...rest] = pending
    if (sought === undefined) return found
    const { key } = sought
    if (known.has(key)) return needs(rest, known, found)
    const candidates = await ownersOf(sought)
    const [only] = candidates
    if (only === undefined || candidates.length !== 1)
      return needs(rest, new Set([...known, key]), [
        ...found,
        candidates.length === 0 ? { none: key } : { choice: key, owners: candidates },
      ])
    return needs([...rest, ...only.marks], new Set([...known, key, ...only.provides]), [
      ...found,
      { owner: only },
    ])
  }

  /** The findings at a story closed by `closer`, its composer's call `call`. */
  const judgeStory = async (
    file: SourceFile,
    call: CallExpression,
    subject: Expression,
    closer: Expression,
  ): Promise<ReadonlyArray<Finding>> => {
    // What the story names off-tree, off each step naming one and off the drawn composition's type.
    const fromSteps = await Promise.all(call.arguments.slice(1).map(namedOffTreeBy))
    const fromType = await componentPhantom(await typeAt(subject), "OFF_TREE_COMPONENTS")
    const byId = new Map([...fromSteps.flat(), ...fromType].map((type) => [type.id, type]))
    const named = [...byId.values()]
    const namedProvided = await Promise.all(
      named.map(async (owner) => keysOf(await componentProvides(owner))),
    )
    const namedProvides = new Set(namedProvided.flat())
    const provided = namedProvides
    const { parent } = call
    const story =
      isVariableDeclaration(parent) && isIdentifier(parent.name)
        ? await checker.getSymbolAtLocation(parent.name)
        : undefined
    const unprovided = await unprovidedBelow(
      subject,
      provided,
      story === undefined ? [] : await handedTo(story),
    )
    const namedMarks = await Promise.all(
      named.map(async (owner) => {
        const marks = await componentPhantom(owner, "UPSTREAM")
        const keys = await Promise.all(marks.map(keyOf))
        const instances = await Promise.all(
          marks.filter((_, index) => !namedProvides.has(keys[index] ?? "")).map(instanceOf),
        )
        return instances
          .filter((instance) => instance !== undefined)
          .map((instance) => ({ owner, instance }))
      }),
    )
    const fromNamed = namedMarks.flat()
    // Nothing unprovided: nothing lacks, and the project's compositions are not read.
    if (unprovided.length + fromNamed.length === 0) return []
    /**
     * A component named off-tree, as a message names it: the composition providing what it
     * provides.
     */
    const nameOf = async (owner: Type): Promise<string> => {
      const provides = await soughtAll(await componentProvides(owner))
      const declared = await firstOf(provides, async (sought) => {
        const owners = await ownersOf(sought)
        return owners.length > 0
      })
      const [first] = declared === undefined ? [] : await ownersOf(declared)
      return first?.name ?? "A component named off-tree"
    }
    /** What a reader's mark lacks: the components to name. */
    const lacking = async ({ reader, instance }: Unprovided): Promise<Lack | undefined> => {
      const sought = await soughtOf(instance)
      if (sought === undefined) return undefined
      const found = await needs([sought], provided)
      if (found.length === 0) return undefined
      const symbol = await instance.getSymbol()
      const key = await keyOf(instance)
      return {
        reader,
        service: key === undefined ? sought.key : (symbol?.name ?? shortName(key)),
        needs: found,
      }
    }
    const readers = [
      ...unprovided,
      ...(await Promise.all(
        fromNamed.map(async ({ owner, instance }) => ({ reader: await nameOf(owner), instance })),
      )),
    ]
    const lacks = await Promise.all(readers.map(lacking))
    return lacks
      .filter((lack) => lack !== undefined)
      .map((lack) =>
        findingAt(
          "standalone-covers-descendants",
          file,
          closer,
          `${lack.reader} reads ${lack.service} from above, which nothing above it provides here, and the story lacks what standalone needs to provide it: ${lack.needs.map(said).join("; ")}.`,
        ),
      )
  }

  return async (file) => {
    // A file closing no story with a closer judges nothing.
    if ([...closers].every((closer) => !file.text.includes(closer))) return []
    const stories = nodesIn(file)
      .filter(isCallExpression)
      .filter((call) => composers.has(calleeName(call) ?? ""))
      .map((call): Story | undefined => {
        const closer = call.arguments.at(-1)
        const [subject] = call.arguments
        return subject === undefined ||
          closer === undefined ||
          same(subject, closer) ||
          !isCallExpression(closer) ||
          !closers.has(calleeName(closer) ?? "")
          ? undefined
          : { call, subject, closer }
      })
      .filter((story) => story !== undefined)
    // Judged together, each story's walk its own (the caches shared), their findings in the
    // stories' order, as ESLint visits them; not in turn, each story's rounds of questions after
    // the last's.
    const found = await Promise.all(
      stories.map(async (story) => judgeStory(file, story.call, story.subject, story.closer)),
    )
    return found.flat()
  }
}

/** The ancestors of `node`, nearest first, its file last. */
const ancestorsOf = (node: Node): ReadonlyArray<Node> =>
  isSourceFile(node) ? [] : [node.parent, ...ancestorsOf(node.parent)]

// The drawn tree on TypeScript 7: the eslint module's drawnTree.ts walked through TypeScript 7's
// API, the program the editor's language server holds or a session of the command line's, instead
// of TypeScript 6's in ESLint. The walk is drawnTree.ts' own: where a composition is drawn,
// followed up through plain components, values and the compositions a story names off-tree. What it
// asks TypeScript is asked together, so the API's client sends each round of questions in one
// message: drawnTree.ts asked one identifier at a time (1,554 requests of about three identifiers
// each over a large package's tests, 16 s for provided-above on a large app; 4 requests and 6.5 s
// once batched).
//
// It lives for one snapshot: every answer is cached for that snapshot's program. The files'
// syntax trees are the host's to keep across snapshots (Trees), so an edit costs a request for
// the files it changed alone (a large app's 681 files: 1.1 to 1.4 s each time asked again,
// 0.2 s judging an edited file once they were kept).
import {
  findAncestor,
  isCallExpression,
  isClassDeclaration,
  isExportAssignment,
  isExportDeclaration,
  isFunctionDeclaration,
  isIdentifier,
  isImportDeclaration,
  isNamedExports,
  isNamedImports,
  isPropertyAccessExpression,
  isSourceFile,
  isVariableDeclaration,
  isVariableStatement,
  SyntaxKind,
  type CallExpression,
  type ClassDeclaration,
  type ExportSpecifier,
  type FunctionDeclaration,
  type Identifier,
  type ImportSpecifier,
  type Node,
  type SourceFile,
  type VariableDeclaration,
} from "@typescript/native/ast"
import {
  SymbolFlags,
  type Checker,
  type NodeHandle,
  type Project,
  type Type,
  type Symbol as TsSymbol,
} from "@typescript/native/async"
import { MutableHashMap, MutableRef, Option } from "effect"
import { fileNamesByPath } from "./finding.ts"

/** The files' syntax trees, by file name, kept by the host across snapshots. */
export type Trees = MutableHashMap.MutableHashMap<string, SourceFile>

/** A new, empty keeping of syntax trees. */
export const trees = (): Trees => MutableHashMap.empty()

/** A composition: its variable's symbol, and its composer's call. */
export interface Composition {
  readonly symbol: TsSymbol
  readonly call: CallExpression
}

/** A path up the drawn tree: the compositions on it, nearest first. */
export type Path = ReadonlyArray<Composition>

/** The names the walk reads: the composers, the providers steps, a story's off-tree step. */
export interface WalkNames {
  readonly composers: ReadonlySet<string>
  readonly providers: ReadonlySet<string>
  readonly offTree: ReadonlySet<string>
}

/** A module-level declaration holding a reference: a function's or class's, or a variable's. */
export type Holder = FunctionDeclaration | ClassDeclaration | VariableDeclaration

/** `key`'s value in `cache`, made by `make` the first time it is asked. */
export const memo = <K, V>(cache: MutableHashMap.MutableHashMap<K, V>, key: K, make: () => V): V =>
  Option.getOrElse(MutableHashMap.get(cache, key), () => {
    const value = make()
    MutableHashMap.set(cache, key, value)
    return value
  })

/** `make`'s value, made the first time it is asked. */
export const lazy = <V>(make: () => V): (() => V) => {
  const made = MutableHashMap.empty<0, V>()
  return () => memo(made, 0, make)
}

/** Whether two nodes are the same node: their span and kind. */
export const same = (left: Node, right: Node): boolean =>
  left.pos === right.pos && left.end === right.end && left.kind === right.kind

/**
 * A question asked once a turn of the event loop for every key asked during it: `ask` takes them
 * all, in one request, as TypeScript 7's array queries do (getSymbolAtLocation, getTypeOfSymbol,
 * getTypeAtLocation), where a rule walking node by node asked a request each.
 */
export const perTurn = <K, V>(
  ask: (keys: ReadonlyArray<K>) => Promise<ReadonlyArray<V>>,
): ((key: K) => Promise<V | undefined>) => {
  const queued = MutableHashMap.empty<number, K>()
  const batch = MutableRef.make<Promise<ReadonlyArray<V>> | undefined>(undefined)
  const start = async (): Promise<ReadonlyArray<V>> => {
    const made = (async (): Promise<ReadonlyArray<V>> => {
      await new Promise<void>((done) => {
        setImmediate(done)
      })
      MutableRef.set(batch, undefined)
      const keys = Array.from({ length: MutableHashMap.size(queued) }, (_, index) =>
        MutableHashMap.get(queued, index),
      )
        .filter(Option.isSome)
        .map((key) => key.value)
      MutableHashMap.clear(queued)
      return ask(keys)
    })()
    MutableRef.set(batch, made)
    return made
  }
  return async (key) => {
    const open = MutableRef.get(batch) ?? start()
    const index = MutableHashMap.size(queued)
    MutableHashMap.set(queued, index, key)
    const answers = await open
    return answers[index]
  }
}

/** The name a call's callee calls: an identifier's, or a property access's. */
export const calleeName = (call: CallExpression): string | undefined => {
  if (isIdentifier(call.expression)) return call.expression.text
  return isPropertyAccessExpression(call.expression) ? call.expression.name.text : undefined
}

/** Whether `node` calls one of `names`. */
export const calls = (node: Node, names: ReadonlySet<string>): node is CallExpression => {
  if (!isCallExpression(node)) return false
  const name = calleeName(node)
  return name !== undefined && names.has(name)
}

/** Whether a call around `node` (itself left out) calls one of `names`. */
export const insideCall = (node: Node, names: ReadonlySet<string>): boolean =>
  findAncestor(node.parent, (above) => calls(above, names)) !== undefined

/** Every node below `node` in `file`, `node` included, tokens too (as getChildren gives them). */
export const below = (node: Node, file: SourceFile): ReadonlyArray<Node> => [
  node,
  ...node.getChildren(file).flatMap((child) => below(child, file)),
]

/** The innermost node of `node` covering the text position `position`, found by descent alone. */
export const nodeAt = (node: Node, position: number): Node =>
  node.forEachChild((child) =>
    child.pos <= position && position < child.end ? nodeAt(child, position) : undefined,
  ) ?? node

/** Whether `identifier` names what a declaration declares, or is part of an import or export. */
export const declares = (identifier: Identifier): boolean =>
  ("name" in identifier.parent && identifier.parent.name === identifier) ||
  findAncestor(identifier, (node) => isImportDeclaration(node) || isExportDeclaration(node)) !==
    undefined

/**
 * The declaration holding `node`: the nearest variable composing a component (its initializer a
 * composer's call), at any depth; else the module-level one, a function's or class's, or a
 * variable's whose initializer holds `node`.
 */
export const holderOf = (node: Node, composers: ReadonlySet<string>): Holder | undefined => {
  const composed = findAncestor(
    node,
    (above): above is VariableDeclaration =>
      isVariableDeclaration(above) &&
      above.initializer !== undefined &&
      calls(above.initializer, composers),
  )
  if (composed !== undefined) return composed
  const top = findAncestor(node, (above) => isSourceFile(above.parent))
  if (top === undefined) return undefined
  if (isFunctionDeclaration(top) || isClassDeclaration(top)) return top
  return isVariableStatement(top)
    ? top.declarationList.declarations.find(
        (declaration) =>
          declaration.initializer !== undefined &&
          node.pos >= declaration.initializer.pos &&
          node.end <= declaration.initializer.end,
      )
    : undefined
}

/** The drawn tree of a project's program: its files, its symbols, and the paths up its tree. */
export interface DrawnTree {
  readonly checker: Checker
  /** The program's own files. */
  readonly files: ReadonlyArray<SourceFile>
  /** The file name a declaration's handle's `path` stands for, its case as on disk. */
  readonly fileNameOf: (path: string) => string
  /** The symbol `node` names, through an import's alias. */
  readonly symbolOf: (node: Node) => Promise<TsSymbol | undefined>
  /**
   * The symbol a node names itself, an import's alias not followed (ESLint's scope sees an import
   * as a binding of its own), asked with the turn's others, once a node.
   */
  readonly localSymbolOf: (node: Node) => Promise<TsSymbol | undefined>
  /** The symbols `nodes` name, through an import's alias, asked together. */
  readonly symbolsOf: (nodes: ReadonlyArray<Node>) => Promise<ReadonlyArray<TsSymbol | undefined>>
  /**
   * Every node of a file, tokens too (as `below` gives them), walked once a snapshot: each rule
   * walking every file of its own is about nine times a file (2 s of a large package's 10 s).
   */
  readonly nodesIn: (file: SourceFile) => ReadonlyArray<Node>
  /**
   * The names `names` may be written under in the program's files: theirs, those imports and
   * exports rename them to, and every default import's when one of them is a file's default
   * export (imported under any name). A rule asks about an identifier only if it is written so.
   */
  readonly namesFor: (names: ReadonlySet<string>) => ReadonlySet<string>
  /** The type of a symbol, asked with the turn's others, once a symbol. */
  readonly typeOfSymbol: (symbol: TsSymbol) => Promise<Type>
  /** The type at a node, asked with the turn's others, once a node. */
  readonly typeAt: (node: Node) => Promise<Type>
  /** The node a declaration's handle stands for: in a file the tree holds, else fetched. */
  readonly nodeOf: (handle: NodeHandle) => Promise<Node | undefined>
  /**
   * The references to a symbol in the program's own files, its declaration and imports left out.
   */
  readonly referencesTo: (symbol: TsSymbol) => Promise<ReadonlyArray<Identifier>>
  /** The composition a declaration holds, if it is a variable of a composer's call. */
  readonly compositionOf: (holder: Holder | undefined) => Promise<Composition | undefined>
  /** The compositions whose view a symbol is. */
  readonly composing: (view: TsSymbol) => Promise<ReadonlyArray<Composition>>
  /** The paths from a composition up: it first, then the compositions above it. */
  readonly pathsFrom: (
    composition: Composition,
    seen: ReadonlySet<number>,
  ) => Promise<ReadonlyArray<Path>>
  /**
   * The compositions providing the class a symbol names: in a call of `within` (the walk's
   * providers unset; no-upstream-bound-services and no-upstream-optional-services read
   * withComponentProviders alone).
   */
  readonly providing: (
    service: TsSymbol,
    within?: ReadonlySet<string>,
  ) => Promise<ReadonlyArray<Composition>>
}

/** A node's key in a snapshot's caches: its file, its span and its kind. */
export const nodeKey = (node: Node): string =>
  `${node.getSourceFile().fileName}:${String(node.pos)}:${String(node.end)}:${String(node.kind)}`

/** A file as TypeScript 7's API client holds it: its nodes by index, and its node's id. */
interface Indexed {
  readonly nodeId: string
  readonly path: string
  readonly getOrCreateNodeAtIndex: (index: number) => Node
}

/** Whether `file` is one the API client holds, its nodes found by index. */
const isIndexed = (file: SourceFile): file is SourceFile & Indexed =>
  "getOrCreateNodeAtIndex" in file && "nodeId" in file && "path" in file

/** Whether a file is the program's own: neither a declaration file nor a dependency's. */
const own = (fileName: string): boolean =>
  !/\.d\.[cm]?ts$/u.test(fileName) && !/[/\\]node_modules[/\\]/u.test(fileName)

/** The drawn tree of `project`'s program, its files' trees kept in `kept` across snapshots. */
export const drawnTree = async (
  project: Project,
  { composers, providers, offTree }: WalkNames,
  kept: Trees,
): Promise<DrawnTree> => {
  const { program, checker } = project
  const all = await program.getSourceFileNames()
  const loaded = await Promise.all(
    all.filter(own).map(async (name) => {
      const known = Option.getOrUndefined(MutableHashMap.get(kept, name))
      if (known !== undefined) return known
      const file = await program.getSourceFile(name)
      if (file !== undefined) MutableHashMap.set(kept, name, file)
      return file
    }),
  )
  const files = loaded.filter((file) => file !== undefined)

  // A declaration found in a file the tree holds, by its index there, as a handle's resolve()
  // finds it, without fetching the file again (42 files fetched again for atom-service-depth on a
  // large app otherwise); one in another file fetched, once.
  const byPath = new Map(
    files
      .filter(isIndexed)
      .map((file): readonly [string, SourceFile & Indexed] => [file.path, file]),
  )
  const fetched = MutableHashMap.empty<string, Promise<Node | undefined>>()
  const nodeOf = async (handle: NodeHandle): Promise<Node | undefined> => {
    const file = byPath.get(handle.path)
    if (file?.nodeId === handle.sourceFileId) {
      const node = file.getOrCreateNodeAtIndex(handle.index)
      if (node.kind === handle.kind) return node
    }
    return memo(fetched, `${handle.sourceFileId}:${String(handle.index)}`, async () =>
      handle.resolve(project),
    )
  }

  const askLocal = perTurn(async (nodes: ReadonlyArray<Node>) => checker.getSymbolAtLocation(nodes))
  const locals = MutableHashMap.empty<string, Promise<TsSymbol | undefined>>()
  const localSymbolOf = async (node: Node): Promise<TsSymbol | undefined> =>
    memo(locals, nodeKey(node), async () => askLocal(node))

  const askTypeOfSymbol = perTurn(async (symbols: ReadonlyArray<TsSymbol>) =>
    checker.getTypeOfSymbol(symbols),
  )
  const typesOfSymbols = MutableHashMap.empty<number, Promise<Type>>()
  const typeOfSymbol = async (symbol: TsSymbol): Promise<Type> =>
    memo(typesOfSymbols, symbol.id, async () => {
      const type = await askTypeOfSymbol(symbol)
      return type ?? checker.getTypeOfSymbol(symbol)
    })
  const askTypeAt = perTurn(async (nodes: ReadonlyArray<Node>) => checker.getTypeAtLocation(nodes))
  const typesAt = MutableHashMap.empty<string, Promise<Type>>()
  const typeAt = async (node: Node): Promise<Type> =>
    memo(typesAt, nodeKey(node), async () => {
      const type = await askTypeAt(node)
      return type ?? checker.getTypeAtLocation(node)
    })

  /** Every import's and export's specifier in the program's files. */
  const specifiers = lazy((): ReadonlyArray<ImportSpecifier | ExportSpecifier> =>
    files.flatMap((file) =>
      file.statements.flatMap((statement): ReadonlyArray<ImportSpecifier | ExportSpecifier> => {
        if (isImportDeclaration(statement)) {
          const bindings = statement.importClause?.namedBindings
          return bindings !== undefined && isNamedImports(bindings) ? [...bindings.elements] : []
        }
        return isExportDeclaration(statement) &&
          statement.exportClause !== undefined &&
          isNamedExports(statement.exportClause)
          ? [...statement.exportClause.elements]
          : []
      }),
    ),
  )
  /** Every default import's local name in the program's files. */
  const defaultImports = lazy((): ReadonlyArray<string> =>
    files.flatMap((file) =>
      file.statements
        .filter(isImportDeclaration)
        .map((statement) => statement.importClause?.name?.text)
        .filter((name) => name !== undefined),
    ),
  )
  /** Whether a file exports one of `names` as its default. */
  const exportedAsDefault = (names: ReadonlySet<string>): boolean =>
    names.has("default") ||
    files.some((file) =>
      file.statements.some(
        (statement) =>
          (isExportAssignment(statement) &&
            isIdentifier(statement.expression) &&
            names.has(statement.expression.text)) ||
          ((isFunctionDeclaration(statement) || isClassDeclaration(statement)) &&
            statement.name !== undefined &&
            names.has(statement.name.text) &&
            (statement.modifiers?.some((modifier) => modifier.kind === SyntaxKind.DefaultKeyword) ??
              false)),
      ),
    )
  const namesFor = (names: ReadonlySet<string>): ReadonlySet<string> => {
    const grow = (known: ReadonlySet<string>): ReadonlySet<string> => {
      const renamed = specifiers()
        .filter((specifier) => known.has((specifier.propertyName ?? specifier.name).text))
        .map((specifier) => specifier.name.text)
      const grown = new Set([...known, ...renamed])
      return grown.size === known.size ? known : grow(grown)
    }
    const grown = grow(names)
    return exportedAsDefault(grown) ? new Set([...grown, ...defaultImports()]) : grown
  }

  const nodesOf = MutableHashMap.empty<string, ReadonlyArray<Node>>()
  const nodesIn = (file: SourceFile): ReadonlyArray<Node> =>
    memo(nodesOf, file.fileName, () => below(file, file))

  const identifiersOf = MutableHashMap.empty<string, ReadonlyArray<Identifier>>()
  /** The identifiers of `file`, walked once a snapshot. */
  const identifiersIn = (file: SourceFile): ReadonlyArray<Identifier> =>
    memo(identifiersOf, file.fileName, () => nodesIn(file).filter(isIdentifier))

  const namesIn = MutableHashMap.empty<string, ReadonlyMap<string, ReadonlyArray<Identifier>>>()
  /**
   * The identifiers of `file` written as `name`, its identifiers grouped by name once a snapshot:
   * otherwise each lookup walks and decodes every identifier of each file mentioning the name
   * (1.9 s of provided-above's 3.2 s on a large package's tests).
   */
  const identifiersNamed = (file: SourceFile, name: string): ReadonlyArray<Identifier> =>
    memo(namesIn, file.fileName, () =>
      Map.groupBy(identifiersIn(file), (identifier) => identifier.text),
    ).get(name) ?? []

  const symbolsAt = MutableHashMap.empty<string, Promise<TsSymbol | undefined>>()
  const aliased = MutableHashMap.empty<number, Promise<TsSymbol>>()
  /** The symbol an import's alias stands for, asked once an alias. */
  const targetOf = async (symbol: TsSymbol | undefined): Promise<TsSymbol | undefined> =>
    symbol === undefined || (symbol.flags & SymbolFlags.Alias) === 0
      ? symbol
      : memo(aliased, symbol.id, async () => checker.getAliasedSymbol(symbol))
  // The nodes asked about in one turn of the event loop, sent as one request when it ends: every
  // rule asks node by node as it walks, and a request each (3,190 of atom-service-depth's 3,729 on
  // a large app) would leave the server answering thousands.
  const queued = MutableHashMap.empty<string, Node>()
  const batch = MutableRef.make<Promise<ReadonlyMap<string, TsSymbol | undefined>> | undefined>(
    undefined,
  )
  /** The turn's batch: those queued until the turn ends, asked together. */
  const thisTurn = async (): Promise<ReadonlyMap<string, TsSymbol | undefined>> => {
    const open = MutableRef.get(batch)
    if (open !== undefined) return open
    const made = (async (): Promise<ReadonlyMap<string, TsSymbol | undefined>> => {
      await new Promise<void>((done) => {
        setImmediate(done)
      })
      MutableRef.set(batch, undefined)
      const asked = [...MutableHashMap.values(queued)]
      MutableHashMap.clear(queued)
      const symbols = await checker.getSymbolAtLocation(asked)
      const targets = await Promise.all(symbols.map(targetOf))
      return new Map(asked.map((node, index) => [nodeKey(node), targets[index]]))
    })()
    MutableRef.set(batch, made)
    return made
  }
  /** The answer for `key` in `answers`. */
  const answerIn = async (
    answers: Promise<ReadonlyMap<string, TsSymbol | undefined>>,
    key: string,
  ): Promise<TsSymbol | undefined> => {
    const answered = await answers
    return answered.get(key)
  }
  /** The symbols `nodes` name, through an import's alias, asked with the turn's others. */
  const resolve = async (nodes: ReadonlyArray<Node>): Promise<void> => {
    const asked = nodes.filter((node) => !MutableHashMap.has(symbolsAt, nodeKey(node)))
    if (asked.length === 0) return
    const answers = thisTurn()
    asked.forEach((node) => {
      const key = nodeKey(node)
      MutableHashMap.set(queued, key, node)
      MutableHashMap.set(symbolsAt, key, answerIn(answers, key))
    })
    await answers
  }
  const symbolOf = async (node: Node): Promise<TsSymbol | undefined> => {
    await resolve([node])
    return Option.getOrUndefined(MutableHashMap.get(symbolsAt, nodeKey(node)))
  }
  const symbolsOf = async (
    nodes: ReadonlyArray<Node>,
  ): Promise<ReadonlyArray<TsSymbol | undefined>> => {
    await resolve(nodes)
    return Promise.all(
      nodes.map(async (node) =>
        Option.getOrUndefined(MutableHashMap.get(symbolsAt, nodeKey(node))),
      ),
    )
  }

  const referencesOf = MutableHashMap.empty<number, Promise<ReadonlyArray<Identifier>>>()
  /** The references to `symbol`, in the files whose text names it, asked together once. */
  const referencesTo = async (symbol: TsSymbol): Promise<ReadonlyArray<Identifier>> =>
    memo(referencesOf, symbol.id, async () => {
      const candidates = files
        .filter((file) => file.text.includes(symbol.name))
        .flatMap((file) => identifiersNamed(file, symbol.name))
        .filter((node) => !declares(node))
      await resolve(candidates)
      const resolved = await Promise.all(candidates.map(symbolOf))
      return candidates.filter((_, index) => resolved[index]?.id === symbol.id)
    })

  const compositionOf = async (holder: Holder | undefined): Promise<Composition | undefined> => {
    if (holder === undefined || !isVariableDeclaration(holder)) return undefined
    const { initializer } = holder
    if (initializer === undefined || !calls(initializer, composers)) return undefined
    const symbol = await symbolOf(holder.name)
    return symbol === undefined ? undefined : { symbol, call: initializer }
  }

  const composingOf = MutableHashMap.empty<number, Promise<ReadonlyArray<Composition>>>()
  const composing = async (view: TsSymbol): Promise<ReadonlyArray<Composition>> =>
    memo(composingOf, view.id, async () => {
      const references = await referencesTo(view)
      const found = await Promise.all(
        references.map(async (reference) => {
          const composition = await compositionOf(holderOf(reference, composers))
          return composition?.call.arguments[0] === reference ? [composition] : []
        }),
      )
      return found.flat()
    })

  /** The compositions a story's composition names off-tree (`withOffTreeComponent(Owner, ...)`). */
  const namedOffTree = async (composition: Composition): Promise<ReadonlyArray<Composition>> => {
    const found = await Promise.all(
      composition.call.arguments
        .filter((step) => calls(step, offTree))
        .map(async (step) => {
          const owner = isCallExpression(step) ? step.arguments[0] : undefined
          const symbol = owner === undefined ? undefined : await symbolOf(owner)
          const handle = symbol?.valueDeclaration
          const declaration = handle === undefined ? undefined : await nodeOf(handle)
          return declaration !== undefined && isVariableDeclaration(declaration)
            ? compositionOf(declaration)
            : undefined
        }),
    )
    return found.filter((owner) => owner !== undefined)
  }

  const add = (seen: ReadonlySet<number>, symbol: TsSymbol): ReadonlySet<number> =>
    new Set([...seen, symbol.id])

  /**
   * The paths up from what `from` names (a composition, a component, a value): where it is drawn,
   * walked to the compositions above it, its references followed together.
   */
  const pathsAbove = async (
    from: TsSymbol,
    seen: ReadonlySet<number>,
  ): Promise<ReadonlyArray<Path>> => {
    const references = await referencesTo(from)
    const branches = await Promise.all(
      references.map(async (reference): Promise<ReadonlyArray<Path>> => {
        const holder = holderOf(reference, composers)
        const symbol = holder?.name === undefined ? undefined : await symbolOf(holder.name)
        if (symbol === undefined || seen.has(symbol.id)) return []
        const next = add(seen, symbol)
        // Inside a composer's call: a composition built over it as its view is above it; a
        // story's or a mark's reference draws nothing.
        const composition = await compositionOf(holder)
        if (composition !== undefined) {
          const [view] = composition.call.arguments
          return view !== undefined && reference.pos >= view.pos && reference.end <= view.end
            ? pathsFrom(composition, next)
            : []
        }
        // A view of compositions has them above it; a plain component or a value is walked through.
        const compositions = await composing(symbol)
        if (compositions.length === 0) return pathsAbove(symbol, next)
        const paths = await Promise.all(compositions.map(async (above) => pathsFrom(above, next)))
        return paths.flat()
      }),
    )
    return branches.flat()
  }

  /**
   * The paths from `composition` up: it first, then the compositions above it (where it is drawn,
   * and those it names off-tree, in a story).
   */
  const pathsFrom = async (
    composition: Composition,
    seen: ReadonlySet<number>,
  ): Promise<ReadonlyArray<Path>> => {
    const next = add(seen, composition.symbol)
    /** The paths up from the compositions a story names off-tree. */
    const offTreeUp = async (): Promise<ReadonlyArray<Path>> => {
      const owners = await namedOffTree(composition)
      const paths = await Promise.all(
        owners
          .filter((owner) => !next.has(owner.symbol.id))
          .map(async (owner) => pathsFrom(owner, next)),
      )
      return paths.flat()
    }
    const [named, above] = await Promise.all([offTreeUp(), pathsAbove(composition.symbol, next)])
    const up = [...named, ...above]
    return up.length === 0 ? [[composition]] : up.map((path) => [composition, ...path])
  }

  const providingOf = MutableHashMap.empty<string, Promise<ReadonlyArray<Composition>>>()
  const providing = async (
    service: TsSymbol,
    within: ReadonlySet<string> = providers,
  ): Promise<ReadonlyArray<Composition>> =>
    memo(providingOf, `${String(service.id)}:${[...within].join(",")}`, async () => {
      const references = await referencesTo(service)
      const found = await Promise.all(
        references.map(async (reference) => {
          const composition = await compositionOf(holderOf(reference, composers))
          return composition !== undefined && insideCall(reference, within) ? [composition] : []
        }),
      )
      return found.flat()
    })

  return {
    checker,
    files,
    fileNameOf: fileNamesByPath(all),
    symbolOf,
    symbolsOf,
    localSymbolOf,
    nodesIn,
    namesFor,
    typeOfSymbol,
    typeAt,
    nodeOf,
    referencesTo,
    compositionOf,
    composing,
    pathsFrom,
    providing,
  }
}

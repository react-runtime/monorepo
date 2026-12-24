// view-reads-own-services on TypeScript 7: the eslint module's viewReadsOwnServices.ts asked of
// TypeScript 7, the same judgement and messages. See it for what it judges and why: a composition's
// services (`X.useService(S)`) are read in its own view alone. The function a read is in is found
// as ESLint's tree has it: a method's, an accessor's or a constructor's ends the search, and
// parentheses (which ESLint's tree has none of) are looked through.
import {
  findAncestor,
  isArrowFunction,
  isBlock,
  isCallExpression,
  isConstructorDeclaration,
  isFunctionDeclaration,
  isFunctionExpression,
  isGetAccessorDeclaration,
  isIdentifier,
  isMethodDeclaration,
  isModuleBlock,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isSetAccessorDeclaration,
  isSourceFile,
  isVariableDeclaration,
  isVariableStatement,
  type Block,
  type CallExpression,
  type Expression,
  type Identifier,
  type ModuleBlock,
  type Node,
  type SourceFile,
  type VariableDeclaration,
} from "@typescript/native/ast"
import { findingAt, type Finding } from "./finding.ts"
import { calleeName, same, type DrawnTree } from "./tree.ts"

/** What view-reads-own-services reads, as its ESLint options name them. */
export interface OwnServicesNames {
  /** The steps that make a composition. */
  readonly steps: ReadonlySet<string>
  readonly composers: ReadonlySet<string>
}

/** The variable a function expression is the value of, through the calls wrapping it. */
const boundName = (value: Node): Identifier | undefined => {
  const { parent } = value
  if (isParenthesizedExpression(parent)) return boundName(parent)
  if (isVariableDeclaration(parent)) return isIdentifier(parent.name) ? parent.name : undefined
  const [first] = isCallExpression(parent) ? parent.arguments : []
  return first !== undefined && same(first, value) ? boundName(parent) : undefined
}

/** The nearest function `node` is in, and the name it is known by, if it has one. */
const enclosing = (node: Node): Identifier | undefined => {
  const fn = findAncestor(
    node.parent,
    (above) =>
      isFunctionDeclaration(above) ||
      isArrowFunction(above) ||
      isFunctionExpression(above) ||
      isMethodDeclaration(above) ||
      isConstructorDeclaration(above) ||
      isGetAccessorDeclaration(above) ||
      isSetAccessorDeclaration(above),
  )
  if (fn === undefined) return undefined
  if (isFunctionDeclaration(fn)) return fn.name
  return isArrowFunction(fn) || isFunctionExpression(fn) ? boundName(fn) : undefined
}

/** The view a composer's first argument names, through calls wrapping it (`memo(XView)`). */
const viewIn = (expression: Expression): Expression => {
  const [wrapped] = isCallExpression(expression) ? expression.arguments : []
  return wrapped === undefined ? expression : viewIn(wrapped)
}

/** The block a declaration is a statement of (the file, a function's body), if any. */
const holderOf = (node: Node): SourceFile | Block | ModuleBlock | undefined => {
  if (isSourceFile(node)) return undefined
  const { parent } = node
  return isSourceFile(parent) || isBlock(parent) || isModuleBlock(parent)
    ? parent
    : holderOf(parent)
}

/** What a message names a composition by: its variable's name. */
const nameOf = (declaration: VariableDeclaration): string =>
  isIdentifier(declaration.name) ? declaration.name.text : "a composition"

/** view-reads-own-services' judge: the findings of the reads a file makes. */
export const viewReadsOwnServices = (
  tree: DrawnTree,
  { steps, composers }: OwnServicesNames,
): ((file: SourceFile) => Promise<ReadonlyArray<Finding>>) => {
  const { symbolOf, nodeOf } = tree

  /** The value declaration of what `reference` names, through an import's alias. */
  const valueDeclarationOf = async (reference: Node): Promise<Node | undefined> => {
    const symbol = await symbolOf(reference)
    const handle = symbol?.valueDeclaration
    return handle === undefined ? undefined : nodeOf(handle)
  }

  /** Whether a call calls a step: `withComponentProviders(PageService)`. */
  const callsStep = (expression: Expression): boolean =>
    isCallExpression(expression) && steps.has(calleeName(expression) ?? "")

  /** Whether a composer's argument is a step, or a name a `const` binds to one. */
  const isStep = async (argument: Expression): Promise<boolean> => {
    if (callsStep(argument)) return true
    if (!isIdentifier(argument)) return false
    const declaration = await valueDeclarationOf(argument)
    return (
      declaration !== undefined &&
      isVariableDeclaration(declaration) &&
      declaration.initializer !== undefined &&
      callsStep(declaration.initializer)
    )
  }

  /** Whether a call composes a component: a composer's, a step among its arguments. */
  const composes = async (call: Expression): Promise<boolean> => {
    if (!isCallExpression(call) || !composers.has(calleeName(call) ?? "")) return false
    const stepping = await Promise.all(call.arguments.map(isStep))
    return stepping.includes(true)
  }

  /** The composition a reference names: its declaration, a composer's call with a step. */
  const compositionOf = async (reference: Node): Promise<VariableDeclaration | undefined> => {
    const declaration = await valueDeclarationOf(reference)
    return declaration !== undefined &&
      isVariableDeclaration(declaration) &&
      declaration.initializer !== undefined &&
      (await composes(declaration.initializer))
      ? declaration
      : undefined
  }

  /** The composition whose view a function is: one declared beside it, composing it. */
  const viewOf = async (name: Identifier): Promise<VariableDeclaration | undefined> => {
    const view = await symbolOf(name)
    const handle = view?.valueDeclaration
    const declaration = handle === undefined ? undefined : await nodeOf(handle)
    const holder = declaration === undefined ? undefined : holderOf(declaration)
    if (view === undefined || holder === undefined) return undefined
    const declared = holder.statements
      .filter(isVariableStatement)
      .flatMap((statement) => [...statement.declarationList.declarations])
    const viewing = await Promise.all(
      declared.map(async (composed) => {
        const init = composed.initializer
        if (init === undefined || !(await composes(init)) || !isCallExpression(init)) return false
        const [first] = init.arguments
        if (first === undefined) return false
        const symbol = await symbolOf(viewIn(first))
        return symbol?.id === view.id
      }),
    )
    return declared.find((_, index) => viewing[index] === true)
  }

  /** The composition a read reads the services of: `X.useService(S)`. */
  const readOf = async (call: CallExpression): Promise<VariableDeclaration | undefined> => {
    const callee = call.expression
    return isPropertyAccessExpression(callee) && callee.name.text === "useService"
      ? compositionOf(callee.expression)
      : undefined
  }

  /** Whether composition `read` is composition `own` or built on it, through any chain of them. */
  const extending = async (
    read: VariableDeclaration,
    own: VariableDeclaration,
  ): Promise<boolean> => {
    if (same(read, own)) return true
    const init = read.initializer
    const [first] = init !== undefined && isCallExpression(init) ? init.arguments : []
    const base = first === undefined ? undefined : await compositionOf(first)
    return base !== undefined && extending(base, own)
  }

  /** The finding of one read, if it is one outside its composition's view. */
  const judgeRead = async (
    file: SourceFile,
    call: CallExpression,
  ): Promise<ReadonlyArray<Finding>> => {
    const read = await readOf(call)
    if (read === undefined) return []
    const view = enclosing(call)
    const own = view === undefined ? undefined : await viewOf(view)
    if (own === undefined)
      return [
        findingAt(
          "view-reads-own-services",
          file,
          call.expression,
          `${view?.text ?? "A function"} reads ${nameOf(read)}'s services, which ${nameOf(read)}'s view alone reads: the view hands the parts it draws what they need as props.`,
        ),
      ]
    if (view === undefined || (await extending(read, own))) return []
    return [
      findingAt(
        "view-reads-own-services",
        file,
        call.expression,
        `${view.text}, the view of ${nameOf(own)}, reads ${nameOf(read)}'s services: a descendant reads them in its own service's make (\`yield*\`, read from above) and hands its view what it needs.`,
      ),
    ]
  }

  return async (file) => {
    // A file reading no composition's services has nothing to check.
    if (!file.text.includes("useService")) return []
    const found = await Promise.all(
      tree
        .nodesIn(file)
        .filter(isCallExpression)
        .map(async (call) => judgeRead(file, call)),
    )
    return found.flat()
  }
}

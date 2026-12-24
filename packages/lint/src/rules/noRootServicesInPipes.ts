// no-root-services-in-pipes on TypeScript 7: the eslint module's noRootServicesInPipes.ts asked of
// TypeScript 7, the same judgement and message. See it for what it judges and why: a root service
// (a class declared in a file `singletons` matches) a component provides is refused, in any of
// withComponentProviders' forms. Where a class is declared is read off its declaration's handle,
// its file never fetched; the classes a file's providers name are asked about together.
import {
  isArrayLiteralExpression,
  isArrowFunction,
  isBlock,
  isCallExpression,
  isOmittedExpression,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isSpreadElement,
  type Node,
  type SourceFile,
} from "@typescript/native/ast"
import { findingAt, relativeTo, type Finding } from "./finding.ts"
import { calleeName, type DrawnTree } from "./tree.ts"

/** What no-root-services-in-pipes reads, as its ESLint options name them. */
export interface RootServiceNames {
  /** The steps declaring what a component provides. */
  readonly providers: ReadonlySet<string>
  /** The root services' files, as patterns over paths from the project's folder. */
  readonly singletons: ReadonlyArray<RegExp>
}

/**
 * The services a provider's argument names: itself, a tuple's elements, what an arrow's body
 * returns, and a call's first argument there (configure's service), its parentheses left out (as
 * ESLint's tree has none).
 */
const providedBy = (argument: Node): ReadonlyArray<Node> => {
  if (isParenthesizedExpression(argument)) return providedBy(argument.expression)
  if (isArrayLiteralExpression(argument))
    return argument.elements.flatMap((element) =>
      isSpreadElement(element) || isOmittedExpression(element) ? [] : providedBy(element),
    )
  if (isArrowFunction(argument) && !isBlock(argument.body)) return providedBy(argument.body)
  if (isCallExpression(argument)) {
    const [service] = argument.arguments
    return service === undefined || isSpreadElement(service) ? [] : [service]
  }
  return [argument]
}

/** no-root-services-in-pipes' judge: the findings of the providers steps a file calls. */
export const noRootServicesInPipes = (
  tree: DrawnTree,
  { providers, singletons }: RootServiceNames,
  cwd: string,
): ((file: SourceFile) => Promise<ReadonlyArray<Finding>>) => {
  /** Whether a symbol is a class declared in a root service's file, read off its handle. */
  const declaredInRoot = (path: string | undefined): boolean =>
    path !== undefined &&
    singletons.some((pattern) => pattern.test(relativeTo(cwd, tree.fileNameOf(path))))

  return async (file) => {
    // A file calling no providers step has nothing to check.
    if ([...providers].every((name) => !file.text.includes(name))) return []
    const provided = tree
      .nodesIn(file)
      .filter(isCallExpression)
      .filter((call) => providers.has(calleeName(call) ?? ""))
      .flatMap((call) =>
        call.arguments.flatMap((argument) =>
          isSpreadElement(argument) ? [] : providedBy(argument),
        ),
      )
    const symbols = await tree.symbolsOf(
      provided.map((service) => (isPropertyAccessExpression(service) ? service.name : service)),
    )
    return provided
      .filter((_, index) => declaredInRoot(symbols[index]?.declarations[0]?.path))
      .map((service) => {
        const name = service.getText(file).replace(/^.*\./u, "")
        return findingAt(
          "no-root-services-in-pipes",
          file,
          service,
          `${name} is a root service: the app's root provides it once, a component its own services alone. Read it in the component service's make (\`yield* ${name}\`).`,
        )
      })
  }
}

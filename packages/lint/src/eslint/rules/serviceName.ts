// A service's first argument its module and class: the Effect language service's key patterns all
// begin with the package's name, so its check cannot ask for the bare name serviceKeys()
// (modules/keys) turns into a key. This rule does, in the editor as the plugin does at compile
// time:
//
//   service-name: a class extending `Service<X>()(name, ...)` is named, and its `name` is a string
//   literal of its module and class, `"Board/BoardService"` (keys' serviceName: the folder the file
//   is in, or the one above a `services` folder, and the class's name; the file's name plays no
//   part; turned into the full path at run time); its fix writes that name in place of another (a
//   bare class name, a full key, a copied definition's) or before the make where there is none. The
//   factories are matched by the name called (`factories`, Service unset), as the package's other
//   rules match them; called on a namespace (`M.Service`), only one imported from the package, as
//   Effect's `Context.Service` shares the name.

import {
  AST_NODE_TYPES,
  ASTUtils,
  ESLintUtils,
  TSESLint,
  type TSESTree,
} from "@typescript-eslint/utils"
import ts from "typescript"
// The name derivation of @react-runtime/core/vite's serviceKeys() (a copy, src/eslint/key.ts).
import { serviceName } from "../key.ts"
import { slashed } from "./paths.ts"

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/react-runtime/react-runtime/blob/master/packages/core/README.md#${name}`,
)

/**
 * The rule's options: the factories whose classes it reads, and the folders modules are named
 * after.
 */
interface ServiceNameOptions {
  readonly factories?: ReadonlyArray<string>
  /** As serviceKeys()' option of that name (`modules`, then `services`, unset). */
  readonly moduleFolders?: ReadonlyArray<string>
}

/** The factories unless named: the package's one. */
const FACTORIES: ReadonlyArray<string> = Object.freeze(["Service"])

/** The package the factories are imported from, a namespace of it among them. */
const PACKAGE = "@react-runtime/core"

/** Whether `name` read at `node` is a namespace import of the package. */
const isPackageNamespace = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  node: TSESTree.Identifier,
): boolean => {
  const variable = ASTUtils.findVariable(sourceCode.getScope(node), node.name)
  const definition = variable?.defs[0]
  return (
    definition?.type === TSESLint.Scope.DefinitionType.ImportBinding &&
    definition.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier &&
    definition.parent.type === AST_NODE_TYPES.ImportDeclaration &&
    definition.parent.source.value === PACKAGE
  )
}

/** The factory's name called: `F` of `F<X>()`, or of `M.F<X>()` with M the package's namespace. */
const calledName = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  callee: TSESTree.Expression,
): string | undefined => {
  if (callee.type === AST_NODE_TYPES.Identifier) return callee.name
  return callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.property.type === AST_NODE_TYPES.Identifier &&
    callee.object.type === AST_NODE_TYPES.Identifier &&
    isPackageNamespace(sourceCode, callee.object)
    ? callee.property.name
    : undefined
}

/** A package: its name and folder. */
interface Owner {
  readonly name: string
  readonly folder: string
}

/** The package holding `file`: the nearest package.json above it that names one, and its folder. */
const packageOf = (file: string): Owner => {
  const folders = file.split("/").slice(0, -1)
  const found = folders
    .map((_, index) => folders.slice(0, folders.length - index).join("/"))
    .filter((folder) => ts.sys.fileExists(`${folder}/package.json`))
    .map((folder) => {
      const manifest: unknown = JSON.parse(ts.sys.readFile(`${folder}/package.json`) ?? "{}")
      const name =
        typeof manifest === "object" && manifest !== null
          ? (manifest as { readonly name?: unknown }).name
          : undefined
      return { name, folder }
    })
    .find((one): one is Owner => typeof one.name === "string")
  return found ?? { name: "", folder: "" }
}

/** A factory's call a class extends: `F<X>()(name, ...)`, the outer call. */
const factoryCall = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  superClass: TSESTree.LeftHandSideExpression | null,
  factories: ReadonlySet<string>,
): TSESTree.CallExpression | undefined => {
  if (superClass?.type !== AST_NODE_TYPES.CallExpression) return undefined
  const inner = superClass.callee
  return inner.type === AST_NODE_TYPES.CallExpression &&
    factories.has(calledName(sourceCode, inner.callee) ?? "")
    ? superClass
    : undefined
}

/** Each service class's first argument its class's name. */
export const serviceNameRule = createRule<[ServiceNameOptions], "otherName" | "noName" | "unnamed">(
  {
    name: "service-name",
    meta: {
      type: "problem",
      fixable: "code",
      docs: {
        description:
          "A service class's first argument is its module and class, which @react-runtime/core's serviceKeys() turns into its key.",
      },
      schema: [
        {
          type: "object",
          properties: {
            factories: { type: "array", items: { type: "string" } },
            moduleFolders: { type: "array", items: { type: "string" } },
          },
          additionalProperties: false,
        },
      ],
      defaultOptions: [{}],
      messages: {
        otherName:
          '{{className}} is defined with the name {{written}}: write "{{name}}" (its module and class), which serviceKeys() turns into its key.',
        noName:
          '{{className}} is defined without its name: write "{{name}}" (its module and class) as the factory\'s first argument, which serviceKeys() turns into its key.',
        unnamed: "A service's class needs a name: its key is made from it.",
      },
    },
    create(context, [options]) {
      const factories = new Set(options.factories ?? FACTORIES)

      /** A class's definition checked: named, its first argument its name. */
      const checked = (node: TSESTree.ClassDeclaration | TSESTree.ClassExpression): void => {
        const call = factoryCall(context.sourceCode, node.superClass, factories)
        if (call === undefined) return
        if (node.id === null) {
          context.report({ node, messageId: "unnamed" })
          return
        }
        const className = node.id.name
        const file = slashed(context.filename)
        const owner = packageOf(file)
        const name = serviceName({
          packageName: owner.name,
          packageFolder: owner.folder,
          file,
          className,
          moduleFolders: options.moduleFolders,
        })
        const [first] = call.arguments
        const quoted = JSON.stringify(name)
        if (first?.type === AST_NODE_TYPES.Literal && typeof first.value === "string") {
          if (first.value !== name)
            context.report({
              node: first,
              messageId: "otherName",
              data: { className, name, written: first.raw },
              fix: (fixer) => fixer.replaceText(first, quoted),
            })
          return
        }
        const closing = context.sourceCode.getLastToken(call)
        context.report({
          node: first ?? call,
          messageId: "noName",
          data: { className, name },
          fix: (fixer) => {
            if (first !== undefined) return fixer.insertTextBefore(first, `${quoted}, `)
            return closing === null ? null : fixer.insertTextBefore(closing, quoted)
          },
        })
      }

      return { ClassDeclaration: checked, ClassExpression: checked }
    },
  },
)

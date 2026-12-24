// A component file's view is named after it (no rule of any plugin says so, on ESLint 9 or 10):
//
//   component-view-name: in a component file (a .tsx or .jsx file named in PascalCase, as
//   `ItemPage.tsx`), a component the file declares and does not export (a function, or a `const`
//   made of an arrow function or a function expression, named in PascalCase) is its view, and is
//   named as the file with View appended (`ItemPageView`). The file's one named export, named as
//   the file, is filename-export's match-named-export's; one component a file is
//   react/no-multi-comp's (a higher-order component's call, the enhanced component, being none to
//   it). Files named otherwise (Next's page.tsx, main.tsx) are not component files.

import { AST_NODE_TYPES, ESLintUtils, type TSESTree } from "@typescript-eslint/utils"

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/react-runtime/react-runtime/blob/master/packages/common-eslint-config/README.md#${name}`,
)

/** A component's name: PascalCase, not a constant's ALL_CAPS. */
const COMPONENT_NAME = /^[A-Z][\dA-Z]*[a-z][\dA-Za-z]*$/u

/** A component file's name: its base name in PascalCase, its extension .tsx or .jsx. */
const COMPONENT_FILE = /(?:^|[/\\])(?<name>[A-Z][\dA-Z]*[a-z][\dA-Za-z]*)\.[jt]sx$/u

/** The names a module's statement exports: `export const X`, `export function X`, `export { X }`. */
const exportedNames = (statement: TSESTree.ProgramStatement): ReadonlyArray<string> => {
  if (statement.type !== AST_NODE_TYPES.ExportNamedDeclaration) return []
  const { declaration } = statement
  if (declaration === null)
    return statement.specifiers
      .map((specifier) => specifier.local)
      .filter((local) => local.type === AST_NODE_TYPES.Identifier)
      .map((local) => local.name)
  if (declaration.type === AST_NODE_TYPES.FunctionDeclaration)
    return declaration.id === null ? [] : [declaration.id.name]
  return declaration.type === AST_NODE_TYPES.VariableDeclaration
    ? declaration.declarations
        .map((declarator) => declarator.id)
        .filter((id) => id.type === AST_NODE_TYPES.Identifier)
        .map((id) => id.name)
    : []
}

/** The components a module's statement declares without exporting: functions named in PascalCase. */
const localComponents = (
  statement: TSESTree.ProgramStatement,
): ReadonlyArray<TSESTree.Identifier> => {
  if (statement.type === AST_NODE_TYPES.FunctionDeclaration)
    return COMPONENT_NAME.test(statement.id.name) ? [statement.id] : []
  if (statement.type !== AST_NODE_TYPES.VariableDeclaration) return []
  return statement.declarations
    .filter(
      (declarator) =>
        declarator.init?.type === AST_NODE_TYPES.ArrowFunctionExpression ||
        declarator.init?.type === AST_NODE_TYPES.FunctionExpression,
    )
    .map((declarator) => declarator.id)
    .filter(
      (id): id is TSESTree.Identifier =>
        id.type === AST_NODE_TYPES.Identifier && COMPONENT_NAME.test(id.name),
    )
}

/** A component file's local component named otherwise than its view, refused. */
export const componentViewName = createRule({
  name: "component-view-name",
  meta: {
    type: "suggestion",
    docs: {
      description:
        "A component file's local component is its view, named as the file with View appended.",
    },
    schema: [],
    defaultOptions: [],
    messages: {
      viewName:
        "{{name}} is a component {{file}} declares: the file's view is named {{view}}. Another component goes into a file of its own (a module's components/ folder).",
    },
  },
  create(context) {
    const file = COMPONENT_FILE.exec(context.filename)?.groups?.name
    if (file === undefined) return {}
    const view = `${file}View`
    return {
      Program(program: TSESTree.Program) {
        const exported = new Set(program.body.flatMap(exportedNames))
        program.body
          .flatMap(localComponents)
          .filter((id) => !exported.has(id.name) && id.name !== view)
          .forEach((id) => {
            context.report({
              node: id,
              messageId: "viewName",
              data: { name: id.name, file: `${file}.tsx`, view },
            })
          })
      },
    }
  },
})

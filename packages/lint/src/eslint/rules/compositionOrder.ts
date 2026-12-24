// The composition order: no other higher-order component between the steps, and every step after
// the other higher-order components in the pipe:
//
//   composition-order: in a composer's call (Effect's `pipe`), once a step appears (a call of
//   withComponentProviders or withRootProviders), every function after it is a step too. Other
//   higher-order components go before the first step, on the view, so the steps compose one
//   component, none between them and none after them: one between hands the next step a component
//   it cannot see into (its composition kept apart, its type lost through most libraries' typings),
//   one after hides the composition from useProps and its hook.
//
// The steps' and composers' names are options, a project's own: `steps` (withComponentProviders and
// withRootProviders unset) and `composers` (pipe unset), each matched as a called name or a
// member's (`Function.pipe`, `x.pipe`). A step is a call of one
// (`withComponentProviders(PageService)`), or a name bound to such a call by a `const` in scope
// (`const withPage = withComponentProviders(PageService)`); one imported from another module reads
// as any other function.
//
// withOffTreeComponent is a step too: the components a story names off-tree, extending the
// composition as the providers do. A closer (`closers`, standalone unset) may end the pipe after
// the steps: it draws the composition, the last thing a story's pipe does (pipe(Editor,
// withOffTreeComponent(Page, { id }), standalone())). A pipe naming a component off-tree
// (`components`, withOffTreeComponent unset; its call or a name a `const` binds to one) is a
// story's and ends with a closer (drawn otherwise it names its component for nothing); a story
// split across two pipes is taken, a `const` its file alone reads, each read the value a closed
// pipe composes.
//
// A declaration (withProps, `declarations`) says the props the composed component's caller hands
// it: a type alone, which reaches withComponentProviders' function form through the component's
// type. It goes right before the first step, after any other higher-order component (whose type,
// React.memo's, keeps no declaration), and never after a step.

import { AST_NODE_TYPES, ASTUtils, ESLintUtils, type TSESTree } from "@typescript-eslint/utils"

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/react-runtime/react-runtime/blob/master/packages/core/README.md#${name}`,
)

/**
 * The rule's options: the names of the steps, of the declarations, the closers and the composers.
 */
interface CompositionOptions {
  readonly steps?: ReadonlyArray<string>
  readonly declarations?: ReadonlyArray<string>
  readonly closers?: ReadonlyArray<string>
  readonly composers?: ReadonlyArray<string>
  /** The steps naming a component off-tree, a story's alone (withOffTreeComponent unset). */
  readonly components?: ReadonlyArray<string>
}

/** The steps unless named: the providers' and a story's off-tree components'. */
const STEPS: ReadonlyArray<string> = Object.freeze([
  "withComponentProviders",
  "withRootProviders",
  "withModuleProviders",
  "withOffTreeComponent",
])

/** The closers unless named: standalone, drawing the composition off-tree. */
const CLOSERS: ReadonlyArray<string> = Object.freeze(["standalone"])

/** The steps naming a component off-tree unless named: withOffTreeComponent. */
const COMPONENTS: ReadonlyArray<string> = Object.freeze(["withOffTreeComponent"])

/** The declarations unless named: withProps. */
const DECLARATIONS: ReadonlyArray<string> = Object.freeze(["withProps"])

/** The composers unless named: Effect's pipe. */
const COMPOSERS: ReadonlyArray<string> = Object.freeze(["pipe"])

/** The name a call's callee calls: an identifier's, or a member's property's. */
const calleeName = (callee: TSESTree.Expression): string | undefined => {
  if (callee.type === AST_NODE_TYPES.Identifier) return callee.name
  return callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.property.type === AST_NODE_TYPES.Identifier
    ? callee.property.name
    : undefined
}

/** A composer's argument shortened for a message. */
const shown = (text: string): string => (text.length > 40 ? `${text.slice(0, 39)}…` : text)

/** Other higher-order components before the steps in a pipe, none between or after them. */
export const compositionOrderRule = createRule<
  [CompositionOptions],
  "afterStep" | "declarationAfterStep" | "afterDeclaration" | "offTreeUnclosed"
>({
  name: "composition-order",
  meta: {
    type: "problem",
    docs: {
      description:
        "Other higher-order components go before the first withComponentProviders or withRootProviders step in a pipe: none between the steps, none after them.",
    },
    schema: [
      {
        type: "object",
        properties: {
          steps: { type: "array", items: { type: "string" } },
          closers: { type: "array", items: { type: "string" } },
          declarations: { type: "array", items: { type: "string" } },
          composers: { type: "array", items: { type: "string" } },
          components: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{}],
    messages: {
      afterStep:
        "{{hoc}} comes after a {{step}} step: other higher-order components go before the first step in the pipe, so the steps compose one component (one between them hands the next a component it cannot see into, one after them hides the composition from useProps and its hook).",
      declarationAfterStep:
        "{{hoc}} declares the caller's props: it goes right before the first step, not after a {{step}} step.",
      afterDeclaration:
        "{{hoc}} comes after {{declaration}}: it goes before it, so what {{declaration}} declares reaches the steps' types (a higher-order component between keeps none of it).",
      offTreeUnclosed: "{{hoc}} works only in a story: close the pipe with {{closer}}().",
    },
  },
  create: (
    context,
    [
      {
        steps = STEPS,
        declarations = DECLARATIONS,
        closers = CLOSERS,
        composers = COMPOSERS,
        components = COMPONENTS,
      },
    ],
  ) => {
    const calledStep = (call: TSESTree.CallExpression): string | undefined => {
      const name = calleeName(call.callee)
      return name !== undefined && steps.includes(name) ? name : undefined
    }
    /** The declaration an argument calls: `withProps<Props>()`. */
    const declarationOf = (argument: TSESTree.CallExpressionArgument): string | undefined => {
      if (argument.type !== AST_NODE_TYPES.CallExpression) return undefined
      const name = calleeName(argument.callee)
      return name !== undefined && declarations.includes(name) ? name : undefined
    }
    /** The step a name is bound to by a `const` in scope, `const withPage = withServices(...)`. */
    const namedStep = (name: TSESTree.Identifier): string | undefined => {
      const variable = ASTUtils.findVariable(context.sourceCode.getScope(name), name)
      const node = variable?.defs.length === 1 ? variable.defs[0]?.node : undefined
      return node?.type === AST_NODE_TYPES.VariableDeclarator &&
        node.parent.kind === "const" &&
        node.init?.type === AST_NODE_TYPES.CallExpression
        ? calledStep(node.init)
        : undefined
    }
    const stepOf = (argument: TSESTree.CallExpressionArgument): string | undefined => {
      if (argument.type === AST_NODE_TYPES.CallExpression) return calledStep(argument)
      return argument.type === AST_NODE_TYPES.Identifier ? namedStep(argument) : undefined
    }
    /** Whether a call is a composer's. */
    const composes = (call: TSESTree.CallExpression): boolean => {
      const name = calleeName(call.callee)
      return name !== undefined && composers.includes(name)
    }
    /** Whether a composer's call ends with a closer: a story's pipe, drawing what it composes. */
    const closed = (call: TSESTree.CallExpression): boolean => {
      const last = call.arguments.at(-1)
      if (last?.type !== AST_NODE_TYPES.CallExpression) return false
      const name = calleeName(last.callee)
      return name !== undefined && closers.includes(name)
    }
    /**
     * Whether a composer's call is a story's first half: a `const`'s value, not exported, every
     * read of it in its file the value a story's pipe composes (`pipe(base, standalone())`).
     */
    const closedLater = (call: TSESTree.CallExpression): boolean => {
      const { parent } = call
      if (
        parent.type !== AST_NODE_TYPES.VariableDeclarator ||
        parent.init !== call ||
        parent.parent.kind !== "const" ||
        parent.parent.parent.type === AST_NODE_TYPES.ExportNamedDeclaration
      )
        return false
      const reads = context.sourceCode
        .getDeclaredVariables(parent)
        .flatMap((variable) => variable.references)
        .filter((reference) => reference.isRead())
      return (
        reads.length > 0 &&
        reads.every(({ identifier }) => {
          const used = identifier.parent
          return (
            used.type === AST_NODE_TYPES.CallExpression &&
            used.arguments[0] === identifier &&
            composes(used) &&
            (closed(used) || closedLater(used))
          )
        })
      )
    }
    return {
      CallExpression: (node) => {
        if (!composes(node)) return
        // A component named off-tree, in a pipe drawing no story: refused where it is named.
        if (!closed(node) && !closedLater(node))
          node.arguments
            .filter((argument) => components.includes(stepOf(argument) ?? ""))
            .forEach((argument) => {
              context.report({
                node: argument,
                messageId: "offTreeUnclosed",
                data: {
                  hoc: shown(context.sourceCode.getText(argument)),
                  closer: closers[0] ?? "standalone",
                },
              })
            })
        // The value composed comes first in pipe(value, f, g) and never after a step, so every
        // argument is read alike, which covers a method's x.pipe(f, g) too.
        const functions = node.arguments
        const first = functions.findIndex((argument) => stepOf(argument) !== undefined)
        const firstStep = functions[first]
        const step =
          firstStep === undefined ? undefined : (stepOf(firstStep) ?? "withComponentProviders")
        // After the first step: steps alone, and a closer last; a declaration and anything else
        // each refused.
        const closing = (argument: TSESTree.CallExpressionArgument, at: number): boolean => {
          if (at !== functions.length - 1 || argument.type !== AST_NODE_TYPES.CallExpression)
            return false
          const name = calleeName(argument.callee)
          return name !== undefined && closers.includes(name)
        }
        if (step !== undefined)
          functions
            .slice(first + 1)
            .filter(
              (argument, at) =>
                stepOf(argument) === undefined && !closing(argument, first + 1 + at),
            )
            .forEach((argument) => {
              context.report({
                node: argument,
                messageId:
                  declarationOf(argument) === undefined ? "afterStep" : "declarationAfterStep",
                data: { hoc: shown(context.sourceCode.getText(argument)), step },
              })
            })
        // Before it: nothing but declarations between a declaration and the first step.
        const before = step === undefined ? functions : functions.slice(0, first)
        const declared = before.findIndex((argument) => declarationOf(argument) !== undefined)
        const declaration = before[declared]
        if (declaration === undefined) return
        before
          .slice(declared + 1)
          .filter((argument) => declarationOf(argument) === undefined)
          .forEach((argument) => {
            context.report({
              node: argument,
              messageId: "afterDeclaration",
              data: {
                hoc: shown(context.sourceCode.getText(argument)),
                declaration: declarationOf(declaration) ?? "withProps",
              },
            })
          })
      },
    }
  },
})

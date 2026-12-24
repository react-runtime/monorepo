// No plain atoms in any service (root, module and component providers alike: ScopedRuntime is
// available in all of them, bound to the service's lifecycle), every atom constructor restricted
// to the runtime, whose types are generated from Atom's so they never diverge:
//
//   no-plain-atoms: inside a service's `make` (the last argument of `Service<X>()("X", make)` or
//   `Service<X>()("X", providers, make)`), no function of effect-atom's Atom module is called but
//   its readers and writers (READERS: get, set, refresh, mount, ...). Every atom the service makes
//   comes from the runtime `make` reads (`yield* ScopedRuntime`), which has every constructor of
//   the Atom module beside effect-atom's runtime methods, each answering an Effect of what it makes
//   (`yield* runtime.make(0)`, `runtime.writable`, `runtime.fnSync`, `runtime.family`,
//   `runtime.atom` of an Effect reading services): what its atoms read joins the service's
//   requirements, and its synchronous atoms stay synchronous. Atom's runtimes (Atom.runtime,
//   Atom.context) are refused too: a service's atoms run on the runtime its make reads.
//
// Its readers and writers are listed rather than its constructors, so a constructor a later effect
// adds is refused, as the runtime's generated type hands it on (scripts/generate.ts derives it from
// Atom's declarations). The Atom module is read through its imports: `import { Atom } from
// "effect/reactivity"` (by any local name), a namespace import of "effect/reactivity/Atom", or one
// of its functions imported by name. The factories are an option, `factories` (Service unset),
// matched by the name called.
//
// Atom.keepAlive and Atom.setIdleTTL are refused with words of their own, called or handed on
// uncalled (`.pipe(Atom.keepAlive)`), as they type-check and run on any atom: a service's atoms
// live as long as its instance (compose/kept.ts; releaseWhenUnread lets one go sooner), and
// effect-atom keeps an atom made so after its last reader, past the instance, with what it reads.
// The runtime hands neither on (compose/runtime.ts' OUTLIVING) and kept.ts refuses one in a shape
// as the service is built; this says so where it is written, an atom read only inside the make
// included.

import {
  AST_NODE_TYPES,
  ASTUtils,
  ESLintUtils,
  TSESLint,
  type TSESTree,
} from "@typescript-eslint/utils"

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/react-runtime/react-runtime/blob/master/packages/core/README.md#${name}`,
)

/**
 * The rule's options: the names of the services' factories, whose `make` makes no plain atom and
 * keeps none past its instance.
 */
interface PlainAtomOptions {
  readonly factories?: ReadonlyArray<string>
}

/** The factories unless named: Service. */
const FACTORIES: ReadonlyArray<string> = Object.freeze(["Service"])

/**
 * The Atom module's functions keeping an atom past its last reader: refused in any service's make.
 */
const OUTLIVING: ReadonlySet<string> = new Set(["keepAlive", "setIdleTTL"])

/**
 * The Atom module's functions that make no atom (effect 4.1.5's reactivity/Atom): its readers and
 * writers, and the registry's initial value pairs, called directly; every other is the runtime's.
 */
const READERS: ReadonlySet<string> = new Set([
  "batch",
  "get",
  "getResult",
  "getServerValue",
  "initialValue",
  "isAtom",
  "isSerializable",
  "isWritable",
  "modify",
  "mount",
  "refresh",
  "set",
  "toStream",
  "toStreamResult",
  "update",
])

/** The module the Atom namespace is imported from, and the Atom module itself. */
const NAMESPACE_SOURCE = "effect/reactivity"
const MODULE_SOURCE = "effect/reactivity/Atom"

/** What an import binding names: its declaration's source, and the name it imports. */
interface Imported {
  readonly source: string
  /** The name it imports, `*` for a namespace. */
  readonly imported: string
}

/**
 * A `factories` call's `make`: the last argument of `F<X>()("X", make)` (or of `("X", providers,
 * make)`).
 */
const makeOf = (
  node: TSESTree.CallExpression,
  factories: ReadonlySet<string>,
): TSESTree.Node | undefined => {
  const inner = node.callee
  if (inner.type !== AST_NODE_TYPES.CallExpression) return undefined
  const name =
    inner.callee.type === AST_NODE_TYPES.Identifier
      ? inner.callee.name
      : inner.callee.type === AST_NODE_TYPES.MemberExpression &&
          !inner.callee.computed &&
          inner.callee.property.type === AST_NODE_TYPES.Identifier
        ? inner.callee.property.name
        : undefined
  return name !== undefined && factories.has(name) && node.arguments.length >= 2
    ? node.arguments.at(-1)
    : undefined
}

/** Whether `node` is the function a call calls, which the rule's CallExpression reads. */
const isCalled = (node: TSESTree.Node): boolean =>
  node.parent?.type === AST_NODE_TYPES.CallExpression && node.parent.callee === node

/** Whether `inner` lies inside `outer`, by their ranges. */
const within = (inner: TSESTree.Node, outer: TSESTree.Node): boolean =>
  inner.range[0] >= outer.range[0] && inner.range[1] <= outer.range[1]

/** No constructor of the Atom module in a component's service's make: its runtime's alone. */
export const noPlainAtomsRule = createRule<[PlainAtomOptions], "plainAtom" | "outlives">({
  name: "no-plain-atoms",
  meta: {
    type: "problem",
    docs: {
      description:
        "A component's service makes its atoms through the runtime its make reads (ScopedRuntime), calling none of the Atom module's functions but its readers and writers; no service's make keeps an atom past its instance (Atom.keepAlive, Atom.setIdleTTL).",
    },
    schema: [
      {
        type: "object",
        properties: {
          factories: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{}],
    messages: {
      plainAtom:
        "Atom.{{name}} in a service: its atoms are made through the runtime its make reads (const runtime = yield* ScopedRuntime, then yield* runtime.{{name}}(...) where the runtime has it; runtime.atom for an Effect's), Atom's readers and writers alone called directly.",
      outlives:
        "Atom.{{name}} in a service's make: a service's atoms live as long as its instance, held from their first read until it closes (releaseWhenUnread lets one go sooner), and effect-atom keeps an atom made keepAlive, or given an idle time to live, after its last reader, past the instance, with what it reads.",
    },
  },
  create(context, [options]) {
    const factories = new Set(options.factories ?? FACTORIES)
    const services = factories

    /** What a name read at `node` imports, when an import binds it. */
    const imported = (node: TSESTree.Identifier): Imported | undefined => {
      const variable = ASTUtils.findVariable(context.sourceCode.getScope(node), node.name)
      const definition = variable?.defs[0]
      if (definition?.type !== TSESLint.Scope.DefinitionType.ImportBinding) return undefined
      const declaration = definition.parent
      if (declaration.type !== AST_NODE_TYPES.ImportDeclaration) return undefined
      const specifier = definition.node
      const source = declaration.source.value
      if (specifier.type === AST_NODE_TYPES.ImportNamespaceSpecifier)
        return { source, imported: "*" }
      if (specifier.type === AST_NODE_TYPES.ImportSpecifier) {
        const name = specifier.imported
        return {
          source,
          imported: name.type === AST_NODE_TYPES.Identifier ? name.name : name.value,
        }
      }
      return undefined
    }

    /**
     * The Atom function `node` names (`Atom.x`, a namespace's `x`, an `x` imported by name), by its
     * name.
     */
    const atomFunction = (node: TSESTree.Node): string | undefined => {
      if (node.type === AST_NODE_TYPES.Identifier) {
        const found = imported(node)
        return found?.source === MODULE_SOURCE && found.imported !== "*"
          ? found.imported
          : undefined
      }
      if (
        node.type !== AST_NODE_TYPES.MemberExpression ||
        node.computed ||
        node.object.type !== AST_NODE_TYPES.Identifier ||
        node.property.type !== AST_NODE_TYPES.Identifier
      ) {
        return undefined
      }
      const found = imported(node.object)
      const atom =
        (found?.source === NAMESPACE_SOURCE && found.imported === "Atom") ||
        (found?.source === MODULE_SOURCE && found.imported === "*")
      return atom ? node.property.name : undefined
    }

    /**
     * Whether `node` is inside the make of one of `among`'s factories, among the calls holding it.
     */
    const inMake = (node: TSESTree.Node, among: ReadonlySet<string>): boolean =>
      context.sourceCode.getAncestors(node).some((holder) => {
        if (holder.type !== AST_NODE_TYPES.CallExpression) return false
        const make = makeOf(holder, among)
        return make !== undefined && within(node, make)
      })

    /**
     * `node`, naming an Atom function keeping an atom past its instance, refused in a service's
     * make.
     */
    const outliving = (node: TSESTree.Node, name: string): void => {
      if (OUTLIVING.has(name) && inMake(node, services))
        context.report({ node, messageId: "outlives", data: { name } })
    }

    return {
      CallExpression(node) {
        const name = atomFunction(node.callee)
        if (name === undefined) return
        if (OUTLIVING.has(name)) {
          outliving(node.callee, name)
          return
        }
        if (!READERS.has(name) && inMake(node, factories))
          context.report({ node: node.callee, messageId: "plainAtom", data: { name } })
      },
      // Handed on uncalled (`.pipe(Atom.keepAlive)`): a namespace's member...
      MemberExpression(node) {
        if (isCalled(node)) return
        const name = atomFunction(node)
        if (name !== undefined) outliving(node, name)
      },
      // ...or a function imported by name, at each of its references.
      ImportSpecifier(node) {
        const declaration = node.parent
        if (
          declaration.type !== AST_NODE_TYPES.ImportDeclaration ||
          declaration.source.value !== MODULE_SOURCE
        )
          return
        const name =
          node.imported.type === AST_NODE_TYPES.Identifier
            ? node.imported.name
            : node.imported.value
        if (!OUTLIVING.has(name)) return
        context.sourceCode.getDeclaredVariables(node).forEach((variable) => {
          variable.references.forEach(({ identifier }) => {
            if (!isCalled(identifier)) outliving(identifier, name)
          })
        })
      },
    }
  },
})

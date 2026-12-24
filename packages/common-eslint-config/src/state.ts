// The state rule's two ESLint rules.
//
//   workspace/no-module-state: a module holds constants alone. No `let` or `var` at its top;
//   each `const` there frozen all the way down: a primitive, a regular expression, a function, a
//   class, a reference to another binding, a call's result (the called code's to answer for),
//   or `Object.freeze(…)` of an object or array literal whose values are frozen in turn. A bare
//   object or array literal, and `new` of anything but a stateless formatter (Intl's,
//   TextEncoder, TextDecoder), are state: a Set or a Map cannot be frozen. A class's static
//   fields are `static readonly` and frozen too.
//
//   workspace/no-foreign-mutation: only a class's own members change its instances. A method
//   (a constructor, accessor or property initialized by a function too), and every function
//   nested in it, may reassign its locals, change `this` (its fields, their elements, the
//   containers they hold) and another instance of its own class, and change values of its own
//   (locals holding arrays, maps, sets or plain objects). Every other function binds each name
//   once and changes nothing: no reassignment, no property or element written, no container's
//   mutating method (push, set, add, delete, …), no Object.assign onto an existing object (a
//   free function iterates by recursion or by what arrays offer). Nowhere is a module's
//   binding, an argument of data, or an instance of another class of ours changed from outside.
//   A library's object (one whose type only declaration files define: a DOM element, a React
//   ref, a Node stream) is changed through its own interface, its setters, wherever code holds
//   one, and so are the containers it holds (VS Code's `context.subscriptions`, where an
//   extension hands the platform what to dispose).
//
//   The process's shared facilities (process.env, its exit code and title, its signal and event
//   handlers, its working directory, globalThis) are changed only by a test (a file *.test.ts or in
//   a test/, tests/ or integration/ folder) or at an entry point: a module's top, a function named
//   main, an extension's activate, and what is nested in those.
//
// Where a project is written in Effect's functional style, state lives in Effect's own instances
// (Ref, SubscriptionRef, PubSub, an atom's registry) and a function returns new values; no class is
// made for the rule's sake.
//
// A project whose framework keeps state its own way, one depending on effect, react or next, is
// checked for module-level state alone (`scope: "module"`, set by the typescript layer from its
// package.json): a module's `let`, a class's mutable static field and a change of a module's binding
// are refused; unfrozen constants and what functions do with their own locals are not checked
// there.
//
// What each project had when the rules came in is its eslint-suppressions.json (ESLint's bulk
// suppressions), which only shrinks.

import {
  AST_NODE_TYPES,
  ASTUtils,
  ESLintUtils,
  type JSONSchema,
  TSESLint,
  type TSESTree,
} from "@typescript-eslint/utils"
import ts from "typescript"

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/react-runtime/react-runtime/blob/master/packages/common-eslint-config/README.md#${name}`,
)

/** The methods that change the array, map, set or typed array they are called on. */
const MUTATORS: ReadonlyArray<string> = Object.freeze([
  "add",
  "clear",
  "copyWithin",
  "delete",
  "fill",
  "pop",
  "push",
  "reverse",
  "set",
  "shift",
  "sort",
  "splice",
  "unshift",
])
/** Library types that hold data rather than offer an interface: no setter of theirs is at work. */
const CONTAINERS: ReadonlyArray<string> = Object.freeze([
  "Array",
  "BigInt64Array",
  "BigUint64Array",
  "Float32Array",
  "Float64Array",
  "Int16Array",
  "Int32Array",
  "Int8Array",
  "Map",
  "Object",
  "ReadonlyArray",
  "Record",
  "Set",
  "Uint16Array",
  "Uint32Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "WeakMap",
  "WeakSet",
])
/** Constructors whose objects hold no state a caller can change. */
const STATELESS = /^(?:Intl\.\w+|TextDecoder|TextEncoder)$/u
/** The calls that write onto their first argument. */
const WRITERS =
  /^(?:Object\.(?:assign|defineProperties|defineProperty|setPrototypeOf)|Reflect\.(?:defineProperty|deleteProperty|set))$/u
/** The process's facilities written as a value: process.env's entries, the process's exit
 * code and title, globalThis's properties (an object's dotted name; for env and globalThis, the
 * object the written property is on). */
const FACILITY_VALUES = /^process\.(?:exitCode|title)$/u
const FACILITY_OBJECTS = /^(?:process\.env|globalThis)$/u
/** The process's facilities changed by a call: its handlers, its directory and its hooks. */
const FACILITY_CALLS =
  /^process\.(?:addListener|chdir|off|on|once|prependListener|prependOnceListener|removeAllListeners|removeListener|setSourceMapsEnabled|setUncaughtExceptionCaptureCallback|umask)$/u
/** A test's file: its name, or a test/, tests/ or integration/ folder on its path. */
const TEST_FILE = /(?:^|[/\\])(?:integration|tests?)[/\\]|\.test\.[cm]?tsx?$/u
/** The functions that are a program's entry: main(), an extension's activate(). */
const ENTRY_FUNCTIONS: ReadonlyArray<string> = Object.freeze(["activate", "main"])
/** Expressions a constant holds frozen as they are. */
const FROZEN_FORMS: ReadonlyArray<AST_NODE_TYPES> = Object.freeze([
  AST_NODE_TYPES.ArrowFunctionExpression,
  AST_NODE_TYPES.ClassExpression,
  AST_NODE_TYPES.FunctionExpression,
  AST_NODE_TYPES.Identifier,
  AST_NODE_TYPES.Literal,
  AST_NODE_TYPES.MemberExpression,
  AST_NODE_TYPES.TaggedTemplateExpression,
  AST_NODE_TYPES.TemplateLiteral,
])

type Node = TSESTree.Node
/** "all": the whole rule; "module": module-level state alone, as the projects whose framework
 * keeps state its own way are checked (React's hooks, Effect's primitives and atoms). */
type Scope = "all" | "module"
type Options = [{ readonly scope?: Scope }]
/** The rules' one option, `scope`, as ESLint checks it (a fresh object each rule's meta). */
function optionsSchema(): JSONSchema.JSONSchema4 {
  return {
    type: "object",
    properties: { scope: { type: "string", enum: ["all", "module"] } },
    additionalProperties: false,
  }
}
type Expression = TSESTree.Expression
type Klass = TSESTree.ClassDeclaration | TSESTree.ClassExpression
type Place = "freeLocal" | "freeParameter" | "import" | "methodLocal" | "methodParameter" | "module"

/** `node` without the type assertions and optional chaining around it. */
function unwrapped(node: Expression): Expression {
  return node.type === AST_NODE_TYPES.TSNonNullExpression ||
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSTypeAssertion ||
    node.type === AST_NODE_TYPES.ChainExpression
    ? unwrapped(node.expression)
    : node
}

/** The object an expression starts from: `this`, a name, or a call's result. */
function rootOf(node: Expression): Expression {
  const inner = unwrapped(node)
  return inner.type === AST_NODE_TYPES.MemberExpression ? rootOf(inner.object) : inner
}

/** The class whose instance member `node` is inside (a method, constructor, accessor or
 * property initialized by a function, and every function nested in one), or undefined. */
function memberClass(node: Node | null | undefined): Klass | undefined {
  // Program's parent is null at run time, though the AST's types say undefined.
  if (node === undefined || node === null || node.type === AST_NODE_TYPES.StaticBlock) {
    return undefined
  }
  const { parent } = node
  const holds =
    (node.type === AST_NODE_TYPES.FunctionExpression ||
      node.type === AST_NODE_TYPES.ArrowFunctionExpression) &&
    (parent?.type === AST_NODE_TYPES.MethodDefinition ||
      parent?.type === AST_NODE_TYPES.PropertyDefinition ||
      parent?.type === AST_NODE_TYPES.AccessorProperty) &&
    !parent.static
  return holds ? parent.parent.parent : memberClass(parent)
}

/** A function's name: its own, the variable or property it is bound to, or "". */
function functionName(fn: Node): string {
  if (fn.type === AST_NODE_TYPES.FunctionDeclaration) return fn.id?.name ?? ""
  const { parent } = fn
  if (parent?.type === AST_NODE_TYPES.VariableDeclarator) return sourceOf(parent.id)
  if (
    parent?.type === AST_NODE_TYPES.Property ||
    parent?.type === AST_NODE_TYPES.MethodDefinition ||
    parent?.type === AST_NODE_TYPES.PropertyDefinition
  ) {
    return sourceOf(parent.key)
  }
  return ""
}

/** Whether `node` runs at an entry point: at a module's top (inside no function), or inside a
 * function named main or activate, however deep. */
function atEntry(node: Node | null | undefined): boolean {
  const functions = new Set([
    AST_NODE_TYPES.ArrowFunctionExpression,
    AST_NODE_TYPES.FunctionDeclaration,
    AST_NODE_TYPES.FunctionExpression,
  ])
  const enclosing = (current: Node | null | undefined): ReadonlyArray<Node> =>
    current === undefined || current === null
      ? []
      : [...(functions.has(current.type) ? [current] : []), ...enclosing(current.parent)]
  const all = enclosing(node?.parent)
  return all.length === 0 || all.some((fn) => ENTRY_FUNCTIONS.includes(functionName(fn)))
}

/** Where a variable was declared: at a module's top (or imported), in a method (or what it
 * nests), or in a function outside a class; as a parameter or a local. */
function placeOf(variable: TSESLint.Scope.Variable): Place {
  const [definition] = variable.defs
  const { DefinitionType, ScopeType } = TSESLint.Scope
  if (definition === undefined) return "module"
  if (definition.type === DefinitionType.ImportBinding) return "import"
  if (variable.scope.type === ScopeType.module || variable.scope.type === ScopeType.global) {
    return "module"
  }
  const inMethod = memberClass(definition.name) !== undefined
  if (definition.type !== DefinitionType.Parameter) return inMethod ? "methodLocal" : "freeLocal"
  if (!inMethod) return "freeParameter"
  // A method's own parameters; a callback's nested in it are the method's locals.
  const own = definition.node.parent.type === AST_NODE_TYPES.MethodDefinition
  return own ? "methodParameter" : "methodLocal"
}

/** Whether every declaration of `symbol` is a declaration file's (a library's or the platform's). */
function declaredByLibrary(symbol: ts.Symbol | undefined): boolean {
  const declarations = symbol?.getDeclarations() ?? []
  return (
    declarations.length > 0 &&
    declarations.every((declaration) => declaration.getSourceFile().isDeclarationFile)
  )
}

/** Whether a value of `type` is data: an array, a tuple, a map, a set, a plain object. */
function isData(checker: ts.TypeChecker, type: ts.Type): boolean {
  const symbol = type.getSymbol() ?? type.aliasSymbol
  return (
    symbol === undefined ||
    checker.isArrayType(type) ||
    checker.isTupleType(type) ||
    CONTAINERS.includes(symbol.getName()) ||
    ["__object", "__type"].includes(symbol.getName())
  )
}

/** What a value of `type` is: a library's object (changed through its own interface), an
 * instance of a class of ours, or data. */
function kindOf(checker: ts.TypeChecker, type: ts.Type): "class" | "data" | "library" {
  const symbol = type.getSymbol() ?? type.aliasSymbol
  if (symbol === undefined || isData(checker, type)) return "data"
  if (declaredByLibrary(symbol)) return "library"
  return (symbol.getFlags() & ts.SymbolFlags.Class) === 0 ? "data" : "class"
}

/** A callee's dotted name (`Object.freeze`, `Intl.DateTimeFormat`), or "" when it has none. */
function sourceOf(node: Node): string {
  if (node.type === AST_NODE_TYPES.Identifier) return node.name
  if (node.type !== AST_NODE_TYPES.MemberExpression || node.computed) return ""
  const object = sourceOf(node.object)
  return object === "" ? "" : `${object}.${sourceOf(node.property)}`
}

/** Whether `expression` is frozen all the way down, as a module's constant must be. */
function frozen(expression: Expression): boolean {
  const inner = unwrapped(expression)
  if (FROZEN_FORMS.includes(inner.type)) return true
  if (
    inner.type === AST_NODE_TYPES.UnaryExpression ||
    inner.type === AST_NODE_TYPES.AwaitExpression
  ) {
    return frozen(inner.argument)
  }
  if (inner.type === AST_NODE_TYPES.ConditionalExpression) {
    return frozen(inner.consequent) && frozen(inner.alternate)
  }
  if (
    inner.type === AST_NODE_TYPES.BinaryExpression ||
    inner.type === AST_NODE_TYPES.LogicalExpression
  ) {
    return (
      (inner.left.type === AST_NODE_TYPES.PrivateIdentifier || frozen(inner.left)) &&
      frozen(inner.right)
    )
  }
  if (inner.type === AST_NODE_TYPES.CallExpression) {
    return sourceOf(inner.callee) !== "Object.freeze" || inner.arguments.every(frozenContents)
  }
  if (inner.type === AST_NODE_TYPES.NewExpression) return STATELESS.test(sourceOf(inner.callee))
  return false
}

/** An argument of Object.freeze, or what it holds: an object or array literal there is frozen
 * by it, its values frozen in turn. */
function frozenContents(
  node: TSESTree.CallExpressionArgument | TSESTree.ObjectLiteralElement,
): boolean {
  // What a type assertion holds (`as const`, `satisfies`, `<T>`), frozen as it is frozen.
  if (
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSTypeAssertion
  ) {
    return frozenContents(node.expression)
  }
  if (node.type === AST_NODE_TYPES.SpreadElement) return frozen(node.argument)
  if (node.type === AST_NODE_TYPES.Property) {
    return (
      node.method ||
      node.kind !== "init" ||
      (node.value.type !== AST_NODE_TYPES.ObjectPattern &&
        node.value.type !== AST_NODE_TYPES.ArrayPattern &&
        frozen(node.value))
    )
  }
  if (node.type === AST_NODE_TYPES.ArrayExpression) {
    return node.elements.every((element) => element === null || frozenContents(element))
  }
  if (node.type === AST_NODE_TYPES.ObjectExpression) {
    return node.properties.every(frozenContents)
  }
  return frozen(node)
}

/** The names and properties a target of an assignment, an update or a destructuring writes. */
function targetsOf(left: Node): ReadonlyArray<TSESTree.Identifier | TSESTree.MemberExpression> {
  if (left.type === AST_NODE_TYPES.Identifier || left.type === AST_NODE_TYPES.MemberExpression) {
    return [left]
  }
  if (left.type === AST_NODE_TYPES.ArrayPattern) {
    return left.elements.flatMap((element) => (element === null ? [] : targetsOf(element)))
  }
  if (left.type === AST_NODE_TYPES.ObjectPattern) {
    return left.properties.flatMap((property) =>
      targetsOf(property.type === AST_NODE_TYPES.Property ? property.value : property),
    )
  }
  if (left.type === AST_NODE_TYPES.RestElement) return targetsOf(left.argument)
  return left.type === AST_NODE_TYPES.AssignmentPattern ? targetsOf(left.left) : []
}

type StateMessage = "moduleLet" | "moduleValue" | "staticField" | "staticValue"

export const noModuleState = createRule<Options, StateMessage>({
  name: "no-module-state",
  meta: {
    type: "problem",
    docs: { description: "A module holds frozen constants alone; state lives in instances." },
    schema: [optionsSchema()],
    defaultOptions: [{ scope: "all" }],
    messages: {
      moduleLet:
        "`{{name}}` is a module's variable: state lives in a class's instances, a module holds constants",
      moduleValue:
        "`{{name}}` is not frozen all the way down: a module's constant is a primitive, a function, a class or Object.freeze() of frozen values",
      staticField:
        "`{{name}}` is a class's static field that can change: state lives in instances (static readonly for a constant)",
      staticValue:
        "`{{name}}` is not frozen all the way down: a static readonly constant is a primitive, a function or Object.freeze() of frozen values",
    },
  },
  // no-module-state over one file: each check reads the node it is handed and nothing else.
  create: (context, [{ scope = "all" }]) => {
    const report = (node: Node, messageId: StateMessage, named: Node): void => {
      context.report({
        node,
        messageId,
        data: { name: context.sourceCode.getText(named).slice(0, 40) },
      })
    }

    const declaration = (node: TSESTree.VariableDeclaration): void => {
      node.declarations.forEach((declarator) => {
        if (node.kind === "let" || node.kind === "var") {
          report(declarator, "moduleLet", declarator.id)
        } else if (scope === "all" && declarator.init !== null && !frozen(declarator.init)) {
          report(declarator, "moduleValue", declarator.id)
        }
      })
    }

    return {
      "Program > VariableDeclaration": declaration,
      "Program > ExportNamedDeclaration > VariableDeclaration": declaration,
      PropertyDefinition: (node): void => {
        if (!node.static) return
        if (!node.readonly) report(node, "staticField", node.key)
        else if (scope === "all" && node.value !== null && !frozen(node.value)) {
          report(node, "staticValue", node.key)
        }
      },
    }
  },
})

type MutationMessage =
  | "argument"
  | "foreign"
  | "freeMutation"
  | "freeReassign"
  | "moduleState"
  | "processGlobal"
  | "thisOutside"

/** Whether `target`, a written member, is one of the process's facilities. */
function facility(target: TSESTree.MemberExpression): boolean {
  return FACILITY_VALUES.test(sourceOf(target)) || FACILITY_OBJECTS.test(sourceOf(target.object))
}

export const noForeignMutation = createRule<Options, MutationMessage>({
  name: "no-foreign-mutation",
  meta: {
    type: "problem",
    docs: {
      description: "Only a class's own members change its instances; elsewhere nothing changes.",
    },
    schema: [optionsSchema()],
    defaultOptions: [{ scope: "all" }],
    messages: {
      argument:
        "`{{name}}` changes an argument: the caller's data is the caller's to change (a method changes `this`)",
      foreign:
        "`{{name}}` changes another object's state: only its class's members may (ask it, through a method)",
      freeMutation:
        "`{{name}}` changes a value in a function outside a class: there every variable is a frozen constant (build a new value, or keep the state in an instance: a class's, or Effect's Ref)",
      freeReassign:
        "`{{name}}` reassigns a variable of a function outside a class: there every variable is a constant (bind a new name, or keep the state in an instance: a class's, or Effect's Ref)",
      moduleState:
        "`{{name}}` changes a module's binding: a module holds constants, state lives in instances",
      processGlobal:
        "`{{name}}` changes the process's shared state (process.env, its exit code or title, its handlers, globalThis): only a test or an entry point may (a module's top, main(), an extension's activate())",
      thisOutside: "`{{name}}` changes `this` outside a class's members",
    },
  },
  // no-foreign-mutation over one file: each check walks the node's parents, its scope and its
  // type, through the parser's services, and keeps nothing between nodes.
  create: (context, [{ scope = "all" }]) => {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()
    const typeOf = services.getTypeAtLocation

    const report = (node: Node, messageId: MutationMessage): void => {
      // Narrowed to module-level state, only a module's binding changed is reported.
      if (messageId !== "moduleState" && scope === "module") return
      context.report({
        node,
        messageId,
        data: { name: context.sourceCode.getText(node).slice(0, 60) },
      })
    }

    const placeOfName = (identifier: TSESTree.Identifier): Place => {
      const variable = ASTUtils.findVariable(context.sourceCode.getScope(identifier), identifier)
      return variable === null ? "module" : placeOf(variable)
    }

    /** A change of the process's facilities by `node`: a test's or an entry point's to make. */
    const processChange = (node: Node): void => {
      if (!TEST_FILE.test(context.filename) && !atEntry(node)) {
        report(node, "processGlobal")
      }
    }

    /** Whether `expression`, or an object it is reached through (short of `this`), is an
     * instance of a class of ours other than `klass`: changing that is its class's work. */
    const throughForeign = (expression: Expression, klass: Klass | undefined): boolean => {
      const inner = unwrapped(expression)
      if (inner.type === AST_NODE_TYPES.ThisExpression) return false
      const type = typeOf(inner)
      const foreign =
        kindOf(checker, type) === "class" && type.getSymbol()?.getName() !== klass?.id?.name
      return (
        foreign ||
        (inner.type === AST_NODE_TYPES.MemberExpression && throughForeign(inner.object, klass))
      )
    }

    /** A change of `target`, the object whose properties or elements `node` writes. */
    const changed = (target: Expression, node: Node): void => {
      // A library's object, changed through its own interface: its setters, its methods.
      if (kindOf(checker, typeOf(target)) === "library") return
      // A container a library's object holds (VS Code's context.subscriptions): its interface too.
      const inner = unwrapped(target)
      if (
        inner.type === AST_NODE_TYPES.MemberExpression &&
        kindOf(checker, typeOf(inner.object)) === "library"
      ) {
        return
      }
      const root = rootOf(target)
      const klass = memberClass(node)
      if (root.type !== AST_NODE_TYPES.Identifier) {
        if (klass === undefined) {
          report(node, root.type === AST_NODE_TYPES.ThisExpression ? "thisOutside" : "freeMutation")
        } else if (throughForeign(target, klass)) {
          report(node, "foreign")
        }
        return
      }
      const place = placeOfName(root)
      if (place === "module" || place === "import") report(node, "moduleState")
      else if (place === "freeLocal" || place === "freeParameter") report(node, "freeMutation")
      else if (throughForeign(target, klass)) report(node, "foreign")
      else if (place === "methodParameter" && kindOf(checker, typeOf(root)) === "data") {
        // An argument of data (an array, a plain object) is the caller's.
        report(node, "argument")
      }
    }

    /** Each target of an assignment, an update or a destructuring written by `node`. */
    const written = (left: Node, node: Node): void => {
      targetsOf(left).forEach((target) => {
        if (target.type === AST_NODE_TYPES.MemberExpression) {
          if (facility(target)) processChange(node)
          else changed(target.object, node)
          return
        }
        const place = placeOfName(target)
        if (place === "module" || place === "import") report(node, "moduleState")
        else if (place === "freeLocal" || place === "freeParameter") {
          report(node, "freeReassign")
        }
      })
    }

    const call = (node: TSESTree.CallExpression): void => {
      const { callee } = node
      if (FACILITY_CALLS.test(sourceOf(callee))) {
        processChange(node)
        return
      }
      if (WRITERS.test(sourceOf(callee))) {
        const [target] = node.arguments
        if (target !== undefined && FACILITY_OBJECTS.test(sourceOf(target))) {
          processChange(node)
          return
        }
        if (
          target !== undefined &&
          target.type !== AST_NODE_TYPES.SpreadElement &&
          target.type !== AST_NODE_TYPES.ObjectExpression &&
          target.type !== AST_NODE_TYPES.ArrayExpression
        ) {
          changed(target, node)
        }
        return
      }
      if (
        callee.type !== AST_NODE_TYPES.MemberExpression ||
        callee.computed ||
        callee.property.type !== AST_NODE_TYPES.Identifier ||
        !MUTATORS.includes(callee.property.name)
      ) {
        return
      }
      const receiver = typeOf(callee.object)
      const symbol = receiver.getSymbol()
      const container =
        checker.isArrayType(receiver) ||
        checker.isTupleType(receiver) ||
        (CONTAINERS.includes(symbol?.getName() ?? "") && declaredByLibrary(symbol))
      // A container's elements written: the container is the object changed.
      if (container) changed(callee.object, node)
    }

    return {
      AssignmentExpression: (node): void => {
        written(node.left, node)
      },
      UpdateExpression: (node): void => {
        written(node.argument, node)
      },
      UnaryExpression: (node): void => {
        if (node.operator !== "delete" || node.argument.type !== AST_NODE_TYPES.MemberExpression) {
          return
        }
        if (facility(node.argument)) processChange(node)
        else changed(node.argument.object, node)
      },
      CallExpression: call,
    }
  },
})

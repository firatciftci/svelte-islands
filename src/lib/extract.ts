import type { AST } from "svelte/compiler";
import MagicString from "magic-string";
import type { Node } from "./ast.js";
import type { Imported } from "./prune.js";
import type { Compound } from "./selectors.js";
import {
  asNode,
  children,
  fresh,
  isComponent,
  isFunction,
  isNode,
  nodesOf,
  parseSvelte,
} from "./ast.js";
import { coded } from "./errors.js";
import { hash } from "./hash.js";
import { scriptOutput, scriptProblem } from "./page-script.js";
import { pruneImports, pruneSnippets } from "./prune.js";
import { scopedCompounds, styledElement } from "./selectors.js";
import { SCOPE_KEY } from "./wire.js";

type Declaration = {
  name: string;
  scope: Scope;
  kind: "template" | "snippet" | "local" | "import" | "store";
  isMutable?: boolean;
  snippet?: { node: AST.SnippetBlock; scope: Scope };
  imported?: Imported;
};

type Reference = {
  name: string;
  start: number;
  end: number;
  role:
    | "expression"
    | "shorthand-property"
    | "shorthand-attribute"
    | "shorthand-directive"
    | "shorthand-style"
    | "component"
    | "directive"
    | "debug";
  owner: Node | null;
  isWrite: boolean;
  declaration: Declaration | null;
};

class Scope {
  readonly names = new Map<string, Declaration>();
  readonly parent: Scope | null;

  constructor(parent: Scope | null) {
    this.parent = parent;
  }

  declare(name: string, extra: Omit<Declaration, "name" | "scope">) {
    this.names.set(name, { name, scope: this, ...extra });
  }

  lookup(name: string): Declaration | null {
    return this.names.get(name) ?? this.parent?.lookup(name) ?? null;
  }
}

const TYPE_WRAPPERS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
]);

const RUNES = new Set([
  "$state",
  "$derived",
  "$effect",
  "$props",
  "$bindable",
  "$inspect",
  "$host",
]);

function isSnippetBlock(node: Node): node is Node & AST.SnippetBlock {
  return node.type === "SnippetBlock";
}

function namesOf(pattern: Node | null | undefined, into: Array<string> = []) {
  if (pattern == null) {
    return into;
  }
  switch (pattern.type) {
    case "Identifier": {
      into.push(pattern.name as string);
      break;
    }
    case "ObjectPattern": {
      for (const property of pattern.properties as Array<Node>) {
        namesOf(
          property.type === "RestElement"
            ? (property.argument as Node)
            : (property.value as Node),
          into,
        );
      }
      break;
    }
    case "ArrayPattern": {
      for (const element of pattern.elements as Array<Node | null>) {
        namesOf(element, into);
      }
      break;
    }
    case "RestElement": {
      namesOf(pattern.argument as Node, into);
      break;
    }
    case "AssignmentPattern": {
      namesOf(pattern.left as Node, into);
      break;
    }
    case "TSParameterProperty": {
      namesOf(pattern.parameter as Node, into);
      break;
    }
  }
  return into;
}

const BLOCKS = new Set([
  "IfBlock",
  "EachBlock",
  "AwaitBlock",
  "KeyBlock",
  "SnippetBlock",
]);

const ELEMENT_LIKE = new Set([
  "RegularElement",
  "Component",
  "SvelteElement",
  "SvelteComponent",
  "SvelteBoundary",
  "SvelteFragment",
  "SvelteHead",
  "SvelteBody",
  "SvelteWindow",
  "SvelteDocument",
  "TitleElement",
  "SlotElement",
]);

const LEGACY_PROPS = new Set(["$$props", "$$restProps", "$$slots"]);

function hoistVars(node: Node, into: Array<string>) {
  for (const child of children(node)) {
    if (isFunction(child)) {
      continue;
    }
    if (child.type === "VariableDeclaration" && child.kind === "var") {
      for (const declarator of child.declarations as Array<Node>) {
        namesOf(declarator.id as Node, into);
      }
    }
    hoistVars(child, into);
  }
}

function declarePattern(pattern: Node | null | undefined, scope: Scope) {
  for (const name of namesOf(pattern)) {
    scope.declare(name, { kind: "template" });
  }
}

function declareFragment(nodes: ReadonlyArray<Node>, scope: Scope) {
  for (const node of nodes) {
    if (isSnippetBlock(node)) {
      scope.declare(node.expression.name, {
        kind: "snippet",
        snippet: { node, scope },
      });
    } else if (node.type === "ConstTag" || node.type === "DeclarationTag") {
      for (const declarator of (node.declaration as Node)
        .declarations as Array<Node>) {
        declarePattern(declarator.id as Node, scope);
      }
    }
  }
}

function expressionTags(value: unknown) {
  const parts = (Array.isArray(value) ? value : [value]) as Array<Node>;
  return parts.filter((part) => part.type === "ExpressionTag");
}

function nothing() {}

class Walker {
  readonly references: Array<Reference> = [];
  readonly inner = new Set<Scope>();
  readonly problems: Array<string> = [];

  scope(parent: Scope) {
    const made = new Scope(parent);
    this.inner.add(made);
    return made;
  }

  reference(
    name: string,
    node: { start: number; end: number },
    scope: Scope,
    role: Reference["role"] = "expression",
    owner: Node | null = null,
    isWrite = false,
  ) {
    if (LEGACY_PROPS.has(name)) {
      this.problems.push(`it reads ${name}`);
      return;
    }
    let declaration = scope.lookup(name);
    if (declaration == null && name.startsWith("$") && !RUNES.has(name)) {
      const store = scope.lookup(name.slice(1));
      if (store != null && store.kind !== "template") {
        declaration = { name, scope: store.scope, kind: "store" };
      }
    }
    this.references.push({
      name,
      start: node.start,
      end: node.end,
      role,
      owner,
      isWrite,
      declaration,
    });
  }

  identifier(
    node: Node,
    scope: Scope,
    role: Reference["role"],
    owner: Node | null = null,
    isWrite = false,
  ) {
    if (node.type === "Identifier") {
      this.reference(node.name as string, node, scope, role, owner, isWrite);
    } else {
      this.expression(node, scope);
    }
  }

  computedKey(node: Node, scope: Scope) {
    if (node.computed === true) {
      this.expression(node.key as Node, scope);
    }
  }

  pattern(
    pattern: Node | null | undefined,
    scope: Scope,
    leaf: (node: Node) => void,
  ) {
    if (pattern == null) {
      return;
    }
    switch (pattern.type) {
      case "AssignmentPattern": {
        this.pattern(pattern.left as Node, scope, leaf);
        this.expression(pattern.right as Node, scope);
        break;
      }
      case "ObjectPattern": {
        for (const property of pattern.properties as Array<Node>) {
          if (property.type === "RestElement") {
            this.pattern(property.argument as Node, scope, leaf);
          } else {
            this.computedKey(property, scope);
            this.pattern(property.value as Node, scope, leaf);
          }
        }
        break;
      }
      case "ArrayPattern": {
        for (const element of pattern.elements as Array<Node | null>) {
          this.pattern(element, scope, leaf);
        }
        break;
      }
      case "RestElement": {
        this.pattern(pattern.argument as Node, scope, leaf);
        break;
      }
      default: {
        leaf(pattern);
      }
    }
  }

  defaults(pattern: Node | null | undefined, scope: Scope) {
    this.pattern(pattern, scope, nothing);
  }

  target(pattern: Node | null | undefined, scope: Scope) {
    this.pattern(pattern, scope, (node) => {
      this.identifier(node, scope, "expression", null, true);
    });
  }

  fn(node: Node, scope: Scope) {
    const inner = this.scope(scope);
    if (node.type === "FunctionExpression" && isNode(node.id)) {
      inner.declare(node.id.name as string, { kind: "template" });
    }
    for (const param of node.params as Array<Node>) {
      declarePattern(param, inner);
    }
    const vars: Array<string> = [];
    hoistVars(node.body as Node, vars);
    for (const name of vars) {
      inner.declare(name, { kind: "template" });
    }
    for (const param of node.params as Array<Node>) {
      this.defaults(param, inner);
    }
    const body = node.body as Node;
    if (body.type === "BlockStatement") {
      this.statements(body.body as Array<Node>, inner);
    } else {
      this.expression(body, inner);
    }
  }

  statements(body: Array<Node>, scope: Scope) {
    for (const statement of body) {
      if (
        statement.type === "VariableDeclaration" &&
        statement.kind !== "var"
      ) {
        for (const declarator of statement.declarations as Array<Node>) {
          declarePattern(declarator.id as Node, scope);
        }
      } else if (
        (statement.type === "FunctionDeclaration" ||
          statement.type === "ClassDeclaration") &&
        isNode(statement.id)
      ) {
        scope.declare(statement.id.name as string, { kind: "template" });
      }
    }
    for (const statement of body) {
      this.expression(statement, scope);
    }
  }

  classLike(node: Node, scope: Scope) {
    const inner = this.scope(scope);
    if (isNode(node.id)) {
      inner.declare(node.id.name as string, { kind: "template" });
    }
    this.expression(node.superClass as Node, inner);
    this.expression(node.body as Node, inner);
  }

  loop(node: Node, scope: Scope) {
    const inner = this.scope(scope);
    const head = (node.init ?? node.left) as Node | null;
    if (head?.type === "VariableDeclaration") {
      for (const declarator of head.declarations as Array<Node>) {
        declarePattern(declarator.id as Node, inner);
      }
      this.expression(head, inner);
    } else if (node.type === "ForStatement") {
      this.expression(head, inner);
    } else {
      this.target(head, inner);
    }
    this.expression(node.test as Node, inner);
    this.expression(node.update as Node, inner);
    this.expression(node.right as Node, inner);
    this.expression(node.body as Node, inner);
  }

  switchStatement(node: Node, scope: Scope) {
    this.expression(node.discriminant as Node, scope);
    const inner = this.scope(scope);
    const cases = node.cases as Array<Node>;
    this.statements(
      cases.flatMap((each) => each.consequent as Array<Node>),
      inner,
    );
    for (const each of cases) {
      this.expression(each.test as Node | null, inner);
    }
  }

  expression(node: Node | null | undefined, scope: Scope): void {
    if (node == null) {
      return;
    }
    if (TYPE_WRAPPERS.has(node.type)) {
      this.expression(node.expression as Node, scope);
      return;
    }
    if (node.type.startsWith("TS")) {
      return;
    }
    switch (node.type) {
      case "Identifier": {
        this.reference(node.name as string, node, scope);
        return;
      }
      case "MemberExpression": {
        this.expression(node.object as Node, scope);
        if (node.computed === true) {
          this.expression(node.property as Node, scope);
        }
        return;
      }
      case "Property": {
        this.computedKey(node, scope);
        this.identifier(
          node.value as Node,
          scope,
          node.shorthand === true ? "shorthand-property" : "expression",
        );
        return;
      }
      case "MethodDefinition":
      case "PropertyDefinition":
      case "AccessorProperty": {
        this.computedKey(node, scope);
        this.expression(node.value as Node, scope);
        return;
      }
      case "FunctionExpression":
      case "ArrowFunctionExpression":
      case "FunctionDeclaration": {
        this.fn(node, scope);
        return;
      }
      case "ClassDeclaration":
      case "ClassExpression": {
        this.classLike(node, scope);
        return;
      }
      case "BlockStatement":
      case "StaticBlock": {
        this.statements(node.body as Array<Node>, this.scope(scope));
        return;
      }
      case "VariableDeclaration": {
        for (const declarator of node.declarations as Array<Node>) {
          this.defaults(declarator.id as Node, scope);
          this.expression(declarator.init as Node, scope);
        }
        return;
      }
      case "ForStatement":
      case "ForInStatement":
      case "ForOfStatement": {
        this.loop(node, scope);
        return;
      }
      case "CatchClause": {
        const inner = this.scope(scope);
        declarePattern(node.param as Node, inner);
        this.defaults(node.param as Node, inner);
        this.expression(node.body as Node, inner);
        return;
      }
      case "SwitchStatement": {
        this.switchStatement(node, scope);
        return;
      }
      case "LabeledStatement": {
        this.expression(node.body as Node, scope);
        return;
      }
      case "BreakStatement":
      case "ContinueStatement":
      case "MetaProperty":
      case "Literal":
      case "ThisExpression":
      case "Super":
      case "EmptyStatement":
      case "DebuggerStatement": {
        return;
      }
      case "AssignmentExpression": {
        this.target(node.left as Node, scope);
        this.expression(node.right as Node, scope);
        return;
      }
      case "UpdateExpression": {
        this.identifier(node.argument as Node, scope, "expression", null, true);
        return;
      }
      default: {
        for (const child of children(node)) {
          this.expression(child, scope);
        }
      }
    }
  }

  attributeValue(attribute: Node, scope: Scope, code: string) {
    const { value } = attribute;
    if (value === true) {
      return;
    }
    const role =
      !Array.isArray(value) && code[attribute.start] === "{"
        ? "shorthand-attribute"
        : "expression";
    for (const part of expressionTags(value)) {
      this.identifier(part.expression as Node, scope, role, attribute);
    }
  }

  styleDirective(attribute: Node, scope: Scope) {
    if (attribute.value === true) {
      this.reference(
        attribute.name as string,
        attribute,
        scope,
        "shorthand-style",
        attribute,
      );
      return;
    }
    for (const part of expressionTags(attribute.value)) {
      this.expression(part.expression as Node, scope);
    }
  }

  namedDirective(attribute: Node, scope: Scope, code: string) {
    const [base = ""] = (attribute.name as string).split(".", 1);
    const start = code.indexOf(":", attribute.start) + 1;
    this.reference(
      base,
      { start, end: start + base.length },
      scope,
      "directive",
      attribute,
    );
    this.expression(attribute.expression as Node | null, scope);
  }

  attribute(attribute: Node, scope: Scope, code: string) {
    const role =
      code[attribute.end - 1] === "}" ? "expression" : "shorthand-directive";
    switch (attribute.type) {
      case "Attribute": {
        this.attributeValue(attribute, scope, code);
        return;
      }
      case "SpreadAttribute":
      case "AttachTag":
      case "OnDirective": {
        this.expression(attribute.expression as Node | null, scope);
        return;
      }
      case "BindDirective": {
        this.identifier(
          attribute.expression as Node,
          scope,
          role,
          attribute,
          true,
        );
        return;
      }
      case "ClassDirective": {
        this.identifier(attribute.expression as Node, scope, role, attribute);
        return;
      }
      case "StyleDirective": {
        this.styleDirective(attribute, scope);
        return;
      }
      case "UseDirective":
      case "TransitionDirective":
      case "AnimateDirective": {
        this.namedDirective(attribute, scope, code);
        return;
      }
      case "LetDirective": {
        this.problems.push("it uses let:");
      }
    }
  }

  fragment(fragment: AST.Fragment, parent: Scope, code: string) {
    const scope = this.scope(parent);
    const nodes = nodesOf(fragment.nodes);
    declareFragment(nodes, scope);
    for (const node of nodes) {
      this.node(node, scope, code);
    }
  }

  snippet(node: AST.SnippetBlock, parent: Scope, code: string) {
    const inner = this.scope(parent);
    for (const parameter of node.parameters) {
      declarePattern(asNode(parameter), inner);
    }
    for (const parameter of node.parameters) {
      this.defaults(asNode(parameter), inner);
    }
    this.fragment(node.body, inner, code);
  }

  branch(
    fragment: AST.Fragment | null,
    pattern: Node | null,
    scope: Scope,
    code: string,
  ) {
    if (fragment == null) {
      return;
    }
    const inner = this.scope(scope);
    declarePattern(pattern, inner);
    this.defaults(pattern, inner);
    this.fragment(fragment, inner, code);
  }

  each(node: Node, scope: Scope, code: string) {
    this.expression(node.expression as Node, scope);
    const inner = this.scope(scope);
    declarePattern(node.context as Node | null, inner);
    if (typeof node.index === "string") {
      inner.declare(node.index, { kind: "template" });
    }
    this.defaults(node.context as Node | null, inner);
    this.expression(node.key as Node | undefined, inner);
    this.fragment(node.body as AST.Fragment, inner, code);
    if (node.fallback != null) {
      this.fragment(node.fallback as AST.Fragment, scope, code);
    }
  }

  awaitBlock(node: Node, scope: Scope, code: string) {
    this.expression(node.expression as Node, scope);
    if (node.pending != null) {
      this.fragment(node.pending as AST.Fragment, scope, code);
    }
    this.branch(
      node.then as AST.Fragment | null,
      node.value as Node | null,
      scope,
      code,
    );
    this.branch(
      node.catch as AST.Fragment | null,
      node.error as Node | null,
      scope,
      code,
    );
  }

  node(node: Node, scope: Scope, code: string) {
    switch (node.type) {
      case "Text":
      case "Comment": {
        return;
      }
      case "ExpressionTag":
      case "HtmlTag":
      case "RenderTag":
      case "AttachTag": {
        this.expression(node.expression as Node, scope);
        return;
      }
      case "KeyBlock": {
        this.expression(node.expression as Node, scope);
        this.fragment(node.fragment as AST.Fragment, scope, code);
        return;
      }
      case "ConstTag":
      case "DeclarationTag": {
        this.expression(node.declaration as Node, scope);
        return;
      }
      case "DebugTag": {
        for (const identifier of node.identifiers as Array<Node>) {
          this.reference(identifier.name as string, identifier, scope, "debug");
        }
        return;
      }
      case "IfBlock": {
        this.expression(node.test as Node, scope);
        this.fragment(node.consequent as AST.Fragment, scope, code);
        if (node.alternate != null) {
          this.fragment(node.alternate as AST.Fragment, scope, code);
        }
        return;
      }
      case "EachBlock": {
        this.each(node, scope, code);
        return;
      }
      case "AwaitBlock": {
        this.awaitBlock(node, scope, code);
        return;
      }
      case "SnippetBlock": {
        if (isSnippetBlock(node)) {
          this.snippet(node, scope, code);
        }
        return;
      }
      case "SvelteSelf": {
        this.problems.push("it uses <svelte:self>");
        return;
      }
      case "SlotElement": {
        this.problems.push("it uses <slot>");
        return;
      }
      default: {
        this.element(node, scope, code);
      }
    }
  }

  element(node: Node, scope: Scope, code: string) {
    switch (node.type) {
      case "Component": {
        const name = node.name as string;
        const [base = name] = name.split(".", 1);
        this.reference(
          base,
          { start: node.start + 1, end: node.start + 1 + base.length },
          scope,
          "component",
          node,
        );
        break;
      }
      case "SvelteElement": {
        this.expression(node.tag as Node, scope);
        break;
      }
      case "SvelteComponent": {
        this.expression(node.expression as Node, scope);
        break;
      }
    }
    const attributes = (node.attributes ?? []) as Array<Node>;
    for (const attribute of attributes) {
      this.attribute(attribute, scope, code);
    }
    if (node.fragment != null) {
      this.fragment(node.fragment as AST.Fragment, scope, code);
    }
  }
}

function nameOf(node: Node) {
  return (node.name ?? node.value) as string;
}

function importAttributes(declaration: Node) {
  const attributes = (declaration.attributes ?? []) as Array<Node>;
  if (attributes.length === 0) {
    return "";
  }
  const pairs = attributes.map(
    (attribute) =>
      `${JSON.stringify(nameOf(attribute.key as Node))}: ${JSON.stringify((attribute.value as Node).value)}`,
  );
  return ` with { ${pairs.join(", ")} }`;
}

function specifierKind(specifier: Node): Imported["kind"] {
  if (specifier.type === "ImportDefaultSpecifier") {
    return "default";
  }
  return specifier.type === "ImportNamespaceSpecifier" ? "namespace" : "named";
}

function declareImports(declaration: Node, scope: Scope, islands: Set<string>) {
  if (declaration.importKind === "type") {
    return;
  }
  const source = (declaration.source as Node).value as string;
  const attributes = importAttributes(declaration);
  for (const specifier of declaration.specifiers as Array<Node>) {
    if (specifier.importKind === "type") {
      continue;
    }
    const local = (specifier.local as Node).name as string;
    const kind = specifierKind(specifier);
    const imported =
      kind === "named" ? nameOf(specifier.imported as Node) : kind;
    if (source === "svelte-islands" && imported === "Island") {
      islands.add(local);
    }
    scope.declare(local, {
      kind: "import",
      imported: { source, kind, imported, attributes },
    });
  }
}

function isLive(node: Node | null | undefined): boolean {
  if (node == null) {
    return false;
  }
  if (
    isFunction(node) ||
    (node.type === "Property" && (node.kind !== "init" || node.method === true))
  ) {
    return true;
  }
  if (node.type === "CallExpression") {
    const callee = node.callee as Node;
    const name =
      callee.type === "MemberExpression"
        ? (callee.object as Node).name
        : callee.name;
    if (typeof name === "string" && RUNES.has(name)) {
      return true;
    }
  }
  return children(node).some((child) => isLive(child));
}

function declareStatement(statement: Node, scope: Scope, islands: Set<string>) {
  const declared =
    statement.type === "ExportNamedDeclaration" && isNode(statement.declaration)
      ? statement.declaration
      : statement;
  switch (declared.type) {
    case "ImportDeclaration": {
      declareImports(declared, scope, islands);
      break;
    }
    case "VariableDeclaration": {
      for (const declarator of declared.declarations as Array<Node>) {
        const isMutable =
          declared.kind !== "const" || isLive(declarator.init as Node | null);
        for (const name of namesOf(declarator.id as Node)) {
          scope.declare(name, { kind: "local", isMutable });
        }
      }
      break;
    }
    case "FunctionDeclaration":
    case "ClassDeclaration":
    case "TSEnumDeclaration": {
      if (isNode(declared.id)) {
        scope.declare(declared.id.name as string, {
          kind: "local",
          isMutable: true,
        });
      }
      break;
    }
  }
}

function scriptScope(scripts: Array<AST.Script | null>) {
  const scope = new Scope(null);
  const islands = new Set<string>();
  for (const script of scripts) {
    const statements = nodesOf(script?.content.body ?? []);
    for (const statement of statements) {
      declareStatement(statement, scope, islands);
    }
  }
  return { scope, islands };
}

function importLine(
  name: string,
  { source, kind, imported, attributes }: Imported,
) {
  const from = JSON.stringify(source);
  if (kind === "default") {
    return `import ${name} from ${from}${attributes};`;
  }
  if (kind === "namespace") {
    return `import * as ${name} from ${from}${attributes};`;
  }
  const specifier =
    imported === name
      ? name
      : `${/^[\p{ID_Start}$_][\p{ID_Continue}$\u{200C}\u{200D}]*$/u.test(imported) ? imported : JSON.stringify(imported)} as ${name}`;
  return `import { ${specifier} } from ${from}${attributes};`;
}

type Analysis = {
  captures: Map<string, Declaration & { isWritten: boolean }>;
  imports: Map<string, Imported>;
  globals: Set<string>;
  copies: Array<AST.SnippetBlock>;
  references: Array<Reference>;
  problems: Array<string>;
};

function record(
  reference: Reference,
  inner: ReadonlySet<Scope>,
  at: Scope,
  result: Analysis,
): NonNullable<Declaration["snippet"]> | null {
  const { declaration, name } = reference;
  if (declaration == null) {
    result.globals.add(name);
    return null;
  }
  if (inner.has(declaration.scope)) {
    return null;
  }
  if (declaration.kind !== "store" && at.lookup(name) !== declaration) {
    result.problems.push(`"${name}" means something else where the island is`);
    return null;
  }
  if (declaration.kind === "snippet" && declaration.snippet != null) {
    return declaration.snippet;
  }
  if (declaration.kind === "import" && declaration.imported != null) {
    result.imports.set(name, declaration.imported);
    return null;
  }
  if (reference.role === "debug") {
    result.problems.push(`it uses {@debug ${name}}`);
    return null;
  }
  const known = result.captures.get(name);
  if (known != null && known.scope !== declaration.scope) {
    result.problems.push(`"${name}" means two different things`);
    return null;
  }
  result.captures.set(name, {
    ...declaration,
    isWritten: (known?.isWritten ?? false) || reference.isWrite,
  });
  result.references.push(reference);
  return null;
}

function analyze(
  snippet: AST.SnippetBlock,
  declared: Scope,
  at: Scope,
  code: string,
  compounds: ReadonlyArray<Compound>,
): Analysis {
  const result: Analysis = {
    captures: new Map(),
    imports: new Map(),
    globals: new Set(),
    copies: [],
    references: [],
    problems: [],
  };
  const seen = new Set<AST.SnippetBlock>();
  const visit = (node: AST.SnippetBlock, scope: Scope, isCopy: boolean) => {
    if (seen.has(node)) {
      return;
    }
    seen.add(node);
    if (isCopy) {
      result.copies.push(node);
    }
    const styled = styledElement(node.body, compounds);
    if (styled != null) {
      result.problems.push(
        `its ${styled} matches a selector in the page's scoped styles; move the markup into a component, or make the selector :global`,
      );
    }
    const walker = new Walker();
    walker.snippet(node, scope, code);
    result.problems.push(...walker.problems);
    for (const reference of walker.references) {
      const next = record(reference, walker.inner, at, result);
      if (next != null) {
        visit(next.node, next.scope, true);
      }
    }
  };
  visit(snippet, declared, false);
  return result;
}

const CHANGING_GLOBALS = new Set([
  "Date",
  "Math",
  "crypto",
  "performance",
  "window",
  "document",
  "navigator",
  "localStorage",
  "sessionStorage",
  "location",
  ...RUNES,
]);

export const LIVE_NODES: Record<string, string> = {
  OnDirective: "an on: directive",
  BindDirective: "a binding",
  UseDirective: "an action",
  AttachTag: "an attachment",
  TransitionDirective: "a transition",
  AnimateDirective: "an animation",
  LetDirective: "let:",
  AwaitBlock: "{#await}",
  DebugTag: "{@debug}",
  SvelteComponent: "<svelte:component>",
  SvelteSelf: "<svelte:self>",
  SlotElement: "<slot>",
  SvelteBoundary: "<svelte:boundary>",
  SvelteHead: "<svelte:head>",
  TitleElement: "<title>",
  SvelteWindow: "<svelte:window>",
  SvelteDocument: "<svelte:document>",
  SvelteBody: "<svelte:body>",
  SvelteFragment: "<svelte:fragment>",
};

export const LIVE_SOURCE =
  /^(?:\$app\/|svelte(?:-islands)?(?:\/|$))|\.svelte(?:\.[jt]s)?$/u;

function liveMarkup(node: Node, statics: ReadonlySet<string>): string | null {
  const known = LIVE_NODES[node.type];
  if (known != null) {
    return `it uses ${known}`;
  }
  if (isComponent(node) && !statics.has(node.name)) {
    return `it renders <${node.name}>`;
  }
  if (node.type === "SvelteElement" && (node.tag as Node).type !== "Literal") {
    return "it uses <svelte:element> with a this that can change";
  }
  if (node.type === "Attribute" && /^on/iu.test(node.name as string)) {
    return `it has an ${node.name as string} handler`;
  }
  for (const child of children(node)) {
    const found = liveMarkup(child, statics);
    if (found != null) {
      return found;
    }
  }
  return null;
}

function whyLive(
  snippet: AST.SnippetBlock,
  analysis: Analysis,
  statics: ReadonlySet<string>,
) {
  for (const capture of analysis.captures.values()) {
    if (capture.kind !== "local" || capture.isMutable !== false) {
      return `it reads ${capture.name}, which can change`;
    }
  }
  for (const [local, imported] of analysis.imports) {
    if (!statics.has(local) && LIVE_SOURCE.test(imported.source)) {
      return `it uses ${local} from ${imported.source}`;
    }
  }
  for (const name of analysis.globals) {
    if (CHANGING_GLOBALS.has(name)) {
      return `it reads ${name}`;
    }
  }
  for (const body of [snippet, ...analysis.copies]) {
    const found = liveMarkup(asNode(body.body), statics);
    if (found != null) {
      return found;
    }
  }
  return null;
}

function isInferable(island: AST.Component) {
  return island.attributes.every((attribute) => {
    if (attribute.type !== "Attribute") {
      return attribute.type !== "SpreadAttribute";
    }
    if (attribute.name === "hydrate") {
      return false;
    }
    return (
      attribute.name !== "render" ||
      (Array.isArray(attribute.value) &&
        attribute.value.length === 1 &&
        attribute.value[0]?.type === "Text" &&
        (attribute.value[0].data === "server" ||
          attribute.value[0].data === "streamed"))
    );
  });
}

function isFreshIsland(island: AST.Component) {
  return island.attributes.some(
    (attribute) =>
      attribute.type === "Attribute" &&
      attribute.name === "render" &&
      Array.isArray(attribute.value) &&
      attribute.value.length === 1 &&
      attribute.value[0]?.type === "Text" &&
      attribute.value[0].data === "fresh",
  );
}

function shorthandText(
  role: "shorthand-attribute" | "shorthand-directive" | "shorthand-style",
  name: string,
  member: string,
  original: string,
) {
  switch (role) {
    case "shorthand-attribute": {
      return `${name}={${member}}`;
    }
    case "shorthand-directive": {
      return `${original}={${member}}`;
    }
    case "shorthand-style": {
      return `style:${name}={${member}}`;
    }
  }
}

function renameClosingTag(
  text: MagicString,
  owner: Node,
  name: string,
  member: string,
  code: string,
) {
  const closing = `</${owner.name as string}>`;
  const at = owner.end - closing.length;
  if (code.slice(at, owner.end) === closing) {
    text.overwrite(at + 2, at + 2 + name.length, member);
  }
}

function rewrite(
  text: MagicString,
  reference: Reference,
  scope: string,
  code: string,
) {
  const member = `${scope}.${reference.name}`;
  const { owner, role } = reference;
  switch (role) {
    case "debug": {
      return;
    }
    case "shorthand-property": {
      text.overwrite(
        reference.start,
        reference.end,
        `${reference.name}: ${member}`,
      );
      return;
    }
    case "shorthand-attribute":
    case "shorthand-directive":
    case "shorthand-style": {
      if (owner != null) {
        text.overwrite(
          owner.start,
          owner.end,
          shorthandText(
            role,
            reference.name,
            member,
            code.slice(owner.start, owner.end),
          ),
        );
      }
      return;
    }
    default: {
      text.overwrite(reference.start, reference.end, member);
      if (role === "component" && owner != null) {
        renameClosingTag(text, owner, reference.name, member, code);
      }
    }
  }
}

function scopeObject(
  captures: Analysis["captures"],
  value: string,
  instance: string | null,
  script: string | null,
) {
  const members: Array<string> = [];
  for (const [name, capture] of captures) {
    members.push(`get ${name}() { return ${name}; }`);
    if (instance == null && capture.isWritten) {
      members.push(`set ${name}(${value}) { ${name} = ${value}; }`);
    }
  }
  if (instance != null) {
    const own = captures
      .values()
      .filter((capture) => capture.kind === "template")
      .map((capture) => capture.name)
      .toArray();
    const live =
      script == null
        ? []
        : captures
            .values()
            .filter((capture) => capture.kind === "local")
            .map((capture) => capture.name)
            .toArray();
    members.push(
      `[Symbol.for(${JSON.stringify(SCOPE_KEY)})]: { instance: ${instance}, own: ${JSON.stringify(own)}, script: ${JSON.stringify(live.length === 0 ? null : script)}, live: ${JSON.stringify(live)} }`,
    );
  }
  return `{ ${members.join(", ")} }`;
}

function headerEnd(snippet: AST.SnippetBlock, code: string) {
  const parameter = snippet.parameters.at(-1);
  const last = parameter == null ? undefined : asNode(parameter);
  const from = last?.end ?? code.indexOf("(", asNode(snippet.expression).end);
  return code.indexOf("}", code.indexOf(")", from)) + 1;
}

function locateSnippet(island: AST.Component, at: Scope) {
  const inline = island.fragment.nodes.find(
    (node): node is AST.SnippetBlock =>
      node.type === "SnippetBlock" && node.expression.name === "children",
  );
  if (inline != null) {
    const holder = new Scope(at);
    for (const node of island.fragment.nodes) {
      if (node.type === "SnippetBlock") {
        holder.declare(node.expression.name, {
          kind: "snippet",
          snippet: { node, scope: holder },
        });
      }
    }
    return { snippet: inline, declared: holder, owner: inline, isInline: true };
  }
  const attribute = island.attributes.find(
    (item): item is AST.Attribute =>
      item.type === "Attribute" && item.name === "children",
  );
  if (attribute == null) {
    return null;
  }
  const { value } = attribute;
  if (
    value === true ||
    Array.isArray(value) ||
    value.expression.type !== "Identifier"
  ) {
    return null;
  }
  const declaration = at.lookup(value.expression.name);
  if (declaration?.kind !== "snippet" || declaration.snippet == null) {
    return null;
  }
  return {
    snippet: declaration.snippet.node,
    declared: declaration.snippet.scope,
    owner: attribute,
    isInline: false,
  };
}

function islandSource(
  snippet: AST.SnippetBlock,
  analysis: Analysis,
  text: MagicString,
  code: string,
  names: { scope: string; value: string },
  isTypeScript: boolean,
) {
  const end = headerEnd(snippet, code);
  const close = code.lastIndexOf("{/snippet", snippet.end - 1);
  const parameters = nodesOf(snippet.parameters);
  const first = parameters[0];
  const last = parameters.at(-1);
  const params =
    first != null && last != null
      ? `${text.slice(first.start, last.end)}, ${names.scope}`
      : `_${names.value}, ${names.scope}`;
  const copies = analysis.copies
    .map((copy) => text.slice(copy.start, copy.end))
    .join("");
  const imports = [...analysis.imports]
    .map(([local, imported]) => importLine(local, imported))
    .join("\n  ");
  return `<script module${isTypeScript ? ' lang="ts"' : ""}>
  ${imports}
  export { body };
  export const url = import.meta.url;
</script>

{#snippet body(${params})}${copies}${text.slice(end, close)}{/snippet}
`;
}

function isWalkable(node: Node) {
  return (
    node.type === "Fragment" ||
    ELEMENT_LIKE.has(node.type) ||
    BLOCKS.has(node.type)
  );
}

function templateScope(
  parent: Scope,
  patterns: ReadonlyArray<Node | null | undefined>,
) {
  const inner = new Scope(parent);
  for (const pattern of patterns) {
    declarePattern(pattern, inner);
  }
  return inner;
}

function descend(node: Node, scope: Scope): Array<[Node, Scope]> {
  switch (node.type) {
    case "Fragment": {
      const inner = new Scope(scope);
      const nodes = node.nodes as Array<Node>;
      declareFragment(nodes, inner);
      return nodes.map((child) => [child, inner]);
    }
    case "EachBlock": {
      const inner = templateScope(scope, [node.context as Node | null]);
      if (typeof node.index === "string") {
        inner.declare(node.index, { kind: "template" });
      }
      const next: Array<[Node, Scope]> = [[node.body as Node, inner]];
      if (node.fallback != null) {
        next.push([node.fallback as Node, scope]);
      }
      return next;
    }
    case "AwaitBlock": {
      const branches = [
        [node.pending, null],
        [node.then, node.value],
        [node.catch, node.error],
      ] as Array<[Node | null, Node | null]>;
      return branches
        .filter((branch): branch is [Node, Node | null] => branch[0] != null)
        .map(([fragment, pattern]) => [
          fragment,
          templateScope(scope, [pattern]),
        ]);
    }
    case "SnippetBlock": {
      return [
        [
          node.body as Node,
          templateScope(scope, node.parameters as Array<Node>),
        ],
      ];
    }
    default: {
      return children(node)
        .filter((child) => isWalkable(child))
        .map((child) => [child, scope]);
    }
  }
}

export type Extracted = {
  code: string;
  map: ReturnType<MagicString["generateMap"]>;
  modules: Array<{ id: string; file: string; source: string }>;
  script: { id: string; file: string; source: string } | null;
  scriptSkipped: string | null;
  warnings: Array<string>;
  inferred: Array<string>;
};

/**
 * Moves each island's snippet into its own module for the browser build, or
 * marks each island for the server build so shell pages can boot it.
 *
 * @param input The component and the build it's for.
 * @param input.code The component's source.
 * @param input.filename The component's path, used for the island modules' paths.
 * @param input.root The parse of `code`, when the caller already has one.
 * @param input.name The component's path relative to the project, used for stable ids.
 * @param input.target Which build this is for.
 * @returns The rewritten component and its island modules, or `null` if it has no islands.
 */
export function extract({
  code,
  filename,
  root = parseSvelte(code, filename),
  name,
  target,
  isDev = false,
  isShellPage = false,
  statics = new Set(),
  allowed = [],
}: {
  code: string;
  filename: string;
  root?: AST.Root;
  name: string;
  target: "client" | "server";
  isDev?: boolean;
  isShellPage?: boolean;
  statics?: ReadonlySet<string>;
  allowed?: ReadonlyArray<string>;
}): Extracted | null {
  if (!code.includes("svelte-islands")) {
    return null;
  }
  const { scope: top, islands } = scriptScope([root.module, root.instance]);
  if (islands.size === 0) {
    return null;
  }
  const scriptBlocker = isShellPage
    ? scriptProblem(root, allowed)
    : "not a shell page";
  const scriptId = scriptBlocker == null ? hash(`${name}:script`, 12) : null;
  const live = new Map<string, boolean>();
  const freshBodies: Array<[id: string, file: string]> = [];
  const isServer = target === "server";
  const compounds = scopedCompounds(root.css);
  const isTypeScript = hasTypeScript(root);
  const page = new MagicString(code);
  const moduleText = new MagicString(code);
  const scopeName = fresh("scope", code);
  const valueName = fresh("value", code);
  const instanceName =
    isServer && root.instance != null ? fresh("instance", code) : null;
  const instancedIslands = new Set<string>();
  const modules: Extracted["modules"] = [];
  const warnings: Array<string> = [];
  const inferred: Array<string> = [];
  const rewritten = new Set<number>();
  const removed: Array<[number, number]> = [];
  const moved = new Map<string, Imported>();
  const prunable = new Set<AST.SnippetBlock>();

  const visitIsland = (island: AST.Component, at: Scope) => {
    const located = locateSnippet(island, at);
    const line = code.slice(0, island.start).split("\n").length;
    if (located == null) {
      warnings.push(
        coded(
          "islands_island_kept",
          `${name}:${line}: the island stays in the page, because its children aren't a snippet the plugin can find`,
        ),
      );
      return false;
    }
    const analysis = analyze(
      located.snippet,
      located.declared,
      at,
      code,
      compounds,
    );
    if (analysis.problems.length > 0) {
      warnings.push(
        coded(
          "islands_island_kept",
          `${name}:${line}: the island stays in the page, because ${[...new Set(analysis.problems)].join(", ")}`,
        ),
      );
      return false;
    }
    const id = hash(`${name}:${modules.length}`, 12);
    const scope =
      analysis.captures.size === 0
        ? ""
        : ` scope={${scopeObject(analysis.captures, valueName, instanceName, scriptId)}}`;
    for (const capture of analysis.captures.values()) {
      if (capture.kind === "local") {
        live.set(
          capture.name,
          (live.get(capture.name) ?? false) || capture.isWritten,
        );
      }
    }
    if (instanceName != null && analysis.captures.size > 0) {
      instancedIslands.add(id);
    }
    const nameEnd = island.start + 1 + island.name.length;
    if (
      markInferred(
        page,
        island,
        located.snippet,
        analysis,
        statics,
        isDev,
        nameEnd,
      )
    ) {
      inferred.push(`${name}:${line}`);
    }
    if (isServer && !isFreshIsland(island)) {
      page.appendLeft(nameEnd, ` module="${id}"${scope}`);
      modules.push({ id, file: "", source: "" });
      return true;
    }
    rewriteReferences(
      analysis.references,
      rewritten,
      moduleText,
      code,
      scopeName,
    );
    const source = islandSource(
      located.snippet,
      analysis,
      moduleText,
      code,
      { scope: scopeName, value: valueName },
      isTypeScript,
    );
    const slash = filename.lastIndexOf("/") + 1;
    const file = `${filename.slice(0, slash)}__island-${hash(source, 10)}-${filename.slice(slash)}`;
    modules.push({ id, file, source });
    if (isServer) {
      freshBodies.push([id, file]);
      page.appendLeft(nameEnd, ` module="${id}"${scope}`);
      return true;
    }
    for (const copy of analysis.copies) {
      prunable.add(copy);
    }
    for (const [local, imported] of analysis.imports) {
      moved.set(local, imported);
    }
    page.remove(located.owner.start, located.owner.end);
    removed.push([located.owner.start, located.owner.end]);
    if (!located.isInline) {
      prunable.add(located.snippet);
    }
    page.appendLeft(
      nameEnd,
      ` code={() => import(${JSON.stringify(file)})} module="${id}"${scope}`,
    );
    return true;
  };

  const walk = (node: Node, scope: Scope): void => {
    if (
      isComponent(node) &&
      islands.has(node.name) &&
      visitIsland(node, scope)
    ) {
      return;
    }
    for (const [child, inner] of descend(node, scope)) {
      walk(child, inner);
    }
  };

  walk(asNode(root.fragment), top);
  if (modules.length === 0) {
    return warnings.length > 0
      ? {
          code,
          map: page.generateMap({ hires: true }),
          modules,
          script: null,
          scriptSkipped: null,
          warnings,
          inferred,
        }
      : null;
  }
  const hasLive = live.size > 0;
  const script = scriptOutput(code, filename, root, scriptId, live, isServer);
  const scriptSkipped =
    isShellPage && hasLive && scriptBlocker != null ? scriptBlocker : null;
  if (!isServer) {
    pruneSnippets(prunable, root, page, removed);
    pruneImports(moved, root, code, page, removed);
  }
  if (instancedIslands.size > 0 && root.instance != null) {
    page.appendLeft(
      asNode(root.instance.content).end,
      `\nconst ${instanceName} = {};\n`,
    );
  }
  if (freshBodies.length > 0) {
    registerFreshBodies(page, code, root, freshBodies, isTypeScript);
  }
  return {
    code: page.toString(),
    map: page.generateMap({ hires: true, source: filename }),
    modules,
    script,
    scriptSkipped,
    warnings,
    inferred,
  };
}

function markInferred(
  page: MagicString,
  island: AST.Component,
  snippet: AST.SnippetBlock,
  analysis: Analysis,
  statics: ReadonlySet<string>,
  isDev: boolean,
  nameEnd: number,
) {
  if (!isInferable(island)) {
    return false;
  }
  const why = whyLive(snippet, analysis, statics);
  if (why == null) {
    page.appendLeft(nameEnd, ` hydrate="never"`);
  }
  if (isDev) {
    page.appendLeft(nameEnd, ` why={${JSON.stringify(why ?? "inferred")}}`);
  }
  return why == null;
}

function hasTypeScript(root: AST.Root) {
  return [root.instance, root.module].some((script) =>
    script?.attributes.some(
      (attribute) =>
        attribute.name === "lang" &&
        Array.isArray(attribute.value) &&
        attribute.value.some(
          (part) => part.type === "Text" && part.data === "ts",
        ),
    ),
  );
}

function rewriteReferences(
  references: ReadonlyArray<Reference>,
  rewritten: Set<number>,
  moduleText: MagicString,
  code: string,
  scopeName: string,
) {
  for (const reference of references) {
    if (rewritten.has(reference.start)) {
      continue;
    }
    rewritten.add(reference.start);
    rewrite(moduleText, reference, scopeName, code);
  }
}

function registerFreshBodies(
  page: MagicString,
  code: string,
  root: AST.Root,
  freshBodies: ReadonlyArray<[id: string, file: string]>,
  isTypeScript: boolean,
) {
  const register = fresh("registerFresh", code);
  const entries = freshBodies
    .map(
      ([id, file]) =>
        `${JSON.stringify(id)}: () => import(${JSON.stringify(file)})`,
    )
    .join(", ");
  const lines = `\nimport { registerFresh as ${register} } from "svelte-islands/server";\n${register}({ ${entries} });\n`;
  if (root.module == null) {
    page.prepend(
      `<script module${isTypeScript ? ' lang="ts"' : ""}>${lines}</script>\n\n`,
    );
  } else {
    page.appendLeft(asNode(root.module.content).end, lines);
  }
}

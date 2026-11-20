import type { AST } from "svelte/compiler";
import MagicString from "magic-string";
import { parse } from "svelte/compiler";
import type { Node } from "./extract.js";
import {
  asNode,
  children,
  fresh,
  isComponent,
  isNode,
  LIVE_NODES,
  LIVE_SOURCE,
  nodesOf,
  STYLESHEET,
} from "./extract.js";

export type StaticFacts = { components: Map<string, string> };

export type StaticSite = { source: string; key: string };

const TYPE_ONLY = new Set([
  "TSTypeAliasDeclaration",
  "TSInterfaceDeclaration",
  "TSDeclareFunction",
  "TSEnumDeclaration",
  "TSModuleDeclaration",
]);

const BLOCKING = new Set([
  ...Object.keys(LIVE_NODES),
  "HtmlTag",
  "SvelteHead",
  "SvelteOptions",
]);

function parsed(code: string, filename: string) {
  try {
    return parse(code, { modern: true, filename });
  } catch {
    return null;
  }
}

function isReactive(node: Node): boolean {
  if (node.type === "Identifier" && (node.name as string).startsWith("$")) {
    return true;
  }
  if (node.type === "AwaitExpression" || node.type === "ClassBody") {
    return true;
  }
  return children(node).some((child) => isReactive(child));
}

function isPropsCall(node: Node | null | undefined) {
  return (
    node?.type === "CallExpression" &&
    (node.callee as Node).type === "Identifier" &&
    (node.callee as Node).name === "$props" &&
    (node.arguments as Array<Node>).length === 0
  );
}

function isStaticImport(
  declaration: Node,
  components: Map<string, string>,
): boolean {
  if (declaration.importKind === "type") {
    return true;
  }
  const source = (declaration.source as Node).value as string;
  const specifiers = (declaration.specifiers as Array<Node>).filter(
    (specifier) => specifier.importKind !== "type",
  );
  if ((declaration.specifiers as Array<Node>).length === 0) {
    return STYLESHEET.test(source);
  }
  if (specifiers.length === 0) {
    return true;
  }
  if (source.endsWith(".svelte")) {
    for (const specifier of specifiers) {
      if (specifier.type !== "ImportDefaultSpecifier") {
        return false;
      }
      components.set((specifier.local as Node).name as string, source);
    }
    return true;
  }
  return !LIVE_SOURCE.test(source);
}

function isStaticStatement(
  statement: Node,
  isModule: boolean,
  components: Map<string, string>,
): boolean {
  if (TYPE_ONLY.has(statement.type)) {
    return true;
  }
  switch (statement.type) {
    case "ImportDeclaration": {
      return isStaticImport(statement, components);
    }
    case "ExportNamedDeclaration": {
      return (
        isModule &&
        (statement.exportKind === "type" ||
          (isNode(statement.declaration) &&
            TYPE_ONLY.has(statement.declaration.type)))
      );
    }
    case "VariableDeclaration": {
      return (
        statement.kind === "const" &&
        (statement.declarations as Array<Node>).every((declarator) => {
          const init = declarator.init as Node | null;
          const id = declarator.id as Node;
          if (isPropsCall(init)) {
            return !isModule && !isReactive(id);
          }
          return init != null && !isReactive(init) && !isReactive(id);
        })
      );
    }
    case "FunctionDeclaration": {
      return !isReactive(statement) && statement.async !== true;
    }
    default: {
      return false;
    }
  }
}

function snippetNames(node: Node, into: Set<string>) {
  if (node.type === "SnippetBlock") {
    into.add((node.expression as Node).name as string);
  }
  for (const child of children(node)) {
    snippetNames(child, into);
  }
  return into;
}

function renderCallee(node: Node) {
  const expression = node.expression as Node;
  const call =
    expression.type === "ChainExpression"
      ? (expression.expression as Node)
      : expression;
  const callee = call.callee as Node | undefined;
  return callee?.type === "Identifier" ? (callee.name as string) : null;
}

function isBlank(fragment: AST.Fragment) {
  return fragment.nodes.every(
    (child) => child.type === "Text" && child.data.trim() === "",
  );
}

function isStaticMarkup(
  node: Node,
  components: ReadonlyMap<string, string>,
  snippets: ReadonlySet<string>,
  rendered: Set<string>,
): boolean {
  if (BLOCKING.has(node.type)) {
    return false;
  }
  if (node.type === "RenderTag") {
    const callee = renderCallee(node);
    if (callee == null || !snippets.has(callee)) {
      return false;
    }
  }
  if (node.type === "Attribute" && /^on/iu.test(node.name as string)) {
    return false;
  }
  if (
    (node.type === "RegularElement" || node.type === "SvelteElement") &&
    (node.attributes as Array<Node>).some(
      (attribute) => attribute.type === "SpreadAttribute",
    )
  ) {
    return false;
  }
  if (node.type === "Identifier" && (node.name as string).startsWith("$")) {
    return false;
  }
  if (isComponent(node)) {
    if (
      !components.has(node.name) ||
      !isBlank(node.fragment) ||
      node.attributes.some(
        (attribute) =>
          attribute.type !== "Attribute" &&
          attribute.type !== "SpreadAttribute",
      )
    ) {
      return false;
    }
    rendered.add(node.name);
  }
  return children(node).every((child) =>
    isStaticMarkup(child, components, snippets, rendered),
  );
}

/**
 * Reads what a component needs to be static: a template that can't change, a
 * script that declares only `$props()`, constants, pure functions, and imports
 * of static modules. Returns the components it renders, which must be static
 * too, or null when the component can change.
 */
export function staticFacts(
  code: string,
  filename: string,
): StaticFacts | null {
  const root = parsed(code, filename);
  if (root == null || root.options != null) {
    return null;
  }
  const components = new Map<string, string>();
  for (const [script, isModule] of [
    [root.module, true],
    [root.instance, false],
  ] as const) {
    const statements = nodesOf(script?.content.body ?? []);
    for (const statement of statements) {
      if (!isStaticStatement(statement, isModule, components)) {
        return null;
      }
    }
  }
  const fragment = asNode(root.fragment);
  const rendered = new Set<string>();
  if (
    !isStaticMarkup(
      fragment,
      components,
      snippetNames(fragment, new Set()),
      rendered,
    )
  ) {
    return null;
  }
  const used = new Map<string, string>();
  for (const name of rendered) {
    used.set(name, components.get(name) ?? "");
  }
  return { components: used };
}

function importDeclarations(root: AST.Root | null) {
  const found: Array<Node> = [];
  for (const script of [root?.module, root?.instance]) {
    const statements = nodesOf(script?.content.body ?? []);
    for (const statement of statements) {
      if (statement.type === "ImportDeclaration") {
        found.push(statement);
      }
    }
  }
  return found;
}

function collectComponentImport(statement: Node, found: Map<string, string>) {
  if (statement.importKind === "type") {
    return;
  }
  const source = (statement.source as Node).value as string;
  if (!source.endsWith(".svelte")) {
    return;
  }
  for (const specifier of statement.specifiers as Array<Node>) {
    if (
      specifier.type === "ImportDefaultSpecifier" &&
      specifier.importKind !== "type"
    ) {
      found.set((specifier.local as Node).name as string, source);
    }
  }
}

/**
 * Lists the components a file imports by default from `.svelte` files, so the
 * plugin can decide which of them are static before it rewrites the file.
 */
export function componentImports(code: string, filename: string) {
  const found = new Map<string, string>();
  if (!/\.svelte["']/u.test(code)) {
    return found;
  }
  const statements = importDeclarations(parsed(code, filename));
  for (const statement of statements) {
    collectComponentImport(statement, found);
  }
  return found;
}

function islandNames(root: AST.Root) {
  const found = new Set<string>();
  for (const statement of importDeclarations(root)) {
    if ((statement.source as Node).value !== "svelte-islands") {
      continue;
    }
    for (const specifier of statement.specifiers as Array<Node>) {
      const imported = specifier.imported as Node | undefined;
      if (imported?.name === "Island" || imported?.value === "Island") {
        found.add((specifier.local as Node).name as string);
      }
    }
  }
  return found;
}

function sourceOf(expression: object, code: string) {
  const { start, end } = asNode(expression);
  return `(${code.slice(start, end)})`;
}

function propText(attribute: AST.Attribute, code: string) {
  const { value } = attribute;
  if (value === true) {
    return "true";
  }
  if (!Array.isArray(value)) {
    return sourceOf(value.expression, code);
  }
  if (value.length === 1 && value[0]?.type === "ExpressionTag") {
    return sourceOf(value[0].expression, code);
  }
  return value
    .map((part) =>
      part.type === "Text"
        ? JSON.stringify(part.data)
        : `String(${sourceOf(part.expression, code)} ?? "")`,
    )
    .join(" + ");
}

function propsOf(node: AST.Component, code: string) {
  const entries: Array<string> = [];
  for (const attribute of node.attributes) {
    if (attribute.type === "SpreadAttribute") {
      entries.push(`...${sourceOf(attribute.expression, code)}`);
    } else if (attribute.type === "Attribute") {
      entries.push(
        `${JSON.stringify(attribute.name)}: ${propText(attribute, code)}`,
      );
    } else {
      return null;
    }
  }
  return entries.join(", ");
}

function references(root: AST.Root, name: string, skipped: ReadonlySet<Node>) {
  let count = 0;
  const visit = (node: Node, isSpecifier: boolean) => {
    if (skipped.has(node)) {
      return;
    }
    if (
      !isSpecifier &&
      ((node.type === "Identifier" && node.name === name) ||
        (isComponent(node) && node.name === name))
    ) {
      count++;
    }
    for (const child of children(node)) {
      visit(
        child,
        node.type === "ImportDefaultSpecifier" ||
          node.type === "ImportSpecifier",
      );
    }
  };
  for (const part of [root.module, root.instance, root.fragment]) {
    if (part != null) {
      visit(asNode(part), false);
    }
  }
  return count;
}

function removeImport(root: AST.Root, name: string, page: MagicString) {
  for (const statement of importDeclarations(root)) {
    const specifiers = statement.specifiers as Array<Node>;
    const own = specifiers.find(
      (specifier) => (specifier.local as Node).name === name,
    );
    if (own == null) {
      continue;
    }
    if (specifiers.length === 1) {
      page.remove(statement.start, statement.end);
    } else {
      const next = specifiers[specifiers.indexOf(own) + 1];
      page.remove(own.start, next == null ? own.end : next.start);
    }
    return;
  }
}

/**
 * Renders each use of a static component through the static host, so the page
 * adopts its server HTML instead of hydrating it. In the browser, the
 * component's code moves to its own chunk.
 */
export function adoptStatics(
  code: string,
  filename: string,
  target: "client" | "server",
  statics: ReadonlyMap<string, StaticSite>,
  host: string,
): { code: string; map: ReturnType<MagicString["generateMap"]> } | null {
  if (statics.size === 0) {
    return null;
  }
  const root = parsed(code, filename);
  if (root == null) {
    return null;
  }
  const islands = islandNames(root);
  const page = new MagicString(code);
  const hostName = fresh("IslandsStatic", code);
  const preloadName = fresh("islandsPreload", code);
  const adopted = new Set<Node>();
  const used = new Map<string, StaticSite>();
  const visit = (node: Node) => {
    if (isComponent(node)) {
      if (islands.has(node.name)) {
        return;
      }
      const site = statics.get(node.name);
      const props = site == null ? null : propsOf(node, code);
      if (site != null && props != null && isBlank(node.fragment)) {
        const source =
          target === "server"
            ? `component={${node.name}}`
            : `load={() => import(${JSON.stringify(site.source)})}`;
        page.overwrite(
          node.start,
          node.end,
          `<${hostName} id=${JSON.stringify(site.key)} props={() => ({ ${props} })} ${source} />`,
        );
        adopted.add(node);
        used.set(node.name, site);
        return;
      }
    }
    for (const child of children(node)) {
      visit(child);
    }
  };
  visit(asNode(root.fragment));
  if (adopted.size === 0) {
    return null;
  }
  const lines = [
    `import ${hostName}, { preload as ${preloadName} } from ${JSON.stringify(host)};`,
  ];
  if (target === "client") {
    for (const [name, site] of used) {
      lines.push(
        `${preloadName}(${JSON.stringify(site.key)}, () => import(${JSON.stringify(site.source)}));`,
      );
      if (references(root, name, adopted) === 0) {
        removeImport(root, name, page);
      }
    }
  }
  const added = `\n${lines.join("\n")}\n`;
  if (root.module == null) {
    page.prepend(`<script module>${added}</script>\n\n`);
  } else {
    page.appendLeft(asNode(root.module.content).end, added);
  }
  return {
    code: page.toString(),
    map: page.generateMap({ hires: true, source: filename }),
  };
}

import type MagicString from "magic-string";
import type { AST } from "svelte/compiler";
import type { Node } from "./ast.js";
import { isNode, nodesOf } from "./ast.js";

export type Imported = {
  source: string;
  kind: "default" | "namespace" | "named";
  imported: string;
  attributes: string;
};

const KEYED = new Set(["Property", "MethodDefinition", "PropertyDefinition"]);

const NAMED_DIRECTIVES = new Set([
  "UseDirective",
  "TransitionDirective",
  "AnimateDirective",
]);

function isRemoved(start: number, removed: Array<[number, number]>) {
  return removed.some(([from, to]) => start >= from && start < to);
}

const IMPORT_SPECIFIERS = new Set([
  "ImportSpecifier",
  "ImportDefaultSpecifier",
  "ImportNamespaceSpecifier",
]);

function isPropertyName(parent: Node | null, key: string) {
  if (parent == null) {
    return false;
  }
  if (IMPORT_SPECIFIERS.has(parent.type)) {
    return true;
  }
  if (parent.computed === true) {
    return false;
  }
  return (
    (parent.type === "MemberExpression" && key === "property") ||
    (KEYED.has(parent.type) && key === "key" && parent.shorthand !== true)
  );
}

function namesIn(node: Node, parent: Node | null, key: string) {
  if (node.type === "Identifier") {
    if (isPropertyName(parent, key)) {
      return [];
    }
    const name = node.name as string;
    return name.startsWith("$") ? [name, name.slice(1)] : [name];
  }
  if (node.type === "Component" || NAMED_DIRECTIVES.has(node.type)) {
    return [(node.name as string).split(".", 1)[0] ?? ""];
  }
  if (node.type === "StyleDirective" && node.value === true) {
    return [node.name as string];
  }
  return [];
}

export function usedNames(root: AST.Root, removed: Array<[number, number]>) {
  const used = new Map<string, number>();
  const visit = (node: unknown, parent: Node | null, key: string): void => {
    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item, parent, key);
      }
      return;
    }
    if (!isNode(node) || isRemoved(node.start, removed)) {
      return;
    }
    for (const name of namesIn(node, parent, key)) {
      used.set(name, (used.get(name) ?? 0) + 1);
    }
    if (node.type === "Identifier") {
      return;
    }
    for (const [childKey, value] of Object.entries(node)) {
      if (
        childKey !== "metadata" &&
        childKey !== "loc" &&
        typeof value === "object" &&
        value != null
      ) {
        visit(value, node, childKey);
      }
    }
  };
  visit(root.fragment, null, "");
  visit(root.instance?.content, null, "");
  visit(root.module?.content, null, "");
  return used;
}

export function pruneSnippets(
  shared: Set<AST.SnippetBlock>,
  root: AST.Root,
  page: MagicString,
  removed: Array<[number, number]>,
) {
  const left = new Set(shared);
  let isChanged = left.size > 0;
  while (isChanged) {
    isChanged = false;
    const used = usedNames(root, removed);
    for (const snippet of left) {
      if (isRemoved(snippet.start, removed)) {
        left.delete(snippet);
      } else if ((used.get(snippet.expression.name) ?? 0) <= 1) {
        page.remove(snippet.start, snippet.end);
        removed.push([snippet.start, snippet.end]);
        left.delete(snippet);
        isChanged = true;
      }
    }
  }
}

export function removeLine(node: Node, code: string, page: MagicString) {
  const lineEnd = code.indexOf("\n", node.end);
  const lineStart = code.lastIndexOf("\n", node.start - 1) + 1;
  const isOwnLine =
    lineEnd !== -1 &&
    code.slice(node.end, lineEnd).trim() === "" &&
    code.slice(lineStart, node.start).trim() === "";
  if (isOwnLine) {
    page.remove(lineStart, lineEnd + 1);
  } else {
    page.remove(node.start, node.end);
  }
}

function importClause(kept: Array<Node>, code: string) {
  const textOf = (specifier: Node) =>
    code.slice(specifier.start, specifier.end);
  const parts = kept
    .filter((specifier) => specifier.type !== "ImportSpecifier")
    .map((specifier) => textOf(specifier));
  const named = kept
    .filter((specifier) => specifier.type === "ImportSpecifier")
    .map((specifier) => textOf(specifier));
  if (named.length > 0) {
    parts.push(`{ ${named.join(", ")} }`);
  }
  return parts.join(", ");
}

export function pruneImport(
  statement: Node,
  isKept: (local: string) => boolean,
  code: string,
  page: MagicString,
) {
  const specifiers = statement.specifiers as Array<Node>;
  const kept = specifiers.filter((specifier) =>
    isKept((specifier.local as Node).name as string),
  );
  if (kept.length === specifiers.length) {
    return;
  }
  if (kept.length === 0) {
    removeLine(statement, code, page);
    return;
  }
  page.overwrite(
    statement.start,
    (statement.source as Node).start,
    `import ${importClause(kept, code)} from `,
  );
}

export function pruneImports(
  moved: Map<string, Imported>,
  root: AST.Root,
  code: string,
  page: MagicString,
  removed: Array<[number, number]>,
) {
  if (moved.size === 0) {
    return;
  }
  const used = usedNames(root, removed);
  const isKept = (local: string) =>
    !moved.has(local) || (used.get(local) ?? 0) > 0;
  for (const script of [root.instance, root.module]) {
    const statements = nodesOf(script?.content.body ?? []);
    for (const statement of statements) {
      if (
        statement.type === "ImportDeclaration" &&
        statement.importKind !== "type"
      ) {
        pruneImport(statement, isKept, code, page);
      }
    }
  }
}

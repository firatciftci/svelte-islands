import type { AST } from "svelte/compiler";
import { parse } from "svelte/compiler";

export type Node = { type: string; start: number; end: number } & Record<
  string,
  unknown
>;

const SKIPPED_KEYS = new Set([
  "type",
  "start",
  "end",
  "loc",
  "range",
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments",
  "leadingComments",
  "trailingComments",
  "metadata",
  "decorators",
]);

export function parseSvelte(code: string, filename: string): AST.Root {
  return parse(code, { modern: true, filename });
}

export function parseComponent(code: string, filename: string) {
  try {
    return parseSvelte(code, filename);
  } catch {
    return null;
  }
}

export function asNode(value: object): Node {
  return value as Node;
}

export function nodesOf(values: ReadonlyArray<object>): Array<Node> {
  return values.map((value) => asNode(value));
}

export function isComponent(node: Node): node is Node & AST.Component {
  return node.type === "Component";
}

export function isNode(value: unknown): value is Node {
  return (
    typeof value === "object" &&
    value != null &&
    typeof (value as { type?: unknown }).type === "string"
  );
}

export function children(node: Node): Array<Node> {
  const found: Array<Node> = [];
  for (const [key, value] of Object.entries(node)) {
    if (SKIPPED_KEYS.has(key)) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (isNode(item)) {
          found.push(item);
        }
      }
    } else if (isNode(value)) {
      found.push(value);
    }
  }
  return found;
}

const FUNCTIONS = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

export function isFunction(node: Node) {
  return FUNCTIONS.has(node.type);
}

export function fresh(base: string, code: string) {
  let name = base;
  while (
    new RegExp(
      String.raw`\b${name.replaceAll("$", String.raw`\$`)}\b`,
      "u",
    ).test(code)
  ) {
    name += "_";
  }
  return name;
}

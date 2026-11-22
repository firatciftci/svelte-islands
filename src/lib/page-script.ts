import type { AST } from "svelte/compiler";
import MagicString from "magic-string";
import type { Node } from "./ast.js";
import {
  asNode,
  children,
  fresh,
  isFunction,
  isNode,
  nodesOf,
  parseSvelte,
} from "./ast.js";
import { hash } from "./hash.js";
import { pruneImport, removeLine, usedNames } from "./prune.js";
import { EXPOSE_KEY } from "./wire.js";

const SERVER_ONLY = /(?:^|\/)server(?:\/|$)|\.server(?:\.|$)/u;
const BLOCKED_IMPORTS = new Map([
  [
    "$app/navigation",
    "it imports $app/navigation, which needs SvelteKit's client",
  ],
  ["$app/forms", "it imports $app/forms, which needs SvelteKit's client"],
  ["$app/server", "it imports $app/server, which only runs on the server"],
]);
const BROWSER_SAFE = new Set(["svelte", "svelte-islands"]);
const BROWSER_SAFE_EXACT = new Set([
  "$app/env",
  "$app/environment",
  "$app/state",
]);
const PRIVATE_ENV = /^\$(?:app\/)?env\/(?:.+\/)?private(?:\/|$)/u;
const LOCAL = /^(?:\.{1,2}\/|#|\$lib(?:\/|$))/u;
export const STYLESHEET =
  /\.(?:css|scss|sass|less|styl|stylus|pcss|postcss)(?:\?.*)?$/u;

function hasTopLevelAwait(node: Node): boolean {
  if (
    node.type === "AwaitExpression" ||
    (node.type === "ForOfStatement" && node.await === true)
  ) {
    return true;
  }
  if (
    isFunction(node) ||
    node.type === "ClassDeclaration" ||
    node.type === "ClassExpression"
  ) {
    return false;
  }
  return children(node).some((child) => hasTopLevelAwait(child));
}

function optsOut(root: AST.Root) {
  const statements = nodesOf(root.module?.content.body ?? []);
  for (const statement of statements) {
    if (
      statement.type !== "ExportNamedDeclaration" ||
      !isNode(statement.declaration)
    ) {
      continue;
    }
    const declaration = statement.declaration;
    if (declaration.type !== "VariableDeclaration") {
      continue;
    }
    for (const declarator of declaration.declarations as Array<Node>) {
      const id = declarator.id as Node;
      const init = declarator.init as Node | null;
      if (
        id.type === "Identifier" &&
        id.name === "islandsScript" &&
        init?.type === "Literal" &&
        init.value === false
      ) {
        return true;
      }
    }
  }
  return false;
}

function hasThisBinding(node: Node): boolean {
  if (node.type === "BindDirective" && node.name === "this") {
    return true;
  }
  return children(node).some((child) => hasThisBinding(child));
}

function isAllowed(source: string, allowed: ReadonlyArray<string>) {
  return (
    BROWSER_SAFE_EXACT.has(source) ||
    [...BROWSER_SAFE, ...allowed].some(
      (name) => source === name || source.startsWith(`${name}/`),
    )
  );
}

export function scriptProblem(
  root: AST.Root,
  allowed: ReadonlyArray<string>,
): string | null {
  if (root.instance == null) {
    return "it has no script";
  }
  if (optsOut(root)) {
    return "it sets islandsScript = false";
  }
  if (hasThisBinding(asNode(root.fragment))) {
    return "it uses bind:this, and the page's markup doesn't exist in the browser";
  }
  const used = usedNames(
    { ...root, fragment: { ...root.fragment, nodes: [] } },
    [],
  );
  for (const script of [root.module, root.instance]) {
    const statements = nodesOf(script?.content.body ?? []);
    for (const statement of statements) {
      const problem = importProblem(statement, used, allowed);
      if (problem != null) {
        return problem;
      }
    }
  }
  if (hasTopLevelAwait(asNode(root.instance.content))) {
    return "its script uses await outside a function";
  }
  return null;
}

function importProblem(
  statement: Node,
  used: ReadonlyMap<string, number>,
  allowed: ReadonlyArray<string>,
) {
  if (
    statement.type !== "ImportDeclaration" ||
    statement.importKind === "type"
  ) {
    return null;
  }
  const source = (statement.source as Node).value as string;
  const specifiers = statement.specifiers as Array<Node>;
  const isKept =
    specifiers.length === 0
      ? !STYLESHEET.test(source)
      : specifiers.some(
          (specifier) =>
            (used.get((specifier.local as Node).name as string) ?? 0) > 0,
        );
  if (!isKept) {
    return null;
  }
  const blocked = BLOCKED_IMPORTS.get(source);
  if (blocked != null) {
    return blocked;
  }
  if (PRIVATE_ENV.test(source) || SERVER_ONLY.test(source)) {
    return `it imports ${source}, which only runs on the server`;
  }
  if (LOCAL.test(source) || isAllowed(source, allowed)) {
    return null;
  }
  return `it imports ${source}, which may not run in the browser; list it in islands({ shell: { allow } }) if it does`;
}

function pruneComposedImports(
  parsed: AST.Root,
  composed: string,
  text: MagicString,
) {
  const used = usedNames(parsed, []);
  for (const script of [parsed.module, parsed.instance]) {
    const statements = nodesOf(script?.content.body ?? []);
    for (const statement of statements) {
      pruneComposedImport(statement, used, composed, text);
    }
  }
}

function pruneComposedImport(
  statement: Node,
  used: ReadonlyMap<string, number>,
  composed: string,
  text: MagicString,
) {
  if (
    statement.type !== "ImportDeclaration" ||
    statement.importKind === "type"
  ) {
    return;
  }
  const source = statement.source as Node;
  const specifiers = statement.specifiers as Array<Node>;
  if (specifiers.length === 0) {
    if (STYLESHEET.test(source.value as string)) {
      removeLine(statement, composed, text);
    }
    return;
  }
  if (source.value === "$app/state") {
    text.overwrite(
      source.start,
      source.end,
      JSON.stringify("svelte-islands/shell"),
    );
  }
  pruneImport(statement, (local) => (used.get(local) ?? 0) > 0, composed, text);
}

function scriptModule(
  code: string,
  filename: string,
  root: AST.Root,
  id: string,
  live: ReadonlyMap<string, boolean>,
) {
  const instance = root.instance;
  if (instance == null) {
    return null;
  }
  const content = asNode(instance.content);
  const getContext = fresh("getContext", code);
  const getAllContexts = fresh("getAllContexts", code);
  const value = fresh("value", code);
  const members: Array<string> = [];
  for (const [name, isWritten] of live) {
    members.push(`get ${name}() { return ${name}; }`);
    if (isWritten) {
      members.push(`set ${name}(${value}) { ${name} = ${value}; }`);
    }
  }
  const open = code.slice(instance.start, content.start);
  const composed = [
    root.module == null ? "" : code.slice(root.module.start, root.module.end),
    `${open}\nimport { getContext as ${getContext}, getAllContexts as ${getAllContexts} } from "svelte";${code.slice(content.start, content.end)}\n${getContext}(Symbol.for(${JSON.stringify(EXPOSE_KEY)}))?.({ ${members.join(", ")} }, ${getAllContexts}());\n</script>\n`,
  ].join("\n");
  const parsed = parseSvelte(composed, filename);
  const text = new MagicString(composed);
  pruneComposedImports(parsed, composed, text);
  const source = text.toString();
  const slash = filename.lastIndexOf("/") + 1;
  const file = `${filename.slice(0, slash)}__script-${hash(source, 10)}-${filename.slice(slash)}`;
  return { id, file, source };
}

export function scriptOutput(
  code: string,
  filename: string,
  root: AST.Root,
  scriptId: string | null,
  live: ReadonlyMap<string, boolean>,
  isServer: boolean,
) {
  if (scriptId == null || live.size === 0 || root.instance == null) {
    return null;
  }
  return isServer
    ? { id: scriptId, file: "", source: "" }
    : scriptModule(code, filename, root, scriptId, live);
}

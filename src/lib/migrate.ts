import type { Node } from "./extract.js";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { parse } from "svelte/compiler";
import { children, nodesOf } from "./extract.js";
import { vite as addPlugin } from "./init.js";

const USAGE = `Usage: svelte-islands migrate [<directory>]

Moves a svelte-islands 1.x app to 2.0. It removes the handle from
src/hooks.server and the transport from src/hooks, which the Vite plugin
now installs, and moves the store and the settings they took to
src/islands.server and islands() in the Vite config. It also removes the
stylesheet import, which the plugin adds, and moves learn, load,
loadNow, peek, replay, whenWanted, and unroll imports to
svelte-islands/advanced. When a hooks file does something it can't
follow, it keeps your hooks, renames the imports, and sets
islands({ hooks: false }). Run it on a clean working tree, and review
the diff.

Options:
  -h, --help  Prints this text
`;

type Output = { out: (line: string) => void; err: (line: string) => void };

const TERMINAL: Output = {
  out: (line) => {
    process.stdout.write(`${line}\n`);
  },
  err: (line) => {
    process.stderr.write(`${line}\n`);
  },
};

const OPEN = '<script lang="ts">';
const SETTINGS = new Set([
  "memory",
  "rebuild",
  "compress",
  "warnOnCookies",
  "shareStreamed",
  "speculation",
  "viewTransitions",
]);
const APP = new Set(["store", "prepare", "vary"]);
const ADVANCED = new Set([
  "learn",
  "load",
  "loadNow",
  "peek",
  "replay",
  "whenWanted",
  "unroll",
  "Want",
]);
const VITE_CONFIGS = [
  "vite.config.ts",
  "vite.config.js",
  "vite.config.mts",
  "vite.config.mjs",
];

type Program = { body: Array<Node>; offset: number };

function program(code: string): Program | null {
  try {
    const root = parse(`${OPEN}${code}</script>`, { modern: true });
    return root.instance == null
      ? null
      : { body: nodesOf(root.instance.content.body), offset: OPEN.length };
  } catch {
    return null;
  }
}

type Change = { start: number; end: number; text: string };

function applied(code: string, changes: ReadonlyArray<Change>) {
  let result = code;
  for (const change of changes.toSorted((a, b) => b.start - a.start)) {
    result = `${result.slice(0, change.start)}${change.text}${result.slice(change.end)}`;
  }
  return result;
}

function span(node: Node, at: Program) {
  return { start: node.start - at.offset, end: node.end - at.offset };
}

function textOf(node: Node, code: string, at: Program) {
  const { start, end } = span(node, at);
  return code.slice(start, end);
}

function lineSpan(node: Node, code: string, at: Program) {
  const { start, end } = span(node, at);
  const lineStart = code.lastIndexOf("\n", start - 1) + 1;
  const after = code.indexOf("\n", end);
  const isAlone =
    code.slice(lineStart, start).trim() === "" &&
    code.slice(end, after === -1 ? code.length : after).trim() === "";
  return isAlone
    ? { start: lineStart, end: after === -1 ? code.length : after + 1 }
    : { start, end };
}

function importOf(at: Program, source: string, imported: string) {
  for (const statement of at.body) {
    if (
      statement.type !== "ImportDeclaration" ||
      (statement.source as Node).value !== source
    ) {
      continue;
    }
    for (const specifier of statement.specifiers as Array<Node>) {
      const name = specifier.imported as Node | undefined;
      if (name?.name === imported || name?.value === imported) {
        return {
          statement,
          specifier,
          local: (specifier.local as Node).name as string,
        };
      }
    }
  }
  return null;
}

function removeSpecifier(
  found: { statement: Node; specifier: Node },
  code: string,
  at: Program,
): Change {
  const specifiers = found.statement.specifiers as Array<Node>;
  if (specifiers.length === 1) {
    return { ...lineSpan(found.statement, code, at), text: "" };
  }
  const index = specifiers.indexOf(found.specifier);
  const next = specifiers[index + 1];
  const previous = specifiers[index - 1];
  if (next != null) {
    return {
      start: span(found.specifier, at).start,
      end: span(next, at).start,
      text: "",
    };
  }
  return {
    start: previous == null ? span(found.specifier, at).start : span(previous, at).end,
    end: span(found.specifier, at).end,
    text: "",
  };
}

function withParents(at: Program) {
  const parents = new Map<Node, Node>();
  const visit = (node: Node) => {
    for (const child of children(node)) {
      parents.set(child, node);
      visit(child);
    }
  };
  for (const statement of at.body) {
    visit(statement);
  }
  return parents;
}

function callsOf(at: Program, name: string) {
  const found: Array<Node> = [];
  const visit = (node: Node) => {
    if (
      node.type === "CallExpression" &&
      (node.callee as Node).type === "Identifier" &&
      (node.callee as Node).name === name
    ) {
      found.push(node);
    }
    for (const child of children(node)) {
      visit(child);
    }
  };
  for (const statement of at.body) {
    visit(statement);
  }
  return found;
}

function uses(at: Program, name: string) {
  let count = 0;
  const visit = (node: Node, isImport: boolean) => {
    if (!isImport && node.type === "Identifier" && node.name === name) {
      count++;
    }
    for (const child of children(node)) {
      visit(child, isImport || node.type === "ImportDeclaration");
    }
  };
  for (const statement of at.body) {
    visit(statement, false);
  }
  return count;
}

function isConstant(node: Node): boolean {
  switch (node.type) {
    case "Literal": {
      return true;
    }
    case "TemplateLiteral": {
      return (node.expressions as Array<Node>).length === 0;
    }
    case "UnaryExpression":
    case "BinaryExpression": {
      return children(node).every((child) => isConstant(child));
    }
    case "ArrayExpression": {
      return (node.elements as Array<Node | null>).every(
        (element) => element != null && isConstant(element),
      );
    }
    case "ObjectExpression": {
      return (node.properties as Array<Node>).every(
        (property) =>
          property.type === "Property" &&
          property.computed !== true &&
          property.kind === "init" &&
          isConstant(property.value as Node),
      );
    }
    default: {
      return false;
    }
  }
}

function unwrapped(node: Node | null | undefined): Node | null {
  if (node == null) {
    return null;
  }
  return node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression"
    ? unwrapped(node.expression as Node)
    : node;
}

function optionsOf(call: Node) {
  const args = call.arguments as Array<Node>;
  if (args.length === 0) {
    return new Map<string, Node>();
  }
  const [first] = args;
  if (args.length > 1 || first?.type !== "ObjectExpression") {
    return null;
  }
  const found = new Map<string, Node>();
  for (const property of first.properties as Array<Node>) {
    const key = property.key as Node | undefined;
    const name = key?.name ?? key?.value;
    if (
      property.type !== "Property" ||
      property.computed === true ||
      property.kind !== "init" ||
      typeof name !== "string"
    ) {
      return null;
    }
    found.set(name, property.value as Node);
  }
  return found;
}

function exportOf(statement: Node) {
  if (statement.type !== "ExportNamedDeclaration") {
    return null;
  }
  const declaration = statement.declaration as Node | null;
  if (declaration?.type !== "VariableDeclaration") {
    return null;
  }
  const [declarator] = declaration.declarations as Array<Node>;
  return (declaration.declarations as Array<Node>).length === 1
    ? (declarator ?? null)
    : null;
}

function isOnlyImports(code: string) {
  const at = program(code);
  return (
    at != null &&
    at.body.every((statement) => statement.type === "ImportDeclaration") &&
    at.body.every((statement) =>
      (statement.specifiers as Array<Node>).every(
        (specifier) =>
          uses(at, (specifier.local as Node).name as string) === 0,
      ),
    )
  );
}

function exportLine(name: string, value: string) {
  if (/^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(value)) {
    return value === name ? `export { ${name} };` : `export { ${value} as ${name} };`;
  }
  return `export const ${name} = ${value};`;
}

function tidy(code: string) {
  return `${code.replaceAll(/\n{3,}/gu, "\n\n").trim()}\n`;
}

export type ServerPlan =
  | { kind: "none" }
  | { kind: "manual"; reason: string }
  | {
      kind: "zero";
      hooks: string | null;
      islands: string | null;
      settings: Array<[string, string]>;
    };

/**
 * Plans the move of a 1.x `src/hooks.server` file: the library's handle goes,
 * its settings go to the Vite plugin, and its store, `prepare`, and `vary` go
 * to `src/islands.server`. `hooks` is the new hooks file, or null to delete it.
 */
export function planServer(code: string): ServerPlan {
  const at = program(code);
  if (at == null) {
    return { kind: "manual", reason: "it can't be parsed" };
  }
  const handle = importOf(at, "svelte-islands/server", "handle");
  if (handle == null) {
    return { kind: "none" };
  }
  const calls = callsOf(at, handle.local);
  const [call] = calls;
  if (calls.length !== 1 || call == null) {
    return { kind: "manual", reason: `it calls ${handle.local}() more than once, or passes it around` };
  }
  if (uses(at, handle.local) !== 1) {
    return { kind: "manual", reason: `it uses ${handle.local} other than by calling it` };
  }
  const options = optionsOf(call);
  if (options == null) {
    return { kind: "manual", reason: "the handle's options aren't an object literal" };
  }
  const settings: Array<[string, string]> = [];
  const app: Array<[string, string]> = [];
  for (const [name, value] of options) {
    if (SETTINGS.has(name) && isConstant(value)) {
      settings.push([name, textOf(value, code, at)]);
    } else if (APP.has(name)) {
      app.push([name, textOf(value, code, at)]);
    } else {
      return {
        kind: "manual",
        reason: `the handle's ${name} option ${SETTINGS.has(name) ? "isn't a constant" : "isn't one it knows"}`,
      };
    }
  }
  const parents = withParents(at);
  const changes: Array<Change> = [removeSpecifier(handle, code, at)];
  let parent = parents.get(call);
  while (parent != null && unwrapped(parent) !== parent) {
    parent = parents.get(parent);
  }
  const declarator = at.body.map(exportOf).find((found) => found != null && unwrapped(found.init as Node) === call);
  let isWhole = false;
  if (declarator != null) {
    const statement = at.body.find((each) => exportOf(each) === declarator);
    if (statement == null) {
      return { kind: "manual", reason: "it can't find the handle's export" };
    }
    changes.push({ ...lineSpan(statement, code, at), text: "" });
    isWhole = true;
  } else if (
    parent?.type === "CallExpression" &&
    (parent.callee as Node).type === "Identifier" &&
    importOf(at, "@sveltejs/kit/hooks", "sequence")?.local === (parent.callee as Node).name
  ) {
    const args = parent.arguments as Array<Node>;
    const others = args.filter((arg) => unwrapped(arg) !== call);
    const [only] = others;
    if (others.length === 1 && only != null) {
      changes.push({ ...span(parent, at), text: textOf(only, code, at) });
    } else {
      const index = args.findIndex((arg) => unwrapped(arg) === call);
      const next = args[index + 1];
      const own = args[index];
      if (own == null || next == null) {
        return { kind: "manual", reason: "the handle isn't first in sequence()" };
      }
      changes.push({ start: span(own, at).start, end: span(next, at).start, text: "" });
    }
    const sequence = importOf(at, "@sveltejs/kit/hooks", "sequence");
    if (others.length === 1 && sequence != null && uses(at, sequence.local) === 1) {
      changes.push(removeSpecifier(sequence, code, at));
    }
  } else {
    return { kind: "manual", reason: "the handle isn't exported directly or through sequence()" };
  }
  const rest = applied(code, changes);
  const hasExports = at.body.some(
    (statement) =>
      statement.type.startsWith("Export") &&
      !(isWhole && exportOf(statement) === declarator),
  );
  if (!hasExports) {
    const islands =
      app.length === 0
        ? null
        : tidy(
            `${rest}\n\n${app.map(([name, value]) => exportLine(name, value)).join("\n")}`,
          );
    const isEmpty = rest.trim() === "" || isOnlyImports(rest);
    if (!isEmpty && islands == null) {
      return { kind: "zero", hooks: tidy(rest), islands: null, settings };
    }
    return { kind: "zero", hooks: null, islands, settings };
  }
  const exported = app.map(([name, value]) => `export const islands${name[0]?.toUpperCase() ?? ""}${name.slice(1)} = ${value};`);
  const islands =
    app.length === 0
      ? null
      : `export {\n${app.map(([name]) => `  islands${name[0]?.toUpperCase() ?? ""}${name.slice(1)} as ${name},`).join("\n")}\n} from "./hooks.server";\n`;
  return {
    kind: "zero",
    hooks: tidy(exported.length === 0 ? rest : `${rest}\n\n${exported.join("\n")}`),
    islands,
    settings,
  };
}

export type UniversalPlan =
  | { kind: "none" }
  | { kind: "manual"; reason: string }
  | { kind: "zero"; hooks: string | null; settings: Array<[string, string]> };

/**
 * Plans the move of a 1.x `src/hooks` file: the library's transport goes,
 * your own codecs stay as `transport`, and `inline` goes to the Vite plugin.
 */
export function planUniversal(code: string): UniversalPlan {
  const at = program(code);
  if (at == null) {
    return { kind: "manual", reason: "it can't be parsed" };
  }
  const transport = importOf(at, "svelte-islands", "islands");
  if (transport == null) {
    return { kind: "none" };
  }
  const calls = callsOf(at, transport.local);
  const [call] = calls;
  if (calls.length !== 1 || call == null || uses(at, transport.local) !== 1) {
    return { kind: "manual", reason: `it uses ${transport.local} other than by calling it once` };
  }
  const options = optionsOf(call);
  if (options == null) {
    return { kind: "manual", reason: "the transport's options aren't an object literal" };
  }
  const settings: Array<[string, string]> = [];
  let codecs: string | null = null;
  for (const [name, value] of options) {
    if (name === "inline" && isConstant(value)) {
      settings.push([name, textOf(value, code, at)]);
    } else if (name === "codecs") {
      codecs = textOf(value, code, at);
    } else if (name !== "prefix") {
      return { kind: "manual", reason: `the transport's ${name} option isn't one it can move` };
    }
  }
  const changes: Array<Change> = [removeSpecifier(transport, code, at)];
  const statement = at.body.find((each) => unwrapped(exportOf(each)?.init as Node | undefined) === call);
  if (codecs == null && statement != null) {
    changes.push({ ...lineSpan(statement, code, at), text: "" });
  } else {
    changes.push({ ...span(call, at), text: codecs ?? "{}" });
  }
  const rest = applied(code, changes);
  return {
    kind: "zero",
    hooks: rest.trim() === "" || isOnlyImports(rest) ? null : tidy(rest),
    settings,
  };
}

function renamed(code: string, source: string, from: string, to: string) {
  const at = program(code);
  const found = at == null ? null : importOf(at, source, from);
  if (at == null || found == null) {
    return null;
  }
  const isAliased = found.local !== from;
  return applied(code, [
    {
      ...span(found.specifier, at),
      text: isAliased ? `${to} as ${found.local}` : `${to} as ${from}`,
    },
  ]);
}

/**
 * Adds `islands()` to the Vite config if it's missing, and merges the given
 * options into its call.
 */
export function withOptions(
  code: string | null,
  options: ReadonlyArray<[string, string]>,
) {
  const entries = options.map(([name, value]) => `${name}: ${value}`).join(", ");
  let added: string | null;
  try {
    added = addPlugin(code);
  } catch (error) {
    if (options.length === 0 || !(error instanceof Error)) {
      throw error;
    }
    throw new Error(`${error.message}, and add these options to islands(): { ${entries} }`);
  }
  const base = added ?? code ?? "";
  if (options.length === 0) {
    return added;
  }
  const at = program(base);
  const plugin = at == null ? null : importOf(at, "svelte-islands/vite", "islands");
  const [call] = plugin == null || at == null ? [] : callsOf(at, plugin.local);
  if (at == null || call == null) {
    throw new Error(`can't find islands() in the Vite config, so add these options to it yourself: { ${entries} }`);
  }
  const [first] = call.arguments as Array<Node>;
  if (first == null) {
    const { end } = span(call, at);
    return applied(base, [{ start: end - 1, end: end - 1, text: `{ ${entries} }` }]);
  }
  if (first.type !== "ObjectExpression") {
    throw new Error(`islands() in the Vite config takes something other than an object, so add these options to it yourself: { ${entries} }`);
  }
  const { start } = span(first, at);
  const isEmpty = (first.properties as Array<Node>).length === 0;
  return applied(base, [
    { start: start + 1, end: isEmpty ? span(first, at).end - 1 : start + 1, text: isEmpty ? ` ${entries} ` : ` ${entries},` },
  ]);
}

function importsIn(code: string, isSvelte: boolean): Program | null {
  if (!isSvelte) {
    return program(code);
  }
  try {
    const root = parse(code, { modern: true });
    return {
      body: [root.module, root.instance].flatMap((script) =>
        nodesOf(script?.content.body ?? []),
      ),
      offset: 0,
    };
  } catch {
    return null;
  }
}

function isAdvanced(specifier: Node) {
  const imported = specifier.imported as Node | undefined;
  const name = imported?.name ?? imported?.value;
  return typeof name === "string" && ADVANCED.has(name);
}

/**
 * Moves the advanced functions to `svelte-islands/advanced`, and removes the
 * stylesheet import that the plugin now adds.
 *
 * @param code The file's text.
 * @param isSvelte Whether the file is a component, whose imports are in its
 * `<script>` blocks.
 */
export function sourceFile(code: string, isSvelte = false) {
  if (!code.includes("svelte-islands")) {
    return null;
  }
  const at = importsIn(code, isSvelte);
  if (at == null) {
    return null;
  }
  const changes: Array<Change> = [];
  for (const statement of at.body) {
    if (statement.type !== "ImportDeclaration") {
      continue;
    }
    const source = (statement.source as Node).value;
    const specifiers = statement.specifiers as Array<Node>;
    if (source === "svelte-islands/styles.css" && specifiers.length === 0) {
      changes.push({ ...lineSpan(statement, code, at), text: "" });
      continue;
    }
    const moved = specifiers.filter((specifier) => isAdvanced(specifier));
    if (source !== "svelte-islands" || moved.length === 0) {
      continue;
    }
    const kept = specifiers.filter((specifier) => !isAdvanced(specifier));
    const keyword = statement.importKind === "type" ? "import type" : "import";
    const list = (found: Array<Node>) =>
      found.map((specifier) => textOf(specifier, code, at)).join(", ");
    const { start, end } = span(statement, at);
    const indent = /[^\S\n]*$/u.exec(code.slice(0, start))?.[0] ?? "";
    const lines = [
      ...(kept.length === 0
        ? []
        : [`${keyword} { ${list(kept)} } from "svelte-islands";`]),
      `${keyword} { ${list(moved)} } from "svelte-islands/advanced";`,
    ];
    changes.push({ start, end, text: lines.join(`\n${indent}`) });
  }
  return changes.length === 0 ? null : applied(code, changes);
}

async function contents(file: string) {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

function first(root: string, names: ReadonlyArray<string>) {
  return names.find((name) => existsSync(path.join(root, name))) ?? null;
}

async function sources(dir: string): Promise<Array<string>> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: Array<string> = [];
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && !entry.name.startsWith(".")) {
        found.push(...(await sources(file)));
      }
    } else if (/\.(?:svelte|[cm]?[jt]s)$/u.test(entry.name)) {
      found.push(file);
    }
  }
  return found;
}

type Write = { file: string; text: string | null };

export async function run(args: Array<string>, { out, err }: Output = TERMINAL) {
  let parsed: ReturnType<typeof parseCommand>;
  try {
    parsed = parseCommand(args);
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    err(USAGE);
    return 2;
  }
  if (parsed.values.help === true) {
    out(USAGE);
    return 0;
  }
  const root = path.resolve(parsed.positionals[0] ?? ".");
  if (!existsSync(path.join(root, "package.json"))) {
    err(`There's no package.json in ${root}.`);
    err(USAGE);
    return 2;
  }
  const serverFile = first(root, ["src/hooks.server.ts", "src/hooks.server.js"]);
  const universalFile = first(root, ["src/hooks.ts", "src/hooks.js"]);
  const serverCode = serverFile == null ? null : await contents(path.join(root, serverFile));
  const universalCode = universalFile == null ? null : await contents(path.join(root, universalFile));
  const planned = serverCode == null ? ({ kind: "none" } as const) : planServer(serverCode);
  const islandsFile =
    serverFile == null ? null : serverFile.replace("hooks.server", "islands.server");
  const server =
    planned.kind === "zero" &&
    planned.islands != null &&
    islandsFile != null &&
    existsSync(path.join(root, islandsFile))
      ? ({
          kind: "manual",
          reason: `${islandsFile} already exists, and the store would have to move into it`,
        } as const)
      : planned;
  const universal = universalCode == null ? ({ kind: "none" } as const) : planUniversal(universalCode);
  const writes: Array<Write> = [];
  const settings: Array<[string, string]> = [];
  const isManual = server.kind === "manual" || universal.kind === "manual";
  if (isManual) {
    for (const plan of [server, universal]) {
      if (plan.kind === "manual") {
        out(`note: ${plan === server ? serverFile : universalFile} stays as it is, because ${plan.reason}`);
      }
    }
    settings.push(["hooks", "false"]);
    const handle =
      serverCode == null
        ? null
        : renamed(serverCode, "svelte-islands/server", "handle", "islandsHandle");
    if (serverFile != null && handle != null) {
      writes.push({ file: serverFile, text: handle });
    }
    const transport =
      universalCode == null
        ? null
        : renamed(universalCode, "svelte-islands", "islands", "islandsTransport");
    if (universalFile != null && transport != null) {
      writes.push({ file: universalFile, text: transport });
    }
  } else {
    if (server.kind === "zero" && serverFile != null) {
      writes.push({ file: serverFile, text: server.hooks });
      settings.push(...server.settings);
      if (server.islands != null && islandsFile != null) {
        writes.push({ file: islandsFile, text: server.islands });
      }
    }
    if (universal.kind === "zero" && universalFile != null) {
      writes.push({ file: universalFile, text: universal.hooks });
      settings.push(...universal.settings);
    }
  }
  const viteFile = first(root, VITE_CONFIGS) ?? "vite.config.ts";
  let isClean = true;
  try {
    const vite = withOptions(await contents(path.join(root, viteFile)), settings);
    if (vite != null) {
      writes.push({ file: viteFile, text: vite });
    }
  } catch (error) {
    isClean = false;
    err(`skipped: ${viteFile}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const written = new Set(writes.map((write) => path.join(root, write.file)));
  for (const file of await sources(path.join(root, "src"))) {
    if (written.has(file)) {
      continue;
    }
    const code = await contents(file);
    const next = code == null ? null : sourceFile(code, file.endsWith(".svelte"));
    if (next != null) {
      writes.push({ file: path.relative(root, file), text: next });
    }
  }
  for (const write of writes) {
    const file = path.join(root, write.file);
    const text =
      write.text == null
        ? null
        : (sourceFile(write.text, write.file.endsWith(".svelte")) ?? write.text);
    if (text == null) {
      await rm(file, { force: true });
      out(`deleted: ${write.file}`);
      continue;
    }
    const isNew = !existsSync(file);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
    out(`${isNew ? "created" : "updated"}: ${write.file}`);
  }
  if (writes.length === 0) {
    out("Nothing to change: the app already looks like 2.0.");
  }
  return isClean ? 0 : 1;
}

function parseCommand(args: Array<string>) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: { help: { type: "boolean", short: "h" } },
  });
}


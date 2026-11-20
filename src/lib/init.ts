import type { AST } from "svelte/compiler";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { parse as parseSvelte } from "svelte/compiler";
import type { Node } from "./extract.js";
import { children, nodesOf } from "./extract.js";

const USAGE = `Usage: svelte-islands init [<directory>] [--store redis|r2|none]

Sets up svelte-islands in a SvelteKit app by adding its Vite plugin to
the Vite config, which is all the setup it needs. With --store, it also
writes the store into src/islands.server. It changes only what's
missing, so it's safe to run again.

Options:
  --store <kind>  Where parts are kept: redis (with ioredis and
                  REDIS_URL), r2 (with an R2 binding named PARTS), or
                  none, the default, which keeps them in memory
  -h, --help      Prints this text
`;

type Output = { out: (line: string) => void; err: (line: string) => void };

type Step = { file: string; change: (text: string | null) => string | null };

const TERMINAL: Output = {
  out: (line) => {
    process.stdout.write(`${line}\n`);
  },
  err: (line) => {
    process.stderr.write(`${line}\n`);
  },
};

const OPEN = '<script lang="ts">';

function callsIn(text: string, name: string) {
  let root: AST.Root;
  try {
    root = parseSvelte(`${OPEN}${text}</script>`, { modern: true });
  } catch {
    return null;
  }
  const found: Array<{ start: number; end: number }> = [];
  const visit = (node: Node) => {
    const callee =
      node.type === "CallExpression" ? (node.callee as Node) : null;
    if (callee?.type === "Identifier" && callee.name === name) {
      found.push({
        start: node.start - OPEN.length,
        end: node.end - OPEN.length,
      });
    }
    for (const child of children(node)) {
      visit(child);
    }
  };
  const statements = nodesOf(root.instance?.content.body ?? []);
  for (const statement of statements) {
    visit(statement);
  }
  return found;
}

function appended(text: string, block: string) {
  return `${text.trimEnd()}\n\n${block}\n`;
}

function afterImports(text: string, line: string) {
  const imports = text.matchAll(/^import\b[^;]*(?:;[^\S\n]*)?$/gmu).toArray();
  const last = imports.at(-1);
  if (last == null) {
    return `${line}\n\n${text}`;
  }
  const end = last.index + last[0].length;
  return `${text.slice(0, end)}\n${line}${text.slice(end)}`;
}

type Store = "redis" | "r2" | "none";

const STORES: ReadonlyArray<Store> = ["redis", "r2", "none"];

function fresh(text: string, name: string) {
  let candidate = name;
  for (
    let count = 2;
    new RegExp(String.raw`\b${candidate}\b`, "u").test(text);
    count++
  ) {
    candidate = `${name}${count}`;
  }
  return candidate;
}

export function islandsServer(text: string | null, store: Store) {
  if (store === "none" || (text != null && /\bstore\b/u.test(text))) {
    return null;
  }
  const body = text ?? "";
  const lines =
    store === "redis"
      ? (() => {
          const client = fresh(body, "client");
          return [
            [
              `import { REDIS_URL } from "$app/env/private";`,
              `import { Redis } from "ioredis";`,
              `import { compressed, redisStore } from "svelte-islands/stores";`,
            ],
            `const ${client} = new Redis(REDIS_URL);\n\nexport const store = compressed(redisStore(${client}, { ttl: 60 * 60 * 24 * 30 }));`,
          ] as const;
        })()
      : ([
          [
            `import { env } from "cloudflare:workers";`,
            `import { r2Store } from "svelte-islands/stores";`,
          ],
          "export const store = r2Store(() => env.PARTS);",
        ] as const);
  const [imports, declaration] = lines;
  if (body.trim() === "") {
    return `${imports.join("\n")}\n\n${declaration}\n`;
  }
  let withImports = body;
  for (const line of imports) {
    withImports = afterImports(withImports, line);
  }
  return appended(withImports, declaration);
}

export function vite(text: string | null, store: Store = "none") {
  if (text == null) {
    throw new Error(
      "there's no Vite config, so add islands() from svelte-islands/vite next to sveltekit() in yours",
    );
  }
  if (text.includes("svelte-islands/vite")) {
    return null;
  }
  if ((callsIn(text, "islands") ?? []).length > 0) {
    throw new Error(
      "the Vite config already calls islands(), but doesn't import it from svelte-islands/vite, so check it yourself",
    );
  }
  const [call] = callsIn(text, "sveltekit") ?? [];
  const end = call == null ? -1 : call.end - 1;
  if (end === -1) {
    throw new Error(
      "can't find sveltekit() in the Vite config, so add islands() from svelte-islands/vite next to it yourself",
    );
  }
  const options = store === "r2" ? "{ memory: 16 * 1024 * 1024 }" : "";
  const added = `${text.slice(0, end + 1)}, islands(${options})${text.slice(end + 1)}`;
  return afterImports(added, `import { islands } from "svelte-islands/vite";`);
}

function pick(root: string, names: ReadonlyArray<string>) {
  const found = names.find((name) => existsSync(path.join(root, name)));
  return found ?? names[0] ?? "";
}

const VITE_CONFIGS = [
  "vite.config.ts",
  "vite.config.js",
  "vite.config.mts",
  "vite.config.mjs",
];

function stepsFor(root: string, store: Store): Array<Step> {
  const extension = existsSync(path.join(root, "tsconfig.json")) ? "ts" : "js";
  return [
    { file: pick(root, VITE_CONFIGS), change: (text) => vite(text, store) },
    {
      file: pick(root, [
        `src/islands.server.${extension}`,
        "src/islands.server.ts",
        "src/islands.server.js",
      ]),
      change: (text) => islandsServer(text, store),
    },
  ];
}

async function contents(file: string) {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

const NOTES: Record<Store, string | null> = {
  redis:
    "note: the store needs ioredis, so install it, and set REDIS_URL in your environment",
  r2: "note: the store needs an R2 bucket bound as PARTS in your Wrangler config",
  none: null,
};

export async function run(
  args: Array<string>,
  { out, err }: Output = TERMINAL,
) {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    err(USAGE);
    return 2;
  }
  const { positionals, values } = parsed;
  if (values.help === true) {
    out(USAGE);
    return 0;
  }
  const store = STORES.find((kind) => kind === (values.store ?? "none"));
  if (store == null) {
    err(`--store takes redis, r2, or none, not ${values.store ?? ""}.`);
    err(USAGE);
    return 2;
  }
  const root = path.resolve(positionals[0] ?? ".");
  if (!existsSync(path.join(root, "package.json"))) {
    err(`There's no package.json in ${root}.`);
    err(USAGE);
    return 2;
  }
  const isClean = await isAppliedCleanly(root, store, { out, err });
  const note = NOTES[store];
  if (note != null) {
    out(note);
  }
  return isClean ? 0 : 1;
}

async function isAppliedCleanly(
  root: string,
  store: Store,
  { out, err }: Output,
) {
  let isClean = true;
  for (const step of stepsFor(root, store)) {
    const file = path.join(root, step.file);
    const before = await contents(file);
    try {
      const after = step.change(before);
      if (after == null) {
        if (before != null) {
          out(`unchanged: ${step.file}`);
        }
        continue;
      }
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, after);
      out(`${before == null ? "created" : "updated"}: ${step.file}`);
    } catch (error) {
      isClean = false;
      err(
        `skipped: ${step.file}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return isClean;
}

function parse(args: Array<string>) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: {
      store: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
}

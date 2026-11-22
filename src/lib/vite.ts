import type { AST } from "svelte/compiler";
import type {
  DevEnvironment,
  Environment,
  HookHandler,
  Plugin,
  Rollup,
} from "vite";
import { VERSION } from "@sveltejs/kit";
import MagicString from "magic-string";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { Extracted } from "./extract.js";
import type { RebuildOptions } from "./rebuild.js";
import type { Speculation } from "./server.js";
import type { StaticFacts, StaticSite } from "./statics.js";
import { parseComponent } from "./ast.js";
import { coded } from "./errors.js";
import { extract } from "./extract.js";
import { hash } from "./hash.js";
import { csrRoutes } from "./routes.js";
import { adoptStatics, componentImports, staticFacts } from "./statics.js";
import { CSR_GLOBAL } from "./wire.js";

const ISLAND = /[/\\]__(?:island|script)-[\w-]{10}-[^/\\]+\.svelte$/u;
const BOOT = "virtual:svelte-islands/boot";
const BOOT_ID = "\0svelte-islands:boot";
const ALIAS = "virtual:svelte-islands/island/";
const ALIAS_ID = "\0svelte-islands:island:";
const SCRIPT = "virtual:svelte-islands/script/";
const SCRIPT_ID = "\0svelte-islands:script:";
const ROUTE_FILE = /[/\\]\+(?:page|layout)[^/\\]*$/u;
const SERVER = "virtual:svelte-islands/server";
const SERVER_ID = "\0svelte-islands:server";
const CLIENT = "virtual:svelte-islands/client";
const CLIENT_ID = "\0svelte-islands:client";
const STYLES = "virtual:svelte-islands/styles.css";
const GENERATED_SERVER = /[/\\]generated[/\\](?:dev|build)[/\\]server\.js$/u;
const GENERATED_CLIENT =
  /[/\\]generated[/\\](?:dev|build)[/\\]client(?:-optimized)?[/\\]app\.js$/u;
const KIT_LAYOUT =
  /[/\\]@sveltejs[/\\]kit[/\\]src[/\\]runtime[/\\]components[/\\]layout\.svelte$/u;
const EXTENSIONS = [".ts", ".js"];
const SENTINEL = "__svelte_islands_boot__";
const CSR_DEFINE = "__SVELTE_ISLANDS_CSR__";
const STATIC = "virtual:svelte-islands/static";
const ROUTE_COMPONENT = /[/\\]\+(?:page|layout|error)(?:@[^/\\]*)?\.svelte$/u;
const COMPONENT_IMPORT = /\.svelte["']/u;

type Context<K extends "buildStart" | "load" | "transform" | "writeBundle"> =
  ThisParameterType<HookHandler<NonNullable<Plugin[K]>>>;

type Target = "client" | "server";

function isRunnable(environment: Environment): environment is DevEnvironment {
  return "transformRequest" in environment;
}

export function withBoot(
  code: string,
  files: ReadonlyArray<string>,
  scripts: Record<string, ReadonlyArray<string>> = {},
) {
  const replacement = JSON.stringify(JSON.stringify({ files, scripts }));
  return code.replaceAll(`"${SENTINEL}"`, () => replacement);
}

function staticImports(bundle: Rollup.OutputBundle, entry: string) {
  const files = [entry];
  for (let index = 0; index < files.length; index += 1) {
    const chunk = bundle[files[index] ?? ""];
    if (chunk?.type !== "chunk") {
      continue;
    }
    for (const imported of chunk.imports) {
      if (!files.includes(imported)) {
        files.push(imported);
      }
    }
  }
  return files;
}

function missing(id: string) {
  const [before = "", after = ""] = coded(
    "islands_missing_code",
    "There's no code for the island %s in this build. The page may come from an older build, so reload it.",
  ).split("%s", 2);
  return `${JSON.stringify(before)} + ${id} + ${JSON.stringify(after)}`;
}

type Kit = { base: string; src: string; routes: string; universal: string };

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value != null && Reflect.has(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function text(value: unknown, fallback: string) {
  return typeof value === "string" ? value : fallback;
}

function kitOf(plugins: ReadonlyArray<Plugin>, root: string): Kit {
  const setup = plugins.find(
    (plugin) => plugin.name === "vite-plugin-sveltekit-setup",
  );
  const options = field(field(setup, "api"), "options");
  const files = field(options, "files");
  const src = path.resolve(root, text(field(files, "src"), "src"));
  return {
    base: text(field(field(options, "paths"), "base"), ""),
    src,
    routes: path.resolve(
      root,
      text(field(files, "routes"), path.join(src, "routes")),
    ),
    universal: path.resolve(
      root,
      text(field(field(files, "hooks"), "universal"), path.join(src, "hooks")),
    ),
  };
}

function entry(base: string) {
  for (const candidate of [
    ...EXTENSIONS.map((extension) => `${base}${extension}`),
    ...EXTENSIONS.map((extension) => path.join(base, `index${extension}`)),
  ]) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function rewrite(
  code: string,
  file: string,
  pattern: RegExp,
  replacement: (match: string, group: string) => string,
  what: string,
) {
  const count = code.match(new RegExp(pattern.source, "gu"))?.length ?? 0;
  if (count !== 1) {
    throw new Error(
      coded(
        "islands_kit_changed",
        `svelte-islands expected ${what} once in ${path.basename(file)}, which SvelteKit ${VERSION} generates, and found it ${String(count)} times. Please report this, and set islands({ hooks: false }) in the meantime.`,
      ),
    );
  }
  return code.replace(pattern, (match: string, group: string) =>
    replacement(match, group),
  );
}

async function resolveImport(
  context: Context<"transform">,
  source: string,
  importer: string,
) {
  const resolved = await context.resolve(source, importer);
  return resolved == null || resolved.external === true
    ? null
    : (resolved.id.split("?", 1)[0] ?? null);
}

function entries(ids: Iterable<string>, prefix: string) {
  return Array.from(
    ids,
    (id) =>
      `${JSON.stringify(id)}: () => import(${JSON.stringify(`${prefix}${id}`)})`,
  ).join(", ");
}

/**
 * The Vite plugin for svelte-islands, and the only setup it needs. It installs
 * the server handle and the transport into SvelteKit's hooks, adds the
 * stylesheet to the root layout, gives each island its own chunk, and boots
 * islands on pages with `csr = false`. Add it next to `sveltekit()`.
 *
 * ```ts
 * import { sveltekit } from "@sveltejs/kit/vite";
 * import { islands } from "svelte-islands/vite";
 * import { defineConfig } from "vite";
 *
 * export default defineConfig({ plugins: [sveltekit(), islands()] });
 * ```
 *
 * The server's store, `prepare`, and `vary` come from `src/islands.server.ts`
 * when it exists, because they're objects and functions rather than settings.
 *
 * @param options Settings for the handle and the transport.
 * @returns The plugins.
 */
export function islands({
  hooks = true,
  inline,
  staticComponents = true,
  shell = {},
  ...handleOptions
}: {
  /**
   * Installs the handle and the transport into SvelteKit's hooks. Set it to
   * `false` to add `islandsHandle()` and `islandsTransport()` yourself. The
   * default is `true`.
   */
  hooks?: boolean;
  /** Values up to this many characters stay in the page's data. The default is 4096. */
  inline?: number;
  /**
   * Adopts the server HTML of components that can never change instead of
   * hydrating them, and moves their code out of the page's first load. The
   * default is `true`.
   */
  staticComponents?: boolean;
  /**
   * Settings for pages with `csr = false`. `allow` lists packages a page's
   * script may import and still run in the browser, beyond Svelte, svelte-islands,
   * and the app's own modules.
   */
  shell?: { allow?: Array<string> };
  /** How many characters of parts and deferred HTML to keep in memory. The default is 64 MiB. */
  memory?: number;
  /** Limits on rerunning a page to recover a missing part, or `false` to answer 404 instead. */
  rebuild?: RebuildOptions | false;
  /** Serves parts and the skeleton file with Brotli when the browser accepts it. The default is `true`. */
  compress?: boolean;
  /** Warns in dev when a public part is made after a request read cookies. The default is `true`. */
  warnOnCookies?: boolean;
  /** Lets shared caches keep a response in which `stream()` left a promise pending. The default is `false`. */
  shareStreamed?: boolean;
  /** Adds Speculation Rules to pages with `csr = false`. The default is `false`. */
  speculation?: Speculation;
  /** Adds cross-document View Transitions to every page. The default is `false`. */
  viewTransitions?: boolean;
  /** How many milliseconds a streamed island has to finish on the server before it renders in the browser instead. The default is 10,000. */
  streamTimeout?: number;
} = {}): Array<Plugin> {
  const modules = new Map<string, string>();
  const pages = new Map<string, string>();
  const freshIslands = new Map<string, string>();
  const bodies = new Map<string, string>();
  const scriptPages = new Map<string, string>();
  const scripts = new Map<string, string>();
  const skipped = new Set<string>();
  let routeCsr: Record<string, boolean | null> | null = null;
  const patched = new Set<string>();
  const explained = new Set<string>();
  let root = process.cwd();
  let isServe = false;
  let boot: string | null = null;
  let isClientBuilt = false;
  let kit: Kit = kitOf([], root);
  const facts = new Map<string, { code: string; facts: StaticFacts | null }>();
  const sites = new Map<
    string,
    { code: string; root: AST.Root | null; statics: Map<string, StaticSite> }
  >();

  async function factsOf(file: string) {
    let code: string;
    try {
      code = await readFile(file, "utf8");
    } catch {
      return null;
    }
    const known = facts.get(file);
    if (known?.code === code) {
      return known.facts;
    }
    const found = staticFacts(parseComponent(code, file));
    facts.set(file, { code, facts: found });
    return found;
  }

  async function isStatic(
    file: string,
    resolve: (source: string, importer: string) => Promise<string | null>,
    visited: Set<string>,
    trail: ReadonlySet<string> = new Set(),
  ): Promise<boolean> {
    if (
      !file.endsWith(".svelte") ||
      file.includes(`${path.sep}node_modules${path.sep}`) ||
      ISLAND.test(file) ||
      trail.has(file)
    ) {
      return false;
    }
    visited.add(file);
    const found = await factsOf(file);
    if (found == null) {
      return false;
    }
    const inner = new Set(trail).add(file);
    for (const source of found.components.values()) {
      const resolved = await resolve(source, file);
      if (
        resolved == null ||
        !(await isStatic(resolved, resolve, visited, inner))
      ) {
        return false;
      }
    }
    return true;
  }

  async function staticSites(
    code: string,
    tree: AST.Root | null,
    id: string,
    resolve: (source: string, importer: string) => Promise<string | null>,
    watch: (file: string) => void,
  ) {
    const found = new Map<string, StaticSite>();
    if (!staticComponents || tree == null) {
      return found;
    }
    const imports = componentImports(tree);
    if (imports.size === 0) {
      return found;
    }
    const visited = new Set<string>();
    if (!ROUTE_COMPONENT.test(id)) {
      facts.set(id, { code, facts: staticFacts(tree) });
      if (await isStatic(id, resolve, visited)) {
        return found;
      }
    }
    for (const [local, source] of imports) {
      const resolved = await resolve(source, id);
      if (resolved != null && (await isStatic(resolved, resolve, visited))) {
        const relative = path
          .relative(root, resolved)
          .split(path.sep)
          .join("/");
        found.set(local, { source, key: hash(relative, 10) });
      }
    }
    for (const file of visited) {
      if (file !== id) {
        watch(file);
      }
    }
    return found;
  }

  function own(id: string) {
    if (modules.has(id)) {
      return id;
    }
    const file = id.startsWith("/@fs/") ? id.slice(4) : path.join(root, id);
    return modules.has(file) ? file : null;
  }

  async function compilePage(
    page: string | undefined,
    environment: Environment,
    load: (page: string) => Promise<unknown>,
  ) {
    if (page == null) {
      return;
    }
    if (!isRunnable(environment)) {
      await load(page);
      return;
    }
    const relative = path.relative(root, page);
    await environment.transformRequest(
      relative.startsWith("..") ? `/@fs${page}` : `/${relative}`,
    );
  }

  function isShellPage(file: string) {
    if (path.basename(file) !== "+page.svelte") {
      return false;
    }
    const relative = path.relative(kit.routes, path.dirname(file));
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      return false;
    }
    const id = `/${relative.split(path.sep).filter(Boolean).join("/")}`;
    return routes()[id] === false;
  }

  function routes() {
    routeCsr ??= csrRoutes(kit.routes);
    return routeCsr;
  }

  function transportOptions() {
    return JSON.stringify({ inline, prefix: `${kit.base}/_parts/` });
  }

  function freshSources() {
    const found: Array<string> = [];
    const dirents = readdirSync(kit.src, {
      recursive: true,
      withFileTypes: true,
    });
    for (const file of dirents) {
      const full = path.join(file.parentPath, file.name);
      if (
        file.isFile() &&
        file.name.endsWith(".svelte") &&
        !full.split(path.sep).includes("node_modules") &&
        readFileSync(full, "utf8").includes("fresh")
      ) {
        found.push(full);
      }
    }
    return found;
  }

  function serverSource() {
    const app = entry(path.join(kit.src, "islands.server"));
    const fresh = [...freshIslands]
      .map(
        ([id, file]) =>
          `${JSON.stringify(id)}: () => import(${JSON.stringify(file)})`,
      )
      .join(", ");
    return [
      ...(fresh === ""
        ? []
        : [
            `import { registerFresh } from "svelte-islands/server";`,
            `registerFresh({ ${fresh} });`,
          ]),
      `import { sequence } from "@sveltejs/kit/hooks";`,
      `import { islandsHandle } from "svelte-islands/server";`,
      `import { islandsTransport } from "svelte-islands";`,
      app == null
        ? "const app = {};"
        : `import * as app from ${JSON.stringify(app)};`,
      `const islands = islandsHandle({ ...${JSON.stringify(handleOptions)}, store: app.store, prepare: app.prepare, vary: app.vary, key: app.key, readers: app });`,
      `export function handle(own) { return own == null ? islands : sequence(islands, own); }`,
      `export function transport(own) { return islandsTransport({ ...${transportOptions()}, codecs: own ?? {} }); }`,
    ].join("\n");
  }

  function clientSource() {
    return [
      `import { islandsTransport } from "svelte-islands";`,
      `export function transport(own) { return islandsTransport({ ...${transportOptions()}, codecs: own ?? {} }); }`,
    ].join("\n");
  }

  function bootSource() {
    const universal = entry(kit.universal);
    const lines = [`import { start } from "svelte-islands/shell";`];
    if (hooks) {
      lines.push(
        `import { transport } from ${JSON.stringify(CLIENT)};`,
        universal == null
          ? "transport({});"
          : `import * as hooks from ${JSON.stringify(universal)};\ntransport(hooks.transport);`,
      );
    } else if (universal != null) {
      lines.push(`import ${JSON.stringify(universal)};`);
    }
    if (isServe) {
      lines.push(
        `start((id) => import(/* @vite-ignore */ new URL("./__x00__svelte-islands:island:" + id, import.meta.url).href), (id) => import(/* @vite-ignore */ new URL("./__x00__svelte-islands:script:" + id, import.meta.url).href));`,
      );
      return lines.join("\n");
    }
    lines.push(
      `const registry = { ${entries(pages.keys(), ALIAS)} };`,
      `const scripts = { ${entries(scriptPages.keys(), SCRIPT)} };`,
      `start((id) => registry[id]?.() ?? Promise.reject(new Error(${missing("id")})), (id) => scripts[id]?.() ?? Promise.reject(new Error(${missing("id")})));`,
    );
    return lines.join("\n");
  }

  async function serverModule(context: Context<"load">) {
    if (!isServe) {
      for (const file of freshSources()) {
        await context.load({ id: file });
      }
    }
    return serverSource();
  }

  async function islandModule(context: Context<"load">, island: string) {
    if (!bodies.has(island)) {
      await compilePage(pages.get(island), context.environment, async (page) =>
        context.load({ id: page }),
      );
    }
    const file = bodies.get(island);
    return file == null
      ? `throw new Error(${missing(JSON.stringify(island))});`
      : `export { body, url } from ${JSON.stringify(file)};`;
  }

  async function scriptModule(context: Context<"load">, script: string) {
    const page = scriptPages.get(script);
    if (!scripts.has(script)) {
      await compilePage(page, context.environment, async (file) =>
        context.load({ id: file }),
      );
    }
    const file = scripts.get(script);
    return file == null
      ? `throw new Error(${missing(JSON.stringify(script))});`
      : `export { default } from ${JSON.stringify(file)};`;
  }

  function explainSkipped(
    logger: Environment["logger"],
    name: string,
    reason: string,
  ) {
    skipped.add(name);
    logger.info(
      `svelte-islands: ${name}: islands get a copy of the page's values instead of running its script, because ${reason}`,
      { timestamp: true },
    );
  }

  function keepScript(
    target: Target,
    id: string,
    script: NonNullable<Extracted["script"]>,
  ) {
    if (target === "server") {
      scriptPages.set(script.id, id);
    } else {
      modules.set(script.file, script.source);
      scripts.set(script.id, script.file);
    }
  }

  function reportClient(
    context: Context<"transform">,
    warnings: Extracted["warnings"],
    inferred: Extracted["inferred"],
  ) {
    for (const warning of warnings) {
      context.warn(warning);
    }
    for (const where of inferred) {
      if (!isServe || explained.has(where)) {
        continue;
      }
      explained.add(where);
      context.environment.logger.info(
        `svelte-islands: ${where}: the island never hydrates, because nothing in it can change`,
        { timestamp: true },
      );
    }
  }

  function keepModules(
    target: Target,
    id: string,
    madeModules: Extracted["modules"],
  ) {
    for (const made of madeModules) {
      if (target === "server") {
        pages.set(made.id, id);
        if (made.file !== "") {
          modules.set(made.file, made.source);
          freshIslands.set(made.id, made.file);
        }
      } else {
        modules.set(made.file, made.source);
        bodies.set(made.id, made.file);
      }
    }
  }

  const refresh = () => {
    routeCsr = null;
    Object.assign(globalThis, { [CSR_GLOBAL]: routes() });
  };

  return [
    {
      name: "svelte-islands",
      enforce: "pre",
      sharedDuringBuild: true,
      configureServer(server) {
        refresh();
        server.watcher.on("all", (_event, file) => {
          if (!ROUTE_FILE.test(file)) {
            return;
          }
          refresh();
        });
      },
      configResolved(config) {
        root = config.root;
        isServe = config.command === "serve";
        const plugins = config.plugins as Array<Plugin>;
        kit = kitOf(plugins, root);
        const own = plugins.findIndex(
          (plugin) => plugin.name === "svelte-islands",
        );
        const [plugin] = own === -1 ? [] : plugins.splice(own, 1);
        if (plugin == null) {
          return;
        }
        const preprocess = plugins.findIndex(
          (each) => each.name === "vite-plugin-svelte:preprocess",
        );
        const at = preprocess === -1 ? own : preprocess + 1;
        plugins.splice(at, 0, plugin);
        const adopting = plugins.findIndex(
          (each) => each.name === "svelte-islands:static",
        );
        if (adopting > at) {
          const [moved] = plugins.splice(adopting, 1);
          if (moved != null) {
            plugins.splice(at + 1, 0, moved);
          }
        }
      },
      buildStart(this: Context<"buildStart">) {
        const { config, name } = this.environment;
        if (isServe || name !== "client") {
          return;
        }
        isClientBuilt = true;
        if (pages.size === 0) {
          return;
        }
        const [output] = [config.build.rolldownOptions.output ?? {}].flat();
        if (output?.codeSplitting === false) {
          this.warn(
            coded(
              "islands_no_code_splitting",
              "The build doesn't split code, so each island's code stays in the main bundle, and islands on pages with csr = false stay as server HTML. Use the default output.bundleStrategy, \"split\".",
            ),
          );
          return;
        }
        boot = this.emitFile({ type: "chunk", id: BOOT, name: "islands" });
      },
      async resolveId(id) {
        if (id === BOOT) {
          return BOOT_ID;
        }
        if (id === SERVER) {
          return SERVER_ID;
        }
        if (id === CLIENT) {
          return CLIENT_ID;
        }
        if (id === STATIC) {
          return fileURLToPath(new URL("static.svelte", import.meta.url));
        }
        if (id === STYLES) {
          return fileURLToPath(new URL("styles.css", import.meta.url));
        }
        if (id.startsWith(ALIAS)) {
          return `${ALIAS_ID}${id.slice(ALIAS.length)}`;
        }
        if (id.startsWith(SCRIPT)) {
          return `${SCRIPT_ID}${id.slice(SCRIPT.length)}`;
        }
        return own(id);
      },
      async load(this: Context<"load">, id: string) {
        const [bare = id] = id.split("?", 1);
        if (bare === BOOT_ID) {
          return bootSource();
        }
        if (bare === SERVER_ID) {
          return serverModule(this);
        }
        if (bare === CLIENT_ID) {
          return clientSource();
        }
        if (bare.startsWith(ALIAS_ID)) {
          return islandModule(this, bare.slice(ALIAS_ID.length));
        }
        if (bare.startsWith(SCRIPT_ID)) {
          return scriptModule(this, bare.slice(SCRIPT_ID.length));
        }
        const file = own(id);
        const source = file == null ? null : modules.get(file);
        if (file == null || source == null) {
          return null;
        }
        return {
          code: source,
          map: new MagicString(source).generateMap({
            source: file,
            includeContent: true,
            hires: true,
          }),
        };
      },
      transform: {
        filter: {
          id: { include: /\.svelte$/u, exclude: [/node_modules/u, ISLAND] },
        },
        async handler(this: Context<"transform">, code: string, id: string) {
          const target =
            this.environment.config.consumer === "client" ? "client" : "server";
          const name = path.relative(root, id).split(path.sep).join("/");
          const tree =
            code.includes("svelte-islands") ||
            (staticComponents && COMPONENT_IMPORT.test(code))
              ? parseComponent(code, id)
              : null;
          const statics = await staticSites(
            code,
            tree,
            id,
            async (source, importer) => resolveImport(this, source, importer),
            (file) => {
              this.addWatchFile(file);
            },
          );
          sites.set(`${target}:${id}`, { code, root: tree, statics });
          const extracted =
            tree == null
              ? null
              : extract({
                  code,
                  root: tree,
                  filename: id,
                  name,
                  target,
                  isDev: isServe,
                  isShellPage: isShellPage(id),
                  statics: new Set(statics.keys()),
                  allowed: shell.allow,
                });
          if (extracted == null) {
            return null;
          }
          if (
            target === "client" &&
            isServe &&
            extracted.scriptSkipped != null &&
            !skipped.has(name)
          ) {
            explainSkipped(
              this.environment.logger,
              name,
              extracted.scriptSkipped,
            );
          }
          if (extracted.script != null) {
            keepScript(target, id, extracted.script);
          }
          if (target === "client") {
            reportClient(this, extracted.warnings, extracted.inferred);
          }
          keepModules(target, id, extracted.modules);
          return { code: extracted.code, map: extracted.map };
        },
      },
      writeBundle(
        this: Context<"writeBundle">,
        options: Rollup.NormalizedOutputOptions,
        bundle: Rollup.OutputBundle,
      ) {
        const { config, name } = this.environment;
        if (config.consumer !== "client") {
          for (const [file, chunk] of Object.entries(bundle)) {
            if (chunk.type === "chunk" && chunk.code.includes(SENTINEL)) {
              patched.add(path.join(options.dir ?? "", file));
            }
          }
          return;
        }
        if (boot == null || name !== "client") {
          return;
        }
        const files = staticImports(bundle, this.getFileName(boot));
        const scripts: Record<string, Array<string>> = {};
        for (const chunk of Object.values(bundle)) {
          const facade = chunk.type === "chunk" ? chunk.facadeModuleId : null;
          if (facade?.startsWith(SCRIPT_ID) === true) {
            scripts[facade.slice(SCRIPT_ID.length)] = staticImports(
              bundle,
              chunk.fileName,
            ).filter((file) => !files.includes(file));
          }
        }
        for (const file of patched) {
          writeFileSync(
            file,
            withBoot(readFileSync(file, "utf8"), files, scripts),
          );
        }
      },
    },
    {
      name: "svelte-islands:static",
      enforce: "pre",
      transform: {
        filter: {
          id: { include: /\.svelte$/u, exclude: [/node_modules/u, ISLAND] },
        },
        handler(this: Context<"transform">, code: string, id: string) {
          const target =
            this.environment.config.consumer === "client" ? "client" : "server";
          const site = sites.get(`${target}:${id}`);
          sites.delete(`${target}:${id}`);
          if (site == null || site.statics.size === 0) {
            return null;
          }
          return adoptStatics({
            code,
            filename: id,
            root: site.code === code ? site.root : parseComponent(code, id),
            target,
            statics: site.statics,
            host: STATIC,
          });
        },
      },
    },
    {
      name: "svelte-islands:hooks",
      transform: {
        filter: { id: [GENERATED_SERVER, GENERATED_CLIENT, /\.svelte$/u] },
        handler(code: string, id: string) {
          if (id.endsWith(".svelte")) {
            return id === path.join(kit.routes, "+layout.svelte") ||
              KIT_LAYOUT.test(id)
              ? `import ${JSON.stringify(STYLES)};\n${code}`
              : null;
          }
          if (!hooks) {
            return null;
          }
          if (GENERATED_SERVER.test(id)) {
            let wired = rewrite(
              code,
              id,
              /return \{\s*handle,/u,
              () => "return {\n\t\thandle: __islands.handle(handle),",
              "the handle in get_hooks()",
            );
            wired = rewrite(
              wired,
              id,
              /\btransport\s*\};/u,
              () => "transport: __islands.transport(transport)\n\t};",
              "the transport in get_hooks()",
            );
            return `import * as __islands from ${JSON.stringify(SERVER)};\n${wired}`;
          }
          const wired = rewrite(
            code,
            id,
            /transport: ((?:universal_hooks\.transport \|\| )?\{\})/u,
            (_match, group) => `transport: __islands.transport(${group})`,
            "the transport in the hooks",
          );
          return `import * as __islands from ${JSON.stringify(CLIENT)};\n${wired}`;
        },
      },
    },
    {
      name: "svelte-islands:routes",
      apply: "build",
      transform: {
        filter: { code: CSR_DEFINE },
        handler(code: string) {
          const map = `(${JSON.stringify(routes())})`;
          return code.replaceAll(CSR_DEFINE, () => map);
        },
      },
    },
    {
      name: "svelte-islands:shell-build",
      apply: "build",
      async buildApp(builder) {
        const { client } = builder.environments;
        if (client == null || isClientBuilt || pages.size === 0) {
          return;
        }
        client.config.build.rolldownOptions.input = [];
        await builder.build(client);
      },
    },
    {
      name: "svelte-islands:boot",
      apply: "serve",
      transform: {
        filter: { code: SENTINEL },
        handler(this: Context<"transform">, code: string) {
          if (this.environment.config.consumer === "client") {
            return null;
          }
          return withBoot(code, [`@id/__x00__${BOOT_ID.slice(1)}`]);
        },
      },
    },
  ];
}

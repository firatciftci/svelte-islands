import type * as Compiler from "svelte/compiler";
import type { Plugin } from "vite";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { islands } from "#lib/vite.js";

const parsed = vi.hoisted(() => ({ sources: new Array<string>() }));

vi.mock("svelte/compiler", async (importOriginal) => {
  const actual = await importOriginal<typeof Compiler>();
  return {
    ...actual,
    parse: (...args: Parameters<typeof actual.parse>) => {
      parsed.sources.push(args[0]);
      return actual.parse(...args);
    },
  };
});

const PAGE = `<script>
  import { Island } from "svelte-islands";

  let { data } = $props();
  let count = $state(0);
</script>

<Island part={data.rows}>
  {#snippet children(rows)}
    <button onclick={() => count++}>{rows.length} rows, pressed {count}</button>
  {/snippet}
</Island>
`;

const GENERATED_SERVER = `export async function get_hooks() {
	let handle;
	let transport;
	return {
		handle,
		handleFetch,
		handleError,
		init,
		reroute,
		transport
	};
}
`;

const made: Array<string> = [];

afterEach(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function scratch() {
  const dir = mkdtempSync(path.join(tmpdir(), "islands-vite-"));
  made.push(dir);
  return dir;
}

function named(plugins: Array<Plugin>, name: string) {
  const found = plugins.find((plugin) => plugin.name === name);
  if (found == null) {
    throw new Error(`no plugin named ${name}`);
  }
  return found;
}

function call(
  plugin: Plugin,
  hook:
    | "configResolved"
    | "buildStart"
    | "buildApp"
    | "load"
    | "transform"
    | "writeBundle",
  context: object,
  ...args: Array<unknown>
): unknown {
  const found: unknown = plugin[hook];
  const handler =
    typeof found === "function"
      ? found
      : typeof found === "object" && found != null && "handler" in found
        ? found.handler
        : null;
  if (typeof handler !== "function") {
    throw new TypeError(`the plugin has no ${hook} hook`);
  }
  return Reflect.apply(handler, context, args);
}

function built(root: string) {
  const plugins = islands();
  const main = named(plugins, "svelte-islands");
  call(main, "configResolved", {}, { root, command: "build", plugins: [main] });
  return main;
}

function environment(consumer: "client" | "server", codeSplitting = true) {
  return {
    name: consumer === "client" ? "client" : "ssr",
    config: {
      consumer,
      build: {
        rolldownOptions: {
          output: codeSplitting ? {} : { codeSplitting: false },
        },
      },
    },
  };
}

describe("the Vite plugin", () => {
  it("moves itself to right after Svelte's preprocessor", () => {
    const plugins = islands();
    const main = named(plugins, "svelte-islands");
    const order: Array<Plugin> = [
      { name: "kit" },
      main,
      { name: "vite-plugin-svelte:preprocess" },
      { name: "vite-plugin-svelte:compile" },
    ];
    call(
      main,
      "configResolved",
      {},
      { root: "/app", command: "build", plugins: order },
    );
    expect(order.map((plugin) => plugin.name)).toStrictEqual([
      "kit",
      "vite-plugin-svelte:preprocess",
      "svelte-islands",
      "vite-plugin-svelte:compile",
    ]);
  });

  it("gives each island its own module, and leaves files without islands alone", async () => {
    const root = scratch();
    const main = built(root);
    const context = { environment: environment("client"), warn: vi.fn() };
    const page = path.join(root, "src/routes/+page.svelte");
    const result = await call(main, "transform", context, PAGE, page);
    expect(result).toMatchObject({
      code: expect.stringContaining("module=") as string,
    });
    expect(context.warn).not.toHaveBeenCalled();
    expect(
      await call(
        main,
        "transform",
        context,
        "<p>plain</p>",
        path.join(root, "a.svelte"),
      ),
    ).toBeNull();
  });

  it("writes the boot's files into the server build once the client build knows them", async () => {
    const root = scratch();
    const main = built(root);
    const page = path.join(root, "src/routes/+page.svelte");
    await call(
      main,
      "transform",
      { environment: environment("server"), warn: vi.fn() },
      PAGE,
      page,
    );
    const client = {
      environment: environment("client"),
      warn: vi.fn(),
      emitFile: vi.fn(() => "boot-ref"),
      getFileName: (ref: string) =>
        ref === "boot-ref" ? "_app/islands.js" : "",
    };
    call(main, "buildStart", client);
    expect(client.emitFile).toHaveBeenCalledWith(
      expect.objectContaining({ type: "chunk", name: "islands" }),
    );
    const output = path.join(root, "output/server");
    mkdirSync(path.join(output, "chunks"), { recursive: true });
    const server = path.join(output, "chunks/server.js");
    writeFileSync(server, `const BOOT = "__svelte_islands_boot__";\n`);
    call(
      main,
      "writeBundle",
      { environment: environment("server") },
      { dir: output },
      {
        "chunks/server.js": {
          type: "chunk",
          code: readFileSync(server, "utf8"),
          imports: [],
        },
      },
    );
    call(
      main,
      "writeBundle",
      client,
      { dir: path.join(root, "output/client") },
      {
        "_app/islands.js": { type: "chunk", imports: ["_app/shared.js"] },
        "_app/shared.js": { type: "chunk", imports: [] },
        "_app/page.js": {
          type: "chunk",
          fileName: "_app/page.js",
          facadeModuleId: "\0svelte-islands:script:s1",
          imports: ["_app/shared.js", "_app/helper.js"],
        },
        "_app/helper.js": { type: "chunk", imports: [] },
      },
    );
    expect(readFileSync(server, "utf8")).toBe(
      `const BOOT = ${JSON.stringify(
        JSON.stringify({
          files: ["_app/islands.js", "_app/shared.js"],
          scripts: { s1: ["_app/page.js", "_app/helper.js"] },
        }),
      )};\n`,
    );
  });

  it("warns, and emits no boot, when the client build doesn't split code", async () => {
    const root = scratch();
    const main = built(root);
    await call(
      main,
      "transform",
      { environment: environment("server"), warn: vi.fn() },
      PAGE,
      path.join(root, "src/routes/+page.svelte"),
    );
    const client = {
      environment: environment("client", false),
      warn: vi.fn(),
      emitFile: vi.fn(),
    };
    call(main, "buildStart", client);
    expect(client.warn).toHaveBeenCalledWith(
      expect.stringMatching(/^islands_no_code_splitting\n/u),
    );
    expect(client.emitFile).not.toHaveBeenCalled();
  });

  it("says once in dev which islands never hydrate", async () => {
    const root = scratch();
    const plugins = islands();
    const main = named(plugins, "svelte-islands");
    call(
      main,
      "configResolved",
      {},
      { root, command: "serve", plugins: [main] },
    );
    const info = vi.fn();
    const context = {
      environment: { ...environment("client"), logger: { info } },
      warn: vi.fn(),
    };
    const page = path.join(root, "src/routes/+page.svelte");
    const quiet = `<script>\n  import { Island } from "svelte-islands";\n\n  let { data } = $props();\n</script>\n\n<Island part={data.rows}>\n  {#snippet children(rows)}\n    <p>{rows.length} rows</p>\n  {/snippet}\n</Island>\n`;
    await call(main, "transform", context, quiet, page);
    await call(main, "transform", context, quiet, page);
    await call(
      main,
      "transform",
      context,
      PAGE,
      path.join(root, "src/routes/b/+page.svelte"),
    );
    expect(info.mock.calls.map(([line]) => line as string)).toStrictEqual([
      "svelte-islands: src/routes/+page.svelte:7: the island never hydrates, because nothing in it can change",
    ]);
  });

  it("builds the boot on its own when SvelteKit skips the client build", async () => {
    const root = scratch();
    const plugins = islands();
    const main = named(plugins, "svelte-islands");
    const shellBuild = named(plugins, "svelte-islands:shell-build");
    call(main, "configResolved", {}, { root, command: "build", plugins });
    const client = {
      config: { build: { rolldownOptions: { input: { bundle: "a.js" } } } },
    };
    const build = vi.fn(async () => {});
    const builder = { environments: { client }, build };
    await call(shellBuild, "buildApp", {}, builder);
    expect(build).not.toHaveBeenCalled();
    await call(
      main,
      "transform",
      { environment: environment("server"), warn: vi.fn() },
      PAGE,
      path.join(root, "src/routes/+page.svelte"),
    );
    await call(shellBuild, "buildApp", {}, builder);
    expect(build).toHaveBeenCalledWith(client);
    expect(client.config.build.rolldownOptions.input).toStrictEqual([]);
    build.mockClear();
    call(main, "buildStart", {
      environment: environment("client"),
      warn: vi.fn(),
      emitFile: vi.fn(() => "boot-ref"),
    });
    await call(shellBuild, "buildApp", {}, builder);
    expect(build).not.toHaveBeenCalled();
  });

  it("adopts static components, and leaves the rest and static components' own files alone", async () => {
    const root = scratch();
    const lib = path.join(root, "src/lib");
    mkdirSync(lib, { recursive: true });
    writeFileSync(
      path.join(lib, "Card.svelte"),
      `<script lang="ts">\n  import Badge from "./Badge.svelte";\n  const { title }: { title: string } = $props();\n</script>\n\n<h2>{title}</h2><Badge />\n`,
    );
    writeFileSync(path.join(lib, "Badge.svelte"), "<span>new</span>\n");
    writeFileSync(
      path.join(lib, "Counter.svelte"),
      "<script>\n  let count = $state(0);\n</script>\n\n<button onclick={() => count++}>{count}</button>\n",
    );
    const plugins = islands();
    const main = named(plugins, "svelte-islands");
    const adopt = named(plugins, "svelte-islands:static");
    call(main, "configResolved", {}, { root, command: "build", plugins });
    const watched: Array<string> = [];
    const context = (consumer: "client" | "server") => ({
      environment: environment(consumer),
      warn: vi.fn(),
      addWatchFile: (file: string) => {
        watched.push(file);
      },
      resolve: async (source: string, importer: string) => ({
        id: path.resolve(
          path.dirname(importer),
          source.replace("$lib", () => lib),
        ),
      }),
    });
    const page = path.join(root, "src/routes/+page.svelte");
    const code = `<script lang="ts">\n  import Card from "$lib/Card.svelte";\n  import Counter from "$lib/Counter.svelte";\n</script>\n\n<Card title="Hello" />\n<Counter />\n`;
    for (const consumer of ["server", "client"] as const) {
      expect(
        await call(main, "transform", context(consumer), code, page),
      ).toBeNull();
    }
    const client = await call(
      adopt,
      "transform",
      context("client"),
      code,
      page,
    );
    expect(client).toMatchObject({
      code: expect.stringContaining(
        'load={() => import("$lib/Card.svelte")}',
      ) as string,
    });
    expect((client as { code: string }).code).toContain("<Counter />");
    expect(watched).toContain(path.join(lib, "Badge.svelte"));
    expect(
      await call(adopt, "transform", context("server"), code, page),
    ).toMatchObject({
      code: expect.stringContaining("component={Card}") as string,
    });
    const card = path.join(lib, "Card.svelte");
    await call(
      main,
      "transform",
      context("client"),
      readFileSync(card, "utf8"),
      card,
    );
    expect(
      await call(
        adopt,
        "transform",
        context("client"),
        readFileSync(card, "utf8"),
        card,
      ),
    ).toBeNull();
    const off = islands({ staticComponents: false });
    const offMain = named(off, "svelte-islands");
    call(
      offMain,
      "configResolved",
      {},
      { root, command: "build", plugins: off },
    );
    await call(offMain, "transform", context("client"), code, page);
    expect(
      await call(
        named(off, "svelte-islands:static"),
        "transform",
        context("client"),
        code,
        page,
      ),
    ).toBeNull();
  });

  it("parses a component once, and again only after extraction rewrites it", async () => {
    const root = scratch();
    const lib = path.join(root, "src/lib");
    mkdirSync(lib, { recursive: true });
    writeFileSync(path.join(lib, "Card.svelte"), "<h2>card</h2>\n");
    const plugins = islands();
    const main = named(plugins, "svelte-islands");
    const adopt = named(plugins, "svelte-islands:static");
    call(main, "configResolved", {}, { root, command: "build", plugins });
    const context = {
      environment: environment("client"),
      warn: vi.fn(),
      addWatchFile: vi.fn(),
      resolve: async (source: string, importer: string) => ({
        id: path.resolve(
          path.dirname(importer),
          source.replace("$lib", () => lib),
        ),
      }),
    };
    const page = path.join(root, "src/routes/+page.svelte");
    const plain = `<script>\n  import Card from "$lib/Card.svelte";\n</script>\n\n<Card />\n`;
    const island = `<script>\n  import { Island } from "svelte-islands";\n  import Card from "$lib/Card.svelte";\n  let { data } = $props();\n</script>\n\n<Card />\n<Island part={data.rows}>{#snippet children(rows)}<p>{rows.length}</p>{/snippet}</Island>\n`;
    const counts: Array<number> = [];
    for (const code of [plain, island]) {
      parsed.sources.length = 0;
      const extracted = (await call(
        main,
        "transform",
        context,
        code,
        page,
      )) as { code: string } | null;
      const transformed = extracted?.code ?? code;
      await call(adopt, "transform", context, transformed, page);
      const pages = parsed.sources.filter((source) =>
        source.startsWith("<script>"),
      );
      expect(pages).toEqual(
        transformed === code ? [code] : [code, transformed],
      );
      counts.push(pages.length);
    }
    expect(counts).toEqual([1, 2]);
  });

  it("leaves a component it can't parse to Svelte's own error", async () => {
    const plugins = islands();
    const main = named(plugins, "svelte-islands");
    call(
      main,
      "configResolved",
      {},
      { root: scratch(), command: "build", plugins },
    );
    const context = { environment: environment("client"), warn: vi.fn() };
    const broken = `<script>\n  import { Island } from "svelte-islands";\n  import Card from "./Card.svelte";\n</script>\n\n<Card {</p>\n`;
    expect(
      await call(
        main,
        "transform",
        context,
        broken,
        "/app/src/routes/+page.svelte",
      ),
    ).toBeNull();
  });

  it("installs the handle and the transport into Kit's generated modules", () => {
    const hooks = named(islands(), "svelte-islands:hooks");
    const server = call(
      hooks,
      "transform",
      {},
      GENERATED_SERVER,
      "/app/.svelte-kit/generated/build/server.js",
    );
    expect(server).toContain(
      'import * as __islands from "virtual:svelte-islands/server";',
    );
    expect(server).toContain("handle: __islands.handle(handle),");
    expect(server).toContain("transport: __islands.transport(transport)\n\t};");
    for (const [code, inner] of [
      [
        `export const hooks = {\n\ttransport: universal_hooks.transport || {}\n};`,
        "universal_hooks.transport || {}",
      ],
      [`export const hooks = {\n\ttransport: {}\n};`, "{}"],
    ] as const) {
      const client = call(
        hooks,
        "transform",
        {},
        code,
        "/app/.svelte-kit/generated/build/client-optimized/app.js",
      );
      expect(client).toContain(`transport: __islands.transport(${inner})`);
      expect(client).toContain(
        'import * as __islands from "virtual:svelte-islands/client";',
      );
    }
  });

  it("fails the build when Kit's generated modules change shape", () => {
    const hooks = named(islands(), "svelte-islands:hooks");
    expect(() =>
      call(
        hooks,
        "transform",
        {},
        "export async function get_hooks() { return {}; }",
        "/app/.svelte-kit/generated/dev/server.js",
      ),
    ).toThrow(/^islands_kit_changed\n.*SvelteKit \d/u);
  });

  it("leaves Kit's hooks alone with hooks: false, and adds the stylesheet either way", () => {
    for (const hooksOn of [true, false]) {
      const plugins = islands({ hooks: hooksOn });
      const main = named(plugins, "svelte-islands");
      call(
        main,
        "configResolved",
        {},
        { root: "/app", command: "build", plugins },
      );
      const hooks = named(plugins, "svelte-islands:hooks");
      const server = call(
        hooks,
        "transform",
        {},
        GENERATED_SERVER,
        "/app/.svelte-kit/generated/build/server.js",
      );
      expect(server == null).toBe(!hooksOn);
      for (const layout of [
        "/app/src/routes/+layout.svelte",
        "/app/node_modules/@sveltejs/kit/src/runtime/components/layout.svelte",
      ]) {
        expect(call(hooks, "transform", {}, "export default 1;", layout)).toBe(
          'import "virtual:svelte-islands/styles.css";\nexport default 1;',
        );
      }
      expect(
        call(hooks, "transform", {}, "", "/app/src/routes/a/+layout.svelte"),
      ).toBeNull();
    }
  });

  it("builds the handle from the plugin's options, the base path, and src/islands.server", async () => {
    const root = scratch();
    mkdirSync(path.join(root, "src"), { recursive: true });
    writeFileSync(
      path.join(root, "src/islands.server.ts"),
      "export const store = null;\n",
    );
    const plugins = islands({ speculation: "prerender", inline: 100 });
    const main = named(plugins, "svelte-islands");
    const kit = {
      name: "vite-plugin-sveltekit-setup",
      api: {
        options: {
          paths: { base: "/docs" },
          files: { src: path.join(root, "src") },
        },
      },
    };
    call(
      main,
      "configResolved",
      {},
      { root, command: "build", plugins: [kit, ...plugins] },
    );
    const server = String(
      await call(
        main,
        "load",
        { environment: environment("server") },
        "\0svelte-islands:server",
      ),
    );
    expect(server).toContain(
      `import * as app from ${JSON.stringify(path.join(root, "src/islands.server.ts"))};`,
    );
    expect(server).toContain('"speculation":"prerender"');
    expect(
      server.split("\n").find((line) => line.includes("islandsHandle({")),
    ).not.toContain('"inline"');
    expect(server).toContain('{"inline":100,"prefix":"/docs/_parts/"}');
    const client = String(
      await call(
        main,
        "load",
        { environment: environment("client") },
        "\0svelte-islands:client",
      ),
    );
    expect(client).toContain('{"inline":100,"prefix":"/docs/_parts/"}');
    expect(client).not.toContain("speculation");
  });

  it("answers an island it has no code for with a coded error", async () => {
    const main = built(scratch());
    const code = await call(
      main,
      "load",
      { environment: environment("client"), load: vi.fn() },
      "\0svelte-islands:island:unknown",
    );
    expect(code).toContain("islands_missing_code");
    expect(code).toContain('"unknown"');
  });
});

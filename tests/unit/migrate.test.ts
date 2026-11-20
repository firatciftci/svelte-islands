import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  planServer,
  planUniversal,
  run,
  sourceFile,
  withOptions,
} from "#lib/migrate.js";

describe("the server hooks", () => {
  it("removes a handle that only installed the library", () => {
    expect(
      planServer(`import { handle as islands } from "svelte-islands/server";

export const handle = islands();
`),
    ).toStrictEqual({ kind: "zero", hooks: null, islands: null, settings: [] });
  });

  it("moves the store to src/islands.server and the settings to the plugin", () => {
    const plan = planServer(`import { REDIS_URL } from "$app/env/private";
import { Redis } from "ioredis";
import { compressed, redisStore } from "svelte-islands/stores";
import { handle as islands } from "svelte-islands/server";

const client = new Redis(REDIS_URL);

export const handle = islands({ store: compressed(redisStore(client)), memory: 16 * 1024 * 1024, speculation: "prerender" });
`);
    expect(plan).toStrictEqual({
      kind: "zero",
      hooks: null,
      islands: `import { REDIS_URL } from "$app/env/private";
import { Redis } from "ioredis";
import { compressed, redisStore } from "svelte-islands/stores";

const client = new Redis(REDIS_URL);

export const store = compressed(redisStore(client));
`,
      settings: [
        ["memory", "16 * 1024 * 1024"],
        ["speculation", '"prerender"'],
      ],
    });
  });

  it("re-exports a store the file imports", () => {
    expect(
      planServer(`import { store } from "#store";
import { handle as islands } from "svelte-islands/server";

export const handle = islands({ store, viewTransitions: true });
`),
    ).toStrictEqual({
      kind: "zero",
      hooks: null,
      islands: `import { store } from "#store";

export { store };
`,
      settings: [["viewTransitions", "true"]],
    });
  });

  it("unwraps sequence() and keeps the app's own handle", () => {
    const plan = planServer(`import type { Handle } from "@sveltejs/kit";
import { sequence } from "@sveltejs/kit/hooks";
import { handle as islands } from "svelte-islands/server";
import { store } from "$lib/store";

const app: Handle = async ({ event, resolve }) => resolve(event);

export const handle = sequence(islands({ store, vary: (event) => event.locals.locale }), app);

export const handleError = () => {};
`);
    expect(plan).toStrictEqual({
      kind: "zero",
      hooks: `import type { Handle } from "@sveltejs/kit";
import { store } from "$lib/store";

const app: Handle = async ({ event, resolve }) => resolve(event);

export const handle = app;

export const handleError = () => {};

export const islandsStore = store;
export const islandsVary = (event) => event.locals.locale;
`,
      islands: `export {
  islandsStore as store,
  islandsVary as vary,
} from "./hooks.server";
`,
      settings: [],
    });
  });

  it("keeps sequence() when it has other handles", () => {
    const plan = planServer(`import { sequence } from "@sveltejs/kit/hooks";
import { handle as islands } from "svelte-islands/server";

export const handle = sequence(islands(), one, two);
`);
    expect(plan.kind === "zero" ? plan.hooks : null).toContain(
      "export const handle = sequence(one, two);",
    );
  });

  it.each([
    [
      "an option it doesn't know",
      "export const handle = islands({ extra: 1 });",
    ],
    [
      "a setting that isn't constant",
      "export const handle = islands({ memory: size });",
    ],
    [
      "options that aren't an object",
      "export const handle = islands(options);",
    ],
    ["two calls", "export const handle = islands(); const other = islands();"],
    ["a wrapper", "export const handle = wrap(islands());"],
  ])("leaves the file alone with %s", (_, line) => {
    expect(
      planServer(
        `import { handle as islands } from "svelte-islands/server";\n${line}\n`,
      ).kind,
    ).toBe("manual");
  });

  it("does nothing to a file without the library", () => {
    expect(planServer("export const handle = () => {};\n")).toStrictEqual({
      kind: "none",
    });
  });
});

describe("the universal hooks", () => {
  it("removes a transport that only installed the library", () => {
    expect(
      planUniversal(`import { islands } from "svelte-islands";

export const transport = islands({ prefix: "/docs/_parts/" });
`),
    ).toStrictEqual({ kind: "zero", hooks: null, settings: [] });
  });

  it("keeps the app's own codecs, and moves inline to the plugin", () => {
    expect(
      planUniversal(`import { islands } from "svelte-islands";
import { codecs } from "$lib/codecs";

export const transport = islands({ codecs, inline: 100 });
`),
    ).toStrictEqual({
      kind: "zero",
      hooks: `import { codecs } from "$lib/codecs";

export const transport = codecs;
`,
      settings: [["inline", "100"]],
    });
  });

  it("leaves a transport it can't follow alone", () => {
    expect(
      planUniversal(`import { islands } from "svelte-islands";
export const transport = islands(make());
`).kind,
    ).toBe("manual");
  });
});

describe("the Vite config", () => {
  const CONFIG = `import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [sveltekit()] });
`;

  it("adds the plugin with the moved settings", () => {
    expect(withOptions(CONFIG, [["memory", "1024"]])).toContain(
      "plugins: [sveltekit(), islands({ memory: 1024 })]",
    );
  });

  it("merges settings into an existing call", () => {
    const empty = `import { islands } from "svelte-islands/vite";\nexport default { plugins: [islands()] };\n`;
    expect(withOptions(empty, [["hooks", "false"]])).toContain(
      "islands({ hooks: false })",
    );
    const set = `import { islands } from "svelte-islands/vite";\nexport default { plugins: [islands({ inline: 10 })] };\n`;
    expect(withOptions(set, [["memory", "1"]])).toContain(
      "islands({ memory: 1, inline: 10 })",
    );
    expect(withOptions(empty, [])).toBeNull();
  });

  it("finds a call the config makes conditionally", () => {
    const conditional = `import { islands } from "svelte-islands/vite";\nexport default { plugins: [isSplit && islands()] };\n`;
    expect(withOptions(conditional, [["viewTransitions", "true"]])).toContain(
      "isSplit && islands({ viewTransitions: true })",
    );
  });

  it("leaves a config alone that imports islands() from somewhere else", () => {
    const local = `import { sveltekit } from "@sveltejs/kit/vite";\nimport { islands } from "../src/lib/vite.ts";\nexport default { plugins: [sveltekit(), islands()] };\n`;
    expect(() => withOptions(local, [])).toThrow("already calls islands()");
    expect(() => withOptions(local, [["viewTransitions", "true"]])).toThrow(
      "add these options to islands(): { viewTransitions: true }",
    );
  });
});

describe("source files", () => {
  it("moves the advanced functions, and removes the stylesheet import", () => {
    expect(
      sourceFile(
        `<script lang="ts">
  import "svelte-islands/styles.css";
  import { Island, peek, type Part, unroll } from "svelte-islands";
</script>
`,
        true,
      ),
    ).toBe(`<script lang="ts">
  import { Island, type Part } from "svelte-islands";
  import { peek, unroll } from "svelte-islands/advanced";
</script>
`);
    expect(sourceFile(`import { Island } from "svelte-islands";\n`)).toBeNull();
    expect(
      sourceFile('const SAMPLE = `import "svelte-islands/styles.css";`;\n'),
    ).toBeNull();
    expect(sourceFile('import type { Want } from "svelte-islands";\n')).toBe(
      'import type { Want } from "svelte-islands/advanced";\n',
    );
  });
});

describe("the migrate command", () => {
  const made: Array<string> = [];

  afterEach(async () => {
    for (const dir of made.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function app(files: Record<string, string>) {
    const root = await mkdtemp(join(tmpdir(), "islands-migrate-"));
    made.push(root);
    const entries = Object.entries({ "package.json": "{}", ...files });
    for (const [name, text] of entries) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), text);
    }
    return root;
  }

  function output() {
    const lines: Array<string> = [];
    return {
      lines,
      io: {
        out: (line: string) => {
          lines.push(line);
        },
        err: (line: string) => {
          lines.push(line);
        },
      },
    };
  }

  const ONE = {
    "vite.config.ts": `import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";
import { islands } from "svelte-islands/vite";

export default defineConfig({ plugins: [sveltekit(), islands()] });
`,
    "src/hooks.ts": `import { islands } from "svelte-islands";

export const transport = islands();
`,
    "src/hooks.server.ts": `import { env } from "cloudflare:workers";
import { r2Store } from "svelte-islands/stores";
import { handle as islands } from "svelte-islands/server";

export const handle = islands({ store: r2Store(() => env.PARTS), memory: 16 * 1024 * 1024 });
`,
    "src/routes/+layout.svelte": `<script>
  import "svelte-islands/styles.css";

  const { children } = $props();
</script>

{@render children()}
`,
    "src/routes/+page.svelte": `<script>
  import { Island, peek } from "svelte-islands";
</script>
`,
  };

  it("moves a 1.x app to zero-config setup, and is safe to run again", async () => {
    const root = await app(ONE);
    const first = output();
    expect(await run([root], first.io)).toBe(0);
    expect(
      first.lines.toSorted((left, right) =>
        left < right ? -1 : Number(left > right),
      ),
    ).toStrictEqual([
      "created: src/islands.server.ts",
      "deleted: src/hooks.server.ts",
      "deleted: src/hooks.ts",
      "updated: src/routes/+layout.svelte",
      "updated: src/routes/+page.svelte",
      "updated: vite.config.ts",
    ]);
    expect(existsSync(join(root, "src/hooks.ts"))).toBe(false);
    expect(await readFile(join(root, "src/islands.server.ts"), "utf8")).toBe(
      `import { env } from "cloudflare:workers";
import { r2Store } from "svelte-islands/stores";

export const store = r2Store(() => env.PARTS);
`,
    );
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toContain(
      "islands({ memory: 16 * 1024 * 1024 })",
    );
    expect(
      await readFile(join(root, "src/routes/+layout.svelte"), "utf8"),
    ).not.toContain("styles.css");
    expect(
      await readFile(join(root, "src/routes/+page.svelte"), "utf8"),
    ).toContain('import { peek } from "svelte-islands/advanced";');
    const second = output();
    expect(await run([root], second.io)).toBe(0);
    expect(second.lines).toStrictEqual([
      "Nothing to change: the app already looks like 2.0.",
    ]);
  });

  it("keeps hooks it can't follow, and turns the plugin's hooks off", async () => {
    const root = await app({
      ...ONE,
      "src/hooks.server.ts": `import { handle as islands } from "svelte-islands/server";

export const handle = custom(islands());
`,
    });
    const lines = output();
    expect(await run([root], lines.io)).toBe(0);
    expect(lines.lines[0]).toBe(
      "note: src/hooks.server.ts stays as it is, because the handle isn't exported directly or through sequence()",
    );
    expect(await readFile(join(root, "src/hooks.server.ts"), "utf8")).toContain(
      'import { islandsHandle as islands } from "svelte-islands/server";',
    );
    expect(await readFile(join(root, "src/hooks.ts"), "utf8")).toContain(
      'import { islandsTransport as islands } from "svelte-islands";',
    );
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toContain(
      "islands({ hooks: false })",
    );
  });

  it("keeps the hooks when src/islands.server already exists", async () => {
    const root = await app({
      ...ONE,
      "src/islands.server.ts": 'export const key = "secret";\n',
    });
    const lines = output();
    expect(await run([root], lines.io)).toBe(0);
    expect(lines.lines[0]).toBe(
      "note: src/hooks.server.ts stays as it is, because src/islands.server.ts already exists, and the store would have to move into it",
    );
    expect(await readFile(join(root, "src/hooks.server.ts"), "utf8")).toContain(
      "r2Store(() => env.PARTS)",
    );
    expect(await readFile(join(root, "src/islands.server.ts"), "utf8")).toBe(
      'export const key = "secret";\n',
    );
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toContain(
      "islands({ hooks: false })",
    );
  });

  it("needs a package.json", async () => {
    const root = await app({});
    const lines = output();
    expect(await run([join(root, "src")], lines.io)).toBe(2);
  });
});

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { islandsServer, run, vite } from "#lib/init.js";

function isValid(code: string) {
  const { diagnostics = [] } = ts.transpileModule(code, {
    reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.ESNext },
  });
  return diagnostics.length === 0;
}

describe("init's store", () => {
  it("writes a Redis store into a new file", () => {
    const after = islandsServer(null, "redis") ?? "";
    expect(isValid(after)).toBe(true);
    expect(after).toContain('import { Redis } from "ioredis";');
    expect(after).toContain(
      "export const store = compressed(redisStore(client,",
    );
  });

  it("adds an R2 store to a file that has other exports, once", () => {
    const before = `import { lookup } from "$lib/server/locale";\n\nexport const vary = (event) => lookup(event);\n`;
    const after = islandsServer(before, "r2") ?? "";
    expect(isValid(after)).toBe(true);
    expect(after).toContain(
      'import { lookup } from "$lib/server/locale";\nimport { env } from "cloudflare:workers";',
    );
    expect(after).toContain("export const store = r2Store(() => env.PARTS);");
    expect(islandsServer(after, "r2")).toBeNull();
  });

  it("picks a client name the file doesn't use", () => {
    const after =
      islandsServer(
        `const client = "web";\nexport const vary = () => client;\n`,
        "redis",
      ) ?? "";
    expect(after).toContain("const client2 = new Redis(REDIS_URL);");
  });

  it("writes nothing without a store", () => {
    expect(islandsServer(null, "none")).toBeNull();
  });
});

describe("init's plugin", () => {
  it("gives the plugin more memory for an R2 store", () => {
    expect(
      vite(
        `import { sveltekit } from "@sveltejs/kit/vite";\nexport default { plugins: [sveltekit()] };\n`,
        "r2",
      ),
    ).toContain("islands({ memory: 16 * 1024 * 1024 })");
  });
});

describe("init in an app", () => {
  it("writes the store it's asked for", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "islands-init-"));
    try {
      await writeFile(path.join(root, "package.json"), "{}");
      await writeFile(
        path.join(root, "vite.config.js"),
        `import { sveltekit } from "@sveltejs/kit/vite";\n\nexport default { plugins: [sveltekit()] };\n`,
      );
      const lines: Array<string> = [];
      const io = {
        out: (line: string) => {
          lines.push(line);
        },
        err: () => {},
      };
      expect(await run([root, "--store", "r2"], io)).toBe(0);
      expect(
        await readFile(path.join(root, "src/islands.server.js"), "utf8"),
      ).toContain("r2Store(() => env.PARTS)");
      expect(lines.at(-1)).toContain("bound as PARTS");
      expect(await run([root, "--store", "s3"], io)).toBe(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

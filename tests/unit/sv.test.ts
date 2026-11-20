import { describe, expect, it } from "vitest";
// eslint-disable-next-line no-restricted-imports
import { withPlugin } from "../../packages/sv/src/index.ts";

describe("the sv add-on", () => {
  it("adds the plugin after sveltekit()", () => {
    const config = withPlugin(`import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [sveltekit()] });
`);
    expect(config).toContain('import { islands } from "svelte-islands/vite";');
    expect(config).toMatch(/plugins: \[\s*sveltekit\(\),\s*islands\(\)\s*\]/u);
  });

  it("adds the plugin to a config without defineConfig", () => {
    const config = withPlugin(`import { sveltekit } from "@sveltejs/kit/vite";

export default { plugins: [sveltekit()] };
`);
    expect(config).toMatch(/plugins: \[\s*sveltekit\(\),\s*islands\(\)\s*\]/u);
  });

  it("leaves a config that already has the plugin alone", () => {
    expect(
      withPlugin(`import { sveltekit } from "@sveltejs/kit/vite";
import { islands } from "svelte-islands/vite";

export default { plugins: [sveltekit(), islands()] };
`),
    ).toBe(false);
  });
});

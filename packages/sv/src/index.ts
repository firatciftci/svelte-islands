import { transforms } from "@sveltejs/sv-utils";
import { defineAddon, defineAddonOptions } from "sv";

const PLUGIN = "svelte-islands/vite";

const addPlugin = transforms.script(({ ast, js }) => {
  js.imports.addNamed(ast, { imports: ["islands"], from: PLUGIN });
  js.vite.addPlugin(ast, { code: "islands()", mode: "append" });
});

export function withPlugin(config: string) {
  return config.includes(PLUGIN) ? false : addPlugin(config);
}

export default defineAddon({
  id: "svelte-islands",
  options: defineAddonOptions().build(),
  setup: ({ isKit, unsupported }) => {
    if (!isKit) {
      unsupported("svelte-islands needs SvelteKit");
    }
  },
  run: ({ sv, file }) => {
    sv.dependency("svelte-islands", "^2.0.0");
    sv.file(file.viteConfig, withPlugin);
  },
  nextSteps: () => [
    "Wrap a heavy value in part() in a server load, then render it with <Island>: https://firatciftci.github.io/svelte-islands/docs/getting-started/setup",
  ],
});

import { transforms } from "@sveltejs/sv-utils";
import { defineAddon, defineAddonOptions } from "sv";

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
    sv.file(
      file.viteConfig,
      transforms.script(({ ast, js }) => {
        js.imports.addNamed(ast, {
          imports: ["islands"],
          from: "svelte-islands/vite",
        });
        js.vite.addPlugin(ast, { code: "islands()", mode: "append" });
      }),
    );
  },
  nextSteps: () => [
    "Wrap a heavy value in part() in a server load, then render it with <Island>: https://firatciftci.github.io/svelte-islands/docs/getting-started/setup",
  ],
});

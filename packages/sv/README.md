# @svelte-islands/sv

The [sv](https://svelte.dev/docs/cli) add-on for [svelte-islands](https://firatciftci.github.io/svelte-islands/):

```sh
npx sv add @svelte-islands/sv
```

It adds `svelte-islands` to your dependencies, and `islands()` to the plugins in your Vite config, after `sveltekit()`:

```ts
/// file: vite.config.ts
import { sveltekit } from "@sveltejs/kit/vite";
import { islands } from "svelte-islands/vite";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [sveltekit(), islands()] });
```

That's all the setup svelte-islands needs. If the plugin is already there, the add-on leaves the config alone, and it only works in SvelteKit projects.

From here, [the setup guide](https://firatciftci.github.io/svelte-islands/docs/getting-started/setup) shows how to wrap a value in `part()` and render it with `<Island>`.

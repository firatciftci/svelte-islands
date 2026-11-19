# svelte-islands

Islands for SvelteKit: content-addressed page data, server HTML adopted without hydration, and skeletons learned from your own markup.

```svelte
<Island part={data.products} hydrate="visible">
  {#snippet children(products)}
    <ProductTable {products} />
  {/snippet}
</Island>
```

The table renders on the server, so its HTML is in the page from the start. But the browser will not download `data.products`, or hydrate the table, until the table comes into view.

A SvelteKit page sends your `load` data twice: once as HTML, and once as serialized data so that the page can hydrate. For a page with a long table, map, or chart, the serialized copy can run to several megabytes, and the browser has to parse all of it before anything responds to a click.

svelte-islands takes that copy out of the page. Each value is stored under a hash of its contents at its own URL, so browsers and CDNs can keep it forever. While it's on its way, the island shows a skeleton that the library learned from what the island rendered last time.

## Beyond the data

The data is where most of the weight is, but 2.0 also limits the other costs of an island:

- the Vite plugin, which the setup step adds, gives each island its own chunk of code, so the code loads with the island's data
- `render="streamed"` lets a slow value arrive after the rest of the page, with a skeleton until it does ([streamed islands](docs/20-core-concepts/20-islands.md#streamed))
- `render="fresh"` fills in what's different for each visitor (a name, a basket) on a page you cache for everyone, with one small request that renders only that island ([fresh islands](docs/20-core-concepts/90-fresh-islands.md))
- components that can never change render as plain HTML, so the browser adopts their markup without hydrating it, and their code stays out of the first load ([static components](docs/20-core-concepts/95-static-components.md))
- a page with `export const csr = false` still gets working islands, and its script runs once in the browser, so the islands share live state ([shell pages](docs/20-core-concepts/80-shell-pages.md))

## When it won't help

A page that is already small has nothing to gain, because a value of 4,096 characters or less stays in the page.

Islands also make the work happen later, and often never. They do not make it smaller, so a component with 10,000 elements takes just as long to hydrate when someone finally clicks on it. There are [separate tools](https://firatciftci.github.io/svelte-islands/docs/long-content/long-lists) for that.

## Getting started

You'll need SvelteKit 3 and Svelte 5.57 or later. Install the package:

```sh
npm install svelte-islands
```

Then add the Vite plugin to `vite.config.ts`, next to `sveltekit()`:

```ts
/// file: vite.config.ts
import { sveltekit } from "@sveltejs/kit/vite";
import { islands } from "svelte-islands/vite";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [sveltekit(), islands()] });
```

That's the whole setup. The plugin installs the server handle and the transport, and it adds the stylesheet, so your hooks and layouts don't change. [Setup](docs/10-getting-started/20-setup.md) covers the details, and `npx svelte-islands init` makes the same edit for you.

Nothing on your pages changes until you make your first island. Wrap a heavy value in your server `load` function...

```ts
import { part } from "svelte-islands/server";

export async function load() {
  return { products: part("catalog.products", await getProducts()) };
}
```

...and render it with `Island`, as in the example at the top.

## Documentation

The [docs](https://firatciftci.github.io/svelte-islands/) have live demos, a [tutorial](https://firatciftci.github.io/svelte-islands/docs/getting-started/tutorial) that builds a product page step by step, and [worked examples](https://firatciftci.github.io/svelte-islands/docs/examples/comments) that go from a comment thread to running at scale. You can read the same pages [in this repository](docs). If you already have a page you want to move, start with [Moving a page to islands](docs/70-appendix/10-migrating.md).

If you work with a coding agent, it can read the docs as [`llms.txt`](https://firatciftci.github.io/svelte-islands/llms.txt), and look at your pages through `svelte-islands mcp`. See [Coding agents](docs/50-tooling/50-agents.md) for details.

## Status

svelte-islands 2.0 is the current release. If you're upgrading from 1.x, run `npx svelte-islands migrate`, which moves your hooks and settings, and then review the diff. It was built for [electionsarchive.com](https://electionsarchive.com), where a single page can hold tens of thousands of rows, but nothing in it is specific to that site.

## Credits

Several features follow [Mochi](https://github.com/khromov/mochi) by Stanislav Khromov and [Astro](https://astro.build), and the [credits](docs/70-appendix/80-credits.md) list which ones.

## License

[MIT](LICENSE)

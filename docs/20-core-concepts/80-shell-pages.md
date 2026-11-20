---
title: Shell pages
description: A page with csr = false has no SvelteKit client, but its script runs once in the browser and its islands share live state with it. Covers when the script falls back, what an island gets from the page, which contexts cross over, what can't cross, and navigation and speculation.
---

A page with `export const csr = false` has no SvelteKit client. Nothing in the browser routes or hydrates the page, but the page's own script still runs, once, and its islands boot on it. The page is light to send, and its islands share live state, as islands on a SvelteKit page do.

```ts
/// file: src/routes/shell/+page.server.ts
import { part } from "svelte-islands/server";
import { getProducts } from "#lib/server/catalog.js";

export const csr = false;

export const load = async () => ({
  products: part("shell.products", await getProducts()),
});
```

```svelte
<!--- file: src/routes/shell/+page.svelte --->
<script>
  import { Island } from "svelte-islands";

  const { data } = $props();
  let count = $state(0);
</script>

<Island part={data.products}>
  {#snippet children(products)}
    <button onclick={() => count++}>
      {products.length} products, pressed {count} times
    </button>
  {/snippet}
</Island>
```

The `count` in the island is the page's own `count`. The script runs in the browser, so the button changes the value the script holds.

Shell pages need the [Vite plugin](70-vite-plugin.md). The plugin gives each island code that the boot can load, and it compiles the page's script for the boot. Without it, the page sends no boot at all, and its islands stay as server HTML.

The plugin finds shell pages by reading `csr` from each route's `+page` and `+layout` files when it starts, and again when they change. It follows the same rules as SvelteKit: a `+page.ts` wins over a `+page.server.ts`, and a page inherits from its layouts. When the value isn't a plain `true` or `false` (`export const csr = dev`, for example), or the route uses a [layout reset](https://svelte.dev/docs/kit/advanced-routing#Advanced-layouts-@page), the server looks at the page's HTML instead. It treats the page as a shell page if SvelteKit's client script is missing.

## The page's script

The plugin compiles the page's instance script into a component with no markup of its own. The boot mounts that component in the browser, with the page's `data`, `form`, and `params` as props, and the script runs once however many islands the page has.

Side effects in the script run in the browser, too. Timers, fetches, and listeners all start there, which is the point, and also a change from 1.x, where a page's script never ran in the browser at all. The ESLint rule in [`svelte-islands/eslint`](../50-tooling/20-eslint.md) flags `$app/navigation` and `$app/forms` imports on these pages, since those need SvelteKit's client, and an import of either sends the script back to the fallback below.

In the script, `$app/state` reads the page's `data`, `params`, `url`, `form`, `status`, and `route` from the boot data, so `page.params` matches what the server rendered.

## When the script falls back

The script doesn't run, and the islands get 1.x's behavior, when:

- the page has no script
- its module script has `export const islandsScript = false`
- it uses `bind:this`, since the page's markup doesn't exist in the browser
- it imports `$app/navigation`, `$app/forms`, or `$app/server`, a private `$env` module, or a server-only module (a path with a `/server/` segment, or a file named `.server.`)
- its script uses a package other than `svelte`, `svelte-islands`, `$app/environment`, `$app/state`, or `$env/static/public`, and the app hasn't listed that package in `shell.allow`
- its script uses `await` outside a function
- the page's data can't be serialized, which the server logs as [`islands_shell_script`](../70-appendix/25-errors.md#islands_shell_script)

The dev server logs the reason for each page that falls back. To keep a page's script out of the browser on purpose, set `islandsScript` in the page's module script:

```svelte
<!--- file: src/routes/shell/+page.svelte --->
<script module>
  export const islandsScript = false;
</script>
```

The script can import the app's own modules (relative paths, `$lib`, and `#` imports) along with the packages above. Other packages keep the script on the server by default, because a page with `csr = false` may import code that only works there, such as `node:fs` or a database client, and that code would break the browser build. A package that only the markup uses doesn't count, since the compiled script leaves it out.

To let the script use a package that runs in the browser, list it in the plugin's settings:

```ts
/// file: vite.config.ts
import { sveltekit } from "@sveltejs/kit/vite";
import { islands } from "svelte-islands/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [sveltekit(), islands({ shell: { allow: ["date-fns"] } })],
});
```

An entry covers the package and its subpaths, so `"date-fns"` covers `date-fns/locale` too.

The plugin checks only the page's own imports. A `$lib` module that imports `node:fs` still reaches the browser, so give a module like that a `.server` name, or set `islandsScript = false` on the page.

## What an island gets

When the script runs, an island reads the page's values from the script itself. The islands on a page share one live copy of each value, so two islands that read `count` start from the same number, and pressing a button in one moves the other as well. A value from around an island, such as an item of an `{#each}` block, stays with that island. An island that still shows server-rendered HTML picks up the new value once it wakes.

The boot sends the whole page `data`, along with `form` and `params`, because the script needs them. A plain value that `load` returns therefore ends up in the page's HTML, whether or not an island reads it. Make a large value a [part](10-parts.md) instead, which keeps it out of the page.

When the script falls back, the server takes a snapshot of each page value an island reads and sends it with the page, once for each component. The page doesn't run again, so those values never change on the server's side. An island that still shows server-rendered HTML picks up the new value once it wakes.

## Contexts that cross

A context set in the page's script reaches the islands that read one of the page's live values, whatever its key is, because the script and the islands run in the same browser.

For the fallback, and for any context the server sets, the key has to survive serialization. A context reaches an island only when its key is a string, a `Symbol.for()` symbol, or a key made with `context()` from svelte-islands. Use `context()` for a key an island needs:

```ts
/// file: src/lib/theme.ts
import { context } from "svelte-islands";

export const [getTheme, setTheme] = context<"light" | "dark">("theme");
```

The page calls `setTheme("dark")` in its script, and a component inside the island calls `getTheme()` when it initializes.

A server-set context doesn't cross when its key is a `Symbol()` that isn't registered with `Symbol.for()`, or when its value holds a function or can't be serialized. In development, a warning names the island and the contexts it lost. In production, the context is dropped without a message.

## What can't cross

Functions can't cross to an island that gets a copy of the page. When the script runs, a function it declares works in the page's islands, so this helper needs no change:

```svelte
<script>
  import { Island } from "svelte-islands";

  const { data } = $props();

  function shout(text) {
    return text.toUpperCase();
  }
</script>

<Island part={data.rows}>
  {#snippet children(rows)}
    <p>{shout(rows[0].name)}</p>
  {/snippet}
</Island>
```

If the script falls back, for example because the page sets `islandsScript = false`, the same code fails. The island gets a copy of `shout`, and the browser has no copy of a function. In development, the page fails with this message:

```
islands_shell_value
The island for part("shell.function") reads `shout` from the page, and it holds a function. On a page with csr = false, an island gets a copy of each page value it reads, so `shout` can't reach it. Define it in a module the island imports, or move it inside the island's snippet.
https://firatciftci.github.io/svelte-islands/docs/appendix/errors#islands_shell_value
```

Move the function into a module the island imports, so the island's code has its own copy:

```ts
/// file: src/lib/text.ts
export function shout(text: string) {
  return text.toUpperCase();
}
```

Other values the serializer can't handle fail the same way in the fallback, with the message saying the value "can't be serialized". In production, the error is logged with `console.error`, and the island is left out. Its server HTML stays where it is, without hydrating, and the page and its other islands still work.

SvelteKit's client modules don't run on a shell page. In an island's snippet, `$app/state` holds placeholder values, such as `url`, because nothing fills it in. Read a page value in the script, where `$app/state` is real, or pass what an island needs through its part, or as a page value.

The boot imports `src/hooks.ts` when that file exists, so the codecs in its `transport` export decode the page's payload in the browser.

## Navigation and speculation

Links from a shell page are document navigations. The browser loads the next page from scratch, because no router intercepts the click. To make that faster, pass `speculation` and `viewTransitions` to the Vite plugin:

```ts
/// file: vite.config.ts
import { sveltekit } from "@sveltejs/kit/vite";
import { islands } from "svelte-islands/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    sveltekit(),
    islands({ speculation: "prefetch", viewTransitions: true }),
  ],
});
```

`speculation` adds a Speculation Rules script to each shell page. With `"prefetch"`, the browser fetches a same-origin page when a link is hovered. With `"prerender"`, it renders the page in the background instead. The rule covers every link on the site, except links with `download`, links with `rel~='external'`, and links with `data-sveltekit-preload-data="false"`. Pages with SvelteKit's client get no rule, because SvelteKit preloads links itself. A prerendered page costs the browser more than a prefetched one, and a visitor who hovers a link and never clicks still pays for it.

`viewTransitions: true` adds a style rule, `@view-transition { navigation: auto }`, to every page the handle renders, SvelteKit pages included. Where the browser supports cross-document View Transitions, it animates from one page to the next.

When the script runs, the page's `data` is in the page's HTML, as described above. When it falls back, an island gets only the page values its snippet reads, the contexts above, and its part, and SvelteKit's own request context, which holds the rest of the page's `data`, stays on the server.

For content that depends on the visitor, on a page you'd like to cache, see [Fresh islands](90-fresh-islands.md).

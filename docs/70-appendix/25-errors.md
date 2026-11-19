---
title: Errors and warnings
description: What each svelte-islands error and warning code means, why it happens, and how to fix it.
---

Every error and warning from svelte-islands starts with a code and ends with a link to that code's section below:

```
islands_part_after_cookies
part("account") was made during a request that read cookies. Parts are served from a public, immutable URL. If this value differs per visitor, pass { private: true }. If it doesn't, pass warnOnCookies: false to islands() in vite.config.ts.
https://firatciftci.github.io/svelte-islands/docs/appendix/errors#islands_part_after_cookies
```

The codes don't change between versions, so you can search for them in your logs.

## `islands_private_in_public`

Thrown on the server when a private part is inside a public part. The public part's JSON would include the private value, and anyone with its URL could read it. Make the outer part private too, or return the private part next to it rather than inside it. See [private data](../60-best-practices/10-private-data.md).

## `islands_tbody_needs_server`

Thrown when an island with `as="tbody"` doesn't use `render="server"`. A `<tbody>` can only hold rows, so the island's rows have to be in the page's HTML from the start — a skeleton in their place would end up outside the table. Use `render="server"`, which [long tables](../30-long-content/20-long-tables.md) shows.

## `islands_part_after_cookies`

Logged in development when a request reads cookies and then makes a part without `private: true`. Public parts are stored and served to everyone, so a value that depends on the cookie would reach other visitors. Pass `{ private: true }` if the value differs per visitor. If it doesn't, pass `warnOnCookies: false` to `islands()` in `vite.config.ts`. See [private data](../60-best-practices/10-private-data.md).

## `islands_await_while_rendering`

Logged in development when an island's content uses `await` while the server renders it. The server renders islands synchronously, so the island is rendered in the browser instead, and the page's HTML doesn't include it. Load that data in `load` and put it in the part, so the island has it when it renders.

## `islands_shell_value`

An island on a page with `csr = false` reads a page value that can't be serialized, such as a function. An island on a [shell page](../20-core-concepts/80-shell-pages.md) gets a copy of each page value it reads, sent with the page as JSON. Define the value in a module the island imports, or move it inside the island's snippet. In development this is thrown, and in production it's logged, and the island stays as server HTML. See [what can't cross](../20-core-concepts/80-shell-pages.md#what-cant-cross).

## `islands_shell_context`

Logged in development when an island on a page with `csr = false` won't get one of its contexts. Only contexts whose keys are strings or `Symbol.for()` symbols, and whose values can be serialized, reach an island on a shell page. Make the key with `context()` from svelte-islands, as [contexts that cross](../20-core-concepts/80-shell-pages.md#contexts-that-cross) shows.

## `islands_csr_mismatch`

Logged in development when a route's `csr` export and its HTML disagree: the Vite plugin read `csr = false` from the route's files, but the page has SvelteKit's client script, or the other way around. Islands follow the `csr` export. This shouldn't happen, so if you see it, please [report it](https://github.com/firatciftci/svelte-islands/issues) with the route's `+page` and `+layout` files.

## `islands_fresh_failed`

Logged when the server can't render a page again for its [fresh islands](../20-core-concepts/90-fresh-islands.md), so they show the values the page was rendered with. Most often the page is prerendered, and the server can't render a prerendered page again. Give each fresh island a [reader](../20-core-concepts/90-fresh-islands.md#readers), which fetches its value without rendering the page, or render the page on the server and cache it with `cache-control`. See [fresh islands show the page's own values](20-troubleshooting.md#fresh-islands-show-the-pages-own-values).

## `islands_island_kept`

A build warning from the Vite plugin when it can't move an island's code into its own chunk, so that code stays in the page's bundle. The warning names the file, the line, and the reason. [The Vite plugin leaves an island in the page](20-troubleshooting.md#the-vite-plugin-leaves-an-island-in-the-page) lists each reason and its fix.

## `islands_no_code_splitting`

A build warning when the client build doesn't split code, so every island's code stays in the main bundle, and islands on pages with `csr = false` stay as server HTML. Use SvelteKit's default `output.bundleStrategy`, `"split"`. See [the build warns that islands stay as server HTML](20-troubleshooting.md#the-build-warns-that-islands-stay-as-server-html).

## `islands_missing_code`

Thrown in the browser, on a page with `csr = false`, when the island boot requests an island that has no code in the build. It usually means the page's HTML came from an older build than its scripts (a page cached across a deploy, for example), so reloading the page fixes it.

## `islands_missing_children`

Thrown in the browser when an island has no `children` snippet and no code from the Vite plugin, so there's nothing to hydrate it with. Give the `Island` a `children` snippet.

## `islands_part_failed`

Logged in the browser when a part's data couldn't be downloaded or decoded, followed by the error. The island can't hydrate without it. See [an island stays static and its controls don't respond](20-troubleshooting.md#an-island-stays-static-and-its-controls-dont-respond) for what to look for in the network panel.

## `islands_kit_changed`

Thrown at build time when the Vite plugin can't find the line it expects in one of SvelteKit's generated files. The plugin installs the svelte-islands hooks by adding a line to those files, so a SvelteKit release that changes them can break that step. Set `islands({ hooks: false })` and install the hooks yourself, as [manual hooks](../20-core-concepts/70-vite-plugin.md#manual-hooks) shows, and [report it](https://github.com/firatciftci/svelte-islands/issues) with your SvelteKit version.

## `islands_handle_twice`

Logged once when the svelte-islands handle runs twice in one request. The Vite plugin already installs it, so a `handle` left over from 1.x in `hooks.server.ts` runs a second time and does nothing. Remove it (`npx svelte-islands migrate` does this for you), or set `islands({ hooks: false })` if you'd rather install the hooks yourself.

## `islands_no_plugin`

Logged once in development when the svelte-islands handle runs without the Vite plugin. The plugin moves island code into its own chunks and reads `src/islands.server.ts`, so without it islands hydrate with the page's bundle and the store is never set up. Add `islands()` from `svelte-islands/vite` next to `sveltekit()` in `vite.config.ts`.

## `islands_shell_script`

Logged once in development when a [shell page](../20-core-concepts/80-shell-pages.md) has data that SvelteKit couldn't serialize, so the page's own script can't run in the browser. Its islands still work, and each gets a copy of the page values it reads instead, as on 1.x. Keep the page's `load` data to values SvelteKit can serialize, or move the value that can't be serialized into a module the island imports.

## `islands_fresh_key`

Logged once when a page has a fresh island with a reader, and `src/islands.server.ts` doesn't export a `key`. Each fresh request carries a token signed with the key, so the server can trust which reader to call. Without one, each server makes up its own key, and a request that reaches a different server, or the same server after a restart, falls back to rendering the whole page. Export a long, random string as `key`, or an array of keys when you're rotating them, as [fresh readers](../20-core-concepts/90-fresh-islands.md#readers) shows.

## `islands_stream_failed`

The server logs the message, followed by the error, when a [streamed island](../20-core-concepts/20-islands.md#streamed) throws while rendering, or takes longer than `streamTimeout` (10 seconds by default). The page keeps the island's skeleton, and the island renders in the browser instead, so a reader still sees it, a little later. Fix the error, or if the render is just slow, raise `streamTimeout` in `islands()` in `vite.config.ts`.

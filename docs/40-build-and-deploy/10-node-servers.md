---
title: Node servers
description: Run svelte-islands on any Node adapter, with the settings that matter once a server can lose a part or you run more than one.
---

Any Node adapter works, and with a single long-running process you don't need to configure anything beyond [setup](../10-getting-started/20-setup.md).

The settings here start to matter once a server can lose a part, or once you run more than one. Most of them go to `islands()` in `vite.config.ts`:

```ts
/// file: vite.config.ts
import { sveltekit } from "@sveltejs/kit/vite";
import { islands } from "svelte-islands/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    sveltekit(),
    islands({
      memory: 128 * 1024 * 1024,
      rebuild: { concurrency: 8 },
    }),
  ],
});
```

`vary` and `prepare` are functions, so they're exports of `src/islands.server.ts` instead, along with the [store](20-stores.md) and the [fresh island](../20-core-concepts/90-fresh-islands.md) key.

## Rebuilds

A server keeps its parts in memory, so a process that restarted has lost the parts it made, and a second process never had them. When the browser asks for one of these, the server reruns the page the part came from to make it again. We call this a _rebuild_.

A rebuild costs as much as a page view, and a burst of them (right after a deploy, for example) could overload your server. So they are limited:

- `concurrency` is how many pages can rerun at once, 4 by default
- `queue` is how many can wait for a turn, 32 by default
- `cooldown` is how long the same page must wait before it can rerun, 30,000 milliseconds by default
- `timeout` is how long each run can take, 30,000 milliseconds by default; a run that takes longer fails with an error, and the same page waits out the `cooldown` before it reruns, since the late run may still be going

Simultaneous requests for the same page share one run. When the queue is full, the server answers 503, and the browser retries.

A rebuild runs with the cookies of the visitor who asked for the part, so pages behind a login can still recover their parts. When that request carries cookies (or `prepare` adds a `cookie` or `authorization` header), the server keeps only the part that was asked for. That part's contents match its name, a hash of those contents, so it was already public. Every other part the rerun made is dropped, so nothing made from one visitor's cookies is stored for anyone else. Those parts come back from a later rebuild, or from the page reloading its data.

The same limits apply to [fresh requests](../20-core-concepts/90-fresh-islands.md) for a page that the server hasn't yet seen any fresh islands on. Once a page has rendered a fresh island, its fresh requests skip the queue, and a page whose render had none answers 404 until the `cooldown` passes. Asking for a page's fresh islands therefore never costs more than asking for the page itself. Every fresh request also stops at the `timeout`, so a page or reader that hangs can't take up a turn forever.

If you would rather never rerun a page, set `rebuild: false`. The server then answers 404, and the browser [reloads the page's data](../20-core-concepts/10-parts.md#when-a-part-goes-missing) once.

With more than one process, you should use a [store](20-stores.md), so that each process can read what the others made instead of rebuilding it.

## `memory`

`memory` is how many characters of parts and deferred HTML a process keeps in memory, and the default is 67,108,864 (64 × 1024²).

When a process goes over, the least recently used entries go first. A [store](20-stores.md) or a rebuild can bring them back.

## `vary`

An island's text can depend on more than its data. The locale is the usual example, since the same rows can render differently in French. Export `vary` from `src/islands.server.ts` to tell the library what that is:

```ts
/// file: src/islands.server.ts
import type { RequestEvent } from "@sveltejs/kit";
import { pickLocale } from "$lib/locale";

export const vary = (event: RequestEvent) =>
  pickLocale(event.request.headers.get("accept-language"));
```

`vary` receives the request event and returns a string, and each string gets its own cached [outline](../20-core-concepts/20-islands.md#screen-readers).

The library answers requests for parts before your own `handle` runs, and calls `vary` for those requests too. So `vary` has to read the request itself, rather than a value that a `handle` sets on `event.locals`.

## `prepare`

A rebuild is an internal request, so it carries only `accept-language` from the headers on the request that asked for the part. If your `load` functions read something else, you can add it. Export `prepare` from `src/islands.server.ts`:

```ts
/// file: src/islands.server.ts
import type { RequestEvent } from "@sveltejs/kit";

export const prepare = (
  { headers }: { headers: Headers },
  event: RequestEvent,
) => {
  headers.set("x-region", event.request.headers.get("x-region") ?? "");
};
```

`prepare` receives the rebuild's `url` and `headers`, both of which you can change, and the event that asked for the part.

## `compress`

By default, the server sends parts of 1 KiB or more with Brotli when the browser accepts it, and keeps the compressed copies in memory.

If your proxy or CDN already compresses these responses, you should turn this off — something that compresses a response twice leaves the browser with garbage:

```ts
/// file: vite.config.ts
islands({ compress: false });
```

## `speculation` and `viewTransitions`

`speculation` adds [Speculation Rules](https://developer.mozilla.org/docs/Web/API/Speculation_Rules_API) to [shell pages](../20-core-concepts/80-shell-pages.md), which are the pages with `csr = false`. The browser then prefetches, or prerenders, a same-origin page when a link is hovered. Links with `data-sveltekit-preload-data="false"` are left alone. The default is `false`, and the other values are `"prefetch"` and `"prerender"`:

```ts
/// file: vite.config.ts
islands({ speculation: "prefetch" });
```

`viewTransitions` adds cross-document View Transitions to every page. The browser animates between pages, and by default that's a crossfade. It's off by default:

```ts
/// file: vite.config.ts
islands({ viewTransitions: true });
```

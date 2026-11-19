---
title: Cloudflare Workers
description: Run svelte-islands on Cloudflare Workers with adapter-cloudflare: the nodejs_compat flag, an R2 bucket for parts, and what to check if it fails.
---

The library runs on Workers with [`adapter-cloudflare`](https://svelte.dev/docs/kit/adapter-cloudflare). Add the `nodejs_compat` flag, which the library needs for `node:crypto`, and for `node:async_hooks` when a page streams, and bind a bucket...

```jsonc
/// file: wrangler.jsonc
{
  "compatibility_flags": ["nodejs_compat"],
  "r2_buckets": [{ "binding": "PARTS", "bucket_name": "parts" }],
}
```

...then export a store from `src/islands.server.ts` that uses the bucket:

```ts
/// file: src/islands.server.ts
import { env } from "cloudflare:workers";
import { r2Store } from "svelte-islands/stores";

export const store = r2Store(() => env.PARTS);
```

You should pass `r2Store` a function rather than the binding, because reading `env` during a prerender throws an error.

Then lower the memory limit in `vite.config.ts`, since a Worker's limit is 128 MB, and the default keeps up to 64 MiB of parts:

```ts
/// file: vite.config.ts
islands({ memory: 16 * 1024 * 1024 });
```

Workers will run without a store, but isolates do not share memory, so a part made in one is [rebuilt](10-node-servers.md#rebuilds) in another. We recommend using a store if you can.

CI runs the browser tests on Cloudflare's workerd runtime, with and without an R2 store.

## If something goes wrong

- `No such module "node:crypto"`, `node:async_hooks`, or a similar build error, means that `nodejs_compat` is missing from `compatibility_flags` in your Wrangler config
- `Cannot access cloudflare:workers in a prerenderable route` means that something read `env` while the module was loading, and at least one of your routes prerenders — pass a function, as in `r2Store(() => env.PARTS)`
- if the Worker runs out of memory, lower the limit with `islands({ memory })` in `vite.config.ts`

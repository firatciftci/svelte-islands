---
title: Init, migrate, and inspect
description: npx svelte-islands init sets up a SvelteKit app, npx svelte-islands migrate moves a 1.x app to 2.0, and npx svelte-islands inspect reads a running page and reports its islands, with a JSON form for scripts and CI.
---

The CLI has three commands. `init` sets up a new app, `migrate` moves a 1.x app to 2.0, and `inspect` tells you what a running page actually sends.

## init

Run `init` in your app's directory:

```sh
npx svelte-islands init
```

It adds `islands()` from `svelte-islands/vite` next to `sveltekit()` in your Vite config, and no other setup is needed. The plugin installs the server's handle and the browser's transport itself, and it adds the stylesheet, so `init` doesn't touch your hooks files or your layout.

Each file `init` looks at gets one line, which starts with one of four words:

- `created`: the file didn't exist, so `init` made it
- `updated`: the file existed, and `init` changed it
- `unchanged`: there was nothing to change
- `skipped`: `init` couldn't make the change, and the line says why

On a new SvelteKit app, the first run prints this:

```
updated: vite.config.ts
```

There's no line for `src/islands.server.ts`, because the default store needs no file, so `init` doesn't write one. A second run prints `unchanged: vite.config.ts`. The exit code is 0 when no step was skipped, 1 when a step was skipped, for example because the Vite config has no `sveltekit()` call for `init` to add the plugin next to, and 2 when the directory has no `package.json`, or when `--store` names a store `init` doesn't know. Pass a directory as the argument to run `init` somewhere other than the current one.

### Choosing a store

By default, parts stay in memory, and the app needs no store. Pass `--store` to write one into `src/islands.server.ts`, where the plugin reads the `store` export:

```sh
npx svelte-islands init --store redis
```

- `redis` writes a store with `redisStore`, a client from `ioredis`, and the `REDIS_URL` environment variable, so install `ioredis` and set the variable
- `r2` writes a store with `r2Store` and the `PARTS` binding, and passes `memory: 16 * 1024 * 1024` to `islands()`, which fits a Worker, as [Cloudflare Workers](../40-build-and-deploy/40-cloudflare-workers.md) explains. Bind an R2 bucket as `PARTS` in your Wrangler config.
- `none` writes nothing, which is the default

If `src/islands.server.ts` already mentions `store`, `init` leaves the file alone. For more on stores, see [Stores](../40-build-and-deploy/20-stores.md).

## migrate

`migrate` moves a 1.x app to 2.0. Run it in your app's directory, on a clean working tree, so the diff shows only what it changed:

```sh
npx svelte-islands migrate
```

It moves the handle and the transport out of your hooks files and into the plugin and `src/islands.server.ts`, removes the stylesheet import, and moves the advanced functions to `svelte-islands/advanced`. The [migration guide](../70-appendix/10-migrating.md#from-1x-to-20) covers what changes, what the command can't do, and what to check afterward.

Each change prints one of three words: `created` or `updated` for a file it wrote, and `deleted` for a hooks file that only installed the library. A `note:` line says why a hooks file stayed as it is, and a `skipped:` line says what you need to add yourself. An app that's already on 2.0 gets `Nothing to change: the app already looks like 2.0.`, so the command is safe to run again. The exit code is 0 when everything migrated, 1 when something was skipped, and 2 when the arguments are wrong or the directory has no `package.json`. `-h` prints its usage.

## inspect

`inspect` reads a page from a running app, so start the app first, with `vite preview` or your server's build. Then pass it a URL:

```sh
npx svelte-islands inspect http://127.0.0.1:4321/shell
```

Here is the output for a shell page from the svelte-islands test app:

```
http://127.0.0.1:4321/shell
  html 21.7 KiB, 3.6 KiB gzipped, 1.6 KiB of inline scripts
  only the island boot runs (csr = false), speculation rules prerender on hover
  4 islands
    shell.static, server HTML, part 7.5 KiB (1.4 KiB gzipped), code in its own chunk, hydrates on interaction, gets greeting, count
    shell.small, server HTML, part 19 B (39 B gzipped), code in its own chunk, hydrates on interaction, gets count
    shell.deferred, deferred HTML, part 8.1 KiB (1.5 KiB gzipped), code in its own chunk, hydrates on interaction
    shell.client, rendered in the browser, part 7.5 KiB (1.4 KiB gzipped), code in its own chunk, hydrates on visible
```

The first lines cover the page. They give the HTML's size, raw and gzipped, and how much of it is inline script. `inspect` requests uncompressed HTML and compresses it itself, so the numbers don't depend on your proxy. Next is what runs in the browser: SvelteKit hydrates the page, only the island boot runs, or no JavaScript runs islands. If the page has speculation rules, that's listed too.

Each island gets a line. It says where the island's HTML came from (server HTML, deferred HTML, fresh HTML, or rendered in the browser), the size of its part, whether its code is in its own chunk or in the page, when it hydrates, how many more parts it reads, and, on a page with `csr = false`, which page values it gets.

Two options change the output:

- `--json` prints one JSON object instead of the text
- `-p, --prefix <path>` sets the URL prefix of parts, which is `/_parts/` by default. Match it to the prefix you passed to `islands()`, if you changed it.

The JSON form of the same page looks like this:

```json
{
  "url": "http://127.0.0.1:4321/shell",
  "html": { "raw": 22223, "gzip": 3701, "inline": 1638 },
  "client": "islands",
  "speculation": "prerender",
  "islands": [
    {
      "hash": "F4N0gOhBo9VfKvyQVaKS6T",
      "name": "shell.static",
      "state": "static",
      "module": "TLQGMdYBx7XL",
      "file": null,
      "needs": 0,
      "part": { "raw": 7688, "gzip": 1481 },
      "hydrate": ["interaction"],
      "scope": ["greeting", "count"],
      "context": ["label", "Symbol.for(\"svelte-islands:tone\")"]
    }
  ]
}
```

`client` is `sveltekit`, `islands`, or `none`, and `speculation` is `prefetch`, `prerender`, or `null`. An island's `state` is `static`, `deferred`, `client`, or `fresh`, and its `module` is set when its code has its own chunk. `part` is `null` when the part can't be fetched. On a page with `csr = false`, `hydrate`, `scope`, and `context` come from the boot's payload. For an island the boot didn't send, they're `null`. The text output adds "not sent by the boot, so it stays as server HTML" to its line. See [Shell pages](../20-core-concepts/80-shell-pages.md) for the cases where that happens.

The exit codes are 0 when the page was read, whatever it holds, 1 when the page couldn't be fetched, and 2 when the command is wrong, such as a missing URL or an unknown option.

A zero exit doesn't mean the islands are right, so check the JSON in CI. This command fails the step when an island has no chunk of its own, or when the boot didn't send it, on a page with `csr = false`:

```sh
npx svelte-islands inspect http://localhost:4173/shell --json | jq -e '[.islands[] | select(.module == null or .hydrate == null)] | length == 0'
```

`jq -e` exits with 1 when its result is false, which fails the step. The check needs `jq` on the machine, and it doesn't apply to pages with SvelteKit's client, which don't send the boot's payload.

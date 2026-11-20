---
title: Frequently asked questions
description: Answers to common questions about svelte-islands: when not to use it, whether it needs a server or changes your hooks, versions, search engines, and how much JavaScript it adds.
---

## When shouldn't I use this?

When your page is small. A part of 4,096 characters or less stays in the page anyway, so there is nothing to take out.

The other case is a page where most of what's on it has to be live as soon as it loads. Islands make work happen later, and if that work has to happen right away, you'd only be moving it around.

## Does it need a server?

No. [Prerendered pages](../40-build-and-deploy/30-prerendering.md) work on any static host, and these docs are an example. A server adds [rebuilds](../40-build-and-deploy/10-node-servers.md#rebuilds), which a static host can't do.

## Do I need to change my hooks files?

No. Adding `islands()` from `svelte-islands/vite` to `vite.config.ts` installs the server's handle and the transport for you, so `hooks.server.ts` and `hooks.ts` don't need a line for the library. The store and the readers go in `src/islands.server.ts`. If you're moving from 1.x, `npx svelte-islands migrate` removes the old lines, and [migrating](10-migrating.md) explains the steps.

## Can I use it without SvelteKit?

No. It relies on SvelteKit's `load` functions, transport hooks, and request handling.

## Which versions does it support?

SvelteKit 3 and Svelte 5.57 or later.

CI runs the browser tests against Svelte 5.57.0 with Kit 3.0.0, against the newest release of both, with Svelte's async mode turned on, and on Cloudflare's workerd runtime with and without an R2 store.

## How is this different from `content-visibility`?

`content-visibility` skips layout and paint for offscreen content. That helps rendering, but the HTML is still in your page, the data is still serialized, and the browser still has to hydrate everything.

It also has no effect on table rows. You can use both, though.

## How does this compare with Mochi and ogygia?

[Mochi](https://github.com/khromov/mochi) by Stanislav Khromov is its own SSR framework for Svelte 5 on Bun, with islands built in, and several features here follow it (see [credits](80-credits.md)). [ogygia](https://www.ogygiajs.dev/) adds islands to SvelteKit routes that switch SvelteKit's client off.

Here you keep all of SvelteKit, and an island stays part of your component, so it can use the page's state, functions, and context. For the differences, and the cases where you'd pick one of the others, see [Compared with ogygia and Mochi](../10-getting-started/40-compared.md).

## How does this compare with Astro?

Astro is a different framework that ships no JavaScript by default. If you've used its `client:*` directives, `hydrate` does the same job: `client:visible` is `hydrate="visible"`, `client:idle` is `hydrate="idle"`, and `client:only` is `render="client"`.

Here you keep SvelteKit's routing, `load`, and client-side navigation, and each island's data lives at its own URL.

## Does it make my components faster?

Only a little, and mostly on pages built from many components. A component that can never change is [static](../20-core-concepts/95-static-components.md), so the browser adopts its server HTML without hydrating it, and its code stays out of the first load. Plain markup gets no faster, since Svelte already hydrates that cheaply. The option is on by default, and `islands({ staticComponents: false })` in `vite.config.ts` turns it off.

## Is it ready for production?

It's close.

The library was built for [electionsarchive.com](https://electionsarchive.com), where an earlier version runs in production. The current design has a full test suite (including real browsers, the oldest supported versions, and Cloudflare's runtime), but it hasn't been through much production traffic yet, so test your own pages before you rely on it.

## Will search engines see my content?

A static island's HTML is in the page, so yes.

A deferred island's HTML is not in the first response, so a crawler that does not run JavaScript sees only the [outline](../20-core-concepts/20-islands.md#screen-readers) (its headings). You should use `render="deferred"` only for content you don't need indexed that way.

Content streamed into an [`Await`](../20-core-concepts/45-streaming.md) appears only once the page hydrates, so a crawler that does not run JavaScript sees its skeleton. You can give crawlers `stream(values, { budget: Infinity })`, so that their page waits for all of the content.

## How much JavaScript does it add?

A SvelteKit page with one island ships about 14.2 KiB more gzipped JavaScript than the same page without it, and the Vite plugin adds about 1.4 KiB to every page, islands or not. `Island` alone is about 14 KiB, and every client export together is about 15.3 KiB. The code that builds each skeleton loads only once an island's content has arrived. That same code also measures how far off each skeleton was. CI fails if those go over 14.3 KiB, 2 KiB, 14 KiB, and 15.3 KiB.

A page can also carry up to three small scripts written into its HTML, each only when it needs it: one swaps in deferred islands that arrive before the page's code, one places streamed islands, and one sizes the spacer row of a table skeleton before the page is first painted. Together they come to about 1.5 KiB gzipped, and CI checks that too.

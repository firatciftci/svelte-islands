---
title: Glossary
description: Short definitions of the terms used across the svelte-islands docs: part, island, wake, skeleton, outline, rebuild, store, reader, shell page, fresh island, static component, and the render modes.
---

## Part

A value from `load` that travels outside your page's data, at its own URL named by a hash of its contents. You make one with [`part`](../20-core-concepts/10-parts.md).

## Island

A region of your page that loads and hydrates on its own, using [`Island`](../20-core-concepts/20-islands.md).

## Wake

What an island does when its [`hydrate` strategy](../20-core-concepts/30-when-islands-wake.md) fires: the browser downloads its part and hydrates it.

## Static island

An island whose HTML is in your page from the start, and which runs no code until it wakes. This is the [default](../20-core-concepts/20-islands.md#static).

## Static component

A component that can never change, such as one with no event handlers, state, or store reads. The Vite plugin adopts its server HTML without hydrating it, and it leaves the first load. This is different from a [static island](#static-island). See [static components](../20-core-concepts/95-static-components.md).

## Deferred island

An island whose HTML is stored at its own URL and arrives as the island nears the viewport. You get one with [`render="deferred"`](../20-core-concepts/20-islands.md#deferred).

## Client-only island

An island with no server HTML in your page, which renders in the browser. You get one with [`render="client"`](../20-core-concepts/20-islands.md#client-only).

## Fresh island

An island whose HTML is rendered again for each visitor, so the page around it can be cached. You get one with [`render="fresh"`](../20-core-concepts/90-fresh-islands.md).

## Reader

A function that reads one fresh island's value for a visitor. You export it from `src/islands.server.ts` with `reader()`, and the server runs it alone, without rendering the whole page. See [readers](../20-core-concepts/90-fresh-islands.md#readers).

## Shell page

A page with `export const csr = false`, which SvelteKit renders without running its client. Its islands boot with the [Vite plugin](../20-core-concepts/80-shell-pages.md), and its own script runs in the browser.

## Skeleton

What an island shows while it waits for its content. The library [builds each one](../20-core-concepts/40-skeletons.md) from what the island rendered.

## Outline

A visually hidden copy of a deferred or client-only island's headings, so that [screen readers](../20-core-concepts/20-islands.md#screen-readers) can reach it before it loads.

## Rebuild

Rerunning a page on the server to make a part it no longer has. These are [limited](../40-build-and-deploy/10-node-servers.md#rebuilds), so that a burst of them can't overload your server.

## Store

A shared cache for parts, deferred HTML, and skeletons. With a [store](../40-build-and-deploy/20-stores.md), a server can read what another server made. You export one as `store` from `src/islands.server.ts`.

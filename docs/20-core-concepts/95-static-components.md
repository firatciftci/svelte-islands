---
title: Static components
description: A component that can never change is static, so the plugin renders it without hydrating it and keeps its code out of the first load. Covers what counts as static, what the plugin does with each use, where it helps, and how to turn it off.
---

Most components in a page change nothing: a badge, a table row, and a term with a tooltip. Svelte still hydrates each of them in the browser, and the component's code still ships with the page. A _static_ component is one that can never change, and the plugin treats it differently, so the browser keeps the server's HTML as it is and fetches the component's code later.

Nothing in your code changes to make this happen. Write the component as you normally would:

```svelte
<script lang="ts">
  const { label }: { label: string } = $props();
</script>

/// file: src/lib/Badge.svelte

<span class="badge">{label}</span>

<style>
  .badge {
    color: rgb(0, 90, 0);
  }
</style>
```

Then use it wherever you like:

```svelte
<script lang="ts">
  import Badge from "$lib/Badge.svelte";

  const { data } = $props();
</script>

/// file: src/routes/+page.svelte

<ul>
  {#each data.tags as tag (tag)}
    <li><Badge label={tag} /></li>
  {/each}
</ul>
```

## What counts as static

The plugin checks each `.svelte` file, and caches the result by the file's content. It calls a component static when all of these hold:

- The markup has no event handlers, bindings, actions, attachments, transitions, or animations, no spread onto an element (the spread could carry a handler), and no `{#await}`, `{@html}`, or `{@debug}`.
- The markup has no `<svelte:head>`, `<svelte:window>`, `<svelte:options>`, `<slot>`, or `<svelte:component>`, and it renders a snippet only when the snippet is declared in the same file.
- The markup renders only other static components, and it passes them no children.
- The script imports only types, stylesheets, plain modules, and other static components. It declares types, `const`s, and plain functions. A `const` can come from `$props()`, or from a value that doesn't change.
- The script has no `$state`, `$derived`, or `$effect`, no `await`, and no imports from `svelte` or `$app/...` other than types. That rules out lifecycle functions and context, too.

This component fails the test, because it has state and a handler. The plugin leaves it alone, and it stays an ordinary component:

```svelte
<script lang="ts">
  let count = $state(0);
</script>

/// file: src/lib/Clicker.svelte

<button onclick={() => (count += 1)}>Clicked {count} times</button>
```

The check can't see what a plain function returns, so a component that calls `Date.now()`, `Math.random()`, or a helper that reads `localStorage` still counts as static. On the first load, such a component keeps what the server rendered, even where the browser would have computed something else, until its props change. If a component has to show a value that only the browser knows, give it `$state` or read the value in an `$effect`. Either way, it is an ordinary component.

Two kinds of file are never static themselves: a page or layout, and a component in `node_modules`. A page can still use static components, and those components are checked as usual. A component that renders a non-static component isn't static either, so one non-static component deep in a tree makes every component above it non-static too.

## What the plugin does with each use

On a page, layout, or component, each use of a static component compiles differently. On the first load, the browser keeps the server's HTML for that use and doesn't hydrate it, and the component's code isn't part of the first load. The code downloads when the browser is idle. After a client-side navigation, or when a use's props change, the component renders from its own code instead.

There's no wrapper element, so a static component works inside a `<table>`, a `<ul>`, or a `<p>`, and its scoped styles still apply. A table row is a good example, since it can't sit inside a `<div>`:

```svelte
<script lang="ts">
  const { name, value }: { name: string; value: number } = $props();
</script>

/// file: src/lib/Row.svelte

<tr>
  <td>{name}</td>
  <td>{value}</td>
</tr>
```

```svelte
<script lang="ts">
  import Row from "$lib/Row.svelte";

  const { data } = $props();
</script>

/// file: src/routes/+page.svelte

<table>
  <tbody>
    {#each data.rows as row (row.name)}
      <Row name={row.name} value={row.value} />
    {/each}
  </tbody>
</table>
```

## Where it helps, and where it doesn't

The gain is fewer bytes and less hydration work on pages that repeat a component many times. A table with hundreds of rows, each made from the same static `Row`, keeps `Row`'s code out of the first load and hydrates none of its rows on that load.

Plain markup gets no faster. Svelte already hydrates static markup cheaply, so a page made of elements, with no components, has nothing for this to save. Don't expect it to fix a slow page on its own: check the page's bytes and hydration time before and after, and keep it if the numbers move.

## Islands that never hydrate

An island whose snippet renders only static components, and reads nothing that can change, is inferred as `hydrate="never"`. Its HTML stays as the server rendered it, and the browser never hydrates it. Set `hydrate` on the island yourself to override the inference.

## Turning it off

Static components are on by default. To turn them off for the whole app, set `staticComponents` to `false` in `islands()` in `vite.config.ts`:

```ts
/// file: vite.config.ts
import { sveltekit } from "@sveltejs/kit/vite";
import { islands } from "svelte-islands/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [sveltekit(), islands({ staticComponents: false })],
});
```

With it off, every component compiles as an ordinary component, and an island that renders a component is no longer inferred as `hydrate="never"` (an island made only of plain markup still is).

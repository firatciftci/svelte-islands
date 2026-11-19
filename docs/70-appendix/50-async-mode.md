---
title: Svelte's async mode
description: svelte-islands works with Svelte's async mode turned on. An island whose snippet uses await needs render="streamed", or the data in its part.
---

The library works with async mode turned on, whether or not your components use `await`, and CI runs the browser tests that way.

Async mode is also what lets an island's snippet use `await`. Give the island `render="streamed"`, and the server sends the page without waiting for it, then streams the island's HTML into the same response when it's ready:

```svelte
<Island part={data.products} render="streamed">
  {#snippet children(products)}
    <ProductTable {products} categories={await getCategories()} />
  {/snippet}
</Island>
```

[Streamed islands](../20-core-concepts/20-islands.md#streamed) covers how they arrive and hydrate.

Every other island renders its server HTML synchronously, so an island that uses `await` without `render="streamed"` can't be in the server HTML. It shows a skeleton and renders in the browser when it comes into view, and in dev the library logs a warning naming the part.

If the island doesn't need to stream, you can instead load the data into its part...

```ts
/// file: src/routes/products/+page.server.ts
export async function load() {
  const [products, categories] = await Promise.all([
    getProducts(),
    getCategories(),
  ]);

  return { catalog: part("catalog", { products, categories }) };
}
```

...which puts the island back in the page's HTML, at the cost of the page waiting for `getCategories()`.

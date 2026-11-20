---
title: Skeletons
description: svelte-islands learns each island's placeholder from what it rendered, so you rarely write one. Covers how skeletons are learned, how they fit their content, and how to shape them.
---

A _skeleton_ is what an island shows while it waits for its content. You don't write them, because the library learns each one from what the island rendered:

```html
<!-- what the island rendered -->
<tr class="product">
  <td class="name">Linen shirt</td>
  <td class="price">$48.00</td>
</tr>

<!-- what the skeleton keeps -->
<tr class="product">
  <td class="name">
    <span class="island-bone" data-fill="xxxxx xxxxx"></span>
  </td>
  <td class="price"><span class="island-bone" data-fill="xxxxxx"></span></td>
</tr>
```

Your classes stay, so the skeleton is laid out by the same CSS as the real thing. Text becomes a bar made of filler as long as the text was, which wraps the way the text did, so a paragraph's skeleton has about as many lines as the paragraph.

## What a skeleton keeps

A skeleton keeps what decides the layout, and nothing that could identify the content:

- your classes, and the parts of an inline style made only of lengths, numbers, `--custom` names, and CSS keywords (a declaration holding anything else, such as a name, a `url()`, or a quoted string, is left out)
- text, as filler of the same length (wide characters such as Chinese, Japanese, and Korean count twice, and the filler stops at 600 characters)
- images, pictures, videos, and iframes, as blocks with the width and aspect ratio their `width` and `height` gave them
- `<svg>` and `<canvas>`, as empty elements of the same size, so an icon stays on its line
- form controls, `<hr>`, `<progress>`, `<meter>`, and table columns, even with no text around them
- `dir`, `lang`, `open`, and a `type` from HTML's own list
- the state attributes your CSS selects on, such as `data-state="open"`, `aria-expanded="true"`, and `role="tablist"`

A state attribute is kept only when both its name and its value come from a fixed list of layout words, so `data-side="left"` stays and `data-user="alice"` does not. Content with `hidden` or an inline `display: none` is left out, since it takes no room.

## How they're learned

The server turns each island's rendered HTML into a skeleton, and the browser does the same from the live DOM, saving what it learns in `localStorage`.

A skeleton is kept for each part name, [view](50-reading-parts.md#views), and size, which is why you should [keep your names stable](10-parts.md#names). Sizes are grouped by powers of two (1 to 2 KB, 2 to 4 KB, and so on), so a 12-row table and a 300-row table under one name each get their own skeleton. When there's no skeleton for a part's size yet, the nearest one stands in.

A page's HTML holds only the skeletons it shows right away. The browser fetches the rest from `/_parts/skeletons.json` when it is idle, so that a client-side navigation can show them.

## Fitting the content

A skeleton can still come out a different height from its content: a list can be longer this time, or your rows taller than the filler. So the browser measures both when the content arrives, and remembers the difference in `localStorage`, for each skeleton and each range of widths (text wraps differently on a phone). The next time that skeleton shows, it's padded by that much, so the content takes its place without moving the page.

The first correction takes the whole difference, and later ones take half of it. A skeleton whose content varies from visit to visit settles on a height between them, rather than jumping from one to the next.

## After a deploy

Each skeleton records the build it was learned in. Before a skeleton from an older build shows, the browser checks that the page still has the styles for its scoped classes (the `svelte-` classes Svelte adds to a component's elements). If a component's styles changed, those classes are gone, so the browser shows the placeholder instead, and the server learns the skeleton again on its next render. Skeletons of components whose styles didn't change keep working.

The check only covers scoped classes. Classes from Tailwind or a global stylesheet aren't checked, because a class with no rule could still be a hook for your scripts, and the browser can't read stylesheets served from another origin, so it can't tell a removed class from one that was never styled. After a redesign done with Tailwind or global CSS, a skeleton from an older build can show with classes your new CSS no longer has. It's replaced when the island's content arrives and the browser learns the skeleton again, or earlier, when the browser fetches skeletons from the server while idle and the server has already learned one in the new build.

## The first visit

On the very first visit there's nothing to go on, so the island shows a plain placeholder. You can style that with [`--island-surface` and `--island-inset`](../60-best-practices/20-styling.md), or set `reserve` to hold a height open:

```svelte
<Island part={data.reviews} render="client" reserve="24rem">
  {#snippet children(reviews)}
    <Reviews {reviews} />
  {/snippet}
</Island>
```

`reserve` is any CSS length, and it's only used until a skeleton has been learned. You should set it close to the content's height.

## Long content

Skeletons have to fit in your page, so each one aims to stay under 12 KB. To do that, a skeleton keeps only the first few of a run of repeated elements, and then fewer, down to one of each. If one of each still comes to more than 12 KB, the skeleton can take up to 24 KB, and past that the island shows a plain placeholder instead.

Table rows are the exception: the rows a skeleton leaves out become one spacer row that holds their height. Before the skeleton is first painted, the browser measures the rows it does show, from the top of the first to the top of the last so that `border-spacing` counts too, and gives the spacer that much room per row. Once the real table has loaded, it uses the real rows instead, since real text can wrap where filler doesn't. If you'd rather give the height of a row yourself, set `--island-item` on a wrapper, and your value wins over the measured one:

```svelte
<div style="--island-item: 2.75rem">
  <Island part={data.products} render="deferred" hydrate="visible">
    {#snippet children(products)}
      <ProductTable {products} />
    {/snippet}
  </Island>
</div>
```

For other repeated elements, the remembered difference from [fitting the content](#fitting-the-content) makes up the rest from the second visit on. On a first visit, an island below the fold does not matter, because content that grows below the viewport does not move what someone is reading. If it's further up, there's more on that in [troubleshooting](../70-appendix/20-troubleshooting.md#the-page-jumps-when-an-island-loads).

## `Await`

A region that is not an island can still have to wait for something, and it would be a shame to write a placeholder by hand. `Await` takes a promise (one streamed from `load`, for example) and a name, and passes the resolved value to its snippet:

```svelte
<Await promise={data.reviews} name="product.reviews" reserve="24rem">
  {#snippet children(reviews)}
    <Reviews {reviews} />
  {/snippet}
</Await>
```

`name` is the name the skeleton is learned under. Part names and these names share one namespace, so an `Island` and an `Await` with the same name use the same skeleton.

`reserve` is a CSS block size to hold open before anything has been learned. You should set it close to the content's height, so that your page does not jump on a first visit.

The skeleton waits 120 ms before it shows, so data that arrives quickly never flashes one. If you pass a `key`, a new promise with the same `key` keeps the old content on screen until it resolves, instead of showing the skeleton. [Streaming slow data](45-streaming.md) covers both, and also shows the server side with `stream()`.

If the promise rejects, an optional `failed` snippet receives the error.

The server also renders `children` once the promise resolves, and learns from that HTML. So later visitors get a skeleton based on a server render that waited for the data.

## `Pending`

`Pending` does the same for a loading state you drive yourself, such as a query's `isPending`:

```svelte
<Pending name="stock" isPending={query.isPending} reserve="2rem">
  <StockLevel stock={query.data} />
</Pending>
```

Neither component adds a box, so the content and its skeleton keep their places in a parent grid or flex layout.

## `learn`

If a `Pending` gets replaced by content it doesn't wrap (a map in another branch of an `{#if}`, say), you can attach `learn(name)` to the element that holds that content:

```svelte
{#if view == null}
  <Pending name="map" isPending={true} reserve="32rem" />
{:else}
  <div {@attach learn("map")}><StoreMap {view} /></div>
{/if}
```

## What a skeleton gives away

Skeletons remove text, attribute values, images, and URLs, but they keep the class names, layout, and state attributes of what they were learned from.

If even that structure is sensitive, mark the [part as private](../60-best-practices/10-private-data.md), or use `<Await private>`. The server learns no skeleton from it, so nothing from it reaches the shared skeleton file that every visitor downloads. The same goes for any island or `Await` whose content reads a private part. The visitor's own browser still saves one in `localStorage` for their next visit, and no one else receives that copy.

# Changelog

## 2.0.0

### Migrating from 1.x

Run `npx svelte-islands migrate` in your app. It moves the store and the other objects your `handle()` call took into `src/islands.server.ts`, moves the settings into `islands()` in `vite.config.ts`, deletes hooks files that only installed the library, unwraps `sequence(islands(), app)`, removes the `svelte-islands/styles.css` import, and moves the advanced functions to `svelte-islands/advanced`. When it can't follow a file, it leaves it alone and says what to change by hand. It's safe to run twice. [Migrating](https://firatciftci.github.io/svelte-islands/docs/appendix/migrating) walks through the same steps.

### Breaking changes

- the Vite plugin is required, and it's the whole setup: it installs the server's handle and the transport into SvelteKit's generated hooks and adds the stylesheet, so `handle()` from `svelte-islands/server`, `islands()` from `svelte-islands`, and the `svelte-islands/styles.css` export are gone ([setup](https://firatciftci.github.io/svelte-islands/docs/getting-started/setup))
- objects and functions (`store`, `prepare`, `vary`, `key`, and readers) are exports of `src/islands.server.ts`, and settings are plain values passed to `islands()` in `vite.config.ts`; to install the hooks yourself, set `islands({ hooks: false })` and use `islandsHandle()` from `svelte-islands/server` and `islandsTransport()` from `svelte-islands` ([manual hooks](https://firatciftci.github.io/svelte-islands/docs/core-concepts/vite-plugin#manual-hooks))
- `learn`, `load`, `loadNow`, `peek`, `replay`, `whenWanted`, `unroll`, and the `Want` type moved from `svelte-islands` to `svelte-islands/advanced`
- on a page with `csr = false`, the page's own `<script>` now runs once in the browser, so its timers, fetches, and listeners run there too; islands share its live state and can call its functions, and the page's whole `data` reaches the browser; the script runs only when it imports nothing beyond Svelte, svelte-islands, `$app/env`, `$app/state`, the app's own modules, and packages listed in `islands({ shell: { allow } })`; `export const islandsScript = false` in the page's module script keeps 1.x's behavior ([shell pages](https://firatciftci.github.io/svelte-islands/docs/core-concepts/shell-pages))
- components that can never change are adopted from the server's HTML instead of hydrated, and their code leaves the first load; `islands({ staticComponents: false })` turns this off ([static components](https://firatciftci.github.io/svelte-islands/docs/core-concepts/static-components))
- skeletons are saved in a new format, in the store and in browsers, so the ones 1.x saved are ignored and learned again

### Added

- `render="streamed"`, which sends the page with a skeleton in the island's place and streams the island's HTML into the same response when its render finishes, so a slow island doesn't hold up the page; it works with or without `experimental.async`, on Node and on Cloudflare Workers, and with Kit's CSP nonce ([streamed islands](https://firatciftci.github.io/svelte-islands/docs/core-concepts/islands#streamed))
- readers for fresh islands: export a `reader()` from `src/islands.server.ts` and pass it to `fresh()`, and a fresh request runs only that reader and renders only that island, instead of rendering the whole page again; readers also work on prerendered pages ([readers](https://firatciftci.github.io/svelte-islands/docs/core-concepts/fresh-islands#readers))
- `npx svelte-islands migrate`
- an `sv` add-on, `npx sv add @svelte-islands/sv`, which adds the plugin to a new app
- `inspect` reports the bytes of a shell page's script
- an island whose snippet renders only static components is inferred as `hydrate="never"`
- skeletons fit their content more closely: text wraps like the text it stands for, images keep their width and aspect ratio, inline icons stay on their line, hidden content is left out, form controls and table columns stay even when empty, and the state attributes your CSS selects on (such as `data-state="open"` and `aria-expanded="true"`) are kept when both the name and the value come from a fixed list ([skeletons](https://firatciftci.github.io/svelte-islands/docs/core-concepts/skeletons))
- the browser remembers how far off each skeleton was, for each range of widths, and pads it by that much the next time; the spacer row for the table rows that a skeleton leaves out is sized from the rows the skeleton shows, before it's painted, and from the real rows once the browser has seen them, so `--island-item` is optional; on a test page with a card and a 30-row table, the first visit's layout shift went from 324 to under 3 pixels, and every later visit's from 324 to under 1, in Chromium, Firefox, and WebKit ([fitting the content](https://firatciftci.github.io/svelte-islands/docs/core-concepts/skeletons#fitting-the-content))
- skeletons are kept per part size as well as per name, so a short table and a long one under one name each get their own
- after a deploy, a skeleton from an earlier build is used only while the page still has the styles for its scoped classes, so a component whose styles changed doesn't show an unstyled skeleton
- `reserve` on `Island`, which reserves the height until a skeleton has been learned

### Fixed

- `init` no longer prints `unchanged` for a file it didn't write, and `migrate` doesn't add a second `islands()` to a Vite config that already imports one from elsewhere
- a skeleton no longer copies text out of markup like `<secret<h1>` from `{@html}`, which it read as an element named `secret<h1`
- a skeleton keeps only the inline style declarations made of lengths, numbers, `--custom` names, and CSS keywords, so a value such as `style:--label={user.name}` or `font-family` no longer reaches the skeleton file that every visitor downloads
- an `Await` whose content reads from a private part no longer makes the server save a skeleton, as islands already didn't

## 1.1.0

### Breaking changes

- `observe` has two new event types, `prefetch` and `frame`, that carry no `name` or `hash` of their own, so a listener that reads `event.name` without checking `event.type` first no longer type-checks
- on pages with `csr = false`, the islands of a component now share one live copy of the page values they read, as islands on a SvelteKit page share the page's state, instead of each getting its own copy ([shell pages](https://firatciftci.github.io/svelte-islands/docs/core-concepts/shell-pages))
- every error and warning now starts with a stable code, such as `islands_part_after_cookies`, and ends with a link to that code's section in [errors and warnings](https://firatciftci.github.io/svelte-islands/docs/appendix/errors), so a log search for the old message text won't match

### Added

- with the Vite plugin, an island that has no `hydrate` prop and whose snippet nothing can change is inferred as `hydrate="never"`, so neither its data nor its code is downloaded; in development, `inspect`, the overlay, and the plugin's log say why each island hydrates or never does ([islands that never hydrate](https://firatciftci.github.io/svelte-islands/docs/core-concepts/vite-plugin#islands-that-never-hydrate))
- a pointer, focus, or touch inside an island that has not hydrated yet now downloads its data and code at high priority, through one delegated listener for the whole page, and moves an `interaction` island to the front of the queue
- the `prefetch` event in `observe`, sent when the page is hidden or the reader moves on, which says for each prefetched part whether an island used it, needed it before it arrived, or never read it
- the `frame` event in `observe`, which names the islands that hydrated in a long animation frame (Chromium only)
- OpenTelemetry spans for pages, parts, rebuilds, and fresh requests under SvelteKit's own spans, when SvelteKit's tracing is on; `@opentelemetry/api` is an optional peer dependency and isn't imported otherwise ([tracing on the server](https://firatciftci.github.io/svelte-islands/docs/tooling/measuring#tracing-on-the-server))
- `npx svelte-islands mcp`, an MCP server for coding agents with `inspect_page`, `check_budget`, `advise_page_data`, and `explain_island` tools ([coding agents](https://firatciftci.github.io/svelte-islands/docs/tooling/agents))
- `init --store redis|r2|none`, and `init` now writes the transport's `prefix` when the app sets `paths.base`, and handles hooks files that export `handle` from a list or already use the name `app`

### Changed

- an island now costs a SvelteKit page 10.6 KiB gzipped, down from 13.8 KiB in 1.0, measured on a SvelteKit app with and without one island; the size script now reports that number, along with what the transport adds to every page and what the Vite plugin adds to pages without islands
- the Vite plugin decides which pages are shell pages from each route's `csr` export, and falls back to the page's HTML only when it can't read the value; in development, it warns when the two disagree
- the prefetch docs now say that the 1 MiB budget is per page

### Fixed

- an app where every page has `csr = false` now gets the island boot; SvelteKit skips its client build in that case, so those pages shipped no script, fresh islands stayed as skeletons, and nothing hydrated
- a click on a `<button>` with no `type` outside a form now reaches the island it wakes; the button counted as a submit button with a native action, so the click was lost while the island's code loaded
- an island in `+layout.svelte` no longer makes SvelteKit warn that the layout doesn't render its children
- the browser learns an island's skeleton in a fraction of the time on long pages, because it stops drawing a skeleton as soon as it's too big to keep, instead of finishing it four times and throwing every copy away
- `part()` no longer serves an old copy of an object your app changed and passed in again; it cached each value's serialized form by object identity, so a module-level array kept its first version after an action pushed to it
- the server spends less time per page serializing parts: it reuses the serialized form of the same content across requests, and an inline part is no longer serialized twice (on a product page with a shell, server time per request fell from about 205 µs to 126 µs)
- `serveParts` from `svelte-islands/sw` no longer caches the answers to fresh islands' requests; it cached them by path, so a service worker could hand one visitor's fresh values to the next visit, even to a different visitor
- two islands of the same part on one page now get different id prefixes, so `$props.id()` inside them no longer hands both the same ids
- `init` finds `sveltekit()` in the Vite config with a parser, so a parenthesis inside a string or comment no longer makes it write `islands()` in the wrong place, and it leaves a config alone that already calls an `islands()` imported from somewhere else
- with `experimental.async`, a click that wakes an island now reaches it when the component uses `await` in its script; the click was replayed before the `await` finished, so the handler ran against state that didn't exist yet and the click was lost
- a rebuild that runs past `timeout` now starts the page's `cooldown`, so the same page can't rerun while the late run is still going
- a fresh request whose page render hangs now answers 502 after `timeout` and frees its turn, instead of holding one of the `concurrency` slots for good
- the server keeps at most 256 skeletons for each part, so running `<Island view={item.id}>` over many items no longer grows memory and store writes without end

## 1.0.1

### Fixed

- a page's query string no longer appears in its HTML: parts name only the path they came from, and the browser adds its own query when it asks for a rebuild, so a token in a link such as `/reset?token=...` can't end up in a cached copy of the page
- fresh requests for a page where the server hasn't yet seen fresh islands now wait behind the `rebuild` limits, and a page whose render had none answers 404 until the `cooldown` passes, so `/_parts/fresh` can't be used to render pages over and over bypassing the page cache; the browser retries a fresh request that gets 503
- a rebuild that runs with a visitor's cookies now stores only the part that was asked for, which was already public, and drops every other part it made
- the warning about fresh islands that can't render is logged once in production instead of once per path, and the set of shown warnings is capped, so neither the log nor memory grows with requests for made-up paths
- the prefetch budget is now 1 MiB per page, as documented, instead of 1 MiB for the whole visit, which stopped prefetching after a few client-side navigations

## 1.0.0

### Breaking changes

- `render` replaces `defer` and `ssr`: `defer` is now `render="deferred"`, and `ssr={false}` is now `render="client"`
- `reveal` replaces the strategy form of `defer`, so `defer="idle"` is now `render="deferred" reveal="idle"`
- `hydrate` replaces `when`, and takes one strategy or several, where the first to fire wins (`hydrate={["interaction", "idle"]}`)

### Added

- `islands()` from `svelte-islands/vite`, an optional Vite plugin that moves each island's code into its own chunk, so the code is held back along with the data ([the Vite plugin](https://firatciftci.github.io/svelte-islands/docs/core-concepts/vite-plugin))
- islands on pages with `export const csr = false`, where only the islands boot and SvelteKit's client never loads (needs the Vite plugin), along with `context(name)` for contexts that reach those islands, and `handle({ speculation, viewTransitions })` for Speculation Rules and cross-document View Transitions ([shell pages](https://firatciftci.github.io/svelte-islands/docs/core-concepts/shell-pages))
- `render="fresh"` and `fresh()` from `svelte-islands/server`, for islands that show each visitor their own data on a page you cache for everyone — one private request fills every fresh island on the page ([fresh islands](https://firatciftci.github.io/svelte-islands/docs/core-concepts/fresh-islands))
- the `prefetch` prop, on by default: once an island is near the viewport and the browser is idle, its data and code download at low priority (skipped on `Save-Data` and slow connections)
- text typed into fields and forms submitted before an island hydrates are now replayed after it does, as clicks already were
- `npx svelte-islands init`, which sets up the transport, the handle, the stylesheet, and the Vite plugin, and `npx svelte-islands inspect <url>`, which lists every island on a page (with `--json` for CI)
- `observe` reports what each island cost: `hydrate` events carry `code`, `data`, `html`, `delay`, and `isPrefetched`, and `load` events carry `isPrefetch`
- the overlay shows each island's code, HTML, and wait time, and a Page data table lists the page's data by size and points out values that should become parts

### Changed

- the skeleton learner loads on first use, and the packed-format encoder stays on the server, so `<Island>` costs 11.0 KiB gzipped up front, against 10.6 KiB in 0.8, even with the new lifecycle, prefetching, replay, and fresh islands

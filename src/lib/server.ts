import type { RequestEvent } from "@sveltejs/kit";
import type { Handle } from "@sveltejs/kit/hooks";
import type { Snippet } from "svelte";
import { building, dev, version } from "$app/env";
import { asset } from "$app/paths";
import { getRequestEvent } from "$app/server";
import { AsyncLocalStorage } from "node:async_hooks";
import { Buffer } from "node:buffer";
import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { render } from "svelte/server";
import type {
  Adopted,
  Fetch,
  Fresh,
  Island,
  Learned,
  Scope,
  Shell,
} from "./part.js";
import type { RebuildOptions } from "./rebuild.js";
import type { Store } from "./stores.js";
import { coded } from "./errors.js";
import Frame from "./frame.svelte";
import { ROWS, STREAM, SWAP } from "./inline.js";
import { isPackable, pack, plainKey } from "./pack.js";
import {
  deserialize,
  Part,
  provide,
  provideStatic,
  quietly,
  serialize,
  settings,
  transportClaims,
  usePacker,
} from "./part.js";
import { deadline, gate, REBUILD_DEFAULTS, rebuilds } from "./rebuild.js";
import { needsOf, reading, STREAMED, trackReadsWith } from "./runtime.js";
import { nearest, sized } from "./sizes.js";
import { outline, skeletonize } from "./skeleton.js";
import { fallback } from "./skeletons.js";
import { startTracing, traced, tracedAsync } from "./trace.js";

class Packed {
  readonly text: string;

  constructor(text: string) {
    this.text = text;
  }
}

const packedTexts = new WeakMap<Part, string>();

const isListed = (value: unknown) => Array.isArray(value) && value.length >= 4;

usePacker(
  (value, claims, isNested) => {
    if (value instanceof Packed) {
      return value.text;
    }
    if (isNested && !isListed(value)) {
      return null;
    }
    return isPackable(value, claims) ? JSON.stringify(pack(value)) : null;
  },
  (made, value) => {
    const text = packedTexts.get(made);
    return text != null && isListed(value) ? new Packed(text) : value;
  },
);

export type { RebuildOptions } from "./rebuild.js";
export type { Store } from "./stores.js";

const KIT_CONTEXTS = new Set(["__request__", "__svelte__"]);
const TOKEN = "x-svelte-islands-token";
const FRESH = "x-svelte-islands-fresh";
const PRIVATE = "private, no-store";
const SHAPES = "skeletons.json";
const NAMES = "skeleton-names";
const FILE = /^[\w-]{22}(?:\.json|\.html)?$/u;
const RELEARN = 10 * 60_000;
const OUTLINES = 4096;
const HOLLOW = 3;
const IMMUTABLE = "public, max-age=31536000, immutable";
const MIN_COMPRESSED = 1024;
const SETTLE = 1000;
const BOOT = "__svelte_islands_boot__";
const NATIVE = /__sveltekit_\w+\s*=\s*\{/u;

declare const __SVELTE_ISLANDS_CSR__:
  | Record<string, boolean | null>
  | undefined;

function routeMap() {
  return (
    (globalThis as { __svelteIslandsCsr?: Record<string, boolean | null> })
      .__svelteIslandsCsr ??
    // eslint-disable-next-line unicorn/no-typeof-undefined
    (typeof __SVELTE_ISLANDS_CSR__ === "undefined"
      ? null
      : __SVELTE_ISLANDS_CSR__)
  );
}

function csrOf(id: string | null) {
  return id == null ? null : (routeMap()?.[id] ?? null);
}

function routeLabel(route: { id: string | null }) {
  return route.id ?? "";
}

function isShellPage(html: string, event: RequestEvent) {
  const isNative = NATIVE.test(html);
  const csr = csrOf(event.route.id);
  if (csr == null) {
    return !isNative;
  }
  if (dev && csr !== isNative) {
    warnOnce(`csr:${routeLabel(event.route)}`, () => {
      console.warn(
        coded(
          "islands_csr_mismatch",
          `The route ${routeLabel(event.route)} sets csr = ${String(csr)}, but its HTML says otherwise. Islands follow csr = ${String(csr)}. If you changed SvelteKit, please report this.`,
        ),
      );
    });
  }
  return !csr;
}
const VIEW_TRANSITIONS = "<style>@view-transition{navigation:auto}</style>";

type Digest = { text: string; hash: string };

const DIGESTS_LIMIT = 4 * 1024 * 1024;

const byContent = new Map<string, Digest>();
const recent = new Map<string, string>();
type Exemplar = { html: string; at: number; version: string };
const exemplars = new Map<string, Map<string, Exemplar>>();
const asked = new Set<string>();
const waiting = new Map<string, Map<string, Digest>>();
const gathering = new Map<string, Array<Fresh>>();
const requests = new WeakMap<
  object,
  {
    parts: Set<Part>;
    files: Set<string>;
    early: Set<string>;
    shells: Array<Shell>;
    islands: number;
    statics: number;
    prefixes: Map<string, number>;
    isHeaded: boolean;
    isPersonal: boolean;
    isStreamed: boolean;
    writes: Array<Promise<unknown>>;
    streams: Array<{ file: string; html: Promise<string> }>;
    nonce: string | null;
  }
>();
const streamReads = new AsyncLocalStorage<Set<Part>>();
trackReadsWith(() => streamReads.getStore());
const warned = new Set<string>();
const WARNINGS = 256;
const PAGES = 4096;
const VIEWS = 256;
const freshPages = new Set<string>();
const barren = new Map<string, number>();
const squeezed = new Map<
  string,
  { size: number; work: Promise<Uint8Array<ArrayBuffer> | null> }
>();
const outlines = new Map<string, string>();
const hollow = new Map<string, { count: number; at: number }>();
export type Speculation = "prefetch" | "prerender" | false;
type Prepare = (
  request: { url: URL; headers: Headers },
  event: RequestEvent,
) => void;

const config: {
  store: Store | null;
  memory: number;
  prepare: Prepare;
  vary: (event: RequestEvent) => string;
  rebuild: Required<RebuildOptions> | null;
  compress: boolean;
  warnOnCookies: boolean;
  shareStreamed: boolean;
  speculation: Speculation;
  viewTransitions: boolean;
  streamTimeout: number;
} = {
  store: null,
  memory: 64 * 1024 ** 2,
  prepare: () => {},
  vary: () => "",
  rebuild: REBUILD_DEFAULTS,
  compress: true,
  warnOnCookies: true,
  shareStreamed: false,
  speculation: false,
  viewTransitions: false,
  streamTimeout: 10_000,
};
const state: {
  held: number;
  remembered: number;
  squeezed: number;
  names: Promise<unknown> | null;
} = { held: 0, remembered: 0, squeezed: 0, names: null };
const limits = () => config.rebuild ?? REBUILD_DEFAULTS;
const rebuild = rebuilds<Map<string, Digest>>(limits);
const freshTurns = gate(limits);

function bound(
  kept: {
    size: number;
    keys: () => Iterable<string>;
    delete: (key: string) => boolean;
  },
  most: number,
) {
  for (const oldest of kept.keys()) {
    if (kept.size <= most) {
      break;
    }
    kept.delete(oldest);
  }
}

function hashOf(text: string) {
  return createHash("sha256").update(text).digest("base64url").slice(0, 22);
}

function digest(value: unknown, isPrivate: boolean) {
  if (isPrivate) {
    return digested(serialize(value, true));
  }
  const key = plainKey(value, transportClaims());
  const found = key == null ? null : (byContent.get(key) ?? null);
  if (key == null || found == null) {
    const made = digested(serialize(value));
    if (key != null) {
      remember(key, made);
    }
    return made;
  }
  remember(key, found);
  return found;
}

function digested(text: string) {
  return { text, hash: hashOf(text) };
}

function remember(key: string, made: Digest) {
  if (byContent.delete(key)) {
    byContent.set(key, made);
    return;
  }
  byContent.set(key, made);
  state.remembered += key.length + made.text.length;
  for (const [oldest, kept] of byContent) {
    if (state.remembered <= DIGESTS_LIMIT) {
      break;
    }
    byContent.delete(oldest);
    state.remembered -= oldest.length + kept.text.length;
  }
}

function hold({ hash, text }: Digest) {
  const known = recent.get(hash);
  if (known != null) {
    recent.delete(hash);
    recent.set(hash, known);
    return false;
  }
  recent.set(hash, text);
  state.held += text.length;
  for (const [oldest, kept] of recent) {
    if (building || state.held <= config.memory) {
      break;
    }
    recent.delete(oldest);
    state.held -= kept.length;
  }
  return true;
}

function write(key: string, text: string, event: RequestEvent | null) {
  const work = quietly(config.store?.set(key, text));
  if (event != null && config.store != null) {
    track(event.locals).writes.push(work);
  }
}

function publish(made: Digest, event: RequestEvent) {
  if (hold(made)) {
    write(`p:${made.hash}`, made.text, event);
  }
}

function keep(made: Digest, event: RequestEvent) {
  const rerunning = waiting.get(event.request.headers.get(TOKEN) ?? "");
  if (rerunning == null) {
    publish(made, event);
  } else {
    rerunning.set(made.hash, made);
  }
}

function track(locals: object) {
  let found = requests.get(locals);
  if (found == null) {
    found = {
      parts: new Set(),
      files: new Set(),
      early: new Set(),
      shells: [],
      islands: 0,
      statics: 0,
      prefixes: new Map(),
      isHeaded: false,
      isPersonal: false,
      isStreamed: false,
      writes: [],
      streams: [],
      nonce: null,
    };
    requests.set(locals, found);
  }
  return found;
}

function warnOnce(key: string, log: () => void) {
  if (warned.has(key)) {
    return;
  }
  warned.add(key);
  bound(warned, WARNINGS);
  log();
}

function stored(known: Map<string, Exemplar>) {
  return Object.fromEntries(
    known
      .entries()
      .map(([key, found]) => [
        key,
        { html: found.html, version: found.version },
      ]),
  );
}

function learned(found: Exemplar | undefined, isOwn: boolean): Learned | null {
  return found == null
    ? null
    : { html: found.html, isBorrowed: !isOwn || found.version !== version };
}

function examplesOf(name: string) {
  let known = exemplars.get(name);
  if (known == null) {
    known = new Map();
    exemplars.set(name, known);
  }
  return known;
}

function attempt(html: () => string | null) {
  try {
    const rendered = html();
    return rendered == null || rendered.includes("island-fallback")
      ? null
      : skeletonize(rendered);
  } catch {
    return null;
  }
}

function outlined(identity: string, html: () => string | null, view?: string) {
  const found = outlines.get(identity);
  if (found != null) {
    return found;
  }
  const seen = view == null ? null : hollow.get(view);
  if (seen != null && seen.count >= HOLLOW && Date.now() - seen.at < RELEARN) {
    return "";
  }
  let made = "";
  try {
    made = outline(html() ?? "");
  } catch {
    made = "";
  }
  if (view != null) {
    if (made === "") {
      hollow.set(view, { count: (seen?.count ?? 0) + 1, at: Date.now() });
      bound(hollow, PAGES);
    } else {
      hollow.delete(view);
    }
  }
  if (outlines.size >= OUTLINES) {
    const oldest = outlines.keys().next();
    if (!oldest.done) {
      outlines.delete(oldest.value);
    }
  }
  outlines.set(identity, made);
  return made;
}

async function recallAll() {
  const { store } = config;
  if (store == null) {
    return;
  }
  const recallNames = async () => {
    const text = await store.get(NAMES);
    const parsed: unknown = text == null ? null : JSON.parse(text);
    await Promise.all(
      (Array.isArray(parsed) ? parsed : []).flatMap((name: unknown) =>
        typeof name === "string" ? [recall(name)] : [],
      ),
    );
  };
  state.names ??= quietly(recallNames());
  await state.names;
}

async function index() {
  await recallAll();
  await config.store?.set(NAMES, JSON.stringify(exemplars.keys().toArray()));
}

function current() {
  try {
    return getRequestEvent();
  } catch {
    return null;
  }
}

function learn(
  name: string,
  key: string,
  html: () => string | null,
  bytes: number | null = null,
): Learned | null {
  const known = examplesOf(name);
  const own = sized(key, bytes);
  const found = known.get(own);
  if (found?.version === version && Date.now() - found.at < RELEARN) {
    return learned(found, true);
  }
  const shaped = attempt(html);
  if (shaped == null || shaped === "") {
    return found == null
      ? learned(
          nearest((near) => known.get(near), key, bytes),
          false,
        )
      : learned(found, true);
  }
  const isNew = known.size === 0;
  known.delete(own);
  known.set(own, { html: shaped, at: Date.now(), version });
  bound(known, VIEWS);
  if (found?.html !== shaped || found.version !== version) {
    write(`skeletons:${name}`, JSON.stringify(stored(known)), current());
  }
  if (isNew) {
    void quietly(index());
  }
  return { html: shaped, isBorrowed: false };
}

async function recall(name: string) {
  const { store } = config;
  if (store == null || asked.has(name)) {
    return;
  }
  asked.add(name);
  try {
    const text = await store.get(`skeletons:${name}`);
    const parsed: unknown = text == null ? null : JSON.parse(text);
    if (typeof parsed !== "object" || parsed == null) {
      return;
    }
    const known = examplesOf(name);
    for (const [key, found] of Object.entries(parsed)) {
      const html: unknown = Reflect.get(new Object(found), "html");
      const made: unknown = Reflect.get(new Object(found), "version");
      if (
        typeof html === "string" &&
        typeof made === "string" &&
        !known.has(key)
      ) {
        known.set(key, { html, at: 0, version: made });
      }
    }
  } catch {
    asked.delete(name);
  }
}

function warnPersonal(name: string, found: { isPersonal: boolean }) {
  if (!dev || !config.warnOnCookies || !found.isPersonal) {
    return;
  }
  warnOnce(name, () =>
    console.warn(
      coded(
        "islands_part_after_cookies",
        `part("${name}") was made during a request that read cookies. Parts are served from a public, immutable URL. If this value differs per visitor, pass { private: true }. If it doesn't, pass warnOnCookies: false to islands() in vite.config.ts.`,
      ),
    ),
  );
}

/**
 * Wraps a value from a server `load` so it travels outside the page's data.
 *
 * Parts over the `inline` limit are stored under a hash of their contents and
 * served from a public, immutable URL. Pass `private: true` for anything that
 * differs per visitor: a private part is never stored and always stays in the
 * page's data.
 *
 * @param name A stable name for this kind of data. Skeletons are learned per name.
 * @param value The value to send. Plain data travels in a compact packed form.
 * @param options When the part loads and who may see it.
 */
export function part<T>(
  name: string,
  value: T,
  {
    fetch = "auto",
    private: isAskedPrivate = false,
  }: {
    /** When the browser requests the part: `"auto"`, `"lazy"`, or `"preload"`. */
    fetch?: Fetch;
    /** Keeps the part out of the store and off public URLs. */
    private?: boolean;
  } = {},
): Part<T> {
  const event = getRequestEvent();
  const isPrivate = isAskedPrivate || gatheredBy(event) != null;
  const made = traced(
    event,
    "part.serialize",
    { "svelte-islands.part.serialize.name": name },
    (span) => {
      const found = digest(value, isPrivate);
      span?.setAttribute(
        "svelte-islands.part.serialize.bytes",
        found.text.length,
      );
      return found;
    },
  );
  const found = track(event.locals);
  if (!isPrivate) {
    warnPersonal(name, found);
    keep(made, event);
  }
  const created = new Part<T>({
    name,
    hash: made.hash,
    source: event.url.pathname,
    bytes: made.text.length,
    fetch,
    isEager: fetch === "preload" || (fetch === "auto" && event.isDataRequest),
    isPrivate,
    loaded: { value },
  });
  if (made.text.startsWith("~")) {
    packedTexts.set(created, made.text.slice(1));
  }
  found.parts.add(created);
  return created;
}

const readerNames = new Map<unknown, string>();
const readersByName = new Map<
  string,
  (event: RequestEvent, page: URL) => unknown
>();
const freshReaders = new WeakMap<Part, string>();

/**
 * Makes the part for an island with `render="fresh"`, so the page itself stays
 * the same for every visitor and can be cached.
 *
 * While the page renders, the part holds `fallback`, and `read` doesn't run.
 * When the browser asks for the page's fresh islands, `read` runs with that
 * visitor's request, and the part it makes is private.
 *
 * @param name A stable name for this kind of data.
 * @param read Reads the value for the visitor, for example from their cookies.
 * @param fallback The value for everyone else, such as an empty cart.
 */
export async function fresh<T>(
  name: string,
  read: (event: RequestEvent, page: URL) => T | Promise<T>,
  fallback: T,
): Promise<Part<T>> {
  const event = getRequestEvent();
  if (gatheredBy(event) != null) {
    return part(name, await read(event, event.url), { private: true });
  }
  const made = part(name, fallback);
  const named = readerNames.get(read);
  if (named != null) {
    freshReaders.set(made, named);
  }
  return made;
}

const READER = Symbol.for("svelte-islands:reader");

/** A function that reads one fresh island's value for a visitor. */
export type Reader<T> = ((event: RequestEvent, page: URL) => T | Promise<T>) & {
  readonly [READER]: true;
};

type Body = { body: Snippet<[never, never]> };

const freshBodies = new Map<string, () => Promise<Body>>();

/**
 * Makes a reader for fresh islands. Export it from `src/islands.server.ts` and
 * pass it to `fresh()` in place of a function, and a fresh request runs only
 * the reader and renders only the island, instead of rendering the whole page
 * again.
 *
 * ```ts
 * // src/islands.server.ts
 * export const cart = reader(async (event) => getCart(event.cookies));
 * ```
 *
 * @param read Reads the value for the visitor's request. `page` is the URL of
 * the page the island is on, since the request itself goes to the parts
 * prefix.
 * @returns The reader.
 */
export function reader<T>(
  read: (event: RequestEvent, page: URL) => T | Promise<T>,
): Reader<T> {
  return Object.assign(
    async (event: RequestEvent, page: URL) => read(event, page),
    { [READER]: true as const },
  );
}

function isReader(value: unknown): value is Reader<unknown> {
  return typeof value === "function" && Reflect.has(value, READER);
}

/**
 * Registers the server code of fresh islands, so a fresh request can render
 * one island on its own. The Vite plugin calls it from each page.
 *
 * @param bodies Each island's id with a function that imports its body.
 */
export function registerFresh(bodies: Record<string, () => Promise<Body>>) {
  for (const [id, load] of Object.entries(bodies)) {
    freshBodies.set(id, load);
  }
}

const keys: {
  sign: Buffer | null;
  accepted: Array<Buffer>;
  isRandom: boolean;
} = { sign: null, accepted: [], isRandom: true };

function signingKey() {
  if (keys.sign == null) {
    keys.sign = randomBytes(32);
    keys.accepted = [keys.sign];
  }
  return keys.sign;
}

function signed(payload: string) {
  return createHmac("sha256", signingKey()).update(payload).digest("base64url");
}

function verified(token: string) {
  const dot = token.lastIndexOf(".");
  if (dot === -1) {
    return null;
  }
  const payload = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), "base64url");
  for (const key of keys.accepted) {
    const expected = createHmac("sha256", key).update(payload).digest();
    if (given.length === expected.length && timingSafeEqual(given, expected)) {
      return Buffer.from(payload, "base64url").toString("utf8");
    }
  }
  return null;
}

type Token = {
  r: string;
  m: string;
  k: string;
  n: string;
  s: Record<string, unknown> | null;
  c: Sent["context"];
};

function freshToken(island: Island, checked: Map<unknown, boolean>) {
  const named = freshReaders.get(island.part);
  if (
    named == null ||
    island.module == null ||
    !freshBodies.has(island.module)
  ) {
    return null;
  }
  const values: Record<string, unknown> = {};
  const names = island.scope == null ? [] : Object.keys(island.scope);
  for (const name of names) {
    const value: unknown = Reflect.get(island.scope ?? {}, name);
    if (!sendable(value, checked)) {
      return null;
    }
    values[name] = value;
  }
  const context: Sent["context"] = [];
  for (const [key, value] of island.context) {
    if (typeof key === "string" && KIT_CONTEXTS.has(key)) {
      continue;
    }
    const name = nameOf(key);
    if (name == null || !sendable(value, checked)) {
      return null;
    }
    context.push([typeof key === "symbol", name, value]);
  }
  if (!dev && keys.isRandom) {
    warnOnce("fresh-key", () =>
      console.warn(
        coded(
          "islands_fresh_key",
          "Fresh islands sign their requests with a key, and none is set, so each server makes up its own. A fresh request that reaches a different server renders the whole page instead. Export a key from src/islands.server.ts.",
        ),
      ),
    );
  }
  const token: Token = {
    r: named,
    m: island.module,
    k: island.key,
    n: island.part.name,
    s: island.scope == null ? null : values,
    c: context,
  };
  const payload = Buffer.from(serialize(token, true), "utf8").toString(
    "base64url",
  );
  return `${payload}.${signed(payload)}`;
}

function shellHtml(
  skeleton: Learned | null,
  bytes: number,
  reserve: string | null = null,
) {
  return `<div class="island-shell"${skeleton?.isBorrowed === true ? " data-island-borrowed" : ""} aria-hidden="true">${skeleton?.html ?? fallback(bytes, reserve ?? undefined)}</div>`;
}

function attribute(name: string, value: string | number | null) {
  return value == null
    ? ""
    : ` ${name}="${String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;")}"`;
}

function wrap(island: Island, made: Omit<Adopted, "html">, inner: string) {
  const { part: origin, as } = island;
  const attributes = [
    attribute(
      "class",
      island.className == null ? "island" : `island ${island.className}`,
    ),
    attribute("data-island", origin.hash),
    attribute("data-island-name", dev ? origin.name : null),
    attribute("data-island-module", island.module),
    attribute("data-island-why", dev ? island.why : null),
    attribute("data-island-bytes", dev ? origin.bytes : null),
    attribute("data-island-state", made.state),
    attribute("data-island-file", made.file),
    attribute("data-island-needs", made.needs),
    attribute("aria-busy", made.isBusy ? "true" : null),
    attribute("data-island-fresh", made.token ?? null),
    attribute("data-island-fresh-key", made.token == null ? null : island.key),
  ].join("");
  return `<${as}${attributes}>${inner}</${as}>`;
}

function collectFresh(
  event: RequestEvent,
  origin: Part,
  key: string,
  draw: () => { result: string; reads: Set<Part> },
) {
  const collect = collector(event);
  if (collect == null) {
    return;
  }
  try {
    collect({
      key,
      html: draw().result,
      part: origin,
      needs: needsOf(draw().reads, origin),
    });
  } catch (error) {
    if (!awaited(error, origin.name)) {
      throw error;
    }
  }
}

function adopt(
  event: RequestEvent,
  scope: Scope,
  island: Island,
): Adopted | null {
  const { part: origin, key, render: mode, as, module } = island;
  track(event.locals).islands++;
  if (as === "tbody" && mode !== "server") {
    throw new Error(
      coded(
        "islands_tbody_needs_server",
        `The island for part("${origin.name}") uses as="tbody", which needs its rows in the page. Use render="server".`,
      ),
    );
  }
  const isDeferred = mode === "deferred" && !origin.isPrivate;
  const isFresh = mode === "fresh";
  const isSsr = mode !== "client";
  const { loaded } = origin;
  if (
    loaded == null ||
    (isSsr &&
      !isDeferred &&
      !isFresh &&
      mode !== "streamed" &&
      module == null &&
      origin.isInline)
  ) {
    return null;
  }
  const prefixes = track(event.locals).prefixes;
  const base = `s${origin.hash.slice(0, 6).replaceAll("-", "_")}`;
  const seen = prefixes.get(base) ?? 0;
  prefixes.set(base, seen + 1);
  const prefix = seen === 0 ? base : `${base}_${seen}`;
  let drawn: { result: string; reads: Set<Part> } | null = null;
  const draw = () =>
    (drawn ??= reading(() =>
      scope.render(island.body, loaded.value, island.context, prefix),
    ));
  const isSecret = () =>
    origin.isPrivate ||
    draw()
      .reads.values()
      .some((read) => read.isPrivate);
  const html = () => (isSecret() ? null : draw().result);
  const shell = () =>
    shellHtml(
      scope.skeleton(origin.name, key, html, origin.bytes),
      origin.bytes,
      island.reserve,
    );
  const made = ((): Adopted => {
    if (mode === "streamed") {
      const file = `${STREAMED}${randomUUID()}`;
      track(event.locals).streams.push({
        file,
        html: streamed(island, loaded.value, prefix, file),
      });
      return {
        state: "deferred",
        file,
        needs: null,
        isBusy: true,
        html: shellHtml(
          scope.skeleton(origin.name, key, () => null, origin.bytes),
          origin.bytes,
          island.reserve,
        ),
      };
    }
    if (isFresh) {
      collectFresh(event, origin, key, draw);
      return {
        state: "fresh",
        file: null,
        needs: null,
        isBusy: true,
        html: shell(),
        token: freshToken(island, new Map()),
      };
    }
    if (!isSsr) {
      const outlined = outlineFor(event, `${origin.hash}:${key}`, html, key);
      return {
        state: "client",
        file: null,
        needs: null,
        isBusy: outlined === "",
        html: `${outlined}${shell()}`,
      };
    }
    let rendered: string;
    try {
      rendered = draw().result;
    } catch (error) {
      if (!awaited(error, origin.name)) {
        throw error;
      }
      return {
        state: "client",
        file: null,
        needs: null,
        isBusy: true,
        html: shell(),
      };
    }
    const needs = needsOf(draw().reads, origin);
    if (!isDeferred || isSecret()) {
      return {
        state: "static",
        file: null,
        needs,
        isBusy: false,
        html: rendered,
      };
    }
    const file = stash(event, rendered, island.reveal === "eager");
    const outlined = outlineFor(event, file, html);
    return {
      state: "deferred",
      file,
      needs,
      isBusy: outlined === "",
      html: `${outlined}${shell()}`,
    };
  })();
  if (module != null) {
    const page = island.page?.() ?? null;
    track(event.locals).shells.push({
      part: origin,
      key,
      state: made.state,
      file: made.file,
      needs: made.needs,
      module,
      hydrate: island.hydrate,
      reveal: island.reveal,
      margin: island.margin,
      media: island.media,
      prefetch: island.prefetch,
      scope: island.scope,
      context: island.context,
      page: page == null ? null : () => page,
    });
  }
  return { ...made, html: wrap(island, made, made.html) };
}

async function streamed(
  island: Island,
  value: unknown,
  prefix: string,
  file: string,
) {
  const { part: origin, key } = island;
  const reads = new Set<Part>();
  const failed = (reason: unknown) => {
    console.error(
      coded(
        "islands_stream_failed",
        `The streamed island for part("${origin.name}") failed on the server, so it renders in the browser instead.`,
      ),
      reason,
    );
    return `<template data-island-for="${file}" data-island-failed></template>`;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, config.streamTimeout, null);
  });
  try {
    const rendered = await Promise.race([
      streamReads.run(reads, async () => {
        const { body } = await render(Frame, {
          props: { body: island.body, value },
          context: island.context,
          idPrefix: prefix,
        });
        return body;
      }),
      late,
    ]);
    if (rendered == null) {
      return failed(
        new Error(
          `It took longer than streamTimeout (${String(config.streamTimeout)} ms).`,
        ),
      );
    }
    if (!origin.isPrivate && !reads.values().some((read) => read.isPrivate)) {
      learn(origin.name, key, () => rendered, origin.bytes);
    }
    return `<template data-island-for="${file}"${attribute("data-island-needs", needsOf(reads, origin))}>${rendered}</template>`;
  } catch (error) {
    return failed(error);
  } finally {
    clearTimeout(timer);
  }
}

const PAGE_END = "</html>";

function appended(
  body: ReadableStream<Uint8Array>,
  jobs: ReadonlyArray<{ file: string; html: Promise<string> }>,
  nonce: string | null,
) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const reader = body.getReader();
  const ready: Array<string> = [];
  const script = `<script${attribute("nonce", nonce)}>`;
  let pending = jobs.length;
  let isPageDone = false;
  let isBodyDone = false;
  let isCanceled = false;
  let seen = "";
  let notify: (() => void) | null = null;
  let reading: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  for (const { file, html } of jobs) {
    void html.then((text) => {
      pending--;
      if (!isCanceled) {
        ready.push(
          `${text}${script}__svelteIslandsStream(${JSON.stringify(file)})</script>`,
        );
      }
      notify?.();
    });
  }
  return new ReadableStream<Uint8Array>({
    // eslint-disable-next-line sonarjs/cognitive-complexity
    async pull(controller) {
      for (;;) {
        if (isPageDone && ready.length > 0) {
          controller.enqueue(encoder.encode(ready.splice(0).join("")));
          return;
        }
        if (isBodyDone && pending === 0) {
          controller.close();
          return;
        }
        reading ??= isBodyDone ? null : reader.read();
        const changed = new Promise<null>((resolve) => {
          notify = () => {
            resolve(null);
          };
        });
        const outcome = await Promise.race(
          reading == null ? [changed] : [changed, reading],
        );
        if (outcome == null) {
          continue;
        }
        reading = null;
        if (outcome.done) {
          isBodyDone = true;
          isPageDone = true;
          continue;
        }
        if (!isPageDone) {
          seen = `${seen}${decoder.decode(outcome.value, { stream: true })}`
            .slice(-PAGE_END.length * 4)
            .toLowerCase();
          isPageDone = seen.includes(PAGE_END);
        }
        controller.enqueue(outcome.value);
        return;
      }
    },
    async cancel(reason) {
      isCanceled = true;
      ready.length = 0;
      await reader.cancel(reason);
    },
  });
}

function stash(event: RequestEvent, html: string, isEarly: boolean) {
  const made = { text: html, hash: `${hashOf(html)}.html` };
  keep(made, event);
  const found = track(event.locals);
  found.files.add(made.hash);
  if (isEarly) {
    found.early.add(made.hash);
  }
  return made.hash;
}

function outlineFor(
  event: RequestEvent,
  identity: string,
  html: () => string | null,
  view?: string,
) {
  return outlined(`${config.vary(event)}:${identity}`, html, view);
}

function awaited(error: unknown, name: string) {
  const code =
    error instanceof Error
      ? "code" in error && typeof error.code === "string"
        ? error.code
        : error.message.split("\n", 1)[0]
      : null;
  const isAwait = code === "await_invalid";
  if (isAwait && dev) {
    console.warn(
      coded(
        "islands_await_while_rendering",
        `The island for part("${name}") uses await while rendering, so it renders in the browser instead of the server HTML. To keep it in the server HTML, load that data into the part.`,
      ),
    );
  }
  return isAwait;
}

provide(() => {
  const event = current();
  if (event == null) {
    return null;
  }
  const scope: Scope = {
    render: (body, value, context, prefix) =>
      render(Frame, { props: { body, value }, context, idPrefix: prefix }).body,
    skeleton: (name, key, html, bytes) => {
      void recall(name);
      return learn(
        name,
        key,
        () => {
          const { result, reads } = reading(html);
          return reads.values().some((read) => read.isPrivate) ? null : result;
        },
        bytes,
      );
    },
    shape: (name) => {
      void recall(name);
      const known = exemplars.get(name);
      const found =
        known == null
          ? undefined
          : nearest((near) => known.get(near), name, null);
      return learned(found, found != null && found === known?.get(name));
    },
    adopt: (island) => adopt(event, scope, island),
  };
  return scope;
});

const MARKERS = /<!--(?:\[(?:!|-?\d+)?|\]|\$\w*)?-->/gu;

provideStatic((component, props) => {
  const event = current();
  if (event != null) {
    track(event.locals).statics++;
  }
  return render(component, { props }).body.replaceAll(MARKERS, "");
});

function gatheredBy(event: RequestEvent) {
  const token = event.request.headers.get(FRESH);
  return token == null ? null : (gathering.get(token) ?? null);
}

function collector(event: RequestEvent) {
  const found = gatheredBy(event);
  return found == null
    ? null
    : (island: Fresh) => {
        found.push(island);
      };
}

function preloads({ parts }: { parts: Set<Part> }) {
  return parts
    .values()
    .filter((created) => created.fetch === "preload" && !created.isInline)
    .map(
      (created) =>
        `<link rel="preload" href="${settings.prefix}${created.hash}.json" as="fetch" crossorigin="anonymous">`,
    );
}

function crawlable({ parts, files }: { parts: Set<Part>; files: Set<string> }) {
  const published = new Set([
    SHAPES,
    ...files,
    ...parts
      .values()
      .filter((created) => !created.isInline)
      .map((created) => `${created.hash}.json`),
  ]);
  return published
    .values()
    .map(
      (file) => `<link rel="svelte-islands" href="${settings.prefix}${file}">`,
    );
}

function swapped(early: Set<string>, nonce: string | null) {
  return early.size === 0
    ? []
    : [
        `<script${attribute("nonce", nonce)}>${SWAP}(${JSON.stringify([
          settings.prefix,
          [...early],
        ])
          .slice(1, -1)
          .replaceAll("<", String.raw`\u003c`)})</script>`,
      ];
}

function urlOf(file: string) {
  return asset(file as Parameters<typeof asset>[0]);
}

function bootOf(): {
  files: Array<string>;
  scripts: Record<string, Array<string>>;
} | null {
  return BOOT.startsWith("{")
    ? (JSON.parse(BOOT) as {
        files: Array<string>;
        scripts: Record<string, Array<string>>;
      })
    : null;
}

function rulesFor(mode: "prefetch" | "prerender", nonce: string | null) {
  const rules = {
    [mode]: [
      {
        source: "document",
        where: {
          and: [
            { href_matches: "/*" },
            {
              not: {
                selector_matches:
                  "[download], [rel~='external'], [data-sveltekit-preload-data='false'], [data-sveltekit-preload-data='false'] a",
              },
            },
          ],
        },
        eagerness: "moderate",
      },
    ],
  };
  return `<script type="speculationrules"${attribute("nonce", nonce)}>${JSON.stringify(rules)}</script>`;
}

type Sent = Omit<Shell, "scope" | "context" | "page"> & {
  scope: {
    at: number | null;
    names: Array<string>;
    own: Record<string, unknown>;
    live: Array<string>;
  } | null;
  context: Array<[isSymbol: boolean, name: string, value: unknown]>;
};

type Marker = {
  instance: object;
  own: ReadonlyArray<string>;
  script?: string | null;
  live?: ReadonlyArray<string>;
};

const SCOPE = Symbol.for("svelte-islands:scope");

function isMarked(value: unknown): value is Marker {
  return (
    typeof value === "object" &&
    value != null &&
    "instance" in value &&
    "own" in value &&
    Array.isArray(value.own)
  );
}

function sendable(value: unknown, checked: Map<unknown, boolean>) {
  const known = checked.get(value);
  if (known != null) {
    return known;
  }
  let isSendable = true;
  try {
    serialize(value, true);
  } catch {
    isSendable = false;
  }
  checked.set(value, isSendable);
  return isSendable;
}

function markerOf(island: Shell) {
  const marked: unknown =
    island.scope == null ? null : Reflect.get(island.scope, SCOPE);
  return isMarked(marked) ? marked : null;
}

function valuesOf(
  island: Shell,
  checked: Map<unknown, boolean>,
  live: ReadonlySet<string>,
) {
  if (island.scope == null) {
    return null;
  }
  const values: Record<string, unknown> = {};
  for (const name of Object.keys(island.scope)) {
    if (live.has(name)) {
      continue;
    }
    const value: unknown = Reflect.get(island.scope, name);
    if (!sendable(value, checked)) {
      const held =
        typeof value === "function"
          ? "a function"
          : "a value that can't be serialized";
      throw new Error(
        coded(
          "islands_shell_value",
          `The island for part("${island.part.name}") reads \`${name}\` from the page, and it holds ${held}. On a page with csr = false, an island gets a copy of each page value it reads, so \`${name}\` can't reach it. Define it in a module the island imports, or move it inside the island's snippet.`,
        ),
      );
    }
    values[name] = value;
  }
  return values;
}

function nameOf(key: unknown) {
  if (typeof key === "string") {
    return key;
  }
  return typeof key === "symbol" ? Symbol.keyFor(key) : undefined;
}

function contextsOf(island: Shell, checked: Map<unknown, boolean>) {
  const kept: Sent["context"] = [];
  const dropped: Array<string> = [];
  for (const [key, value] of island.context) {
    if (typeof key === "string" && KIT_CONTEXTS.has(key)) {
      continue;
    }
    const name = nameOf(key);
    if (name == null || !sendable(value, checked)) {
      dropped.push(typeof key === "string" ? `"${key}"` : String(key));
      continue;
    }
    kept.push([typeof key === "symbol", name, value]);
  }
  if (dev && dropped.length > 0) {
    warnOnce(`contexts:${dropped.join(", ")}`, () =>
      console.warn(
        coded(
          "islands_shell_context",
          `On a page with csr = false, an island only gets contexts whose keys are strings or Symbol.for() keys and whose values can be serialized, so the island for part("${island.part.name}") won't get ${dropped.join(", ")}. Use context() from svelte-islands for a key that reaches it.`,
        ),
      ),
    );
  }
  return kept;
}

function scriptOf(
  shells: ReadonlyArray<Shell>,
  checked: Map<unknown, boolean>,
) {
  for (const island of shells) {
    const marked = markerOf(island);
    if (marked?.script == null || island.page == null) {
      continue;
    }
    const page = island.page();
    if (sendable(page, checked)) {
      return { id: marked.script, page, context: contextsOf(island, checked) };
    }
    if (dev) {
      warnOnce(`script:${marked.script}`, () =>
        console.warn(
          coded(
            "islands_shell_script",
            `The page around the island for part("${island.part.name}") has data that can't be serialized, so its script can't run in the browser, and its islands get a copy of each page value they read instead. Keep the page's data to values SvelteKit could serialize.`,
          ),
        ),
      );
    }
    return null;
  }
  return null;
}

function shellOf(shells: ReadonlyArray<Shell>, nonce: string | null) {
  const boot = bootOf();
  const files = boot?.files ?? [];
  if (files.length === 0 || shells.length === 0) {
    return null;
  }
  const checked = new Map<unknown, boolean>();
  const islands: Array<Sent> = [];
  const instances = new Map<object, number>();
  const scopes: Array<Record<string, unknown>> = [];
  const script = scriptOf(shells, checked);
  const liveOf = (island: Shell) => {
    const marked = markerOf(island);
    return script != null && marked?.script === script.id
      ? new Set(marked.live)
      : new Set<string>();
  };
  const scopeFor = (
    island: Shell,
    values: Record<string, unknown> | null,
    live: ReadonlySet<string>,
  ): Sent["scope"] => {
    if (values == null) {
      return null;
    }
    const marked = markerOf(island);
    const sent: NonNullable<Sent["scope"]> = {
      at: null,
      names: [],
      own: {},
      live: [...live],
    };
    let shared: Record<string, unknown> | null = null;
    if (marked != null) {
      sent.at = instances.get(marked.instance) ?? scopes.length;
      if (sent.at === scopes.length) {
        instances.set(marked.instance, sent.at);
        scopes.push({});
      }
      shared = scopes[sent.at] ?? null;
    }
    for (const [name, value] of Object.entries(values)) {
      if (shared == null || marked?.own.includes(name)) {
        sent.own[name] = value;
      } else {
        shared[name] = value;
        sent.names.push(name);
      }
    }
    return sent;
  };
  for (const island of shells) {
    const live = liveOf(island);
    let values: Record<string, unknown> | null;
    try {
      values = valuesOf(island, checked, live);
    } catch (error) {
      if (dev || !(error instanceof Error)) {
        throw error;
      }
      const { message } = error;
      warnOnce(message, () => console.error(message));
      continue;
    }
    const { page: _page, ...sent } = island;
    islands.push({
      ...sent,
      scope: scopeFor(island, values, live),
      context: contextsOf(island, checked),
    });
  }
  if (islands.length === 0) {
    return null;
  }
  const [entry = ""] = files;
  const data = serialize({ scopes, islands, script, version }, true).replaceAll(
    "<",
    String.raw`\u003c`,
  );
  const own = script == null ? [] : (boot?.scripts[script.id] ?? []);
  return {
    head: [
      ...files.map(
        (file) => `<link rel="modulepreload" href="${urlOf(file)}">`,
      ),
      ...own.map(
        (file) =>
          `<link rel="modulepreload" href="${urlOf(file)}" data-island-script>`,
      ),
    ],
    body: `<script type="application/json" id="svelte-islands">${data}</script><script type="module" src="${urlOf(entry)}"${attribute("nonce", nonce)}></script>`,
  };
}

function before(html: string, marker: string, text: string) {
  const at = html.indexOf(marker);
  return at === -1 || text === ""
    ? html
    : `${html.slice(0, at)}${text}${html.slice(at)}`;
}

const NONCE = /<script\b[^>]*?\snonce="([^"]+)"/u;

function inject(html: string, event: RequestEvent) {
  const found = requests.get(event.locals);
  if (found?.isHeaded === true) {
    return html;
  }
  if (found != null) {
    found.isHeaded = true;
    found.nonce = NONCE.exec(html)?.[1] ?? null;
  }
  let inline = 0;
  let external = 0;
  const parts = found?.parts ?? [];
  for (const sent of parts) {
    if (sent.isInline) {
      inline += sent.bytes;
    } else {
      external += sent.bytes;
    }
  }
  return traced(
    event,
    "page",
    {
      "svelte-islands.page.islands": found?.islands ?? 0,
      "svelte-islands.page.inline_bytes": inline,
      "svelte-islands.page.external_bytes": external,
    },
    (span) => {
      const isShell = isShellPage(html, event);
      span?.setAttribute("svelte-islands.page.shell", isShell);
      return injected(html, isShell, found);
    },
  );
}

function injected(
  html: string,
  isShell: boolean,
  found: ReturnType<typeof requests.get>,
) {
  const nonce = found?.nonce ?? null;
  const shell = isShell && found != null ? shellOf(found.shells, nonce) : null;
  const head = [
    ...(config.viewTransitions ? [VIEW_TRANSITIONS] : []),
    ...(isShell && config.speculation !== false
      ? [rulesFor(config.speculation, nonce)]
      : []),
    ...(found == null ? [] : building ? crawlable(found) : preloads(found)),
    ...(found == null ? [] : swapped(found.early, nonce)),
    ...(found != null && found.streams.length > 0
      ? [`<script${attribute("nonce", nonce)}>${STREAM}</script>`]
      : []),
    ...(html.includes('<tr class="island-rest"')
      ? [`<script${attribute("nonce", nonce)}>${ROWS}</script>`]
      : []),
    ...(shell?.head ?? []),
    ...(!isShell && found != null && found.statics > 0
      ? [`<meta name="svelte-islands-static" content="${found.statics}">`]
      : []),
  ];
  return before(
    before(html, "</head>", head.join("")),
    "</body>",
    shell?.body ?? "",
  );
}

function pageOf(event: RequestEvent, source = event.url.searchParams.get("u")) {
  if (source?.startsWith("/") !== true) {
    return null;
  }
  try {
    const target = new URL(source, event.url.origin);
    return target.origin === event.url.origin &&
      !target.pathname.startsWith(settings.prefix)
      ? target
      : null;
  } catch {
    return null;
  }
}

async function rerun(isMarkup: boolean, target: URL, event: RequestEvent) {
  const token = randomUUID();
  const found = new Map<string, Digest>();
  waiting.set(token, found);
  try {
    const data = isMarkup
      ? target
      : new URL(
          `${target.pathname.replace(/\/$/u, "")}/__data.json${target.search}`,
          event.url.origin,
        );
    const headers = new Headers({ [TOKEN]: token });
    const language = event.request.headers.get("accept-language");
    if (language != null) {
      headers.set("accept-language", language);
    }
    config.prepare({ url: data, headers }, event);
    const response = await event.fetch(data, { headers });
    await response.arrayBuffer();
    const isPersonal = [event.request.headers, headers].some(
      (sent) => sent.has("cookie") || sent.has("authorization"),
    );
    if (!isPersonal) {
      for (const made of found.values()) {
        publish(made, event);
      }
    }
    return found;
  } finally {
    waiting.delete(token);
  }
}

async function recover(file: string, event: RequestEvent) {
  const target = building || config.rebuild == null ? null : pageOf(event);
  if (target == null) {
    return null;
  }
  const isMarkup = file.endsWith(".html");
  const language = event.request.headers.get("accept-language") ?? "";
  const outcome = await tracedAsync(
    event,
    "rebuild",
    {
      "svelte-islands.rebuild.page": target.pathname,
      "svelte-islands.rebuild.queue": rebuild.queued(),
    },
    async (span) => {
      const result = await rebuild(
        [
          isMarkup ? "html" : "data",
          config.vary(event),
          language,
          `${target.pathname}${target.search}`,
        ].join("\n"),
        async () => rerun(isMarkup, target, event),
      );
      span?.setAttribute("svelte-islands.rebuild.outcome", result.status);
      return result;
    },
  );
  if (outcome.status === "busy") {
    throw new Error("busy");
  }
  const made = outcome.status === "ran" ? outcome.found.get(file) : undefined;
  if (made == null) {
    return null;
  }
  publish(made, event);
  return made.text;
}

const ALREADY_ENCODED = { encodeBody: "manual" } as const;

async function brotli(text: string) {
  try {
    const { brotliCompress, constants } = await import("node:zlib");
    return await new Promise<Uint8Array<ArrayBuffer> | null>((resolve) => {
      brotliCompress(
        text,
        {
          params: {
            [constants.BROTLI_PARAM_QUALITY]: text.length > 1024 ** 2 ? 5 : 9,
            [constants.BROTLI_PARAM_SIZE_HINT]: text.length,
          },
        },
        (error, result) => {
          resolve(error == null ? new Uint8Array(result) : null);
        },
      );
    });
  } catch {
    return null;
  }
}

async function squeeze(file: string, text: string) {
  const known = squeezed.get(file);
  if (known != null) {
    return known.work;
  }
  const entry = { size: 0, work: brotli(text) };
  squeezed.set(file, entry);
  const result = await entry.work;
  if (result == null) {
    squeezed.delete(file);
    return null;
  }
  entry.size = result.length;
  state.squeezed += result.length;
  for (const [oldest, { size }] of squeezed) {
    if (state.squeezed <= config.memory / 4) {
      break;
    }
    squeezed.delete(oldest);
    state.squeezed -= size;
  }
  return result;
}

async function encoded(file: string, text: string, event: RequestEvent) {
  const accepts = event.request.headers.get("accept-encoding") ?? "";
  return config.compress &&
    text.length >= MIN_COMPRESSED &&
    /\bbr\b/u.test(accepts)
    ? squeeze(file, text)
    : null;
}

async function shapes(event: RequestEvent) {
  await recallAll();
  const all: Record<string, string> = {};
  const older: Array<string> = [];
  for (const known of exemplars.values()) {
    for (const [key, found] of known) {
      all[key] = found.html;
      if (found.version !== version) {
        older.push(key);
      }
    }
  }
  const text = JSON.stringify({ shapes: all, older });
  const hash = hashOf(text);
  const compressed = await encoded(`${SHAPES}:${hash}`, text, event);
  return new Response(compressed ?? text, {
    ...ALREADY_ENCODED,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=600, stale-while-revalidate=86400",
      vary: "accept-encoding",
      etag: compressed == null ? `"${hash}"` : `"${hash}-br"`,
      ...(compressed != null && { "content-encoding": "br" }),
    },
  });
}

async function gatherFresh(target: URL, event: RequestEvent) {
  const token = randomUUID();
  const found: Array<Fresh> = [];
  gathering.set(token, found);
  try {
    const headers = new Headers({ [FRESH]: token, accept: "text/html" });
    const language = event.request.headers.get("accept-language");
    if (language != null) {
      headers.set("accept-language", language);
    }
    config.prepare({ url: target, headers }, event);
    const run = async () => {
      const response = await event.fetch(target, { headers });
      await response.arrayBuffer();
      return response.status;
    };
    return { status: await deadline(run(), limits().timeout), found };
  } catch {
    return { status: 502, found };
  } finally {
    gathering.delete(token);
  }
}

function privately(status: number, body: string | null = null) {
  return new Response(body, {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": PRIVATE,
      ...(status === 503 && { "retry-after": "1" }),
    },
  });
}

const TOKENS_LIMIT = 64 * 1024;
const TOKENS_COUNT = 64;

async function capped(request: Request, limit: number) {
  if (Number(request.headers.get("content-length") ?? 0) > limit) {
    return null;
  }
  if (request.body == null) {
    return "";
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return text + decoder.decode();
    }
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

async function askedFor(event: RequestEvent) {
  const { method } = event.request;
  if (method === "GET") {
    return { source: event.url.searchParams.get("u"), tokens: [] };
  }
  if (method !== "POST") {
    return null;
  }
  const text = await capped(event.request, TOKENS_LIMIT);
  if (text == null) {
    return null;
  }
  try {
    const body: unknown = JSON.parse(text);
    const source =
      typeof body === "object" && body != null && "u" in body ? body.u : null;
    const tokens =
      typeof body === "object" && body != null && "t" in body ? body.t : null;
    return {
      source: typeof source === "string" ? source : null,
      tokens: Array.isArray(tokens)
        ? tokens.filter((token): token is string => typeof token === "string")
        : [],
    };
  } catch {
    return null;
  }
}

function tokenOf(text: string): Token | null {
  const payload = verified(text);
  if (payload == null) {
    return null;
  }
  try {
    const value = deserialize(payload);
    return typeof value === "object" &&
      value != null &&
      "r" in value &&
      "m" in value
      ? (value as Token)
      : null;
  } catch {
    return null;
  }
}

async function renderAlone(
  texts: ReadonlyArray<string>,
  event: RequestEvent,
  page: URL,
) {
  if (texts.length === 0 || texts.length > TOKENS_COUNT) {
    return null;
  }
  const tokens: Array<Token> = [];
  for (const text of texts) {
    const token = tokenOf(text);
    if (
      token == null ||
      !readersByName.has(token.r) ||
      !freshBodies.has(token.m)
    ) {
      return null;
    }
    tokens.push(token);
  }
  try {
    const values = new Map<string, Promise<unknown>>();
    const found: Array<Fresh> = [];
    for (const token of tokens) {
      const read = readersByName.get(token.r);
      const load = freshBodies.get(token.m);
      if (read == null || load == null) {
        return null;
      }
      let value = values.get(token.r);
      if (value == null) {
        value = Promise.resolve(read(event, page));
        values.set(token.r, value);
      }
      const [{ body }, loaded] = await Promise.all([load(), value]);
      const made = part(token.n, loaded, { private: true });
      const context = new Map<unknown, unknown>(
        token.c.map(([isSymbol, name, held]) => [
          isSymbol ? Symbol.for(name) : name,
          held,
        ]),
      );
      const { result, reads } = reading(
        () =>
          render(Frame, {
            props: { body, value: loaded, scope: token.s ?? undefined },
            context,
            idPrefix: `f${made.hash.slice(0, 6).replaceAll("-", "_")}`,
          }).body,
      );
      found.push({
        key: token.k,
        html: result,
        part: made,
        needs: needsOf(reads, made),
      });
    }
    return found;
  } catch (error) {
    if (dev) {
      console.warn(error);
    }
    return null;
  }
}

async function freshen(event: RequestEvent) {
  const asked = await askedFor(event);
  const target = asked == null ? null : pageOf(event, asked.source);
  if (asked == null || target == null) {
    return privately(404);
  }
  if (asked.tokens.length > 0) {
    let alone: Awaited<ReturnType<typeof renderAlone>> | undefined;
    try {
      alone = await deadline(
        renderAlone(asked.tokens, event, target),
        limits().timeout,
      );
    } catch {
      alone = undefined;
    }
    if (alone === undefined) {
      return privately(502);
    }
    if (alone != null) {
      return privately(200, serialize(alone, true));
    }
  }
  const page = target.pathname;
  return tracedAsync(
    event,
    "fresh",
    {
      "svelte-islands.fresh.page": page,
      "svelte-islands.fresh.queue": freshTurns.queued(),
    },
    async (span) => {
      const outcome = (status: string) =>
        span?.setAttribute("svelte-islands.fresh.outcome", status);
      return gatherFor(target, event, outcome);
    },
  );
}

async function gatherFor(
  target: URL,
  event: RequestEvent,
  outcome: (status: "ran" | "barren" | "busy") => void,
) {
  const page = target.pathname;
  const isKnown = freshPages.has(page);
  if (!isKnown && (barren.get(page) ?? 0) > Date.now()) {
    outcome("barren");
    return privately(404);
  }
  if (!isKnown && freshTurns.isFull()) {
    outcome("busy");
    return privately(503);
  }
  outcome("ran");
  const work = async () => gatherFresh(target, event);
  const { status, found } = isKnown
    ? await work()
    : await freshTurns.pass(work);
  if (status === 200 && found.length > 0) {
    freshPages.add(page);
    bound(freshPages, PAGES);
    barren.delete(page);
  } else if (!isKnown) {
    barren.set(page, Date.now() + limits().cooldown);
    bound(barren, PAGES);
  }
  if (status !== 200 && status !== 404) {
    warnOnce(dev ? `fresh:${page}` : "fresh", () =>
      console.warn(
        coded(
          "islands_fresh_failed",
          `The server couldn't render ${page} for its fresh islands, so they show the page's own values. The server can't render a prerendered page again, so give each fresh island a reader in src/islands.server.ts, or render the page on the server and cache it with cache-control.`,
        ),
      ),
    );
  }
  return status === 200
    ? privately(200, serialize(found, true))
    : privately(502);
}

async function respond(event: RequestEvent) {
  const file = event.url.pathname.slice(settings.prefix.length);
  if (file === "fresh") {
    return freshen(event);
  }
  const key = file.replace(/\.json$/u, "");
  const isRead = ["GET", "HEAD"].includes(event.request.method);
  if (isRead && `${key}.json` === SHAPES) {
    return shapes(event);
  }
  if (!isRead || !FILE.test(file)) {
    return new Response(null, { status: 404 });
  }
  const etag = `"${file}"`;
  if (event.request.headers.get("if-none-match")?.includes(file) === true) {
    return new Response(null, {
      status: 304,
      headers: { etag, "cache-control": IMMUTABLE, vary: "accept-encoding" },
    });
  }
  let text: string | null = null;
  try {
    text =
      recent.get(key) ??
      (await quietly(config.store?.get(`p:${key}`))) ??
      (await recover(key, event));
  } catch {
    return new Response(null, {
      status: 503,
      headers: { "cache-control": "no-store", "retry-after": "1" },
    });
  }
  if (text == null) {
    return new Response(null, {
      status: 404,
      headers: { "cache-control": "no-store" },
    });
  }
  const compressed = await encoded(file, text, event);
  const type = file.endsWith(".html")
    ? "text/html; charset=utf-8"
    : "application/json; charset=utf-8";
  const init: ResponseInit & typeof ALREADY_ENCODED = {
    ...ALREADY_ENCODED,
    headers: {
      "content-type": type,
      "cache-control": IMMUTABLE,
      vary: "accept-encoding",
      etag: compressed == null ? etag : `"${file}-br"`,
      ...(compressed != null && { "content-encoding": "br" }),
    },
  };
  return new Response(compressed ?? text, init);
}

function lifetimeOf(platform: unknown) {
  if (typeof platform !== "object" || platform == null) {
    return null;
  }
  const { ctx, context } = platform as {
    ctx?: { waitUntil?: (work: Promise<unknown>) => void };
    context?: { waitUntil?: (work: Promise<unknown>) => void };
  };
  return ctx ?? context ?? null;
}

async function settle(event: RequestEvent) {
  const writes = requests.get(event.locals)?.writes ?? [];
  if (writes.length === 0) {
    return;
  }
  const work = Promise.all(writes);
  const lifetime = lifetimeOf(event.platform);
  if (lifetime?.waitUntil != null) {
    lifetime.waitUntil(work);
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    work,
    new Promise((resolve) => {
      timer = setTimeout(resolve, SETTLE);
    }),
  ]);
  clearTimeout(timer);
}

function watchCookies(event: RequestEvent) {
  const { cookies } = event;
  const found = track(event.locals);
  const { get, getAll } = cookies;
  cookies.get = (...args) => {
    found.isPersonal = true;
    return get.apply(cookies, args);
  };
  cookies.getAll = (...args) => {
    found.isPersonal = true;
    return getAll.apply(cookies, args);
  };
}

const installed = new WeakSet<object>();

const handler: Handle = async ({ event, resolve }) => {
  if (installed.has(event.locals)) {
    if (dev) {
      warnOnce("installed", () => {
        console.warn(
          coded(
            "islands_handle_twice",
            "The svelte-islands handle ran twice in one request, so the second one did nothing. The Vite plugin installs it for you, so remove it from hooks.server.ts, or set islands({ hooks: false }).",
          ),
        );
      });
    }
    return resolve(event);
  }
  installed.add(event.locals);
  if (dev && routeMap() == null) {
    warnOnce("plugin", () => {
      console.warn(
        coded(
          "islands_no_plugin",
          "svelte-islands needs its Vite plugin. Add islands() from svelte-islands/vite next to sveltekit() in vite.config.ts.",
        ),
      );
    });
  }
  await startTracing(event);
  if (event.url.pathname.startsWith(settings.prefix)) {
    return respond(event);
  }
  if (dev && config.warnOnCookies) {
    watchCookies(event);
  }
  const response = await resolve(event, {
    transformPageChunk: ({ html }) => inject(html, event),
  });
  const found = requests.get(event.locals);
  if (
    !config.shareStreamed &&
    found?.isStreamed === true &&
    !response.headers.has("cache-control")
  ) {
    response.headers.set("cache-control", "private, no-cache");
  }
  await settle(event);
  if (
    found == null ||
    found.streams.length === 0 ||
    response.body == null ||
    response.headers.get("content-type")?.startsWith("text/html") !== true
  ) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("etag");
  return new Response(appended(response.body, found.streams, found.nonce), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

/**
 * The SvelteKit handle that serves parts and deferred HTML and adds preload
 * links. The Vite plugin installs it for you; call it yourself only with
 * `islands({ hooks: false })`, and put it first in `sequence()`.
 *
 * @param options Settings for the handle.
 */
export function islandsHandle({
  store = null,
  memory = config.memory,
  prepare = () => {},
  vary = () => "",
  rebuild: limits = {},
  compress = true,
  warnOnCookies = true,
  shareStreamed = false,
  speculation = false,
  viewTransitions = false,
  streamTimeout = 10_000,
  key = null,
  readers = {},
}: {
  /** Persists parts, deferred HTML, and skeletons across restarts and servers. */
  store?: Store | null;
  /** How many characters of parts and deferred HTML to keep in memory. The default is 64 MiB. */
  memory?: number;
  /** Adjusts the internal request used to rebuild a part. */
  prepare?: Prepare;
  /** Returns anything other than an island's data that changes its text, such as the locale. */
  vary?: (event: RequestEvent) => string;
  /** Limits on rerunning a page to recover a missing part, or `false` to answer 404 instead. Fresh requests for a page not yet known to have fresh islands wait behind the same `concurrency` and `queue`. */
  rebuild?: RebuildOptions | false;
  /** Serves parts and the skeleton file with Brotli when the browser accepts it. The default is `true`. */
  compress?: boolean;
  /** Warns in dev when a public part is made after a request read cookies. The default is `true`. */
  warnOnCookies?: boolean;
  /**
   * Lets shared caches keep a response in which `stream()` left a promise
   * pending. The default is `false`: such a response gets
   * `cache-control: private, no-cache` unless it already has a `cache-control`,
   * so a CDN never keeps a copy whose HTML holds skeletons instead of content.
   */
  shareStreamed?: boolean;
  /**
   * Adds Speculation Rules to pages with `csr = false`, so the browser
   * prefetches or prerenders a same-origin page when a link is hovered. Links
   * with `data-sveltekit-preload-data="false"`, or inside an element with it, are left alone. The default is `false`.
   */
  speculation?: Speculation;
  /** Adds cross-document View Transitions to every page. The default is `false`. */
  viewTransitions?: boolean;
  /**
   * How many milliseconds a streamed island has to finish on the server before
   * it renders in the browser instead. The default is 10,000.
   */
  streamTimeout?: number;
  /**
   * Signs what a page sends with each fresh island's request, so the server
   * can render the island on its own. Give every server the same key, as a
   * long random string; pass several to accept the older ones while you
   * rotate, with the key to sign with first. The default is a random key for
   * each server process.
   */
  key?: string | ReadonlyArray<string> | null;
  /** The module whose exported readers fresh islands use, usually `src/islands.server.ts`. */
  readers?: Record<string, unknown>;
} = {}): Handle {
  const given = (key == null ? [] : [key].flat()).filter((each) => each !== "");
  if (given.length > 0) {
    keys.accepted = given.map((each) => Buffer.from(each, "utf8"));
    keys.sign = keys.accepted[0] ?? null;
    keys.isRandom = false;
  }
  for (const [name, value] of Object.entries(readers)) {
    if (!isReader(value)) {
      continue;
    }

    readerNames.set(value, name);
    readersByName.set(name, value);
  }
  config.store = store;
  config.memory = memory;
  config.prepare = prepare;
  config.vary = vary;
  config.rebuild = limits === false ? null : { ...REBUILD_DEFAULTS, ...limits };
  config.compress = compress;
  config.warnOnCookies = warnOnCookies;
  config.shareStreamed = shareStreamed;
  config.speculation = speculation;
  config.viewTransitions = viewTransitions;
  config.streamTimeout = streamTimeout;
  return handler;
}

/**
 * Waits a short while for slow values in a server `load`, then lets the rest
 * stream.
 *
 * Each value that settles within `budget` milliseconds comes back as itself, so
 * the page renders it into the server HTML. Each one still pending comes back as
 * its promise, which SvelteKit streams to the browser, and `<Await>` shows a
 * learned skeleton until it arrives. A rejected value comes back as its rejected
 * promise, so `<Await>` shows its `failed` snippet.
 *
 * Pass `budget: Infinity` to wait for everything, for example for crawlers that
 * don't run JavaScript.
 *
 * @param values The promises to wait for, by name.
 * @param options How long to wait.
 * @returns The same names, each holding its value or its pending promise.
 */
export async function stream<T extends Record<string, unknown>>(
  values: T,
  {
    budget = 150,
  }: {
    /** How many milliseconds to wait before streaming what is still pending. The default is 150. */
    budget?: number;
  } = {},
): Promise<{ [K in keyof T]: Awaited<T[K]> | Promise<Awaited<T[K]>> }> {
  const event = getRequestEvent();
  const entries = Object.entries(values);
  const settled = new Map<string, { value: unknown }>();
  const rejected = new Set<string>();
  const watched = entries.map(async ([key, value]) => {
    try {
      settled.set(key, { value: await value });
    } catch {
      rejected.add(key);
    }
  });
  if (budget === Infinity) {
    await Promise.all(watched);
  } else {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(watched),
      new Promise((done) => {
        timer = setTimeout(done, Math.max(0, budget));
      }),
    ]);
    clearTimeout(timer);
  }
  const result: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    const found = settled.get(key);
    if (found != null) {
      result[key] = found.value;
      continue;
    }
    if (value instanceof Promise && !rejected.has(key)) {
      track(event.locals).isStreamed = true;
    }
    result[key] = value;
  }
  return result as { [K in keyof T]: Awaited<T[K]> | Promise<Awaited<T[K]>> };
}

import { untrack } from "svelte";
import type { Fresh } from "./part.js";
import type { Handoff } from "./wire.js";
import { arrivals } from "./arrivals.svelte.js";
import { coded } from "./errors.js";
import { idle } from "./idle.js";
import { emit, isObserved } from "./observe.js";
import { deserialize, onArrival, Part, quietly, settings } from "./part.js";
import { fetchShapes, settleShell } from "./skeletons.js";
import { HANDOFF } from "./wire.js";

const BUDGET = 64 * 1024 ** 2;
const DELAYS = [1000, 3000, 5000];
const PREFETCH_BUDGET = 1024 ** 2;

export class Gone extends Error {}

const values = new Map<string, { value: unknown; bytes: number }>();
const pending = new Map<string, Promise<unknown>>();
const claimed = new WeakSet<Element>();
const refreshed = new Set<string>();
const wants = new Set<(want: Want) => void>();
type Prefetched = {
  part: Part;
  outcome: "pending" | "arrived" | "used" | "late";
};

const prefetched = new Map<string, Prefetched>();
const state: {
  held: number;
  prefetched: number;
  prefetchedOn: string;
  isBooted: boolean;
  isListening: boolean;
  findingOn: string | null;
  isSummarizing: boolean;
  reads: Set<Part> | null;
} = {
  held: 0,
  prefetched: 0,
  prefetchedOn: "",
  isBooted: false,
  isListening: false,
  findingOn: null,
  isSummarizing: false,
  reads: null,
};

/** Why the reader needs everything now: find in page, or printing. */
export type Want = "find" | "print";

export type Claimed = {
  state: "static" | "deferred" | "client" | "fresh";
  file: string | null;
  needs: string | null;
  isBusy: boolean;
  element: HTMLElement;
};

function keep(hash: string, value: unknown, bytes: number) {
  state.held += bytes - (values.get(hash)?.bytes ?? 0);
  values.delete(hash);
  values.set(hash, { value, bytes });
  arrivals.bump();
  for (const [oldest, kept] of values) {
    if (oldest === hash || state.held <= BUDGET) {
      break;
    }
    values.delete(oldest);
    state.held -= kept.bytes;
  }
}

const asyncReads: { current: (() => Set<Part> | undefined) | null } = {
  current: null,
};

export function trackReadsWith(found: () => Set<Part> | undefined) {
  asyncReads.current = found;
}

export function reading<T>(run: () => T) {
  const outer = state.reads;
  const found = new Set<Part>();
  state.reads = found;
  try {
    return { result: run(), reads: found };
  } finally {
    state.reads = outer;
  }
}

export function needsOf(found: Set<Part>, self: Part) {
  const needs = found
    .values()
    .filter(
      (read) =>
        read.hash !== self.hash && read.loaded != null && !read.isInline,
    )
    .map((read) => [read.hash, read.source, read.bytes])
    .toArray();
  return needs.length === 0 ? null : JSON.stringify(needs);
}

export function partsOf(needs: string | null) {
  return needs == null
    ? []
    : (JSON.parse(needs) as Array<[string, string, number]>).map(
        ([hash, source, bytes]) =>
          new Part({ name: hash, hash, source, bytes }),
      );
}

/**
 * Reads a part's value if it's already here, without requesting it. Use it in
 * script or markup, where it stays reactive to the part arriving.
 *
 * @param part The part to read.
 * @returns The value in a wrapper, or `null` if the part hasn't arrived.
 */
export function peek<T>(part: Part<T>): { value: T } | null {
  (state.reads ?? asyncReads.current?.())?.add(part);
  if (part.loaded != null) {
    return part.loaded;
  }
  void arrivals.version;
  const found = values.get(part.hash);
  if (found == null) {
    return null;
  }
  values.delete(part.hash);
  values.set(part.hash, found);
  return { value: found.value as T };
}

type Priority = "high" | "low" | "auto";

function here() {
  return `${location.pathname}${location.search}`;
}

function pageFor(source: string) {
  return source === location.pathname ? here() : source;
}

async function fetched(name: string, source: string, priority: Priority) {
  const url = new URL(`${settings.prefix}${name}`, location.origin);
  const response = await fetch(url, { priority });
  if (response.ok) {
    return response.text();
  }
  if (response.status !== 404) {
    throw new Error(`${response.status} ${response.statusText}`);
  }
  url.searchParams.set("u", pageFor(source));
  const rebuilt = await fetch(url, { priority });
  if (rebuilt.ok) {
    return rebuilt.text();
  }
  throw rebuilt.status === 404
    ? new Gone(name)
    : new Error(`${rebuilt.status} ${rebuilt.statusText}`);
}

async function pause(delay: number) {
  await new Promise((resolve) => {
    setTimeout(resolve, delay);
  });
}

async function persist<T>(run: () => Promise<T>) {
  for (const delay of DELAYS) {
    try {
      return await run();
    } catch (error) {
      if (error instanceof Gone) {
        throw error;
      }
      await pause(delay);
    }
  }
  return run();
}

function shared() {
  const scope: typeof globalThis & Partial<Record<typeof HANDOFF, Handoff>> =
    globalThis;
  return (scope[HANDOFF] ??= {});
}

type Batch = { found: Promise<Array<Fresh>>; taken: Map<string, number> };

const freshened: { batch: Batch | null } = { batch: null };

function tokensFor(wanted: Iterable<string>) {
  const found = new Map<string, Array<string>>();
  for (const element of document.querySelectorAll<HTMLElement>(
    "[data-island-fresh]",
  )) {
    const key = element.dataset.islandFreshKey ?? "";
    const token = element.dataset.islandFresh ?? "";
    found.set(key, [...(found.get(key) ?? []), token]);
  }
  const tokens: Array<string> = [];
  for (const key of wanted) {
    const own = found.get(key);
    if (own == null) {
      return [];
    }
    tokens.push(...own);
  }
  return tokens;
}

async function fetchFresh(taken: ReadonlyMap<string, number>) {
  await pause(0);
  const page = here();
  const url = new URL(`${settings.prefix}fresh`, location.origin);
  const tokens = tokensFor(taken.keys());
  if (tokens.length === 0) {
    url.searchParams.set("u", page);
  }
  const response = await fetch(url, {
    cache: "no-store",
    priority: "high",
    ...(tokens.length > 0 && {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ u: page, t: tokens }),
    }),
  });
  if (!response.ok) {
    throw response.status === 503
      ? new Error(response.statusText)
      : new Gone("fresh");
  }
  return deserialize(await response.text()) as Array<Fresh>;
}

async function settle(promise: Promise<unknown>, done: () => void) {
  try {
    await promise;
  } catch {
    return;
  } finally {
    done();
  }
}

export async function freshOf<T = unknown>(
  key: string,
): Promise<Fresh<T> | null> {
  let batch = freshened.batch;
  if (batch == null) {
    const taken = new Map<string, number>();
    const made: Batch = {
      found: persist(async () => fetchFresh(taken)),
      taken,
    };
    const clear = () => {
      if (freshened.batch === made) {
        freshened.batch = null;
      }
    };
    void settle(made.found, clear);
    freshened.batch = made;
    batch = made;
  }
  const index = batch.taken.get(key) ?? 0;
  batch.taken.set(key, index + 1);
  const found = await batch.found;
  return (
    (found.filter((island) => island.key === key)[index] as
      | Fresh<T>
      | undefined) ?? null
  );
}

export const STREAMED = "~";

function arrivedOf(id: string): string | null | undefined {
  const { arrived } = shared();
  if (arrived?.has(id) === true) {
    const html = arrived.get(id) ?? null;
    arrived.delete(id);
    return html;
  }
  const template = document.querySelector(
    `template[data-island-for="${CSS.escape(id)}"]`,
  );
  if (!(template instanceof HTMLTemplateElement)) {
    return undefined;
  }
  template.remove();
  if (Object.hasOwn(template.dataset, "islandFailed")) {
    return null;
  }
  // eslint-disable-next-line unicorn/prefer-dom-node-html-methods
  return template.innerHTML;
}

export function streamedNow(id: string) {
  return arrivedOf(id) ?? null;
}

export async function streamedOf(id: string) {
  const found = arrivedOf(id);
  const failed = () =>
    new Error(`The server couldn't finish the streamed island ${id}.`);
  if (found !== undefined) {
    if (found == null) {
      throw failed();
    }
    return found;
  }
  return new Promise<string>((resolve, reject) => {
    const waiting = (shared().streamed ??= new Map());
    const settle = (html: string | null) => {
      waiting.delete(id);
      if (html == null) {
        reject(failed());
      } else {
        resolve(html);
      }
    };
    waiting.set(id, settle);
    const last = () => {
      if (waiting.get(id) === settle) {
        settle(arrivedOf(id) ?? null);
      }
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", last, { once: true });
    } else {
      last();
    }
  });
}

export function holdSwaps() {
  shared().isClaiming = true;
}

async function handed(file: string) {
  const { early } = shared();
  const found = early?.get(file);
  early?.delete(file);
  return found ?? null;
}

export async function markupOf(
  file: string,
  source: string,
  { name, hash }: Part,
) {
  const started = performance.now();
  try {
    const text =
      (await handed(file)) ??
      (await persist(async () => fetched(file, source, "auto")));
    if (isObserved()) {
      emit({
        type: "markup",
        name,
        hash,
        bytes: text.length,
        duration: performance.now() - started,
      });
    }
    return text;
  } catch (error) {
    report(name, hash, error);
    throw error;
  }
}

function report(name: string, hash: string, error: unknown) {
  console.warn(
    coded("islands_part_failed", `Couldn't load the part "${name}".`),
    error,
  );
  if (isObserved()) {
    emit({ type: "fail", name, hash, message: String(error) });
  }
}

export function markupNow(name: string, source: string) {
  const url = new URL(`${settings.prefix}${name}`, location.origin);
  const send = () => {
    const request = new XMLHttpRequest();
    request.open("GET", url, false);
    request.send();
    return request;
  };
  try {
    let found = send();
    if (found.status === 404) {
      url.searchParams.set("u", pageFor(source));
      found = send();
    }
    return found.status === 200 ? found.responseText : null;
  } catch {
    return null;
  }
}

/**
 * Reads a part right now, blocking the page with a synchronous request if it
 * has to. Keep it for moments that can't wait, such as `beforeprint`.
 *
 * @param part The part to read.
 * @returns The value in a wrapper, or `null` if the request failed.
 */
export function loadNow<T>(part: Part<T>): { value: T } | null {
  const known = peek(part);
  if (known != null) {
    return known;
  }
  const text = markupNow(`${part.hash}.json`, part.source);
  if (text == null) {
    return null;
  }
  const value = deserialize(text) as T;
  keep(part.hash, value, part.bytes);
  return { value };
}

async function request(part: Part, priority: Priority) {
  const started = performance.now();
  try {
    const value = deserialize(
      await persist(async () =>
        fetched(`${part.hash}.json`, part.source, priority),
      ),
    );
    keep(part.hash, value, part.bytes);
    if (isObserved()) {
      emit({
        type: "load",
        name: part.name,
        hash: part.hash,
        bytes: part.bytes,
        duration: performance.now() - started,
        isPrefetch: priority === "low",
      });
    }
    return value;
  } catch (error) {
    report(part.name, part.hash, error);
    throw error;
  } finally {
    pending.delete(part.hash);
  }
}

/**
 * Requests a part's value, or returns it if it's already here. Requests for the
 * same part share one download, and failed downloads are retried.
 *
 * @param part The part to read.
 * @returns The value.
 */
export async function load<T>(part: Part<T>): Promise<T> {
  return fetchPart(part, "auto");
}

export async function loadSoon<T>(part: Part<T>): Promise<T> {
  return fetchPart(part, "high");
}

async function fetchPart<T>(part: Part<T>, priority: Priority): Promise<T> {
  const early = priority === "low" ? null : prefetched.get(part.hash);
  if (early?.outcome === "pending") {
    early.outcome = "late";
  } else if (early?.outcome === "arrived") {
    early.outcome = "used";
  }
  const known = untrack(() => peek(part));
  if (known != null) {
    return known.value;
  }
  let found = pending.get(part.hash);
  if (found == null) {
    found = request(part, priority);
    pending.set(part.hash, found);
  }
  return (await found) as T;
}

function isThrifty() {
  const { connection } = navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  };
  return (
    connection?.saveData === true ||
    connection?.effectiveType === "slow-2g" ||
    connection?.effectiveType === "2g"
  );
}

export function isPrefetched(part: Part) {
  return prefetched.has(part.hash);
}

function summarize() {
  if (prefetched.size === 0) {
    return;
  }
  if (isObserved()) {
    emit({
      type: "prefetch",
      parts: prefetched
        .values()
        .map(({ part, outcome }) => ({
          name: part.name,
          hash: part.hash,
          outcome:
            outcome === "pending" || outcome === "arrived"
              ? ("wasted" as const)
              : outcome,
        }))
        .toArray(),
    });
  }
  prefetched.clear();
}

export function prefetch(parts: ReadonlyArray<Part>, extra: () => void) {
  const missing = parts.filter(
    (part) => peek(part) == null && !pending.has(part.hash),
  );
  let bytes = 0;
  for (const part of missing) {
    bytes += part.bytes;
  }
  const page = here();
  if (state.prefetchedOn !== page) {
    summarize();
    state.prefetchedOn = page;
    state.prefetched = 0;
  }
  if (!state.isSummarizing) {
    state.isSummarizing = true;
    addEventListener("pagehide", summarize);
  }
  if (isThrifty() || state.prefetched + bytes > PREFETCH_BUDGET) {
    return;
  }
  state.prefetched += bytes;
  for (const part of missing) {
    const entry: Prefetched = { part, outcome: "pending" };
    prefetched.set(part.hash, entry);
    const arrive = async () => {
      await fetchPart(part, "low");
      if (entry.outcome === "pending") {
        entry.outcome = "arrived";
      }
    };
    void quietly(arrive());
  }
  extra();
}

onArrival((part) => {
  if (typeof window !== "undefined" && part.isEager && part.loaded == null) {
    void quietly(load(part));
  }
});

export function isFirstGone(error: unknown, hash: string) {
  if (!(error instanceof Gone) || refreshed.has(hash)) {
    return false;
  }
  refreshed.add(hash);
  return true;
}

function announce(want: Want) {
  for (const run of wants) {
    try {
      run(want);
    } catch (error) {
      reportError(error);
    }
  }
}

function listen() {
  if (state.isListening) {
    return;
  }
  state.isListening = true;
  addEventListener("beforeprint", () => {
    announce("print");
  });
  addEventListener("pointerdown", () => {
    state.findingOn = null;
  });
  addEventListener("keydown", (event) => {
    state.findingOn = null;
    if (
      !(event.ctrlKey || event.metaKey) ||
      event.defaultPrevented ||
      event.key.toLowerCase() !== "f"
    ) {
      return;
    }
    state.findingOn = here();
    announce("find");
  });
}

/**
 * Calls back when the reader needs content that's waiting on the page: when they
 * open find in page, or are about to print. Use it for anything you load later.
 *
 * @param run Called with the reason. Printing needs its content before this returns.
 * @returns A function that stops listening.
 */
export function whenWanted(run: (want: Want) => void): () => void {
  listen();
  wants.add(run);
  if (state.findingOn === here()) {
    queueMicrotask(() => {
      if (wants.has(run)) {
        run("find");
      }
    });
  }
  return () => {
    wants.delete(run);
  };
}

export function boot() {
  if (state.isBooted) {
    return;
  }
  state.isBooted = true;
  idle(() => {
    void quietly(fetchShapes());
  });
}

const CLAIMABLE: ReadonlySet<string> = new Set([
  "static",
  "deferred",
  "client",
  "fresh",
]);

function isClaimable(value: string | undefined): value is Claimed["state"] {
  return value != null && CLAIMABLE.has(value);
}

export function claim(
  part: Part,
  key: string,
  reserve?: string,
): Claimed | null {
  if (typeof document === "undefined" || state.isBooted) {
    return null;
  }
  shared().isClaiming = true;
  const candidates = document.querySelectorAll(
    `[data-island="${CSS.escape(part.hash)}"]`,
  );
  for (const element of candidates) {
    if (!(element instanceof HTMLElement) || claimed.has(element)) {
      continue;
    }
    const found = element.dataset.islandState;
    if (isClaimable(found)) {
      claimed.add(element);
      const skeleton = element.querySelector<HTMLElement>(
        ":scope > .island-shell",
      );
      if (found !== "static" && skeleton != null) {
        settleShell(skeleton, key, part.bytes, reserve);
      }
      return {
        state: found,
        file: element.dataset.islandFile ?? null,
        needs: element.dataset.islandNeeds ?? null,
        isBusy: element.getAttribute("aria-busy") === "true",
        element,
      };
    }
  }
  return null;
}

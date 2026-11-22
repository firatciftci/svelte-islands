import { version } from "$app/env";
import type { Learned } from "./part.js";
import type { Store } from "./stores.js";
import { bound } from "./lru.js";
import { outline } from "./outline.js";
import { quietly } from "./part.js";
import { nearest, sized } from "./sizes.js";
import { skeletonize } from "./skeleton.js";

const NAMES = "skeleton-names";
const RELEARN = 10 * 60_000;
const VIEWS = 256;
const OUTLINES = 4096;
const HOLLOW = 3;
const HOLLOW_VIEWS = 4096;

type Exemplar = { html: string; at: number; version: string };

function learned(found: Exemplar | undefined, isOwn: boolean): Learned | null {
  return found == null
    ? null
    : { html: found.html, isBorrowed: !isOwn || found.version !== version };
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

export function exemplarStore({
  store,
  write,
}: {
  store: () => Store | null;
  write: (key: string, text: string) => void;
}) {
  const exemplars = new Map<string, Map<string, Exemplar>>();
  const asked = new Set<string>();
  const outlines = new Map<string, string>();
  const hollow = new Map<string, { count: number; at: number }>();
  const state: { names: Promise<unknown> | null } = { names: null };

  function examplesOf(name: string) {
    let known = exemplars.get(name);
    if (known == null) {
      known = new Map();
      exemplars.set(name, known);
    }
    return known;
  }

  async function recall(name: string) {
    const found = store();
    if (found == null || asked.has(name)) {
      return;
    }
    asked.add(name);
    try {
      const text = await found.get(`skeletons:${name}`);
      const parsed: unknown = text == null ? null : JSON.parse(text);
      if (typeof parsed !== "object" || parsed == null) {
        return;
      }
      const known = examplesOf(name);
      for (const [key, entry] of Object.entries(parsed)) {
        const html: unknown = Reflect.get(new Object(entry), "html");
        const made: unknown = Reflect.get(new Object(entry), "version");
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

  async function recallAll() {
    const found = store();
    if (found == null) {
      return;
    }
    const recallNames = async () => {
      const text = await found.get(NAMES);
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
    await store()?.set(NAMES, JSON.stringify(exemplars.keys().toArray()));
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
      write(`skeletons:${name}`, JSON.stringify(stored(known)));
    }
    if (isNew) {
      void quietly(index());
    }
    return { html: shaped, isBorrowed: false };
  }

  function shape(name: string) {
    const known = exemplars.get(name);
    const found =
      known == null
        ? undefined
        : nearest((near) => known.get(near), name, null);
    return learned(found, found != null && found === known?.get(name));
  }

  async function shapes() {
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
    return { shapes: all, older };
  }

  function outlined(
    identity: string,
    html: () => string | null,
    view?: string,
  ) {
    const found = outlines.get(identity);
    if (found != null) {
      return found;
    }
    const seen = view == null ? null : hollow.get(view);
    if (
      seen != null &&
      seen.count >= HOLLOW &&
      Date.now() - seen.at < RELEARN
    ) {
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
        bound(hollow, HOLLOW_VIEWS);
      } else {
        hollow.delete(view);
      }
    }
    outlines.set(identity, made);
    bound(outlines, OUTLINES);
    return made;
  }

  return { recall, learn, shape, shapes, outlined };
}

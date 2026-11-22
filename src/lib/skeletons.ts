import type { Attachment } from "svelte/attachments";
import { version as kitVersion } from "$app/env";
import { fitShell } from "./fit.js";
import { idle } from "./idle.js";
import { quietly, settings } from "./part.js";
import { nearest, sized } from "./sizes.js";

const SHAPES = "skeletons.json";
const SAVED = "svelte-islands:skeletons";
const SAVED_LIMIT = 512 * 1024;
const BUSY = ".island-shell, [aria-busy='true']";
const RETRY = 250;
const RETRY_LIMIT = 4000;
const SCOPED = /\bsvelte-[a-z\d]{4,}\b/gu;
const WIDTHS = [48, 41, 45, 33, 47, 38, 29, 44];

type Shape = { html: string; version: string | null };

const skeletons = new Map<string, Shape>();
const saved = new Map<string, Shape>();
const sheetClasses = new WeakMap<CSSStyleSheet, Set<string>>();
const state: {
  isRead: boolean;
  shaper: Promise<(element: Element) => string | null> | null;
} = { isRead: false, shaper: null };

function nothing() {}

function built() {
  const kit: unknown = kitVersion;
  return settings.version ?? (typeof kit === "string" ? kit : "");
}

function classesOf(sheet: CSSStyleSheet | null): Set<string> {
  if (sheet == null) {
    return new Set();
  }
  let found = sheetClasses.get(sheet);
  if (found == null) {
    found = new Set();
    try {
      for (const rule of sheet.cssRules) {
        const imported =
          "styleSheet" in rule
            ? classesOf(rule.styleSheet as CSSStyleSheet)
            : [];
        for (const name of [
          ...(rule.cssText.match(SCOPED) ?? []),
          ...imported,
        ]) {
          found.add(name);
        }
      }
    } catch {}
    sheetClasses.set(sheet, found);
  }
  return found;
}

function isCurrent(html: string) {
  const used = html.match(SCOPED);
  if (used == null) {
    return true;
  }
  const sheets = [...document.styleSheets].map((sheet) => classesOf(sheet));
  return used.every((name) => sheets.some((found) => found.has(name)));
}

function usable(shapes: Map<string, Shape>, key: string) {
  const found = shapes.get(key);
  if (found == null) {
    return;
  }
  if (found.version !== built()) {
    if (!isCurrent(found.html)) {
      shapes.delete(key);
      return;
    }
    found.version = built();
  }
  return found.html;
}

function read() {
  if (typeof document === "undefined" || state.isRead) {
    return;
  }
  state.isRead = true;
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SAVED) ?? "null");
    if (typeof parsed !== "object" || parsed == null) {
      return;
    }
    for (const [key, entry] of Object.entries(parsed)) {
      if (
        Array.isArray(entry) &&
        typeof entry[0] === "string" &&
        typeof entry[1] === "string"
      ) {
        saved.set(key, { html: entry[0], version: entry[1] });
      }
    }
  } catch {
    saved.clear();
  }
}

function savedText() {
  return JSON.stringify(
    Object.fromEntries(
      saved
        .entries()
        .map(([key, found]) => [key, [found.html, found.version ?? ""]]),
    ),
  );
}

function save(key: string, html: string) {
  saved.delete(key);
  saved.set(key, { html, version: built() });
  try {
    let text = savedText();
    while (text.length > SAVED_LIMIT && saved.size > 1) {
      const oldest = saved.keys().next();
      if (oldest.done === true) {
        break;
      }
      saved.delete(oldest.value);
      text = savedText();
    }
    localStorage.setItem(SAVED, text);
  } catch {}
}

export async function fetchShapes() {
  const response = await fetch(`${settings.prefix}${SHAPES}`);
  if (!response.ok) {
    return;
  }
  const found: unknown = await response.json();
  const shapes: unknown = Reflect.get(new Object(found), "shapes");
  if (typeof shapes !== "object" || shapes == null) {
    return;
  }
  const older: unknown = Reflect.get(new Object(found), "older");
  const stale = new Set(Array.isArray(older) ? older : []);
  for (const [key, html] of Object.entries(shapes)) {
    if (typeof html === "string" && skeletons.get(key)?.version !== built()) {
      skeletons.set(key, { html, version: stale.has(key) ? null : built() });
    }
  }
}

export function skeletonOf(name: string, bytes: number | null = null) {
  read();
  return (
    nearest((near) => usable(skeletons, near), name, bytes) ??
    nearest((near) => usable(saved, near), name, bytes) ??
    null
  );
}

export function fallback(bytes: number, reserve?: string | null) {
  if (reserve != null) {
    return `<div class="island-fallback"><span class="island-media" style="block-size:${reserve.replaceAll(/[\\"&;<>]/gu, "")}"></span></div>`;
  }
  const lines = Math.min(12, Math.max(3, Math.round(Math.log2(bytes / 512))));
  const bones = Array.from(
    { length: lines },
    (_, at) =>
      `<span class="island-bone island-line" style="--n:${WIDTHS[at % WIDTHS.length] ?? 40}"></span>`,
  ).join("");
  return `<div class="island-fallback">${bones}</div>`;
}

export function shellOf(name: string, bytes: number | null, reserve?: string) {
  return skeletonOf(name, bytes) ?? fallback(bytes ?? 0, reserve);
}

export function settleShell(
  shell: HTMLElement,
  name: string,
  bytes: number | null,
  reserve?: string,
) {
  const html = shell.getHTML();
  const isBorrowed = shell.dataset.islandBorrowed != null;
  const isFallback = shell.querySelector(":scope > .island-fallback") != null;
  delete shell.dataset.islandBorrowed;
  if (isFallback || (isBorrowed && !isCurrent(html))) {
    const known = skeletonOf(name, bytes);
    if (known != null || !isFallback) {
      shell.innerHTML = known ?? fallback(bytes ?? 0, reserve);
    }
  } else if (!isBorrowed) {
    const key = sized(name, bytes);
    if (skeletons.get(key)?.version !== built()) {
      skeletons.set(key, { html, version: built() });
    }
  }
  fitShell(shell, name, bytes);
}

async function loadShaper() {
  const { shape } = await import("./skeleton.js");
  return shape;
}

export async function shaper() {
  state.shaper ??= loadShaper();
  return state.shaper;
}

async function learnFrom(key: string, element: Element) {
  const shape = await shaper();
  const shaped = shape(element);
  if (
    shaped != null &&
    shaped !== "" &&
    skeletons.get(key)?.version !== built()
  ) {
    skeletons.set(key, { html: shaped, version: built() });
    save(key, shaped);
  }
}

export function capture(
  name: string,
  element: Element,
  bytes: number | null = null,
) {
  read();
  const key = sized(name, bytes);
  if (skeletons.get(key)?.version === built()) {
    return nothing;
  }
  let wait = RETRY;
  let cancel = nothing;
  const attempt = () => {
    if (element.querySelector(BUSY) != null) {
      const timer = setTimeout(() => {
        cancel = idle(attempt);
      }, wait);
      wait = Math.min(wait * 2, RETRY_LIMIT);
      cancel = () => {
        clearTimeout(timer);
      };
      return;
    }
    void quietly(learnFrom(key, element));
  };
  cancel = idle(attempt);
  return () => {
    cancel();
  };
}

/**
 * An attachment that records an element's shape as the skeleton for `name`, for
 * content you render yourself without an island.
 *
 * @param name The skeleton's name.
 * @returns The attachment, for `{@attach learn("name")}`.
 */
export function learn(name: string): Attachment {
  return (element: Element) => capture(name, element);
}

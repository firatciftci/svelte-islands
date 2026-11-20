export const FITS = "svelte-islands:fits";
const BUCKET = 64;
const SCOPED = /\bsvelte-[a-z\d]{4,}\b/gu;

type Fit = { pads: Array<[width: number, pad: number]>; item: number | null };

type Plan = {
  shell: HTMLElement;
  rows: Array<[row: HTMLElement, item: number | null]>;
  pad: number;
  last: Element | null;
  display: string;
  padding: number;
};

export type Before = {
  height: number;
  pad: number;
  width: number;
  rest: number;
  item: number;
};

export const fits = new Map<string, Fit>();
const queued = new Map<HTMLElement, string>();
const sheetClasses = new WeakMap<CSSStyleSheet, Set<string>>();
const state = { isRead: false, frame: 0 };

export function boxes(element: Element): Array<Element> {
  return getComputedStyle(element).display === "contents"
    ? [...element.children].flatMap((child) => boxes(child))
    : [element];
}

export function heightOf(element: Element) {
  const rects = boxes(element).map((box) => box.getBoundingClientRect());
  return rects.length === 0
    ? 0
    : Math.max(...rects.map(({ bottom }) => bottom)) -
        Math.min(...rects.map(({ top }) => top));
}

function isPair(entry: unknown): entry is [number, number] {
  return (
    Array.isArray(entry) &&
    entry.length === 2 &&
    entry.every((value) => Number.isFinite(value))
  );
}

export function strideOf(rows: Array<Element>) {
  const first = rows[0]?.getBoundingClientRect();
  const last = rows.at(-1)?.getBoundingClientRect();
  const stride =
    first == null || last == null
      ? 0
      : rows.length > 1
        ? (last.top - first.top) / (rows.length - 1)
        : first.height;
  return stride > 0 ? Math.round(stride * 10) / 10 : null;
}

export function samplesOf(rest: Element) {
  return [...(rest.parentElement?.children ?? [])].filter(
    (row) => row.localName === "tr" && !row.classList.contains("island-rest"),
  );
}

export function readFits() {
  if (typeof localStorage === "undefined" || state.isRead) {
    return;
  }
  state.isRead = true;
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(FITS) ?? "null");
    if (typeof parsed !== "object" || parsed == null) {
      return;
    }
    for (const [key, found] of Object.entries(parsed)) {
      const pads: unknown = Reflect.get(new Object(found), "pads");
      const item: unknown = Reflect.get(new Object(found), "item");
      fits.set(key, {
        pads: Array.isArray(pads) ? pads.filter((entry) => isPair(entry)) : [],
        item: typeof item === "number" && Number.isFinite(item) ? item : null,
      });
    }
  } catch {
    fits.clear();
  }
}

function containerOf(target: Element) {
  let found = target.parentElement;
  while (found != null && getComputedStyle(found).display === "contents") {
    found = found.parentElement;
  }
  return found;
}

function widthOf(target: Element) {
  return Math.round((containerOf(target)?.clientWidth ?? innerWidth) / BUCKET);
}

function padFor(fit: Fit, width: number) {
  let best: [number, number] | null = null;
  for (const entry of fit.pads) {
    const distance = Math.abs(entry[0] - width);
    if (
      distance <= 1 &&
      (best == null || distance < Math.abs(best[0] - width))
    ) {
      best = entry;
    }
  }
  return best?.[1] ?? 0;
}

function apply({ shell, rows, pad, last, display, padding }: Plan) {
  for (const [row, item] of rows) {
    if (item != null) {
      row.style.setProperty("--island-item", `${String(item)}px`);
    }
  }
  shell.dataset.islandPad = String(pad);
  if (pad <= 0) {
    return;
  }
  if (
    display !== "" &&
    display !== "contents" &&
    !display.startsWith("inline") &&
    last instanceof HTMLElement
  ) {
    last.style.paddingBlockEnd = `${String(padding + pad)}px`;
    return;
  }
  const spacer = document.createElement("div");
  spacer.className = "island-pad";
  spacer.style.blockSize = `${String(pad)}px`;
  shell.append(spacer);
}

function flush() {
  state.frame = 0;
  const plans: Array<Plan> = [];
  for (const [shell, key] of queued) {
    if (!shell.isConnected || shell.dataset.islandPad != null) {
      continue;
    }
    const fit = fits.get(key);
    const last = shell.lastElementChild;
    const style = last == null ? null : getComputedStyle(last);
    plans.push({
      shell,
      rows: [...shell.querySelectorAll<HTMLElement>(".island-rest")]
        .filter(
          (row) =>
            row.style.getPropertyValue("--island-item") !== "" ||
            getComputedStyle(row).getPropertyValue("--island-item") === "",
        )
        .map((row) => [row, fit?.item ?? strideOf(samplesOf(row))]),
      pad: fit == null ? 0 : padFor(fit, widthOf(shell.parentElement ?? shell)),
      last,
      display: style?.display ?? "",
      padding:
        style == null ? 0 : Number(style.paddingBlockEnd.slice(0, -2)) || 0,
    });
  }
  queued.clear();
  for (const plan of plans) {
    apply(plan);
  }
}

export function fitShell(shell: HTMLElement, key: string) {
  if (
    shell.dataset.islandPad != null ||
    shell.querySelector(":scope > .island-fallback") != null
  ) {
    return;
  }
  readFits();
  if (!fits.has(key) && shell.querySelector(".island-rest") == null) {
    return;
  }
  queued.set(shell, key);
  state.frame ||= requestAnimationFrame(flush);
}

export function measureShell(target: Element): Before | null {
  const shell = target.querySelector<HTMLElement>(":scope > .island-shell");
  if (
    shell == null ||
    shell.querySelector(":scope > .island-fallback") != null
  ) {
    return null;
  }
  let rest = 0;
  let restHeight = 0;
  for (const row of shell.querySelectorAll<HTMLElement>(".island-rest")) {
    rest += Number(row.style.getPropertyValue("--island-rest")) || 0;
    restHeight += row.getBoundingClientRect().height;
  }
  return {
    height: heightOf(target),
    pad: Number(shell.dataset.islandPad ?? 0) || 0,
    width: widthOf(target),
    rest,
    item: rest > 0 ? restHeight / rest : 0,
  };
}

export async function learnFit(key: string, target: Element, before: Before) {
  try {
    const { learn } = await import("./fit-learn.js");
    learn(key, target, before);
  } catch {}
}

function isIterable(value: unknown): value is Iterable<unknown> {
  return (
    typeof value === "object" &&
    value != null &&
    typeof Reflect.get(value, Symbol.iterator) === "function"
  );
}

function rulesOf(sheet: unknown): Iterable<unknown> {
  try {
    const rules: unknown = Reflect.get(new Object(sheet), "cssRules");
    return isIterable(rules) ? rules : [];
  } catch {
    return [];
  }
}

function collect(rules: Iterable<unknown>, into: Set<string>) {
  for (const rule of rules) {
    if (rule instanceof CSSStyleRule) {
      for (const found of rule.selectorText.matchAll(SCOPED)) {
        into.add(found[0]);
      }
    }
    collect(rulesOf(Reflect.get(new Object(rule), "styleSheet")), into);
    collect(rulesOf(rule), into);
  }
}

function classesOf(sheet: CSSStyleSheet) {
  let found = sheetClasses.get(sheet);
  if (found == null) {
    found = new Set();
    collect(rulesOf(sheet), found);
    sheetClasses.set(sheet, found);
  }
  return found;
}

export function isCurrent(html: string) {
  const used = html.match(SCOPED);
  if (used == null) {
    return true;
  }
  const sheets = [...document.styleSheets].map((sheet) => classesOf(sheet));
  return used.every((name) => sheets.some((found) => found.has(name)));
}

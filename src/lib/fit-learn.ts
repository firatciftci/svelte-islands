import type { Before } from "./fit.js";
import { FITS, fits, heightOf, readFits } from "./fit.js";

const FITS_LIMIT = 64 * 1024;
const KEYS = 512;
const WIDTHS = 8;
const MOST = 4000;
const ROWS = 64;

function saveFits() {
  try {
    let text = JSON.stringify(Object.fromEntries(fits));
    while (text.length > FITS_LIMIT && fits.size > 1) {
      const oldest = fits.keys().next();
      if (oldest.done === true) {
        break;
      }
      fits.delete(oldest.value);
      text = JSON.stringify(Object.fromEntries(fits));
    }
    localStorage.setItem(FITS, text);
  } catch {}
}

function rowHeight(target: Element) {
  const rows = [...target.querySelectorAll("tr")].slice(0, ROWS);
  if (rows.length < 2) {
    return null;
  }
  const heights = rows
    .map((row) => row.getBoundingClientRect().height)
    .toSorted((a, b) => a - b);
  const middle = heights[Math.floor(heights.length / 2)] ?? 0;
  return middle > 0 ? Math.round(middle * 10) / 10 : null;
}

export function learn(key: string, target: Element, before: Before) {
  readFits();
  const height = heightOf(target);
  const fit = fits.get(key) ?? { pads: [], item: null };
  const item = rowHeight(target) ?? fit.item;
  const projected =
    item == null
      ? before.height
      : before.height + before.rest * (item - before.item);
  const isKnown = fit.pads.some(([width]) => width === before.width);
  const next = Math.min(
    MOST,
    Math.max(
      0,
      Math.round(before.pad + (isKnown ? 0.5 : 1) * (height - projected)),
    ),
  );
  fit.pads = fit.pads.filter(([width]) => width !== before.width);
  if (next >= 2) {
    fit.pads.push([before.width, next]);
  }
  if (fit.pads.length > WIDTHS) {
    fit.pads.shift();
  }
  fit.item = item;
  fits.delete(key);
  if (fit.pads.length > 0 || fit.item != null) {
    fits.set(key, fit);
  }
  if (fits.size > KEYS) {
    const oldest = fits.keys().next();
    if (oldest.done !== true) {
      fits.delete(oldest.value);
    }
  }
  saveFits();
}

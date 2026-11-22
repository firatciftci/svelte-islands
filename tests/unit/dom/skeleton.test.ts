import fc from "fast-check";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { shape, skeletonize } from "#lib/skeleton.js";
import { html } from "./markup.ts";

const RUNS = Number(process.env.FUZZ_RUNS ?? 300);
const ELEMENT_NAME = /^[a-z][\w-]*$/iu;

function elementOf(html: string) {
  const element = document.createElement("div");
  element.innerHTML = html;
  return element;
}

function isParsedLikeABrowser(element: Element) {
  return (
    elementOf(element.innerHTML).innerHTML === element.innerHTML &&
    [...element.querySelectorAll("*")].every((found) =>
      ELEMENT_NAME.test(found.localName),
    )
  );
}

const TABLE = `<table><thead><tr><th>Harbor</th><th>Departures</th></tr></thead><tbody>${Array.from(
  { length: 400 },
  (_, at) => `<tr><td>Harbor ${at}</td><td>${at * 3}</td></tr>`,
).join("")}</tbody></table>`;

const ESSAY = Array.from(
  { length: 900 },
  (_, at) =>
    `<p class="note-${at}">Paragraph ${at} of a long essay, with a <a href="/n/${at}">link</a> in it.</p>`,
).join("");

describe("shape", () => {
  it("draws the live DOM the way the server draws the same HTML", () => {
    for (const html of [
      TABLE,
      `<section><h2>Reviews</h2><img src="/a.png" width="40" height="20"><p>Good</p><p></p></section>`,
      `<div><div hidden><p>a</p></div><div style="display:none"><p>b</p></div><div><input type="hidden" value="c"></div><p>d</p></div>`,
      `<table><colgroup><col span="2"><col></colgroup><tbody><tr><td>a</td></tr></tbody></table>`,
      `<form><div><input type="search"></div><hr><progress></progress><button type="button" class="close"></button></form>`,
      `<button><svg viewBox="0 0 24 24" width="16" height="16"><path d="M0 0"/></svg> Save</button>`,
      `<picture><source srcset="/a.webp"><img src="/a.png" width="16" height="9"></picture>`,
      `<div data-state="open" aria-expanded="true" role="tablist" data-user="alice"><p dir="rtl" lang="ar">مرحبا</p></div>`,
      `<p>${"harbor ".repeat(200)}</p><p>東京都の天気</p>`,
      "<p>Harbor<!----> <!---->departures<!----></p>",
      "",
    ]) {
      expect(shape(elementOf(html))).toBe(skeletonize(html));
    }
  });

  it("draws any HTML the browser parsed the way the server draws it", () => {
    fc.assert(
      fc.property(fc.array(html, { maxLength: 6 }), (parts) => {
        const element = elementOf(parts.join(""));
        fc.pre(isParsedLikeABrowser(element));
        expect(shape(element)).toBe(skeletonize(element.getHTML()));
      }),
      { numRuns: RUNS },
    );
  });

  it("collapses repeated rows into one row that counts the rest", () => {
    expect(shape(elementOf(TABLE))).toContain(
      'class="island-rest" style="--island-rest:388"',
    );
  });

  it("gives up on content that's too big to draw at any limit", () => {
    expect(shape(elementOf(ESSAY))).toBeNull();
    expect(skeletonize(ESSAY)).toBeNull();
  });
});

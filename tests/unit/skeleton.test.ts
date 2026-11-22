import { describe, expect, it } from "vitest";
import { outline } from "#lib/outline.js";
import { skeletonize } from "#lib/skeleton.js";

describe("skeletonize", () => {
  const secret = "s3cret";

  it("keeps the structure and drops the text", () => {
    const shaped = skeletonize(
      `<table class="grid"><tr><th colspan="2">${secret}</th></tr><tr><td>${secret}</td><td>${secret}</td></tr></table>`,
    );
    expect(shaped).toContain('class="grid"');
    expect(shaped).toContain('colspan="2"');
    expect(shaped).not.toContain(secret);
  });

  it.each([
    ["text", `<p>${secret}</p>`],
    ["a title", `<a title="${secret}" href="/${secret}">x</a>`],
    ["an aria label", `<div aria-label="${secret}">x</div>`],
    ["a data attribute", `<div data-user="${secret}">x</div>`],
    ["a value", `<input value="${secret}">`],
    ["an image source", `<img src="/${secret}.png" alt="${secret}">`],
    ["an id", `<div id="${secret}">x</div>`],
    ["a script", `<script>${secret}</script>`],
    ["a style block", `<style>.${secret}{}</style>`],
    ["a comment", `<!-- ${secret} --><div>x</div>`],
    ["a template", `<template>${secret}</template>`],
    ["an event handler", `<div onclick="${secret}()">x</div>`],
    [
      "a background image",
      `<div style="background:url(/${secret}.png)">x</div>`,
    ],
    ["a mask image", `<div style="mask:url(/${secret}.png)">x</div>`],
    ["an image set", `<div style="--pic:url(/${secret}.png)">x</div>`],
    ["a data URL", `<div style="--pic:url(data:a;b:${secret})">x</div>`],
    ["a quoted value", `<div style="--name:'${secret}'">x</div>`],
    ["a quoted semicolon", `<div style='--name:"a;b:${secret}"'>x</div>`],
    [
      "a word in a custom property",
      `<div style="--who: ${secret} Smith">x</div>`,
    ],
    ["a font family", `<p style="font-family: ${secret}, serif">x</p>`],
    ["a word where a size goes", `<p style="inline-size: ${secret}">x</p>`],
    ["a word after a number", `<p style="--n: 12${secret}">x</p>`],
    [
      "an unclosed URL",
      `<div style="--avatar: url(https://example.test/${secret}">x</div>`,
    ],
    ["an unclosed quote", `<div style="--x: '${secret}">x</div>`],
    ["an escaped word", String.raw`<div style="--x: \61 ${secret}">x</div>`],
    ["an animation name", `<div style="animation: ${secret} 1s">x</div>`],
    ["svg text", `<svg viewBox="0 0 1 1"><text>${secret}</text></svg>`],
    ["svg title", `<svg viewBox="0 0 1 1"><title>${secret}</title></svg>`],
    ["a data attribute's name", `<div data-qzsecret="">x</div>`],
    ["a state attribute's value", `<div data-variant="${secret}">x</div>`],
    ["an aria state's value", `<div aria-expanded="${secret}">x</div>`],
    ["an input type", `<input type="${secret}">`],
    ["a letters-only type", `<input type="qzsecret">`],
    ["a language", `<p lang="en-${secret}">x</p>`],
    ["a direction", `<p dir="${secret}">x</p>`],
    ["a hidden input", `<input type="hidden" class="${secret}">`],
    ["hidden content", `<div hidden><p class="${secret}">x</p></div>`],
    [
      "content hidden by style",
      `<div style="display: none"><p class="${secret}">x</p></div>`,
    ],
    ["a width that isn't a size", `<img width="${secret}" height="2">`],
    [
      "a picture source",
      `<picture><source srcset="/${secret}.webp"><img src="/a.png"></picture>`,
    ],
  ])("never carries %s", (_, html) => {
    expect(skeletonize(`<div>${html}</div>`) ?? "").not.toContain(secret);
  });

  it("keeps the sizes that hold the layout", () => {
    const shaped = skeletonize(
      '<div style="inline-size:40%;--bar:42%;background:url(/x.png)">x</div>',
    );
    expect(shaped).toContain("inline-size:40%");
    expect(shaped).toContain("--bar:42%");
    expect(shaped).not.toContain("url(");
  });

  it("keeps lengths, layout keywords, and the functions that combine them", () => {
    const style = [
      "display:grid",
      "grid-template-columns:repeat(auto-fill, minmax(10rem, 1fr))",
      "margin:-0.5em auto",
      "font:bold 16px/1.5 system-ui, sans-serif",
      "inline-size:calc(100% - var(--gutter) * 2)",
      "--cols:3",
      "aspect-ratio:16 / 9",
      "max-block-size:50dvh",
    ].join(";");
    expect(skeletonize(`<div style="${style}">x</div>`)).toContain(
      `style="${style}"`,
    );
  });

  it("gives nothing for empty markup", () => {
    expect(skeletonize("") ?? "").toBe("");
  });

  it("holds the room of the table rows it leaves out", () => {
    const shaped = skeletonize(
      `<table><tbody>${"<tr><td>a</td></tr>".repeat(40)}</tbody></table>`,
    );
    expect(shaped?.match(/<tr>/gu)).toHaveLength(12);
    expect(shaped).toContain(
      '<tr class="island-rest" style="--island-rest:28"><td></td></tr>',
    );
  });

  it("adds no spacer when every row fits", () => {
    const shaped = skeletonize(
      `<table><tbody>${"<tr><td>a</td></tr>".repeat(12)}</tbody></table>`,
    );
    expect(shaped).not.toContain("island-rest");
  });

  it("adds no spacer for other repeated elements", () => {
    const shaped = skeletonize(`<ul>${"<li>a</li>".repeat(40)}</ul>`);
    expect(shaped).not.toContain("island-rest");
  });

  it("stays within its size budget", () => {
    const shaped = skeletonize(
      `<ul>${"<li><b>a</b><i>b</i></li>".repeat(5000)}</ul>`,
    );
    expect(shaped == null || shaped.length <= 24 * 1024).toBe(true);
  });

  it("tolerates broken markup", () => {
    expect(() =>
      skeletonize("<div><p>open <b>tags <<>> </div></span>"),
    ).not.toThrow();
  });

  it("finds the end of a style after a character that lowercases longer", () => {
    const html = `<style>p{color:red}</style><h2>Title</h2><p>Hello there</p><p>Second paragraph</p>`;
    expect(skeletonize(`İ${html}`)?.match(/island-bone/gu)?.length).toBe(
      (skeletonize(html)?.match(/island-bone/gu)?.length ?? 0) + 1,
    );
  });

  it("reads a tag with a malformed name as text", () => {
    const shaped = skeletonize(`<div class="box"><secret<h1>a</h1></div>`);
    expect(shaped).not.toContain("secret");
    expect(shaped).toMatch(/^<div class="box"/u);
  });

  it("reads markup inside scripts and styles as text", () => {
    const tricky = skeletonize(
      `<section class="outer"><script>const html = "</section><p class='fake'>";</script><style>a::after { content: "</section>"; }</style><p class="real">text</p></section>`,
    );
    expect(tricky).not.toContain("fake");
    expect(tricky).toMatch(
      /<section class="outer"[^>]*>.*class="real".*<\/section>$/su,
    );
  });

  it("reads a > inside a quoted attribute", () => {
    expect(skeletonize(`<div class="a>b"><p>text</p></div>`)).toContain(
      'class="a>b"',
    );
  });
});

describe("text", () => {
  function fillOf(html: string) {
    return /data-fill="([^"]*)"/u.exec(skeletonize(html) ?? "")?.[1] ?? "";
  }

  it("fills as many characters as the text had, in words, so it wraps like the text", () => {
    const fill = fillOf(`<p>${"harbor ".repeat(30)}</p>`);
    expect(fill.length).toBeGreaterThan(180);
    expect(fill.length).toBeLessThanOrEqual(210);
    expect(fill).toMatch(/^(?:x{1,5} )+x{1,5}$/u);
  });

  it("caps the filler, so a long article stays small", () => {
    expect(fillOf(`<p>${"a".repeat(5000)}</p>`).length).toBeLessThanOrEqual(
      600,
    );
  });

  it("counts wide characters twice", () => {
    expect(fillOf("<p>東京都の天気</p>").length).toBe(
      fillOf("<p>abcdefghijkl</p>").length,
    );
  });

  it("puts the filler in an attribute, never in the text", () => {
    const shaped = skeletonize("<p>Hello there</p>") ?? "";
    expect(shaped).toMatch(
      /<span class="island-bone" data-fill="[x ]+"><\/span>/u,
    );
  });
});

describe("media", () => {
  it("keeps an image's ratio and width, but not its source", () => {
    const shaped = skeletonize(
      '<div><img src="/a.png" width="400" height="200" alt="A"></div>',
    );
    expect(shaped).toBe(
      '<div><span class="island-media" style="--island-ratio:400/200;--island-width:400px"></span></div>',
    );
  });

  it("sizes a picture from the image inside it", () => {
    expect(
      skeletonize(
        '<div><picture><source srcset="/a.webp"><img src="/a.png" width="16" height="9"></picture></div>',
      ),
    ).toContain("--island-ratio:16/9;--island-width:16px");
  });

  it("keeps an inline icon an icon, so it doesn't break the line", () => {
    const shaped = skeletonize(
      '<button><svg viewBox="0 0 24 24" width="16" height="16"><path d="M0 0"/></svg> Save</button>',
    );
    expect(shaped).toContain(
      '<svg viewbox="0 0 24 24" width="16" height="16" class="island-media"></svg>',
    );
    expect(shaped).not.toContain("<path");
  });

  it("keeps a canvas's size", () => {
    expect(
      skeletonize('<div><canvas width="300" height="150"></canvas></div>'),
    ).toBe(
      '<div><canvas width="300" height="150" class="island-media"></canvas></div>',
    );
  });
});

describe("structure", () => {
  it("leaves hidden content out", () => {
    const shaped = skeletonize(
      '<div><div hidden><p>a</p></div><div style="display:none"><p>b</p></div><p>c</p></div>',
    );
    expect(shaped?.match(/island-bone/gu)).toHaveLength(1);
  });

  it("keeps the direction and language of the text", () => {
    expect(skeletonize('<p dir="rtl" lang="ar">مرحبا</p>')).toMatch(
      /^<p dir="rtl" lang="ar">/u,
    );
  });

  it("keeps the columns of a table", () => {
    expect(
      skeletonize(
        '<table><colgroup><col span="2" style="inline-size:40%"><col></colgroup><tr><td>a</td></tr></table>',
      ),
    ).toContain(
      '<colgroup><col span="2" style="inline-size:40%"><col></colgroup>',
    );
  });

  it("keeps controls that have no text around them", () => {
    const shaped = skeletonize(
      '<div><div><input type="search"></div><hr><progress max="100"></progress><button class="close"></button></div>',
    );
    expect(shaped).toContain('<input type="search" disabled tabindex="-1">');
    expect(shaped).toContain("<hr>");
    expect(shaped).toContain("<progress></progress>");
    expect(shaped).toContain('<button class="close" disabled tabindex="-1">');
  });

  it("keeps the state attributes that styles select on", () => {
    const shaped = skeletonize(
      '<div data-state="open" aria-expanded="true" data-side="left" data-headlessui-state="open active" role="tablist" data-user="alice" data-alice-state="open" data-island="x" data-svelte-h="y">x</div>',
    );
    expect(shaped).toMatch(
      /^<div data-state="open" aria-expanded="true" data-side="left" data-headlessui-state="open active" role="tablist">/u,
    );
    expect(shaped).not.toContain("alice");
    expect(shaped).not.toContain("data-island");
    expect(shaped).not.toContain("data-svelte");
  });

  it("keeps an open disclosure open", () => {
    expect(
      skeletonize("<details open><summary>a</summary>b</details>"),
    ).toMatch(/^<details open>/u);
  });
});

describe("outline", () => {
  it("keeps headings for assistive technology", () => {
    const found = outline(
      "<section><h2>Results</h2><p>long text</p></section>",
    );
    expect(found).toContain("Results");
    expect(found).not.toContain("long text");
  });

  it("decodes numeric entities in headings", () => {
    expect(outline("<section><h2>Caf&#233; &#x2615;</h2></section>")).toContain(
      "Café ☕",
    );
  });

  it("gives nothing when there are no headings", () => {
    expect(outline("<p>text</p>")).toBe("");
  });

  it("leaves out headings that are hidden from everyone", () => {
    const found = outline(
      [
        '<h2 style="display: none">styled away</h2>',
        "<div hidden><h2>hidden</h2></div>",
        '<h2 aria-hidden="true">unspoken</h2>',
        '<h2>shown<span style="display:none"> but not this</span></h2>',
      ].join(""),
    );
    expect(found).toBe('<div class="island-outline"><h2>shown</h2></div>');
  });

  it("names a landmark from a hidden label it points to", () => {
    const found = outline(
      '<span id="name" hidden>Filters</span><section aria-labelledby="name"><h2>Price</h2></section>',
    );
    expect(found).toContain('aria-label="Filters"');
  });
});

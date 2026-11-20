import fc from "fast-check";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { isPackable, pack } from "#lib/pack.js";
import {
  deserialize,
  islandsTransport,
  Part,
  serialize,
  usePacker,
} from "#lib/part.js";
import { outline, skeletonize } from "#lib/skeleton.js";

const RUNS = Number(process.env.FUZZ_RUNS ?? 300);
const SECRET = "zq9secret";
const WORD_SECRET = "qzsecret";

usePacker(
  (value, claims, isNested) =>
    (!isNested || (Array.isArray(value) && value.length >= 4)) &&
    isPackable(value, claims)
      ? JSON.stringify(pack(value))
      : null,
  (_, value) => value,
);
islandsTransport();

const leaf = fc.oneof(
  fc.constant(null),
  fc.constant(undefined),
  fc.boolean(),
  fc.integer(),
  fc.double({ noNaN: false }),
  fc.string(),
  fc.bigInt(),
  fc.date({ noInvalidDate: true }),
);

const { value } = fc.letrec<{ value: unknown }>((tie) => ({
  value: fc.oneof(
    { depthSize: "small" },
    leaf,
    fc.array(tie("value"), { maxLength: 8 }),
    fc.dictionary(fc.string({ maxLength: 6 }), tie("value"), { maxKeys: 6 }),
    fc
      .array(fc.tuple(fc.string({ maxLength: 4 }), tie("value")), {
        maxLength: 4,
      })
      .map((entries) => new Map(entries)),
    fc.array(fc.integer(), { maxLength: 6 }).map((items) => new Set(items)),
    fc
      .record({ id: fc.integer(), name: fc.string(), score: fc.double() })
      .chain((row) =>
        fc.array(fc.constant(row), { minLength: 4, maxLength: 20 }),
      ),
  ),
}));

const parted = value.map(
  (inner) =>
    new Part({
      name: "nested",
      hash: "nested-hash",
      source: "/",
      bytes: 10,
      loaded: { value: inner },
    }),
);

describe("serialize", () => {
  it("brings back every value it carries", () => {
    fc.assert(
      fc.property(value, (input) => {
        expect(deserialize(serialize(input))).toStrictEqual(input);
      }),
      { numRuns: RUNS },
    );
  });

  it("carries parts inside other values", () => {
    fc.assert(
      fc.property(parted, value, (part, around) => {
        const copy = deserialize(serialize({ part, around })) as {
          part: Part;
          around: unknown;
        };
        expect(copy.part).toBeInstanceOf(Part);
        expect(copy.part.hash).toBe(part.hash);
        expect(copy.around).toStrictEqual(around);
      }),
      { numRuns: RUNS },
    );
  });
});

const TAGS = [
  "div",
  "section",
  "p",
  "span",
  "ul",
  "li",
  "table",
  "tr",
  "td",
  "b",
  "a",
];
const HEADINGS = ["h1", "h2", "h3"];

const styled = fc
  .tuple(
    fc.constantFrom(
      "inline-size",
      "--who",
      "font",
      "grid-template-columns",
      "margin",
      "animation",
    ),
    fc.array(
      fc.constantFrom(
        "12px",
        "-0.5em",
        "auto",
        "1fr",
        "calc(",
        "minmax(",
        ")",
        "/",
        ",",
        "var(--gap)",
        WORD_SECRET,
        `12${WORD_SECRET}`,
        `${WORD_SECRET}-x`,
        `'${WORD_SECRET}`,
        `url(/${WORD_SECRET}`,
        String.raw`\61${WORD_SECRET}`,
        `#${WORD_SECRET}`,
      ),
      { minLength: 1, maxLength: 6 },
    ),
  )
  .map(([property, words]) => ` style="${property}:${words.join(" ")}"`);

const attribute = fc.oneof(
  styled,
  fc.constant(` title="${SECRET}"`),
  fc.constant(` class="box"`),
  fc.constant(` style="inline-size:40%;background:url(/${SECRET}.png)"`),
  fc.constant(` data-user="${SECRET}"`),
  fc.constant(` aria-label="${SECRET}"`),
  fc.constant(` aria-label="Landmark"`),
  fc.constant(` data-state="open"`),
  fc.constant(` aria-expanded="true"`),
  fc.constant(` data-${WORD_SECRET}=""`),
  fc.constant(` data-${WORD_SECRET}-state="open"`),
  fc.constant(` data-variant="${SECRET}"`),
  fc.constant(` data-variant="${WORD_SECRET}"`),
  fc.constant(` aria-current="${WORD_SECRET}"`),
  fc.constant(` role="${WORD_SECRET}"`),
  fc.constant(` lang="en-${WORD_SECRET}"`),
  fc.constant(` dir="${WORD_SECRET}"`),
  fc.constant(` type="${WORD_SECRET}"`),
  fc.constant(` width="${SECRET}"`),
  fc.constant(` hidden`),
  fc.constant(` style="display:none"`),
  fc.constant(""),
);

const { html } = fc.letrec<{ html: string }>((tie) => ({
  html: fc.oneof(
    { depthSize: "small" },
    fc.constant(SECRET),
    fc.constant(`<!-- ${SECRET} -->`),
    fc.constant(`<img src="/${SECRET}.png" alt="${SECRET}">`),
    fc.constant(`<img src="/${SECRET}.png" width="40" height="20">`),
    fc.constant(
      `<picture><source srcset="/${SECRET}.webp"><img src="/${SECRET}.png" width="4" height="3"></picture>`,
    ),
    fc.constant(`<input type="hidden" value="${SECRET}" class="${SECRET}">`),
    fc.constant(
      `<input type="text" value="${SECRET}" placeholder="${SECRET}">`,
    ),
    fc.constant(
      `<svg viewBox="0 0 1 1"><title>${SECRET}</title><path d="M${SECRET}"/></svg>`,
    ),
    fc
      .tuple(
        fc.constantFrom(...TAGS),
        attribute,
        fc.array(tie("html"), { maxLength: 5 }),
      )
      .map(
        ([tag, extra, inner]) => `<${tag}${extra}>${inner.join("")}</${tag}>`,
      ),
    fc
      .tuple(
        fc.constantFrom(...HEADINGS),
        fc.stringMatching(/^[A-Za-z ]{1,12}$/u),
      )
      .map(([tag, words]) => `<${tag}>${words}</${tag}>`),
    fc.string({ maxLength: 20 }),
  ),
}));

describe("skeletonize", () => {
  it("never carries text or attribute values, and stays within its budget", () => {
    fc.assert(
      fc.property(html, (markup) => {
        const shaped = skeletonize(markup) ?? "";
        expect(shaped).not.toContain(SECRET);
        expect(shaped).not.toContain(WORD_SECRET);
        expect(shaped.length).toBeLessThanOrEqual(24 * 1024);
      }),
      { numRuns: RUNS },
    );
  });
});

describe("outline", () => {
  it("keeps only headings and landmark names", () => {
    fc.assert(
      fc.property(html, (markup) => {
        const found = outline(markup.replaceAll(`aria-label="${SECRET}"`, ""));
        expect(found).not.toContain(SECRET);
        if (found !== "") {
          expect(found).toMatch(/^<div class="island-outline">/u);
        }
      }),
      { numRuns: RUNS },
    );
  });
});

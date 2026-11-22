import fc from "fast-check";

export const SECRET = "zq9secret";
export const WORD_SECRET = "qzsecret";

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

export const { html } = fc.letrec<{ html: string }>((tie) => ({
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

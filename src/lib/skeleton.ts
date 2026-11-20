type Branch = {
  tag: string;
  attributes: Array<[string, string]>;
  children: Iterable<Twig>;
  isFilled: boolean;
};

type Twig = Branch | string;

const RAW_TEXT = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "noscript",
]);

const NAME_START = /[a-zA-Z]/u;

const NAME_END = /[\s/>]/u;

const TAG_NAME = /^[a-z][a-z\d-]*$/u;

type Token =
  | { kind: "open"; tag: string; attributes: string; isSelfClosing: boolean }
  | { kind: "close"; tag: string }
  | { kind: "text"; text: string };

function tagEnd(html: string, from: number) {
  let quote = "";
  for (let at = from; at < html.length; at++) {
    const character = html[at];
    if (quote !== "") {
      if (character === quote) {
        quote = "";
      }
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === ">") {
      return at;
    }
  }
  return -1;
}

function commentEnd(html: string, at: number) {
  const close = html.indexOf("-->", at + 4);
  return close === -1 ? html.length : close + 3;
}

function tagNameEnd(html: string, nameAt: number, end: number) {
  let nameEnd = nameAt;
  while (nameEnd < end && !NAME_END.test(html[nameEnd] ?? "")) {
    nameEnd++;
  }
  return nameEnd;
}

function* flush(pending: { text: string }): Generator<Token> {
  if (pending.text === "") {
    return;
  }

  yield { kind: "text" as const, text: pending.text };
  pending.text = "";
}

function* rawText(
  html: string,
  from: number,
  tag: string,
): Generator<Token, number> {
  const closing = new RegExp(`</${tag}`, "giu");
  closing.lastIndex = from;
  const close = closing.exec(html)?.index ?? -1;
  const stop = close === -1 ? html.length : close;
  if (stop > from) {
    yield { kind: "text", text: html.slice(from, stop) };
  }
  return stop;
}

function* openTag(
  html: string,
  tag: string,
  inside: string,
  from: number,
): Generator<Token, number> {
  const trimmed = inside.trimEnd();
  const isSelfClosing = trimmed.endsWith("/");
  yield {
    kind: "open",
    tag,
    attributes: isSelfClosing ? trimmed.slice(0, -1) : inside,
    isSelfClosing,
  };
  if (!isSelfClosing && RAW_TEXT.has(tag)) {
    return yield* rawText(html, from, tag);
  }
  return from;
}

function* markup(
  html: string,
  at: number,
  pending: { text: string },
): Generator<Token, number> {
  if (html.startsWith("<!--", at)) {
    return commentEnd(html, at);
  }
  const isClosing = html[at + 1] === "/";
  const nameAt = at + (isClosing ? 2 : 1);
  if (!NAME_START.test(html[nameAt] ?? "")) {
    pending.text += "<";
    return at + 1;
  }
  const end = tagEnd(html, nameAt);
  if (end === -1) {
    pending.text += html.slice(at);
    return html.length;
  }
  const nameEnd = tagNameEnd(html, nameAt, end);
  const tag = html.slice(nameAt, nameEnd).toLowerCase();
  if (!TAG_NAME.test(tag)) {
    pending.text += html.slice(at, end + 1);
    return end + 1;
  }
  yield* flush(pending);
  if (isClosing) {
    yield { kind: "close", tag };
    return end + 1;
  }
  return yield* openTag(html, tag, html.slice(nameEnd, end), end + 1);
}

function* tokens(html: string): Generator<Token> {
  let at = 0;
  const pending = { text: "" };
  while (at < html.length) {
    const next = html.indexOf("<", at);
    if (next === -1) {
      pending.text += html.slice(at);
      break;
    }
    pending.text += html.slice(at, next);
    at = yield* markup(html, next, pending);
  }
  yield* flush(pending);
}

const ATTRIBUTE =
  /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu;

const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

const DROPPED = new Set([
  "script",
  "style",
  "template",
  "noscript",
  "head",
  "title",
  "meta",
  "link",
]);

const MEDIA = new Set(["svg", "canvas", "math", "video", "iframe", "picture"]);

const NATIVE_MEDIA = new Set(["svg", "canvas"]);

const BOXES = new Set([
  "col",
  "hr",
  "input",
  "select",
  "textarea",
  "button",
  "progress",
  "meter",
]);

const CONTROLS = new Set(["button", "input", "select", "textarea"]);

const NUMBER = /^\d{1,5}(?:\.\d{1,4})?(?:%|px)?$/u;

const KEPT = new Map<string, RegExp | null>([
  ["class", null],
  ["style", null],
  ["width", NUMBER],
  ["height", NUMBER],
  ["viewbox", /^[-\d.,\se]{1,64}$/iu],
  ["colspan", NUMBER],
  ["rowspan", NUMBER],
  ["span", NUMBER],
  ["size", NUMBER],
  ["cols", NUMBER],
  ["rows", NUMBER],
  ["open", null],
  [
    "type",
    /^(?:text|search|email|url|tel|password|number|range|date|time|datetime-local|month|week|color|checkbox|radio|file|submit|reset|button|image|[1aAiI])$/u,
  ],
  ["dir", /^(?:ltr|rtl|auto)$/iu],
  ["lang", /^[a-z]{2,3}(?:-[a-z]{4})?(?:-(?:[a-z]{2}|\d{3}))?$/iu],
]);

const BOOLEAN = new Set(["open"]);

const STATE_NAME =
  /^(?:aria-([a-z]+)|data-(?:(?:headlessui|radix|reach|bits|melt)-)?([a-z]+))$/u;

const STATE_NAMES = new Set([
  "active",
  "align",
  "busy",
  "checked",
  "current",
  "density",
  "direction",
  "disabled",
  "expanded",
  "hidden",
  "highlighted",
  "invalid",
  "kind",
  "layout",
  "loading",
  "mode",
  "open",
  "orientation",
  "placement",
  "position",
  "pressed",
  "readonly",
  "required",
  "selected",
  "side",
  "size",
  "sort",
  "state",
  "status",
  "theme",
  "tone",
  "variant",
]);

const STATE_VALUES = new Set([
  "",
  "true",
  "false",
  "mixed",
  "on",
  "off",
  "open",
  "opened",
  "closed",
  "checked",
  "unchecked",
  "indeterminate",
  "selected",
  "unselected",
  "active",
  "inactive",
  "enabled",
  "disabled",
  "expanded",
  "collapsed",
  "visible",
  "hidden",
  "horizontal",
  "vertical",
  "top",
  "right",
  "bottom",
  "left",
  "start",
  "end",
  "center",
  "stretch",
  "baseline",
  "before",
  "after",
  "inline",
  "block",
  "page",
  "step",
  "location",
  "date",
  "time",
  "ascending",
  "descending",
  "none",
  "other",
  "loading",
  "idle",
  "pending",
  "ready",
  "error",
  "success",
  "warning",
  "info",
  "danger",
  "destructive",
  "default",
  "primary",
  "secondary",
  "tertiary",
  "outline",
  "ghost",
  "link",
  "muted",
  "accent",
  "neutral",
  "subtle",
  "solid",
  "soft",
  "plain",
  "xs",
  "sm",
  "md",
  "lg",
  "xl",
  "small",
  "medium",
  "large",
  "compact",
  "comfortable",
  "dense",
  "light",
  "dark",
  "auto",
  "delayed-open",
  "instant-open",
  "entering",
  "exiting",
  "valid",
  "invalid",
  "grid",
  "list",
  "row",
  "column",
  "ltr",
  "rtl",
]);

const ROLES = new Set([
  "alert",
  "article",
  "banner",
  "button",
  "cell",
  "checkbox",
  "columnheader",
  "combobox",
  "complementary",
  "dialog",
  "figure",
  "grid",
  "gridcell",
  "group",
  "heading",
  "img",
  "link",
  "list",
  "listbox",
  "listitem",
  "menu",
  "menubar",
  "menuitem",
  "navigation",
  "none",
  "option",
  "presentation",
  "progressbar",
  "radio",
  "radiogroup",
  "region",
  "row",
  "rowgroup",
  "rowheader",
  "search",
  "separator",
  "slider",
  "status",
  "switch",
  "tab",
  "table",
  "tablist",
  "tabpanel",
  "toolbar",
  "tooltip",
  "tree",
  "treeitem",
]);

const OWN = /^data-(?:island|svelte)/u;

const PAINT = /color|background|fill|stroke|shadow|outline|border-image/u;

const PAINTED =
  /#[\da-f]{3,8}\b|\b(?:rgb|hsl|oklch|oklab|lab|lch|color-mix)\(|var\(--(?:party|color|tint|swatch|hue)/iu;

const MOTION = /^(?:transition|animation|will-change|content|quotes|counter)/u;

const PROPERTY = /^-{0,2}[a-z][a-z\d-]*$/u;

const STYLE_CHARACTERS = /^[\w\s%.,()/*+!-]*$/u;

const MEASURE =
  /(?<![\w-])[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?(?:px|r?em|r?lh|ex|ch|cap|ic|[dls]?v(?:[bhiw]|min|max)|cq(?:[bhiw]|min|max)|fr|deg|g?rad|turn|m?s|dp(?:i|cm|px)|cm|mm|in|pt|pc|[%qx])?(?![\w-])/giu;

const STYLE_WORD = /-{0,2}[a-z_][\w-]*/giu;

const STYLE_WORDS = new Set(
  [
    "auto none normal inherit initial unset revert revert-layer important",
    "block inline flex grid contents flow-root inline-block inline-flex inline-grid list-item",
    "table table-row table-cell table-caption table-column table-row-group table-header-group table-footer-group",
    "static relative absolute fixed sticky visible hidden clip scroll",
    "row column row-reverse column-reverse wrap nowrap wrap-reverse dense span subgrid masonry",
    "start end center stretch baseline left right top bottom middle self-start self-end",
    "flex-start flex-end space-between space-around space-evenly safe unsafe first last",
    "border-box content-box padding-box min-content max-content fit-content stable both-edges",
    "repeat minmax auto-fill auto-fit calc min max clamp var env round mod rem abs sign",
    "bold bolder lighter italic oblique small-caps uppercase lowercase capitalize",
    "xx-small x-small small medium large x-large xx-large smaller larger thin thick",
    "pre pre-wrap pre-line break-spaces break-word break-all keep-all anywhere ellipsis balance pretty",
    "ltr rtl horizontal-tb vertical-rl vertical-lr sideways-rl sideways-lr upright mixed",
    "solid dashed dotted double groove ridge inset outset collapse separate",
    "cover contain fill scale-down",
    "serif sans-serif monospace cursive fantasy system-ui ui-serif ui-sans-serif ui-monospace ui-rounded math emoji",
  ]
    .join(" ")
    .split(" "),
);

const LIMITS = [12, 6, 3, 1];

const HEADING = /^h[1-6]$/u;

const ANY_HEADING = /<h[1-6][\s>]/iu;

const LANDMARKS = new Set(["section", "nav", "aside", "form", "search"]);

const LANDMARK_ROLES = new Set([
  "region",
  "navigation",
  "complementary",
  "search",
  "form",
]);

const OUTLINE = "island-outline";

const OUTLINE_LIMIT = 32;

const BUDGET = 12 * 1024;

const SLACK = 64;

const SHOWN =
  "svg, canvas, math, video, iframe, picture, img, col, hr, input, select, textarea, button, progress, meter";

const FILL_LIMIT = 600;

const WORD = 5;

const WIDE =
  /[\u{1100}-\u{115F}\u{2E80}-\u{A4CF}\u{AC00}-\u{D7A3}\u{F900}-\u{FAFF}\u{FE30}-\u{FE4F}\u{FF00}-\u{FF60}\u{FFE0}-\u{FFE6}]/u;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  nbsp: " ",
};

function decode(text: string) {
  return text.replaceAll(
    /&(?:#(\d+)|#x([\da-f]+)|(amp|lt|gt|quot|nbsp));/giu,
    (entity, decimal?: string, hex?: string, name?: string) => {
      const point =
        decimal == null
          ? hex == null
            ? null
            : Number.parseInt(hex, 16)
          : Number(decimal);
      if (point == null) {
        return ENTITIES[name ?? ""] ?? entity;
      }
      return point > 0 && point <= 1_114_111
        ? String.fromCodePoint(point)
        : entity;
    },
  );
}

function escape(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");
}

function attributes(source: string) {
  const found: Array<[string, string]> = [];
  for (const match of source.matchAll(ATTRIBUTE)) {
    const name = match[1]?.toLowerCase();
    if (name != null) {
      found.push([name, decode(match[2] ?? match[3] ?? match[4] ?? "")]);
    }
  }
  return found;
}

type Parsed = {
  tag: string;
  attributes: Array<[string, string]>;
  children: Array<Parsed | string>;
  isFilled: boolean;
};

function isHidden(attributes: ReadonlyArray<[string, string]>) {
  return attributes.some(
    ([name, value]) =>
      name === "hidden" ||
      (name === "type" && value.trim().toLowerCase() === "hidden") ||
      (name === "style" && /(?:^|;)\s*display\s*:\s*none\b/iu.test(value)),
  );
}

function isBox(tag: string) {
  return MEDIA.has(tag) || tag === "img" || BOXES.has(tag);
}

function hasContent(node: Parsed): boolean {
  if (isHidden(node.attributes)) {
    node.isFilled = false;
    return false;
  }
  let isFilled = isBox(node.tag);
  for (const child of node.children) {
    const isShown =
      typeof child === "string" ? child.trim() !== "" : hasContent(child);
    isFilled ||= isShown;
  }
  node.isFilled = isFilled;
  return isFilled;
}

function parse(html: string) {
  const root: Parsed = {
    tag: "",
    attributes: [],
    children: [],
    isFilled: true,
  };
  const stack: Array<typeof root> = [root];
  for (const token of tokens(html)) {
    const parent = stack.at(-1) ?? root;
    if (token.kind === "close") {
      const at = stack.findLastIndex((open) => open.tag === token.tag);
      if (at > 0) {
        stack.length = at;
      }
    } else if (token.kind === "open") {
      const element: Parsed = {
        tag: token.tag,
        attributes: attributes(token.attributes),
        children: [],
        isFilled: false,
      };
      parent.children.push(element);
      if (!token.isSelfClosing && !VOID.has(element.tag)) {
        stack.push(element);
      }
    } else {
      parent.children.push(decode(token.text));
    }
  }
  hasContent(root);
  return root;
}

function isLayoutValue(value: string) {
  return (
    STYLE_CHARACTERS.test(value) &&
    (value.replaceAll(MEASURE, " ").match(STYLE_WORD) ?? []).every(
      (word) => word.startsWith("--") || STYLE_WORDS.has(word.toLowerCase()),
    )
  );
}

function restyle(style: string) {
  return style
    .split(";")
    .map((declaration) => declaration.trim())
    .filter((declaration) => {
      const at = declaration.indexOf(":");
      if (at <= 0) {
        return false;
      }
      const property = declaration.slice(0, at).trim().toLowerCase();
      const value = declaration.slice(at + 1);
      return (
        PROPERTY.test(property) &&
        isLayoutValue(value) &&
        (property.startsWith("--")
          ? !PAINTED.test(value)
          : !PAINT.test(property) && !MOTION.test(property))
      );
    })
    .join(";");
}

function dimension(element: Branch, name: string) {
  const value = read(element, name);
  const found = value == null ? NaN : Number(value.replace(/px$/u, ""));
  return Number.isFinite(found) && found > 0 && found < 100_000 ? found : null;
}

function sizing(source: Branch) {
  const width = dimension(source, "width");
  const height = dimension(source, "height");
  const styles: Array<string> = [];
  if (width != null && height != null) {
    styles.push(`--island-ratio:${width}/${height}`);
  }
  if (width != null && !(read(source, "width") ?? "").endsWith("%")) {
    styles.push(`--island-width:${width}px`);
  } else if (height != null && width == null) {
    styles.push(`--island-height:${height}px`);
  }
  return styles;
}

function isState(name: string, value: string) {
  if (name === "role") {
    return ROLES.has(value);
  }
  const found = STATE_NAME.exec(name);
  const tokens = value.trim().split(/\s+/u);
  return (
    found != null &&
    !OWN.test(name) &&
    STATE_NAMES.has(found[1] ?? found[2] ?? "") &&
    tokens.length <= 4 &&
    tokens.every((token) => STATE_VALUES.has(token))
  );
}

function kept(name: string, value: string, isSized: boolean) {
  if (!KEPT.has(name)) {
    return isState(name, value);
  }
  if (!isSized && (name === "width" || name === "height")) {
    return false;
  }
  const pattern = KEPT.get(name);
  return pattern == null || pattern.test(value);
}

function open(
  element: Branch,
  tag: string,
  extra: Array<string> = [],
  added: Array<string> = [],
) {
  const parts = [tag];
  const styles: Array<string> = [];
  const classes = [...extra];
  const isSized = tag === element.tag;
  for (const [name, value] of element.attributes) {
    if (!kept(name, value, isSized)) {
      continue;
    }
    if (name === "class") {
      classes.unshift(value);
    } else if (name === "style") {
      styles.push(restyle(value));
    } else if (value === "" || BOOLEAN.has(name)) {
      parts.push(name);
    } else {
      parts.push(`${name}="${escape(value)}"`);
    }
  }
  styles.push(...added);
  if (classes.length > 0) {
    parts.push(`class="${escape(classes.join(" ").trim())}"`);
  }
  const style = styles.filter((entry) => entry !== "").join(";");
  if (style !== "") {
    parts.push(`style="${escape(style)}"`);
  }
  if (CONTROLS.has(tag)) {
    parts.push("disabled", 'tabindex="-1"');
  }
  return `<${parts.join(" ")}>`;
}

type Out = { parts: Array<string>; size: number; cap: number };

function put(out: Out, html: string) {
  out.parts.push(html);
  out.size += html.length;
}

function isFull(out: Out) {
  return out.size > out.cap;
}

function widthOf(text: string) {
  let width = 0;
  for (const character of text) {
    width += WIDE.test(character) ? 2 : 1;
    if (width >= FILL_LIMIT) {
      return FILL_LIMIT;
    }
  }
  return width;
}

function filler(width: number) {
  const words: Array<string> = [];
  for (let left = width; left > 0; left -= WORD + 1) {
    words.push("x".repeat(Math.min(WORD, left)));
  }
  return words.join(" ");
}

function text(node: string, out: Out) {
  const spaced = node.replaceAll(/\s+/gu, " ");
  const trimmed = spaced.trim();
  if (trimmed === "") {
    if (spaced !== "") {
      put(out, " ");
    }
    return;
  }
  put(
    out,
    `${spaced.startsWith(" ") ? " " : ""}<span class="island-bone" data-fill="${filler(widthOf(trimmed))}"></span>${spaced.endsWith(" ") ? " " : ""}`,
  );
}

function firstImage(node: Branch) {
  for (const child of node.children) {
    if (typeof child !== "string" && child.tag === "img") {
      return child;
    }
  }
}

function media(node: Branch) {
  if (NATIVE_MEDIA.has(node.tag)) {
    return `${open(node, node.tag, ["island-media"])}</${node.tag}>`;
  }
  const source = node.tag === "picture" ? (firstImage(node) ?? node) : node;
  return `${open(node, "span", ["island-media"], sizing(source))}</span>`;
}

function read(element: Branch, name: string) {
  return element.attributes.find(([key]) => key === name)?.[1];
}

function isSkipped(element: Branch) {
  return read(element, "data-island-skip") != null;
}

function isOutline(element: Branch) {
  return read(element, "class")?.split(/\s+/u).includes(OUTLINE) === true;
}

function emitChildren(node: Branch, limit: number, out: Out) {
  const seen = new Map<string, number>();
  let isSkipping = false;
  let rows = 0;
  for (const child of node.children) {
    if (isFull(out)) {
      return;
    }
    if (typeof child === "string") {
      if (!isSkipping) {
        text(child, out);
      }
      continue;
    }
    const signature = `${child.tag} ${read(child, "class") ?? ""}`;
    const count = (seen.get(signature) ?? 0) + 1;
    seen.set(signature, count);
    isSkipping = count > limit;
    if (!isSkipping) {
      emit(child, limit, out);
    } else if (child.tag === "tr") {
      rows += 1;
    }
  }
  if (rows > 0) {
    put(
      out,
      `<tr class="island-rest" style="--island-rest:${rows}"><td></td></tr>`,
    );
  }
}

function emit(node: Twig, limit: number, out: Out) {
  if (typeof node === "string") {
    text(node, out);
    return;
  }
  if (
    DROPPED.has(node.tag) ||
    isOutline(node) ||
    isSkipped(node) ||
    isHidden(node.attributes)
  ) {
    return;
  }
  if (MEDIA.has(node.tag) || node.tag === "img") {
    put(out, media(node));
    return;
  }
  const isLink = node.tag === "a";
  const tag = isLink ? "span" : node.tag;
  put(out, open(node, tag, isLink ? ["island-link"] : []));
  if (VOID.has(node.tag)) {
    return;
  }
  if (!node.isFilled) {
    put(out, `</${tag}>`);
    return;
  }
  emitChildren(node, limit, out);
  put(out, `</${tag}>`);
}

function grow(element: Element): Branch {
  const branch: Branch = {
    tag: element.localName,
    attributes: Array.from(element.attributes, ({ name, value }) => [
      name.toLowerCase(),
      value,
    ]),
    children: twigs(element),
    get isFilled() {
      if (
        element.querySelector("[hidden], [style*='display'], [type]") == null
      ) {
        return (
          element.textContent.trim() !== "" ||
          element.querySelector(SHOWN) != null
        );
      }
      return isShown(branch);
    },
  };
  return branch;
}

function isShown(branch: Branch): boolean {
  if (isHidden(branch.attributes)) {
    return false;
  }
  if (isBox(branch.tag)) {
    return true;
  }
  for (const child of branch.children) {
    if (typeof child === "string" ? child.trim() !== "" : isShown(child)) {
      return true;
    }
  }
  return false;
}

function twigs(element: Element): Iterable<Twig> {
  return {
    *[Symbol.iterator]() {
      for (const node of element.childNodes) {
        if (node instanceof Element) {
          yield grow(node);
        } else if (node.nodeType === 3) {
          yield node.nodeValue ?? "";
        }
      }
    },
  };
}

function trim(children: Iterable<Twig>) {
  let shaped: string | null = null;
  for (const limit of LIMITS) {
    const isLast = limit === LIMITS.at(-1);
    const out: Out = {
      parts: [],
      size: 0,
      cap: (isLast ? BUDGET * 2 : BUDGET) + SLACK,
    };
    for (const child of children) {
      if (isFull(out)) {
        break;
      }
      emit(child, limit, out);
    }
    shaped = isFull(out) ? null : out.parts.join("").trim();
    if (shaped != null && shaped.length <= BUDGET) {
      return shaped;
    }
  }
  return shaped != null && shaped.length <= BUDGET * 2 ? shaped : null;
}

export function skeletonize(html: string) {
  return trim(parse(html).children);
}

function isConcealed(node: Parsed) {
  return (
    DROPPED.has(node.tag) ||
    read(node, "aria-hidden") === "true" ||
    read(node, "hidden") != null
  );
}

function spoken(node: Parsed | string): string {
  if (typeof node === "string") {
    return node;
  }
  return isConcealed(node)
    ? ""
    : node.children.map((child) => spoken(child)).join("");
}

function tidy(words: string) {
  return words.replaceAll(/\s+/gu, " ").trim();
}

function indexed(node: Parsed, found: Map<string, Parsed>) {
  const id = read(node, "id");
  if (id != null) {
    found.set(id, node);
  }
  for (const child of node.children) {
    if (typeof child !== "string") {
      indexed(child, found);
    }
  }
  return found;
}

function landmark(node: Parsed, ids: Map<string, Parsed>) {
  const role = read(node, "role");
  if (role == null ? !LANDMARKS.has(node.tag) : !LANDMARK_ROLES.has(role)) {
    return null;
  }
  const named =
    read(node, "aria-label") ??
    read(node, "aria-labelledby")
      ?.trim()
      .split(/\s+/u)
      .map((id) => {
        const target = ids.get(id);
        return target == null ? "" : spoken(target);
      })
      .join(" ");
  const label = named == null ? "" : tidy(named);
  if (label === "") {
    return null;
  }
  return { label, role };
}

function heading(node: Parsed) {
  const name = tidy(read(node, "aria-label") ?? spoken(node));
  if (name === "") {
    return null;
  }
  const id = read(node, "id");
  const anchor = id == null ? "" : ` id="${escape(id)}"`;
  return `<${node.tag}${anchor}>${escape(name)}</${node.tag}>`;
}

function place(
  node: Parsed,
  ids: Map<string, Parsed>,
  room: { left: number },
  out: Array<string>,
) {
  if (HEADING.test(node.tag)) {
    const made = heading(node);
    if (made != null) {
      room.left -= 1;
      out.push(made);
    }
    return;
  }
  const found = landmark(node, ids);
  const inner = found == null ? out : [];
  walk(node, ids, room, inner);
  if (found != null && inner.length > 0) {
    const role = found.role == null ? "" : ` role="${escape(found.role)}"`;
    out.push(
      `<${node.tag}${role} aria-label="${escape(found.label)}">`,
      ...inner,
      `</${node.tag}>`,
    );
  }
}

function walk(
  node: Parsed,
  ids: Map<string, Parsed>,
  room: { left: number },
  out: Array<string>,
) {
  for (const child of node.children) {
    if (room.left === 0) {
      return;
    }
    if (typeof child !== "string" && !isConcealed(child)) {
      place(child, ids, room, out);
    }
  }
}

export function outline(html: string) {
  if (!ANY_HEADING.test(html)) {
    return "";
  }
  const root = parse(html);
  const out: Array<string> = [];
  walk(root, indexed(root, new Map()), { left: OUTLINE_LIMIT }, out);
  return out.length === 0
    ? ""
    : `<div class="${OUTLINE}">${out.join("")}</div>`;
}

export function shape(element: Element) {
  return trim(twigs(element));
}

import type { AST } from "svelte/compiler";
import type { Node } from "./ast.js";
import { isNode } from "./ast.js";

function isElement(
  node: Node,
): node is Node & (AST.RegularElement | AST.SvelteElement) {
  return node.type === "RegularElement" || node.type === "SvelteElement";
}

export type Compound = ReadonlyArray<AST.CSS.SimpleSelector>;

type Traits = {
  tag: string | null;
  classes: Set<string> | null;
  ids: Set<string> | null;
  attributes: Set<string> | null;
};

function isGlobal(selector: AST.CSS.SimpleSelector) {
  return selector.type === "PseudoClassSelector" && selector.name === "global";
}

function isBareGlobal(selector: AST.CSS.SimpleSelector) {
  return (
    isGlobal(selector) &&
    selector.type === "PseudoClassSelector" &&
    selector.args == null
  );
}

function collectRelatives(
  relatives: AST.CSS.ComplexSelector["children"],
  found: Array<Compound>,
) {
  for (const relative of relatives) {
    if (relative.selectors.some((selector) => isBareGlobal(selector))) {
      return;
    }
    const isOwn = relative.selectors.some(
      (selector) => !isGlobal(selector) && selector.type !== "NestingSelector",
    );
    if (isOwn) {
      found.push(relative.selectors);
    }
    for (const selector of relative.selectors) {
      if (
        selector.type === "PseudoClassSelector" &&
        selector.args != null &&
        !isGlobal(selector)
      ) {
        collectCompounds(selector.args, found);
      }
    }
  }
}

function collectCompounds(list: AST.CSS.SelectorList, found: Array<Compound>) {
  for (const complex of list.children) {
    collectRelatives(complex.children, found);
  }
}

function isGlobalBlock(rule: AST.CSS.Rule) {
  return rule.prelude.children.every((complex) =>
    complex.children.some((relative) =>
      relative.selectors.some((selector) => isBareGlobal(selector)),
    ),
  );
}

export function scopedCompounds(css: AST.CSS.StyleSheet | null) {
  const found: Array<Compound> = [];
  const visit = (nodes: ReadonlyArray<AST.CSS.Node>) => {
    for (const node of nodes) {
      if (node.type === "Atrule") {
        if (!node.name.endsWith("keyframes") && node.block != null) {
          visit(node.block.children);
        }
      } else if (node.type === "Rule") {
        collectCompounds(node.prelude, found);
        if (!isGlobalBlock(node)) {
          visit(node.block.children);
        }
      }
    }
  };
  visit(css?.children ?? []);
  return found;
}

function wordsOf(value: AST.Attribute["value"]) {
  if (value === true) {
    return [];
  }
  if (!Array.isArray(value) || value.some((piece) => piece.type !== "Text")) {
    return null;
  }
  return value
    .map((piece) => (piece.type === "Text" ? piece.data : ""))
    .join("")
    .split(/\s+/u)
    .filter((word) => word !== "");
}

function addWords(
  traits: Traits,
  key: "classes" | "ids",
  value: AST.Attribute["value"],
) {
  const words = wordsOf(value);
  if (words == null) {
    traits[key] = null;
    return;
  }
  for (const word of words) {
    traits[key]?.add(word);
  }
}

function noteAttribute(
  traits: Traits,
  attribute: AST.RegularElement["attributes"][number],
) {
  switch (attribute.type) {
    case "ClassDirective": {
      traits.classes?.add(attribute.name);
      traits.attributes?.add("class");
      break;
    }
    case "StyleDirective": {
      traits.attributes?.add("style");
      break;
    }
    case "BindDirective": {
      traits.attributes?.add(attribute.name.toLowerCase());
      break;
    }
    case "Attribute": {
      const name = attribute.name.toLowerCase();
      traits.attributes?.add(name);
      if (name === "class") {
        addWords(traits, "classes", attribute.value);
      } else if (name === "id") {
        addWords(traits, "ids", attribute.value);
      }
      break;
    }
    default: {
      break;
    }
  }
}

function traitsOf(element: AST.RegularElement | AST.SvelteElement): Traits {
  const tag =
    element.type === "RegularElement" ? element.name.toLowerCase() : null;
  if (
    element.attributes.some((attribute) => attribute.type === "SpreadAttribute")
  ) {
    return { tag, classes: null, ids: null, attributes: null };
  }
  const traits: Traits = {
    tag,
    classes: new Set(),
    ids: new Set(),
    attributes: new Set(),
  };
  for (const attribute of element.attributes) {
    noteAttribute(traits, attribute);
  }
  return traits;
}

function isMatchable(traits: Traits, compound: Compound) {
  return compound.every((selector) => {
    switch (selector.type) {
      case "TypeSelector": {
        return (
          selector.name === "*" ||
          traits.tag == null ||
          selector.name.toLowerCase() === traits.tag
        );
      }
      case "ClassSelector": {
        return traits.classes == null || traits.classes.has(selector.name);
      }
      case "IdSelector": {
        return traits.ids == null || traits.ids.has(selector.name);
      }
      case "AttributeSelector": {
        return (
          traits.attributes == null ||
          traits.attributes.has(selector.name.toLowerCase())
        );
      }
      case "PseudoClassSelector": {
        return selector.name !== "root" && selector.name !== "host";
      }
      default: {
        return true;
      }
    }
  });
}

function styledIn(
  values: Iterable<unknown>,
  compounds: ReadonlyArray<Compound>,
): string | null {
  for (const value of values) {
    const found = styledElement(value, compounds);
    if (found != null) {
      return found;
    }
  }
  return null;
}

export function styledElement(
  node: unknown,
  compounds: ReadonlyArray<Compound>,
): string | null {
  if (compounds.length === 0) {
    return null;
  }
  if (Array.isArray(node)) {
    return styledIn(node, compounds);
  }
  if (!isNode(node)) {
    return null;
  }
  if (isElement(node)) {
    const traits = traitsOf(node);
    if (compounds.some((compound) => isMatchable(traits, compound))) {
      return node.type === "RegularElement"
        ? `<${node.name}>`
        : "<svelte:element>";
    }
  }
  return styledIn(
    Object.entries(node)
      .filter(
        ([key, value]) =>
          key !== "metadata" && typeof value === "object" && value != null,
      )
      .map(([, value]) => value),
    compounds,
  );
}

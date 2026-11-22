import { dev, version } from "$app/env";
import type { Shell } from "./part.js";
import type { SentContext, SentIsland, SentPage } from "./wire.js";
import { coded } from "./errors.js";
import { serialize } from "./part.js";
import { warnOnce } from "./warnings.js";
import { SCOPE_KEY } from "./wire.js";

const KIT_CONTEXTS = new Set(["__request__", "__svelte__"]);

type Marker = {
  instance: object;
  own: ReadonlyArray<string>;
  script?: string | null;
  live?: ReadonlyArray<string>;
};

const SCOPE = Symbol.for(SCOPE_KEY);

function isMarked(value: unknown): value is Marker {
  return (
    typeof value === "object" &&
    value != null &&
    "instance" in value &&
    "own" in value &&
    Array.isArray(value.own)
  );
}

export function sendable(value: unknown, checked: Map<unknown, boolean>) {
  const known = checked.get(value);
  if (known != null) {
    return known;
  }
  let isSendable = true;
  try {
    serialize(value, true);
  } catch {
    isSendable = false;
  }
  checked.set(value, isSendable);
  return isSendable;
}

function markerOf(island: Shell) {
  const marked: unknown =
    island.scope == null ? null : Reflect.get(island.scope, SCOPE);
  return isMarked(marked) ? marked : null;
}

function valuesOf(
  island: Shell,
  checked: Map<unknown, boolean>,
  live: ReadonlySet<string>,
) {
  if (island.scope == null) {
    return null;
  }
  const values: Record<string, unknown> = {};
  for (const name of Object.keys(island.scope)) {
    if (live.has(name)) {
      continue;
    }
    const value: unknown = Reflect.get(island.scope, name);
    if (!sendable(value, checked)) {
      const held =
        typeof value === "function"
          ? "a function"
          : "a value that can't be serialized";
      throw new Error(
        coded(
          "islands_shell_value",
          `The island for part("${island.part.name}") reads \`${name}\` from the page, and it holds ${held}. On a page with csr = false, an island gets a copy of each page value it reads, so \`${name}\` can't reach it. Define it in a module the island imports, or move it inside the island's snippet.`,
        ),
      );
    }
    values[name] = value;
  }
  return values;
}

function nameOf(key: unknown) {
  if (typeof key === "string") {
    return key;
  }
  return typeof key === "symbol" ? Symbol.keyFor(key) : undefined;
}

export function sendableContexts(
  context: Map<unknown, unknown>,
  checked: Map<unknown, boolean>,
) {
  const kept: SentContext = [];
  const dropped: Array<string> = [];
  for (const [key, value] of context) {
    if (typeof key === "string" && KIT_CONTEXTS.has(key)) {
      continue;
    }
    const name = nameOf(key);
    if (name == null || !sendable(value, checked)) {
      dropped.push(typeof key === "string" ? `"${key}"` : String(key));
      continue;
    }
    kept.push([typeof key === "symbol", name, value]);
  }
  return { kept, dropped };
}

function contextsOf(island: Shell, checked: Map<unknown, boolean>) {
  const { kept, dropped } = sendableContexts(island.context, checked);
  if (dev && dropped.length > 0) {
    warnOnce(`contexts:${dropped.join(", ")}`, () =>
      console.warn(
        coded(
          "islands_shell_context",
          `On a page with csr = false, an island only gets contexts whose keys are strings or Symbol.for() keys and whose values can be serialized, so the island for part("${island.part.name}") won't get ${dropped.join(", ")}. Use context() from svelte-islands for a key that reaches it.`,
        ),
      ),
    );
  }
  return kept;
}

function scriptOf(
  shells: ReadonlyArray<Shell>,
  checked: Map<unknown, boolean>,
) {
  for (const island of shells) {
    const marked = markerOf(island);
    if (marked?.script == null || island.page == null) {
      continue;
    }
    const page = island.page();
    if (sendable(page, checked)) {
      return { id: marked.script, page, context: contextsOf(island, checked) };
    }
    if (dev) {
      warnOnce(`script:${marked.script}`, () =>
        console.warn(
          coded(
            "islands_shell_script",
            `The page around the island for part("${island.part.name}") has data that can't be serialized, so its script can't run in the browser, and its islands get a copy of each page value they read instead. Keep the page's data to values SvelteKit could serialize.`,
          ),
        ),
      );
    }
    return null;
  }
  return null;
}

/**
 * Builds what a page with `csr = false` sends its islands: each island's
 * values, contexts, and settings in page order, and the page script when it
 * can run in the browser.
 *
 * @param shells The islands the page rendered, in page order.
 * @returns The payload, or `null` when no island can be sent.
 */
export function payloadOf(shells: ReadonlyArray<Shell>): SentPage | null {
  const checked = new Map<unknown, boolean>();
  const islands: SentPage["islands"] = [];
  const instances = new Map<object, number>();
  const scopes: Array<Record<string, unknown>> = [];
  const script = scriptOf(shells, checked);
  const liveOf = (island: Shell) => {
    const marked = markerOf(island);
    return script != null && marked?.script === script.id
      ? new Set(marked.live)
      : new Set<string>();
  };
  const scopeFor = (
    island: Shell,
    values: Record<string, unknown> | null,
    live: ReadonlySet<string>,
  ): SentIsland["scope"] => {
    if (values == null) {
      return null;
    }
    const marked = markerOf(island);
    const sent: NonNullable<SentIsland["scope"]> = {
      at: null,
      names: [],
      own: {},
      live: [...live],
    };
    let shared: Record<string, unknown> | null = null;
    if (marked != null) {
      sent.at = instances.get(marked.instance) ?? scopes.length;
      if (sent.at === scopes.length) {
        instances.set(marked.instance, sent.at);
        scopes.push({});
      }
      shared = scopes[sent.at] ?? null;
    }
    for (const [name, value] of Object.entries(values)) {
      if (shared == null || marked?.own.includes(name)) {
        sent.own[name] = value;
      } else {
        shared[name] = value;
        sent.names.push(name);
      }
    }
    return sent;
  };
  for (const island of shells) {
    const live = liveOf(island);
    let values: Record<string, unknown> | null;
    try {
      values = valuesOf(island, checked, live);
    } catch (error) {
      if (dev || !(error instanceof Error)) {
        throw error;
      }
      const { message } = error;
      warnOnce(message, () => console.error(message));
      islands.push(island.part.hash);
      continue;
    }
    const { page: _page, ...sent } = island;
    islands.push({
      ...sent,
      scope: scopeFor(island, values, live),
      context: contextsOf(island, checked),
    });
  }
  return islands.every((island) => typeof island === "string")
    ? null
    : { scopes, islands, script, version };
}

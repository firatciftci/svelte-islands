import type { Component } from "svelte";
import { mount } from "svelte";
import type { PageState, Part, Shell, Strategy } from "./part.js";
import type { Body, Control, Wake } from "./wake.js";
import { deserialize, settings } from "./part.js";
import { freshOf, holdSwaps, partsOf } from "./runtime.js";
import { awaken, codeOf, freshen, markupFor, render, reveal } from "./wake.js";

type Context = Array<[isSymbol: boolean, name: string, value: unknown]>;

type Sent = Omit<Shell, "scope" | "context" | "page"> & {
  scope: {
    at: number | null;
    names: Array<string>;
    own: Record<string, unknown>;
    live: Array<string>;
  } | null;
  context: Context;
};

type Module = { body: Body; url?: string };

type Script = {
  default: Component<{
    data: Record<string, unknown>;
    form: unknown;
    params: Record<string, string>;
  }>;
};

type Live = {
  values: Record<string, unknown>;
  contexts: Map<unknown, unknown>;
};

const EXPOSE = Symbol.for("svelte-islands:expose");

/** The page as `$app/state` describes it, for a page script running on a page with `csr = false`. */
export const page = $state<{
  data: Record<string, unknown>;
  form: unknown;
  params: Record<string, string>;
  url: URL;
  status: number;
  route: { id: string | null };
  error: unknown;
  state: Record<string, unknown>;
}>({
  data: {},
  form: null,
  params: {},
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  url: new URL("http://localhost/"),
  status: 200,
  route: { id: null },
  error: null,
  state: {},
});

/** No navigation happens on a page with `csr = false`, so this stays empty. */
export const navigating = { current: null };

/** A page with `csr = false` doesn't poll for new versions. */
export const updated = { current: false, check: async () => false };

const GONE = "svelte-islands:gone:";

function reload(part: Part) {
  const key = `${GONE}${part.hash}`;
  try {
    if (sessionStorage.getItem(key) != null) {
      return;
    }
    sessionStorage.setItem(key, "1");
  } catch {
    return;
  }
  location.reload();
}

function contextOf(sent: Context) {
  return new Map<unknown, unknown>(
    sent.map(([isSymbol, name, value]) => [
      isSymbol ? Symbol.for(name) : name,
      value,
    ]),
  );
}

function scopeOf(
  sent: Sent["scope"],
  shared: ReadonlyArray<Record<string, unknown>>,
  live: Live | null,
) {
  if (sent == null) {
    return;
  }
  const own = $state(sent.own);
  const values = sent.at == null ? null : (shared[sent.at] ?? null);
  if (values == null && sent.live.length === 0) {
    return own;
  }
  const liveValues = live?.values ?? {};
  const scope = {};
  for (const name of sent.live) {
    Object.defineProperty(scope, name, {
      get: () => liveValues[name],
      set: (value: unknown) => {
        liveValues[name] = value;
      },
    });
  }
  const names = values == null ? [] : sent.names;
  for (const name of names) {
    Object.defineProperty(scope, name, {
      get: () => values?.[name],
      set: (value: unknown) => {
        if (values != null) {
          values[name] = value;
        }
      },
    });
  }
  for (const name of Object.keys(sent.own)) {
    Object.defineProperty(scope, name, {
      get: () => own[name],
      set: (value: unknown) => {
        own[name] = value;
      },
    });
  }
  return scope;
}

function activate(
  target: HTMLElement,
  island: Sent,
  shared: ReadonlyArray<Record<string, unknown>>,
  load: (id: string) => Promise<Module>,
  live: Live | null,
) {
  const ownLive = (island.scope?.live.length ?? 0) > 0 ? live : null;
  const control: Control = { rouse: () => {} };
  const state = target.dataset.islandState;
  const isClient = state === "client";
  const strategies: Array<Strategy> =
    island.hydrate != null && !(isClient && island.hydrate.includes("never"))
      ? island.hydrate
      : isClient
        ? ["visible"]
        : ["interaction"];
  const wake: Wake = {
    part: island.part,
    key: island.key,
    needs: partsOf(target.dataset.islandNeeds ?? island.needs),
    hydrate: () => strategies,
    reveal: island.reveal,
    options: {
      margin: island.margin ?? undefined,
      media: island.media ?? undefined,
    },
    code: codeOf(undefined, async () => load(island.module)),
    scope: scopeOf(island.scope, shared, ownLive),
    context:
      ownLive == null
        ? contextOf(island.context)
        : new Map([...contextOf(island.context), ...ownLive.contexts]),
    prefetch: island.prefetch,
    onGone: () => {
      reload(island.part);
    },
    onRelease: () => {
      render(target, wake, control);
    },
  };
  if (state === "fresh") {
    freshen(target, async () => freshOf(island.key), wake, control);
  } else if (state === "static") {
    awaken(target, wake, control);
  } else if (state === "deferred" && island.file != null) {
    reveal(target, markupFor(island.file, island.part), wake, control);
  } else {
    render(target, wake, control);
  }
}

async function run(
  script: { id: string; page: PageState; context: Context },
  loadScript: (id: string) => Promise<Script>,
): Promise<Live | null> {
  const { default: Page } = await loadScript(script.id);
  const { data, form, params, url, status, route } = script.page;
  Object.assign(page, {
    data,
    form,
    params,
    url: new URL(url),
    status,
    route: { id: route },
  });
  let live: Live | null = null;
  const context = contextOf(script.context);
  context.set(
    EXPOSE,
    (values: Record<string, unknown>, contexts: Map<unknown, unknown>) => {
      // eslint-disable-next-line svelte/prefer-svelte-reactivity
      const own = new Map(contexts);
      own.delete(EXPOSE);
      live = { values, contexts: own };
    },
  );
  mount(Page, {
    target: document.createElement("div"),
    props: { data, form, params },
    context,
  });
  return live;
}

export function start(
  load: (id: string) => Promise<Module>,
  loadScript: (id: string) => Promise<Script>,
) {
  const text = document.querySelector("#svelte-islands")?.textContent;
  if (text == null) {
    return;
  }
  holdSwaps();
  const sent = deserialize(text) as {
    scopes: Array<Record<string, unknown>>;
    islands: Array<Sent>;
    script: { id: string; page: PageState; context: Context } | null;
    version?: string;
  };
  settings.version = sent.version ?? null;
  const shared = sent.scopes.map((values) => {
    const scope = $state(values);
    return scope;
  });
  const activateAll = (live: Live | null) => {
    const queued = Map.groupBy(sent.islands, (island) => island.part.hash);
    for (const target of document.querySelectorAll<HTMLElement>(
      "[data-island-module]",
    )) {
      const island = queued.get(target.dataset.island ?? "")?.shift();
      if (island != null && island.module === target.dataset.islandModule) {
        activate(target, island, shared, load, live);
      }
    }
  };
  if (sent.script == null) {
    activateAll(null);
    return;
  }
  void run(sent.script, loadScript)
    .catch((error: unknown) => {
      console.error(error);
      return null;
    })
    .then(activateAll);
}

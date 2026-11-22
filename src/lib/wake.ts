import type { Snippet } from "svelte";
import { flushSync, hydrate, mount, unmount } from "svelte";
import type { Before } from "./fit.js";
import type { Fresh, Part, Strategy } from "./part.js";
import type { Options } from "./schedule.js";
import { coded } from "./errors.js";
import { heightOf, learnFit, measureShell } from "./fit.js";
import Frame from "./frame.svelte";
import { intercept, keepFields } from "./held.js";
import { idle } from "./idle.js";
import { emit, isObserved, worked } from "./observe.js";
import { quietly } from "./part.js";
import {
  freshOf,
  isFirstGone,
  isPrefetched,
  load,
  loadNow,
  loadSoon,
  markupNow,
  markupOf,
  partsOf,
  prefetch,
  STREAMED,
  streamedNow,
  streamedOf,
  whenWanted,
} from "./runtime.js";
import { onIntent, schedule, watch } from "./schedule.js";
import { capture } from "./skeletons.js";

export type Body = Snippet<[never, never]>;

export type Chunk = () => Promise<{ body: Body; url?: string }>;

export type Code = {
  now: () => Body | null;
  load: () => Promise<Body>;
  bytes: () => number | null;
};

export type Markup = { fetch: () => Promise<string>; now: () => string | null };

function markupFor(file: string, part: Part): Markup {
  return file.startsWith(STREAMED)
    ? { fetch: async () => streamedOf(file), now: () => streamedNow(file) }
    : {
        fetch: async () => markupOf(file, part.source, part),
        now: () => markupNow(file, part.source),
      };
}

export type Wake = {
  part: Part;
  key: string;
  needs: Array<Part>;
  hydrate: () => Array<Strategy>;
  reveal: Strategy;
  options: Options;
  code: Code;
  scope: unknown;
  context: Map<unknown, unknown> | undefined;
  prefetch: boolean;
  onGone: () => void;
  onRelease: (fired?: Strategy) => void;
};

export type Control = { rouse: () => void };

function nothing() {}

async function when<T>(
  promise: Promise<T>,
  done: (value: T) => void,
  failed: (error: unknown) => void,
) {
  let value: T;
  try {
    value = await promise;
  } catch (error) {
    failed(error);
    return;
  }
  done(value);
}

export function codeOf(body: Body | undefined, chunk: Chunk | undefined): Code {
  if (chunk == null) {
    if (body == null) {
      throw new Error(
        coded(
          "islands_missing_children",
          "An island needs a children snippet, or code from the Vite plugin.",
        ),
      );
    }
    return { now: () => body, load: async () => body, bytes: () => null };
  }
  let loaded: { body: Body; url: string | null } | null = null;
  let pending: Promise<Body> | null = null;
  const fetchBody = async () => {
    const module = await chunk();
    loaded = { body: module.body, url: module.url ?? null };
    return module.body;
  };
  return {
    now: () => loaded?.body ?? null,
    load: async () => (pending ??= fetchBody()),
    bytes: () => {
      if (loaded?.url == null) {
        return null;
      }
      const [entry] = performance.getEntriesByName(loaded.url);
      return entry instanceof PerformanceResourceTiming
        ? entry.encodedBodySize || entry.transferSize || null
        : null;
    },
  };
}

export function measurer(part: Part, key: string) {
  let before: number | null = null;
  let shell: Before | null = null;
  return {
    measure: (target: HTMLElement | null) => {
      if (target == null) {
        return;
      }
      shell = measureShell(target);
      if (isObserved()) {
        before = shell?.height ?? heightOf(target);
      }
    },
    revealed: (target: HTMLElement) => {
      if (shell != null) {
        void learnFit(key, part.bytes, target, shell);
      }
      if (before != null && isObserved()) {
        emit({
          type: "reveal",
          name: part.name,
          hash: part.hash,
          from: before,
          to: heightOf(target),
        });
      }
      before = null;
      shell = null;
    },
  };
}

function isNeverOnly(strategies: ReadonlyArray<Strategy>) {
  return strategies.every((strategy) => strategy === "never");
}

function arm(
  target: HTMLElement,
  strategies: ReadonlyArray<Strategy> | Strategy,
  start: (fired: Strategy) => void,
  wake: Wake,
  control: Control,
) {
  const watcher = watch(target, strategies, start, wake.options);
  control.rouse = watcher.now;
  return watcher.stop;
}

function prefetchNear(target: HTMLElement, wake: Wake) {
  const strategies = wake.hydrate();
  if (
    !wake.prefetch ||
    isNeverOnly(strategies) ||
    strategies.some(
      (strategy) => strategy === "eager" || strategy === "visible",
    )
  ) {
    return nothing;
  }
  let cancelIdle = nothing;
  const watcher = watch(
    target,
    "visible",
    () => {
      cancelIdle = idle(() => {
        prefetch([wake.part, ...wake.needs], () => {
          void quietly(wake.code.load());
        });
      });
    },
    wake.options,
  );
  return () => {
    watcher.stop();
    cancelIdle();
  };
}

async function ready(wake: Wake, fired: Strategy) {
  const get = fired === "interaction" ? loadSoon : load;
  const [value, body] = await Promise.all([
    get(wake.part),
    wake.code.load(),
    ...wake.needs.map(async (need) => get(need)),
  ]);
  return { value, body };
}

function loadedNow(wake: Wake) {
  const body = wake.code.now();
  if (body == null) {
    return null;
  }
  const found = loadNow(wake.part);
  return found != null && wake.needs.every((need) => loadNow(need) != null)
    ? { value: found.value, body }
    : null;
}

function wanted(control: Control, print: () => void) {
  return whenWanted((want) => {
    if (want === "find") {
      control.rouse();
    } else {
      print();
    }
  });
}

function warmOnIntent(target: HTMLElement, wake: Wake) {
  const strategies = wake.hydrate();
  if (isNeverOnly(strategies) || strategies.includes("interaction")) {
    return nothing;
  }
  return onIntent(target, () => {
    for (const part of [wake.part, ...wake.needs]) {
      void quietly(loadSoon(part));
    }
    void quietly(wake.code.load());
  });
}

function reportHydrate(
  target: HTMLElement,
  wake: Wake,
  fired: Strategy,
  started: number,
  touched: number | null,
) {
  if (!isObserved()) {
    return;
  }
  worked(wake.part.name, wake.part.hash, started);
  const now = performance.now();
  emit({
    type: "hydrate",
    name: wake.part.name,
    hash: wake.part.hash,
    when: fired,
    duration: now - started,
    delay: touched == null ? null : now - touched,
    code: wake.code.bytes(),
    data: wake.part.bytes,
    html: target.getHTML().length,
    isPrefetched: isPrefetched(wake.part),
  });
}

/** Hydrates server HTML that's already in place once a strategy fires. */
function awaken(target: HTMLElement, wake: Wake, control: Control) {
  const isNever = isNeverOnly(wake.hydrate());
  let job: ReturnType<typeof schedule> | null = null;
  let touched: number | null = null;
  const held = isNever
    ? null
    : intercept(target, () => {
        touched ??= performance.now();
        control.rouse();
        job?.hurry();
      });
  const stopCapture = capture(wake.key, target, wake.part.bytes);
  let instance: ReturnType<typeof hydrate> | null = null;
  let isLive = true;
  let stopWanting = nothing;
  let stopPrefetch = nothing;
  const go = (value: unknown, body: Body, fired: Strategy) => {
    if (!isLive || instance != null) {
      return;
    }
    stopWanting();
    stopPrefetch();
    const restore = keepFields(target);
    const started = performance.now();
    let waiting = 2;
    const release = () => {
      if (--waiting === 0) {
        held?.release();
      }
    };
    instance = hydrate(Frame, {
      target,
      props: {
        body,
        value,
        scope: wake.scope,
        onready: () => {
          queueMicrotask(release);
        },
      },
      context: wake.context,
    });
    target.dataset.islandState = "live";
    if (restore != null) {
      flushSync();
      restore();
    }
    reportHydrate(target, wake, fired, started, touched);
    if (held?.isHolding() === true) {
      flushSync();
    }
    release();
  };
  const stop = arm(
    target,
    wake.hydrate(),
    (fired) => {
      if (fired === "interaction") {
        touched ??= performance.now();
      }
      void when(
        ready(wake, fired),
        ({ value, body }) => {
          if (!isLive) {
            return;
          }
          job = schedule(() => {
            go(value, body, fired);
          }, wake.hydrate());
          if (fired === "interaction" || held?.isHolding() === true) {
            job.hurry();
          }
        },
        (error) => {
          held?.stop();
          if (isLive && isFirstGone(error, wake.part.hash)) {
            wake.onGone();
          }
        },
      );
    },
    wake,
    control,
  );
  const stopPrefetchNear = prefetchNear(target, wake);
  const stopWarming = warmOnIntent(target, wake);
  stopPrefetch = () => {
    stopPrefetchNear();
    stopWarming();
  };
  if (!isNever) {
    stopWanting = wanted(control, () => {
      const now = loadedNow(wake);
      if (now != null) {
        stop();
        job?.cancel();
        go(now.value, now.body, "eager");
        flushSync();
      }
    });
  }
  return () => {
    isLive = false;
    job?.cancel();
    stop();
    stopPrefetch();
    stopWanting();
    stopCapture();
    held?.stop();
    if (instance != null) {
      void unmount(instance);
    }
  };
}

function place(
  target: HTMLElement,
  html: string,
  meter: ReturnType<typeof measurer>,
) {
  const skeleton = target.querySelector(":scope > .island-shell");
  if (skeleton == null) {
    return false;
  }
  meter.measure(target);
  const template = document.createElement("template");
  template.innerHTML = html;
  target.querySelector(":scope > .island-outline")?.remove();
  skeleton.replaceWith(template.content);
  target.dataset.islandState = "static";
  target.removeAttribute("aria-busy");
  meter.revealed(target);
  return true;
}

/** Brings in HTML kept out of the page, then hydrates it like server HTML. */
function reveal(
  target: HTMLElement,
  markup: Markup,
  wake: Wake,
  control: Control,
) {
  const meter = measurer(wake.part, wake.key);
  let isLive = true;
  let rest = nothing;
  let stopWanting = nothing;
  const show = (html: string) => {
    if (!isLive || target.querySelector(":scope > .island-shell") == null) {
      return;
    }
    stopWanting();
    place(target, html, meter);
    const needs = target.dataset.islandNeeds;
    rest = awaken(
      target,
      needs == null ? wake : { ...wake, needs: partsOf(needs) },
      control,
    );
  };
  const stop = arm(
    target,
    wake.reveal,
    () => {
      if (
        wake
          .hydrate()
          .some((strategy) => strategy === "eager" || strategy === "visible")
      ) {
        void quietly(load(wake.part));
        void quietly(wake.code.load());
      }
      void when(markup.fetch(), show, () => {
        if (isLive) {
          wake.onRelease();
        }
      });
    },
    wake,
    control,
  );
  stopWanting = wanted(control, () => {
    const html = markup.now();
    if (html != null) {
      stop();
      show(html);
    }
  });
  return () => {
    isLive = false;
    stop();
    stopWanting();
    rest();
  };
}

/**
 * Brings in an island rendered on the server for this visitor, then hydrates
 * it with the value it was rendered from.
 */
function freshen(target: HTMLElement, wake: Wake, control: Control) {
  const meter = measurer(wake.part, wake.key);
  let isLive = true;
  let rest = nothing;
  void when(
    freshOf(wake.key),
    (found: Fresh | null) => {
      if (!isLive) {
        return;
      }
      if (found == null || !place(target, found.html, meter)) {
        wake.onRelease();
        return;
      }
      rest = awaken(
        target,
        { ...wake, part: found.part, needs: partsOf(found.needs) },
        control,
      );
    },
    () => {
      if (isLive) {
        wake.onRelease();
      }
    },
  );
  return () => {
    isLive = false;
    rest();
  };
}

/**
 * Waits for an island with no server HTML to be wanted: by its strategy, by
 * find in page when it has an outline, or by printing once its code and data
 * are at hand. Then the host renders it with `onRelease`.
 */
function client(target: HTMLElement, wake: Wake, control: Control) {
  let job: ReturnType<typeof schedule> | null = null;

  const stop = arm(
    target,
    wake.hydrate(),
    (fired) => {
      job = schedule(() => {
        wake.onRelease(fired);
        flushSync();
      }, wake.hydrate());
    },
    wake,
    control,
  );
  const stopPrefetch = prefetchNear(target, wake);
  const stopWanting =
    target.getAttribute("aria-busy") === "true"
      ? nothing
      : wanted(control, () => {
          if (loadedNow(wake) == null) {
            return;
          }
          stop();
          job?.cancel();
          wake.onRelease();
          flushSync();
        });
  return () => {
    job?.cancel();
    stop();
    stopPrefetch();
    stopWanting();
  };
}

/**
 * Starts an island the server sent, the way its state says: hydrates its HTML,
 * brings in its deferred or fresh HTML, or waits to render it in the browser.
 */
export function activate(
  target: HTMLElement,
  state: string | undefined,
  file: string | null,
  wake: Wake,
  control: Control,
) {
  if (state === "fresh") {
    return freshen(target, wake, control);
  }
  if (state === "static") {
    return awaken(target, wake, control);
  }
  return file == null
    ? client(target, wake, control)
    : reveal(target, markupFor(file, wake.part), wake, control);
}

/**
 * Renders an island in the browser in place of its skeleton, without a parent
 * component: at once when its code and data are at hand, which printing needs,
 * or once they load.
 */
export function render(target: HTMLElement, wake: Wake, fired: Strategy) {
  const meter = measurer(wake.part, wake.key);
  let instance: ReturnType<typeof mount> | null = null;
  let isLive = true;
  let job: ReturnType<typeof schedule> | null = null;
  const stopCapture = capture(wake.key, target, wake.part.bytes);
  const show = (value: unknown, body: Body) => {
    if (!isLive || instance != null) {
      return;
    }
    meter.measure(target);
    const started = performance.now();
    target.replaceChildren();
    instance = mount(Frame, {
      target,
      props: { body, value, scope: wake.scope },
      context: wake.context,
    });
    flushSync();
    target.dataset.islandState = "live";
    target.removeAttribute("aria-busy");
    meter.revealed(target);
    reportHydrate(target, wake, fired, started, null);
  };
  const now = loadedNow(wake);
  if (now == null) {
    void when(
      ready(wake, fired),
      ({ value, body }) => {
        if (isLive) {
          job = schedule(() => {
            show(value, body);
          }, wake.hydrate());
        }
      },
      (error) => {
        if (isLive && isFirstGone(error, wake.part.hash)) {
          wake.onGone();
        }
      },
    );
  } else {
    show(now.value, now.body);
  }
  return () => {
    isLive = false;
    job?.cancel();
    stopCapture();
    if (instance != null) {
      void unmount(instance);
    }
  };
}

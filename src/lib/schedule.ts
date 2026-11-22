import { on } from "svelte/events";
import type { Strategy } from "./part.js";
import { boxes } from "./fit.js";
import { idle } from "./idle.js";

const MARGIN = "320px";
const INTENTS = ["pointerover", "pointerdown", "focusin", "touchstart"];
const SLICE = 8;
const RANKS: Record<Strategy, number> = {
  interaction: 0,
  eager: 1,
  visible: 1,
  media: 2,
  idle: 3,
  never: 3,
};

type Job = { run: () => void; rank: number; isDone: boolean };

export type Options = { margin?: string; media?: string };

const watched = new Map<Element, Set<() => void>>();
const observers = new Map<string, IntersectionObserver>();
const intents = new WeakMap<Element, Set<() => void>>();
const queue: Array<Job> = [];
const state = { isDraining: false, isIntending: false };

function nothing() {}

function observerOf(margin: string) {
  let found = observers.get(margin);
  if (found == null) {
    found = new IntersectionObserver(
      (entries) => {
        const reached = entries.filter((entry) => entry.isIntersecting);
        for (const entry of reached) {
          const starts = [...(watched.get(entry.target) ?? [])];
          for (const start of starts) {
            start();
          }
        }
      },
      { rootMargin: margin },
    );
    observers.set(margin, found);
  }
  return found;
}

function visible(element: Element, start: () => void, options: Options) {
  const observer = observerOf(options.margin ?? MARGIN);
  const targets = boxes(element);
  if (targets.length === 0) {
    queueMicrotask(start);
    return nothing;
  }
  for (const target of targets) {
    let starts = watched.get(target);
    if (starts == null) {
      starts = new Set();
      watched.set(target, starts);
    }
    starts.add(start);
    observer.observe(target);
  }
  return () => {
    for (const target of targets) {
      const starts = watched.get(target);
      starts?.delete(start);
      if (starts == null || starts.size === 0) {
        watched.delete(target);
        observer.unobserve(target);
      }
    }
  };
}

function matched(_: Element, start: () => void, options: Options) {
  if (options.media == null) {
    return soon(start);
  }
  const list = matchMedia(options.media);
  if (list.matches) {
    return soon(start);
  }
  return on(list, "change", () => {
    if (list.matches) {
      start();
    }
  });
}

function intended(event: Event) {
  for (
    let node = event.target instanceof Element ? event.target : null;
    node != null;
    node = node.parentElement
  ) {
    const runs = intents.get(node) ?? [];
    for (const run of runs) {
      run();
    }
  }
}

/**
 * Calls `run` when someone points at, presses, focuses, or touches something
 * inside `element`, through one set of listeners on the document.
 */
export function onIntent(element: Element, run: () => void) {
  if (!state.isIntending) {
    state.isIntending = true;
    for (const type of INTENTS) {
      addEventListener(type, intended, { passive: true, capture: true });
    }
  }
  let runs = intents.get(element);
  if (runs == null) {
    runs = new Set();
    intents.set(element, runs);
  }
  const entry = () => {
    run();
  };
  runs.add(entry);
  return () => {
    runs.delete(entry);
  };
}

async function breathe() {
  if (typeof scheduler !== "undefined" && "yield" in scheduler) {
    return scheduler.yield();
  }
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

function next() {
  let found: Job | null = null;
  for (const job of queue) {
    if (!job.isDone && (found == null || job.rank < found.rank)) {
      found = job;
    }
  }
  return found;
}

function prune() {
  const kept = queue.filter((job) => !job.isDone);
  queue.length = 0;
  queue.push(...kept);
}

async function drain() {
  state.isDraining = true;
  while (next() != null) {
    await breathe();
    const started = performance.now();
    for (
      let job = next();
      job != null && performance.now() - started < SLICE;
      job = next()
    ) {
      job.isDone = true;
      try {
        job.run();
      } catch (error) {
        reportError(error);
      }
    }
    prune();
  }
  state.isDraining = false;
}

export function schedule(
  run: () => void,
  when: Strategy | ReadonlyArray<Strategy>,
) {
  const job: Job = {
    run,
    rank: Math.min(...strategiesOf(when).map((strategy) => RANKS[strategy])),
    isDone: false,
  };
  queue.push(job);
  if (!state.isDraining) {
    void drain();
  }
  return {
    hurry: () => {
      job.rank = -1;
    },
    cancel: () => {
      job.isDone = true;
    },
  };
}

function soon(start: () => void) {
  queueMicrotask(start);
  return nothing;
}

const STRATEGIES: Record<
  Strategy,
  (element: Element, start: () => void, options: Options) => () => void
> = {
  eager: (_, start) => soon(start),
  idle: (_, start) => idle(start),
  visible,
  media: matched,
  interaction: onIntent,
  never: () => nothing,
};

export function strategiesOf(when: Strategy | ReadonlyArray<Strategy>) {
  return typeof when === "string" ? [when] : [...when];
}

export function hydrationOf(
  when: Strategy | ReadonlyArray<Strategy> | null | undefined,
  isClient: boolean,
): Array<Strategy> {
  const chosen = when == null ? [] : strategiesOf(when);
  return chosen.length > 0 && !(isClient && chosen.includes("never"))
    ? chosen
    : [isClient ? "visible" : "interaction"];
}

export function watch(
  element: Element,
  when: Strategy | ReadonlyArray<Strategy>,
  start: (fired: Strategy) => void,
  options: Options = {},
) {
  const state = { isDone: false };
  const stops: Array<() => void> = [];
  const stopAll = () => {
    for (const stop of stops.splice(0)) {
      stop();
    }
  };
  const once = (fired: Strategy) => {
    if (state.isDone) {
      return;
    }
    state.isDone = true;
    stopAll();
    start(fired);
  };
  for (const strategy of strategiesOf(when)) {
    stops.push(
      STRATEGIES[strategy](
        element,
        () => {
          once(strategy);
        },
        options,
      ),
    );
    if (state.isDone) {
      stopAll();
      break;
    }
  }
  return {
    now: () => {
      once("interaction");
    },
    stop: () => {
      state.isDone = true;
      stopAll();
    },
  };
}

<script module lang="ts">
  import type { Component } from "svelte";
  import { SvelteMap } from "svelte/reactivity";

  type Props = Record<string, unknown>;
  type Load = () => Promise<{ default: Component<Props> }>;

  const loaded = new SvelteMap<string, Component<Props>>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const loading = new Map<string, Promise<void>>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const queued = new Map<string, Load>();
  const claims = { expected: -1, claimed: 0, isOpen: true };

  function idle(run: () => void) {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(run, { timeout: 4000 });
    } else {
      setTimeout(run, 200);
    }
  }

  function close() {
    if (!claims.isOpen) {
      return;
    }
    claims.isOpen = false;
    const pending = [...queued];
    queued.clear();
    if (pending.length > 0) {
      idle(() => {
        for (const [id, load] of pending) {
          fetchStatic(id, load).catch(() => {});
        }
      });
    }
  }

  function expected() {
    if (claims.expected === -1) {
      const meta =
        typeof document === "undefined"
          ? null
          : document.querySelector('meta[name="svelte-islands-static"]');
      claims.expected = Number(meta?.getAttribute("content") ?? 0) || 0;
      if (claims.expected === 0) {
        close();
      }
    }
    return claims.expected;
  }

  function claim() {
    if (expected() <= claims.claimed || !claims.isOpen) {
      close();
      return false;
    }
    claims.claimed++;
    if (claims.claimed === 1) {
      setTimeout(close, 0);
    }
    if (claims.claimed === claims.expected) {
      close();
    }
    return true;
  }

  async function fetchStatic(id: string, load: Load) {
    let found = loading.get(id);
    if (found == null) {
      found = load().then(
        (module) => {
          loaded.set(id, module.default);
        },
        (error: unknown) => {
          loading.delete(id);
          throw error;
        },
      );
      loading.set(id, found);
    }
    return found;
  }

  function isSame(next: Props, initial: Props) {
    const keys = Object.keys(next);
    return (
      keys.length === Object.keys(initial).length &&
      keys.every((key) => Object.is(next[key], initial[key]))
    );
  }

  /**
   * Starts downloading a static component's code once the first page has
   * hydrated, so a later navigation or prop change can render it at once.
   *
   * @param id The component's id in the build.
   * @param load Imports the component.
   */
  export function preload(id: string, load: Load) {
    if (loaded.has(id) || loading.has(id)) {
      return;
    }
    expected();
    if (claims.isOpen) {
      queued.set(id, load);
    } else {
      void fetchStatic(id, load).catch(() => {});
    }
  }
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import { staticRenderer } from "./part.js";

  const {
    id,
    props,
    component,
    load,
  }: {
    id: string;
    props: () => Props;
    component?: Component<Props>;
    load?: Load;
  } = $props();

  const renderer = staticRenderer();
  const isServer = renderer != null;
  const html = untrack(() =>
    renderer == null || component == null ? " " : renderer(component, props()),
  );
  const wasAdopted = isServer || claim();
  const initial = wasAdopted && !isServer ? untrack(() => props()) : null;
  let isLatched = wasAdopted;
  const Loaded = $derived(loaded.get(id) ?? null);

  function request() {
    const loader = untrack(() => load);
    if (loader != null) {
      fetchStatic(id, loader).catch((error: unknown) => {
        console.error(error);
      });
    }
  }

  if (!wasAdopted) {
    request();
  }

  function isAdopted() {
    if (isLatched && initial != null && !isSame(props(), initial)) {
      isLatched = false;
      request();
    }
    return isLatched || (wasAdopted && Loaded == null);
  }
</script>

{#if isAdopted()}
  <!-- svelte-ignore hydration_html_changed -->
  <!-- eslint-disable-next-line svelte/no-at-html-tags -->
  {@html html}
{:else if Loaded != null}
  <Loaded {...props()} />
{/if}

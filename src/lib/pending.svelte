<!--
  @component
  Shows a learned skeleton while `isPending` is true, and the content after that,
  for loading states you drive yourself.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { onMount } from "svelte";
  import type { Before } from "./fit.js";
  import { fitShell, isCurrent, learnFit, measureShell } from "./fit.js";
  import { scope } from "./part.js";
  import { boot, capture, fallback, skeletonOf } from "./runtime.js";

  const {
    name,
    isPending,
    isStale = false,
    reserve,
    children,
    class: className,
  }: {
    /** A stable name for this content. Skeletons are learned per name. */
    name: string;
    /** Whether to show the skeleton. */
    isPending: boolean;
    /** Whether the content shown is out of date while newer content loads. */
    isStale?: boolean;
    /** The height to hold before a skeleton is known, as a CSS length. */
    reserve?: string;
    /** The finished content. */
    children?: Snippet;
    /** A class for the wrapper. */
    class?: string;
  } = $props();

  const server = scope();
  const learned = $derived(server?.shape(name) ?? null);
  const shell = $derived(
    learned?.html ?? skeletonOf(name) ?? fallback(0, reserve),
  );
  let element: HTMLElement | null = null;
  let before: Before | null = null;

  $effect.pre(() => {
    if (!isPending && element != null) {
      before = measureShell(element);
    }
  });

  function follow(target: HTMLElement) {
    element = target;
    if (!isPending) {
      if (before != null) {
        void learnFit(name, target, before);
        before = null;
      }
      return capture(name, target);
    }
    const shown = target.querySelector<HTMLElement>(":scope > .island-shell");
    if (shown == null) {
      return;
    }
    const isStale =
      shown.hasAttribute("data-island-older") && !isCurrent(shown.getHTML());
    shown.removeAttribute("data-island-older");
    const known = skeletonOf(name);
    if (
      isStale ||
      (known != null &&
        shown.querySelector(":scope > .island-fallback") != null)
    ) {
      shown.innerHTML = known ?? fallback(0, reserve);
    }
    fitShell(shown, name);
  }

  onMount(boot);
</script>

<div
  class={["island", className]}
  aria-busy={isPending || isStale ? "true" : undefined}
  data-island-stale={isStale ? "" : undefined}
  {@attach follow}
>
  {#if isPending}
    <div
      class="island-shell island-delayed"
      data-island-older={learned?.isOlder === true ? "" : undefined}
      aria-hidden="true"
    >
      <!-- svelte-ignore hydration_html_changed -->
      <!-- eslint-disable-next-line svelte/no-at-html-tags -->
      {@html shell}
    </div>
  {:else}
    {@render children?.()}
  {/if}
</div>

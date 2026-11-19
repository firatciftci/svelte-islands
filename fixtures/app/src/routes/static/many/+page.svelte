<script module lang="ts">
  if (typeof performance !== "undefined" && typeof window !== "undefined") {
    performance.mark("many:start");
  }
</script>

<script lang="ts">
  import { onMount } from "svelte";
  import Card from "#lib/static/Card.svelte";

  const cards = Array.from({ length: 200 }, (_, index) => ({
    title: `Card ${index}`,
    tags: index % 4 === 0 ? [] : [`tag ${index}`, `extra ${index}`],
    isFeatured: index % 5 === 0,
  }));

  onMount(() => {
    performance.mark("many:end");
    performance.measure("many:hydrate", "many:start", "many:end");
  });
</script>

<svelte:head>
  <title>Many static cards</title>
</svelte:head>

<main data-testid="many">
  {#each cards as card (card.title)}
    <Card {...card} />
  {/each}
</main>

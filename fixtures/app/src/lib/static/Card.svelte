<script lang="ts">
  import Badge from "./Badge.svelte";

  const {
    title,
    tags = [],
    isFeatured = false,
  }: { title: string; tags?: Array<string>; isFeatured?: boolean } = $props();

  function shout(text: string) {
    return text.toUpperCase();
  }
</script>

<article class="card" class:featured={isFeatured} data-testid="card">
  <h3>{title}</h3>
  {#if tags.length > 0}
    <ul>
      {#each tags as tag (tag)}
        <li><Badge label={shout(tag)} /></li>
      {/each}
    </ul>
  {:else}
    <p>No tags</p>
  {/if}
</article>

<style>
  .card {
    border: 1px solid rgb(10, 20, 30);
  }

  .featured {
    font-weight: 700;
  }
</style>

<script lang="ts">
  import { unroll } from "#lib/unroll.svelte.js";

  const { total }: { total: number } = $props();

  const shelf = unroll(3);
  const rows = $derived(
    Array.from({ length: Math.min(shelf.limit, total) }, (_, at) => at),
  );
</script>

<ul>
  {#each rows as row (row)}
    <li class="row">Row {row}</li>
  {/each}
  <li {@attach shelf.tail(total)}></li>
</ul>

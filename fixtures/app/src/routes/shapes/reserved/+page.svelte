<script lang="ts">
  import { Island } from "svelte-islands";

  const { data } = $props();
</script>

<svelte:head>
  <title>Reserved</title>
</svelte:head>

<h1>Reserved</h1>

<Island part={data.reserved} render="client" reserve="240px">
  {#snippet children(found)}
    <p data-testid="reserved">{found.label}</p>
  {/snippet}
</Island>

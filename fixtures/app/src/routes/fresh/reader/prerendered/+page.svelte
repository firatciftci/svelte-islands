<script lang="ts">
  import { Island } from "svelte-islands";
  import Greeting from "#lib/greeting.svelte";

  const { data } = $props();
</script>

<h1>Prerendered reader</h1>

<Island part={data.visitor} render="fresh">
  {#snippet children(found)}
    <Greeting name={found.name} label="visitor" />
  {/snippet}
</Island>

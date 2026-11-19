<script lang="ts">
  import { Island } from "svelte-islands";
  import Greeting from "#lib/greeting.svelte";

  const { data } = $props();
</script>

<h1>Reader</h1>

<Island part={data.visitor} render="fresh">
  {#snippet children(found)}
    <Greeting name="{data.greeting}, {found.name}" label="visitor" />
  {/snippet}
</Island>

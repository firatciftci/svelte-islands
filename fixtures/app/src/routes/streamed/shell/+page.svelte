<script lang="ts">
  import { Island } from "svelte-islands";
  import SlowCard from "#slow-card";
  import Waiting from "#waiting";

  const { data } = $props();
</script>

<svelte:head>
  <title>Streamed shell</title>
</svelte:head>

<h1>Streamed shell</h1>

<Island part={data.slow} render="streamed">
  {#snippet children(card)}
    <SlowCard label={card.label} delay={card.delay} />
  {/snippet}
</Island>

<Island part={data.quick} render="streamed">
  {#snippet children(card)}
    <SlowCard label={card.label} delay={card.delay} />
  {/snippet}
</Island>

<Island part={data.quick} view="calm" render="streamed">
  {#snippet children()}
    <Waiting label="calm" />
  {/snippet}
</Island>

<p data-testid="after">After the islands</p>

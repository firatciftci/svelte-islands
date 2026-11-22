<script lang="ts">
  import Noted from "./noted.svelte";
  import Slow from "./slow.svelte";

  const { log }: { log: Array<string> } = $props();
</script>

<Slow {log} />
<Noted name="after" {log} />
{#each [20, 0] as delay (delay)}
  <p>{await new Promise((resolve) => setTimeout(resolve, delay))}</p>
  <Noted name={`each ${delay}`} {log} />
{/each}

<script lang="ts">
  import Noted from "./noted.svelte";

  const { log }: { log: Array<string> } = $props();

  await new Promise((resolve) => setTimeout(resolve, 20));
</script>

<Noted name="awaited" {log} />

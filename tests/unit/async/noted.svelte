<script lang="ts">
  const { name, log }: { name: string; log: Array<string> } = $props();

  log.push(name);
</script>

<i>{name}</i>

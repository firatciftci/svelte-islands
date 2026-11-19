<script lang="ts">
  const { label }: { label: string } = $props();
</script>

<span class="badge">{label}</span>

<style>
  .badge {
    color: rgb(0, 90, 0);
  }
</style>

<script lang="ts">
  const { label }: { label: string; delay: number } = $props();

  let count = $state(0);
</script>

<section data-testid={label}>
  <p>{label} arrived</p>
  <button
    type="button"
    onclick={() => {
      count++;
    }}>Clicked {count}</button
  >
</section>

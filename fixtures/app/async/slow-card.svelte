<script lang="ts">
  import { browser } from "$app/env";

  const { label, delay }: { label: string; delay: number } = $props();

  const words = $derived(
    await new Promise<string>((resolve) => {
      setTimeout(
        () => {
          resolve(`${label} arrived`);
        },
        browser ? 0 : delay,
      );
    }),
  );
  let count = $state(0);
</script>

<section data-testid={label}>
  <p>{words}</p>
  <button
    type="button"
    onclick={() => {
      count++;
    }}>Clicked {count}</button
  >
</section>

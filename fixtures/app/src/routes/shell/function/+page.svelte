<script lang="ts">
  import { page } from "$app/state";
  import { Island } from "svelte-islands";

  const { data } = $props();

  let total = $state(0);
  const path = $derived(page.url.pathname);

  function add(amount: number) {
    total += amount;
  }

  $effect(() => {
    document.title = `total ${total}`;
  });
</script>

<h1>Function</h1>

<Island part={data.rows}>
  {#snippet children(rows)}
    <button
      type="button"
      data-testid="function-add"
      onclick={() => {
        add(rows.length);
      }}
    >
      add {rows.length}
    </button>
  {/snippet}
</Island>

<Island part={data.rows} view="total" hydrate="eager">
  {#snippet children(rows)}
    <p data-testid="function-total">{total} of {rows.length} at {path}</p>
  {/snippet}
</Island>

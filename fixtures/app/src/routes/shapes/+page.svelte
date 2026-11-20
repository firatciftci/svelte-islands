<script lang="ts">
  import { Island } from "svelte-islands";

  const { data } = $props();
  const PICTURE =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 9'%3E%3Crect width='16' height='9' fill='%2399b'/%3E%3C/svg%3E";
</script>

<svelte:head>
  <title>Shapes</title>
</svelte:head>

<main class="page">
  <h1>Shapes</h1>

  <Island part={data.card} render="deferred">
    {#snippet children(card)}
      <article class="card" data-testid="card">
        <h2>
          {card.title}
          <button type="button" class="icon" aria-label="Share">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
              <path d="M4 12h16" stroke="currentColor" stroke-width="2" />
            </svg>
          </button>
        </h2>
        <img src={PICTURE} width="320" height="180" alt="" />
        <p>{card.body}</p>
        <div hidden>
          <p>{card.body}</p>
          <p>{card.body}</p>
        </div>
        <ul class="tags">
          {#each card.tags as tag (tag)}
            <li>{tag}</li>
          {/each}
        </ul>
      </article>
    {/snippet}
  </Island>

  <hr data-testid="after-card" />

  <Island part={data.rows} render="deferred">
    {#snippet children(rows)}
      <table data-testid="rows">
        <tbody>
          {#each rows as row (row.id)}
            <tr>
              <td>{row.name}</td>
              <td>{row.votes}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/snippet}
  </Island>

  <hr data-testid="after-rows" />

  <a href="/shapes/reserved" data-testid="to-reserved">Reserved</a>
</main>

<style>
  .page {
    max-inline-size: 36rem;
    font:
      16px/1.5 system-ui,
      sans-serif;
  }

  .card {
    padding: 1rem;
    border: 1px solid #ccd;
  }

  .icon {
    padding: 0.25rem;
    vertical-align: middle;
  }

  img {
    display: block;
    max-inline-size: 100%;
    block-size: auto;
  }

  .tags {
    display: flex;
    gap: 0.5rem;
    padding: 0;
    list-style: none;
  }

  td {
    padding: 0.4rem 0.75rem;
  }

  hr {
    margin: 0;
    border: 0;
  }
</style>

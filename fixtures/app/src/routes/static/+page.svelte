<script lang="ts">
  import Card from "#lib/static/Card.svelte";
  import Row from "#lib/static/Row.svelte";
  import Term from "#lib/static/Term.svelte";

  const posts = Array.from({ length: 12 }, (_, index) => ({
    title: `Post ${index}`,
    tags: index % 3 === 0 ? [] : [`tag ${index}`, `extra ${index}`],
  }));

  let count = $state(0);
  let tags = $state(["one"]);
</script>

<svelte:head>
  <title>Static</title>
</svelte:head>

<h1>Static components</h1>

<button
  type="button"
  data-testid="more"
  onclick={() => {
    count += 1;
    tags = [...tags, `more ${count}`];
  }}
>
  More
</button>

<main data-testid="static">
  <Card title="Count {count}" {tags} isFeatured={count % 2 === 1} />
  {#each posts as post (post.title)}
    <Card {...post} />
  {/each}
  <table>
    <tbody>
      <Row name="first" value={1} />
      <Row name="counted" value={count} />
    </tbody>
  </table>
  <p data-testid="sentence">
    Hello <Term text="world" />, and <Term text="count {count}" />.
  </p>
</main>

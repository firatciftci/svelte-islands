<script module lang="ts">
  import type { Part } from "#lib/part.js";
  import { peek } from "#lib/runtime.js";

  type Slow = { text: string; delay: number; fails?: boolean; reads?: Part };

  async function wait({ text, delay, fails, reads }: Slow) {
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (fails === true) {
      throw new Error("the database is down");
    }
    return reads == null ? text : `${text} ${String(peek(reads) != null)}`;
  }

  export { slow };
</script>

{#snippet slow(value: Slow)}
  <p>{await wait(value)}</p>
{/snippet}

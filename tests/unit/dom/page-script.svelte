<script lang="ts">
  import { getAllContexts, getContext, untrack } from "svelte";

  const { data }: { data: Record<string, unknown> } = $props();

  let count = $state(untrack(() => Number(data.start)));

  function add() {
    count += 1;
  }

  getContext<
    ((values: object, contexts: Map<unknown, unknown>) => void) | undefined
  >(Symbol.for("svelte-islands:expose"))?.(
    {
      get count() {
        return count;
      },
      set count(value: number) {
        count = value;
      },
      get add() {
        return add;
      },
    },
    getAllContexts(),
  );
</script>

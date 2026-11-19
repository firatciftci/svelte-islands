import { part } from "svelte-islands/server";

export const load = () => ({
  slow: part("streamed.slow", { label: "slow", delay: 500 }),
  quick: part("streamed.quick", { label: "quick", delay: 0 }),
});

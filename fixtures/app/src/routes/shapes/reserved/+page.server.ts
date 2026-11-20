import { part } from "svelte-islands/server";

export function load({ url }) {
  const seed = url.searchParams.get("seed") ?? "";
  return {
    reserved: part(`shapes.reserved.${seed}`, {
      label: "reserved",
      notes: "n".repeat(9000),
    }),
  };
}

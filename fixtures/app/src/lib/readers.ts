import { reader } from "svelte-islands/server";

const counts = new Map<string, { loads: number; reads: number }>();

export function countOf(name: string) {
  const found = counts.get(name) ?? { loads: 0, reads: 0 };
  counts.set(name, found);
  return found;
}

export const visitor = reader((event) => {
  const name = event.cookies.get("visitor") ?? "guest";
  countOf(name).reads += 1;
  return { name };
});

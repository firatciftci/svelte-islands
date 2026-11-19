import { fresh } from "svelte-islands/server";
import { visitor } from "#lib/readers.js";

export const prerender = true;

export const load = async () => ({
  visitor: await fresh("reader.prerendered", visitor, { name: "guest" }),
});

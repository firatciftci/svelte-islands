import { fresh } from "svelte-islands/server";
import { countOf, visitor } from "#lib/readers.js";

export const load = async ({ cookies, setHeaders }) => {
  setHeaders({ "cache-control": "public, max-age=60" });
  countOf(cookies.get("visitor") ?? "guest").loads += 1;
  return {
    greeting: "Welcome back",
    visitor: await fresh("reader.visitor", visitor, { name: "guest" }),
  };
};

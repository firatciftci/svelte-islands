import { part } from "svelte-islands/server";
import { rowsFor } from "#lib/data.js";

const BODY =
  "The harbor opened at dawn, and the first boats came in before the fog lifted. By noon the quay was crowded with crates of mackerel, coils of rope, and traders arguing over the price of salt. Gulls circled the masts while the harbormaster walked the length of the pier with a ledger, counting hulls and noting which captains still owed fees from the spring. Somewhere a bell rang twice, and the tide began to turn.";

export function load() {
  return {
    card: part("shapes.card", {
      title: "Harbor report",
      body: BODY,
      tags: ["fishing", "trade", "weather", "tides", "ledger"],
    }),
    rows: part("shapes.rows", rowsFor("shapes", "", 30)),
  };
}

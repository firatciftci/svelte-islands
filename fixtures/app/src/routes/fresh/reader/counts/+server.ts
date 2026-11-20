import { json } from "@sveltejs/kit";
import { countOf } from "#lib/readers.js";

export const GET = ({ url }) =>
  json(countOf(url.searchParams.get("name") ?? ""));

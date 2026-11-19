import { part } from "svelte-islands/server";
import { harbors, scatter } from "#lib/harrow.js";
import { pages } from "#lib/server/docs.js";
import { render } from "#lib/server/markdown.js";
import recorded from "../../../../docs/benchmark.json";

const SETUP = `\`\`\`ts
/// file: vite.config.ts
import { sveltekit } from "@sveltejs/kit/vite";
import { islands } from "svelte-islands/vite";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [sveltekit(), islands()] });
\`\`\`
`;

const setup = await render(SETUP, () => ({ slug: "", hash: null }));

const BANDS = [
  { count: 11, seed: 3, shore: 0.72 },
  { count: 15, seed: 5, shore: 0.72 },
  { count: 5, seed: 9, shore: 1 },
];

function bands() {
  const sizes = pages
    .map(({ markdown }) => markdown.length / 1024)
    .toSorted((a, b) => a - b);
  let used = 0;
  return BANDS.map(({ count, seed, shore }) => {
    const places = scatter(count, seed).toSorted(
      (a, b) => Math.abs(a.x - shore) - Math.abs(b.x - shore),
    );
    const start = used;
    used += places.length;
    return places.map((place, index) => ({
      ...place,
      kb: (sizes[start + index] ?? sizes.at(-1) ?? 0).toFixed(1),
    }));
  });
}

export function load() {
  return {
    harrow: part("home.harrow", harbors(200, 7)),
    deferred: part("home.deferred", harbors(200, 19)),
    never: part("home.never", harbors(200, 29)),
    client: part("home.client", harbors(200, 31)),
    soundings: bands(),
    recorded,
    setup: setup.segments.flatMap((segment) =>
      segment.kind === "html" ? [segment.html] : [],
    ),
  };
}

import type { Attachment } from "svelte/attachments";
import { flushSync } from "svelte";
import { quietly } from "./part.js";
import { whenWanted } from "./runtime.js";
import { shaper } from "./skeletons.js";

const BUDGET = 8;

async function shapeTail(node: HTMLElement, model: Element) {
  const shape = await shaper();
  if (node.childElementCount === 0) {
    node.innerHTML = shape(model) ?? "";
  }
}

/**
 * Renders a long list in growing batches as the reader scrolls toward its end,
 * staying within a few milliseconds per frame. Find in page and printing bring
 * in the rest.
 *
 * Slice your list to `limit`, and put an element with `{@attach tail(total)}`
 * right after the last row. It shows a skeleton copied from that row.
 *
 * @param initial How many rows to render at first. This is what the server sends.
 * @returns `limit`, the number of rows to render, and `tail(total)`, the attachment.
 */
export const unroll = (
  initial: number,
): {
  readonly limit: number;
  tail: (total: number) => Attachment<HTMLElement>;
} => {
  let limit = $state(initial);
  let size = 16;
  return {
    get limit() {
      return limit;
    },
    tail(total: number): Attachment<HTMLElement> {
      return (node) => {
        const model = node.previousElementSibling;
        if (model != null && node.childElementCount === 0) {
          node.className ||= model.className;
          void quietly(shapeTail(node, model));
        }
        node.classList.add("island-skeleton");
        node.setAttribute("aria-hidden", "true");
        let isNear = false;
        let isWanted = false;
        let frame: number | null = null;
        const grow = () => {
          frame = null;
          if (!(isNear || isWanted) || limit >= total) {
            return;
          }
          const started = performance.now();
          limit = Math.min(total, limit + size);
          flushSync();
          const spent = performance.now() - started;
          size = Math.round(
            Math.min(
              Math.max((size * BUDGET) / Math.max(spent, 1), 4),
              size * 2,
            ),
          );
          frame = requestAnimationFrame(grow);
        };
        const observer = new IntersectionObserver(
          (entries) => {
            isNear = entries.at(-1)?.isIntersecting ?? false;
            if (isNear && frame == null) {
              frame = requestAnimationFrame(grow);
            }
          },
          { rootMargin: "0px 0px 100% 0px" },
        );
        observer.observe(node);
        const stopWanting = whenWanted((want) => {
          if (want === "print") {
            limit = total;
            flushSync();
            return;
          }
          isWanted = true;
          frame ??= requestAnimationFrame(grow);
        });
        return () => {
          stopWanting();
          observer.disconnect();
          if (frame != null) {
            cancelAnimationFrame(frame);
          }
        };
      };
    },
  };
};

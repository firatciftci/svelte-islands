import { HANDOFF, STREAM_CALL } from "./wire.js";

export const SWAP = `((prefix, files) => {
  const shared = (globalThis.${HANDOFF} ??= {});
  const early = (shared.early ??= new Map());
  const swap = (file, html) => {
    const target = shared.isClaiming
      ? null
      : document.querySelector(\`[data-island-file="\${file}"][data-island-state="deferred"]\`);
    const shell = target?.querySelector(":scope > .island-shell");
    if (shell == null) {
      return;
    }
    const template = document.createElement("template");
    template.innerHTML = html;
    target.querySelector(":scope > .island-outline")?.remove();
    shell.replaceWith(template.content);
    target.dataset.islandState = "static";
    target.removeAttribute("aria-busy");
    early.delete(file);
  };
  for (const file of files) {
    early.set(
      file,
      fetch(prefix + file).then(
        async (response) => {
          const html = response.ok ? await response.text() : null;
          if (html != null && document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", () => swap(file, html), { once: true });
          } else if (html != null) {
            swap(file, html);
          }
          return html;
        },
        () => null,
      ),
    );
  }
})`;

export const STREAM = `globalThis.${STREAM_CALL} = (id) => {
  const shared = (globalThis.${HANDOFF} ??= {});
  const template = document.querySelector(\`template[data-island-for="\${id}"]\`);
  document.currentScript?.remove();
  if (template == null) {
    return;
  }
  const target = document.querySelector(\`[data-island-file="\${id}"]\`);
  const needs = template.getAttribute("data-island-needs");
  if (needs != null) {
    target?.setAttribute("data-island-needs", needs);
  }
  const html = template.hasAttribute("data-island-failed") ? null : template.innerHTML;
  const waiting = shared.streamed?.get(id);
  if (waiting != null) {
    template.remove();
    waiting(html);
  } else if (!shared.isClaiming && target?.dataset.islandState === "deferred") {
    template.remove();
    if (html == null) {
      target.removeAttribute("data-island-file");
      target.dataset.islandState = "client";
      return;
    }
    target.querySelector(":scope > .island-outline")?.remove();
    target.querySelector(":scope > .island-shell")?.replaceWith(template.content);
    target.dataset.islandState = "static";
    target.removeAttribute("aria-busy");
  } else {
    template.remove();
    (shared.arrived ??= new Map()).set(id, html);
  }
};`;

export const ROWS = `(() => {
  const fit = () => {
    for (const row of document.querySelectorAll(".island-shell .island-rest")) {
      if (getComputedStyle(row).getPropertyValue("--island-item") !== "") {
        continue;
      }
      const rows = [...row.parentElement.children].filter(
        (sibling) => sibling.localName === "tr" && !sibling.classList.contains("island-rest"),
      );
      const first = rows[0]?.getBoundingClientRect();
      const last = rows.at(-1)?.getBoundingClientRect();
      const stride = first == null ? 0 : rows.length > 1 ? (last.top - first.top) / (rows.length - 1) : first.height;
      if (stride > 0) {
        row.style.setProperty("--island-item", \`\${Math.round(stride * 10) / 10}px\`);
      }
    }
  };
  const frame = () => {
    fit();
    if (document.readyState === "loading") {
      requestAnimationFrame(frame);
    }
  };
  requestAnimationFrame(frame);
})()`;

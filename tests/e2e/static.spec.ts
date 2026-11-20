import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { watchErrors } from "./helpers.ts";

const DEV = "http://127.0.0.1:5304";

function chunkOf(source: string) {
  const manifest = JSON.parse(
    readFileSync(
      "fixtures/app/.svelte-kit/output/client/.vite/manifest.json",
      "utf8",
    ),
  ) as Record<string, { file: string }>;
  const found = manifest[source]?.file;
  if (found == null) {
    throw new Error(`${source} isn't in the client manifest`);
  }
  return found;
}

async function hydrated(page: Page) {
  await page.waitForFunction(
    () => document.documentElement.dataset.hydrated === "true",
  );
}

async function snapshot(page: Page) {
  return page.evaluate(() => {
    const found = document.querySelector('[data-testid="static"]');
    if (found == null) {
      return "";
    }
    const root = found.cloneNode(true);
    if (!(root instanceof HTMLElement)) {
      return "";
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
    const comments: Array<Comment> = [];
    while (walker.nextNode() != null) {
      if (walker.currentNode instanceof Comment) {
        comments.push(walker.currentNode);
      }
    }
    for (const comment of comments) {
      comment.remove();
    }
    for (const element of root.querySelectorAll("[class]")) {
      element.setAttribute(
        "class",
        [...element.classList]
          .toSorted((left, right) => (left < right ? -1 : Number(left > right)))
          .join(" "),
      );
    }
    for (const element of root.querySelectorAll("*")) {
      const attributes = [...element.attributes]
        .map((attribute) => [attribute.name, attribute.value] as const)
        .toSorted(([a], [b]) => a.localeCompare(b));
      for (const [name] of attributes) {
        element.removeAttribute(name);
      }
      for (const [name, value] of attributes) {
        element.setAttribute(name, value);
      }
    }
    return root
      .getHTML()
      .replaceAll(/>\s+</gu, "><")
      .replaceAll(/\s+/gu, " ")
      .trim();
  });
}

async function press(page: Page, times: number) {
  for (let index = 1; index <= times; index++) {
    await page.getByTestId("more").click();
    await expect(
      page.getByRole("heading", { name: `Count ${index}` }),
    ).toBeVisible();
  }
}

test.describe("static components", () => {
  test("adopt the server's HTML, without their code in the first load", async ({
    request,
  }) => {
    const html = await (await request.get("/static")).text();
    expect(html).toContain('<meta name="svelte-islands-static" content="17">');
    expect(html).toContain("Post 11");
    for (const source of [
      "src/lib/static/Card.svelte",
      "src/lib/static/Row.svelte",
    ]) {
      expect(html).not.toContain(chunkOf(source));
    }
  });

  test("show the same page as a client render, before and after their props change", async ({
    page,
  }) => {
    const errors = watchErrors(page);
    await page.goto("/static");
    await hydrated(page);
    const adopted = await snapshot(page);
    await press(page, 2);
    const changed = await snapshot(page);
    await page.goto("/");
    await hydrated(page);
    await page.getByRole("link", { name: "Static" }).click();
    await expect(page.getByRole("heading", { name: "Post 11" })).toBeVisible();
    const rendered = await snapshot(page);
    await press(page, 2);
    expect(rendered).toBe(adopted);
    expect(await snapshot(page)).toBe(changed);
    expect(changed).toContain("MORE 2");
    expect(errors).toStrictEqual([]);
  });

  test("work inside tables and sentences, with their own styles", async ({
    page,
  }) => {
    await page.goto("/static");
    await hydrated(page);
    await expect(page.locator("tbody > tr")).toHaveCount(2);
    await expect(page.getByTestId("sentence")).toHaveText(
      "Hello world, and count 0.",
    );
    await expect(page.locator(".badge").first()).toHaveCSS(
      "color",
      "rgb(0, 90, 0)",
    );
    await press(page, 1);
    await expect(page.locator("tbody > tr")).toHaveCount(2);
    await expect(page.locator("tbody > tr").nth(1)).toHaveText(/counted\s*1/u);
    await expect(page.getByTestId("sentence")).toHaveText(
      "Hello world, and count 1.",
    );
    await expect(page.getByTestId("card").first()).toHaveCSS(
      "font-weight",
      "700",
    );
  });

  test("work the same in dev", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(`${DEV}/static`);
    await hydrated(page);
    await expect(page.getByRole("heading", { name: "Post 11" })).toBeVisible();
    await press(page, 1);
    await expect(page.getByTestId("sentence")).toHaveText(
      "Hello world, and count 1.",
    );
    expect(errors).toStrictEqual([]);
  });
});

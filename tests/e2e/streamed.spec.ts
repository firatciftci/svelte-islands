import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { hydrated, watchErrors } from "./helpers.ts";

const IS_ASYNC = process.env.FIXTURE_ASYNC === "1";
const DEV = "http://127.0.0.1:5304";

async function press(page: Page, label: string) {
  const card = page.getByTestId(label);
  await expect(card.getByText(`${label} arrived`)).toBeVisible();
  await card.getByRole("button").click();
  await expect(card.getByRole("button")).toHaveText("Clicked 1");
}

test.describe("streamed islands", () => {
  test("send a skeleton in the page, then their HTML after it", async ({
    request,
  }) => {
    const response = await request.get("/streamed");
    const html = await response.text();
    const end = html.indexOf("</html>");
    const page = html.slice(0, end);
    expect(page).toContain('data-island-state="deferred"');
    expect(page).toContain('data-island-file="~');
    expect(page).not.toContain("slow arrived");
    expect(page).not.toContain("quick arrived");
    expect(html.slice(end)).toContain("slow arrived");
    expect(html.slice(end)).toContain("quick arrived");
    expect(response.headers()["content-length"]).toBeUndefined();
    if (IS_ASYNC) {
      expect(html.indexOf("quick arrived")).toBeLessThan(
        html.indexOf("slow arrived"),
      );
    }
  });

  test("show their HTML and hydrate", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("/streamed");
    await hydrated(page);
    await press(page, "quick");
    await press(page, "slow");
    await expect(page.getByTestId("calm")).toContainText("calm waited");
    await expect(page.locator("template")).toHaveCount(0);
    expect(errors).toStrictEqual([]);
  });

  test("render in the browser after a client navigation", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("/");
    await hydrated(page);
    await page.getByRole("link", { name: "Streamed" }).click();
    await press(page, "slow");
    expect(errors).toStrictEqual([]);
  });

  test("swap in on a page without SvelteKit's client", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("/streamed/shell");
    await expect(
      page.getByTestId("slow").getByText("slow arrived"),
    ).toBeVisible();
    await press(page, "slow");
    await press(page, "quick");
    expect(errors).toStrictEqual([]);
  });

  test("work the same in dev", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(`${DEV}/streamed`);
    await hydrated(page);
    await press(page, "slow");
    expect(errors).toStrictEqual([]);
  });

  test("let the page arrive before the slowest island finishes", async ({
    baseURL,
  }) => {
    test.skip(!IS_ASYNC, "the fixture's islands only wait in async mode");
    const started = performance.now();
    const response = await fetch(`${baseURL ?? ""}/streamed`);
    const reader = response.body?.getReader();
    if (reader == null) {
      throw new Error("no body");
    }
    const decoder = new TextDecoder();
    let text = "";
    let firstAt = 0;
    while (!text.includes("</html>")) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      text += decoder.decode(value, { stream: true });
      firstAt ||= performance.now() - started;
    }
    const pageAt = performance.now() - started;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      text += decoder.decode(value, { stream: true });
    }
    const endAt = performance.now() - started;
    const before = text.slice(0, text.indexOf("</html>"));
    expect(before).not.toContain("slow arrived");
    expect(before).not.toContain("quick arrived");
    expect(pageAt).toBeLessThan(400);
    expect(endAt).toBeGreaterThanOrEqual(500);
    expect(firstAt).toBeLessThanOrEqual(pageAt);
  });
});

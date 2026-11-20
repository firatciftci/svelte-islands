import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { watchErrors } from "./helpers.ts";

const BASE = "http://127.0.0.1:5301";
const STATIC = "http://127.0.0.1:5303";

async function visit(page: Page, name: string) {
  await page.context().addCookies([
    { name: "visitor", value: name, url: BASE },
    { name: "visitor", value: name, url: STATIC },
  ]);
}

function freshRequests(page: Page) {
  const found: Array<string> = [];
  page.on("request", (request) => {
    if (request.url().includes("/_parts/fresh")) {
      found.push(request.url());
    }
  });
  return found;
}

test.describe("fresh islands", () => {
  test("a cached page is the same for every visitor, with a skeleton where each fresh island goes", async ({
    request,
  }) => {
    const response = await request.get("/fresh/live", {
      headers: { cookie: "visitor=Ada" },
    });
    expect(response.headers()["cache-control"]).toBe("public, max-age=60");
    const html = await response.text();
    expect(html).toContain('data-island-state="fresh"');
    expect(html).not.toContain("Ada");
    expect(html).not.toContain('data-testid="visitor-name"');
  });

  test("a cached page fills every fresh island with one private request", async ({
    page,
  }) => {
    const errors = watchErrors(page);
    const requests = freshRequests(page);
    await visit(page, "Ada");
    const answered = page.waitForResponse((response) =>
      response.url().includes("/_parts/fresh"),
    );
    await page.goto("/fresh/live");
    const response = await answered;
    expect(response.headers()["cache-control"]).toBe("private, no-store");
    await expect(page.getByTestId("visitor-name")).toHaveText("Ada");
    await expect(page.getByTestId("basket-name")).toHaveText("Ada item 0");
    await page.getByTestId("visitor-press").click();
    await expect(page.getByTestId("visitor-press")).toHaveText("pressed 1");
    expect(requests).toHaveLength(1);
    expect(errors).toStrictEqual([]);
  });

  test("a fresh island asks for its value after a client navigation too", async ({
    page,
  }) => {
    await visit(page, "Ada");
    await page.goto("/");
    await page.waitForFunction(
      () => document.documentElement.dataset.hydrated === "true",
    );
    await page.getByRole("link", { name: "Fresh" }).click();
    await expect(page.getByTestId("visitor-name")).toHaveText("Ada");
    await expect(page.getByTestId("basket-name")).toHaveText("Ada item 0");
  });

  test("a prerendered page can't be rendered again, so its fresh islands show the fallback", async ({
    page,
  }) => {
    await visit(page, "Ada");
    await page.goto("/fresh");
    await expect(page.getByTestId("visitor-name")).toHaveText("guest");
    await page.getByTestId("visitor-press").click();
    await expect(page.getByTestId("visitor-press")).toHaveText("pressed 1");
  });

  test("a fresh island's part is never published", async ({
    page,
    request,
  }) => {
    await visit(page, "Grace");
    const answered = page.waitForResponse((response) =>
      response.url().includes("/_parts/fresh"),
    );
    await page.goto("/fresh/live");
    const text = await (await answered).text();
    const hashes = text
      .matchAll(/\\?"([\w-]{22})\\?"/gu)
      .map(([, hash = ""]) => hash)
      .toArray();
    expect(hashes.length).toBeGreaterThan(0);
    for (const hash of hashes) {
      expect((await request.get(`/_parts/${hash}.json`)).status()).toBe(404);
    }
  });

  test("on a page with csr = false, the island boot fills fresh islands", async ({
    page,
  }) => {
    await visit(page, "Ada");
    await page.goto("/fresh/shell");
    await expect(page.getByTestId("visitor-name")).toHaveText("Ada");
    await page.getByTestId("visitor-press").click();
    await expect(page.getByTestId("visitor-press")).toHaveText("pressed 1");
  });

  test("on a static host, a fresh island renders the page's own value", async ({
    page,
  }) => {
    await visit(page, "Ada");
    await page.goto(`${STATIC}/fresh`);
    await expect(page.getByTestId("visitor-name")).toHaveText("guest");
    await page.getByTestId("visitor-press").click();
    await expect(page.getByTestId("visitor-press")).toHaveText("pressed 1");
  });
});

test.describe("fresh islands with a reader", () => {
  test("a fresh request runs the reader alone, without the page's load", async ({
    page,
    request,
    browserName,
  }) => {
    const errors = watchErrors(page);
    const name = `Lin-${browserName}-${Date.now()}`;
    await visit(page, name);
    const answered = page.waitForResponse((response) =>
      response.url().includes("/_parts/fresh"),
    );
    await page.goto("/fresh/reader");
    const response = await answered;
    expect(response.request().method()).toBe("POST");
    expect(response.url()).not.toContain("t=");
    expect(response.request().postData()).toContain('"t":[');
    await expect(page.getByTestId("visitor-name")).toHaveText(
      `Welcome back, ${name}`,
    );
    await page.getByTestId("visitor-press").click();
    await expect(page.getByTestId("visitor-press")).toHaveText("pressed 1");
    const counts = await request.get(
      `/fresh/reader/counts?name=${encodeURIComponent(name)}`,
    );
    expect(await counts.json()).toStrictEqual({ loads: 1, reads: 1 });
    expect(errors).toStrictEqual([]);
  });

  test("a prerendered page fills its fresh island through the reader", async ({
    page,
  }) => {
    await visit(page, "Ada");
    await page.goto("/fresh/reader/prerendered");
    await expect(page.getByTestId("visitor-name")).toHaveText("Ada");
  });

  test("a token signed by one server works on another with the same key", async ({
    page,
    request,
  }) => {
    const html = await (await request.get("/fresh/reader/prerendered")).text();
    const token = /data-island-fresh="([^"]+)"/u.exec(html)?.[1] ?? "";
    expect(token).not.toBe("");
    await visit(page, "Grace");
    const other = await page.request.post(
      "http://127.0.0.1:5302/_parts/fresh",
      { data: { u: "/fresh/reader/prerendered", t: [token] } },
    );
    expect(other.status()).toBe(200);
    expect(await other.text()).toContain("Grace");
  });
});

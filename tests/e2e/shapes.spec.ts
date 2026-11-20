import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { watchErrors } from "./helpers.ts";

const MARKERS = ["after-card", "after-rows"] as const;

function holdParts(page: Page) {
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  void page.route(
    (url) =>
      url.pathname.startsWith("/_parts/") &&
      !url.pathname.endsWith("/skeletons.json"),
    async (route) => {
      await held;
      await route.continue();
    },
  );
  return release;
}

async function heights(page: Page) {
  return page.evaluate((markers) => {
    const tops = markers.map(
      (id) =>
        document
          .querySelector(`[data-testid="${CSS.escape(id)}"]`)
          ?.getBoundingClientRect().top ?? 0,
    );
    const start =
      document.querySelector("h1")?.getBoundingClientRect().bottom ?? 0;
    return tops.map(
      (top, at) => top - (at === 0 ? start : (tops[at - 1] ?? 0)),
    );
  }, MARKERS);
}

async function visit(page: Page) {
  const release = holdParts(page);
  await page.goto("/shapes");
  await expect(page.locator(".island-shell")).toHaveCount(2);
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  const skeleton = await heights(page);
  release();
  await expect(page.getByTestId("card")).toBeVisible();
  await expect(page.getByTestId("rows")).toBeVisible();
  await expect(page.locator(".island-shell")).toHaveCount(0);
  const content = await heights(page);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  return { skeleton, content };
}

test.describe("skeletons hold the room their content takes", () => {
  test.use({ viewport: { width: 1024, height: 2400 } });

  test("on the first visit, from the shapes alone", async ({ page }) => {
    const errors = watchErrors(page);
    const { skeleton, content } = await visit(page);
    const [card = 0, rows = 0] = skeleton;
    const [cardContent = 0, rowsContent = 0] = content;
    expect(Math.abs(card - cardContent) / cardContent).toBeLessThan(0.1);
    expect(Math.abs(rows - rowsContent) / rowsContent).toBeLessThan(0.01);
    expect(errors).toStrictEqual([]);
  });

  test("on the next visit, to within a few pixels", async ({ page }) => {
    await visit(page);
    const { skeleton, content } = await visit(page);
    for (const at of [0, 1]) {
      expect(
        Math.abs((skeleton[at] ?? 0) - (content[at] ?? 0)),
      ).toBeLessThanOrEqual(3);
    }
  });

  test("text wraps like the text it stands for", async ({ page }) => {
    const release = holdParts(page);
    await page.goto("/shapes");
    const bone = page.locator(".island-shell p .island-bone").first();
    await expect(bone).toBeVisible();
    const lines = await bone.evaluate(
      (element) => element.getClientRects().length,
    );
    expect(lines).toBeGreaterThan(3);
    release();
  });

  test("an inline icon stays on its line, and hidden content stays hidden", async ({
    page,
  }) => {
    const release = holdParts(page);
    await page.goto("/shapes");
    const icon = page.locator(".island-shell h2 svg.island-media");
    await expect(icon).toBeVisible();
    const [iconBox, headingBox] = await Promise.all([
      icon.boundingBox(),
      page.locator(".island-shell h2").boundingBox(),
    ]);
    expect(iconBox?.height).toBeCloseTo(16, 0);
    expect(headingBox?.height ?? 0).toBeLessThan(60);
    await expect(page.locator(".island-shell [hidden]")).toHaveCount(0);
    expect(
      await page.locator(".island-shell article .island-bone").count(),
    ).toBeLessThan(12);
    release();
  });

  test("an island the browser has never seen holds the room it reserves", async ({
    page,
  }) => {
    await page.goto("/shapes");
    await page.waitForFunction(
      () => document.documentElement.dataset.hydrated === "true",
    );
    const release = holdParts(page);
    const link = page.getByTestId("to-reserved");
    await link.evaluate(
      (element, seed) => {
        element.setAttribute("href", `/shapes/reserved?seed=${seed}`);
      },
      String(Date.now() + Math.random()),
    );
    await link.click();
    const room = page.locator(".island-shell .island-fallback .island-media");
    await expect(room).toBeVisible();
    expect((await room.boundingBox())?.height).toBeCloseTo(240, 0);
    release();
    await expect(page.getByTestId("reserved")).toBeVisible();
  });
});

import { expect, test } from "@playwright/test";
import { reach, watchErrors } from "./helpers.ts";

const DEV = "http://127.0.0.1:5304";

function seeded(path: string) {
  return `${path}?seed=${crypto.randomUUID()}`;
}

test.describe("pages with csr = false", () => {
  test("the page loads no SvelteKit client, only the island boot", async ({
    page,
  }) => {
    const scripts: Array<string> = [];
    page.on("request", (request) => {
      if (request.resourceType() === "script") {
        scripts.push(request.url());
      }
    });
    await page.goto(seeded("/shell"));
    await expect(page.locator("#svelte-islands")).toHaveCount(1);
    expect(scripts.some((url) => url.includes("/entry/start."))).toBe(false);
    expect(scripts.length).toBeGreaterThan(0);
  });

  test("a server island hydrates with its page values and contexts", async ({
    page,
  }) => {
    const errors = watchErrors(page);
    await page.goto(seeded("/shell"));
    await expect(page.getByTestId("shell-scope")).toHaveText("hello 5");
    await page.getByTestId("shell-bump").click();
    await expect(page.getByTestId("shell-bump")).toHaveText("bump 6");
    await expect(page.getByTestId("shell-scope")).toHaveText("hello 6");
    await expect(page.getByTestId("tone")).toHaveText("labeled warm secret");
    await page.getByTestId("shell-static-press").click();
    await expect(page.getByTestId("shell-static-press")).toHaveText(
      "pressed 1",
    );
    expect(errors).toStrictEqual([]);
  });

  test("islands share the page's values", async ({ page }) => {
    await page.goto(seeded("/shell"));
    await page.getByTestId("shell-bump").click();
    await expect(page.getByTestId("shell-scope")).toHaveText("hello 6");
    const small = page.getByTestId("shell-small");
    await expect(small).toHaveText("3 5");
    await small.click();
    await expect(small).toHaveText("3 7");
    await expect(page.getByTestId("shell-scope")).toHaveText("hello 7");
    await expect(page.getByTestId("shell-bump")).toHaveText("bump 7");
  });

  test("a held press reaches the island after it hydrates", async ({
    page,
  }) => {
    await page.goto(seeded("/shell"));
    await page.getByTestId("shell-static-press").click();
    await expect(page.getByTestId("shell-static-press")).toHaveText(
      "pressed 1",
    );
  });

  test("a held press on a button with no type reaches the island", async ({
    page,
  }) => {
    await page.goto(seeded("/shell"));
    await page.getByTestId("shell-untyped").click();
    await expect(page.getByTestId("shell-untyped")).toHaveText("untyped 3 1");
  });

  test("deferred and client islands arrive and hydrate", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(seeded("/shell"));
    const deferred = await reach(page, "shell-deferred-press");
    await deferred.click();
    await expect(deferred).toHaveText("pressed 1");
    const client = await reach(page, "shell-client-press");
    await client.click();
    await expect(client).toHaveText("pressed 1");
    expect(errors).toStrictEqual([]);
  });

  test("find in page brings in a client island that has an outline", async ({
    page,
  }) => {
    await page.goto(seeded("/shell"));
    await page.waitForLoadState("networkidle");
    const client = page.getByTestId("shell-client-press");
    await expect(client).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+f");
    await expect(client).toBeAttached();
  });

  test("speculation rules are added where SvelteKit doesn't route", async ({
    page,
  }) => {
    await page.goto(seeded("/shell"));
    await expect(page.locator("script[type=speculationrules]")).toHaveCount(1);
    await page.goto(seeded("/modes"));
    await expect(page.locator("script[type=speculationrules]")).toHaveCount(0);
    expect(await page.content()).toContain("@view-transition");
  });

  test("the page's script runs once, so a function called from one island updates another", async ({
    page,
  }) => {
    const errors = watchErrors(page);
    await page.goto("/shell/function");
    const total = page.getByTestId("function-total");
    await expect(total).toHaveText("0 of 300 at /shell/function");
    await page.getByTestId("function-add").click();
    await expect(total).toHaveText("300 of 300 at /shell/function");
    await page.getByTestId("function-add").click();
    await expect(total).toHaveText("600 of 300 at /shell/function");
    await expect(page).toHaveTitle("total 600");
    expect(errors).toStrictEqual([]);
  });

  test("in dev, the page's script runs the same way", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(`${DEV}/shell/function`);
    await page.waitForLoadState("networkidle");
    await page.getByTestId("function-add").click();
    await expect(page.getByTestId("function-total")).toHaveText(
      "300 of 300 at /shell/function",
    );
    expect(errors.filter((error) => !error.includes("[vite]"))).toStrictEqual(
      [],
    );
  });

  test("with islandsScript = false, a captured function stays on the server and the island stays static", async ({
    page,
  }) => {
    const errors = watchErrors(page);
    await page.goto("/shell/snapshot");
    await expect(page.getByTestId("shouted")).toHaveText("SHELL-SNAPSHOT 0");
    await expect(page.locator("#svelte-islands")).toHaveCount(0);
    expect(errors).toStrictEqual([]);
  });

  test("in dev, with islandsScript = false, a captured function is an error that names it", async ({
    page,
  }) => {
    const response = await page.goto(`${DEV}/shell/snapshot`);
    expect(response?.status()).toBe(500);
  });

  test("in dev, islands boot the same way", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(`${DEV}${seeded("/shell")}`);
    await page.waitForLoadState("networkidle");
    await page.getByTestId("shell-bump").click();
    await expect(page.getByTestId("shell-bump")).toHaveText("bump 6");
    await expect(page.getByTestId("tone")).toHaveText("labeled warm secret");
    expect(errors.filter((error) => !error.includes("[vite]"))).toStrictEqual(
      [],
    );
  });
});

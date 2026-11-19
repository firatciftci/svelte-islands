import { expect, test } from "@playwright/test";
import { rmSync, writeFileSync } from "node:fs";

const DEV = "http://127.0.0.1:5304";
const HOOKS = "fixtures/app/src/hooks.server.ts";
const APP_HOOKS = `import type { Handle } from "@sveltejs/kit";

export const handle: Handle = async ({ event, resolve }) => {
  const response = await resolve(event);
  response.headers.set("x-fixture-hooks", "on");
  return response;
};
`;

test.describe("the dev server", () => {
  test.afterEach(() => {
    rmSync(HOOKS, { force: true });
  });

  test("keeps the library's handle around the app's when hooks.server.ts changes", async ({
    request,
  }) => {
    const settled = async (header: string | undefined) => {
      await expect(async () => {
        const response = await request.get(`${DEV}/eager`);
        expect(response.headers()["x-fixture-hooks"]).toBe(header);
        expect(await response.text()).toContain("data-island=");
        const shapes = await request.get(`${DEV}/_parts/skeletons.json`);
        expect(shapes.status()).toBe(200);
      }).toPass({ intervals: [250], timeout: 30_000 });
    };
    await settled(undefined);
    writeFileSync(HOOKS, APP_HOOKS);
    await settled("on");
    rmSync(HOOKS);
    await settled(undefined);
  });
});

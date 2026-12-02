import { expect, test } from "@playwright/test";

import { skipIfPayloadDatabaseUnreachable } from "./cms-skip-if-no-payload";

test.describe("@cms CMS tenant isolation", () => {
  test("unknown tenant page paths do not leak cross-tenant content", async ({
    page,
  }) => {
    const response = await page.goto("/tenant-content-that-does-not-exist");

    if (response && response.status() >= 500) {
      test.skip(
        true,
        "Payload public CMS route is unavailable in this environment; run with a reachable PAYLOAD_DATABASE_URI to assert tenant isolation.",
      );
    }

    await skipIfPayloadDatabaseUnreachable(page);

    // The missing-page result can stream after the HTTP headers.
    // Published CMS content must never appear below its recovery actions.
    const main = page.getByRole("main");
    await expect(
      main.getByRole("heading", { name: "Page not found", level: 1 }),
    ).toBeVisible();
    await expect(main.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(
      main.getByRole("article", { includeHidden: true }),
    ).toHaveCount(0);
    await expect(
      main.getByRole("link", { name: "Return home" }),
    ).toHaveAttribute("href", "/");
    await expect(
      main.getByRole("link", { name: "Missionary directory" }),
    ).toHaveAttribute("href", "/workers");
  });
});

import { expect, test } from "@playwright/test";
import type { Response } from "@playwright/test";

import {
  requireCmsSetup,
  skipIfPayloadDatabaseUnreachable,
} from "./cms-skip-if-no-payload";

function requireCmsAvailableResponse(response: Response | null) {
  if (response && response.status() >= 500) {
    requireCmsSetup(
      "Payload public CMS route is unavailable in this environment; run with a reachable PAYLOAD_DATABASE_URI to assert the 404 for an unknown address.",
    );
  }
}

test.describe("@cms CMS unknown address", () => {
  test("an unknown address answers 404 and shows no article", async ({
    page,
  }) => {
    const response = await page.goto("/tenant-content-that-does-not-exist");

    requireCmsAvailableResponse(response);

    await skipIfPayloadDatabaseUnreachable(page);

    expect(response?.status()).toBe(404);
    expect(response?.headers()["cache-control"]).toBe("no-store");
    expect(await response?.text()).not.toMatch(/<article\b/);
    await expect(page).toHaveTitle("Not Found | Give Hope");
    await expect(
      page
        .getByRole("main")
        .getByRole("heading", { level: 1, name: "Page not found" }),
    ).toBeVisible();
    await expect(
      page.getByRole("article", { includeHidden: true }),
    ).toHaveCount(0);
  });
});

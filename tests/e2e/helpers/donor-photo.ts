import fs from "node:fs";
import path from "node:path";

import type { Page } from "@playwright/test";
import { z } from "zod";

const portalPayloadSchema = z
  .object({
    portal: z
      .object({
        profile: z.object({}).loose().optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

/** Seed only the photo in the real portal response; no profile write is sent. */
export async function installDonorPhotoFixture(page: Page) {
  const image = fs.readFileSync(
    path.resolve(process.cwd(), "tests", "e2e", "fixtures", "test-image.png"),
  );

  const avatarUrl = `data:image/png;base64,${image.toString("base64")}`;
  await page.route("**/api/donor/portal", async (route) => {
    if (route.request().method() !== "GET") {
      await route.fallback();

      return;
    }

    const response = await route.fetch();

    if (!response.ok()) {
      await route.fulfill({ response });

      return;
    }

    const payload = portalPayloadSchema.parse(await response.json());

    if (!payload.portal?.profile) {
      throw new Error("The donor portal profile is missing.");
    }

    await route.fulfill({
      response,
      json: {
        ...payload,
        portal: {
          ...payload.portal,
          profile: { ...payload.portal.profile, avatarUrl },
        },
      },
    });
  });
}

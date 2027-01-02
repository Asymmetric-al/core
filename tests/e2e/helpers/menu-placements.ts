import { z } from "zod";

import type { APIResponse, Page } from "@playwright/test";

const positions = z
  .object({
    menus: z.array(
      z
        .object({
          id: z.guid(),
          live: z.boolean().nullable(),
          draft: z.boolean().nullable(),
          draftPlaces: z.array(z.json()),
        })
        .loose(),
    ),
  })
  .loose();

export const asksForPlacements = (url: URL) =>
  url.pathname.endsWith("/web-studio/menu-placements");

export async function placementsForUnpublishedPage(response: APIResponse) {
  const body = positions.parse(await response.json());

  for (const menu of body.menus) {
    menu.draft ??= menu.draftPlaces.length > 0;
  }

  return body;
}

export async function answerForUnpublishedPages(page: Page) {
  await page.context().route(asksForPlacements, async (route) => {
    const response = await route.fetch({ maxRetries: 2 });

    await route.fulfill({
      response,
      json: await placementsForUnpublishedPage(response),
    });
  });
}

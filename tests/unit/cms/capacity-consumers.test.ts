import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import type { BudgetName } from "@asym/lib/cms/capacity-profile";
import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";

import { readPictureUses } from "../../../packages/api/src/cms/media/reads";
import { readReleaseStandings } from "../../../packages/api/src/cms/publish/page-publication";
import { createFakeSupabaseClient } from "../../../packages/api/tests/fixtures/fake-supabase-client";

async function withLimit(
  name: BudgetName,
  limit: number,
  check: () => Promise<void>,
) {
  const budget = CAPACITY_PROFILE.budgets[name];
  const original = budget.limit;
  Object.assign(budget, { limit });

  try {
    await check();
  } finally {
    Object.assign(budget, { limit: original });
  }
}

test("the saved form title follows the profile even when its limit differs from the question label", async () => {
  await withLimit("form.titleCharacters", 7, async () => {
    const { formPreview, newPublicForm } =
      await import("@asym/lib/cms/public-form");

    const definition = newPublicForm("general_inquiry");

    expect(
      formPreview.safeParse({ title: "Contact", definition }).success,
    ).toBe(true);
    expect(
      formPreview.safeParse({ title: "Contacts", definition }).success,
    ).toBe(false);
  });
});

test.each([0, Number.POSITIVE_INFINITY, 0.5])(
  "a picture batch size of %s refuses the read before sending any request",
  async (limit) => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json([]));

    await withLimit("picture.lookupRows", limit, async () => {
      await expect(
        readPictureUses(
          createFakeSupabaseClient(fetcher),
          randomUUID(),
          randomUUID(),
          [randomUUID()],
        ),
      ).rejects.toThrow("We couldn’t check these pictures. Try again.");
    });

    expect(fetcher).not.toHaveBeenCalled();
  },
);

test("a broken release batch size leaves every release unchecked without a request", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json([]));
  const releaseIds = [randomUUID(), randomUUID()];

  await withLimit("publish.standingRows", 0, async () => {
    const results = await readReleaseStandings(
      createFakeSupabaseClient(fetcher),
      {
        tenantId: randomUUID(),
        releaseIds,
      },
    );

    expect(releaseIds.map((id) => results.get(id)?.visibility)).toEqual([
      "unchecked",
      "unchecked",
    ]);
  });

  expect(fetcher).not.toHaveBeenCalled();
});

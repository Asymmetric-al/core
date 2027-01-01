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

async function loadWithLimits<Loaded>(
  limits: [BudgetName, number][],
  load: () => Promise<Loaded>,
) {
  vi.resetModules();

  const { CAPACITY_PROFILE: profile } =
    await import("@asym/lib/cms/capacity-profile");

  for (const [name, limit] of limits) {
    Object.assign(profile.budgets[name], { limit });
  }

  return await load();
}

test("the saved form title follows the profile even when its limit differs from the question label", async () => {
  const { formPreview, newPublicForm } = await loadWithLimits(
    [["form.titleCharacters", 7]],
    () => import("@asym/lib/cms/public-form"),
  );

  const definition = newPublicForm("general_inquiry");

  expect(formPreview.safeParse({ title: "Contact", definition }).success).toBe(
    true,
  );
  expect(formPreview.safeParse({ title: "Contacts", definition }).success).toBe(
    false,
  );
});

test("a page address may have as many parts and characters as the profile says, and no more", async () => {
  const { isValidPublicPageAddress } = await loadWithLimits(
    [
      ["page.addressParts", 3],
      ["page.addressPartCharacters", 8],
      ["page.addressCharacters", 12],
    ],
    () => import("../../../apps/admin/src/cms/page-address"),
  );

  expect(
    [
      "/a/b/c",
      "/a/b/c/d",
      "/aaaaaaaa",
      "/aaaaaaaaa",
      "/aaaaaaaa/bbb",
      "/aaaaaaaa/bbbb",
    ].filter(isValidPublicPageAddress),
  ).toEqual(["/a/b/c", "/aaaaaaaa", "/aaaaaaaa/bbb"]);
});

test("the choice of a parent page follows the profile's depth and length, and its reasons name both", async () => {
  const { evaluateParentChoices } = await loadWithLimits(
    [
      ["page.addressParts", 3],
      ["page.addressCharacters", 20],
    ],
    () =>
      import("../../../apps/admin/src/cms-ui/web-studio/pages/shared/page-tree-model"),
  );

  const page = (slug: string, parentPage: string | null = null) => ({
    id: slug,
    title: slug,
    slug,
    family: "standard",
    parentPage,
    updatedAt: "2026-12-01T00:00:00.000Z",
  });

  const reasonsFor = (slug: string, ...below: ReturnType<typeof page>[]) =>
    evaluateParentChoices({
      pages: [
        page("level-1"),
        page("level-2", "level-1"),
        page(slug),
        ...below,
      ],
      subjectId: slug,
      search: "level-",
    }).ineligible.map(({ id, reason }) => [id, reason]);

  expect(reasonsFor("team")).toEqual([]);
  expect(reasonsFor("staff")).toEqual([
    ["level-2", "This would make the web address longer than 20 characters."],
  ]);
  expect(reasonsFor("a", page("b", "a"))).toEqual([
    ["level-2", "This would go deeper than 3 levels."],
  ]);
});

test("the refusal of a menu that is too long names the profile's number of links", async () => {
  const { checkMenu } = await loadWithLimits(
    [["menu.olderPrimaryItems", 7]],
    () => import("@asym/lib/cms/public-menu"),
  );

  const links = Array.from({ length: 8 }, (_, index) => ({
    label: `Page ${index}`,
    href: `https://x.test/${index}`,
  }));

  expect(
    checkMenu("primary", links, 8).problems.map(({ message }) => message),
  ).toEqual(["A menu shows at most 7 links. Remove some."]);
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

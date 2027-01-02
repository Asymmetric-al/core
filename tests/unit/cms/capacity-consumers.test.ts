import {
  CAPACITY_PROFILE,
  budgetLimit,
  requireLimit,
  safeLimit,
  withinBudget,
} from "@asym/lib/cms/capacity-profile";
import type { BudgetName } from "@asym/lib/cms/capacity-profile";
import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";

import { isString } from "../../../apps/admin/lib/value-guards";
import { readPictureUses } from "../../../packages/api/src/cms/media/reads";
import { readReleaseStandings } from "../../../packages/api/src/cms/publish/page-publication";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../packages/api/tests/fixtures/fake-supabase-client";
import { loadWithLimits } from "../../fixtures/cms-capacity";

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

test.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Infinity])(
  "a broken limit of %s admits no work, even at zero",
  async (limit) => {
    await withLimit("folder.moveItems", limit, async () => {
      expect(budgetLimit("folder.moveItems")).toBe(0);
      expect(withinBudget("folder.moveItems", 0)).toEqual({
        ok: false,
        limit,
        value: 0,
      });
    });
  },
);

test("work that cannot run without its limit gets the number of every limit", () => {
  const { budgets } = CAPACITY_PROFILE;

  const names = Object.keys(budgets).filter(
    (name): name is BudgetName => name in budgets,
  );

  expect(names.map((name) => requireLimit(name))).toEqual(
    Object.values(budgets).map(({ limit }) => limit),
  );
});

test.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Infinity])(
  "work that cannot run without its limit stops at a limit of %s and names it",
  async (limit) => {
    await withLimit("purge.batchRows", limit, async () => {
      expect(() => requireLimit("purge.batchRows")).toThrow("purge.batchRows");
    });
  },
);

test.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Infinity])(
  "urgent work keeps its usual limit while the list says %s",
  async (limit) => {
    await withLimit("publish.reasonCharacters", limit, async () => {
      expect(safeLimit("publish.reasonCharacters")).toBe(500);
    });
  },
);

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

test("the website page list stops at the profile limit even partway through a batch", async ({
  onTestFinished,
}) => {
  const { fetchSitePages, fetchSitePageOrders } = await loadWithLimits(
    [
      ["studio.sitePages", 3],
      ["studio.listRows", 2],
    ],
    () =>
      import("../../../apps/admin/src/cms-ui/web-studio/pages/shared/use-site-pages"),
  );

  const fetcher = vi.fn(async (url: string) => {
    const { searchParams } = new URL(url, "https://admin.local");
    const page = Number(searchParams.get("page"));

    const docs = [page * 2 - 1, page * 2].map((id) => ({
      id,
      page: String(id),
      position: id,
    }));

    return Response.json({
      docs,
      hasNextPage: page < 2,
      nextPage: page + 1,
    });
  });

  vi.stubGlobal("fetch", fetcher);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });

  const site = { apiRoute: "/api", siteId: randomUUID() };
  const pages = await fetchSitePages(site);

  expect.soft(pages.map(({ id }) => id)).toEqual(["1", "2", "3"]);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await expect(fetchSitePageOrders(site)).rejects.toThrow(
    "Couldn’t load the page order.",
  );
});

test.each(["studio.listRows", "studio.sitePages"] as const)(
  "a broken %s shows a failed read and never a website without pages",
  async (name) => {
    const { fetchSitePages } = await loadWithLimits(
      [[name, 0]],
      () =>
        import("../../../apps/admin/src/cms-ui/web-studio/pages/shared/use-site-pages"),
    );

    await expect(
      fetchSitePages({ apiRoute: "/api", siteId: randomUUID() }),
    ).rejects.toThrow("Couldn’t load the website’s pages.");
  },
);

test("a full level can be reordered but one page above the website limit is refused", async () => {
  const { createPageOrderEndpoint } = await loadWithLimits(
    [["studio.sitePages", 2]],
    () => import("../../../apps/admin/src/cms/page-order-endpoint"),
  );

  const { BasePayload, createPayloadRequest } =
    await import("../../../apps/admin/node_modules/payload/dist/index.js");

  const payload = new BasePayload();
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;

  const siteId = randomUUID();

  const pages = [randomUUID(), randomUUID(), randomUUID()].map((id) => ({
    id,
    position: null,
  }));

  const find = vi.fn(async () => pages.map(({ id }) => ({ id, site: siteId })));

  const endpoint = createPageOrderEndpoint({
    find,
    writeOrders: async () => ({ ok: true, positions: {} }),
  });

  const user = {
    id: randomUUID(),
    collection: "principal-links",
    tenantId: randomUUID(),
    assignmentId: randomUUID(),
    staffRole: "development",
    isTenantAdmin: false,
    siteId,
  };

  async function order(count: number) {
    const request = await createPayloadRequest({
      payload,
      user,
      req: new Request(
        "https://admin.local/web-studio/api/web-studio/page-order",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ siteId, pages: pages.slice(0, count) }),
        },
      ),
    });

    return await endpoint.handler(request);
  }

  await expect(order(2)).resolves.toMatchObject({ status: 200 });
  await expect(order(3)).resolves.toMatchObject({ status: 400 });
  expect(find).toHaveBeenCalledOnce();
});

test("the FAQ and impact fields show the profile limits for their items", async () => {
  const { createPageLayoutField } = await loadWithLimits(
    [
      ["faq.items", 7],
      ["impactStats.items", 3],
    ],
    () => import("../../../apps/admin/src/cms/collections/page-builders"),
  );

  const layout = createPageLayoutField();

  if (layout.type !== "blocks") {
    throw new Error("Expected page layout blocks");
  }

  const description = (slug: string) => {
    const block = layout.blocks.find(
      (entry) => !isString(entry) && entry.slug === slug,
    );

    if (block === undefined || isString(block)) {
      throw new Error(`Missing ${slug} block`);
    }

    return block.fields.find((field) => field.type === "array")?.admin
      ?.description;
  };

  expect([description("faq"), description("impact-stats")]).toEqual([
    "Add up to 7 questions.",
    "Add up to 3 numbers.",
  ]);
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

test("a file over the upload limit names the allowed size", async () => {
  const { uploadMediaFile } = await loadWithLimits(
    [["picture.uploadBytes", 1024 * 1024]],
    () =>
      import("../../../apps/admin/src/cms-ui/web-studio/media/media-upload"),
  );

  const file = new File([new Uint8Array(1024 * 1024 + 1)], "photo.jpg", {
    type: "image/jpeg",
  });

  await expect(
    uploadMediaFile(file, { alt: "River", credit: null, folder: null }),
  ).resolves.toMatchObject({
    ok: false,
    message: "This image is larger than 1 MB.",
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

test("folder names, tree depth and moves follow the profile", async () => {
  const { validateFolderName, canPlaceFolderUnder } = await loadWithLimits(
    [
      ["folder.depth", 2],
      ["folder.nameCharacters", 4],
      ["folder.moveItems", 2],
    ],
    () => import("../../../apps/admin/src/cms/folders/rules"),
  );

  const { folderCommandSchema } =
    await import("../../../apps/admin/src/cms/folders/service");

  const tree = ["a", "b"].map((id, i) => ({
    id,
    name: id,
    normalizedName: id,
    parentId: i ? "a" : null,
    revision: 1,
  }));

  expect(canPlaceFolderUnder(null, "a", tree).ok).toBe(true);
  expect(canPlaceFolderUnder(null, "b", tree)).toEqual({
    ok: false,
    code: "max_depth",
  });
  expect(validateFolderName("Team").ok).toBe(true);
  expect(validateFolderName("Teams")).toEqual({
    ok: false,
    error: "Use at most 4 characters for a folder name.",
  });

  const move = (count: number) =>
    folderCommandSchema.safeParse({
      action: "moveItems",
      expectedGeneration: randomUUID(),
      siteId: randomUUID(),
      requestKey: randomUUID(),
      targetFolderId: null,
      items: Array.from({ length: count }, () => ({
        pageId: randomUUID(),
        expectedFolderId: null,
      })),
    });

  expect(move(2).success).toBe(true);
  expect(move(3).success).toBe(false);
});

test("folder lookups split at the number of page IDs the service accepts", async ({
  onTestFinished,
}) => {
  const { fetchFoldersState } = await loadWithLimits(
    [["folder.moveItems", 2]],
    () =>
      import("../../../apps/admin/src/cms-ui/web-studio/pages/folders/folder-api"),
  );

  const siteId = randomUUID();
  const batches: (string | null)[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    batches.push(
      new URL(url, "https://admin.local").searchParams.get("pageIds"),
    );

    return Response.json({ siteId, generation: randomUUID() });
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  await expect(
    fetchFoldersState({
      apiRoute: "/api",
      siteId,
      pageIds: ["a", "b", "c"],
    }),
  ).resolves.toMatchObject({ ok: false, code: "stale_state" });
  expect(batches).toEqual(["a,b", "c"]);
});

test("the two link lookups use their own limits for paths and typed links", async () => {
  const { readSitePageLinks, readLinksToPage } = await loadWithLimits(
    [
      ["publish.linkPaths", 2],
      ["menu.typedLinks", 1],
    ],
    () => import("../../../packages/api/src/cms/publish/reads"),
  );

  const scope = {
    tenantId: randomUUID(),
    siteId: randomUUID(),
    pageId: randomUUID(),
  };

  const fetcher = vi.fn<typeof fetch>(async (input) =>
    Response.json(
      postgrestRequestUrl(input).pathname.endsWith("/web_studio_links_to_page")
        ? ["/a"]
        : { unchangedParent: true, links: {} },
    ),
  );

  const client = createFakeSupabaseClient(fetcher);
  await readSitePageLinks(client, { ...scope, paths: ["/a", "/b", "/c"] });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls.map(([, init]) => init?.body)).toEqual([
    expect.stringContaining('"/a","/b"'),
    expect.stringContaining('["/c"]'),
  ]);
  await expect(
    readLinksToPage(client, { ...scope, hrefs: ["/a"] }),
  ).resolves.toEqual(new Set(["/a"]));
  await expect(
    readLinksToPage(client, { ...scope, hrefs: ["/a", "/b"] }),
  ).resolves.toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test("address history and target search stop at their own row limits", async () => {
  const { addressTargets, addressHistory } = await loadWithLimits(
    [
      ["address.targetRows", 1],
      ["address.historyRows", 2],
    ],
    () => import("../../../apps/admin/src/cms/address-contract"),
  );

  const page = { title: "Team", path: "/team", releaseId: randomUUID() };
  const row = { path: "/old", revision: null };
  expect(addressTargets.safeParse({ pages: [page] }).success).toBe(true);
  expect(addressTargets.safeParse({ pages: [page, page] }).success).toBe(false);
  expect(
    addressHistory.safeParse({ rows: [row, row], hidden: 0, more: true })
      .success,
  ).toBe(true);
  expect(
    addressHistory.safeParse({ rows: [row, row, row], hidden: 0, more: false })
      .success,
  ).toBe(false);
});

test("live page lookups keep reading in batches of the configured size", async () => {
  const { readLiveSitePages } = await loadWithLimits(
    [["publish.livePageRows", 2]],
    () => import("../../../apps/admin/src/cms/tenancy/core-session"),
  );

  const rows = ["a", "b", "c"].map((doc_id) => ({
    doc_id,
    path: `/${doc_id}`,
  }));

  const requests: string[] = [];

  const client = createFakeSupabaseClient(async (input) => {
    const params = postgrestRequestUrl(input).searchParams;
    requests.push(params.get("limit") ?? "");

    return Response.json(
      rows.slice(
        Number(params.get("offset")),
        Number(params.get("offset")) + 2,
      ),
    );
  });

  const results = await readLiveSitePages(
    { client, tenantId: randomUUID() },
    randomUUID(),
    "en",
  );

  expect([...results.keys()]).toEqual(["a", "b", "c"]);
  expect(requests).toEqual(["2", "2"]);
});

test("each cache tag segment follows the profile", async () => {
  const { publicSiteGenerationTag } = await loadWithLimits(
    [["public.cacheSegmentCharacters", 3]],
    () => import("../../../packages/api/src/cms/public/cache-tags"),
  );

  expect(publicSiteGenerationTag("site-id", 1234)).toBe(
    "public-cms:site:sit:gen:123",
  );
});

test.each([
  [7, [7]],
  [25, [10, 25]],
  [40, [10, 25, 40]],
])(
  "the collection grid never offers more rows than the list budget of %i",
  async (limit, expected) => {
    const { listPageSizes } = await loadWithLimits(
      [["studio.listRows", limit]],
      () =>
        import("../../../apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/payload-list-grid"),
    );

    expect(listPageSizes()).toEqual(expected);
    expect(listPageSizes(limit + 1)).toEqual(expected);
    expect(listPageSizes(3)).toEqual([3, ...expected]);
  },
);

test("a broken folder batch size cannot start a lookup", async ({
  onTestFinished,
}) => {
  const { fetchFoldersState } = await loadWithLimits(
    [["folder.moveItems", 0]],
    () =>
      import("../../../apps/admin/src/cms-ui/web-studio/pages/folders/folder-api"),
  );

  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  await expect(
    fetchFoldersState({ apiRoute: "/api", pageIds: ["a"] }),
  ).resolves.toMatchObject({ ok: false, code: "unavailable" });
  expect(fetcher).not.toHaveBeenCalled();
});

test.each([
  "history.pruneAbove",
  "history.keepVersions",
  "history.checkpointDays",
  "history.batchRows",
] as const)("a broken %s cannot delete page history", async (name) => {
  const { prunePageHistory } = await loadWithLimits(
    [[name, 0]],
    () => import("../../../apps/admin/src/cms/ports/page-history-port"),
  );

  const scope = {
    tenantId: randomUUID(),
    siteId: randomUUID(),
    pageId: randomUUID(),
  };

  const query = vi.fn(async () => ({ rows: [] }));

  await expect(
    prunePageHistory({ query }, scope, new Set(), randomUUID()),
  ).rejects.toThrow("Page history cleanup");
  expect(query).not.toHaveBeenCalled();
});

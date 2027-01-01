import { randomUUID } from "node:crypto";

import {
  pagePublicationState,
  readLivePageVisibility,
  readPagePublicationHeads,
  readReleaseStandings,
  readWithdrawnPageIds,
} from "@asym/api/cms/publish/page-publication";
import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const WEBSITE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const LIVE = "11111111-1111-4111-8111-111111111111";
const LINK = "22222222-2222-4222-8222-222222222222";
const WITHDRAWN = "33333333-3333-4333-8333-333333333333";
const NEVER = "44444444-4444-4444-8444-444444444444";
const FOREIGN = "55555555-5555-4555-8555-555555555555";
const R_LIVE = "a1111111-1111-4111-8111-111111111111";
const R_LINK = "a2222222-2222-4222-8222-222222222222";
const R_FOREIGN = "a5555555-5555-4555-8555-555555555555";
const V_LIVE = "f1111111-1111-4111-8111-111111111111";

const PUBLISHED_AT = "2026-12-16T10:00:00.500+00:00";
const SAVED_AT = "2026-12-16T10:00:00.000Z";

type StandingRow = {
  release_id: string;
  served: boolean;
  fund_unavailable: boolean;
  giving_list_empty: boolean;
  subject_giving_off: boolean;
};

const stands = (
  release: string,
  row: Partial<Omit<StandingRow, "release_id">> = {},
): StandingRow => ({
  release_id: release,
  served: true,
  fund_unavailable: false,
  giving_list_empty: false,
  subject_giving_off: false,
  ...row,
});

const ALL_SERVED = () =>
  Response.json([stands(R_LIVE), stands(R_LINK), stands(R_FOREIGN)]);

const STANDING_FAILURES: [string, () => Response][] = [
  [
    "the database refuses",
    () => Response.json({ message: "down" }, { status: 500 }),
  ],
  ["the function is not there yet", () => Response.json({}, { status: 404 })],
  ["the answer is not a list", () => Response.json({ served: true })],
  [
    "a row is incomplete",
    () => Response.json([{ release_id: R_LIVE, served: true }]),
  ],
  ["the page is left out", () => Response.json([])],
];

const head = (
  tenant: string,
  doc: string,
  status: string,
  release: string | null,
  cause: string | null = null,
  locale = "en",
  path: string | null = null,
) => ({
  id: doc,
  tenant_id: tenant,
  site_id: WEBSITE,
  doc_kind: "page",
  doc_id: doc,
  locale,
  status,
  path,
  release_id: release,
  withdrawal_cause: cause,
});

function store(
  failures?: Record<string, { message: string }>,
  release?: Record<string, string | null>,
) {
  return strictTableClient<Record<string, string | null>>(
    {
      site_release_heads: [
        head(TENANT, LIVE, "live", R_LIVE, null, "en", "/about"),
        head(TENANT, LINK, "live", R_LINK, null, "en", "/shared"),
        head(TENANT, WITHDRAWN, "withdrawn", null, "worker_restriction"),
        head(TENANT, NEVER, "live", R_LIVE, null, "fr", "/a-propos"),
        head(OTHER, FOREIGN, "live", R_FOREIGN, null, "en", "/foreign"),
      ],
      site_releases: [
        {
          tenant_id: TENANT,
          id: R_LIVE,
          reach: "listed",
          doc_version_id: V_LIVE.toUpperCase(),
          doc_updated_at: SAVED_AT,
          published_at: PUBLISHED_AT,
          ...release,
        },
        {
          tenant_id: TENANT,
          id: R_LINK,
          reach: "link_only",
          doc_version_id: LINK,
          published_at: PUBLISHED_AT,
        },
        {
          tenant_id: OTHER,
          id: R_FOREIGN,
          reach: "listed",
          doc_version_id: LINK,
          published_at: PUBLISHED_AT,
        },
      ],
    },
    failures ? { failures } : {},
  );
}

const askedSchema = z.object({
  p_tenant_id: z.string(),
  p_release_ids: z.array(z.string()),
});

type Asked = z.infer<typeof askedSchema>;

const MAX_ROWS = 1000;

function clientOf(
  tables: ReturnType<typeof store>,
  standing: (asked: Asked) => Response = ALL_SERVED,
) {
  return createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    if (pathname === "/rest/v1/rpc/web_studio_release_standing") {
      return standing(await parsePostgrestJsonBody(init, askedSchema));
    }

    const query = tables.from(pathname.slice("/rest/v1/".length));

    for (const [column, filter] of searchParams) {
      if (["order", "offset", "limit"].includes(column)) {
        continue;
      }

      if (column === "select") {
        query.select(filter);
      } else if (filter.startsWith("eq.")) {
        query.eq(column, filter.slice(3));
      } else if (filter.startsWith("in.(") && filter.endsWith(")")) {
        query.in(column, filter.slice(4, -1).split(","));
      } else {
        throw new Error(`Unexpected filter ${column}=${filter}`);
      }
    }

    const { data, error } = await query;

    if (error) {
      return Response.json(error, { status: 400 });
    }

    if (!Array.isArray(data)) {
      return Response.json(data);
    }

    const from = Number(searchParams.get("offset") ?? 0);
    const asked = Number(searchParams.get("limit") ?? MAX_ROWS);

    if (from > 0 && searchParams.get("order") !== "id.asc") {
      throw new Error("A later page needs the order of a unique key.");
    }

    const rows = data.slice(from, from + Math.min(asked, MAX_ROWS));

    return Response.json(rows, {
      headers: {
        "content-range": `${from}-${from + rows.length}/${data.length}`,
      },
    });
  });
}

function read(
  tables: ReturnType<typeof store>,
  docIds: string[],
  standing?: (asked: Asked) => Response,
) {
  return readPagePublicationHeads(clientOf(tables, standing), {
    tenantId: TENANT,
    docIds,
    locale: "en",
  });
}

async function visibilityOf(row: Partial<Omit<StandingRow, "release_id">>) {
  const result = await read(store(), [LIVE], () =>
    Response.json([stands(R_LIVE, row)]),
  );

  assert(result.ok);
  const live = result.value.get(LIVE);
  assert(live?.status === "live");

  return live.visibility;
}

describe("ISM-03: a page's publication state comes from its Core release head, not Payload _status", () => {
  it("reads each page's head and its release in one organization and locale", async () => {
    const result = await read(store(), [
      LIVE.toUpperCase(),
      LINK,
      WITHDRAWN,
      NEVER,
      FOREIGN,
    ]);

    expect(result.ok).toBe(true);
    assert(result.ok);
    expect(Object.fromEntries(result.value)).toEqual({
      [LIVE]: {
        status: "live",
        reach: "listed",
        path: "/about",
        sourceVersionId: V_LIVE,
        sourceUpdatedAt: SAVED_AT,
        visibility: "shown",
      },
      [LINK]: {
        status: "live",
        reach: "link_only",
        path: "/shared",
        sourceVersionId: LINK,
        sourceUpdatedAt: PUBLISHED_AT,
        visibility: "shown",
      },
      [WITHDRAWN]: {
        status: "withdrawn",
        withdrawalCause: "worker_restriction",
      },
    });
  });

  it.each<Record<string, string | null>>([
    { id: R_FOREIGN },
    { reach: null },
    { reach: "unknown" },
    { doc_version_id: null },
    { doc_updated_at: null, published_at: null },
    { doc_updated_at: "invalid" },
  ])(
    "rejects a successful but incomplete live release read (%j)",
    async (release) => {
      await expect(read(store(undefined, release), [LIVE])).resolves.toEqual({
        ok: false,
      });
    },
  );

  it("reads nothing for no pages, and fails closed when either read fails", async () => {
    const empty = store();
    await expect(read(empty, [])).resolves.toEqual({
      ok: true,
      value: new Map(),
    });
    expect(empty.calls).toEqual([]);

    for (const table of ["site_release_heads", "site_releases"]) {
      await expect(
        read(store({ [table]: { message: "refused" } }), [LIVE]),
      ).resolves.toEqual({ ok: false });
    }
  });

  it("names every state the editor names, the older version when a newer one is saved", () => {
    const live = {
      status: "live",
      reach: "listed",
      sourceVersionId: V_LIVE,
      sourceUpdatedAt: SAVED_AT,
      visibility: "shown",
    } as const;

    const latest = { id: V_LIVE.toUpperCase(), updatedAt: SAVED_AT };
    expect(pagePublicationState(null, latest)).toBe("editors_only");
    expect(pagePublicationState(live, latest)).toBe("public");
    expect(pagePublicationState(live, { ...latest, id: NEVER })).toBe(
      "older_version_public",
    );
    expect(
      pagePublicationState(live, {
        ...latest,
        updatedAt: "2026-12-16T10:00:00.200Z",
      }),
      "saved while the published version was on its way out",
    ).toBe("older_version_public");
    expect(pagePublicationState({ ...live, reach: "link_only" }, latest)).toBe(
      "shared_by_link",
    );
    expect(
      pagePublicationState(
        { ...live, status: "withdrawn", withdrawalCause: "manual" },
        latest,
      ),
    ).toBe("withdrawn");
    expect(
      pagePublicationState(
        { ...live, status: "withdrawn", withdrawalCause: "worker_restriction" },
        latest,
      ),
    ).toBe("withdrawn_automatically");
  });

  it("asks for the visitor's view of a live page with a closed fund link", async () => {
    const client = createFakeSupabaseClient(async (_input, init) => {
      const served =
        new Headers(init?.headers).get("x-asym-live-fund-links") === "1";

      return Response.json([
        stands(R_LIVE, { served, fund_unavailable: true }),
      ]);
    });

    const result = await readReleaseStandings(client, {
      tenantId: TENANT,
      releaseIds: [R_LIVE],
    });

    expect(result.get(R_LIVE)).toMatchObject({
      visibility: "giving_off",
      hasUnavailableFund: true,
    });
  });

  it("says what visitors get of a live page from the one reader (AL-2671 FR-65)", async () => {
    await expect(visibilityOf({})).resolves.toBe("shown");
    await expect(visibilityOf({ fund_unavailable: true })).resolves.toBe(
      "giving_off",
    );
    await expect(visibilityOf({ giving_list_empty: true })).resolves.toBe(
      "giving_off",
    );
    await expect(visibilityOf({ subject_giving_off: true })).resolves.toBe(
      "giving_off",
    );

    for (const fund_unavailable of [true, false]) {
      await expect(
        visibilityOf({ served: false, fund_unavailable }),
      ).resolves.toBe("not_shown");
    }
  });

  it.each(STANDING_FAILURES)(
    "keeps the page's own state and says it is unchecked, never shown, when %s",
    async (_name, standing) => {
      const result = await read(store(), [LIVE, WITHDRAWN], standing);

      assert(result.ok);
      expect(result.value.get(LIVE)).toMatchObject({
        status: "live",
        visibility: "unchecked",
      });
      expect(result.value.get(WITHDRAWN)).toMatchObject({
        status: "withdrawn",
      });
    },
  );

  it("asks for the releases in lists of at most 100 and loses only the list that fails", async () => {
    const ids = Array.from(
      { length: 201 },
      (_, index) =>
        `${(index + 1).toString(16).padStart(8, "0")}-1111-4111-8111-111111111111`,
    );

    const asked: Asked[] = [];

    const standings = await readReleaseStandings(
      clientOf(store(), (args) => {
        asked.push(args);

        return args.p_release_ids.length === 1
          ? Response.json({ message: "down" }, { status: 500 })
          : Response.json(args.p_release_ids.map((id) => stands(id)));
      }),
      { tenantId: TENANT, releaseIds: [...ids, String(ids[0]).toUpperCase()] },
    );

    expect(asked.map((args) => args.p_release_ids.length)).toEqual([
      100, 100, 1,
    ]);
    expect(new Set(asked.map((args) => args.p_tenant_id))).toEqual(
      new Set([TENANT]),
    );
    expect(standings.size).toBe(201);
    expect(standings.get(String(ids[0]))).toEqual({
      visibility: "shown",
      hasUnavailableFund: false,
      hasEmptyGivingList: false,
      isSubjectGivingOff: false,
    });
    expect(standings.get(String(ids[200]))).toEqual({
      visibility: "unchecked",
      hasUnavailableFund: null,
      hasEmptyGivingList: null,
      isSubjectGivingOff: null,
    });
  });

  it("excludes live and withdrawn pages from another website of the same organization", async () => {
    const input = { tenantId: TENANT, siteId: OTHER, locale: "en" };

    await expect(
      readLivePageVisibility(clientOf(store()), input),
    ).resolves.toEqual(new Map());
    await expect(
      readWithdrawnPageIds(clientOf(store()), input),
    ).resolves.toEqual([]);
  });

  it("reads every live page of one organization with what visitors get, and nothing when it cannot read them all", async () => {
    await expect(
      readLivePageVisibility(
        clientOf(store(), () =>
          Response.json([
            stands(R_LIVE, { served: false }),
            stands(R_LINK, { giving_list_empty: true }),
          ]),
        ),
        { tenantId: TENANT, siteId: WEBSITE, locale: "en" },
      ),
    ).resolves.toEqual(
      new Map([
        [LIVE, "not_shown"],
        [LINK, "giving_off"],
      ]),
    );
    await expect(
      readLivePageVisibility(
        clientOf(store({ site_release_heads: { message: "refused" } })),
        { tenantId: TENANT, siteId: WEBSITE, locale: "en" },
      ),
    ).resolves.toBeNull();

    const cut = createFakeSupabaseClient(async () =>
      Response.json([{ doc_id: LIVE, release_id: R_LIVE }], {
        headers: { "content-range": "0-0/2" },
      }),
    );

    await expect(
      readLivePageVisibility(cut, {
        tenantId: TENANT,
        siteId: WEBSITE,
        locale: "en",
      }),
    ).resolves.toBeNull();
  });

  it("AL-2671 FR-168: names every withdrawn page of one organization, and nothing when it cannot read them all", async () => {
    const input = { tenantId: TENANT, siteId: WEBSITE, locale: "en" };

    await expect(
      readWithdrawnPageIds(clientOf(store()), input),
    ).resolves.toEqual([WITHDRAWN]);
    await expect(
      readWithdrawnPageIds(clientOf(store()), { ...input, tenantId: OTHER }),
    ).resolves.toEqual([]);
    await expect(
      readWithdrawnPageIds(
        clientOf(store({ site_release_heads: { message: "refused" } })),
        input,
      ),
    ).resolves.toBeNull();

    const lostHalfway = createFakeSupabaseClient(async (request) =>
      Number(postgrestRequestUrl(request).searchParams.get("offset")) > 0
        ? Response.json({ message: "down" }, { status: 500 })
        : Response.json([{ doc_id: WITHDRAWN }], {
            headers: { "content-range": "0-0/2" },
          }),
    );

    await expect(readWithdrawnPageIds(lostHalfway, input)).resolves.toBeNull();
  });

  it("AL-2671 FR-168: names every withdrawn page of an organization that has more of them than one read returns", async () => {
    const ids = Array.from({ length: 2 * MAX_ROWS + 1 }, () => randomUUID());

    const tables = strictTableClient<Record<string, string | null>>({
      site_release_heads: ids.map((id) => head(TENANT, id, "withdrawn", null)),
    });

    const named = await readWithdrawnPageIds(clientOf(tables), {
      tenantId: TENANT,
      siteId: WEBSITE,
      locale: "en",
    });

    expect(named?.toSorted()).toEqual(ids.toSorted());
  });
});

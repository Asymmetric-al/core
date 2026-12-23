import {
  pagePublicationState,
  readPagePublicationHeads,
} from "@asym/api/cms/publish/page-publication";
import { assert, describe, expect, it } from "vitest";

import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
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

const head = (
  tenant: string,
  doc: string,
  status: string,
  release: string | null,
  cause: string | null = null,
  locale = "en",
) => ({
  tenant_id: tenant,
  doc_kind: "page",
  doc_id: doc,
  locale,
  status,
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
        head(TENANT, LIVE, "live", R_LIVE),
        head(TENANT, LINK, "live", R_LINK),
        head(TENANT, WITHDRAWN, "withdrawn", null, "worker_restriction"),
        head(TENANT, NEVER, "live", R_LIVE, null, "fr"),
        head(OTHER, FOREIGN, "live", R_FOREIGN),
      ],
      site_releases: [
        {
          tenant_id: TENANT,
          id: R_LIVE,
          reach: "listed",
          doc_version_id: V_LIVE.toUpperCase(),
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

function read(tables: ReturnType<typeof store>, docIds: string[]) {
  const client = createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const query = tables.from(pathname.slice("/rest/v1/".length));

    for (const [column, filter] of searchParams) {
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

    return error ? Response.json(error, { status: 400 }) : Response.json(data);
  });

  return readPagePublicationHeads(client, {
    tenantId: TENANT,
    docIds,
    locale: "en",
  });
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
        sourceVersionId: V_LIVE,
        publishedAt: PUBLISHED_AT,
      },
      [LINK]: {
        status: "live",
        reach: "link_only",
        sourceVersionId: LINK,
        publishedAt: PUBLISHED_AT,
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
    { published_at: null },
    { published_at: "invalid" },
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
      publishedAt: PUBLISHED_AT,
    } as const;

    const latest = { id: V_LIVE.toUpperCase(), updatedAt: SAVED_AT };
    expect(pagePublicationState(null, latest)).toBe("editors_only");
    expect(pagePublicationState(live, latest)).toBe("public");
    expect(pagePublicationState(live, { ...latest, id: NEVER })).toBe(
      "older_version_public",
    );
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
});

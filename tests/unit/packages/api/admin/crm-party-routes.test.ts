import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { IncrementalCache } from "next/dist/server/lib/incremental-cache";
import { NextRequest } from "next/server";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { withRequestStore } from "../../../../../packages/api/tests/unit/next-request-store";
import { listParties } from "../../../../../packages/api/src/admin/crm/parties/service";
import { parsePartyQuery } from "../../../../../packages/api/src/admin/crm/parties/query";
import { GET } from "../../../../../apps/admin/app/api/admin/crm/parties/route";
import { GET as facets } from "../../../../../apps/admin/app/api/admin/crm/parties/facets/route";
import { POST as setKind } from "../../../../../apps/admin/app/api/admin/crm/parties/kind/route";
import { administrator } from "./organization-funds-fixture";
import { staffRequests } from "./staff-requests";

const row = {
  tenant_id: administrator.tenantId,
  party_id: "61100000-0000-4000-8000-000000000001",
  donor_id: "61100000-0000-4000-8000-000000000002",
  worker_id: "61100000-0000-4000-8000-000000000003",
  party_kind: "person",
  org_type: null,
  display_name: "River",
  lifecycle_status: "active",
  tags: ["staff"],
  email: "river@example.test",
  phone: "555-0101",
  location: "Example town",
  has_login: false,
  is_worker: true,
  household_party_id: "61100000-0000-4000-8000-000000000004",
  household_name: "Example household",
  member_count: null,
  contact_count: null,
  last_touch_at: "2026-12-10T00:00:00Z",
  created_at: "2025-11-10T00:00:00Z",
};

const mapped = {
  id: row.party_id,
  donorId: row.donor_id,
  workerId: row.worker_id,
  kind: "person",
  orgType: null,
  displayName: "River",
  lifecycleStatus: "active",
  tags: ["staff"],
  email: row.email,
  phone: row.phone,
  location: row.location,
  hasLogin: false,
  isWorker: true,
  householdPartyId: row.household_party_id,
  householdName: row.household_name,
  memberCount: null,
  contactCount: null,
  createdAt: row.created_at,
  lastTouchAt: row.last_touch_at,
  nextTaskSummary: null,
};

const options = {
  kinds: ["org"],
  orgTypes: ["school", null],
  lifecycleStatuses: ["active"],
  tags: ["staff"],
};

const kindRpc = vi.fn<(body: unknown) => Promise<Response> | Response>();

beforeEach(() => {
  kindRpc.mockReset();
});

const staff = staffRequests("party-test", async (url, rpc) => {
  const body: unknown = await rpc.json();

  if (url.pathname === "/rest/v1/rpc/set_crm_party_kind") {
    return await kindRpc(body);
  }

  if (url.pathname === "/rest/v1/rpc/crm_party_facets") {
    assert.deepEqual(body, {
      p_tenant_id: row.tenant_id,
      p_kind: "org",
      p_org_type: null,
    });

    return Response.json(options);
  }

  assert.equal(url.pathname, "/rest/v1/rpc/crm_party_rows");
  assert.deepEqual(body, { p_tenant_id: row.tenant_id, p_term: null });

  return Response.json([row]);
});

function request(query: string) {
  staff.select(administrator);

  return new NextRequest(
    `https://admin.example.test/api/admin/crm/parties${query}`,
    { headers: staff.headers() },
  );
}

describe("party list service", () => {
  it("reads one extra row, maps every field and continues after the last returned party", async () => {
    const queries: URLSearchParams[] = [];

    const client = createFakeSupabaseClient(async (input) => {
      queries.push(postgrestRequestUrl(input).searchParams);

      return Response.json([
        row,
        { ...row, party_id: row.donor_id, display_name: "Willow" },
      ]);
    });

    const params = parsePartyQuery(new URLSearchParams("limit=1&scope=people"));
    const result = await listParties(client, row.tenant_id, params);
    expect(queries[0]?.get("limit")).toBe("2");
    expect(queries[0]?.get("order")).toBe("display_name.asc,party_id.asc");
    expect(result).toMatchObject({
      limit: 1,
      rows: [mapped],
      hasMore: true,
    });
    expect(
      JSON.parse(Buffer.from(result.nextCursor ?? "", "base64url").toString()),
    ).toEqual({
      id: row.party_id,
      scope: "people",
      field: "name",
      direction: "asc",
      value: "River",
    });
  });

  it.each([
    ["kind", "party_kind.desc.nullslast"],
    ["createdAt", "created_at.desc"],
    ["lastTouchAt", "last_touch_at.desc"],
    ["lifecycleStatus", "lifecycle_status.desc"],
  ])(
    "only adds nulls last for the nullable sort in %s",
    async (sort, order) => {
      const queries: URLSearchParams[] = [];

      const client = createFakeSupabaseClient(async (input) => {
        queries.push(postgrestRequestUrl(input).searchParams);

        return Response.json([]);
      });

      const params = parsePartyQuery(
        new URLSearchParams({ sort, dir: "desc" }),
      );

      await listParties(client, row.tenant_id, params);
      expect(queries[0]?.get("order")).toBe(`${order},party_id.desc`);
    },
  );

  it("asks for the donor timestamp join only when ordering or filtering by it", async () => {
    const calls: unknown[] = [];

    const client = createFakeSupabaseClient(async (input, init) => {
      calls.push(await new Request(input, init).json());

      return Response.json([]);
    });

    for (const params of [
      new URLSearchParams({ sort: "lastTouchAt" }),
      new URLSearchParams({
        filter: JSON.stringify({
          or: [
            {
              and: [
                { field: "lastTouchAt", op: "after", value: row.created_at },
              ],
            },
          ],
        }),
      }),
      new URLSearchParams({ sort: "createdAt" }),
    ]) {
      await listParties(client, row.tenant_id, parsePartyQuery(params));
    }

    const base = { p_tenant_id: row.tenant_id, p_term: null };
    expect(calls).toEqual([
      { ...base, p_join_touch: true },
      { ...base, p_join_touch: true },
      base,
    ]);
  });

  it("refuses the entire page even when only the extra row is foreign", async () => {
    const client = createFakeSupabaseClient(async () =>
      Response.json([row, { ...row, tenant_id: "other" }]),
    );

    await expect(
      listParties(
        client,
        row.tenant_id,
        parsePartyQuery(new URLSearchParams("limit=1")),
      ),
    ).rejects.toThrow("Unexpected CRM party scope.");
  });
});

describe("staff party endpoints", () => {
  it("returns the entire public row and typed facet choices", async () => {
    const page = await GET(request("?limit=120"));
    expect(page.status).toBe(200);
    await expect(page.json()).resolves.toEqual({
      rows: [mapped],
      hasMore: false,
      limit: 100,
      nextCursor: null,
    });
    const choices = await facets(request("/facets?scope=organizations"));
    expect(choices.status).toBe(200);
    await expect(choices.json()).resolves.toEqual(options);
  });

  it.each([
    "p_join_touch=true",
    "filters=x",
    "direction=desc",
    "extra=x",
    "limit=2&limit=2",
    "q=x&q=y",
    "limit=abc",
    "limit=0",
    "limit=-5",
    "limit=1.5",
    "limit=",
  ])("rejects invalid list query %s", async (query) => {
    expect((await GET(request(`?${query}`))).status).toBe(400);
  });

  it.each([
    "limit=1",
    "scope=organizations&scope=organizations",
    "q=name",
    "sort=name",
  ])("rejects invalid facet query %s", async (query) => {
    expect((await facets(request(`/facets?${query}`))).status).toBe(400);
  });
});

const prerenderManifest = {
  version: 4 as const,
  routes: {},
  dynamicRoutes: {},
  notFoundRoutes: [],
  preview: {
    previewModeId: "unit",
    previewModeSigningKey: "unit",
    previewModeEncryptionKey: "unit",
  },
};

function runKind(req: NextRequest) {
  return withRequestStore(req, async () => {
    const work = workAsyncStorage.getStore();
    assert.isDefined(work);

    const incrementalCache = new IncrementalCache({
      dev: false,
      flushToDisk: false,
      requestHeaders: {},
      previewProps: prerenderManifest.preview,
      prerenderManifest,
    });

    const tags: NonNullable<typeof work.pendingRevalidatedTags> = [];

    const response = await workAsyncStorage.run(
      { ...work, incrementalCache, pendingRevalidatedTags: tags },
      async () => await setKind(req),
    );

    return { response, tags: tags.map(({ tag }) => tag) };
  });
}

describe("staff party kind route", () => {
  it("refuses callers without admin.crm.manage before reading the body", async () => {
    for (const role of ["donor", "missionary"] as const) {
      staff.select({
        ...administrator,
        role,
        staffRole: null,
        isTenantAdmin: false,
      });

      const malformed = new NextRequest(
        "https://admin.example.test/api/admin/crm/parties/kind",
        {
          method: "POST",
          headers: {
            ...staff.headers(),
            "content-type": "application/json",
          },
          body: "{not-json",
        },
      );

      const response = await setKind(malformed);
      expect(response.status).toBe(403);
      expect(kindRpc).not.toHaveBeenCalled();
    }
  });

  it("revalidates admin CRM cache tags only when at least one record changed", async () => {
    const id = row.party_id;
    staff.select(administrator);

    const post = () =>
      new NextRequest("https://admin.example.test/api/admin/crm/parties/kind", {
        method: "POST",
        headers: {
          ...staff.headers(),
          "content-type": "application/json",
        },
        body: JSON.stringify({ partyIds: [id], kind: "person" }),
      });

    kindRpc.mockResolvedValueOnce(
      Response.json({
        outcome: "done",
        records: [{ partyId: id, outcome: "unchanged" }],
      }),
    );

    const unchanged = await runKind(post());
    expect(unchanged.response.status).toBe(200);
    expect(unchanged.tags).toEqual([]);

    kindRpc.mockResolvedValueOnce(
      Response.json({
        outcome: "done",
        records: [{ partyId: id, outcome: "refused", code: "record_closed" }],
      }),
    );

    const refused = await runKind(post());
    expect(refused.response.status).toBe(200);
    expect(refused.tags).toEqual([]);

    kindRpc.mockResolvedValueOnce(
      Response.json({
        outcome: "done",
        records: [{ partyId: id, outcome: "changed" }],
      }),
    );

    const changed = await runKind(post());
    expect(changed.response.status).toBe(200);
    expect(changed.tags).toEqual(
      expect.arrayContaining([
        "admin:crm",
        `admin:crm:tenant:${administrator.tenantId}`,
        "admin:crm:records",
      ]),
    );
  });

  it("answers 401 when the database reports an ended staff session", async () => {
    staff.select(administrator);
    kindRpc.mockResolvedValueOnce(
      Response.json(
        {
          code: "42501",
          hint: "SESSION_EXPIRED",
          message: "permission denied",
        },
        { status: 400 },
      ),
    );

    const response = await setKind(
      new NextRequest("https://admin.example.test/api/admin/crm/parties/kind", {
        method: "POST",
        headers: {
          ...staff.headers(),
          "content-type": "application/json",
        },
        body: JSON.stringify({ partyIds: [row.party_id], kind: "person" }),
      }),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      code: "SESSION_EXPIRED",
      error: "Sign in again.",
    });
  });
});

import { NextRequest } from "next/server";
import { beforeEach, expect, test } from "vitest";
import { GET } from "../../../../../apps/admin/app/api/admin/crm/search/route";
import { administrator } from "./organization-funds-fixture";
import { staffRequests } from "./staff-requests";

const first = "60000000-0000-4000-8000-000000000001";
const second = "60000000-0000-4000-8000-000000000002";
const third = "60000000-0000-4000-8000-000000000003";
const hidden = "60000000-0000-4000-8000-000000000004";
const literal = "Smith, Jr. (Bob) 100%_";

const rows = [
  {
    party_id: first,
    lifecycle_status: "active",
    is_recent: false,
    display_name: literal,
    party_kind: "person",
    org_type: null,
    donor_id: second,
    matched_by: "name",
  },
  {
    party_id: second,
    lifecycle_status: "archived",
    is_recent: false,
    display_name: "North",
    party_kind: "org",
    org_type: "church",
    donor_id: null,
    matched_by: "name",
  },
  {
    party_id: third,
    lifecycle_status: "inactive",
    is_recent: false,
    display_name: "Family",
    party_kind: "person",
    org_type: null,
    donor_id: third,
    matched_by: "email",
  },
];

const calls: { url: URL; body: unknown }[] = [];

const auth = staffRequests("search-fixture", async (url, request) => {
  calls.push({ url, body: await request.json() });

  return Response.json(
    rows.map((row) => ({
      ...row,
      worker_id: third,
      email: "hidden@example.test",
      snippet: "secret",
      giving: 45,
      notes: "care",
    })),
  );
});

beforeEach(() => {
  auth.select({
    ...administrator,
    staffRole: "development",
    isTenantAdmin: false,
  });
  calls.length = 0;
});

function get(params: string) {
  return GET(
    new NextRequest(`http://localhost/api/admin/crm/search?${params}`, {
      headers: auth.headers(),
    }),
  );
}

test.each([
  "",
  "q=a",
  "q=%20x%20",
  "q=😀",
  "q=ab&q=cd",
  "q=a%00b",
  `q=x&recent=${first}`,
  `q=ab&recent=${first}&recent=${second}`,
  "q=ab&recent=bad",
  "q=ab&recent=",
  "q=ab&extra=bad",
  `q=ab&recent=${Array.from({ length: 21 }, () => first).join(",")}`,
  "recent=bad",
  `recent=${Array.from({ length: 21 }, () => first).join(",")}`,
  `q=${"x".repeat(201)}`,
  `q=${"x".repeat(101)}`,
  `q=${"𐐀".repeat(99)}ab`,
])("rejects %s before the lookup", async (params) => {
  await expect(get(params)).resolves.toMatchObject({ status: 400 });
  expect(calls).toEqual([]);
});

test("counts Unicode code points after trimming a term", async () => {
  const term = "𐐀".repeat(100);
  const params = new URLSearchParams({ q: `\uFEFF ${term}\t` });
  await expect(get(params.toString())).resolves.toMatchObject({ status: 200 });
  expect(calls).toMatchObject([{ body: { p_term: term } }]);
});

test("binds caller scope and groups ranked parties without returning snippets, matched values or extras", async () => {
  const response = await get(new URLSearchParams({ q: literal }).toString());
  expect(response.status).toBe(200);
  expect(calls).toMatchObject([
    {
      body: {
        p_tenant_id: administrator.tenantId,
        p_term: literal,
        p_limit: 20,
      },
    },
  ]);
  expect(calls[0]?.url.pathname).toBe("/rest/v1/rpc/search_crm_records");
  await expect(response.json()).resolves.toEqual({
    groups: [
      {
        kind: "people",
        records: [
          {
            id: first,
            lifecycleStatus: "active",
            isRecent: false,
            displayName: literal,
            donorId: second,
            matchedBy: "name",
          },
          {
            id: third,
            lifecycleStatus: "inactive",
            isRecent: false,
            displayName: "Family",
            donorId: third,
            matchedBy: "email",
          },
        ],
      },
      {
        kind: "churches",
        records: [
          {
            id: second,
            lifecycleStatus: "archived",
            isRecent: false,
            displayName: "North",
            donorId: null,
            matchedBy: "name",
          },
        ],
      },
    ],
  });
});

test("sends up to twenty ordered, distinct recent IDs to the ranked lookup with the term", async () => {
  const response = await get(`q=ab&recent=${second},${first},${second}`);
  expect(response.status).toBe(200);
  expect(calls).toMatchObject([
    { body: { p_term: "ab", p_recent_ids: [second, first], p_limit: 20 } },
  ]);
  expect(calls[0]?.url.pathname).toBe("/rest/v1/rpc/search_crm_records");
});

test("hydrates only requested recent IDs still returned by the list in the caller's order", async () => {
  const response = await get(`recent=${[second, hidden, first].join(",")}`);
  expect(calls[0]?.body).toEqual({ p_tenant_id: administrator.tenantId });
  expect(calls[0]?.url.pathname).toBe("/rest/v1/rpc/crm_party_rows");
  expect(calls[0]?.url.searchParams.get("party_id")).toBe(
    `in.(${second},${hidden},${first})`,
  );
  expect(calls[0]?.url.searchParams.get("lifecycle_status")).toBe("neq.merged");
  expect(calls[0]?.url.searchParams.get("select")).toBe(
    "party_id,display_name,party_kind,org_type,donor_id,lifecycle_status",
  );
  await expect(response.json()).resolves.toEqual({
    groups: [
      {
        kind: "churches",
        records: [
          {
            id: second,
            lifecycleStatus: "archived",
            isRecent: true,
            displayName: "North",
            donorId: null,
            matchedBy: "recent",
          },
        ],
      },
      {
        kind: "people",
        records: [
          {
            id: first,
            lifecycleStatus: "active",
            isRecent: true,
            displayName: literal,
            donorId: second,
            matchedBy: "recent",
          },
        ],
      },
    ],
  });
});

test("refuses unauthenticated and non-staff searches and recents before reading records", async () => {
  for (const params of [
    "q=John",
    `recent=${first}`,
    `q=John&recent=${first}`,
  ]) {
    auth.select(null);
    await expect(get(params)).resolves.toMatchObject({ status: 401 });
    auth.select({
      ...administrator,
      role: "donor",
      staffRole: null,
      isTenantAdmin: false,
    });
    await expect(get(params)).resolves.toMatchObject({ status: 403 });
  }

  expect(calls).toEqual([]);
});

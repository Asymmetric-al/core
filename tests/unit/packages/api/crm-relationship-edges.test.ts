import { describe, expect, it } from "vitest";
import { jsonObjectSchema } from "../../../../packages/database/types/json";
import type { JsonObject } from "../../../../packages/database/types/json";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  edgeCursor,
  parseEdgeQuery,
} from "../../../../packages/api/src/admin/crm/relationship-edges/query";
import { listPartyEdges } from "../../../../packages/api/src/admin/crm/relationship-edges/service";
import { ApiHttpError } from "../../../../packages/api/src/shared/api-http-error";

const tenantId = "10000000-0000-4000-8000-000000000001";
const giver = "10000000-0000-4000-8000-000000000002";
const worker = "10000000-0000-4000-8000-000000000003";
const other = "10000000-0000-4000-8000-000000000004";

const stored = {
  tenant_id: tenantId,
  from_party_id: giver,
  to_party_id: worker,
  type_key: "reports_to",
  type_label: "Reports to",
  relationship_role: "field_leader",
  started_at: "2026-12-28T23:59:59.123456+00:00",
  ended_at: null,
  provenance: "stored",
  policy_id: null,
  edge_key: `stored:${other}`,
  inverse_label: "Leads",
  is_primary: false,
  from_name: "A",
  to_name: "Name withheld",
  from_kind: "person",
  to_kind: "person",
  from_org_type: null,
  to_org_type: null,
};

const support = {
  ...stored,
  edge_key: `supports:${giver}:${worker}`,
  type_key: "supports",
  type_label: "Supports",
  inverse_label: "Supported by",
  relationship_role: null,
  started_at: null,
  provenance: "derived_supports",
  policy_id: "supports_policy_v1",
};

const parse = (q: string) => parseEdgeQuery(new URLSearchParams(q));

const call = async (q: string, rows: unknown[], canReadGiving = true) => {
  const calls: JsonObject[] = [];

  const sessionClient = createFakeSupabaseClient(async (input, init) => {
    expect(postgrestRequestUrl(input).pathname).toBe(
      "/rest/v1/rpc/crm_relationship_list",
    );
    calls.push(await parsePostgrestJsonBody(init, jsonObjectSchema));

    return Response.json(rows);
  });

  const result = await listPartyEdges({
    tenantId,
    ...parse(q),
    sessionClient,
    canReadGiving,
  });

  expect(calls).toHaveLength(1);

  return { ...result, request: calls[0] };
};

describe("relationship edges", () => {
  it("reads one lookahead, reuses only the last visible key and preserves microseconds", async () => {
    const q = `party=${giver}&q=A&type=reports_to,supports&state=all&limit=1`;
    const page = await call(q, [stored, support]);
    expect(page.rows).toEqual([stored]);
    expect(page.supportsIncluded).toBe(true);
    expect(page.request).toMatchObject({
      p_tenant_id: tenantId,
      p_party_id: giver,
      p_term: "A",
      p_type_keys: ["reports_to", "supports"],
      p_state: "all",
      p_sort: "startedAt",
      p_descending: false,
      p_limit: 1,
    });

    const cursor = Buffer.from(page.nextCursor ?? "", "base64url").toString(
      "utf-8",
    );

    expect(JSON.parse(cursor)).toMatchObject({
      id: stored.edge_key,
      field: "startedAt",
      direction: "asc",
      value: stored.started_at,
    });
    expect(cursor).not.toContain(support.edge_key);
    const last = await call(`${q}&after=${page.nextCursor}`, [support]);
    expect(last.request).toMatchObject({
      p_after_key: stored.edge_key,
      p_after_value: stored.started_at,
    });
    expect(last.nextCursor).toBeNull();
  });

  it("returns a null time or the visible label in the cursor and rejects a mismatched query", async () => {
    const q = `party=${giver}&limit=1&dir=desc`;

    for (const sort of ["type", "startedAt"]) {
      const query = `${q}&sort=${sort}`;

      const { nextCursor } = await call(query, [
        support,
        {
          ...support,
          to_party_id: other,
          edge_key: `supports:${giver}:${other}`,
        },
      ]);

      const next = await call(`${query}&after=${nextCursor}`, []);
      expect(next.request).toMatchObject({
        p_after_key: support.edge_key,
        p_after_value: sort === "type" ? "Supports" : null,
        p_descending: true,
      });

      for (const invalid of [
        query.replace(giver, other),
        query.replace("desc", "asc"),
        query.replace(sort, sort === "type" ? "startedAt" : "type"),
        `${query}&state=ended`,
        `${query}&type=family`,
        `${query}&q=changed`,
      ]) {
        await expect(
          call(`${invalid}&after=${nextCursor}`, []),
        ).rejects.toMatchObject({ status: 400 });
      }
    }
  });

  it("caps positive limits, allows 100 characters and rejects another tenant's cursor", async () => {
    expect(parse("limit=101").limit).toBe(100);
    expect(parse("limit=005").limit).toBe(5);
    expect(parse(`q=${"a".repeat(100)}`).term).toHaveLength(100);
    const { nextCursor } = await call("limit=1", [stored, stored]);
    expect(() => edgeCursor(other, parse(`after=${nextCursor}`))).toThrow(
      ApiHttpError,
    );
  });

  it.each(["\0", "\uDC00"])(
    "rejects invalid text inside a cursor %j",
    (bad) => {
      const make = edgeCursor(tenantId, parse("sort=type"));

      for (const row of [
        { ...stored, edge_key: bad },
        { ...stored, type_label: bad },
      ]) {
        expect(() => parse(`sort=type&after=${make(row)}`)).toThrow(
          ApiHttpError,
        );
      }
    },
  );

  it.each([
    ["42501", 403, "CRM staff access required."],
    ["22023", 400, "Invalid relationship options."],
    ["55000", 500, "Failed to load relationships."],
    ["P0001", 500, "Failed to load relationships."],
  ] as const)(
    "hides %s details in the accessor",
    async (code, status, message) => {
      const sessionClient = createFakeSupabaseClient(async () =>
        Response.json(
          { code, message: "database detail", hint: "private hint" },
          { status: 400 },
        ),
      );

      await expect(
        listPartyEdges({
          tenantId,
          ...parse(""),
          sessionClient,
          canReadGiving: true,
        }),
      ).rejects.toMatchObject({ status, message });
    },
  );

  it("omits giving for organization lists and callers without giving access", async () => {
    expect((await call("", [stored])).supportsIncluded).toBe(false);
    expect(
      (await call(`party=${giver}`, [stored], false)).supportsIncluded,
    ).toBe(false);
    await expect(call("", [support])).rejects.toMatchObject({ status: 500 });
    await expect(
      call(`party=${giver}`, [support], false),
    ).rejects.toMatchObject({ status: 500 });
  });

  it("fails closed on unrelated parties, foreign tenants and broken provenance, including the extra row", async () => {
    for (const invalid of [
      { ...stored, tenant_id: other },
      { ...stored, from_party_id: other },
      { ...support, policy_id: null },
      { ...stored, provenance: "other" },
      { ...stored, amount: 200 },
    ]) {
      await expect(
        call(`party=${giver}&limit=1`, [stored, invalid]),
      ).rejects.toMatchObject({ status: 500 });
    }
  });

  it.each([
    "party=bad",
    "state=foo",
    "sort=gift",
    "dir=false",
    "after=%%",
    "limit=1e2",
    "limit=+1",
    "limit=",
    "type=",
    "type=,,",
    "q=a%00b",
    "q=\uD800",
    `q=${"x".repeat(101)}`,
    "q=x&q=y",
    "type=family&type=supports",
    "unknown=x",
    "limit=0",
    "limit=4.7",
    "type=Foo",
  ])("refuses %s", (q) => {
    expect(() => parse(q)).toThrow(ApiHttpError);
  });
});

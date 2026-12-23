import { NextRequest } from "next/server";
import { assert, beforeEach, describe, expect, it } from "vitest";
import { isRecord } from "../../../packages/api/src/shared/json-coerce";
import { GET } from "../../../packages/api/src/donations";
import {
  callerHeaders,
  offlineCaller,
  tenantId as T,
} from "../../../packages/api/tests/unit/offline-supabase";
import {
  expectedFieldPolicyRows,
  loadManifest,
} from "../../../scripts/verify/field-policy-census.mjs";
import { jsonObjectSchema } from "../../../packages/database/types/json";
import type { JsonObject } from "../../../packages/database/types/json";

const POLICY_ROWS = expectedFieldPolicyRows(loadManifest());

const donations: JsonObject[] = [];
const requests: URL[] = [];
const rpcBodies: JsonObject[] = [];
let hasDonor = false;
let refusal: { status: number; body: JsonObject } | null = null;

const date = "2026-10-24T00:00:00.000Z";

const profile = (id: string, role: string) => ({
  id,
  tenant_id: T,
  user_id: id,
  role,
  first_name: "Ada",
  last_name: "Example",
  email: `${id}@example.invalid`,
  avatar_url: null,
  created_at: date,
  updated_at: date,
});

const missionary = {
  id: "missionary-1",
  tenant_id: T,
  profile: profile("profile-m", "missionary"),
  created_at: date,
  updated_at: date,
};

const donation = (id: string, donor: typeof profiled) => ({
  id,
  tenant_id: T,
  donor_id: donor.id,
  missionary_id: missionary.id,
  amount: 2500,
  refund_amount: 0,
  currency: "usd",
  status: "completed",
  created_at: date,
  donor,
  missionary,
});

const profiled = { id: "donor-1", profile: profile("profile-d", "donor") };

const rest = (method: "GET") =>
  new NextRequest("http://localhost/api/donations", {
    method,
    headers: callerHeaders("donor"),
  });

beforeEach(() => {
  donations.length = 0;
  requests.length = 0;
  rpcBodies.length = 0;
  hasDonor = false;
  refusal = null;

  offlineCaller(
    async (url, request) => {
      requests.push(url);

      if (url.pathname === "/rest/v1/rpc/donor_own_donations") {
        assert.equal(request.method, "POST");
        rpcBodies.push(jsonObjectSchema.parse(await request.json()));

        if (refusal) {
          return Response.json(refusal.body, { status: refusal.status });
        }

        return Response.json(hasDonor ? donations : []);
      }

      assert.equal(url.pathname, "/rest/v1/field_policies");
      assert.equal(request.method, "GET");

      const recordType = url.searchParams
        .get("record_type")
        ?.replace(/^eq\./, "");

      assert.include(["donations", "missionaries"], recordType);
      assert.equal(url.searchParams.get("surface"), "eq.donor");

      return Response.json(
        POLICY_ROWS.filter(
          (row: { record_type: string; surface: string }) =>
            row.record_type === recordType && row.surface === "donor",
        ),
      );
    },
    { role: "donor" },
  );
});

describe("#2269 REST /api/donations (U)", () => {
  it("GET returns the nested donor shape via caller-token donor_own_donations and projects donations.status through field_policies (C7; A10)", async () => {
    hasDonor = true;
    donations.push(donation("g1", profiled));
    const res = await GET(rest("GET"));
    expect(res.status).toBe(200);

    const body: unknown = await res.json();

    const worker = {
      id: missionary.id,
      tenant_id: T,
      bio: null,
      profile: { id: missionary.profile.id, avatar_url: null },
    };

    expect(body).toEqual({
      donations: [
        expect.objectContaining({
          id: "g1",
          tenant_id: T,
          donor_id: profiled.id,
          missionary_id: missionary.id,
          amount: 2500,
          currency: "usd",
          donor: profiled,
        }),
      ],
    });

    if (!isRecord(body) || !Array.isArray(body.donations)) {
      throw new TypeError("Expected donations");
    }

    const first: unknown = body.donations[0];

    if (!isRecord(first)) {
      throw new TypeError("Expected a donation");
    }

    expect(first.missionary).toEqual(expect.objectContaining(worker));
    expect("status" in first).toBe(false);
    expect(
      requests.some((u) => u.pathname.endsWith("/rpc/donor_own_donations")),
    ).toBe(true);
  });

  it("GET preserves limit=0, caps limit at SQL INT max, and rejects out-of-range offset with 400 (B2)", async () => {
    hasDonor = true;

    const zeroRes = await GET(
      new NextRequest("http://localhost/api/donations?limit=0&offset=0", {
        method: "GET",
        headers: callerHeaders("donor"),
      }),
    );

    expect(zeroRes.status).toBe(200);
    expect(rpcBodies.at(-1)).toEqual({ p_limit: 0, p_offset: 0 });

    const cappedRes = await GET(
      new NextRequest(
        "http://localhost/api/donations?limit=999999999999&offset=5",
        { method: "GET", headers: callerHeaders("donor") },
      ),
    );

    expect(cappedRes.status).toBe(200);
    expect(rpcBodies.at(-1)).toEqual({
      p_limit: 2_147_483_647,
      p_offset: 5,
    });

    for (const badOffset of ["-1", "2147483648", "abc"]) {
      const badRes = await GET(
        new NextRequest(
          `http://localhost/api/donations?limit=10&offset=${badOffset}`,
          { method: "GET", headers: callerHeaders("donor") },
        ),
      );

      expect(badRes.status, `offset=${badOffset}`).toBe(400);
    }
  });

  it("GET returns { donations: [] } when the profile has no donor row", async () => {
    const res = await GET(rest("GET"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ donations: [] });
  });

  it.each([
    { name: "a gift whose amount is text", change: { amount: "2500" } },
    {
      name: "a gift without its refunded amount",
      change: { refund_amount: undefined },
    },
    { name: "a gift without its currency", change: { currency: null } },
    {
      name: "a gift that belongs to another organization",
      change: { tenant_id: "tenant-b" },
    },
  ])(
    "GET answers 500 and returns no gift when the database answers $name",
    async ({ change }) => {
      hasDonor = true;
      donations.push(donation("g1", profiled), {
        ...donation("g2", profiled),
        ...change,
      });

      const res = await GET(rest("GET"));

      const body: unknown = await res.json();

      expect(res.status).toBe(500);
      expect(body).toMatchObject({ error: "Failed to load donations" });
      expect(body).not.toHaveProperty("donations");
    },
  );

  it.each([
    {
      name: "403 when the database denies the read",
      failure: {
        status: 403,
        body: {
          code: "42501",
          details: null,
          hint: null,
          message: "active donor assignment required",
        },
      },
      status: 403,
      error: "Forbidden",
    },
    {
      name: "500 when the database fails the read",
      failure: {
        status: 400,
        body: {
          code: "PGRST200",
          details: "Searched for a foreign key relationship",
          hint: null,
          message: "Could not find a relationship in the schema cache",
        },
      },
      status: 500,
      error: "Failed to load donations",
    },
  ])(
    "GET answers $name, without the database's message",
    async ({ failure, status, error }) => {
      refusal = failure;

      const res = await GET(rest("GET"));

      const body = await res.text();

      const requestId: unknown = expect.any(String);

      expect(res.status).toBe(status);
      expect(JSON.parse(body)).toEqual({ error, requestId });
      expect(
        JSON.stringify([res.statusText, ...res.headers, body]),
      ).not.toContain(failure.body.message);
      expect(rpcBodies).toHaveLength(1);
    },
  );
});

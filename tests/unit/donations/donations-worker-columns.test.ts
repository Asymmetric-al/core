import { NextRequest } from "next/server";
import { assert, describe, expect, it } from "vitest";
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

const POLICY_ROWS = expectedFieldPolicyRows(loadManifest());

const RPC_WORKER = {
  id: "missionary-1",
  tenant_id: T,
  worker_public_profile: {
    story: "Approved biography",
    tagline: null,
    photo_url: "/api/media/608d64c0-6203-4d4f-8e51-3e26c6410603",
  },
  funding_goal: 100,
  current_funding: 50,
  created_at: "2026-10-24T00:00:00.000Z",
  updated_at: "2026-10-24T00:00:00.000Z",
  worker_public_name: "Cedar",
  profile: { id: "profile-m" },
};

const PRIVATE_WORKER = {
  mission_field: "Field",
  phone: "+15555550100",
  birth_date: "1980-01-01",
  location: "Precise place",
  region: "Region",
  timezone: "UTC",
  social_links: {},
  health_status: "watch",
  health_signals: {},
  last_check_in: null,
  manual_attention: false,
  party_id: "party-m",
  profile_id: "profile-m",
  legal_entity_id: "entity-a",
  import_batch_id: null,
  tagline: "Tagline",
};

const PUBLIC_WORKER_KEYS = [
  "bio",
  "created_at",
  "current_funding",
  "funding_goal",
  "id",
  "profile",
  "tenant_id",
  "updated_at",
  "worker_public_name",
];

const donorRequest = (method: "GET") =>
  new NextRequest("http://localhost/api/donations", {
    method,
    headers: callerHeaders("donor"),
  });

function donationFixture(missionary: typeof RPC_WORKER) {
  return {
    id: "gift-1",
    tenant_id: T,
    donor_id: "donor-1",
    missionary_id: "missionary-1",
    fund_id: null,
    amount: 2500,
    refund_amount: 0,
    currency: "usd",
    status: "completed",
    donor: { id: "donor-1", profile: { id: "profile-d" } },
    missionary,
  };
}

async function listedWorker(workerRow = RPC_WORKER) {
  offlineCaller(
    (url, request) => {
      if (url.pathname === "/rest/v1/rpc/donor_own_donations") {
        assert.equal(request.method, "POST");

        return Response.json([donationFixture(workerRow)]);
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
  const response = await GET(donorRequest("GET"));

  const body: unknown = await response.json();

  expect(response.status, JSON.stringify(body)).toBe(200);

  if (!isRecord(body) || !Array.isArray(body.donations)) {
    throw new TypeError("Expected donations");
  }

  const donation1: unknown = body.donations[0];
  assert.isDefined(donation1);
  assert.isNotNull(donation1);

  if (!isRecord(donation1) || !isRecord(donation1.missionary)) {
    throw new TypeError("Expected a donation with a worker and profile");
  }

  const worker = donation1.missionary;
  const profile = worker.profile;

  if (!isRecord(profile)) {
    throw new TypeError("Expected a worker profile");
  }

  return { worker, profile };
}

describe("AL-2678 r1 (Q4): a donor's donations responses carry none of a worker's private columns", () => {
  it("GET /api/donations names the worker by its public name and returns none of its private columns or its profile's name (D-18, AL-2678 WP5 rest: the stub answers the caller's account link, through which the donor is found; AL-2677 WP4b PR 9: DONATION_WITH_PARTIES_SELECT is deleted with the GraphQL handler, its one reader, so the stub answers the worker columns donor_own_donations builds in 20270138010000_wp4b_wave2a_portals.sql, as a literal object rather than a projection the test computes)", async () => {
    const { worker, profile } = await listedWorker();
    expect(worker.worker_public_name).toBe("Cedar");
    expect(Object.keys(worker).sort()).toEqual(PUBLIC_WORKER_KEYS);
    expect(Object.keys(profile).sort()).toEqual(["avatar_url", "id"]);
  });

  it("GET /api/donations reads the worker's biography and photo from its approved public profile (D-18, AL-2677 WP4b PR 9: replaces the parser cases of AL-2678 r2a, deleted with the projecting stub they guarded)", async () => {
    const { worker, profile } = await listedWorker();
    expect(worker.bio).toBe("Approved biography");
    expect(profile).toEqual({
      id: "profile-m",
      avatar_url: "/api/media/608d64c0-6203-4d4f-8e51-3e26c6410603",
    });
  });

  it("GET /api/donations drops a worker's private columns, its unreviewed biography and its profile's name when the RPC answer carries them", async () => {
    const workerWithPrivateFields = {
      ...RPC_WORKER,
      ...PRIVATE_WORKER,
      bio: "Unreviewed biography",
      profile: {
        id: "profile-m",
        avatar_url: null,
        full_name: "Profile Rowan",
      },
    };

    const { worker, profile } = await listedWorker(workerWithPrivateFields);
    expect(Object.keys(worker).sort()).toEqual(PUBLIC_WORKER_KEYS);
    expect(worker.bio).toBe("Approved biography");
    expect(Object.keys(profile).sort()).toEqual(["avatar_url", "id"]);
  });

  it("keeps public fundraising progress separate from account figures in gift history", async () => {
    const row = {
      ...RPC_WORKER,
      current_amount: 62_843,
      field_account_balance: 93_157,
      available_funds: 31_209,
    };

    const { worker } = await listedWorker(row);

    expect(worker).toMatchObject({ funding_goal: 100, current_funding: 50 });
    expect(Object.keys(worker).sort()).toEqual(PUBLIC_WORKER_KEYS);
  });
});

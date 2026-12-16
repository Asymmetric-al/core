import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { isRecord } from "../../../packages/api/src/shared/json-coerce";

import { GET } from "../../../packages/api/src/donations";
import {
  expectedFieldPolicyRows,
  loadManifest,
} from "../../../scripts/verify/field-policy-census.mjs";

import type * as AuthModule from "../../../packages/auth/context";
import type { AuthContext } from "../../../packages/auth/context";
import { membershipsForRole } from "../../fixtures/auth-memberships";

const POLICY_ROWS = expectedFieldPolicyRows(loadManifest());

const RPC_WORKER = {
  id: "missionary-1",
  tenant_id: "tenant-a",
  worker_public_profile: {
    story: "Approved biography",
    tagline: null,
    photo_url: "/api/media/608d64c0-6203-4d4f-8e51-3e26c6410603",
  },
  mission_field: "Field",
  funding_goal: 100,
  current_funding: 50,
  created_at: "2026-10-24T00:00:00.000Z",
  updated_at: "2026-10-24T00:00:00.000Z",
  worker_public_name: "Cedar",
  profile: { id: "profile-m" },
};

const PRIVATE_WORKER = {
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
  "mission_field",
  "profile",
  "tenant_id",
  "updated_at",
  "worker_public_name",
];

interface WorkerFixture {
  auth: AuthContext | null;
  donation: ReturnType<typeof donationFixture> | null;
}

const s = vi.hoisted((): WorkerFixture => ({ auth: null, donation: null }));

vi.mock("@asym/auth/context", async (orig) => ({
  ...(await orig<typeof AuthModule>()),
  getAuthContext: async () => s.auth,
}));

vi.mock(
  "../../../packages/api/src/shared/request-session-client",
  async (orig) => {
    const actual =
      await orig<
        typeof import("../../../packages/api/src/shared/request-session-client")
      >();

    const fetchStub = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);

      const table = url.pathname.split("/").pop();

      const one = (new Headers(init?.headers).get("accept") ?? "").includes(
        "vnd.pgrst.object",
      );

      if (url.pathname.endsWith("/rpc/donor_own_donations") && s.donation) {
        return Response.json([s.donation]);
      }

      if (table === "field_policies") {
        const recordType = url.searchParams
          .get("record_type")
          ?.replace(/^eq\./, "");

        const surface = url.searchParams.get("surface")?.replace(/^eq\./, "");

        const matched = POLICY_ROWS.filter(
          (r: { record_type: string; surface: string }) =>
            (!recordType || r.record_type === recordType) &&
            (!surface || r.surface === surface),
        );

        return Response.json(matched);
      }

      return Response.json(one ? null : []);
    };

    const client = createClient("http://postgrest.test", "anon-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: fetchStub },
    });

    return {
      ...actual,
      createRequestSessionClient: async () => client,
    };
  },
);

const donor: AuthContext = {
  userId: "profile-d",
  email: null,
  tenantId: "tenant-a",
  role: "donor",
  memberships: membershipsForRole("donor", "tenant-a"),
  assignment: {
    assignmentId: "assignment-donor",
    userId: "profile-d",
    tenantId: "tenant-a",
    membershipRole: "donor",
    staffRole: null,
    isTenantAdmin: false,
    revision: "rev-1",
  },
  profileId: "profile-d",
  isAuthenticated: true,
};

const request = (method: "GET") =>
  new NextRequest("http://localhost/api/donations", {
    method,
    headers: { authorization: "Bearer test-token" },
  });

function donationFixture() {
  return {
    id: "gift-1",
    tenant_id: "tenant-a",
    donor_id: "donor-1",
    missionary_id: "missionary-1",
    fund_id: null,
    amount: 2500,
    refund_amount: 0,
    currency: "usd",
    status: "completed",
    donor: { id: "donor-1", profile: { id: "profile-d" } },
    missionary: RPC_WORKER,
  };
}

beforeEach(() => {
  s.auth = donor;
  s.donation = donationFixture();
});

async function listedWorker() {
  const response = await GET(request("GET"));

  const body: unknown = await response.json();

  expect(response.status, JSON.stringify(body)).toBe(200);

  if (!isRecord(body) || !Array.isArray(body.donations)) {
    throw new TypeError("Expected donations");
  }

  const donation1: unknown = body.donations[0];
  assert.isDefined(donation1);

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
    assert.isNotNull(s.donation);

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

    s.donation.missionary = workerWithPrivateFields;
    const { worker, profile } = await listedWorker();
    expect(Object.keys(worker).sort()).toEqual(PUBLIC_WORKER_KEYS);
    expect(worker.bio).toBe("Approved biography");
    expect(Object.keys(profile).sort()).toEqual(["avatar_url", "id"]);
  });
});

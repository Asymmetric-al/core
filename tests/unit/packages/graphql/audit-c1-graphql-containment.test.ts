import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createGraphQLHandler,
  mapProfile,
} from "../../../../packages/graphql/handler";
import { membershipsForRole } from "../../../fixtures/auth-memberships";

import type * as AuthModule from "../../../../packages/auth/context";
import type { AuthContext } from "../../../../packages/auth/context";

const seams = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  getAdminClient: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: seams.getAuthContext,
}));
vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: seams.getAdminClient,
}));
vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));

type Row = Record<string, unknown>;
type QueryTrace = {
  table: string;
  selects: string[];
  eqFilters: Array<[string, unknown]>;
  inFilters: Array<[string, unknown[]]>;
};

const tables = new Map<string, Row[]>();
const traces: QueryTrace[] = [];

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT = "22222222-2222-4222-8222-222222222222";
const TIMESTAMP = "2026-11-10T00:00:00.000Z";

function readField(row: Row, path: string): unknown {
  const segments = path.split(".");
  let current: unknown = row;
  for (const segment of segments) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function buildQuery(table: string) {
  const trace: QueryTrace = {
    table,
    selects: [],
    eqFilters: [],
    inFilters: [],
  };
  traces.push(trace);

  const matching = () =>
    (tables.get(table) ?? []).filter(
      (row) =>
        trace.eqFilters.every(([col, val]) => readField(row, col) === val) &&
        trace.inFilters.every(([col, vals]) =>
          vals.includes(readField(row, col)),
        ),
    );

  const builder = {
    select: vi.fn((cols: string) => {
      trace.selects.push(cols);
      return builder;
    }),
    eq: vi.fn((col: string, val: unknown) => {
      trace.eqFilters.push([col, val]);
      return builder;
    }),
    in: vi.fn((col: string, vals: unknown[]) => {
      trace.inFilters.push([col, vals]);
      return builder;
    }),
    order: vi.fn(() => builder),
    maybeSingle: vi.fn(async () => ({
      data: matching()[0] ?? null,
      error: null,
    })),
    single: vi.fn(async () => ({
      data: matching()[0] ?? null,
      error: null,
    })),
    range: vi.fn(async (start: number, end: number) => ({
      data: matching().slice(start, end + 1),
      error: null,
    })),
    limit: vi.fn(async (count: number) => ({
      data: matching().slice(0, count),
      error: null,
    })),
    then: (
      resolve: (value: { data: Row[]; error: null }) => unknown,
      reject: (reason: unknown) => unknown,
    ) =>
      Promise.resolve({ data: matching(), error: null }).then(resolve, reject),
  };

  return builder;
}

async function runGraphQL(query: string) {
  const response = await createGraphQLHandler().POST(
    new Request("http://localhost/api/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query }),
    }),
  );
  return (await response.json()) as {
    data?: Record<string, unknown> | null;
    errors?: Array<{ message: string }>;
  };
}

function donorAuth(): AuthContext {
  return {
    userId: "user-donor-1",
    email: "donor@example.test",
    tenantId: TENANT,
    role: "donor",
    memberships: membershipsForRole("donor", TENANT),
    profileId: "profile-donor-1",
    isAuthenticated: true,
  };
}

function missionaryAuth(): AuthContext {
  return {
    userId: "user-worker-1",
    email: "worker@example.test",
    tenantId: TENANT,
    role: "missionary",
    memberships: membershipsForRole("missionary", TENANT),
    profileId: "profile-worker-1",
    isAuthenticated: true,
  };
}

describe("Audit 2 H-1 & L-4: GraphQL worker publication containment and profile scope isolation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tables.clear();
    traces.length = 0;

    seams.getAuthContext.mockResolvedValue(donorAuth());
    seams.getAdminClient.mockReturnValue({
      client: { from: seams.from, rpc: seams.rpc },
      error: null,
    });
    seams.from.mockImplementation(buildQuery);
    seams.rpc.mockResolvedValue({ data: null, error: null });

    tables.set("missionaries", [
      {
        id: "m-standard",
        tenant_id: TENANT,
        worker_is_publishable: true,
        party_id: "party-standard",
        worker_public_name: "Standard Worker",
        worker_public_profile: { story: "Serving in Japan" },
        mission_field: "Tokyo",
        funding_goal: 500_000,
        current_funding: 250_000,
        created_at: TIMESTAMP,
        updated_at: TIMESTAMP,
        profile: { id: "secret-profile-standard" },
        party: { do_not_publish: false, security_level: "standard" },
      },
      {
        id: "m-sensitive",
        tenant_id: TENANT,
        worker_is_publishable: true,
        party_id: "party-sensitive",
        worker_public_name: "Sensitive Alias",
        worker_public_profile: { story: "Regional work" },
        mission_field: "Central Asia",
        funding_goal: 400_000,
        current_funding: 120_000,
        created_at: TIMESTAMP,
        updated_at: TIMESTAMP,
        profile: { id: "secret-profile-sensitive" },
        party: { do_not_publish: false, security_level: "sensitive" },
      },
      {
        id: "m-dnp",
        tenant_id: TENANT,
        worker_is_publishable: false,
        party_id: "party-dnp",
        worker_public_name: null,
        worker_public_profile: null,
        mission_field: "Undisclosed Field A",
        funding_goal: 600_000,
        current_funding: 300_000,
        created_at: TIMESTAMP,
        updated_at: TIMESTAMP,
        profile: { id: "secret-profile-dnp" },
        party: { do_not_publish: true, security_level: "standard" },
      },
      {
        id: "m-restricted",
        tenant_id: TENANT,
        worker_is_publishable: false,
        party_id: "party-restricted",
        worker_public_name: "Cedar",
        worker_public_profile: null,
        mission_field: "Restricted Field B",
        funding_goal: 700_000,
        current_funding: 350_000,
        created_at: TIMESTAMP,
        updated_at: TIMESTAMP,
        profile: { id: "secret-profile-restricted" },
        party: { do_not_publish: false, security_level: "restricted" },
      },
      {
        id: "m-high-risk",
        tenant_id: TENANT,
        worker_is_publishable: false,
        party_id: "party-high-risk",
        worker_public_name: "Pine",
        worker_public_profile: null,
        mission_field: "High Risk Field C",
        funding_goal: 800_000,
        current_funding: 400_000,
        created_at: TIMESTAMP,
        updated_at: TIMESTAMP,
        profile: { id: "secret-profile-high-risk" },
        party: { do_not_publish: false, security_level: "high_risk" },
      },
    ]);
  });

  it("excludes do_not_publish, restricted, and high_risk workers from missionaries and missionary(id) and omits profile and tenant_id", async () => {
    const body = await runGraphQL(`{
      missionaries(limit: 50) { id tenantId publicName missionField profile { id } }
      dnp: missionary(id: "m-dnp") { id missionField }
      restricted: missionary(id: "m-restricted") { id missionField }
      highRisk: missionary(id: "m-high-risk") { id missionField }
      standard: missionary(id: "m-standard") { id tenantId publicName missionField profile { id } }
    }`);

    expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
    expect(body.data).toEqual({
      missionaries: [
        {
          id: "m-standard",
          tenantId: null,
          publicName: "Standard Worker",
          missionField: "Tokyo",
          profile: null,
        },
        {
          id: "m-sensitive",
          tenantId: null,
          publicName: "Sensitive Alias",
          missionField: "Central Asia",
          profile: null,
        },
      ],
      dnp: null,
      restricted: null,
      highRisk: null,
      standard: {
        id: "m-standard",
        tenantId: null,
        publicName: "Standard Worker",
        missionField: "Tokyo",
        profile: null,
      },
    });

    const missionaryTraces = traces.filter((t) => t.table === "missionaries");
    expect(missionaryTraces.length).toBeGreaterThanOrEqual(5);
    for (const trace of missionaryTraces) {
      expect(trace.selects[0]).not.toMatch(/\bparties\b/);
      expect(trace.selects[0]).not.toContain("profiles!profile_id");
      expect(trace.selects[0]).not.toMatch(/\bprofile_id\b/);
      expect(trace.selects[0]).not.toMatch(/\btenant_id\b/);
      expect(trace.eqFilters).toContainEqual(["worker_is_publishable", true]);
      expect(trace.eqFilters).toContainEqual(["tenant_id", TENANT]);
    }
  });

  it("Audit C1 G1: myDonations names a withheld worker by its public name only, from one tenant-scoped read that decides and supplies every value", async () => {
    tables.set("account_links", [
      {
        tenant_id: TENANT,
        user_id: "user-donor-1",
        party_id: "party-donor-1",
      },
    ]);
    tables.set("donors", [
      { id: "donor-1", tenant_id: TENANT, party_id: "party-donor-1" },
    ]);
    const withheldPhoto = "/api/media/9a8d64c0-6203-4d4f-8e51-3e26c6410609";
    const withheldStory = (field: string) => ({
      story: `Story from ${field}`,
      photo_url: withheldPhoto,
    });
    const withheldFigures: Record<string, [number, number]> = {
      "m-dnp": [600_011, 300_011],
      "m-restricted": [700_013, 350_013],
      "m-high-risk": [800_019, 400_019],
    };
    const workers = (tables.get("missionaries") ?? []).map((worker) =>
      worker.worker_is_publishable === true
        ? worker
        : {
            ...worker,
            worker_public_profile: withheldStory(String(worker.mission_field)),
            funding_goal: withheldFigures[String(worker.id)]![0],
            current_funding: withheldFigures[String(worker.id)]![1],
          },
    );
    workers.push({
      id: "m-restricted-no-alias",
      tenant_id: TENANT,
      worker_is_publishable: false,
      party_id: "party-restricted-no-alias",
      worker_public_name: null,
      worker_public_profile: withheldStory("Restricted Field D"),
      mission_field: "Restricted Field D",
      funding_goal: 910_017,
      current_funding: 410_017,
      created_at: TIMESTAMP,
      updated_at: TIMESTAMP,
      profile: { id: "secret-profile-restricted-no-alias" },
      party: { do_not_publish: false, security_level: "restricted" },
    });
    tables.set("missionaries", workers);
    const embeddedWorker = (id: string) => {
      const worker = workers.find((row) => row.id === id)!;
      return {
        id: worker.id,
        tenant_id: worker.tenant_id,
        worker_public_profile: worker.worker_public_profile,
        mission_field: worker.mission_field,
        funding_goal: worker.funding_goal,
        current_funding: worker.current_funding,
        created_at: worker.created_at,
        updated_at: worker.updated_at,
        worker_public_name:
          id === "m-restricted"
            ? "Embedded Stale Cedar"
            : id === "m-sensitive"
              ? "Embedded Stale Sensitive"
              : worker.worker_public_name,
      };
    };
    const giftWorkers = [
      "m-standard",
      "m-sensitive",
      "m-dnp",
      "m-restricted",
      "m-restricted-no-alias",
      "m-high-risk",
    ];
    const gift = (workerId: string, index: number) => ({
      id: `gift-${workerId}`,
      tenant_id: TENANT,
      donor_id: "donor-1",
      missionary_id: workerId,
      amount: 1000 + index,
      currency: "usd",
      status: "completed",
      created_at: TIMESTAMP,
      donor: { id: "donor-1" },
      missionary: embeddedWorker(workerId),
    });
    tables.set("donations", [
      ...giftWorkers.map(gift),
      {
        ...gift("m-standard", 90),
        id: "gift-other-donor-same-tenant",
        donor_id: "donor-2",
        donor: { id: "donor-2" },
      },
      {
        ...gift("m-standard", 91),
        id: "gift-own-donor-other-tenant",
        tenant_id: OTHER_TENANT,
      },
    ]);

    const body = await runGraphQL(`{
      myDonations(limit: 20) {
        id
        amount
        createdAt
        missionary {
          id
          tenantId
          publicName
          profile { id avatarUrl }
          bio
          missionField
          fundingGoal
          currentFunding
          posts { id }
          createdAt
          updatedAt
        }
      }
    }`);

    const withheld = (id: string, publicName: string | null) => ({
      id,
      tenantId: null,
      publicName,
      profile: null,
      bio: null,
      missionField: null,
      fundingGoal: null,
      currentFunding: null,
      posts: [],
      createdAt: TIMESTAMP,
      updatedAt: TIMESTAMP,
    });
    expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
    expect(body.data).toEqual({
      myDonations: [
        {
          id: "gift-m-standard",
          amount: 1000,
          createdAt: TIMESTAMP,
          missionary: {
            id: "m-standard",
            tenantId: null,
            publicName: "Standard Worker",
            profile: null,
            bio: "Serving in Japan",
            missionField: "Tokyo",
            fundingGoal: 500_000,
            currentFunding: 250_000,
            posts: [],
            createdAt: TIMESTAMP,
            updatedAt: TIMESTAMP,
          },
        },
        {
          id: "gift-m-sensitive",
          amount: 1001,
          createdAt: TIMESTAMP,
          missionary: {
            id: "m-sensitive",
            tenantId: null,
            publicName: "Sensitive Alias",
            profile: null,
            bio: "Regional work",
            missionField: "Central Asia",
            fundingGoal: 400_000,
            currentFunding: 120_000,
            posts: [],
            createdAt: TIMESTAMP,
            updatedAt: TIMESTAMP,
          },
        },
        {
          id: "gift-m-dnp",
          amount: 1002,
          createdAt: TIMESTAMP,
          missionary: withheld("m-dnp", null),
        },
        {
          id: "gift-m-restricted",
          amount: 1003,
          createdAt: TIMESTAMP,
          missionary: withheld("m-restricted", "Cedar"),
        },
        {
          id: "gift-m-restricted-no-alias",
          amount: 1004,
          createdAt: TIMESTAMP,
          missionary: withheld("m-restricted-no-alias", null),
        },
        {
          id: "gift-m-high-risk",
          amount: 1005,
          createdAt: TIMESTAMP,
          missionary: withheld("m-high-risk", "Pine"),
        },
      ],
    });
    const text = JSON.stringify(body);
    expect(text).not.toMatch(
      /Undisclosed Field A|Restricted Field B|High Risk Field C|Restricted Field D|Story from|Embedded Stale|9a8d64c0/,
    );
    for (const figure of [
      600_011, 300_011, 700_013, 350_013, 800_019, 400_019, 910_017, 410_017,
    ]) {
      expect(text).not.toContain(String(figure));
    }
    expect(text).not.toContain("gift-other-donor-same-tenant");
    expect(text).not.toContain("gift-own-donor-other-tenant");

    const workerReads = traces.filter(
      (trace) => trace.table === "missionaries",
    );
    expect(workerReads).toHaveLength(1);
    expect(workerReads[0]!.selects).toHaveLength(1);
    expect(workerReads[0]!.selects[0]).toMatch(/\bworker_is_publishable\b/);
    expect(workerReads[0]!.eqFilters).toEqual([["tenant_id", TENANT]]);
    expect(workerReads[0]!.inFilters).toEqual([["id", giftWorkers]]);
  });

  it.each([
    { embedding: "record", donor: { id: "donor-1" } },
    { embedding: "list", donor: [{ id: "donor-1" }] },
  ])(
    "hydrates the donor profile from a $embedding relation",
    async ({ donor }) => {
      tables.set("account_links", [
        {
          tenant_id: TENANT,
          user_id: "user-donor-1",
          party_id: "party-donor-1",
        },
      ]);
      tables.set("donors", [
        { tenant_id: TENANT, id: "donor-1", party_id: "party-donor-1" },
      ]);
      tables.set("profiles", [
        { id: "profile-donor-1", user_id: "user-donor-1" },
      ]);
      tables.set("donations", [
        { id: "gift-1", tenant_id: TENANT, donor_id: "donor-1", donor },
      ]);

      const body = await runGraphQL("{ myDonations { id donor { id } } }");

      expect(body).toEqual({
        data: {
          myDonations: [{ id: "gift-1", donor: { id: "profile-donor-1" } }],
        },
      });
    },
  );

  it("Audit C1 G8: myDonations returns a gift with no worker with a null missionary and the gift to a worker unchanged", async () => {
    tables.set("account_links", [
      {
        tenant_id: TENANT,
        user_id: "user-donor-1",
        party_id: "party-donor-1",
      },
    ]);
    tables.set("donors", [
      { id: "donor-1", tenant_id: TENANT, party_id: "party-donor-1" },
    ]);
    const standard = (tables.get("missionaries") ?? []).find(
      (worker) => worker.id === "m-standard",
    )!;
    tables.set("donations", [
      {
        id: "gift-fund",
        tenant_id: TENANT,
        donor_id: "donor-1",
        missionary_id: null,
        amount: 2500,
        currency: "usd",
        status: "completed",
        created_at: TIMESTAMP,
        donor: { id: "donor-1" },
        missionary: null,
      },
      {
        id: "gift-m-standard",
        tenant_id: TENANT,
        donor_id: "donor-1",
        missionary_id: "m-standard",
        amount: 1000,
        currency: "usd",
        status: "completed",
        created_at: TIMESTAMP,
        donor: { id: "donor-1" },
        missionary: {
          id: standard.id,
          tenant_id: standard.tenant_id,
          worker_public_profile: standard.worker_public_profile,
          mission_field: standard.mission_field,
          funding_goal: standard.funding_goal,
          current_funding: standard.current_funding,
          created_at: standard.created_at,
          updated_at: standard.updated_at,
          worker_public_name: standard.worker_public_name,
        },
      },
    ]);

    const body = await runGraphQL(`{
      myDonations(limit: 20) {
        id
        amount
        missionary {
          id
          tenantId
          publicName
          profile { id avatarUrl }
          bio
          missionField
          fundingGoal
          currentFunding
          posts { id }
          createdAt
          updatedAt
        }
      }
    }`);

    expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
    expect(body.data).toEqual({
      myDonations: [
        { id: "gift-fund", amount: 2500, missionary: null },
        {
          id: "gift-m-standard",
          amount: 1000,
          missionary: {
            id: "m-standard",
            tenantId: null,
            publicName: "Standard Worker",
            profile: null,
            bio: "Serving in Japan",
            missionField: "Tokyo",
            fundingGoal: 500_000,
            currentFunding: 250_000,
            posts: [],
            createdAt: TIMESTAMP,
            updatedAt: TIMESTAMP,
          },
        },
      ],
    });
  });

  it("omits role and tenantId from mapProfile when no request scope is supplied and never leaks raw profiles.role or profiles.tenant_id via mySupporters", async () => {
    const mapped = mapProfile({
      id: "profile-donor-2",
      user_id: "user-donor-2",
      tenant_id: OTHER_TENANT,
      role: "super_admin",
      first_name: "Ada",
      last_name: "Lovelace",
      email: "ada@example.test",
      avatar_url: null,
      created_at: TIMESTAMP,
      updated_at: TIMESTAMP,
    });

    expect(mapped).not.toBeNull();
    expect(Object.hasOwn(mapped!, "role")).toBe(false);
    expect(Object.hasOwn(mapped!, "tenantId")).toBe(false);

    seams.getAuthContext.mockResolvedValue(missionaryAuth());
    tables.set("missionaries", [
      {
        id: "m-self",
        tenant_id: TENANT,
        profile_id: "profile-worker-1",
        party_id: "party-self",
      },
    ]);
    tables.set("donations", [
      {
        id: "don-1",
        tenant_id: TENANT,
        missionary_id: "m-self",
        amount: 5000,
        currency: "usd",
        status: "completed",
        created_at: TIMESTAMP,
        donor: {
          id: "donor-named",
          giving_preferences: { defaultAnonymousToRecipient: false },
          donor_is_restricted_party: false,
          profile: {
            id: "profile-donor-2",
            user_id: "user-donor-2",
            tenant_id: OTHER_TENANT,
            role: "super_admin",
            first_name: "Ada",
            last_name: "Lovelace",
            email: "ada@example.test",
            avatar_url: null,
            created_at: TIMESTAMP,
            updated_at: TIMESTAMP,
          },
        },
        missionary: {
          id: "m-self",
          worker_public_name: "Worker Self",
          worker_public_profile: null,
          mission_field: "Tokyo",
          funding_goal: 100_000,
          current_funding: 50_000,
          created_at: TIMESTAMP,
          updated_at: TIMESTAMP,
        },
      },
    ]);

    const body = await runGraphQL(`{
      mySupporters(limit: 10) {
        id
        donor { id firstName tenantId role }
      }
    }`);

    expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
    expect(body.data).toEqual({
      mySupporters: [
        {
          id: "don-1",
          donor: {
            id: "profile-donor-2",
            firstName: "Ada",
            tenantId: null,
            role: null,
          },
        },
      ],
    });
  });
});

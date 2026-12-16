import type { CookieMethodsServer } from "@supabase/ssr";
import type { SupabaseClientOptions } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  FEE_COVER,
  LEGACY_CLOSED,
  LEGACY_FEE,
  LEGACY_MOVED,
  LEGACY_SPLIT,
  MISSIONARY_FUND,
  ORG_BUILDING,
  ORG_CLOSED,
  ORG_GENERAL,
  ORG_MERCY,
  OTHER_ORG_FUND,
  OTHER_TENANT,
  OTHER_TENANT_GIFT,
  POSTED_DONATION_IDS,
  POSTED_GIFTS,
  POSTED_ORG_GIFT,
  POSTED_USD_MERCY,
  POSTED_ZEROED,
  PROJECT_FUND,
  TENANT,
  createCallerClient,
  givingTables,
} from "./organization-funds-fixture";

import type * as AuthModule from "@asym/auth/context";
import type { AuthContext, Capability } from "@asym/auth/context";
import type { AuthMembership } from "@asym/auth/permissions";
import type { CrmReportRow } from "@asym/database/types";
import { parseAdminCrmReportParams } from "../../../../../packages/api/src/admin/crm/reports/query";
import { buildAdminCrmReport } from "../../../../../packages/api/src/admin/crm/reports/service";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  createRequestSessionClient:
    vi.fn<() => ReturnType<typeof createCallerClient>>(),
  getAdminClient: vi.fn(() => ({ client: {}, error: null })),
  withheld: new Set<string>(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => {
  const authModule: typeof AuthModule =
    await importOriginal<typeof AuthModule>();

  return {
    ...authModule,
    getAuthContext: mocks.getAuthContext,
    requireCapability: (context: AuthContext, capability: Capability) => {
      if (mocks.withheld.has(capability)) {
        throw new Error(`Forbidden: requires ${capability}`);
      }

      authModule.requireCapability(context, capability);
    },
  };
});

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "forbidden-admin-fixture");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Refused fund requests must never construct an admin client, even without a read.
vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@supabase/supabase-js")>();

  return {
    ...sdk,
    createClient: (...args: Parameters<typeof sdk.createClient>) => {
      if (args[1] === "forbidden-admin-fixture") {
        mocks.getAdminClient();
        throw new Error("Unexpected service-role client");
      }

      return sdk.createClient(...args);
    },
  };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Supply the staff cookie jar for the fund routes outside a Next request scope.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [{ name: "__Host-sb-127-auth-token", value: "test-session" }],
  }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Count session clients even on denied fund reads and use the tenant-filtered database fixture for accepted reads.
vi.mock("@supabase/ssr", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@supabase/ssr")>();

  return {
    ...sdk,
    createServerClient: (
      url: string,
      key: string,
      options: SupabaseClientOptions<"public"> & {
        cookies: CookieMethodsServer;
      },
    ) =>
      options.global?.fetch
        ? sdk.createServerClient(url, key, options)
        : mocks.createRequestSessionClient(),
  };
});

async function getSummary(request: NextRequest): Promise<Response> {
  const { GET } =
    await import("../../../../../packages/api/src/admin/funds/summary");

  return await GET(request);
}

async function getGifts(request: NextRequest): Promise<Response> {
  const { GET } =
    await import("../../../../../packages/api/src/admin/funds/gifts");

  return await GET(request);
}

function makeAuthContext(
  membership: Partial<AuthMembership>,
  tenantId: string = TENANT,
): AuthContext {
  const full = {
    tenantId,
    role: "staff",
    staffRole: "finance",
    isActive: true,
    isTenantAdmin: false,
    ...membership,
  } satisfies AuthMembership;

  return {
    userId: "00000000-0000-4000-8000-0000000000b1",
    email: "staff@example.test",
    tenantId,
    role: full.isTenantAdmin ? "admin" : full.role,
    assignment: {
      assignmentId: "00000000-0000-4000-8000-000000000001",
      tenantId,
      userId: "00000000-0000-4000-8000-0000000000b1",
      membershipRole: full.role,
      staffRole: full.staffRole,
      isTenantAdmin: full.isTenantAdmin,
      revision: "1",
    },
    memberships: [full],
    profileId: "00000000-0000-4000-8000-0000000000c1",
    isAuthenticated: true,
  };
}

function summaryRequest(query = "") {
  return new NextRequest(
    `https://admin.example.test/api/admin/organization-funds/summary${query}`,
    {
      method: "GET",
      headers: { cookie: "__Host-sb-127-auth-token=test-session" },
    },
  );
}

function orgReport(client: ReturnType<typeof createCallerClient>) {
  return buildAdminCrmReport({
    params: parseAdminCrmReportParams(
      new URLSearchParams("slice=funds&fundKind=organization"),
    ),
    sessionClient: client,
    tenantId: TENANT,
  });
}

function rowFor(rows: CrmReportRow[], id: string) {
  return rows.find((row) => row.id === id);
}

const summaryFunds = z.looseObject({
  funds: z.array(
    z.looseObject({
      id: z.string(),
      shortcutRank: z.number().nullable(),
      netGivingCents: z.number().nullable(),
      currencies: z.array(z.string()),
      giftCount: z.number(),
      donorCount: z.number(),
    }),
  ),
});

describe("AL-2681 WP8d PR 2: the Reports organization-funds filter", () => {
  it("reads fundKind=organization from the query and ignores any other value", () => {
    expect(
      parseAdminCrmReportParams(
        new URLSearchParams("slice=funds&fundKind=organization"),
      ).filters.fundKind,
    ).toBe("organization");
    expect(
      parseAdminCrmReportParams(
        new URLSearchParams("slice=funds&fundKind=system"),
      ).filters.fundKind,
    ).toBeNull();
    expect(
      parseAdminCrmReportParams(new URLSearchParams("slice=funds")).filters
        .fundKind,
    ).toBeNull();
  });

  it("counts only organization-fund lines: legacy 60/40 and 100->B corrections, a posted organization line, a zeroed line, no fee cover", async () => {
    const report = await orgReport(createCallerClient(givingTables()));
    const ids = report.rows.map((row) => row.id).sort();

    expect(ids).toEqual(
      [ORG_GENERAL, ORG_BUILDING, ORG_MERCY, ORG_CLOSED].sort(),
    );
    expect(ids).not.toContain(FEE_COVER);
    expect(ids).not.toContain(OTHER_ORG_FUND);

    expect(rowFor(report.rows, ORG_GENERAL)).toMatchObject({
      amountCents: 8500,
      giftCount: 2,
      donorCount: 2,
    });
    expect(rowFor(report.rows, ORG_BUILDING)).toMatchObject({
      amountCents: 10_000,
      giftCount: 1,
      donorCount: 1,
    });
    expect(rowFor(report.rows, ORG_CLOSED)).toMatchObject({
      amountCents: 2000,
      giftCount: 1,
    });
    expect(report.totals.giftCount).toBe(6);
    expect(report.filters.fundKind).toBe("organization");
  });

  it("shows the restriction class on organization funds only, and lists each row's currencies", async () => {
    const all = await buildAdminCrmReport({
      params: parseAdminCrmReportParams(new URLSearchParams("slice=funds")),
      sessionClient: createCallerClient(givingTables()),
      tenantId: TENANT,
    });

    expect(rowFor(all.rows, ORG_BUILDING)?.metadata).toMatchObject({
      fundKind: "organization",
      restrictionClass: "purpose_restricted",
      currencies: ["usd"],
    });
    expect(rowFor(all.rows, ORG_GENERAL)?.metadata).toMatchObject({
      restrictionClass: "unrestricted",
    });
    expect(rowFor(all.rows, MISSIONARY_FUND)?.metadata).not.toHaveProperty(
      "restrictionClass",
    );
    expect(rowFor(all.rows, PROJECT_FUND)?.metadata).not.toHaveProperty(
      "restrictionClass",
    );
    expect(rowFor(all.rows, ORG_MERCY)?.metadata).toMatchObject({
      currencies: ["eur", "usd"],
    });
  });
});

describe("AL-2681 WP8d PR 2: the organization-funds summary (Home strip and Mod+K)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.withheld.clear();
  });

  it("reads every figure through the caller's own session, matching the Reports rows, with staged gifts kept apart", async () => {
    const client = createCallerClient(givingTables());
    mocks.getAuthContext.mockResolvedValue(
      makeAuthContext({ staffRole: "finance" }),
    );
    mocks.createRequestSessionClient.mockReturnValue(client);

    const response = await getSummary(summaryRequest());
    expect(response.status).toBe(200);

    const body = summaryFunds.parse(await response.json());

    expect(client.rpcCalls).toContain("posted_gift_effective_lines_for_staff");
    expect(mocks.getAdminClient).not.toHaveBeenCalled();
    expect(client.fromCalls).not.toContain("dashboard_stats");

    expect(body.funds.map((fund) => fund.id)).toEqual([
      ORG_GENERAL,
      ORG_BUILDING,
      ORG_MERCY,
    ]);
    expect(body.funds.map((fund) => fund.shortcutRank)).toEqual([1, 2, null]);

    const report = await orgReport(createCallerClient(givingTables()));

    for (const fund of body.funds.filter(
      (entry) => entry.currencies.length <= 1,
    )) {
      const row = rowFor(report.rows, fund.id);
      expect(fund.netGivingCents).toBe(row?.amountCents ?? 0);
      expect(fund.giftCount).toBe(row?.giftCount ?? 0);
      expect(fund.donorCount).toBe(row?.donorCount ?? 0);
    }

    const [general, building, mercy] = body.funds;

    expect(general).toMatchObject({
      name: "General Fund",
      restrictionClass: "unrestricted",
      netGivingCents: 8500,
      currencies: ["usd"],
      awaitingReview: { giftCount: 1, amountCents: 700, currencies: ["usd"] },
    });
    expect(building).toMatchObject({
      restrictionClass: "purpose_restricted",
      netGivingCents: 10_000,
      awaitingReview: { giftCount: 0, amountCents: 0 },
    });
    expect(mercy).toMatchObject({
      netGivingCents: null,
      currencies: ["eur", "usd"],
      giftCount: 2,
    });
    expect(JSON.stringify(body)).not.toContain("Internal care notes");
    expect(JSON.stringify(body)).not.toContain("donor-");
  });

  it("gives another organization's staff only their own funds", async () => {
    const client = createCallerClient(givingTables(), OTHER_TENANT);
    mocks.getAuthContext.mockResolvedValue(
      makeAuthContext({ staffRole: "finance" }, OTHER_TENANT),
    );
    mocks.createRequestSessionClient.mockReturnValue(client);

    const response = await getSummary(summaryRequest());
    expect(response.status).toBe(200);
    const body = summaryFunds.parse(await response.json());
    expect(body.funds.map((fund) => fund.id)).toEqual([OTHER_ORG_FUND]);
    expect(body.funds[0]?.netGivingCents).toBe(99_900 + 77_700);
  });

  it.each([
    ["a missionary", { role: "missionary" as const, staffRole: undefined }],
    ["a donor", { role: "donor" as const, staffRole: undefined }],
  ])("refuses %s with 403 before any session read", async (_label, member) => {
    mocks.getAuthContext.mockResolvedValue(makeAuthContext(member));
    mocks.createRequestSessionClient.mockReturnValue(
      createCallerClient(givingTables()),
    );

    const response = await getSummary(summaryRequest());
    expect(response.status).toBe(403);
    expect(mocks.createRequestSessionClient).not.toHaveBeenCalled();
    expect(mocks.getAdminClient).not.toHaveBeenCalled();
  });

  it("refuses a staff member without admin.reports.view with 403: the server check is the only gate", async () => {
    mocks.withheld.add("admin.reports.view");
    mocks.getAuthContext.mockResolvedValue(
      makeAuthContext({ staffRole: "finance" }),
    );
    mocks.createRequestSessionClient.mockReturnValue(
      createCallerClient(givingTables()),
    );

    const response = await getSummary(summaryRequest());
    expect(response.status).toBe(403);
    expect(mocks.createRequestSessionClient).not.toHaveBeenCalled();
  });

  it("passes the period to the shared aggregation", async () => {
    const client = createCallerClient(givingTables());
    mocks.getAuthContext.mockResolvedValue(
      makeAuthContext({ staffRole: "finance" }),
    );
    mocks.createRequestSessionClient.mockReturnValue(client);

    const response = await getSummary(summaryRequest("?dateFrom=2026-05-02"));

    const body = summaryFunds
      .extend({ filters: z.object({ dateFrom: z.string().nullable() }) })
      .parse(await response.json());

    expect(body.filters.dateFrom).toBe("2026-05-02");
    expect(body.funds[0]).toMatchObject({
      id: ORG_GENERAL,
      netGivingCents: 2500,
    });
  });
});

const fundGifts = z.looseObject({
  fund: z.looseObject({ isActive: z.boolean() }).nullable(),
  donationIds: z.array(z.string()),
  giftCount: z.number(),
  netGivingCents: z.number().nullable(),
  currencies: z.array(z.string()),
  completeness: z.looseObject({ complete: z.boolean() }),
});

function giftsRequest(query = "") {
  return new NextRequest(
    `https://admin.example.test/api/admin/organization-funds/gifts${query}`,
    {
      method: "GET",
      headers: { cookie: "__Host-sb-127-auth-token=test-session" },
    },
  );
}

const donationOf = (postedGiftId: keyof typeof POSTED_DONATION_IDS) =>
  POSTED_DONATION_IDS[postedGiftId];

describe("AL-2681 WP8d PR 2: the gift set behind /contributions?fundId= and the Organization funds chip", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.withheld.clear();
  });

  function asStaff(
    client = createCallerClient(givingTables()),
    tenantId: string = TENANT,
  ) {
    mocks.getAuthContext.mockResolvedValue(
      makeAuthContext({ staffRole: "finance" }, tenantId),
    );
    mocks.createRequestSessionClient.mockReturnValue(client);

    return client;
  }

  it("lists one fund's gifts as the hub's donation rows, matching its Reports row, through the caller's session", async () => {
    const client = asStaff();

    const response = await getGifts(giftsRequest(`?fundId=${ORG_GENERAL}`));
    expect(response.status).toBe(200);
    const body = fundGifts.parse(await response.json());

    expect(body.fund).toEqual({
      id: ORG_GENERAL,
      name: "General Fund",
      restrictionClass: "unrestricted",
      isActive: true,
    });
    expect(body.donationIds).toEqual(
      [LEGACY_SPLIT.id, donationOf(POSTED_ORG_GIFT)].sort(),
    );
    expect(body).toMatchObject({
      giftCount: 2,
      netGivingCents: 8500,
      currencies: ["usd"],
      completeness: { complete: true },
    });

    const row = rowFor(
      (await orgReport(createCallerClient(givingTables()))).rows,
      ORG_GENERAL,
    );

    expect(body.giftCount).toBe(row?.giftCount);
    expect(body.netGivingCents).toBe(row?.amountCents);

    expect(client.rpcCalls).toContain("posted_gift_effective_lines_for_staff");
    expect(client.fromCalls).toContain("posted_gifts");
    expect(mocks.getAdminClient).not.toHaveBeenCalled();
    expect(JSON.stringify(body)).not.toContain("donor-");
    expect(JSON.stringify(body)).not.toContain("Internal care notes");
  });

  it.each([
    [
      "the Building Fund: a moved legacy gift, not the zeroed posted line",
      ORG_BUILDING,
      () => [LEGACY_MOVED.id],
      { giftCount: 1, netGivingCents: 10_000, currencies: ["usd"] },
      true,
    ],
    [
      "the Mercy Fund: euros and dollars are never added together",
      ORG_MERCY,
      () => [donationOf(POSTED_ZEROED), donationOf(POSTED_USD_MERCY)],
      { giftCount: 2, netGivingCents: null, currencies: ["eur", "usd"] },
      true,
    ],
    [
      "a closed fund: its history stays",
      ORG_CLOSED,
      () => [LEGACY_CLOSED.id],
      { giftCount: 1, netGivingCents: 2000, currencies: ["usd"] },
      false,
    ],
  ])(
    "matches Reports for %s",
    async (_label, fundId, donationIds, figures, isActive) => {
      asStaff();
      const response = await getGifts(giftsRequest(`?fundId=${fundId}`));
      expect(response.status).toBe(200);
      const body = fundGifts.parse(await response.json());
      expect(body.donationIds).toEqual(donationIds().sort());
      expect(body).toMatchObject(figures);
      expect(body.fund?.isActive).toBe(isActive);

      const row = rowFor(
        (await orgReport(createCallerClient(givingTables()))).rows,
        fundId,
      );

      expect(body.giftCount).toBe(row?.giftCount);
    },
  );

  it("gives the Organization funds chip every organization fund's gifts, and no fee-cover gift", async () => {
    asStaff();
    const response = await getGifts(giftsRequest());
    expect(response.status).toBe(200);
    const body = fundGifts.parse(await response.json());

    expect(body.fund).toBeNull();
    expect(body.donationIds).toEqual(
      [
        LEGACY_SPLIT.id,
        LEGACY_MOVED.id,
        LEGACY_CLOSED.id,
        donationOf(POSTED_ORG_GIFT),
        donationOf(POSTED_ZEROED),
        donationOf(POSTED_USD_MERCY),
      ].sort(),
    );
    expect(body.donationIds).not.toContain(LEGACY_FEE.id);
    const report = await orgReport(createCallerClient(givingTables()));
    expect(body.giftCount).toBe(report.totals.giftCount);
    expect(body.giftCount).toBe(6);
    expect(body.netGivingCents).toBeNull();
    expect(body.currencies).toEqual(["eur", "usd"]);
  });

  it.each([
    ["the fee-cover fund", FEE_COVER],
    ["a missionary fund", MISSIONARY_FUND],
    ["a project fund", PROJECT_FUND],
    ["another organization's fund", OTHER_ORG_FUND],
  ])("answers 404 for %s, listing no gifts", async (_label, fundId) => {
    asStaff();
    const response = await getGifts(giftsRequest(`?fundId=${fundId}`));
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.not.toHaveProperty("donationIds");
  });

  it("gives another organization's staff only their own fund's gifts", async () => {
    asStaff(createCallerClient(givingTables(), OTHER_TENANT), OTHER_TENANT);
    const response = await getGifts(giftsRequest(`?fundId=${OTHER_ORG_FUND}`));
    expect(response.status).toBe(200);
    const body = fundGifts.parse(await response.json());
    expect(body.donationIds).toEqual(
      [OTHER_TENANT_GIFT.id, "dddddddd-0000-4000-8000-0000000000b9"].sort(),
    );
    expect(body.netGivingCents).toBe(99_900 + 77_700);
  });

  it("refuses a malformed fund id with 400", async () => {
    asStaff();
    const response = await getGifts(giftsRequest("?fundId=not-a-fund"));
    expect(response.status).toBe(400);
  });

  it("says the set is incomplete when a posted gift's donation row can't be read", async () => {
    const tables = givingTables();
    tables.posted_gifts = POSTED_GIFTS.filter(
      (gift) => gift.id !== POSTED_ORG_GIFT,
    );
    asStaff(createCallerClient(tables));

    const response = await getGifts(giftsRequest(`?fundId=${ORG_GENERAL}`));
    const body = fundGifts.parse(await response.json());
    expect(body.donationIds).toEqual([LEGACY_SPLIT.id]);
    expect(body.giftCount).toBe(2);
    expect(body.completeness.complete).toBe(false);
  });

  it.each([
    ["a missionary", { role: "missionary" as const, staffRole: undefined }],
    ["a donor", { role: "donor" as const, staffRole: undefined }],
  ])("refuses %s with 403 before any session read", async (_label, member) => {
    mocks.getAuthContext.mockResolvedValue(makeAuthContext(member));
    mocks.createRequestSessionClient.mockReturnValue(
      createCallerClient(givingTables()),
    );

    const response = await getGifts(giftsRequest(`?fundId=${ORG_GENERAL}`));
    expect(response.status).toBe(403);
    expect(mocks.createRequestSessionClient).not.toHaveBeenCalled();
    expect(mocks.getAdminClient).not.toHaveBeenCalled();
  });

  it.each(["admin.reports.view", "admin.gifts.manage"])(
    "refuses staff without %s with 403",
    async (capability) => {
      mocks.withheld.add(capability);
      const client = asStaff();
      const response = await getGifts(giftsRequest(`?fundId=${ORG_GENERAL}`));
      expect(response.status).toBe(403);
      expect(client.rpcCalls).toEqual([]);
      expect(client.fromCalls).toEqual([]);
    },
  );
});

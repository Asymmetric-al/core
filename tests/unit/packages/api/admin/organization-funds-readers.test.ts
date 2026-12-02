import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  FEE_COVER,
  MISSIONARY_FUND,
  ORG_BUILDING,
  ORG_CLOSED,
  ORG_GENERAL,
  ORG_MERCY,
  OTHER_ORG_FUND,
  OTHER_TENANT,
  PROJECT_FUND,
  TENANT,
  createCallerClient,
  givingTables,
} from "./organization-funds-fixture";

import type * as AuthModule from "@asym/auth/context";
import type { AuthContext, Capability } from "@asym/auth/context";
import type { AuthMembership } from "@asym/auth/permissions";
import type { CrmReportRow } from "@asym/database/types";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  createRequestSessionClient: vi.fn(),
  getAdminClient: vi.fn(() => ({ client: {}, error: null })),
  withheld: new Set<string>(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => {
  const original = await importOriginal<typeof AuthModule>();
  return {
    ...original,
    getAuthContext: mocks.getAuthContext,
    // A staff role without one capability: every staff bundle holds
    // admin.reports.view today, so the test withholds it to prove the
    // server check alone refuses.
    requireCapability: (context: AuthContext, capability: Capability) => {
      if (mocks.withheld.has(capability)) {
        throw new Error(`Forbidden: requires ${capability}`);
      }
      return original.requireCapability(context, capability);
    },
  };
});

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: mocks.getAdminClient,
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: vi.fn(() => ({})),
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../../packages/api/src/shared/request-session-client")
    >()),
    createRequestSessionClient: mocks.createRequestSessionClient,
  }),
);

import { parseAdminCrmReportParams } from "../../../../../packages/api/src/admin/crm/reports/query";
import { buildAdminCrmReport } from "../../../../../packages/api/src/admin/crm/reports/service";

async function getSummary(request: NextRequest): Promise<Response> {
  const { GET } =
    await import("../../../../../packages/api/src/admin/funds/summary");
  return GET(request);
}

function makeAuthContext(
  membership: Partial<AuthMembership>,
  tenantId: string = TENANT,
): AuthContext {
  const full: AuthMembership = {
    tenantId,
    role: "staff",
    staffRole: "finance",
    isActive: true,
    isTenantAdmin: false,
    ...membership,
  };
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
    sessionClient: client as never,
    tenantId: TENANT,
  });
}

function rowFor(rows: CrmReportRow[], id: string) {
  return rows.find((row) => row.id === id);
}

type SummaryFund = {
  id: string;
  name: string;
  restrictionClass: string;
  publicVisibility: string;
  shortcutRank: number | null;
  netGivingCents: number | null;
  currencies: string[];
  giftCount: number;
  donorCount: number;
  awaitingReview: {
    giftCount: number;
    amountCents: number | null;
    currencies: string[];
  };
};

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

    // A closed fund keeps its history; system, missionary and project funds
    // and the other organization never appear.
    expect(ids).toEqual(
      [ORG_GENERAL, ORG_BUILDING, ORG_MERCY, ORG_CLOSED].sort(),
    );
    expect(ids).not.toContain(FEE_COVER);
    expect(ids).not.toContain(OTHER_ORG_FUND);

    // 60 of the legacy 100 after its correction, plus 25 posted.
    expect(rowFor(report.rows, ORG_GENERAL)).toMatchObject({
      amountCents: 8500,
      giftCount: 2,
      donorCount: 2,
    });
    // The whole legacy gift moved into B; the posted line zeroed by a delta
    // adds no money and no gift.
    expect(rowFor(report.rows, ORG_BUILDING)).toMatchObject({
      amountCents: 10000,
      giftCount: 1,
      donorCount: 1,
    });
    expect(rowFor(report.rows, ORG_CLOSED)).toMatchObject({
      amountCents: 2000,
      giftCount: 1,
    });
    // Six gifts reach an organization fund: the two corrected legacy gifts,
    // the closed fund's gift and three posted gifts.
    expect(report.totals.giftCount).toBe(6);
    expect(report.filters.fundKind).toBe("organization");
  });

  it("shows the restriction class on organization funds only, and lists each row's currencies", async () => {
    const all = await buildAdminCrmReport({
      params: parseAdminCrmReportParams(new URLSearchParams("slice=funds")),
      sessionClient: createCallerClient(givingTables()) as never,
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
    // A missionary fund and a project fund carry no class, even where the
    // column holds one.
    expect(rowFor(all.rows, MISSIONARY_FUND)?.metadata).not.toHaveProperty(
      "restrictionClass",
    );
    expect(rowFor(all.rows, PROJECT_FUND)?.metadata).not.toHaveProperty(
      "restrictionClass",
    );
    // Mixed currencies are named, so no screen adds euros to dollars.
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
    mocks.createRequestSessionClient.mockResolvedValue(client);

    const response = await getSummary(summaryRequest());
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      funds: SummaryFund[];
      completeness: { complete: boolean };
    };

    expect(client.rpcCalls).toContain("posted_gift_effective_lines_for_staff");
    expect(mocks.getAdminClient).not.toHaveBeenCalled();
    expect(client.fromCalls).not.toContain("dashboard_stats");

    // Active organization funds only: pinned first in rank order, then by
    // name. The closed fund, fee cover, missionary and project funds and the
    // other organization's fund are not offered.
    expect(body.funds.map((fund) => fund.id)).toEqual([
      ORG_GENERAL,
      ORG_BUILDING,
      ORG_MERCY,
    ]);
    expect(body.funds.map((fund) => fund.shortcutRank)).toEqual([1, 2, null]);

    const report = await orgReport(createCallerClient(givingTables()));
    for (const fund of body.funds.filter(
      (fund) => fund.currencies.length <= 1,
    )) {
      const row = rowFor(report.rows, fund.id);
      expect(fund.netGivingCents).toBe(row?.amountCents ?? 0);
      expect(fund.giftCount).toBe(row?.giftCount ?? 0);
      expect(fund.donorCount).toBe(row?.donorCount ?? 0);
    }

    const [general, building, mercy] = body.funds as [
      SummaryFund,
      SummaryFund,
      SummaryFund,
    ];
    expect(general).toMatchObject({
      name: "General Fund",
      restrictionClass: "unrestricted",
      netGivingCents: 8500,
      currencies: ["usd"],
      // 7 to General in review; the fee-cover line and the posted gift are
      // not awaiting anything.
      awaitingReview: { giftCount: 1, amountCents: 700, currencies: ["usd"] },
    });
    expect(building).toMatchObject({
      restrictionClass: "purpose_restricted",
      netGivingCents: 10000,
      awaitingReview: { giftCount: 0, amountCents: 0 },
    });
    // Euros and dollars are never added together.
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
    mocks.createRequestSessionClient.mockResolvedValue(client);

    const response = await getSummary(summaryRequest());
    expect(response.status).toBe(200);
    const body = (await response.json()) as { funds: SummaryFund[] };
    expect(body.funds.map((fund) => fund.id)).toEqual([OTHER_ORG_FUND]);
    expect(body.funds[0]?.netGivingCents).toBe(99900 + 77700);
  });

  it.each([
    ["a missionary", { role: "missionary" as const, staffRole: undefined }],
    ["a donor", { role: "donor" as const, staffRole: undefined }],
  ])("refuses %s with 403 before any session read", async (_label, member) => {
    mocks.getAuthContext.mockResolvedValue(makeAuthContext(member));
    mocks.createRequestSessionClient.mockResolvedValue(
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
    mocks.createRequestSessionClient.mockResolvedValue(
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
    mocks.createRequestSessionClient.mockResolvedValue(client);

    const response = await getSummary(summaryRequest("?dateFrom=2026-05-02"));
    const body = (await response.json()) as {
      filters: { dateFrom: string | null };
      funds: SummaryFund[];
    };
    expect(body.filters.dateFrom).toBe("2026-05-02");
    // The legacy gifts are dated 1 May; only the posted lines remain.
    expect(body.funds[0]).toMatchObject({
      id: ORG_GENERAL,
      netGivingCents: 2500,
    });
  });
});

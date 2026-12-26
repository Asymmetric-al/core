import { scopedClient, serviceClient } from "./staff-clients";
import { fundRequests } from "./staff-fund-requests";
import { getAuthContext, requireCapability } from "@asym/auth/context";
import type {
  AuthContext,
  AuthenticatedContext,
  Capability,
} from "@asym/auth/context";
import { withOperation } from "../../../../../packages/api/src/shared/with-operation";
import {
  GET as mountedSummary,
  FUND_SUMMARY_ACCESS,
  readFundSummary,
} from "../../../../../packages/api/src/admin/funds/summary";
import {
  GET as mountedGifts,
  FUND_GIFTS_ACCESS,
  buildOrganizationFundGifts,
  readFundGifts,
} from "../../../../../packages/api/src/admin/funds/gifts";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  FEE_COVER,
  FUNDS,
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
  ownRows,
} from "./organization-funds-fixture";
import { staffReportDocument } from "./staff-report-document";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";

import type { CrmReportRow } from "@asym/database/types";
import { parseAdminCrmReportParams } from "../../../../../packages/api/src/admin/crm/reports/query";
import { buildAdminCrmReport } from "../../../../../packages/api/src/admin/crm/reports/service";

const funds = fundRequests();
const withheld = new Set<string>();

function checkCapability(
  auth: AuthContext,
  capability: Capability,
): asserts auth is AuthenticatedContext {
  requireCapability(auth, capability);

  if (withheld.has(capability)) {
    throw new Error(`Forbidden: requires ${capability}`);
  }
}

const fundOperation: typeof withOperation = (handler, options) =>
  withOperation(handler, options, {
    readAuth: async (request, authOptions) => {
      const auth = await getAuthContext(request, authOptions);

      if (options?.capability && withheld.has(options.capability)) {
        checkCapability(auth, options.capability);
      }

      return auth;
    },
  });

const getSummary = fundOperation(readFundSummary, FUND_SUMMARY_ACCESS);

const getGifts = fundOperation(readFundGifts, FUND_GIFTS_ACCESS);

const getGiftsWithoutWrapperCheck = fundOperation(readFundGifts);

function summaryRequest(query = "") {
  return new NextRequest(
    `https://admin.example.test/api/admin/organization-funds/summary${query}`,
    {
      method: "GET",
      headers: funds.headers(),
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
    withheld.clear();
  });

  it("reads every figure through the caller's own session, matching the Reports rows, with staged gifts kept apart", async () => {
    const client = funds.select("staff");

    const response = await getSummary(summaryRequest());
    expect(response.status).toBe(200);

    const body = summaryFunds.parse(await response.json());

    expect(client.rpcCalls.toSorted()).toEqual([
      "staff_giving_report_snapshot",
      "staff_organization_funds_awaiting_review",
    ]);
    expect(serviceClient).not.toHaveBeenCalled();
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

  it.each([
    [
      "is refused",
      () =>
        Response.json(
          { code: "42501", message: "permission denied for function" },
          { status: 403 },
        ),
      "42501",
    ],
    [
      "answers a shape this release doesn't know",
      () => Response.json([{ fund_id: ORG_GENERAL, gift_count: "one" }]),
      null,
    ],
  ])(
    "answers every fund with its giving when only the awaiting-review read %s, marks those figures missing, and reports it",
    async (_label, awaitingReview, code) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      funds.select("staff", TENANT, givingTables(), false, awaitingReview);

      const response = await getSummary(summaryRequest());
      expect(response.status).toBe(200);
      const body = summaryFunds.parse(await response.json());

      expect(
        body.funds.map(({ id, netGivingCents, awaitingReview: review }) => ({
          id,
          netGivingCents,
          review,
        })),
      ).toEqual([
        { id: ORG_GENERAL, netGivingCents: 8500, review: null },
        { id: ORG_BUILDING, netGivingCents: 10_000, review: null },
        { id: ORG_MERCY, netGivingCents: null, review: null },
      ]);
      expect(logged).toHaveBeenCalledWith(
        "[admin.organization_funds.awaiting_review] Request failed",
        expect.objectContaining({ status: 200, code }),
      );
      logged.mockRestore();
    },
  );

  it("gives another organization's staff only their own funds", async () => {
    funds.select("staff", OTHER_TENANT);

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
    funds.select(member.role);

    const response = await mountedSummary(summaryRequest());
    expect(response.status).toBe(403);
    expect(scopedClient).not.toHaveBeenCalled();
    expect(serviceClient).not.toHaveBeenCalled();
  });

  it("refuses a staff member without admin.reports.view with 403: the server check is the only gate", async () => {
    withheld.add("admin.reports.view");
    funds.select("staff");
    const response = await getSummary(summaryRequest());
    expect(response.status).toBe(403);
    expect(scopedClient).not.toHaveBeenCalled();
  });

  it("passes the period to the shared aggregation", async () => {
    funds.select("staff");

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
      headers: funds.headers(),
    },
  );
}

const donationOf = (postedGiftId: keyof typeof POSTED_DONATION_IDS) =>
  POSTED_DONATION_IDS[postedGiftId];

describe("AL-2681 WP8d PR 2: the gift set behind /contributions?fundId= and the Organization funds chip", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    withheld.clear();
  });

  function asStaff(tables = givingTables(), tenantId = TENANT) {
    return funds.select("staff", tenantId, tables);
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

    expect(client.rpcCalls).toEqual(["staff_giving_report_snapshot"]);
    expect(client.fromCalls).toEqual(["funds"]);
    expect(serviceClient).not.toHaveBeenCalled();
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
    asStaff(givingTables(), OTHER_TENANT);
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

  it("FR-147: says there are too many gifts right now, and never asks for a period this read doesn't have, when the statement runs out of time", async () => {
    const sessionClient = createFakeSupabaseClient(async () =>
      Response.json(
        {
          code: "57014",
          message: "canceling statement due to statement timeout",
          details: null,
          hint: null,
        },
        { status: 400 },
      ),
    );

    await expect(
      buildOrganizationFundGifts({
        sessionClient,
        tenantId: TENANT,
        fundId: null,
      }),
    ).rejects.toMatchObject({
      status: 422,
      message:
        "There are too many gifts to add up right now. Try again in a few minutes.",
    });
  });

  const importedOrgGift = () => ({
    ...givingTables(),
    posted_gifts: POSTED_GIFTS.map((gift) =>
      gift.id === POSTED_ORG_GIFT ? { ...gift, donation_id: null } : gift,
    ),
  });

  it("names an imported gift by its own id, so the set is complete", async () => {
    asStaff(importedOrgGift());

    const response = await getGifts(giftsRequest(`?fundId=${ORG_GENERAL}`));
    const body = fundGifts.parse(await response.json());
    expect(body.donationIds).toEqual([LEGACY_SPLIT.id, POSTED_ORG_GIFT]);
    expect(body.giftCount).toBe(2);
    expect(body.completeness.complete).toBe(true);
  });

  it("says the set is incomplete while the database counts an imported gift without naming it", async () => {
    const gifts = await buildOrganizationFundGifts({
      tenantId: TENANT,
      fundId: ORG_GENERAL,
      sessionClient: createFakeSupabaseClient(async (input, init) => {
        if (postgrestRequestUrl(input).pathname.endsWith("/funds")) {
          return Response.json(FUNDS.filter((fund) => fund.id === ORG_GENERAL));
        }

        const { document } = staffReportDocument(
          ownRows(importedOrgGift(), TENANT),
          await parsePostgrestJsonBody(init, z.json()),
          { seesGivers: true },
        );

        return Response.json({
          ...document,
          members: { ...document.members, posted_gift_ids: undefined },
        });
      }),
    });

    expect(gifts.donationIds).toEqual([LEGACY_SPLIT.id]);
    expect(gifts.giftCount).toBe(2);
    expect(gifts.completeness.complete).toBe(false);
  });

  it.each([
    ["a missionary", { role: "missionary" as const, staffRole: undefined }],
    ["a donor", { role: "donor" as const, staffRole: undefined }],
  ])("refuses %s with 403 before any session read", async (_label, member) => {
    funds.select(member.role);

    const response = await mountedGifts(giftsRequest(`?fundId=${ORG_GENERAL}`));
    expect(response.status).toBe(403);
    expect(scopedClient).not.toHaveBeenCalled();
    expect(serviceClient).not.toHaveBeenCalled();
  });

  it("refuses staff without admin.reports.view with 403", async () => {
    withheld.add("admin.reports.view");
    const client = asStaff();
    const response = await getGifts(giftsRequest(`?fundId=${ORG_GENERAL}`));
    expect(response.status).toBe(403);
    expect(client.rpcCalls).toEqual([]);
    expect(client.fromCalls).toEqual([]);
  });

  it("refuses a caller without admin.gifts.manage with 403 in the handler's own check, before any read", async () => {
    const client = funds.select("missionary");

    const response = await getGiftsWithoutWrapperCheck(
      giftsRequest(`?fundId=${ORG_GENERAL}`),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: "Forbidden: requires admin.gifts.manage",
    });
    expect(client.rpcCalls).toEqual([]);
    expect(client.fromCalls).toEqual([]);
  });
});

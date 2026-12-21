import path from "node:path";

import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  compileVirtualFixture,
  lineRangeForFunction,
} from "../../database/generated-client-fixture";
import { resolveDonorPortalContext } from "../../../../../packages/api/src/donor-portal/service";
import { ApiHttpError } from "../../../../../packages/api/src/shared/api-http-error";
import { toApiHttpError } from "../../../../../packages/api/src/shared/http-errors";
import {
  GIFT_LINES_PAGE,
  POSTED_LINES_PAGE,
  loadGiftHolds,
  loadLineBasedGiftLines,
  loadOpenAttributionHeldDonationIds,
  loadPostedEffectiveLinesForMissionary,
  loadPostedEffectiveLinesForStaff,
  loadPostedEffectiveLinesForTenant,
  loadPostedGiftAnonymityForStaff,
  loadStaffGiftHolds,
} from "../../../../../packages/api/src/shared/line-based-gifts";
import {
  confirmPlatformOperator,
  parsePlatformOperatorSession,
} from "../../../../../packages/api/src/shared/platform-operator";
import {
  TENANT_MEMBER_PAGE_SIZE,
  isTenantMemberProfile,
  listTenantMembers,
  parseTenantMemberRows,
  tenantMemberProfileIds,
} from "../../../../../packages/api/src/shared/tenant-members";
import { inventory } from "../../../../../scripts/verify/supabase-client-inventory.mts";
import { fakeServiceClient } from "../../../../fixtures/fake-service-client";

import type { Database, Json } from "@asym/database/types";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../..");

type RecordedRequest = {
  method: string;
  pathname: string;
  searchParams: URLSearchParams;
  headers: Headers;
  bodyText: string | null;
};

type FetchResponder = (
  request: RecordedRequest,
) => Response | Promise<Response>;

function createTypedTestClient(responder: FetchResponder) {
  const requests: RecordedRequest[] = [];

  const customFetch: typeof fetch = async (input, init) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    const url = new URL(rawUrl);
    const headers = new Headers(init?.headers);
    const method = init?.method ?? "GET";

    const bodyText =
      init?.body !== undefined && init.body !== null
        ? await new Response(init.body).text()
        : null;

    const recorded: RecordedRequest = {
      method,
      pathname: url.pathname,
      searchParams: url.searchParams,
      headers,
      bodyText,
    };

    requests.push(recorded);

    return await responder(recorded);
  };

  const client = createClient<Database>(
    "http://127.0.0.1:54321",
    "test-anon-key",
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
      global: {
        fetch: customFetch,
      },
    },
  );

  return { client, requests };
}

function jsonResponse(payload: Json, status = 200): Response {
  return Response.json(payload, {
    status,
    headers: { "content-type": "application/json" },
  });
}

function postgrestError(
  status: number,
  body: {
    code?: string;
    message: string;
    hint?: string | null;
    details?: string | null;
  },
): Response {
  return jsonResponse(body, status);
}

function parsedRequestBody(request: RecordedRequest | undefined): Json {
  return z.json().parse(JSON.parse(request?.bodyText ?? "null"));
}

describe("AL-2728 shared database read contracts", () => {
  it("compiles the shared typed reads cleanly and rejects wrong projections, field types, and wrong clients", () => {
    const fixture = `
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { Database, Json } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  loadGiftHolds,
  loadLineBasedGiftLines,
  loadOpenAttributionHeldDonationIds,
  loadPostedEffectiveLinesForMissionary,
  loadPostedEffectiveLinesForStaff,
  loadPostedEffectiveLinesForTenant,
  loadPostedGiftAnonymityForStaff,
  loadStaffGiftHolds,
} from "../../../../../packages/api/src/shared/line-based-gifts";
import {
  confirmPlatformOperator,
  parsePlatformOperatorSession,
} from "../../../../../packages/api/src/shared/platform-operator";
import { findOwnDonor } from "../../../../../packages/api/src/shared/queries";
import type { RequestSessionClient } from "../../../../../packages/api/src/shared/request-session-client";
import {
  isTenantMemberProfile,
  listTenantMembers,
  parseTenantMemberRows,
  tenantMemberProfileIds,
} from "../../../../../packages/api/src/shared/tenant-members";

export async function positiveControl(
  admin: AdminSupabaseClient,
  session: RequestSessionClient,
  client: SupabaseClient<Database>,
  request: Request,
) {
  const login = { userId: "u1", tenantId: "t1" };
  const own = await findOwnDonor(session, login);
  const id: string | null = own.status === "found" ? own.donor.id : null;
  const flags = await findOwnDonor(admin, login, "id, do_not_email");
  const optedOut: boolean | null = flags.status === "found" ? flags.donor.do_not_email : null;
  const giftLines = await loadLineBasedGiftLines(admin, "t1", ["d1"]);
  const staffLines = await loadPostedEffectiveLinesForStaff(session, {
    donorId: "donor-1",
    dateFrom: "2026-01-01",
  });
  const missionaryLines = await loadPostedEffectiveLinesForMissionary(session, {
    dateFrom: "2026-01-01",
  });
  const tenantLines = await loadPostedEffectiveLinesForTenant(admin, {
    tenantId: "t1",
    missionaryId: "m1",
  });
  const anonymity = await loadPostedGiftAnonymityForStaff(session, ["pg-1"]);
  const heldIds = await loadOpenAttributionHeldDonationIds(admin, "t1", ["d1"]);
  const holds = await loadGiftHolds(admin, "t1", "sg-1");
  const staffHolds = await loadStaffGiftHolds(session, "sg-1");
  const members = await listTenantMembers(admin, "t1", {
    role: "staff",
    tenantAdmin: true,
  });
  const memberIds = await tenantMemberProfileIds(admin, "t1", ["p1"]);
  const isMember = await isTenantMemberProfile(admin, "t1", "p1");
  const isOp = await confirmPlatformOperator({
    request,
    userId: "u1",
    scope: null,
    client: session,
  });

  const rawLines = await client.rpc("line_based_gift_lines", {
    p_tenant_id: "t1",
    p_donation_ids: ["d1"],
  });
  const typedLines:
    | { donation_id: string; amount: number; is_fee_cover: boolean }[]
    | null = rawLines.data;

  const rawHolds = await client
    .from("staged_gift_holds")
    .select("id, reason, created_at, resolved_at, resolution_reason");
  const typedHolds:
    | {
        id: string;
        reason: string;
        created_at: string;
        resolved_at: string | null;
        resolution_reason: string | null;
      }[]
    | null = rawHolds.data;

  const rawAttribution = await client
    .from("staged_gift_holds")
    .select("donation_id");
  const typedAttribution: { donation_id: string }[] | null =
    rawAttribution.data;

  const rawOp = await client.rpc("platform_operator_session");
  const typedOp: Json = rawOp.data;
  const parsedOp = parsePlatformOperatorSession({ data: typedOp, error: null });
  const parsedMembers = parseTenantMemberRows({ data: [], error: null });

  return {
    id,
    optedOut,
    giftLines,
    staffLines,
    missionaryLines,
    tenantLines,
    anonymity,
    heldIds,
    holds,
    staffHolds,
    members,
    memberIds,
    isMember,
    isOp,
    typedLines,
    typedHolds,
    typedAttribution,
    parsedOp,
    parsedMembers,
  };
}

export function negOwnDonorClaim(client: AdminSupabaseClient) {
  return findOwnDonor<{ fabricated: number }>(client, { userId: "u", tenantId: "t" }, "id");
}

export async function negOwnDonorField(client: AdminSupabaseClient) {
  const row = await findOwnDonor(client, { userId: "u", tenantId: "t" }, "id, email");
  return row.status === "found" ? row.donor.do_not_email : null;
}

export async function negOwnDonorDefault(client: RequestSessionClient) {
  const row = await findOwnDonor(client, { userId: "u", tenantId: "t" });
  return row.status === "found" ? row.donor.email : null;
}

export function negOwnDonorClient(client: Pick<RequestSessionClient, "rpc">) {
  return findOwnDonor(client, { userId: "u", tenantId: "t" });
}

export async function negOwnDonorTenant(client: RequestSessionClient) {
  const row = await findOwnDonor(client, { userId: "u", tenantId: "t" }, "id, tenant_id");
  const tenant: string = row.status === "found" ? row.donor.tenant_id : "none";
  return tenant;
}

export async function negLineBasedGiftLinesWrongClient(
  tableOnly: Pick<AdminSupabaseClient, "from">,
) {
  return await loadLineBasedGiftLines(tableOnly, "t1", ["d1"]);
}

export async function negLineBasedGiftLinesWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("line_based_gift_lines", {
    p_tenant_id: "t1",
    p_donation_ids: ["d1"],
  });
  const bad: { donation_id: string; amount: string }[] | null = data;
  return bad;
}

export async function negPostedStaffLinesWrongClient(
  tableOnly: Pick<AdminSupabaseClient, "from">,
) {
  return await loadPostedEffectiveLinesForStaff(tableOnly);
}

export async function negPostedStaffLinesWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("posted_gift_effective_lines_for_staff", {});
  const bad: { posted_gift_id: string; effective_amount_cents: string }[] | null =
    data;
  return bad;
}

export async function negMissionaryPostedLinesWrongClient(
  tableOnly: Pick<AdminSupabaseClient, "from">,
) {
  return await loadPostedEffectiveLinesForMissionary(tableOnly);
}

export async function negMissionaryPostedLinesWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("missionary_posted_effective_lines", {});
  const bad: { posted_gift_id: string; is_anonymous: string }[] | null = data;
  return bad;
}

export async function negTenantPostedLinesWrongClient(
  tableOnly: Pick<AdminSupabaseClient, "from">,
) {
  return await loadPostedEffectiveLinesForTenant(tableOnly, { tenantId: "t1" });
}

export async function negTenantPostedLinesWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("posted_gift_effective_lines_for_tenant", {
    p_tenant_id: "t1",
  });
  const bad: { posted_gift_id: string; fee_cover_amount_cents: string }[] | null =
    data;
  return bad;
}

export async function negPostedAnonymityWrongClient(
  tableOnly: Pick<AdminSupabaseClient, "from">,
) {
  return await loadPostedGiftAnonymityForStaff(tableOnly, ["pg-1"]);
}

export async function negPostedAnonymityWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("posted_gift_anonymity_for_staff", {
    p_posted_gift_ids: ["pg-1"],
  });
  const bad: { posted_gift_id: string; is_anonymous: number }[] | null = data;
  return bad;
}

export async function negAttributionHoldsWrongClient(
  rpcOnly: Pick<AdminSupabaseClient, "rpc">,
) {
  return await loadOpenAttributionHeldDonationIds(rpcOnly, "t1", ["d1"]);
}

export async function negAttributionHoldsWrongProjection(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.from("staged_gift_holds").select("id");
  const bad: { donation_id: string }[] | null = data;
  return bad;
}

export async function negGiftHoldsWrongClient(
  rpcOnly: Pick<AdminSupabaseClient, "rpc">,
) {
  return await loadGiftHolds(rpcOnly, "t1", "sg-1");
}

export async function negGiftHoldsWrongProjection(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.from("staged_gift_holds").select("id, reason");
  const bad:
    | {
        id: string;
        reason: string;
        created_at: string;
        resolved_at: string | null;
        resolution_reason: string | null;
      }[]
    | null = data;
  return bad;
}

export async function negStaffGiftHoldsWrongClient(
  tableOnly: Pick<AdminSupabaseClient, "from">,
) {
  return await loadStaffGiftHolds(tableOnly, "sg-1");
}

export async function negStaffGiftHoldsWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("staff_staged_gift_holds", {
    p_staged_gift_id: "sg-1",
  });
  const bad: { id: string; created_at: number }[] | null = data;
  return bad;
}

export async function negTenantMembersWrongClient() {
  return await listTenantMembers({ rpc: "not-a-function" }, "t1");
}

export async function negTenantMembersWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("tenant_member_profiles", {
    p_tenant_id: "t1",
  });
  const bad: { membership_id: string; is_tenant_admin: string }[] | null = data;
  return bad;
}

export async function negPlatformOperatorWrongClient(request: Request) {
  return await confirmPlatformOperator({
    request,
    userId: "op-1",
    scope: null,
    client: {
      rpc: async (_fn: "other_rpc") => ({ data: null, error: null }),
    },
  });
}

export async function negPlatformOperatorRawJsonWithoutParsing(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("platform_operator_session");
  const bad: { operator_id: string } = data;
  return bad;
}
`;

    const { diagnostics, sourceFile } = compileVirtualFixture(
      fixture,
      "tests/unit/packages/api/shared/__shared_db_reads_fixture__.ts",
    );

    const positiveRange = lineRangeForFunction(sourceFile, "positiveControl");

    const positiveDiagnostics = diagnostics.filter(
      (diag) =>
        diag.line >= positiveRange.startLine &&
        diag.line <= positiveRange.endLine,
    );

    expect(positiveDiagnostics).toEqual([]);

    const donorCases = [
      ["negOwnDonorClaim", 2344, "string"],
      ["negOwnDonorField", 2339, "do_not_email"],
      ["negOwnDonorDefault", 2339, "email"],
      ["negOwnDonorClient", 2345, "from"],
      ["negOwnDonorTenant", 2322, "null"],
    ] as const;

    for (const [fnName, code, cause] of donorCases) {
      const range = lineRangeForFunction(sourceFile, fnName);

      const matching = diagnostics.filter(
        (diag) => diag.line >= range.startLine && diag.line <= range.endLine,
      );

      expect(
        matching.map((diag) => diag.code),
        fnName,
      ).toEqual([code]);
      expect(matching[0]?.message, fnName).toContain(cause);
    }

    const negativeCases = [
      "negLineBasedGiftLinesWrongClient",
      "negLineBasedGiftLinesWrongField",
      "negPostedStaffLinesWrongClient",
      "negPostedStaffLinesWrongField",
      "negMissionaryPostedLinesWrongClient",
      "negMissionaryPostedLinesWrongField",
      "negTenantPostedLinesWrongClient",
      "negTenantPostedLinesWrongField",
      "negPostedAnonymityWrongClient",
      "negPostedAnonymityWrongField",
      "negAttributionHoldsWrongClient",
      "negAttributionHoldsWrongProjection",
      "negGiftHoldsWrongClient",
      "negGiftHoldsWrongProjection",
      "negStaffGiftHoldsWrongClient",
      "negStaffGiftHoldsWrongField",
      "negTenantMembersWrongClient",
      "negTenantMembersWrongField",
      "negPlatformOperatorWrongClient",
      "negPlatformOperatorRawJsonWithoutParsing",
    ];

    for (const fnName of negativeCases) {
      const range = lineRangeForFunction(sourceFile, fnName);

      const matching = diagnostics.filter(
        (diag) => diag.line >= range.startLine && diag.line <= range.endLine,
      );

      expect(
        matching.some((diag) => diag.code === 2322 || diag.code === 2345),
        `Expected TS2322/TS2345 diagnostic inside ${fnName}, got: ${JSON.stringify(matching)}`,
      ).toBe(true);
    }
  }, 30_000);

  it("removes all structural and untyped read assertions from the three owned shared modules in the Supabase inventory", () => {
    const sites = inventory(REPO_ROOT, [
      "packages/api/src/shared/line-based-gifts.ts",
      "packages/api/src/shared/tenant-members.ts",
      "packages/api/src/shared/platform-operator.ts",
    ]);

    expect(sites.filter((site) => site.kind === "assertion")).toEqual([]);
    expect(
      sites.filter(
        (site) => site.database === "structural" || site.database === "untyped",
      ),
    ).toEqual([]);
    expect(
      sites.some(
        (site) =>
          site.file === "packages/api/src/shared/platform-operator.ts" &&
          site.kind === "call" &&
          site.name === "createRequestSessionClient" &&
          site.database === "generated",
      ),
    ).toBe(true);
  }, 30_000);

  describe("donor portal profile and tenant-bound projection", () => {
    function portalClient(returnedTenant: string | null) {
      return createTypedTestClient(({ pathname }) => {
        switch (pathname) {
          case "/rest/v1/profiles": {
            return jsonResponse({
              id: "profile-1",
              user_id: "login-1",
              display_name: "Reader",
            });
          }

          case "/rest/v1/account_links": {
            return jsonResponse([{ party_id: "party-1" }]);
          }

          case "/rest/v1/donors": {
            return jsonResponse([
              {
                id: "donor-1",
                tenant_id: returnedTenant,
                giving_preferences: ["legacy"],
              },
            ]);
          }

          default: {
            throw new Error("Unexpected donor portal request");
          }
        }
      });
    }

    it("keeps the stored preferences as JSON until the snapshot projects them", async () => {
      const { client, requests } = portalClient("tenant-1");

      await expect(
        resolveDonorPortalContext(client, "profile-1", "tenant-1"),
      ).resolves.toStrictEqual({
        profile: { id: "profile-1", display_name: "Reader" },
        donor: {
          id: "donor-1",
          tenant_id: "tenant-1",
          giving_preferences: ["legacy"],
        },
        loginId: "login-1",
      });
      expect(
        requests.map(({ method, pathname, searchParams }) => [
          method,
          pathname,
          Object.fromEntries(searchParams),
        ]),
      ).toStrictEqual([
        [
          "GET",
          "/rest/v1/profiles",
          {
            select:
              "id,email,first_name,last_name,full_name,display_name,phone,avatar_url,user_id",
            id: "eq.profile-1",
          },
        ],
        [
          "GET",
          "/rest/v1/account_links",
          {
            select: "party_id",
            tenant_id: "eq.tenant-1",
            user_id: "eq.login-1",
          },
        ],
        [
          "GET",
          "/rest/v1/donors",
          {
            select:
              "id,tenant_id,name,email,phone,mobile,preferred_contact,avatar_url,location,status,giving_preferences,total_given,first_gift_date,last_gift_date,last_gift_amount,gift_count,frequency,joined_date,receipt_email_frequency,default_update_frequency,preferred_language,do_not_contact,do_not_email,has_active_pledge,stripe_customer_id,address",
            tenant_id: "eq.tenant-1",
            party_id: "eq.party-1",
            limit: "2",
          },
        ],
      ]);
    });

    it.each([null, "tenant-2"])(
      "refuses an inconsistent tenant value %j returned for the caller's donor",
      async (returnedTenant) => {
        const { client } = portalClient(returnedTenant);
        await expect(
          resolveDonorPortalContext(client, "profile-1", "tenant-1"),
        ).rejects.toMatchObject({
          status: 404,
          message: "Donor record not found",
        });
      },
    );
  });

  describe("line-based-gifts runtime contracts on typed Supabase clients", () => {
    const maskedLine = {
      tenant_id: "tenant-a",
      posted_gift_id: "pg-masked",
      donor_id: null,
      fund_id: null,
      missionary_id: "worker-1",
      legal_entity_id: "le-1",
      gift_date: "2026-11-11",
      currency: "usd",
      recorded_outside_asym: false,
      is_anonymous: true,
      posted_at: "2026-11-11T15:00:00Z",
      donation_id: null,
    };

    it("retains the SQL null for a masked donor on staff and tenant reports", async () => {
      const { client } = createTypedTestClient(() =>
        jsonResponse([{ ...maskedLine, effective_amount_cents: 1000 }]),
      );

      const staff = await loadPostedEffectiveLinesForStaff(client, {
        missionaryId: "worker-1",
      });

      const tenant = await loadPostedEffectiveLinesForTenant(client, {
        tenantId: "tenant-a",
        missionaryId: "worker-1",
      });

      expect(staff.map((line) => line.donor_id)).toEqual([null]);
      expect(tenant.map((line) => line.donor_id)).toEqual([null]);
      expect(tenant.map((line) => line.is_anonymous)).toEqual([true]);
    });

    it("rejects non-string lookup IDs in the returned anonymity and hold lists", async () => {
      const { client } = createTypedTestClient(() =>
        jsonResponse([
          { posted_gift_id: 17, donation_id: 17, is_anonymous: false },
          { posted_gift_id: "id", donation_id: "id", is_anonymous: true },
        ]),
      );

      await expect(
        loadPostedGiftAnonymityForStaff(client, ["id"]),
      ).resolves.toEqual(new Map([["id", true]]));
      await expect(
        loadOpenAttributionHeldDonationIds(client, "tenant-a", ["id"]),
      ).resolves.toEqual(new Set(["id"]));
    });

    it.each([
      ["null", { amount: null }, { effective_amount_cents: null }],
      ["missing", {}, {}],
      [
        "non-numeric",
        { amount: "not-a-number" },
        { effective_amount_cents: "not-a-number" },
      ],
    ] as const)(
      "rejects %s amounts instead of reporting incomplete financial results",
      async (_name, gift, posted) => {
        const { client } = createTypedTestClient(() =>
          jsonResponse([
            {
              donation_id: "don-bad",
              line_number: 1,
              fund_id: "fund-1",
              fund_name: "General",
              missionary_id: null,
              worker_public_name: null,
              is_fee_cover: false,
              ...gift,
            },
          ]),
        );

        const { client: postedClient } = createTypedTestClient(() =>
          jsonResponse([{ ...maskedLine, ...posted }]),
        );

        const giftRead = loadLineBasedGiftLines(client, "tenant-a", [
          "don-bad",
        ]);

        await expect(giftRead).rejects.toThrow(TypeError);
        await expect(giftRead.catch(toApiHttpError)).resolves.toMatchObject({
          status: 500,
        });

        const staffRead = loadPostedEffectiveLinesForStaff(postedClient);
        await expect(staffRead).rejects.toThrow(TypeError);
        await expect(staffRead.catch(toApiHttpError)).resolves.toMatchObject({
          status: 500,
        });
      },
    );

    it.each([
      { fee: null, expected: 0 },
      { fee: 0, expected: 0 },
      { fee: "-150", expected: -150 },
    ])(
      "keeps the fee-cover amount $fee in cents",
      async ({ fee, expected }) => {
        const { client } = createTypedTestClient(() =>
          jsonResponse([
            {
              ...maskedLine,
              effective_amount_cents: 1000,
              fee_cover_amount_cents: fee,
            },
          ]),
        );

        const lines = await loadPostedEffectiveLinesForTenant(client, {
          tenantId: "tenant-a",
        });

        expect(lines.map((line) => line.fee_cover_amount_cents)).toEqual([
          expected,
        ]);
      },
    );

    it("reports a malformed fee cover as a database failure", async () => {
      const { client } = createTypedTestClient(() =>
        jsonResponse([
          {
            ...maskedLine,
            effective_amount_cents: 1000,
            fee_cover_amount_cents: "not-a-number",
          },
        ]),
      );

      const read = loadPostedEffectiveLinesForTenant(client, {
        tenantId: "tenant-a",
      });

      await expect(read).rejects.toThrow(TypeError);
      await expect(read.catch(toApiHttpError)).resolves.toMatchObject({
        status: 500,
      });
    });

    it("loadLineBasedGiftLines preserves paging, ordering, tenant args, nullable designations and zero/negative/bigint amounts, and error propagation", async () => {
      const page1: Json = Array.from(
        { length: GIFT_LINES_PAGE },
        (_, index) => ({
          donation_id: `don-${Math.floor(index / 2)}`,
          line_number: (index % 2) + 1,
          fund_id: index % 2 === 0 ? "fund-1" : null,
          fund_name: index % 2 === 0 ? "General" : null,
          missionary_id: index % 2 === 0 ? null : "worker-1",
          worker_public_name: index % 2 === 0 ? null : "Field Worker",
          is_fee_cover: false,
          amount: [0, -250][index] ?? "500",
        }),
      );

      const page2: Json = [
        {
          donation_id: "don-last",
          line_number: 1,
          fund_id: "fund-fee",
          fund_name: "Fee Cover",
          missionary_id: null,
          worker_public_name: null,
          is_fee_cover: true,
          amount: 300,
        },
      ];

      const pages: Json[] = [page1, page2];

      const { client, requests } = createTypedTestClient((req) => {
        if (req.pathname === "/rest/v1/rpc/line_based_gift_lines") {
          return jsonResponse(pages.shift() ?? []);
        }

        return postgrestError(404, { message: `unexpected ${req.pathname}` });
      });

      const empty = await loadLineBasedGiftLines(client, "tenant-a", []);
      expect(empty.size).toBe(0);
      expect(requests).toHaveLength(0);

      const loaded = await loadLineBasedGiftLines(client, "tenant-a", [
        "don-0",
        "don-last",
      ]);

      expect(requests).toHaveLength(2);
      expect(parsedRequestBody(requests[0])).toEqual({
        p_tenant_id: "tenant-a",
        p_donation_ids: ["don-0", "don-last"],
      });
      expect(requests[0]?.searchParams.get("order")).toBe(
        "donation_id.asc,line_number.asc",
      );
      expect(requests[0]?.searchParams.get("offset")).toBe("0");
      expect(requests[0]?.searchParams.get("limit")).toBe(
        String(GIFT_LINES_PAGE),
      );
      expect(requests[1]?.searchParams.get("offset")).toBe(
        String(GIFT_LINES_PAGE),
      );
      expect(requests[1]?.searchParams.get("limit")).toBe(
        String(GIFT_LINES_PAGE),
      );

      expect(loaded.get("don-0")).toEqual([
        {
          donation_id: "don-0",
          line_number: 1,
          fund_id: "fund-1",
          fund_name: "General",
          missionary_id: null,
          worker_public_name: null,
          is_fee_cover: false,
          amount: 0,
        },
        {
          donation_id: "don-0",
          line_number: 2,
          fund_id: null,
          fund_name: null,
          missionary_id: "worker-1",
          worker_public_name: "Field Worker",
          is_fee_cover: false,
          amount: -250,
        },
      ]);
      expect(loaded.get("don-1")?.[0]?.amount).toBe(500);
      expect(loaded.get("don-last")).toEqual([
        {
          donation_id: "don-last",
          line_number: 1,
          fund_id: "fund-fee",
          fund_name: "Fee Cover",
          missionary_id: null,
          worker_public_name: null,
          is_fee_cover: true,
          amount: 300,
        },
      ]);

      const { client: failingClient } = createTypedTestClient(() =>
        postgrestError(500, { message: "line_based_gift_lines exploded" }),
      );

      await expect(
        loadLineBasedGiftLines(failingClient, "tenant-a", ["don-1"]),
      ).rejects.toThrow("line_based_gift_lines exploded");
    });

    it("loadPostedEffectiveLinesForStaff preserves filters, paging, zero/negative cents, null designations, optional posted_at, and ApiHttpError refusal", async () => {
      const page1: Json = Array.from(
        { length: POSTED_LINES_PAGE },
        (_, index) => ({
          tenant_id: "tenant-a",
          posted_gift_id: `pg-${index}`,
          fund_id: index === 0 ? null : "fund-1",
          missionary_id: index === 0 ? "worker-1" : null,
          legal_entity_id: "le-1",
          donor_id: "donor-1",
          gift_date: "2026-11-11",
          currency: "usd",
          effective_amount_cents: [0, -400][index] ?? 1000,
          recorded_outside_asym: index === 0,
          line_number: 1,
        }),
      );

      const page2: Json = [
        {
          tenant_id: "tenant-a",
          posted_gift_id: "pg-with-posted-at",
          fund_id: null,
          missionary_id: null,
          legal_entity_id: "le-1",
          donor_id: "donor-2",
          gift_date: "2026-11-10",
          currency: "eur",
          effective_amount_cents: "2500",
          recorded_outside_asym: false,
          posted_at: "2026-11-11T12:00:00.000Z",
          line_number: 1,
        },
      ];

      const pages: Json[] = [page1, page2];

      const { client, requests } = createTypedTestClient(() =>
        jsonResponse(pages.shift() ?? []),
      );

      const lines = await loadPostedEffectiveLinesForStaff(client, {
        donorId: "donor-1",
        fundId: null,
        missionaryId: "worker-1",
        dateFrom: "2026-01-01",
        dateTo: "2026-12-31",
      });

      expect(requests).toHaveLength(2);
      expect(requests[0]?.pathname).toBe(
        "/rest/v1/rpc/staff_posted_lines_page",
      );
      expect(parsedRequestBody(requests[0])).toEqual({
        p_donor_id: "donor-1",
        p_worker_id: "worker-1",
        p_from: "2026-01-01",
        p_to: "2026-12-31",
        p_take: POSTED_LINES_PAGE,
      });
      expect(parsedRequestBody(requests[1])).toEqual({
        p_donor_id: "donor-1",
        p_worker_id: "worker-1",
        p_from: "2026-01-01",
        p_to: "2026-12-31",
        p_after_date: "2026-11-11",
        p_after_gift_id: `pg-${POSTED_LINES_PAGE - 1}`,
        p_after_line: 1,
        p_take: POSTED_LINES_PAGE,
      });
      expect(lines).toHaveLength(POSTED_LINES_PAGE + 1);
      expect(lines[0]).toEqual({
        tenant_id: "tenant-a",
        posted_gift_id: "pg-0",
        fund_id: null,
        missionary_id: "worker-1",
        legal_entity_id: "le-1",
        donor_id: "donor-1",
        gift_date: "2026-11-11",
        currency: "usd",
        effective_amount_cents: 0,
        recorded_outside_asym: true,
      });
      expect("posted_at" in (lines[0] ?? {})).toBe(false);
      expect(lines[1]?.effective_amount_cents).toBe(-400);
      expect(lines.at(-1)).toEqual({
        tenant_id: "tenant-a",
        posted_gift_id: "pg-with-posted-at",
        fund_id: null,
        missionary_id: null,
        legal_entity_id: "le-1",
        donor_id: "donor-2",
        gift_date: "2026-11-10",
        currency: "eur",
        effective_amount_cents: 2500,
        recorded_outside_asym: false,
        posted_at: "2026-11-11T12:00:00.000Z",
      });

      const { client: forbiddenClient } = createTypedTestClient(() =>
        postgrestError(403, {
          code: "42501",
          message: "permission denied",
        }),
      );

      await expect(
        loadPostedEffectiveLinesForStaff(forbiddenClient),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiHttpError && error.status === 403,
      );
    });

    it("loadPostedEffectiveLinesForMissionary preserves anonymous hidden donor, fail-closed anonymity, zero fee cover, and 409 worker hint", async () => {
      const { client, requests } = createTypedTestClient(() =>
        jsonResponse([
          {
            tenant_id: "tenant-a",
            posted_gift_id: "pg-anon",
            donation_id: null,
            fund_id: null,
            missionary_id: "worker-1",
            legal_entity_id: "le-1",
            donor_id: null,
            gift_date: "2026-11-12",
            currency: "usd",
            effective_amount_cents: 0,
            recorded_outside_asym: false,
            posted_at: null,
          },
          {
            tenant_id: "tenant-a",
            posted_gift_id: "pg-named",
            donation_id: "don-1",
            fund_id: null,
            missionary_id: "worker-1",
            legal_entity_id: "le-1",
            donor_id: "donor-1",
            is_anonymous: false,
            gift_date: "2026-11-13",
            currency: "usd",
            effective_amount_cents: 5000,
            fee_cover_amount_cents: 0,
            recorded_outside_asym: true,
            posted_at: "2026-11-13T10:00:00.000Z",
          },
        ]),
      );

      const lines = await loadPostedEffectiveLinesForMissionary(client, {
        dateFrom: "2026-11-01",
      });

      expect(requests[0]?.pathname).toBe(
        "/rest/v1/rpc/missionary_posted_effective_lines",
      );
      expect(parsedRequestBody(requests[0])).toEqual({
        p_date_from: "2026-11-01",
      });
      expect(lines).toEqual([
        {
          tenant_id: "tenant-a",
          posted_gift_id: "pg-anon",
          donation_id: null,
          fund_id: null,
          missionary_id: "worker-1",
          legal_entity_id: "le-1",
          donor_id: "",
          is_anonymous: true,
          gift_date: "2026-11-12",
          currency: "usd",
          effective_amount_cents: 0,
          fee_cover_amount_cents: 0,
          recorded_outside_asym: false,
          posted_at: "",
        },
        {
          tenant_id: "tenant-a",
          posted_gift_id: "pg-named",
          donation_id: "don-1",
          fund_id: null,
          missionary_id: "worker-1",
          legal_entity_id: "le-1",
          donor_id: "donor-1",
          is_anonymous: false,
          gift_date: "2026-11-13",
          currency: "usd",
          effective_amount_cents: 5000,
          fee_cover_amount_cents: 0,
          recorded_outside_asym: true,
          posted_at: "2026-11-13T10:00:00.000Z",
        },
      ]);

      const { client: notSetUpClient } = createTypedTestClient(() =>
        postgrestError(403, {
          code: "42501",
          hint: "worker_record_not_set_up",
          message: "worker record missing",
        }),
      );

      await expect(
        loadPostedEffectiveLinesForMissionary(notSetUpClient),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiHttpError &&
          error.status === 409 &&
          error.code === "WORKER_RECORD_NOT_SET_UP",
      );
    });

    it("loadPostedEffectiveLinesForTenant forwards p_tenant_id, preserves fail-closed anonymity and zero amounts, and throws on error", async () => {
      const { client, requests } = createTypedTestClient(() =>
        jsonResponse([
          {
            tenant_id: "tenant-a",
            posted_gift_id: "pg-1",
            donation_id: null,
            fund_id: "fund-1",
            missionary_id: null,
            legal_entity_id: "le-1",
            donor_id: "donor-1",
            gift_date: "2026-11-14",
            currency: "usd",
            effective_amount_cents: 0,
            recorded_outside_asym: false,
            posted_at: "2026-11-14T00:00:00.000Z",
          },
        ]),
      );

      const lines = await loadPostedEffectiveLinesForTenant(client, {
        tenantId: "tenant-a",
        fundId: "fund-1",
      });

      expect(requests[0]?.pathname).toBe(
        "/rest/v1/rpc/posted_gift_effective_lines_for_tenant",
      );
      expect(parsedRequestBody(requests[0])).toEqual({
        p_tenant_id: "tenant-a",
        p_fund_id: "fund-1",
      });
      expect(lines).toEqual([
        {
          tenant_id: "tenant-a",
          posted_gift_id: "pg-1",
          donation_id: null,
          fund_id: "fund-1",
          missionary_id: null,
          legal_entity_id: "le-1",
          donor_id: "donor-1",
          is_anonymous: true,
          gift_date: "2026-11-14",
          currency: "usd",
          effective_amount_cents: 0,
          fee_cover_amount_cents: 0,
          recorded_outside_asym: false,
          posted_at: "2026-11-14T00:00:00.000Z",
        },
      ]);

      const { client: failingClient } = createTypedTestClient(() =>
        postgrestError(500, { message: "tenant posted read failed" }),
      );

      await expect(
        loadPostedEffectiveLinesForTenant(failingClient, {
          tenantId: "tenant-a",
        }),
      ).rejects.toThrow("tenant posted read failed");
    });

    it("loadPostedGiftAnonymityForStaff chunks at 150 unique ids, fails closed on missing flag, and propagates errors", async () => {
      const ids = Array.from({ length: 151 }, (_, index) => `pg-${index}`);

      const { client, requests } = createTypedTestClient((req) => {
        const body = z
          .object({ p_posted_gift_ids: z.array(z.string()) })
          .parse(parsedRequestBody(req));

        return jsonResponse(
          body.p_posted_gift_ids.map((id, index) =>
            index === 1
              ? { posted_gift_id: id }
              : { posted_gift_id: id, is_anonymous: index !== 0 },
          ),
        );
      });

      const empty = await loadPostedGiftAnonymityForStaff(client, ["", ""]);
      expect(empty.size).toBe(0);
      expect(requests).toHaveLength(0);

      const result = await loadPostedGiftAnonymityForStaff(client, [
        ...ids,
        "pg-0",
        "",
      ]);

      expect(requests).toHaveLength(2);
      expect(result.size).toBe(151);
      expect(result.get("pg-0")).toBe(false);
      expect(result.get("pg-1")).toBe(true);
      expect(result.get("pg-2")).toBe(true);
      expect(result.get("pg-150")).toBe(false);

      const { client: failingClient } = createTypedTestClient(() =>
        postgrestError(500, { message: "anonymity rpc failed" }),
      );

      await expect(
        loadPostedGiftAnonymityForStaff(failingClient, ["pg-0"]),
      ).rejects.toThrow("anonymity rpc failed");
    });

    it("loadOpenAttributionHeldDonationIds scopes by tenant, open resolved_at, and attribution reasons only", async () => {
      const seededRows = [
        {
          tenant_id: "tenant-a",
          donation_id: "don-open-mismatch",
          reason: "name_mismatch",
          resolved_at: null,
        },
        {
          tenant_id: "tenant-a",
          donation_id: "don-open-dup",
          reason: "possible_duplicate",
          resolved_at: null,
        },
        {
          tenant_id: "tenant-a",
          donation_id: "don-resolved",
          reason: "name_mismatch",
          resolved_at: "2026-11-10T00:00:00.000Z",
        },
        {
          tenant_id: "tenant-a",
          donation_id: "don-other-reason",
          reason: "auto_post_failed",
          resolved_at: null,
        },
        {
          tenant_id: "tenant-b",
          donation_id: "don-other-tenant",
          reason: "name_mismatch",
          resolved_at: null,
        },
      ];

      const { client, requests } = createTypedTestClient((req) => {
        if (req.pathname !== "/rest/v1/staged_gift_holds") {
          return postgrestError(404, { message: `unexpected ${req.pathname}` });
        }

        const tenantParam = req.searchParams.get("tenant_id");
        const donationParam = req.searchParams.get("donation_id");
        const reasonParam = req.searchParams.get("reason");
        const resolvedParam = req.searchParams.get("resolved_at");

        const parseIn = (raw: string | null) =>
          raw?.startsWith("in.(") && raw.endsWith(")")
            ? raw.slice(4, -1).split(",")
            : [];

        const tenantValue = tenantParam?.replace(/^eq\./, "") ?? "";
        const donationSet = new Set(parseIn(donationParam));
        const reasonSet = new Set(parseIn(reasonParam));

        const matched = seededRows.flatMap((row) =>
          row.tenant_id === tenantValue &&
          donationSet.has(row.donation_id) &&
          reasonSet.has(row.reason) &&
          (resolvedParam !== "is.null" || row.resolved_at === null)
            ? [{ donation_id: row.donation_id }]
            : [],
        );

        return jsonResponse(matched);
      });

      const none = await loadOpenAttributionHeldDonationIds(
        client,
        "tenant-a",
        [],
      );

      expect(none.size).toBe(0);
      expect(requests).toHaveLength(0);

      const held = await loadOpenAttributionHeldDonationIds(
        client,
        "tenant-a",
        [
          "don-open-mismatch",
          "don-open-dup",
          "don-resolved",
          "don-other-reason",
          "don-other-tenant",
        ],
      );

      expect(requests).toHaveLength(1);
      expect(requests[0]?.searchParams.get("select")).toBe("donation_id");
      expect(requests[0]?.searchParams.get("tenant_id")).toBe("eq.tenant-a");
      expect(requests[0]?.searchParams.get("resolved_at")).toBe("is.null");
      expect([...held].sort()).toEqual(["don-open-dup", "don-open-mismatch"]);

      const { client: failingClient } = createTypedTestClient(() =>
        postgrestError(500, { message: "holds table unavailable" }),
      );

      await expect(
        loadOpenAttributionHeldDonationIds(failingClient, "tenant-a", [
          "don-1",
        ]),
      ).rejects.toThrow("holds table unavailable");
    });

    it("loadGiftHolds and loadStaffGiftHolds enforce tenant/gift scope, ascending order, hold labels, and nullable timestamps", async () => {
      const tableHolds = [
        {
          id: "h-2",
          tenant_id: "tenant-a",
          staged_gift_id: "sg-1",
          reason: "donor_legal_name_missing",
          created_at: "2026-12-03T10:00:00.000Z",
          resolved_at: "2026-12-04T10:00:00.000Z",
          resolution_reason: "added_legal_name",
        },
        {
          id: "h-1",
          tenant_id: "tenant-a",
          staged_gift_id: "sg-1",
          reason: "auto_post_failed",
          created_at: "2026-12-03T09:00:00.000Z",
          resolved_at: null,
          resolution_reason: null,
        },
        {
          id: "h-other-tenant",
          tenant_id: "tenant-b",
          staged_gift_id: "sg-1",
          reason: "auto_post_failed",
          created_at: "2026-12-03T08:00:00.000Z",
          resolved_at: null,
          resolution_reason: null,
        },
      ];

      const { client, requests } = createTypedTestClient((req) => {
        if (req.pathname === "/rest/v1/staged_gift_holds") {
          const tenantValue =
            req.searchParams.get("tenant_id")?.replace(/^eq\./, "") ?? "";

          const stagedGiftValue =
            req.searchParams.get("staged_gift_id")?.replace(/^eq\./, "") ?? "";

          const rows = tableHolds
            .filter(
              (row) =>
                row.tenant_id === tenantValue &&
                row.staged_gift_id === stagedGiftValue,
            )
            .sort((left, right) =>
              left.created_at.localeCompare(right.created_at),
            )
            .map(
              ({ id, reason, created_at, resolved_at, resolution_reason }) => ({
                id,
                reason,
                created_at,
                resolved_at,
                resolution_reason,
              }),
            );

          return jsonResponse(rows);
        }

        if (req.pathname === "/rest/v1/rpc/staff_staged_gift_holds") {
          return jsonResponse([
            {
              id: "sh-1",
              reason: "auto_post_failed",
              created_at: "2026-12-03T09:00:00.000Z",
              resolved_at: null,
              resolution_reason: null,
            },
            {
              id: "sh-2",
              reason: "constructor",
              created_at: "2026-12-03T11:00:00.000Z",
              resolved_at: "2026-12-03T12:00:00.000Z",
              resolution_reason: "cleared",
            },
          ]);
        }

        return postgrestError(404, { message: `unexpected ${req.pathname}` });
      });

      const holds = await loadGiftHolds(client, "tenant-a", "sg-1");
      expect(requests[0]?.searchParams.get("tenant_id")).toBe("eq.tenant-a");
      expect(requests[0]?.searchParams.get("staged_gift_id")).toBe("eq.sg-1");
      expect(requests[0]?.searchParams.get("order")).toBe("created_at.asc");
      expect(holds).toEqual([
        {
          id: "h-1",
          reason: "auto_post_failed",
          label: "Automatic posting failed. Review and post by hand.",
          createdAt: "2026-12-03T09:00:00.000Z",
          resolvedAt: null,
          resolutionReason: null,
        },
        {
          id: "h-2",
          reason: "donor_legal_name_missing",
          label:
            "Donor legal name is missing. Add the donor's legal name before posting.",
          createdAt: "2026-12-03T10:00:00.000Z",
          resolvedAt: "2026-12-04T10:00:00.000Z",
          resolutionReason: "added_legal_name",
        },
      ]);

      const staffHolds = await loadStaffGiftHolds(client, "sg-1");
      expect(parsedRequestBody(requests[1])).toEqual({
        p_staged_gift_id: "sg-1",
      });
      expect(staffHolds).toEqual([
        {
          id: "sh-1",
          reason: "auto_post_failed",
          label: "Automatic posting failed. Review and post by hand.",
          createdAt: "2026-12-03T09:00:00.000Z",
          resolvedAt: null,
          resolutionReason: null,
        },
        {
          id: "sh-2",
          reason: "constructor",
          label: null,
          createdAt: "2026-12-03T11:00:00.000Z",
          resolvedAt: "2026-12-03T12:00:00.000Z",
          resolutionReason: "cleared",
        },
      ]);

      const { client: failingClient } = createTypedTestClient(() =>
        postgrestError(403, {
          code: "42501",
          message: "Active staff assignment is required.",
        }),
      );

      await expect(
        loadGiftHolds(failingClient, "tenant-a", "sg-1"),
      ).rejects.toThrow("Active staff assignment is required.");
      await expect(loadStaffGiftHolds(failingClient, "sg-1")).rejects.toThrow(
        "Active staff assignment is required.",
      );
    });
  });

  describe("tenant-members runtime and parser boundary contracts", () => {
    it("isolates tenants, preserves legitimate null staff_role and role filters, and works with fakeServiceClient", async () => {
      const client = fakeServiceClient({
        memberships: [
          {
            id: "m-1",
            user_id: "u-donor",
            tenant_id: "tenant-a",
            role: "donor",
            staff_role: null,
            is_tenant_admin: false,
            is_active: true,
          },
          {
            id: "m-2",
            user_id: "u-staff",
            tenant_id: "tenant-a",
            role: "staff",
            staff_role: "finance",
            is_tenant_admin: true,
            is_active: true,
          },
          {
            id: "m-3",
            user_id: "u-revoked",
            tenant_id: "tenant-a",
            role: "missionary",
            staff_role: null,
            is_tenant_admin: false,
            is_active: false,
          },
          {
            id: "m-4",
            user_id: "u-other",
            tenant_id: "tenant-b",
            role: "staff",
            staff_role: "development",
            is_tenant_admin: true,
            is_active: true,
          },
        ],
        tables: {
          profiles: [
            { id: "p-donor", user_id: "u-donor" },
            { id: "p-staff", user_id: "u-staff" },
            { id: "p-revoked", user_id: "u-revoked" },
            { id: "p-other", user_id: "u-other" },
          ],
        },
      });

      const members = await listTenantMembers(client, "tenant-a");
      expect(members).toEqual([
        {
          membershipId: "m-1",
          userId: "u-donor",
          profileId: "p-donor",
          role: "donor",
          staffRole: null,
          isTenantAdmin: false,
          isLive: true,
        },
        {
          membershipId: "m-2",
          userId: "u-staff",
          profileId: "p-staff",
          role: "staff",
          staffRole: "finance",
          isTenantAdmin: true,
          isLive: true,
        },
      ]);

      await expect(
        isTenantMemberProfile(client, "tenant-a", "p-donor"),
      ).resolves.toBe(true);
      await expect(
        isTenantMemberProfile(client, "tenant-a", "p-other"),
      ).resolves.toBe(false);
      await expect(
        isTenantMemberProfile(client, "tenant-a", "p-revoked"),
      ).resolves.toBe(false);
      await expect(
        tenantMemberProfileIds(
          client,
          "tenant-a",
          ["p-revoked", null, undefined],
          { includeRevoked: true },
        ),
      ).resolves.toEqual(["p-revoked"]);
      await expect(
        listTenantMembers(client, "tenant-a", { profileIds: [] }),
      ).resolves.toEqual([]);
      await expect(
        listTenantMembers(client, "tenant-a", { userIds: [] }),
      ).resolves.toEqual([]);
    });

    it("sends exact nullable RPC args on a typed SupabaseClient, guards cursor loops, and rejects non-array or malformed member rows", async () => {
      const pages: Json[] = [
        [
          {
            membership_id: "m-1",
            user_id: "u-1",
            profile_id: "p-1",
            role: "donor",
            staff_role: null,
            is_tenant_admin: false,
            is_live: true,
          },
        ],
        [],
      ];

      const { client, requests } = createTypedTestClient(() =>
        jsonResponse(pages.shift() ?? []),
      );

      const loaded = await listTenantMembers(client, "tenant-a", {
        profileIds: ["p-1", "p-1"],
      });

      expect(loaded).toEqual([
        {
          membershipId: "m-1",
          userId: "u-1",
          profileId: "p-1",
          role: "donor",
          staffRole: null,
          isTenantAdmin: false,
          isLive: true,
        },
      ]);
      expect(parsedRequestBody(requests[0])).toEqual({
        p_tenant_id: "tenant-a",
        p_profile_ids: ["p-1"],
        p_user_ids: null,
        p_include_revoked: false,
        p_role: null,
        p_tenant_admin: null,
        p_after_membership_id: null,
        p_limit: TENANT_MEMBER_PAGE_SIZE,
      });
      expect(parsedRequestBody(requests[1])).toEqual({
        p_tenant_id: "tenant-a",
        p_profile_ids: ["p-1"],
        p_user_ids: null,
        p_include_revoked: false,
        p_role: null,
        p_tenant_admin: null,
        p_after_membership_id: "m-1",
        p_limit: TENANT_MEMBER_PAGE_SIZE,
      });

      const { client: repeatingClient } = createTypedTestClient(() =>
        jsonResponse([
          {
            membership_id: "m-stuck",
            user_id: "u-1",
            profile_id: "p-1",
            role: "donor",
            staff_role: null,
            is_tenant_admin: false,
            is_live: true,
          },
        ]),
      );

      await expect(
        listTenantMembers(repeatingClient, "tenant-a"),
      ).rejects.toThrow("tenant_member_profiles returned the same page twice");

      const { client: nonArrayClient } = createTypedTestClient(() =>
        jsonResponse({ not: "an-array" }),
      );

      await expect(
        listTenantMembers(nonArrayClient, "tenant-a"),
      ).rejects.toThrow("tenant_member_profiles returned a non-array result");

      expect(
        parseTenantMemberRows({
          error: null,
          data: [
            {
              membership_id: "m-1",
              user_id: "u-1",
              profile_id: "p-1",
              role: "staff",
              staff_role: null,
              is_tenant_admin: true,
              is_live: true,
            },
          ],
        }),
      ).toEqual([
        {
          membershipId: "m-1",
          userId: "u-1",
          profileId: "p-1",
          role: "staff",
          staffRole: null,
          isTenantAdmin: true,
          isLive: true,
        },
      ]);

      const malformedPayloads: Json[] = [
        [
          {
            membership_id: "m-bad-role",
            user_id: "u-1",
            profile_id: "p-1",
            role: "super_admin",
            staff_role: null,
            is_tenant_admin: true,
            is_live: true,
          },
        ],
        [
          {
            membership_id: "m-bad-subrole",
            user_id: "u-1",
            profile_id: "p-1",
            role: "staff",
            staff_role: "owner",
            is_tenant_admin: false,
            is_live: true,
          },
        ],
        [
          {
            membership_id: 123,
            user_id: "u-1",
            profile_id: "p-1",
            role: "donor",
            staff_role: null,
            is_tenant_admin: false,
            is_live: true,
          },
        ],
        [
          {
            membership_id: "m-bad-admin",
            user_id: "u-1",
            profile_id: "p-1",
            role: "staff",
            staff_role: "finance",
            is_tenant_admin: "true",
            is_live: true,
          },
        ],
      ];

      for (const payload of malformedPayloads) {
        expect(() =>
          parseTenantMemberRows({ data: payload, error: null }),
        ).toThrow("tenant_member_profiles returned an invalid member row");

        const { client: badRowClient } = createTypedTestClient(() =>
          jsonResponse(payload),
        );

        await expect(
          listTenantMembers(badRowClient, "tenant-a"),
        ).rejects.toThrow(
          "tenant_member_profiles returned an invalid member row",
        );
      }
    });
  });

  describe("platform-operator runtime and JSON boundary contracts", () => {
    it("validates platform_operator_session JSON on typed SupabaseClient and rejects wrong accounts, refusals, and malformed shapes", async () => {
      const sessionRequest = new Request("http://localhost/api/admin/eve", {
        headers: { authorization: "Bearer valid.jwt.token" },
      });

      const { client: validClient, requests } = createTypedTestClient(() =>
        jsonResponse({
          operator_id: "op-1",
          aal: "aal2",
          verified_at: "2026-12-15T00:00:00.000Z",
        }),
      );

      await expect(
        confirmPlatformOperator({
          request: sessionRequest,
          userId: "op-1",
          scope: null,
          client: validClient,
        }),
      ).resolves.toBe(true);
      expect(requests[0]?.pathname).toBe(
        "/rest/v1/rpc/platform_operator_session",
      );

      await expect(
        confirmPlatformOperator({
          request: sessionRequest,
          userId: "other-user",
          scope: null,
          client: validClient,
        }),
      ).resolves.toBe(false);

      const { client: noSessionClient, requests: noSessionRequests } =
        createTypedTestClient(() => jsonResponse({ operator_id: "op-1" }));

      await expect(
        confirmPlatformOperator({
          request: new Request("http://localhost/api/admin/eve"),
          userId: "op-1",
          scope: null,
          client: noSessionClient,
        }),
      ).resolves.toBe(false);
      expect(noSessionRequests).toHaveLength(0);

      const { client: refusedClient } = createTypedTestClient(() =>
        postgrestError(403, {
          code: "42501",
          message: "platform: the caller is not a platform operator",
        }),
      );

      await expect(
        confirmPlatformOperator({
          request: sessionRequest,
          userId: "op-1",
          scope: null,
          client: refusedClient,
        }),
      ).resolves.toBe(false);

      const { client: brokenClient } = createTypedTestClient(() =>
        postgrestError(500, {
          code: "PGRST202",
          message: "function missing",
        }),
      );

      await expect(
        confirmPlatformOperator({
          request: sessionRequest,
          userId: "op-1",
          scope: null,
          client: brokenClient,
        }),
      ).rejects.toThrow("The platform operator check failed: function missing");

      expect(
        parsePlatformOperatorSession({
          data: { operator_id: "op-1", aal: "aal2" },
          error: null,
        }),
      ).toEqual({ operatorId: "op-1" });

      const malformedPayloads: Json[] = [
        null,
        [],
        [{ operator_id: "op-1" }],
        "op-1",
        42,
        true,
        {},
        { operator_id: null },
        { operator_id: 123 },
        { user_id: "op-1" },
      ];

      for (const payload of malformedPayloads) {
        expect(
          parsePlatformOperatorSession({ data: payload, error: null }),
        ).toBeNull();

        const { client: badJsonClient } = createTypedTestClient(() =>
          jsonResponse(payload),
        );

        await expect(
          confirmPlatformOperator({
            request: sessionRequest,
            userId: "op-1",
            scope: null,
            client: badJsonClient,
          }),
        ).resolves.toBe(false);
      }
    });
  });
});

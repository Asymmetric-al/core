import { randomUUID } from "node:crypto";

import { createAuditLogger } from "@asym/lib/audit/logger";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { z } from "zod";

import {
  adminDatabase,
  claimsOfUser,
  dataApiClient,
  describeLive,
} from "./live-stack";
import { mintToken } from "./tokens";
import {
  effectiveContributionStatus,
  summarizeContributions,
} from "../../../apps/admin/app/(app)/contributions/hub-model";
import {
  GET as detailGET,
  POST as actionPOST,
} from "../../../packages/api/src/admin/contribution-operations/route";
import { sharedGiftStatus } from "../../../packages/api/src/admin/contribution-shared";
import { sharedContributionRowFieldsSchema } from "../../../packages/api/src/admin/contribution-shared/row-schema";
import { parseAdminContributionsParams } from "../../../packages/api/src/admin/contributions/query";
import {
  listAdminContributions,
  summarizeAdminContributions,
} from "../../../packages/api/src/admin/contributions/service";
import { getAdminCrmDonorDetail } from "../../../packages/api/src/admin/crm/detail/service";
import { staffAssignment } from "../../../packages/api/tests/fixtures/staff-person-communications";
import { listContributionNeedsAttention } from "../../../packages/api/src/admin/mission-control-tasks/store";
import { runWithOperationResources } from "../../../packages/api/src/shared/with-operation";
import { postingKit } from "../../unit/acceptance/issue-2681/donor-giving-posting-harness";
import type { Giver } from "../../unit/acceptance/issue-2681/donor-giving-posting-harness";
import { giftIntake } from "../../unit/acceptance/issue-2681/wp8a-rest1-harness";
import {
  role,
  staff,
} from "../../unit/acceptance/issue-2681/wp8a-rest2a-harness";

import type {
  JsonObject,
  SharedContributionRowFields,
} from "@asym/database/types";
import type pg from "pg";

const BASE = "http://gift-state-session.invalid";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-admin-client-fixture");
});

const sheetAnswer = z.looseObject({
  contribution: z.looseObject({
    shared: sharedContributionRowFieldsSchema,
    revision: z.string(),
    actionAvailability: z.array(z.unknown()),
    stagedGift: z
      .looseObject({
        reviewReason: z.string().nullable(),
        updatedAt: z.string(),
      })
      .nullable(),
  }),
});

const actionAnswer = z.looseObject({
  result: z.looseObject({
    canonicalContribution: z.looseObject({
      shared: z.looseObject({}),
      stagedGift: z.looseObject({}).nullable(),
      actionAvailability: z.array(z.looseObject({ actionType: z.string() })),
    }),
  }),
});

type Reader = Awaited<ReturnType<typeof staff>> & {
  token: string;
  client: ReturnType<typeof dataApiClient>;
};

type GiftName =
  | "waiting"
  | "posted"
  | "openDispute"
  | "lostAfterPosting"
  | "lostBeforePosting";

const STATE_FACTS = [
  "postingState",
  "receiptDue",
  "giftDatePending",
  "dispute",
] as const;

function facts(shared: SharedContributionRowFields) {
  return {
    status: sharedGiftStatus(shared),
    giftDate: shared.giftDate,
    ...Object.fromEntries(STATE_FACTS.map((fact) => [fact, shared[fact]])),
  };
}

describeLive(
  "AL-2671 FR-68, FR-77, FR-116: the list, the gift sheet, CRM, the totals and Tasks agree on a gift's state",
  (stack) => {
    const realFetch = globalThis.fetch;
    let db: pg.Client;
    let tenant = "";
    let otherTenant = "";
    let giver: Giver;
    let finance: Reader;
    let mobilizer: Reader;
    let financeB: Reader;

    const gifts: Record<GiftName, string> = {
      waiting: "",
      posted: "",
      openDispute: "",
      lostAfterPosting: "",
      lostBeforePosting: "",
    };

    let processing = "";

    async function signIn(
      who: Awaited<ReturnType<typeof staff>>,
    ): Promise<Reader> {
      const token = mintToken(
        await claimsOfUser(db, who.user),
        stack.jwtSecret,
      );

      return {
        ...who,
        token,
        client: dataApiClient(stack, token, {
          "x-asym-tenant": who.tenant,
          "x-asym-assignment": who.assignment,
        }),
      };
    }

    beforeAll(async () => {
      db = await adminDatabase(stack);
      const kit = postingKit(db);
      await db.query("BEGIN");

      try {
        const world = await kit.world();
        tenant = world.A.tenant;
        otherTenant = world.B.tenant;
        giver = await kit.giver(world.A);

        const stage = async (amount: number) =>
          await kit.stage(world.A, world.admin, {
            giver,
            lines: [{ amount }],
          });

        const waiting = await stage(1100);
        const posted = await stage(2300);
        const openDispute = await stage(4000);
        const lostAfterPosting = await stage(5000);
        const lostBeforePosting = await stage(7000);

        await kit.approve(posted);
        await kit.approve(openDispute);
        await kit.approve(lostAfterPosting);
        await kit.event(openDispute, "dispute", "needs_response", 1500);
        await kit.event(lostAfterPosting, "dispute", "lost", 5000);
        await kit.event(lostBeforePosting, "dispute", "lost", 7000);

        processing = (
          await giftIntake(db, world.A, {
            lines: [{ amount: 900 }],
            status: "processing",
          })
        ).donationId;
        gifts.waiting = waiting.donation;
        gifts.posted = posted.donation;
        gifts.openDispute = openDispute.donation;
        gifts.lostAfterPosting = lostAfterPosting.donation;
        gifts.lostBeforePosting = lostBeforePosting.donation;

        const financeUser = await staff(db, world.A, "finance");
        const mobilizerUser = await staff(db, world.A, "development");
        const financeBUser = await staff(db, world.B, "finance");
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET staff_role = 'mobilizer' WHERE id = $1",
          [mobilizerUser.assignment],
        );
        await db.query("COMMIT");

        finance = await signIn(financeUser);
        mobilizer = await signIn(mobilizerUser);
        financeB = await signIn(financeBUser);
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }

      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", BASE);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "gift-state-anon-key");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
    });

    afterAll(async () => {
      vi.unstubAllEnvs();
      await db?.end();
    });

    async function list(reader: Reader) {
      return (
        await listAdminContributions(
          reader.client,
          reader.tenant,
          parseAdminContributionsParams(new URLSearchParams("limit=100")),
        )
      ).rows;
    }

    async function listed(reader: Reader, donationId: string) {
      const row = (await list(reader)).find(({ id }) => id === donationId);

      if (!row) {
        throw new Error(`The list has no gift ${donationId}`);
      }

      return row;
    }

    async function crm(reader: Reader) {
      return await getAdminCrmDonorDetail({
        sessionClient: reader.client,
        tenantId: reader.tenant,
        assignment: staffAssignment(reader.tenant),
        donorId: giver.id,
        isTenantAdministrator: false,
        viewerCapabilities: [],
      });
    }

    async function crmRow(reader: Reader, name: GiftName) {
      const row = (await crm(reader)).giftHistory.find(
        ({ donationId }) => donationId === gifts[name],
      );

      if (!row) {
        throw new Error(`CRM has no ${name} gift`);
      }

      return row;
    }

    async function through(reader: Reader, call: () => Promise<Response>) {
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          const url = new URL(request.url);

          if (url.origin !== BASE) {
            throw new Error(`unexpected request ${url.origin}`);
          }

          if (url.pathname === "/auth/v1/user") {
            return Response.json({
              id: reader.user,
              aud: "authenticated",
              role: "authenticated",
              app_metadata: {},
              user_metadata: {},
            });
          }

          return await realFetch(
            new Request(
              `${stack.postgrestUrl}${url.pathname.slice("/rest/v1".length)}${url.search}`,
              request,
            ),
          );
        },
      );

      try {
        return await runWithOperationResources(
          {
            createAuditLogger,
            getAdminClient: () => ({
              client: null,
              error: "reads use the session only",
            }),
          },
          call,
        );
      } finally {
        vi.unstubAllGlobals();
      }
    }

    const staffHeaders = (reader: Reader) => ({
      authorization: `Bearer ${reader.token}`,
      "x-asym-tenant": reader.tenant,
      "x-asym-role-class": "staff",
    });

    const openSheet = (reader: Reader, donationId: string) =>
      through(reader, () =>
        detailGET(
          new NextRequest(
            `http://localhost/api/admin/contribution-operations/${donationId}`,
            { headers: staffHeaders(reader) },
          ),
          { params: Promise.resolve({ contributionId: donationId }) },
        ),
      );

    const act = (reader: Reader, body: JsonObject) =>
      through(reader, () =>
        actionPOST(
          new NextRequest(
            "http://localhost/api/admin/contribution-operations/actions",
            {
              method: "POST",
              headers: {
                ...staffHeaders(reader),
                "content-type": "application/json",
              },
              body: JSON.stringify(body),
            },
          ),
        ),
      );

    async function sheet(reader: Reader, donationId: string) {
      const response = await openSheet(reader, donationId);

      expect(response.status).toBe(200);

      return sheetAnswer.parse(await response.json()).contribution;
    }

    test.each([
      [
        "waiting",
        {
          status: "needs_review",
          postingState: "needs_review",
          receiptDue: "not_yet",
          giftDatePending: undefined,
          dispute: undefined,
        },
      ],
      [
        "posted",
        {
          status: "completed",
          postingState: "posted",
          giftDatePending: undefined,
          dispute: undefined,
        },
      ],
      [
        "openDispute",
        {
          status: "completed",
          postingState: "posted",
          dispute: { state: "open", amountCents: 1500, currencyCode: "USD" },
        },
      ],
      [
        "lostAfterPosting",
        {
          status: "reversed",
          postingState: "posted",
          receiptDue: "not_due",
          dispute: { state: "lost", amountCents: 5000, currencyCode: "USD" },
        },
      ],
      [
        "lostBeforePosting",
        {
          status: "reversed",
          postingState: "closed",
          receiptDue: "not_due",
          dispute: { state: "lost", amountCents: 7000, currencyCode: "USD" },
        },
      ],
    ] as const)(
      "finance reads the same state of the %s gift in the list, the sheet and CRM",
      async (name, expected) => {
        const row = await listed(finance, gifts[name]);
        const open = await sheet(finance, gifts[name]);
        const history = await crmRow(finance, name);

        expect(facts(row.shared)).toMatchObject(expected);
        expect(facts(open.shared)).toEqual(facts(row.shared));
        expect(facts(history.shared)).toEqual(facts(row.shared));
      },
    );

    test("a bank payment still in progress has no gift date yet, in the list and the sheet", async () => {
      const row = await listed(finance, processing);
      const open = await sheet(finance, processing);

      expect(facts(row.shared)).toMatchObject({
        status: "pending",
        giftDatePending: true,
        dispute: undefined,
      });
      expect(effectiveContributionStatus(row)).toBe("processing");
      expect(facts(open.shared)).toEqual(facts(row.shared));
    });

    test("a mobilizer never learns that a dispute exists, only that the gift was reversed", async () => {
      for (const name of [
        "openDispute",
        "lostAfterPosting",
        "lostBeforePosting",
      ] as const) {
        const row = await listed(mobilizer, gifts[name]);
        const open = await sheet(mobilizer, gifts[name]);
        const history = await crmRow(mobilizer, name);
        const status = name === "openDispute" ? "completed" : "reversed";

        for (const answer of [row, open, history]) {
          expect(answer.shared.dispute).toBeUndefined();
          expect(sharedGiftStatus(answer.shared)).toBe(status);
          expect(JSON.stringify(answer)).not.toMatch(/dispute/i);
        }
      }
    });

    test("the hub's Received and Pending equal the organization's totals", async () => {
      const [rows, totals] = await Promise.all([
        list(finance),
        summarizeAdminContributions(finance.client),
      ]);

      const summary = summarizeContributions(rows);

      expect(summary.received).toEqual([
        { currencyCode: "USD", cents: totals.totalReceived },
      ]);
      expect(summary.receivedCount).toBe(totals.successfulCount);
      expect(summary.pending).toEqual([
        { currencyCode: "USD", cents: totals.pendingAmount },
      ]);
      expect(summary.pendingCount).toBe(totals.pendingCount);
      expect(totals).toMatchObject({
        totalReceived: 6300,
        successfulCount: 2,
        pendingAmount: 2000,
        pendingCount: 2,
      });
    });

    test("Tasks list the gift under review once, by its reason in words, and no other gift", async () => {
      const { items } = await listContributionNeedsAttention({
        sessionClient: finance.client,
        tenantId: tenant,
      });

      const reviews = items.filter(
        (item) => item.issueType === "staged_gift_review",
      );

      expect(
        reviews.map(({ contributionId, summary }) => ({
          contributionId,
          summary,
        })),
      ).toEqual([
        {
          contributionId: gifts.waiting,
          summary: "Waiting for a finance review",
        },
      ]);
      expect(JSON.stringify(reviews)).not.toContain(giver.last);
    });

    test("another organization's finance sees none of these gifts, and the sheet answers not found", async () => {
      const ids = new Set<string>(Object.values(gifts));

      expect((await list(financeB)).some((row) => ids.has(row.id))).toBe(false);
      expect((await openSheet(financeB, gifts.openDispute)).status).toBe(404);

      const attention = await listContributionNeedsAttention({
        sessionClient: financeB.client,
        tenantId: otherTenant,
      });

      expect(
        attention.items.some((item) => ids.has(item.contributionId ?? "")),
      ).toBe(false);
    });

    test("the answer to an action says nothing about the gift that a fresh read of the sheet denies", async () => {
      const kit = postingKit(db);
      let approving = "";
      let reader: Reader;

      await db.query("BEGIN");

      try {
        const world = await kit.world();
        approving = (
          await kit.stage(world.A, world.admin, { lines: [{ amount: 1200 }] })
        ).donation;
        await role(db, null);
        await db.query("COMMIT");
        reader = await signIn(world.admin);
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }

      const before = await sheet(reader, approving);

      const response = await act(reader, {
        actionType: "approve_staged_gift",
        contributionId: approving,
        sourceSurface: "contribution_hub",
        reason: "Matched the bank record",
        confirmationToken: "confirmed",
        idempotencyKey: randomUUID(),
        expectedRevision: before.revision,
        expectedStagedGiftUpdatedAt: before.stagedGift?.updatedAt,
      });

      const body: unknown = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);

      const { canonicalContribution: answered } =
        actionAnswer.parse(body).result;

      const { actionAvailability, ...fields } = answered;
      const fresh = await sheet(reader, approving);

      expect(fresh.shared.receiptStatus).not.toBe("unavailable");
      expect(fresh).toMatchObject(fields);
      expect(fresh.actionAvailability).toEqual(
        expect.arrayContaining(actionAvailability),
      );
      expect(JSON.stringify(answered)).not.toMatch(/receiptStatus|unavailable/);
    });

    test("Tasks reaches the second page through PostgREST when two gifts share updated_at to the microsecond (AL-2671 FR-144)", async () => {
      const kit = postingKit(db);
      const SAME_US = "2026-12-22T02:00:00.123456+00:00";
      const NEWER_US = "2026-12-22T02:00:00.123457+00:00";
      const EARLIER_US = "2026-12-22T02:00:00.123455+00:00";

      const midpointUuid = (low: string, high: string) => {
        const mid =
          (BigInt(`0x${low.replaceAll("-", "")}`) +
            BigInt(`0x${high.replaceAll("-", "")}`)) /
          2n;

        const hex = mid.toString(16).padStart(32, "0");

        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      };

      let pageTenant = "";
      let pageFinance: Reader;
      let expectedContributions: string[] = [];

      await db.query("BEGIN");

      try {
        const world = await kit.world();
        pageTenant = world.A.tenant;
        const pageGiver = await kit.giver(world.A);

        const g1 = await kit.stage(world.A, world.admin, {
          giver: pageGiver,
          lines: [{ amount: 1200 }],
        });

        const g2 = await kit.stage(world.A, world.admin, {
          giver: pageGiver,
          lines: [{ amount: 1300 }],
        });

        const g3 = await kit.stage(world.A, world.admin, {
          giver: pageGiver,
          lines: [{ amount: 1400 }],
        });

        const [first, second] = g1.stageId < g2.stageId ? [g1, g2] : [g2, g1];

        const boundaryId = midpointUuid(first.stageId, second.stageId);
        expect(first.stageId < boundaryId && boundaryId < second.stageId).toBe(
          true,
        );

        await role(db, null);

        await db.query(
          "UPDATE public.staged_gifts SET updated_at = $2::timestamptz WHERE id = ANY($1::uuid[])",
          [[first.stageId, second.stageId], SAME_US],
        );
        await db.query(
          "UPDATE public.staged_gifts SET updated_at = $2::timestamptz WHERE id = $1::uuid",
          [g3.stageId, EARLIER_US],
        );

        await db.query(
          `WITH legacy_donations AS (
             INSERT INTO public.donations (tenant_id, amount, currency, status, intake_format)
             SELECT $1::uuid, 500, 'usd', 'pending', 'legacy_header'
               FROM generate_series(1, 98)
             RETURNING id
           )
           INSERT INTO public.staged_gifts
             (tenant_id, donation_id, amount, currency, status, review_reason, intake_format, updated_at)
           SELECT $1::uuid, id, 500, 'usd', 'needs_review', 'awaiting_review', 'legacy_header', $2::timestamptz
             FROM legacy_donations`,
          [pageTenant, NEWER_US],
        );

        await db.query(
          `WITH boundary_donation AS (
             INSERT INTO public.donations (tenant_id, amount, currency, status, intake_format)
             VALUES ($1::uuid, 500, 'usd', 'pending', 'legacy_header')
             RETURNING id
           )
           INSERT INTO public.staged_gifts
             (id, tenant_id, donation_id, amount, currency, status, review_reason, intake_format, updated_at)
           SELECT $2::uuid, $1::uuid, id, 500, 'usd', 'needs_review', 'awaiting_review', 'legacy_header', $3::timestamptz
             FROM boundary_donation`,
          [pageTenant, boundaryId, SAME_US],
        );

        const pageFinanceUser = await staff(db, world.A, "finance");
        await role(db, null);
        await db.query("COMMIT");

        pageFinance = await signIn(pageFinanceUser);
        expectedContributions = [first.donation, second.donation, g3.donation];
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }

      const { items } = await listContributionNeedsAttention({
        sessionClient: pageFinance.client,
        tenantId: pageTenant,
      });

      const reviews = items.filter(
        (item) => item.issueType === "staged_gift_review",
      );

      expect(reviews.map((item) => item.contributionId)).toEqual(
        expectedContributions,
      );
    });
  },
);

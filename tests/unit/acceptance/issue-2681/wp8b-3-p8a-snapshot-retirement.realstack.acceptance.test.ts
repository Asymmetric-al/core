import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import * as mailProvider from "@asym/email";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  mailSide,
  removeMailSides,
  serviceClient,
  setReceipt,
  type MailSide,
} from "./wp8b-3-p3-harness";
import { decideContributionCorrectionRequest } from "../../../../packages/api/src/admin/contribution-operations/correction-requests";
import { createContributionActionDependencies } from "../../../../packages/api/src/admin/contribution-operations/dependencies";
import { applyContributionCorrection } from "../../../../packages/api/src/admin/contribution-operations/operations";
import * as contributionOperationsIndex from "../../../../packages/api/src/admin/contribution-operations/index";
import * as receiptDeliveryModule from "../../../../packages/api/src/admin/contribution-operations/receipt-delivery";
import * as contributionOperationsRoute from "../../../../packages/api/src/admin/contribution-operations/route";
import * as viewerProjectionModule from "../../../../packages/api/src/admin/contribution-operations/viewer-projection";
import * as emailCrypto from "../../../../packages/api/src/email/crypto";
import * as emailSettingsStore from "../../../../packages/api/src/email/settings-store";
import * as givingReceipts from "../../../../packages/api/src/giving/receipts";
import type { PlatformOperationContext } from "../../../../packages/api/src/shared/with-operation";

vi.mock("../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: (handler: unknown) => handler,
  withPlatformOperation: (handler: unknown) => handler,
}));

const ROOT = path.resolve(__dirname, "../../../..");
const BOUNDARY_MESSAGE =
  "The corrected receipt is issued with the posted correction";

describe("AL-2681 WP8b-3 P8a: retired snapshot route and live TS surface", () => {
  it("removes the retired receipt-snapshots PDF route file and handler export", () => {
    expect(
      existsSync(
        path.join(
          ROOT,
          "apps/admin/app/api/admin/contribution-operations/receipt-snapshots/[snapshotId]/pdf/route.ts",
        ),
      ),
    ).toBe(false);
    expect("GET_RECEIPT_SNAPSHOT_PDF" in contributionOperationsRoute).toBe(
      false,
    );
    expect(
      existsSync(
        path.join(
          ROOT,
          "packages/api/src/admin/contribution-operations/receipt-pdf.ts",
        ),
      ),
    ).toBe(false);
    expect(
      existsSync(
        path.join(ROOT, "packages/api/src/receipt-files/legacy-mail.ts"),
      ),
    ).toBe(false);
    expect(
      existsSync(
        path.join(
          ROOT,
          "apps/admin/app/(app)/contributions/receipt-snapshot-download.tsx",
        ),
      ),
    ).toBe(false);
    expect("sendUpdatedReceiptSnapshotEmail" in givingReceipts).toBe(false);
    expect("buildUpdatedDonationReceiptEmail" in givingReceipts).toBe(false);
  });

  it("removes the retired snapshot PDF route from runtime-map.md and deletes dead Email/PDF/Defer choice exports (N2/N3)", () => {
    const runtimeMap = readFileSync(
      path.join(ROOT, "docs/guides/architecture/runtime-map.md"),
      "utf8",
    );
    expect(runtimeMap).not.toContain("receipt-snapshots/[snapshotId]/pdf");

    expect(
      existsSync(
        path.join(
          ROOT,
          "apps/admin/app/(app)/contributions/receipt-delivery-choice.tsx",
        ),
      ),
    ).toBe(false);
    const deliveryModelSource = readFileSync(
      path.join(
        ROOT,
        "apps/admin/app/(app)/contributions/receipt-delivery-model.ts",
      ),
      "utf8",
    );
    expect(deliveryModelSource).not.toContain(
      "resolveInitialReceiptDeliveryValue",
    );
    expect(deliveryModelSource).not.toContain("approverChoosesDelivery");
    expect(deliveryModelSource).not.toContain("resolveReceiptDeliveryError");

    expect(
      "buildContributionReceiptDeliveryView" in viewerProjectionModule,
    ).toBe(false);
    expect(
      "buildContributionReceiptDeliveryView" in contributionOperationsIndex,
    ).toBe(false);
    expect("validateReceiptDeliverySelection" in receiptDeliveryModule).toBe(
      false,
    );
    expect(
      "validateReceiptDeliverySelection" in contributionOperationsIndex,
    ).toBe(false);
    expect("resolveConfirmedReceiptDelivery" in receiptDeliveryModule).toBe(
      false,
    );
    expect(
      "resolveConfirmedReceiptDelivery" in contributionOperationsIndex,
    ).toBe(false);
    expect("evaluateReceiptDeliveryOptions" in receiptDeliveryModule).toBe(
      false,
    );
    expect(
      "evaluateReceiptDeliveryOptions" in contributionOperationsIndex,
    ).toBe(false);
  });
});

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the snapshot retirement database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b-3 P8a: legacy receipt snapshot retirement (real PG17)",
  () => {
    let db: pg.Client;
    const sides: MailSide[] = [];

    beforeAll(async () => {
      db = new pg.Client({ connectionString: ADMIN_URL });
      await db.connect();
    }, 60_000);

    afterAll(async () => {
      if (db && sides.length > 0) {
        const tenants = sides.map((s) => s.tenant);
        await db.query("BEGIN");
        try {
          await db.query("SET LOCAL session_replication_role = replica");
          for (const table of [
            "contribution_operation_audit_events",
            "contribution_corrections",
            "contribution_correction_requests",
            "contribution_receipt_delivery_policies",
          ]) {
            await db.query(
              `DELETE FROM public.${table} WHERE tenant_id = ANY($1::uuid[])`,
              [tenants],
            );
          }
          await db.query("COMMIT");
        } catch {
          await db.query("ROLLBACK").catch(() => undefined);
        }
        await removeMailSides(db, sides);
      }
      await db?.end();
    }, 60_000);

    async function newLegacyGift(label: string) {
      const s = await mailSide(db, label);
      sides.push(s);
      await setReceipt(db, s.gift, "sent");
      return s;
    }

    async function countRows(table: string, tenantId: string) {
      const res = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM public.${table} WHERE tenant_id = $1`,
        [tenantId],
      );
      return res.rows[0]!.n;
    }

    function spyMail() {
      const sendSpy = vi
        .spyOn(mailProvider, "sendEmail")
        .mockImplementation(async () => ({
          success: true,
          messageId: `msg-unexpected-${randomUUID()}`,
          correlationId: `corr-unexpected-${randomUUID()}`,
          recipientCount: 1,
          retryCount: 0,
        }));
      const settingsSpy = vi
        .spyOn(emailSettingsStore, "readTenantEmailSettings")
        .mockResolvedValue({
          is_connected: true,
          resend_api_key_encrypted: "enc",
          default_from_email: "receipts@example.test",
          default_from_name: "Org",
          reply_to_email: null,
        } as never);
      const decryptSpy = vi
        .spyOn(emailCrypto, "decryptResendApiKey")
        .mockReturnValue("re_test_key");
      return {
        sendSpy,
        restore: () => {
          sendSpy.mockRestore();
          settingsSpy.mockRestore();
          decryptSpy.mockRestore();
        },
      };
    }

    it.each([
      ["email", { choice: "email" }],
      ["pdf", { choice: "pdf" }],
      ["defer", { choice: "defer", deferReason: "Wait until settled" }],
    ] as const)(
      "replay carrying receiptDelivery=%s returns the same WP8c boundary answer with zero snapshots, zero mail rows, and zero provider calls",
      async (label, receiptDelivery) => {
        const s = await newLegacyGift(`Replay-${label}`);
        const mail = spyMail();
        const client = serviceClient(ADMIN_URL);
        const key = `p8a-replay-${label}-${randomUUID()}`;
        try {
          const first = await applyContributionCorrection({
            supabaseAdmin: client as never,
            tenantId: s.tenant,
            contributionId: s.donation,
            actionType: "amount_correction",
            payload: { amount: 2000, receiptDelivery },
            reason: "Corrected amount",
            actorProfileId: null,
            sourceSurface: "contribution_hub",
            actorCapabilities: ["contributions.manage_receipts"],
            idempotencyKey: key,
          });
          const expectedOutcome = {
            status: "not_required",
            reason: BOUNDARY_MESSAGE,
            snapshotId: null,
            affectedFields: ["amount"],
            requested: null,
            confirmed: null,
          };
          expect(first.idempotentReplay).toBe(false);
          expect(first.receiptOutcome).toEqual(expectedOutcome);

          const replayed = await applyContributionCorrection({
            supabaseAdmin: client as never,
            tenantId: s.tenant,
            contributionId: s.donation,
            actionType: "amount_correction",
            payload: { amount: 2000, receiptDelivery },
            reason: "Corrected amount",
            actorProfileId: null,
            sourceSurface: "contribution_hub",
            actorCapabilities: ["contributions.manage_receipts"],
            idempotencyKey: key,
          });
          expect(replayed.idempotentReplay).toBe(true);
          expect(replayed.adjustmentId).toBe(first.adjustmentId);
          expect(replayed.receiptOutcome).toEqual(expectedOutcome);
          expect(
            await countRows("contribution_receipt_snapshots", s.tenant),
          ).toBe(0);
          expect(await countRows("email_send_logs", s.tenant)).toBe(0);
          expect(mail.sendSpy).not.toHaveBeenCalled();
        } finally {
          mail.restore();
        }
      },
    );

    it("replays a pre-existing historical adjustment carrying email, pdf, or defer with zero snapshots, zero mail rows, and zero provider calls", async () => {
      const s = await newLegacyGift("HistoricalReplay");
      const key = `p8a-hist-${randomUUID()}`;
      const seeded = await db.query<{ adjustment_id: string }>(
        `SELECT adjustment_id FROM public.apply_contribution_adjustment_locked(
           $1::uuid, $2::uuid, 'amount_correction', '{"amountCents":2100}'::jsonb,
           'Historical correction', NULL, 'contribution_hub', 'rev-hist',
           $3::text, NULL, NULL, NULL, '{"choice":"email"}'::jsonb
         )`,
        [s.tenant, s.donation, key],
      );
      const adjustmentId = seeded.rows[0]!.adjustment_id;
      const mail = spyMail();
      const client = serviceClient(ADMIN_URL);
      try {
        for (const receiptDelivery of [
          { choice: "email" },
          { choice: "pdf" },
          { choice: "defer", deferReason: "Historical defer" },
        ]) {
          const replayed = await applyContributionCorrection({
            supabaseAdmin: client as never,
            tenantId: s.tenant,
            contributionId: s.donation,
            actionType: "amount_correction",
            payload: { amount: 2100, receiptDelivery },
            reason: "Historical correction",
            actorProfileId: null,
            sourceSurface: "contribution_hub",
            actorCapabilities: ["contributions.manage_receipts"],
            idempotencyKey: key,
          });
          expect(replayed.idempotentReplay).toBe(true);
          expect(replayed.adjustmentId).toBe(adjustmentId);
          expect(replayed.receiptOutcome).toEqual({
            status: "not_required",
            reason: BOUNDARY_MESSAGE,
            snapshotId: null,
            affectedFields: ["amount"],
            requested: null,
            confirmed: null,
          });
        }
        expect(
          await countRows("contribution_receipt_snapshots", s.tenant),
        ).toBe(0);
        expect(await countRows("email_send_logs", s.tenant)).toBe(0);
        expect(mail.sendSpy).not.toHaveBeenCalled();
      } finally {
        mail.restore();
      }
    });

    it("correction request approval returns the WP8c boundary message without creating snapshots or sending mail, and replay never reads snapshots", async () => {
      const s = await newLegacyGift("ApprovalBoundary");
      const reqId = randomUUID();
      await db.query(
        `INSERT INTO public.contribution_correction_requests
           (id, tenant_id, donation_id, action_type, payload, reason, source_surface, status, receipt_delivery_proposal)
         VALUES ($1, $2, $3, 'amount_correction', '{"amount":1900}'::jsonb, 'Approve boundary', 'contribution_hub', 'pending', '{"choice":"email"}'::jsonb)`,
        [reqId, s.tenant, s.donation],
      );
      const mail = spyMail();
      const base = serviceClient(ADMIN_URL);
      const queriedTables: string[] = [];
      const tracked = {
        ...base,
        from(table: string) {
          queriedTables.push(table);
          return base.from(table);
        },
      };
      const deps = {
        ...createContributionActionDependencies(tracked as never),
        sendCorrectionNotification: async () => ({
          decision: "not_required" as const,
          taskIds: [],
        }),
      };
      try {
        const approved = await decideContributionCorrectionRequest({
          supabaseAdmin: tracked as never,
          tenantId: s.tenant,
          requestId: reqId,
          decision: "approve",
          reason: "Approved",
          deciderProfileId: null,
          deciderCapabilities: [
            "contributions.apply_corrections",
            "contributions.approve_corrections",
            "contributions.manage_receipts",
          ],
          receiptDelivery: { choice: "pdf" },
          dependencies: deps,
        });
        expect(approved.request.status).toBe("approved");
        expect(approved.result?.receiptOutcome).toEqual({
          status: "not_required",
          reason: BOUNDARY_MESSAGE,
          snapshotId: null,
          affectedFields: ["amount"],
          requested: null,
          confirmed: null,
        });

        queriedTables.length = 0;
        const replayed = await decideContributionCorrectionRequest({
          supabaseAdmin: tracked as never,
          tenantId: s.tenant,
          requestId: reqId,
          decision: "approve",
          reason: "Approved",
          deciderProfileId: null,
          deciderCapabilities: [
            "contributions.apply_corrections",
            "contributions.approve_corrections",
            "contributions.manage_receipts",
          ],
          receiptDelivery: { choice: "email" },
          dependencies: deps,
        });
        expect(replayed.idempotentReplay).toBe(true);
        expect(queriedTables).not.toContain("contribution_receipt_snapshots");
        expect(
          await countRows("contribution_receipt_snapshots", s.tenant),
        ).toBe(0);
        expect(await countRows("email_send_logs", s.tenant)).toBe(0);
        expect(mail.sendSpy).not.toHaveBeenCalled();
      } finally {
        mail.restore();
      }
    });

    it("GET detail gates receiptFileVisible by capability, omits legacyReceipt and receiptDelivery choices, never reads snapshots, and preserves historical read-only delivery outcome", async () => {
      const s = await newLegacyGift("DetailBoundary");
      const snapshotId = randomUUID();
      const logId = randomUUID();
      await db.query(
        `SELECT public.apply_contribution_adjustment_locked(
           $1::uuid, $2::uuid, 'amount_correction', '{"amountCents":2200}'::jsonb,
           'Legacy adjustment', NULL, 'contribution_hub', 'rev-detail',
           $3::text, NULL, NULL, NULL, '{"choice":"email"}'::jsonb
         )`,
        [s.tenant, s.donation, `p8a-detail-${randomUUID()}`],
      );
      await db.query(
        `INSERT INTO public.contribution_receipt_snapshots (id, tenant_id, donation_id, kind, content)
         VALUES ($1, $2, $3, 'email', '{}'::jsonb)`,
        [snapshotId, s.tenant, s.donation],
      );
      await db.query(
        `INSERT INTO public.email_send_logs
           (id, tenant_id, idempotency_key, correlation_id, status, recipient_count, message_type, purpose, source_kind, source_id, staged_gift_id, recipient_kind, recipient_id, consent, request_digest)
         VALUES
           ($1, $2, $3, $4, 'bounced', 1, 'transactional', 'updated_receipt', 'receipt_snapshot', $5, $6, 'donor', $7, '{"allowed":true}'::jsonb, repeat('a', 64))`,
        [
          logId,
          s.tenant,
          `contribution-receipt-snapshot/${s.tenant}/${snapshotId}/email`,
          randomUUID(),
          snapshotId,
          s.gift,
          s.donor,
        ],
      );

      const base = serviceClient(ADMIN_URL);
      const queriedTables: string[] = [];
      const tracked = {
        ...base,
        from(table: string) {
          queriedTables.push(table);
          return base.from(table);
        },
      };
      const getDetail = contributionOperationsRoute.GET as unknown as (
        ctx: Partial<PlatformOperationContext>,
      ) => Promise<Response>;

      const financeMembership = [
        {
          tenantId: s.tenant,
          role: "staff" as const,
          staffRole: "finance" as const,
          isActive: true,
          isTenantAdmin: false,
        },
      ];
      const commsMembership = [
        {
          tenantId: s.tenant,
          role: "staff" as const,
          staffRole: "communications" as const,
          isActive: true,
          isTenantAdmin: false,
        },
      ];

      const financeResponse = await getDetail({
        supabaseAdmin: tracked as never,
        auth: {
          isAuthenticated: true,
          tenantId: s.tenant,
          userId: "user-finance",
          profileId: null,
          role: "staff",
          memberships: financeMembership,
        } as never,
        requestId: "req-finance",
        routeContext: {
          params: Promise.resolve({ contributionId: s.donation }),
        },
      });
      expect(financeResponse.status).toBe(200);
      const financeBody = (await financeResponse.json()) as {
        contribution: Record<string, unknown>;
      };
      expect(financeBody.contribution.receiptFileVisible).toBe(true);
      expect(financeBody.contribution.receiptDelivery).toBeNull();
      expect("legacyReceipt" in financeBody.contribution).toBe(false);
      expect(financeBody.contribution.receiptAttempt).toEqual({
        id: logId,
        status: "bounced",
      });
      expect(queriedTables).not.toContain("contribution_receipt_snapshots");

      const commsResponse = await getDetail({
        supabaseAdmin: tracked as never,
        auth: {
          isAuthenticated: true,
          tenantId: s.tenant,
          userId: "user-comms",
          profileId: null,
          role: "staff",
          memberships: commsMembership,
        } as never,
        requestId: "req-comms",
        routeContext: {
          params: Promise.resolve({ contributionId: s.donation }),
        },
      });
      expect(commsResponse.status).toBe(200);
      const commsBody = (await commsResponse.json()) as {
        contribution: Record<string, unknown>;
      };
      expect(commsBody.contribution.receiptFileVisible).toBe(false);
      expect(commsBody.contribution.receiptDelivery).toBeNull();
      expect("legacyReceipt" in commsBody.contribution).toBe(false);
      expect(commsBody.contribution.receiptAttempt).toBeNull();

      await db.query(
        `INSERT INTO public.contribution_receipt_delivery_policies (tenant_id, pdf_capability)
         VALUES ($1, 'contributions.custom_pdf_only')`,
        [s.tenant],
      );
      const restrictedPolicyResponse = await getDetail({
        supabaseAdmin: tracked as never,
        auth: {
          isAuthenticated: true,
          tenantId: s.tenant,
          userId: "user-finance-2",
          profileId: null,
          role: "staff",
          memberships: financeMembership,
        } as never,
        requestId: "req-policy",
        routeContext: {
          params: Promise.resolve({ contributionId: s.donation }),
        },
      });
      expect(restrictedPolicyResponse.status).toBe(200);
      const restrictedPolicyBody = (await restrictedPolicyResponse.json()) as {
        contribution: Record<string, unknown>;
      };
      expect(restrictedPolicyBody.contribution.receiptFileVisible).toBe(false);
    });
  },
);

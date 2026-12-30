import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { fixtureSessionId } from "../shared/provider-session";
import {
  ADMIN_URL,
  GUARD_TEST_REVOKES,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  inTx,
  launch,
  outcomeOf,
  pay,
  pidOf,
  removeTwoTenants,
  role,
  seedTwoTenants,
  staff,
  uniqueEmail,
} from "./wp8a-rest2a-harness";
import type { Fixture, Side, Staff } from "./wp8a-rest2a-harness";
import {
  readBoolean,
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 / AL-2671: staff money commands, session read grants, and staff contributions summary (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in realstack test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    async function stagedUpdatedAt(giftId: string) {
      await role(db, null);

      return readText(
        readRow(
          (
            await db.query(
              "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
              [giftId],
            )
          ).rows[0],
        ).updated_at,
      );
    }

    async function donorMember(side: Pick<Side, "tenant">) {
      await role(db, null);
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, uniqueEmail("donor-member")],
      );

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
           VALUES ($1, $2, 'donor', NULL, true, false) RETURNING id`,
            [user, side.tenant],
          )
        ).rows[0],
      );

      return { user, assignment, tenant: side.tenant };
    }

    async function mobilizer(side: Pick<Side, "tenant">) {
      await role(db, null);
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, uniqueEmail("mobilizer")],
      );

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
           VALUES ($1, $2, 'staff', 'mobilizer', true, false) RETURNING id`,
            [user, side.tenant],
          )
        ).rows[0],
      );

      return { user, assignment, tenant: side.tenant };
    }

    async function createPostedGift(
      side: Side,
      finance: Staff,
      lines: {
        fund?: string;
        missionary?: string;
        amount: number;
        fee?: boolean;
      }[] = [{ amount: 10_000 }],
    ) {
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
        [side.entity],
      );

      const intake = await giftIntake(db, side, { lines });
      await pay(db, intake);
      const gift = readStagedGift(await giftOf(db, intake.donationId));
      const rev = await stagedUpdatedAt(gift.id);

      const posted = outcomeOf(
        await asCaller(
          db,
          finance,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
          [
            side.tenant,
            gift.id,
            rev,
            randomUUID(),
            "Approved for receipt test",
          ],
        ),
      );

      return {
        intake,
        gift: readStagedGift(await giftOf(db, intake.donationId)),
        postedGiftId: readText(posted.posted_gift_id),
      };
    }

    async function insertReceiptLog(input: {
      tenantId: string;
      stagedGiftId: string | null;
      donorId: string;
      status: string;
      purpose: string;
      sourceKind?: string;
      sourceId?: string;
      recipientKind?: string;
      resendOf?: string | null;
      idempotencyKey?: string;
      resendMessageId?: string | null;
    }) {
      await role(db, null);

      const idempotencyKey =
        input.idempotencyKey ?? `receipt-log-${randomUUID()}`;

      const sourceKind = input.sourceKind ?? "staged_gift";
      const sourceId = input.sourceId ?? input.stagedGiftId ?? randomUUID();
      const recipientKind = input.recipientKind ?? "donor";

      const row = readRow(
        (
          await db.query(
            `INSERT INTO public.email_send_logs (
             tenant_id, idempotency_key, correlation_id, status, resend_message_id,
             purpose, source_kind, source_id, staged_gift_id, recipient_kind, recipient_id,
             resend_of, requested_at, consent, request_digest, metadata
           )
           VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8, $9, $10, $11,
             $12, clock_timestamp(), '{"allowed":true}'::jsonb, repeat('a', 64), '{"source":"test"}'::jsonb
           )
           RETURNING id, idempotency_key`,
            [
              input.tenantId,
              idempotencyKey,
              randomUUID(),
              input.status,
              input.resendMessageId ?? null,
              input.purpose,
              sourceKind,
              sourceId,
              input.stagedGiftId,
              recipientKind,
              input.donorId,
              input.resendOf ?? null,
            ],
          )
        ).rows[0],
      );

      return {
        id: readText(row.id),
        idempotency_key: readText(row.idempotency_key),
      };
    }

    async function prepareCallerTx(client: Client, who: Staff) {
      await client.query("BEGIN");

      const sessionId = await fixtureSessionId(
        client,
        "authenticated",
        who.user,
        who.tenant,
      );

      await client.query(
        `SELECT set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true),
                set_config('app.current_tenant_id', '', true)`,
        [
          JSON.stringify({
            session_id: sessionId,
            sub: who.user,
            role: "authenticated",
          }),
          JSON.stringify({
            "x-asym-tenant": who.tenant,
            "x-asym-assignment": who.assignment,
          }),
        ],
      );
      await client.query("SET LOCAL ROLE authenticated");
    }

    async function withTwoSessions<T>(
      fn: (s1: Client, s2: Client, fx: Fixture) => Promise<T>,
    ): Promise<T> {
      const fx = await seedTwoTenants(db);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
        [fx.A.entity],
      );
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([s1.connect(), s2.connect()]);

      try {
        return await fn(s1, s2, fx);
      } finally {
        await Promise.allSettled([s1.end(), s2.end()]);
        await db.query("BEGIN").catch(() => undefined);

        try {
          await db.query("SET LOCAL session_replication_role = replica");

          for (const table of [
            "public.workflow_dispatch_requests",
            "public.contribution_operation_batch_items",
            "public.contribution_operation_batches",
            "public.contribution_corrections",
            "public.email_send_logs",
          ]) {
            await db.query(
              `DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`,
              [[fx.A.tenant, fx.B.tenant]],
            );
          }

          await db.query("COMMIT");
        } catch {
          await db.query("ROLLBACK").catch(() => undefined);
        }

        await removeTwoTenants(db, fx);
      }
    }

    async function committedUnpostedGift(side: Side) {
      await role(db, null);
      await db.query("BEGIN");

      try {
        const intake = await giftIntake(db, side, {
          lines: [{ amount: 5000 }],
        });

        await pay(db, intake);
        await role(db, null);

        for (const statement of GUARD_TEST_REVOKES) {
          await db.query(statement);
        }

        await db.query("COMMIT");
        const gift = readStagedGift(await giftOf(db, intake.donationId));
        const rev = await stagedUpdatedAt(gift.id);

        return { intake, gift, rev };
      } catch (error) {
        await db.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    }

    async function committedPostedGift(side: Side, finance: Staff) {
      await role(db, null);
      await db.query("BEGIN");

      try {
        const created = await createPostedGift(side, finance);
        await role(db, null);

        for (const statement of GUARD_TEST_REVOKES) {
          await db.query(statement);
        }

        await db.query("COMMIT");

        return created;
      } catch (error) {
        await db.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    }

    it("single receipt resend enforces two-org isolation, mobilizer 42501 refusal, unposted/legacy rejection, replay, key-reuse 23505, and in_progress", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const financeB = await staff(db, fx.B, "finance");
        const mobA = await mobilizer(fx.A);

        const postedA = await createPostedGift(fx.A, financeA);
        const postedB = await createPostedGift(fx.B, financeB);

        const unpostedA = await giftIntake(db, fx.A, {
          lines: [{ amount: 4000 }],
        });

        await pay(db, unpostedA);

        const unpostedGiftA = readStagedGift(
          await giftOf(db, unpostedA.donationId),
        );

        await role(db, null);

        const legacyDonorA = await existingDonor(db, fx.A, {
          name: "Legacy Donor",
          email: uniqueEmail("legacy"),
        });

        const legacyDonationId = readRowId(
          (
            await db.query(
              `INSERT INTO public.donations (tenant_id, donor_id, fund_id, amount, currency, status, intake_format)
             VALUES ($1, $2, $3, 2500, 'usd', 'completed', 'legacy_header') RETURNING id`,
              [fx.A.tenant, legacyDonorA, fx.A.fund],
            )
          ).rows[0],
        );

        const legacyStagedId = readRowId(
          (
            await db.query(
              `INSERT INTO public.staged_gifts (tenant_id, donation_id, donor_id, fund_id, amount, currency, status, intake_format)
             VALUES ($1, $2, $3, $4, 2500, 'usd', 'posted', 'legacy_header') RETURNING id`,
              [fx.A.tenant, legacyDonationId, legacyDonorA, fx.A.fund],
            )
          ).rows[0],
        );

        const crossTenantTarget = await asCaller(
          db,
          financeA,
          "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
          [
            fx.A.tenant,
            postedB.intake.donationId,
            postedB.gift.id,
            null,
            `resend-cross-${randomUUID()}`,
            "contribution_hub",
            null,
          ],
        );

        expect(crossTenantTarget.ok).toBe(false);
        expect(crossTenantTarget.code).toBe("P0002");

        const forgedHeader = await asCaller(
          db,
          financeA,
          "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
          [
            fx.B.tenant,
            postedB.intake.donationId,
            postedB.gift.id,
            null,
            `resend-forged-${randomUUID()}`,
            "contribution_hub",
            null,
          ],
          {
            "x-asym-tenant": fx.B.tenant,
            "x-asym-assignment": financeA.assignment,
          },
        );

        expect(forgedHeader.ok).toBe(false);
        expect(forgedHeader.code).toBe("42501");

        const mobilizerRefused = await asCaller(
          db,
          mobA,
          "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
          [
            fx.A.tenant,
            postedA.intake.donationId,
            postedA.gift.id,
            null,
            `resend-mob-${randomUUID()}`,
            "contribution_hub",
            null,
          ],
        );

        expect(mobilizerRefused.ok).toBe(false);
        expect(mobilizerRefused.code).toBe("42501");

        const legacyRefused = await asCaller(
          db,
          financeA,
          "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
          [
            fx.A.tenant,
            legacyDonationId,
            legacyStagedId,
            null,
            `resend-legacy-${randomUUID()}`,
            "contribution_hub",
            null,
          ],
        );

        expect(legacyRefused.ok).toBe(false);
        expect(legacyRefused.code).toBe("23514");
        expect(legacyRefused.message).toContain("legacy_staged_gift_refused");

        const unpostedRefused = await asCaller(
          db,
          financeA,
          "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
          [
            fx.A.tenant,
            unpostedA.donationId,
            unpostedGiftA.id,
            null,
            `resend-unposted-${randomUUID()}`,
            "contribution_hub",
            null,
          ],
        );

        expect(unpostedRefused.ok).toBe(false);
        expect(unpostedRefused.code).toBe("23514");
        expect(unpostedRefused.message).toContain(
          "unposted_line_based_receipt",
        );

        const shortKey = await asCaller(
          db,
          financeA,
          "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
          [
            fx.A.tenant,
            postedA.intake.donationId,
            postedA.gift.id,
            null,
            "too-short",
            "contribution_hub",
            null,
          ],
        );

        expect(shortKey.ok).toBe(false);
        expect(shortKey.code).toBe("22023");

        const requestKey = `resend-ok-${randomUUID()}`;

        const queued = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
            [
              fx.A.tenant,
              postedA.intake.donationId,
              postedA.gift.id,
              null,
              requestKey,
              "contribution_hub",
              null,
            ],
          ),
        );

        expect(queued).toMatchObject({
          outcome: "queued",
          tenant_id: fx.A.tenant,
          donation_id: postedA.intake.donationId,
          staged_gift_id: postedA.gift.id,
        });
        expect(queued.dispatch_request_id).toBeTruthy();

        const replayed = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
            [
              fx.A.tenant,
              postedA.intake.donationId,
              postedA.gift.id,
              null,
              requestKey,
              "contribution_hub",
              null,
            ],
          ),
        );

        expect(replayed).toMatchObject({
          outcome: "replay",
          dispatch_request_id: queued.dispatch_request_id,
        });

        const secondPostedA = await createPostedGift(fx.A, financeA);

        const reusedKey = await asCaller(
          db,
          financeA,
          "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
          [
            fx.A.tenant,
            secondPostedA.intake.donationId,
            secondPostedA.gift.id,
            null,
            requestKey,
            "contribution_hub",
            null,
          ],
        );

        expect(reusedKey.ok).toBe(false);
        expect(reusedKey.code).toBe("23505");
        expect(reusedKey.message).toContain("receipt_resend_key_reused");

        await insertReceiptLog({
          tenantId: fx.A.tenant,
          stagedGiftId: secondPostedA.gift.id,
          donorId: readText(secondPostedA.gift.donor_id),
          status: "submitting",
          purpose: "receipt",
        });

        const inProgress = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
            [
              fx.A.tenant,
              secondPostedA.intake.donationId,
              secondPostedA.gift.id,
              null,
              `resend-inprog-${randomUUID()}`,
              "donor_crm_record",
              null,
            ],
          ),
        );

        expect(inProgress).toMatchObject({ outcome: "in_progress" });

        await role(db, null);

        const ledgerCounts = readRows(
          (
            await db.query(
              `SELECT tenant_id, count(*)::int AS cnt
               FROM public.workflow_dispatch_requests
              WHERE tenant_id = ANY($1::uuid[])
                AND workflow_name = 'contributions/receipt-resend.requested'
              GROUP BY tenant_id`,
              [[fx.A.tenant, fx.B.tenant]],
            )
          ).rows,
        );

        expect(ledgerCounts).toEqual([{ tenant_id: fx.A.tenant, cnt: 1 }]);

        const auditRows = (
          await db.query(
            `SELECT action, resource_type, resource_id, details
               FROM public.audit_logs
              WHERE tenant_id = $1 AND action = 'receipt_resend_requested'`,
            [fx.A.tenant],
          )
        ).rows;

        expect(auditRows).toHaveLength(1);
        expect(auditRows[0]).toMatchObject({
          action: "receipt_resend_requested",
          resource_type: "staged_gift",
          resource_id: postedA.gift.id,
          details: {
            assignment_id: financeA.assignment,
            donation_id: postedA.intake.donationId,
            resend_of: null,
            dispatch_request_id: queued.dispatch_request_id,
            source_surface: "contribution_hub",
          },
        });
      }));

    it("linked receipt resend checks parent ownership, updated_receipt, bounced, stale chain, and unknown parent non-delivery evidence with trigger consumption", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const postedA = await createPostedGift(fx.A, financeA);
        const postedA2 = await createPostedGift(fx.A, financeA);
        const donorId = readText(postedA.gift.donor_id);
        const giftId = postedA.gift.id;

        const updatedParent = await insertReceiptLog({
          tenantId: fx.A.tenant,
          stagedGiftId: giftId,
          donorId,
          status: "sent",
          purpose: "updated_receipt",
        });

        const updatedRefused = await asCaller(
          db,
          financeA,
          "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
          [
            fx.A.tenant,
            postedA.intake.donationId,
            giftId,
            updatedParent.id,
            `resend-upd-${randomUUID()}`,
            "contribution_hub",
            null,
          ],
        );

        expect(updatedRefused.ok).toBe(false);
        expect(updatedRefused.code).toBe("23514");

        const olderReceiptParent = await insertReceiptLog({
          tenantId: fx.A.tenant,
          stagedGiftId: giftId,
          donorId,
          status: "sent",
          purpose: "receipt",
        });

        const bouncedParent = await insertReceiptLog({
          tenantId: fx.A.tenant,
          stagedGiftId: giftId,
          donorId,
          status: "bounced",
          purpose: "receipt",
        });

        const staleParent = await asCaller(
          db,
          financeA,
          "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
          [
            fx.A.tenant,
            postedA.intake.donationId,
            giftId,
            olderReceiptParent.id,
            `resend-stale-${randomUUID()}`,
            "contribution_hub",
            null,
          ],
        );

        expect(staleParent.ok).toBe(false);
        expect(staleParent.code).toBe("40001");

        const bouncedRefused = await asCaller(
          db,
          financeA,
          "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
          [
            fx.A.tenant,
            postedA.intake.donationId,
            giftId,
            bouncedParent.id,
            `resend-bounced-${randomUUID()}`,
            "contribution_hub",
            null,
          ],
        );

        expect(bouncedRefused.ok).toBe(false);
        expect(bouncedRefused.code).toBe("23514");

        const unknownParent = await insertReceiptLog({
          tenantId: fx.A.tenant,
          stagedGiftId: postedA2.gift.id,
          donorId: readText(postedA2.gift.donor_id),
          status: "unknown",
          purpose: "receipt",
          idempotencyKey: `unknown-delivery-${randomUUID()}`,
        });

        const noEvidence = await asCaller(
          db,
          financeA,
          "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
          [
            fx.A.tenant,
            postedA2.intake.donationId,
            postedA2.gift.id,
            unknownParent.id,
            `resend-noev-${randomUUID()}`,
            "contribution_hub",
            null,
          ],
        );

        expect(noEvidence.ok).toBe(false);
        expect(noEvidence.code).toBe("23514");
        expect(noEvidence.message).toMatch(/unresolved/i);

        const evidenceKey = `resend-ev-${randomUUID()}`;

        const evidence = {
          kind: "provider_case",
          reference: "CASE-2026-8841",
          identifier: unknownParent.idempotency_key,
        };

        const withEvidence = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7::jsonb) AS r",
            [
              fx.A.tenant,
              postedA2.intake.donationId,
              postedA2.gift.id,
              unknownParent.id,
              evidenceKey,
              "contribution_hub",
              JSON.stringify(evidence),
            ],
          ),
        );

        expect(withEvidence).toMatchObject({
          outcome: "queued",
          staged_gift_id: postedA2.gift.id,
        });

        await role(db, null);

        const authRows = (
          await db.query(
            `SELECT parent_id, staged_gift_id, evidence_kind, evidence_ref, child_id
               FROM private.receipt_resend_authorizations
              WHERE tenant_id = $1 AND parent_id = $2`,
            [fx.A.tenant, unknownParent.id],
          )
        ).rows;

        expect(authRows).toHaveLength(1);
        expect(authRows[0]).toMatchObject({
          parent_id: unknownParent.id,
          staged_gift_id: postedA2.gift.id,
          evidence_kind: "provider_case",
          evidence_ref: "CASE-2026-8841",
          child_id: null,
        });

        const replayEv = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7::jsonb) AS r",
            [
              fx.A.tenant,
              postedA2.intake.donationId,
              postedA2.gift.id,
              unknownParent.id,
              evidenceKey,
              "contribution_hub",
              JSON.stringify(evidence),
            ],
          ),
        );

        expect(replayEv).toMatchObject({
          outcome: "replay",
          dispatch_request_id: withEvidence.dispatch_request_id,
        });

        const emptyEvidence = await asCaller(
          db,
          financeA,
          "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7::jsonb) AS r",
          [
            fx.A.tenant,
            postedA2.intake.donationId,
            postedA2.gift.id,
            unknownParent.id,
            evidenceKey,
            "contribution_hub",
            "{}",
          ],
        );

        expect(emptyEvidence.ok).toBe(false);
        expect(emptyEvidence.code).toBe("22023");

        const conflictEv = await asCaller(
          db,
          financeA,
          "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7::jsonb) AS r",
          [
            fx.A.tenant,
            postedA.intake.donationId,
            giftId,
            null,
            evidenceKey,
            "contribution_hub",
            null,
          ],
        );

        expect(conflictEv.ok).toBe(false);
        expect(conflictEv.code).toBe("23505");

        const childLog = await insertReceiptLog({
          tenantId: fx.A.tenant,
          stagedGiftId: postedA2.gift.id,
          donorId: readText(postedA2.gift.donor_id),
          status: "pending",
          purpose: "receipt",
          resendOf: unknownParent.id,
        });

        await role(db, null);

        const consumed = readRow(
          (
            await db.query(
              "SELECT child_id FROM private.receipt_resend_authorizations WHERE parent_id = $1",
              [unknownParent.id],
            )
          ).rows[0],
        );

        expect(consumed.child_id).toBe(childLog.id);

        const pendingChild = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
            [
              fx.A.tenant,
              postedA2.intake.donationId,
              postedA2.gift.id,
              unknownParent.id,
              `resend-child-prog-${randomUUID()}`,
              "contribution_hub",
              null,
            ],
          ),
        );

        expect(pendingChild).toMatchObject({ outcome: "in_progress" });
      }));

    it("revocation and tenant suspension while waiting on locks refuse request_receipt_resend with 42501; already-queued work stays deliverable after revocation", () =>
      withTwoSessions(async (s1, s2, fx) => {
        const financeA = await staff(db, fx.A, "finance");
        const postedA = await committedPostedGift(fx.A, financeA);

        await s1.query("BEGIN");
        await s1.query(
          "UPDATE authz.memberships SET revoked_at = now() WHERE id = $1",
          [financeA.assignment],
        );

        await prepareCallerTx(s2, financeA);
        const pid2 = await pidOf(s2);

        const pendingResend = launch(
          s2,
          "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
          [
            fx.A.tenant,
            postedA.intake.donationId,
            postedA.gift.id,
            null,
            `resend-rev-wait-${randomUUID()}`,
            "contribution_hub",
            null,
          ],
        );

        await expect(blockedBy(db, pid2)).resolves.toBe(true);
        await s1.query("COMMIT");
        const revResult = await pendingResend;
        await s2.query("ROLLBACK");

        expect(revResult.ok).toBe(false);
        expect(revResult.ok ? null : revResult.code).toBe("42501");

        const afterRevCount = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS c FROM public.workflow_dispatch_requests WHERE tenant_id = $1",
                [fx.A.tenant],
              )
            ).rows[0],
          ).c,
        );

        expect(afterRevCount).toBe(0);

        const financeA2 = await staff(db, fx.A, "finance");

        await prepareCallerTx(s2, financeA2);

        const queuedBeforeRevoke = readCommand(
          (
            await s2.query(
              "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
              [
                fx.A.tenant,
                postedA.intake.donationId,
                postedA.gift.id,
                null,
                `resend-queued-pre-${randomUUID()}`,
                "contribution_hub",
                null,
              ],
            )
          ).rows[0],
        );

        await s2.query("COMMIT");

        expect(queuedBeforeRevoke.outcome).toBe("queued");

        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET revoked_at = now(), is_active = false WHERE id = $1",
          [financeA2.assignment],
        );

        await role(db, "service_role");

        const workerRow = readRow(
          (
            await db.query(
              `SELECT id, tenant_id, workflow_name, subject_id, status
               FROM public.workflow_dispatch_requests
              WHERE id = $1`,
              [queuedBeforeRevoke.dispatch_request_id],
            )
          ).rows[0],
        );

        expect(workerRow).toMatchObject({
          id: queuedBeforeRevoke.dispatch_request_id,
          tenant_id: fx.A.tenant,
          workflow_name: "contributions/receipt-resend.requested",
          subject_id: postedA.gift.id,
          status: "pending",
        });

        const claimed = readCommand(
          (
            await db.query(
              "SELECT public.claim_workflow_dispatch_request($1, 300) AS r",
              [queuedBeforeRevoke.dispatch_request_id],
            )
          ).rows[0],
        );

        expect(claimed.claimed).toBe(true);

        await db.query(
          "SELECT public.complete_workflow_dispatch_request($1, $2, $3::text[])",
          [queuedBeforeRevoke.dispatch_request_id, 1, ["evt-resend-1"]],
        );
        await role(db, null);

        const dispatchedRow = readRow(
          (
            await db.query(
              "SELECT status FROM public.workflow_dispatch_requests WHERE id = $1",
              [queuedBeforeRevoke.dispatch_request_id],
            )
          ).rows[0],
        );

        expect(dispatchedRow.status).toBe("dispatched");

        const financeA3 = await staff(db, fx.A, "finance");
        await s1.query("BEGIN");
        await s1.query(
          "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
          [fx.A.tenant],
        );

        await prepareCallerTx(s2, financeA3);
        const pid2Susp = await pidOf(s2);

        const pendingSusp = launch(
          s2,
          "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
          [
            fx.A.tenant,
            postedA.intake.donationId,
            postedA.gift.id,
            null,
            `resend-susp-wait-${randomUUID()}`,
            "contribution_hub",
            null,
          ],
        );

        await expect(blockedBy(db, pid2Susp)).resolves.toBe(true);
        await s1.query("COMMIT");
        const suspResult = await pendingSusp;
        await s2.query("ROLLBACK");

        expect(suspResult.ok).toBe(false);
        expect(suspResult.ok ? null : suspResult.code).toBe("42501");

        const finalCount = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS c FROM public.workflow_dispatch_requests WHERE tenant_id = $1",
                [fx.A.tenant],
              )
            ).rows[0],
          ).c,
        );

        expect(finalCount).toBe(1);
      }));

    it("skips foreign, missing and swapped gift pairs alike and binds receipt replay to the tenant and ordered selection", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const other = await staff(db, B, "finance");
        const first = await createPostedGift(A, finance);
        const second = await createPostedGift(A, finance);
        const foreign = await createPostedGift(B, other);

        const key = randomUUID();
        const firstId = first.intake.donationId;
        const secondId = second.intake.donationId;
        const foreignId = foreign.intake.donationId;
        const missing = randomUUID();

        const pairs = [
          { donation_id: foreignId, staged_gift_id: first.gift.id },
          { donation_id: missing, staged_gift_id: first.gift.id },
          { donation_id: firstId, staged_gift_id: foreign.gift.id },
          { donation_id: firstId, staged_gift_id: randomUUID() },
          { donation_id: firstId, staged_gift_id: second.gift.id },
          { donation_id: secondId, staged_gift_id: first.gift.id },
          { donation_id: foreignId, staged_gift_id: foreign.gift.id },
        ];

        const submit = (
          actor: Staff,
          items: readonly { donation_id: string; staged_gift_id: string }[],
        ) =>
          asCaller(
            db,
            actor,
            "SELECT public.request_receipt_resends($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) AS r",
            [
              actor.tenant,
              key,
              JSON.stringify(items),
              "Verify receipt selection",
              "bulk_action",
              "{}",
              "{}",
              "{}",
            ],
          );

        const result = outcomeOf(await submit(finance, pairs));
        const batch = readRow(result.batch);

        expect(result.outcome).toBe("completed");
        expect(batch.summary).toEqual({
          processed: pairs.length,
          succeeded: 0,
          skipped: pairs.length,
          failed: 0,
          followUpTasksCreated: 0,
        });
        expect(batch.results).toMatchObject(
          pairs.map((item) => ({
            contributionId: item.donation_id,
            status: "skipped",
            skipReason: "contribution_not_found",
            dispatchRequestId: null,
            taskId: null,
          })),
        );

        const normalized = pairs.map((item) => ({
          staged_gift_id: item.staged_gift_id.toUpperCase(),
          donation_id: item.donation_id.toUpperCase(),
        }));

        const retry = outcomeOf(await submit(finance, normalized));
        expect(retry.outcome).toBe("replay");
        expect(retry.batch).toEqual(batch);

        const changed = pairs.map((item) =>
          item.donation_id === missing
            ? { ...item, staged_gift_id: second.gift.id }
            : item,
        );

        for (const mismatch of [changed, pairs.toReversed()]) {
          const conflict = await submit(finance, mismatch);
          expect(conflict.ok).toBe(false);
          expect(conflict.code).toBe("23505");
        }

        const separate = outcomeOf(
          await submit(other, [
            { donation_id: firstId, staged_gift_id: first.gift.id },
          ]),
        );

        expect(separate.outcome).toBe("completed");
        expect(readRowId(separate.batch)).not.toBe(readRowId(batch));
        expect(readRow(separate.batch).results).toMatchObject([
          {
            contributionId: firstId,
            status: "skipped",
            skipReason: "contribution_not_found",
          },
        ]);

        await role(db, null);

        const counts = await db.query(
          `SELECT
            (SELECT count(*)::int FROM public.contribution_operation_batches WHERE tenant_id = ANY($1)) AS batches,
            (SELECT count(*)::int FROM public.workflow_dispatch_requests WHERE tenant_id = ANY($1)) AS dispatches,
            (SELECT count(*)::int FROM public.mission_control_tasks WHERE tenant_id = ANY($1)) AS tasks`,
          [[A.tenant, B.tenant]],
        );

        expect(counts.rows).toEqual([{ batches: 2, dispatches: 0, tasks: 0 }]);
      }));

    it("bulk receipt resend enforces two-org isolation, mobilizer 42501 refusal, creator rule on running batches, replay/23505, and per-item atomicity with follow-up tasks", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const financeA2 = await staff(db, fx.A, "finance");
        const financeB = await staff(db, fx.B, "finance");
        const mobA = await mobilizer(fx.A);

        const postedA1 = await createPostedGift(fx.A, financeA);
        const postedA2 = await createPostedGift(fx.A, financeA);
        const postedB = await createPostedGift(fx.B, financeB);

        const unpostedA = await giftIntake(db, fx.A, {
          lines: [{ amount: 3000 }],
        });

        await pay(db, unpostedA);

        const unpostedGiftA = readStagedGift(
          await giftOf(db, unpostedA.donationId),
        );

        await insertReceiptLog({
          tenantId: fx.A.tenant,
          stagedGiftId: postedA2.gift.id,
          donorId: readText(postedA2.gift.donor_id),
          status: "bounced",
          purpose: "receipt",
        });

        const mobRefused = await asCaller(
          db,
          mobA,
          "SELECT public.request_receipt_resends($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) AS r",
          [
            fx.A.tenant,
            randomUUID(),
            JSON.stringify([
              {
                donation_id: postedA1.intake.donationId,
                staged_gift_id: postedA1.gift.id,
              },
            ]),
            "Quarterly receipt resend",
            "bulk_action",
            "{}",
            "{}",
            "{}",
          ],
        );

        expect(mobRefused.ok).toBe(false);
        expect(mobRefused.code).toBe("42501");

        const batchKey = randomUUID();

        const mixedItems = [
          {
            donation_id: postedA1.intake.donationId,
            staged_gift_id: postedA1.gift.id,
          },
          {
            donation_id: postedB.intake.donationId,
            staged_gift_id: postedB.gift.id,
          },
          {
            donation_id: unpostedA.donationId,
            staged_gift_id: unpostedGiftA.id,
          },
          {
            donation_id: postedA2.intake.donationId,
            staged_gift_id: postedA2.gift.id,
          },
        ];

        const bulkRes = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.request_receipt_resends($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) AS r",
            [
              fx.A.tenant,
              batchKey,
              JSON.stringify(mixedItems),
              "Resend quarterly receipts",
              "bulk_action",
              JSON.stringify({ count: 4 }),
              JSON.stringify({ totalCount: 4 }),
              JSON.stringify({ confirmationToken: batchKey }),
            ],
          ),
        );

        const batchObj = readRow(bulkRes.batch);

        expect(batchObj.status).toBe("complete_with_issues");
        expect(batchObj.executionMode).toBe("immediate");
        expect(batchObj.summary).toEqual({
          processed: 4,
          succeeded: 1,
          skipped: 2,
          failed: 1,
          followUpTasksCreated: 1,
        });
        expect(batchObj.results).toHaveLength(4);

        if (!Array.isArray(batchObj.results)) {
          throw new TypeError("Expected receipt resend results");
        }

        const results = readRows(batchObj.results);

        expect(results[0]).toMatchObject({
          contributionId: postedA1.intake.donationId,
          status: "succeeded",
        });
        expect(readRow(results[0]).dispatchRequestId).toBeTruthy();
        expect(results[1]).toMatchObject({
          contributionId: postedB.intake.donationId,
          status: "skipped",
          skipReason: "contribution_not_found",
        });
        expect(results[2]).toMatchObject({
          contributionId: unpostedA.donationId,
          status: "skipped",
          skipReason: "unposted_line_based_receipt",
        });
        expect(results[3]).toMatchObject({
          contributionId: postedA2.intake.donationId,
          status: "failed",
        });
        expect(readRow(results[3]).taskId).toBeTruthy();

        await role(db, null);

        const orgBLedgerCount = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS c FROM public.workflow_dispatch_requests WHERE tenant_id = $1",
                [fx.B.tenant],
              )
            ).rows[0],
          ).c,
        );

        expect(orgBLedgerCount).toBe(0);

        const taskRow = readRow(
          (
            await db.query(
              `SELECT title, issue_type, status
               FROM public.mission_control_tasks
              WHERE tenant_id = $1 AND id = $2`,
              [fx.A.tenant, readRow(results[3]).taskId],
            )
          ).rows[0],
        );

        expect(taskRow).toEqual({
          title: "Resolve bulk contribution action failure",
          issue_type: "receipt_failed",
          status: "open",
        });

        const linkRow = readRow(
          (
            await db.query(
              `SELECT record_type, record_id
               FROM public.mission_control_task_links
              WHERE tenant_id = $1 AND task_id = $2`,
              [fx.A.tenant, readRow(results[3]).taskId],
            )
          ).rows[0],
        );

        expect(linkRow).toEqual({
          record_type: "contribution",
          record_id: postedA2.intake.donationId,
        });

        const replayBulk = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.request_receipt_resends($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) AS r",
            [
              fx.A.tenant,
              batchKey,
              JSON.stringify(mixedItems),
              "Resend quarterly receipts",
              "bulk_action",
              JSON.stringify({ count: 4 }),
              JSON.stringify({ totalCount: 4 }),
              JSON.stringify({ confirmationToken: batchKey }),
            ],
          ),
        );

        expect(replayBulk.outcome).toBe("replay");
        expect(readRowId(replayBulk.batch)).toBe(batchObj.id);

        const conflictBulk = await asCaller(
          db,
          financeA,
          "SELECT public.request_receipt_resends($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) AS r",
          [
            fx.A.tenant,
            batchKey,
            JSON.stringify(mixedItems),
            "Different batch reason",
            "bulk_action",
            "{}",
            "{}",
            "{}",
          ],
        );

        expect(conflictBulk.ok).toBe(false);
        expect(conflictBulk.code).toBe("23505");

        const separateGift = await createPostedGift(fx.A, financeA);

        const singleSlashZero = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
            [
              fx.A.tenant,
              separateGift.intake.donationId,
              separateGift.gift.id,
              null,
              `${batchKey}/0`,
              "contribution_hub",
              null,
            ],
          ),
        );

        expect(singleSlashZero.outcome).toBe("queued");
        expect(singleSlashZero.dispatch_request_id).not.toBe(
          readRow(results[0]).dispatchRequestId,
        );

        const shadowSourceKey = randomUUID();
        const shadowTargetKey = randomUUID();

        const shadowBatch = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.request_receipt_resends($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) AS r",
            [
              fx.A.tenant,
              shadowSourceKey,
              JSON.stringify([
                {
                  donation_id: postedA1.intake.donationId,
                  staged_gift_id: postedA1.gift.id,
                },
              ]),
              "Shadow source batch",
              "bulk_action",
              "{}",
              "{}",
              JSON.stringify({ confirmationToken: shadowTargetKey }),
            ],
          ),
        );

        const independentTargetBatch = outcomeOf(
          await asCaller(
            db,
            financeA2,
            "SELECT public.request_receipt_resends($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) AS r",
            [
              fx.A.tenant,
              shadowTargetKey,
              JSON.stringify([
                {
                  donation_id: postedA1.intake.donationId,
                  staged_gift_id: postedA1.gift.id,
                },
              ]),
              "Independent target batch",
              "bulk_action",
              "{}",
              "{}",
              "{}",
            ],
          ),
        );

        expect(independentTargetBatch.outcome).toBe("completed");
        expect(readRowId(independentTargetBatch.batch)).not.toBe(
          readRowId(shadowBatch.batch),
        );

        await role(db, null);
        const legacyRunningKey = randomUUID();
        const postedA3 = await createPostedGift(fx.A, financeA);
        const postedA4 = await createPostedGift(fx.A, financeA);

        const creatorProfileId = readRowId(
          (
            await db.query(
              "SELECT id FROM public.profiles WHERE user_id = $1 OR id = $1 LIMIT 1",
              [financeA.user],
            )
          ).rows[0],
        );

        await db.query(
          `INSERT INTO public.contribution_operation_batches (
             id, tenant_id, operation, risk_level, source_surface, status, execution_mode,
             total_count, reason, confirmation_snapshot, created_by_profile_id, started_at
           )
           VALUES ($1, $2, 'resend_receipt', 'low', 'bulk_action', 'running', 'background',
                   2, 'Resume earlier batch', $3::jsonb, $4, now())`,
          [
            legacyRunningKey,
            fx.A.tenant,
            JSON.stringify({
              confirmationToken: legacyRunningKey,
            }),
            creatorProfileId,
          ],
        );
        await db.query(
          `INSERT INTO public.contribution_operation_batch_items (
             batch_id, tenant_id, record_index, resource_type, resource_id,
             donation_id, staged_gift_id, status, payload, result
           )
           VALUES ($1, $2, 0, 'donation', $3, $3, $4, 'running', $5::jsonb, '{}'::jsonb),
                  ($1, $2, 1, 'donation', $6, $6, $7, 'pending', $8::jsonb, '{}'::jsonb)`,
          [
            legacyRunningKey,
            fx.A.tenant,
            postedA3.intake.donationId,
            postedA3.gift.id,
            JSON.stringify({ stagedGiftId: postedA3.gift.id }),
            postedA4.intake.donationId,
            postedA4.gift.id,
            JSON.stringify({ stagedGiftId: postedA4.gift.id }),
          ],
        );

        const legacyTwoItems = [
          {
            donation_id: postedA3.intake.donationId,
            staged_gift_id: postedA3.gift.id,
          },
          {
            donation_id: postedA4.intake.donationId,
            staged_gift_id: postedA4.gift.id,
          },
        ];

        const otherStaffResume = await asCaller(
          db,
          financeA2,
          "SELECT public.request_receipt_resends($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) AS r",
          [
            fx.A.tenant,
            legacyRunningKey,
            JSON.stringify(legacyTwoItems),
            "Resume earlier batch",
            "bulk_action",
            "{}",
            "{}",
            "{}",
          ],
        );

        expect(otherStaffResume.ok).toBe(false);
        expect(otherStaffResume.code).toBe("42501");

        const partialResume = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.request_receipt_resends($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) AS r",
            [
              fx.A.tenant,
              legacyRunningKey,
              JSON.stringify(legacyTwoItems),
              "Resume earlier batch",
              "bulk_action",
              "{}",
              "{}",
              "{}",
            ],
          ),
        );

        expect(partialResume.outcome).toBe("running");
        expect(partialResume.batch).toMatchObject({
          status: "running",
          executionMode: "background",
          summary: { processed: 1, succeeded: 1 },
        });

        await role(db, null);

        const stillOpenRow = readRow(
          (
            await db.query(
              "SELECT status, execution_mode, finished_at FROM public.contribution_operation_batches WHERE id = $1",
              [legacyRunningKey],
            )
          ).rows[0],
        );

        expect(stillOpenRow).toEqual({
          status: "running",
          execution_mode: "background",
          finished_at: null,
        });

        await db.query(
          `UPDATE public.contribution_operation_batch_items
              SET status = 'succeeded', processed_at = clock_timestamp()
            WHERE batch_id = $1 AND record_index = 0`,
          [legacyRunningKey],
        );

        const creatorResume = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.request_receipt_resends($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) AS r",
            [
              fx.A.tenant,
              legacyRunningKey,
              JSON.stringify(legacyTwoItems),
              "Resume earlier batch",
              "bulk_action",
              "{}",
              "{}",
              "{}",
            ],
          ),
        );

        expect(creatorResume.outcome).toBe("completed");
        expect(creatorResume.batch).toMatchObject({
          status: "complete",
          executionMode: "immediate",
          summary: { processed: 2, succeeded: 2 },
        });

        await role(db, null);

        const finishedRow = readRow(
          (
            await db.query(
              "SELECT finished_at FROM public.contribution_operation_batches WHERE id = $1",
              [legacyRunningKey],
            )
          ).rows[0],
        );

        expect(finishedRow.finished_at).not.toBeNull();
      }));

    it("a failed bulk receipt resend reaches the tenant's staff in Needs Attention until a later resend is queued (AL-3339 ISM-31)", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const developmentA = await staff(db, fx.A, "development");
        const financeB = await staff(db, fx.B, "finance");
        const posted = await createPostedGift(fx.A, financeA);
        await insertReceiptLog({
          tenantId: fx.A.tenant,
          stagedGiftId: posted.gift.id,
          donorId: readText(posted.gift.donor_id),
          status: "bounced",
          purpose: "receipt",
        });
        const batchKey = randomUUID();

        const batch = readRow(
          outcomeOf(
            await asCaller(
              db,
              financeA,
              "SELECT public.request_receipt_resends($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) AS r",
              [
                fx.A.tenant,
                batchKey,
                JSON.stringify([
                  {
                    donation_id: posted.intake.donationId,
                    staged_gift_id: posted.gift.id,
                  },
                ]),
                "Resend a bounced receipt",
                "bulk_action",
                JSON.stringify({ count: 1 }),
                JSON.stringify({ totalCount: 1 }),
                JSON.stringify({ confirmationToken: batchKey }),
              ],
            ),
          ).batch,
        );

        if (!Array.isArray(batch.results)) {
          throw new TypeError("Expected receipt resend results");
        }

        const failed = readRow(readRows(batch.results)[0]);

        expect(failed.status).toBe("failed");

        const attention = async (who: Staff) => {
          const result = await asCaller(
            db,
            who,
            `SELECT task_id, issue_type, urgency, summary, details
               FROM public.mission_control_attention_items
              WHERE tenant_id = $1 AND status = 'open'`,
            [who.tenant],
          );

          expect(result.ok, result.message).toBe(true);

          return result.rows;
        };

        await expect(attention(financeA)).resolves.toEqual([
          {
            task_id: failed.taskId,
            issue_type: "receipt_failed",
            urgency: "critical",
            summary:
              "A bulk resend could not queue this receipt. Staff with permission to manage receipts can retry from the contribution.",
            details: { contributionId: posted.intake.donationId },
          },
        ]);
        await expect(attention(developmentA)).resolves.toHaveLength(1);
        await expect(attention(financeB)).resolves.toEqual([]);

        await role(db, null);
        await db.query(
          `INSERT INTO public.workflow_dispatch_requests
             (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context)
           VALUES ($1, 'contributions', 'contributions/receipt-resend.requested', 'staged_gift', $2, $3, $4::jsonb)`,
          [
            fx.A.tenant,
            posted.gift.id,
            `ism31-${randomUUID()}`,
            JSON.stringify({ donationId: posted.intake.donationId }),
          ],
        );
        await expect(attention(financeA)).resolves.toEqual([]);
      }));

    it("bulk receipt resend refuses 50-item batch when membership revocation commits while waiting on locks", () =>
      withTwoSessions(async (s1, s2, fx) => {
        const financeA = await staff(db, fx.A, "finance");

        const items = Array.from({ length: 50 }, () => ({
          donation_id: randomUUID(),
          staged_gift_id: randomUUID(),
        }));

        await s1.query("BEGIN");
        await s1.query(
          "UPDATE authz.memberships SET revoked_at = now() WHERE id = $1",
          [financeA.assignment],
        );

        await prepareCallerTx(s2, financeA);
        const pid2 = await pidOf(s2);

        const pendingBulk = launch(
          s2,
          "SELECT public.request_receipt_resends($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) AS r",
          [
            fx.A.tenant,
            randomUUID(),
            JSON.stringify(items),
            "Fifty-item batch revocation race",
            "bulk_action",
            "{}",
            "{}",
            "{}",
          ],
        );

        await expect(blockedBy(db, pid2)).resolves.toBe(true);
        await s1.query("COMMIT");
        const bulkWaitRes = await pendingBulk;
        await s2.query("ROLLBACK");

        expect(bulkWaitRes.ok).toBe(false);
        expect(bulkWaitRes.ok ? null : bulkWaitRes.code).toBe("42501");

        const batchCount = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS c FROM public.contribution_operation_batches WHERE tenant_id = $1",
                [fx.A.tenant],
              )
            ).rows[0],
          ).c,
        );

        expect(batchCount).toBe(0);
      }));

    it("relink_staged_gift_donor enforces isolation, mobilizer refusal, writes contribution_corrections atomically, has one command in tenant_guard, and rolls back on stale revision", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const mobA = await mobilizer(fx.A);

        const targetDonorA = await existingDonor(db, fx.A, {
          name: "Relink Target",
          email: uniqueEmail("relink-target"),
        });

        const intakeA = await giftIntake(db, fx.A, {
          lines: [{ amount: 6500 }],
        });

        await pay(db, intakeA);
        const giftA = readStagedGift(await giftOf(db, intakeA.donationId));
        const revA = await stagedUpdatedAt(giftA.id);

        const intakeB = await giftIntake(db, fx.B, {
          lines: [{ amount: 5500 }],
        });

        await pay(db, intakeB);
        const giftB = readStagedGift(await giftOf(db, intakeB.donationId));
        const revB = await stagedUpdatedAt(giftB.id);

        const crossOrg = await asCaller(
          db,
          financeA,
          "SELECT public.relink_staged_gift_donor($1, $2, $3, $4::timestamptz, $5, $6, true) AS r",
          [
            fx.A.tenant,
            giftB.id,
            targetDonorA,
            revB,
            "Cross-org relink attempt",
            "contribution_hub",
          ],
        );

        expect(crossOrg.ok).toBe(false);
        expect(crossOrg.code).toBe("P0002");

        const mobRefused = await asCaller(
          db,
          mobA,
          "SELECT public.relink_staged_gift_donor($1, $2, $3, $4::timestamptz, $5, $6, true) AS r",
          [
            fx.A.tenant,
            giftA.id,
            targetDonorA,
            revA,
            "Mobilizer relink attempt",
            "contribution_hub",
          ],
        );

        expect(mobRefused.ok).toBe(false);
        expect(mobRefused.code).toBe("42501");

        const badSurface = await asCaller(
          db,
          financeA,
          "SELECT public.relink_staged_gift_donor($1, $2, $3, $4::timestamptz, $5, $6, true) AS r",
          [
            fx.A.tenant,
            giftA.id,
            targetDonorA,
            revA,
            "Bad surface relink",
            "api",
          ],
        );

        expect(badSurface.ok).toBe(false);
        expect(badSurface.code).toBe("22023");

        const staleRefused = await asCaller(
          db,
          financeA,
          "SELECT public.relink_staged_gift_donor($1, $2, $3, $4::timestamptz, $5, $6, true) AS r",
          [
            fx.A.tenant,
            giftA.id,
            targetDonorA,
            "2020-01-01T00:00:00Z",
            "Stale revision relink",
            "contribution_hub",
          ],
        );

        expect(staleRefused.ok).toBe(false);
        expect(staleRefused.code).toBe("40001");

        await role(db, null);

        const zeroCorrections = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS c FROM public.contribution_corrections WHERE tenant_id = $1 AND staged_gift_id = $2",
                [fx.A.tenant, giftA.id],
              )
            ).rows[0],
          ).c,
        );

        expect(zeroCorrections).toBe(0);

        const originalDonorId = readText(giftA.donor_id);

        const relinked = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.relink_staged_gift_donor($1, $2, $3, $4::timestamptz, $5, $6, true) AS r",
            [
              fx.A.tenant,
              giftA.id,
              targetDonorA,
              revA,
              "Matched household donor record",
              "donor_crm_record",
            ],
          ),
        );

        expect(relinked).toMatchObject({
          tenant_id: fx.A.tenant,
          staged_gift_id: giftA.id,
          donation_id: intakeA.donationId,
          from_donor_id: originalDonorId,
          donor_id: targetDonorA,
        });
        expect(relinked.correction_id).toBeTruthy();

        await role(db, null);

        const correctionRow = readRow(
          (
            await db.query(
              `SELECT id, donation_id, staged_gift_id, correction_type, status,
                    reason, source_surface, before_summary, after_summary, applied_at
               FROM public.contribution_corrections
              WHERE tenant_id = $1 AND id = $2`,
              [fx.A.tenant, relinked.correction_id],
            )
          ).rows[0],
        );

        expect(correctionRow).toMatchObject({
          id: relinked.correction_id,
          donation_id: intakeA.donationId,
          staged_gift_id: giftA.id,
          correction_type: "donor_relink",
          status: "applied",
          reason: "Matched household donor record",
          source_surface: "donor_crm_record",
          before_summary: { donorId: originalDonorId },
          after_summary: { donorId: targetDonorA },
        });
        expect(correctionRow.applied_at).not.toBeNull();

        const signatures = await db.query(
          `SELECT p.oid::regprocedure::text AS signature FROM pg_catalog.pg_proc p
            WHERE p.proname = 'relink_staged_gift_donor' ORDER BY p.oid::regprocedure::text COLLATE "C"`,
        );

        const args = "(uuid,uuid,uuid,timestamp with time zone,text,text";

        expect(signatures.rows).toEqual([
          { signature: `relink_staged_gift_donor${args})` },
          { signature: `relink_staged_gift_donor${args},boolean)` },
          {
            signature: `tenant_guard.relink_staged_gift_donor${args},boolean)`,
          },
        ]);
      }));

    it("relink_staged_gift_donor leaves zero contribution_corrections when revocation commits while waiting on locks", () =>
      withTwoSessions(async (s1, s2, fx) => {
        const financeA = await staff(db, fx.A, "finance");

        const targetDonorA = await existingDonor(db, fx.A, {
          name: "Race Donor",
          email: uniqueEmail("race-donor"),
        });

        const { gift, rev } = await committedUnpostedGift(fx.A);

        await s1.query("BEGIN");
        await s1.query(
          "UPDATE authz.memberships SET revoked_at = now() WHERE id = $1",
          [financeA.assignment],
        );

        await prepareCallerTx(s2, financeA);
        const pid2 = await pidOf(s2);

        const pendingRelink = launch(
          s2,
          "SELECT public.relink_staged_gift_donor($1, $2, $3, $4::timestamptz, $5, $6, true) AS r",
          [
            fx.A.tenant,
            gift.id,
            targetDonorA,
            rev,
            "Relink during revocation",
            "contribution_hub",
          ],
        );

        await expect(blockedBy(db, pid2)).resolves.toBe(true);
        await s1.query("COMMIT");
        const relinkWaitRes = await pendingRelink;
        await s2.query("ROLLBACK");

        expect(relinkWaitRes.ok).toBe(false);
        expect(relinkWaitRes.ok ? null : relinkWaitRes.code).toBe("42501");

        const correctionCount = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS c FROM public.contribution_corrections WHERE tenant_id = $1",
                [fx.A.tenant],
              )
            ).rows[0],
          ).c,
        );

        expect(correctionCount).toBe(0);
      }));

    it("staff_contributions_summary enforces caller auth, counts settled-but-unposted in pending, excludes $0 reversed posted gifts, and isolates tenants", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const financeB = await staff(db, fx.B, "finance");
        const donorA = await donorMember(fx.A);
        const feeIdA = await feeFund(db, fx.A);

        await createPostedGift(fx.B, financeB, [{ amount: 90_000 }]);

        await giftIntake(db, fx.A, {
          lines: [{ amount: 1500 }],
          status: "pending",
        });

        await giftIntake(db, fx.A, {
          lines: [{ amount: 2000 }],
          status: "processing",
        });

        const settledUnposted = await giftIntake(db, fx.A, {
          lines: [{ amount: 4500 }],
        });

        await pay(db, settledUnposted);

        const postedA = await createPostedGift(fx.A, financeA, [
          { fund: fx.A.fund, amount: 10_000 },
          { fund: feeIdA, amount: 300, fee: true },
        ]);

        const fullyReversedA = await createPostedGift(fx.A, financeA, [
          { fund: fx.A.fund, amount: 5000 },
        ]);

        await role(db, null);
        await db.query(
          `INSERT INTO public.posted_gift_entries (
             tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id,
             currency, entry_kind, amount_delta_cents, source_key
           )
           SELECT tenant_id, posted_gift_id, id, $3, 'usd', 'refund_reversal', -amount, 'full-rev/' || id
             FROM public.posted_gift_lines
            WHERE tenant_id = $1 AND posted_gift_id = $2`,
          [fx.A.tenant, fullyReversedA.postedGiftId, fx.A.entity],
        );

        const legacyDonorA = await existingDonor(db, fx.A, {
          name: "Legacy Summary Donor",
          email: uniqueEmail("legsum"),
        });

        await db.query(
          `INSERT INTO public.donations (tenant_id, donor_id, fund_id, amount, currency, status, intake_format)
           VALUES ($1, $2, $3, 2500, 'usd', 'completed', 'legacy_header')`,
          [fx.A.tenant, legacyDonorA, fx.A.fund],
        );

        const summaryA = await asCaller(
          db,
          financeA,
          "SELECT total_received, successful_count, pending_amount, pending_count, average_gift, recurring_count FROM public.staff_contributions_summary()",
        );

        expect(summaryA.ok).toBe(true);
        expect(summaryA.rows).toEqual([
          {
            total_received: "12500",
            successful_count: "2",
            pending_amount: "6500",
            pending_count: "2",
            average_gift: "6250.0000000000000000",
            recurring_count: "0",
          },
        ]);

        const forgedSummary = await asCaller(
          db,
          financeA,
          "SELECT * FROM public.staff_contributions_summary()",
          [],
          {
            "x-asym-tenant": fx.B.tenant,
            "x-asym-assignment": financeA.assignment,
          },
        );

        expect(forgedSummary.ok).toBe(false);
        expect(forgedSummary.code).toBe("42501");

        const donorSummary = await asCaller(
          db,
          donorA,
          "SELECT * FROM public.staff_contributions_summary()",
        );

        expect(donorSummary.ok).toBe(false);
        expect(donorSummary.code).toBe("42501");

        await role(db, "service_role");

        const serviceRoleSummary = await attempt(
          db,
          "SELECT * FROM public.staff_contributions_summary()",
        );

        expect(serviceRoleSummary.ok).toBe(false);
        expect(serviceRoleSummary.code).toBe("42501");

        await role(db, null);

        const legacySummaryExists = readBoolean(
          readRow(
            (
              await db.query(
                "SELECT to_regprocedure('public.admin_contributions_summary(uuid)') IS NOT NULL AS present",
              )
            ).rows[0],
          ).present,
        );

        expect(legacySummaryExists).toBe(true);
        expect(postedA.postedGiftId).toBeTruthy();
      }));

    it("session read policies and column grants isolate tenants, hide non-receipt email_send_logs and sensitive columns, and deny donors", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const financeB = await staff(db, fx.B, "finance");
        const donorA = await donorMember(fx.A);

        const postedA = await createPostedGift(fx.A, financeA);
        const postedB = await createPostedGift(fx.B, financeB);

        await role(db, null);
        await db.query(
          `INSERT INTO public.contribution_operation_audit_events (
             tenant_id, donation_id, staged_gift_id, operation, source_surface, reason
           )
           VALUES ($1, $2, $3, 'resend_receipt', 'contribution_hub', 'Org A audit'),
                  ($4, $5, $6, 'resend_receipt', 'contribution_hub', 'Org B audit')`,
          [
            fx.A.tenant,
            postedA.intake.donationId,
            postedA.gift.id,
            fx.B.tenant,
            postedB.intake.donationId,
            postedB.gift.id,
          ],
        );

        await db.query(
          `INSERT INTO public.contribution_receipt_delivery_policies (tenant_id, default_choice)
           VALUES ($1, 'email'), ($2, 'pdf')
           ON CONFLICT (tenant_id) DO NOTHING`,
          [fx.A.tenant, fx.B.tenant],
        );

        const receiptLogA = await insertReceiptLog({
          tenantId: fx.A.tenant,
          stagedGiftId: postedA.gift.id,
          donorId: readText(postedA.gift.donor_id),
          status: "sent",
          purpose: "receipt",
        });

        await insertReceiptLog({
          tenantId: fx.A.tenant,
          stagedGiftId: null,
          donorId: financeA.user,
          status: "sent",
          purpose: "auth_recovery",
          sourceKind: "auth_request",
          sourceId: randomUUID(),
          recipientKind: "login",
        });

        await insertReceiptLog({
          tenantId: fx.B.tenant,
          stagedGiftId: postedB.gift.id,
          donorId: readText(postedB.gift.donor_id),
          status: "sent",
          purpose: "receipt",
        });

        const staffAudit = await asCaller(
          db,
          financeA,
          "SELECT id, tenant_id, donation_id, staged_gift_id, operation, source_surface, reason, downstream_effects, created_at FROM public.contribution_operation_audit_events",
        );

        expect(staffAudit.ok).toBe(true);
        expect(staffAudit.rows).toHaveLength(1);
        expect(readRow(staffAudit.rows[0]).tenant_id).toBe(fx.A.tenant);

        const staffPolicy = await asCaller(
          db,
          financeA,
          "SELECT tenant_id, default_choice, allow_defer, defer_reason_required, require_delivery_action, email_capability, pdf_capability FROM public.contribution_receipt_delivery_policies",
        );

        expect(staffPolicy.ok).toBe(true);
        expect(staffPolicy.rows).toHaveLength(1);
        expect(readRow(staffPolicy.rows[0]).tenant_id).toBe(fx.A.tenant);

        const staffLogs = await asCaller(
          db,
          financeA,
          "SELECT id, tenant_id, status, purpose, staged_gift_id, source_kind, source_id, resend_of, error_code, requested_at, sent_at FROM public.email_send_logs",
        );

        expect(staffLogs.ok).toBe(true);
        expect(staffLogs.rows).toHaveLength(1);
        expect(readRow(staffLogs.rows[0]).id).toBe(receiptLogA.id);
        expect(readRow(staffLogs.rows[0]).purpose).toBe("receipt");

        for (const forbiddenColumn of [
          "metadata",
          "consent",
          "request_digest",
          "idempotency_key",
          "resend_message_id",
          "error_message",
          "recipient_kind",
          "recipient_id",
        ]) {
          const deniedCol = await asCaller(
            db,
            financeA,
            `SELECT ${forbiddenColumn} FROM public.email_send_logs LIMIT 1`,
          );

          expect(deniedCol.ok, forbiddenColumn).toBe(false);
          expect(deniedCol.code, forbiddenColumn).toBe("42501");
        }

        const staffStagedCols = await asCaller(
          db,
          financeA,
          "SELECT id, review_reason, updated_at FROM public.staged_gifts WHERE id = $1",
          [postedA.gift.id],
        );

        expect(staffStagedCols.ok).toBe(true);
        expect(staffStagedCols.rows).toHaveLength(1);

        const staffCorrectionCols = await asCaller(
          db,
          financeA,
          "SELECT id, correction_type, created_at FROM public.contribution_corrections LIMIT 1",
        );

        expect(staffCorrectionCols.ok).toBe(true);

        const staffRequestCols = await asCaller(
          db,
          financeA,
          "SELECT id, action_type, reason, requested_by_profile_id, created_at, payload FROM public.contribution_correction_requests LIMIT 1",
        );

        expect(staffRequestCols.ok).toBe(true);

        const staffLinkCols = await asCaller(
          db,
          financeA,
          "SELECT allocation_id, last_error, created_at FROM public.donation_crm_links LIMIT 1",
        );

        expect(staffLinkCols.ok).toBe(true);

        const donorAudit = await asCaller(
          db,
          donorA,
          "SELECT id FROM public.contribution_operation_audit_events",
        );

        expect(donorAudit.ok).toBe(true);
        expect(donorAudit.rows).toEqual([]);

        const donorLogs = await asCaller(
          db,
          donorA,
          "SELECT id FROM public.email_send_logs",
        );

        expect(donorLogs.ok).toBe(true);
        expect(donorLogs.rows).toEqual([]);

        const donorStaged = await asCaller(
          db,
          donorA,
          "SELECT id FROM public.staged_gifts",
        );

        expect(donorStaged.ok).toBe(true);
        expect(donorStaged.rows).toEqual([]);
      }));
  },
);

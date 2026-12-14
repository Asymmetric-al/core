import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createProviderSession } from "../shared/provider-session";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  inTx,
  outcomeOf,
  pay,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  uniqueEmail,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const MIGRATION = "20270202010000_al2681_returned_gift_closing_state.sql";
const ROLLBACK = `rollback_${MIGRATION}`;

const migrationSql = (name: string) =>
  readFileSync(
    path.resolve(process.cwd(), "supabase/migrations", name),
    "utf-8",
  )
    .replace(/^\s*BEGIN;\s*$/m, "")
    .replace(/^\s*COMMIT;\s*$/m, "");

const EXHAUSTED = "Pre-posted reversals exhaust gift balance.";
const CLOSED = "staged_gift_refunded_or_closed";

const REASON = {
  refunds: "Full amount refunded before posting.",
  dispute: "Full amount reversed by a lost payment dispute before posting.",
  both: "Full amount returned by refunds and a lost payment dispute before posting.",
};

const BASE_DEFINITIONS: Record<string, string> = {
  "platform.set_tenant_status(uuid,text,text)":
    "fce5f82c0e18746b16af3b5179b2b482",
  "private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)":
    "0db160f8d121220b81c22fd99310f49e",
  "private.queue_receipt_resend(tenant_guard.command_context,uuid,uuid,uuid,text,text,jsonb)":
    "fcf8f229655803ee6da4c3ad837b6651",
  "tenant_guard.auto_post_staged_gift(uuid,uuid)":
    "c49ab7c72d35875774e6ed68d6f74c8d",
  "tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)":
    "ea0ffcaaded3e1be90fdec46d051d6ae",
  "tenant_guard.resolve_gift_hold(uuid,uuid,text)":
    "26571510155951b0445a6e420ee031fc",
};

const NEW_FUNCTIONS = [
  "private.settle_returned_staged_gift(uuid,uuid,text,uuid)",
  "private.lock_staged_gift_payment(uuid,uuid)",
  "private.receipt_resend_has_source(uuid,uuid)",
  "private.returned_staged_gift_closed(uuid,uuid)",
  "tenant_guard.close_returned_staged_gift(uuid,uuid)",
  "public.close_returned_staged_gift(uuid,uuid)",
];

describe.skipIf(!ADMIN_URL)(
  "returned unposted gifts close as refunded or voided, reopen when a reversal is undone, and never reach the ledger",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function rpc(sql: string, args: unknown[]) {
      await role(db, null);
      await db.query(
        "select pg_catalog.set_config('app.current_tenant_id','',true)",
      );
      await role(db, "service_role");
      const r = await attempt(db, sql, args);
      await role(db, null);

      if (!r.ok) {
        throw new Error(`${r.code} ${r.message}`);
      }

      return r.rows[0].r as Record<string, unknown>;
    }

    async function stage(side: Side, surname: string, autoPost = false) {
      const finance = await staff(db, side, "finance");
      const admin = await staff(db, side, "admin");

      await db.query(
        "update public.legal_entities set tax_id='99-0011223' where id=$1",
        [side.entity],
      );
      outcomeOf(
        await asCaller(
          db,
          admin,
          "select public.set_auto_posting_enabled($1,$2,$3) r",
          [side.tenant, autoPost, "Configure posting lane"],
        ),
      );

      const email = `${randomUUID()}@example.test`;
      await existingDonor(db, side, { name: `Ada ${surname}`, email });

      const intake = await giftIntake(db, side, {
        lines: [
          { amount: 6000 },
          { amount: 3900 },
          { amount: 100, fund: await feeFund(db, side), fee: true },
        ],
        contact: { email, first: "Ada", last: surname },
      });

      const { pi } = await pay(db, intake);
      const row = (await giftOf(db, intake.donationId))!;

      return {
        side,
        admin,
        finance,
        pi,
        donation: intake.donationId,
        stageId: row.id as string,
      };
    }

    type Stage = Awaited<ReturnType<typeof stage>>;

    async function change(
      s: Stage,
      kind: "dispute" | "refund",
      amount: number,
      status: string,
      id = (kind === "refund" ? "re_" : "dp_") +
        randomUUID().replaceAll("-", ""),
    ) {
      const type =
        kind === "dispute"
          ? "charge.dispute.updated"
          : status === "failed"
            ? "refund.failed"
            : "refund.updated";

      const event = await storeEvent(db, s.side, {
        type,
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: kind,
              id,
              amount,
              status,
              currency: "usd",
              livemode: false,
              payment_intent: s.pi,
            },
          },
        }),
      });

      const c = await claimEvent(db, event.id);
      await expect(
        rpc("select public.defer_payment_event($1,$2) r", [
          event.id,
          c.attempt,
        ]),
      ).resolves.toMatchObject({ outcome: "deferred" });

      const claim = await rpc(`select public.claim_deferred_${kind}($1) r`, [
        event.id,
      ]);

      expect(claim.claimed).toBe(true);

      const reduced = await rpc(
        `select public.reduce_deferred_${kind}($1,$2) r`,
        [event.id, claim.attempt],
      );

      return { id, reduced };
    }

    async function state(s: Stage) {
      const { rows } = await db.query(
        `select g.status, g.review_reason, d.refund_amount::int refund_amount, d.status payment
           from public.staged_gifts g join public.donations d on d.tenant_id=g.tenant_id and d.id=g.donation_id
          where g.tenant_id=$1 and g.id=$2`,
        [s.side.tenant, s.stageId],
      );

      return rows[0] as {
        status: string;
        review_reason: string | null;
        refund_amount: number;
        payment: string;
      };
    }

    async function history(s: Stage) {
      const { rows } = await db.query(
        `select action, user_id, details from public.audit_logs
          where tenant_id=$1 and resource_type='staged_gift' and resource_id=$2
            and action in ('staged_gift_closed_returned','staged_gift_reopened_after_reversal')
          order by created_at, action`,
        [s.side.tenant, s.stageId],
      );

      return rows as {
        action: string;
        user_id: string | null;
        details: Record<string, unknown>;
      }[];
    }

    async function twin(side: Side, stuck: boolean) {
      const t = await stage(side, stuck ? "StuckTwin" : "ClosedTwin");
      await change(t, "refund", 6000, "succeeded");
      await change(t, "refund", 4000, "succeeded");

      if (stuck) {
        await db.query(
          "update public.staged_gifts set status='needs_review', review_reason='held' where tenant_id=$1 and id=$2",
          [side.tenant, t.stageId],
        );
        await db.query(
          "update public.donations set refund_amount=0, refunded_at=null where tenant_id=$1 and id=$2",
          [side.tenant, t.donation],
        );
      }

      const snapshot = async () => ({
        state: await state(t),
        history: await history(t),
        holds: await openHolds(t),
        ledger: await ledgerRows(side.tenant),
      });

      const before = await snapshot();
      expect(before.state.status).toBe(stuck ? "needs_review" : "refunded");

      return {
        stageId: t.stageId,
        untouched: async () =>
          await expect(snapshot()).resolves.toEqual(before),
      };
    }

    async function ledgerRows(tenant: string) {
      return (
        await db.query(
          "select count(*)::int n from public.posted_gifts where tenant_id=$1",
          [tenant],
        )
      ).rows[0].n as number;
    }

    async function openHolds(s: Stage) {
      return (
        await db.query(
          "select id, reason from public.staged_gift_holds where tenant_id=$1 and staged_gift_id=$2 and resolved_at is null order by id",
          [s.side.tenant, s.stageId],
        )
      ).rows as { id: string; reason: string }[];
    }

    async function approve(s: Stage) {
      const rev = (
        await db.query(
          "select updated_at::text rev from public.staged_gifts where id=$1",
          [s.stageId],
        )
      ).rows[0].rev as string;

      return await asCaller(
        db,
        s.finance,
        "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
        [
          s.side.tenant,
          s.stageId,
          rev,
          randomUUID(),
          "Post returned gift check",
        ],
      );
    }

    const resolveHold = (s: Stage, hold: string) =>
      asCaller(db, s.finance, "select public.resolve_gift_hold($1,$2,$3) r", [
        s.side.tenant,
        hold,
        "Reviewed returned gift hold",
      ]);

    const closeCommand = (who: Staff, tenant: string, gift: string) =>
      asCaller(db, who, "select public.close_returned_staged_gift($1,$2) r", [
        tenant,
        gift,
      ]);

    async function postingAnswer(s: Stage) {
      await role(db, null);
      await db.query("savepoint posting_answer");

      try {
        await db.query(
          "update public.staged_gifts set status='needs_review', review_reason='held' where tenant_id=$1 and id=$2",
          [s.side.tenant, s.stageId],
        );
        await db.query(
          "update public.donations set refund_amount=0, refunded_at=null where tenant_id=$1 and id=$2",
          [s.side.tenant, s.donation],
        );

        for (const hold of await openHolds(s)) {
          await db.query("set local role tenant_guard");
          await db.query(
            "select pg_catalog.set_config('app.gift_hold_resolution',$1,true), pg_catalog.set_config('app.current_tenant_id',$2,true)",
            [hold.id, s.side.tenant],
          );
          await db.query(
            `update public.staged_gift_holds set resolved_at=clock_timestamp(), resolved_by=$2,
                    resolved_assignment_id=$3, resolution_reason='Proof of posting answer',
                    resolution_details='{}'::jsonb
              where id=$1`,
            [hold.id, s.finance.user, s.finance.assignment],
          );
          await db.query(
            "select pg_catalog.set_config('app.gift_hold_resolution','',true), pg_catalog.set_config('app.current_tenant_id','',true)",
          );
          await role(db, null);
        }

        const answer = await approve(s);

        return answer.ok ? "posted" : (answer.message as string);
      } finally {
        await role(db, null);
        await db.query("rollback to savepoint posting_answer");
        await db.query("release savepoint posting_answer");
      }
    }

    async function operator() {
      const user = randomUUID();
      await role(db, null);
      await db.query("insert into auth.users (id) values ($1)", [user]);
      await db.query(
        "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'returned gifts', 'AL-2681 returned gift closure operator')",
        [user],
      );

      return user;
    }

    async function closeTenant(user: string, tenant: string) {
      await role(db, null);
      await db.query("savepoint close_tenant");
      const session = await createProviderSession(db, user);
      await db.query(
        "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', '', true)",
        [
          JSON.stringify({
            sub: user,
            role: "authenticated",
            aal: "aal2",
            session_id: session,
          }),
        ],
      );
      await db.query("set local role authenticated");

      try {
        await db.query(
          "select public.set_tenant_status($1::uuid, 'closed', 'Returned gift closure check') r",
          [tenant],
        );

        return "closed";
      } catch (error) {
        return (error as { message?: string }).message ?? String(error);
      } finally {
        await db.query("rollback to savepoint close_tenant");
        await db.query("release savepoint close_tenant");
        await role(db, null);
      }
    }

    it("closes a gift whose whole amount went back, refunded for refunds alone and voided with a lost dispute, exactly where posting refuses it as exhausted", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);

        const c1 = await stage(A, "TwoRefunds");
        await change(c1, "refund", 6000, "succeeded");
        expect((await state(c1)).status).toBe("needs_review");
        await change(c1, "refund", 4000, "succeeded");

        const c2 = await stage(A, "LostDispute");
        await change(c2, "dispute", 10_000, "lost");

        const c3 = await stage(A, "RefundThenLoss");
        await change(c3, "refund", 4000, "succeeded");
        await change(c3, "dispute", 6000, "lost");

        const c4 = await stage(A, "LossThenRefund");
        await change(c4, "dispute", 6000, "lost");
        expect((await state(c4)).status).toBe("needs_review");
        const c4Refund = await change(c4, "refund", 4000, "succeeded");
        expect(c4Refund.reduced).toMatchObject({ outcome: "applied" });

        const control = await stage(B, "Control");
        await change(control, "dispute", 6000, "lost");
        const controlBefore = await state(control);

        const expected = [
          [
            c1,
            "refunded",
            REASON.refunds,
            10_000,
            10_000,
            0,
            "refund_confirmed",
          ],
          [c2, "voided", REASON.dispute, 0, 0, 10_000, "dispute_lost"],
          [c3, "voided", REASON.both, 4000, 4000, 6000, "dispute_lost"],
          [c4, "voided", REASON.both, 4000, 4000, 6000, "refund_confirmed"],
        ] as const;

        for (const [
          s,
          status,
          reason,
          refundAmount,
          refunded,
          disputed,
          trigger,
        ] of expected) {
          await expect(state(s)).resolves.toEqual({
            status,
            review_reason: reason,
            refund_amount: refundAmount,
            payment: "completed",
          });
          await expect(history(s)).resolves.toEqual([
            {
              action: "staged_gift_closed_returned",
              user_id: null,
              details: {
                donation_id: s.donation,
                previous_status: "needs_review",
                status,
                refunded_cents: refunded,
                disputed_cents: disputed,
                trigger,
              },
            },
          ]);
          await expect(postingAnswer(s)).resolves.toBe(EXHAUSTED);
          await expect(approve(s)).resolves.toMatchObject({
            ok: false,
            code: "23514",
            message: CLOSED,
          });
        }

        outcomeOf(
          await asCaller(
            db,
            c1.admin,
            "select public.set_auto_posting_enabled($1,true,$2) r",
            [A.tenant, "Enable sweep check"],
          ),
        );
        await role(db, "service_role");

        const due = await db.query(
          "select d.id from public.money_due_work(1000) d where d.kind='auto_post'",
        );

        await role(db, null);
        const dueIds = due.rows.map((r) => r.id as string);

        for (const s of [c1, c2, c3, c4]) {
          expect(dueIds).not.toContain(s.stageId);
        }

        const summary = await asCaller(
          db,
          c1.finance,
          "select pending_amount::int pending_amount, pending_count::int pending_count from public.staff_contributions_summary()",
        );

        expect(summary.rows).toEqual([{ pending_amount: 0, pending_count: 0 }]);

        const resend = (s: Stage, donation = s.donation, gift = s.stageId) =>
          asCaller(
            db,
            s.finance,
            "select public.request_receipt_resend($1,$2,$3,$4,$5,$6,$7) r",
            [
              A.tenant,
              donation,
              gift,
              null,
              `returned-${randomUUID()}`,
              "contribution_hub",
              null,
            ],
          );

        for (const s of [c1, c2]) {
          await expect(resend(s)).resolves.toMatchObject({
            ok: false,
            code: "23514",
            message: "unposted_line_based_receipt",
          });
        }

        await role(db, null);
        await db.query("savepoint resend_controls");

        const donorOf = async (gift: string) =>
          (
            await db.query(
              "select donor_id from public.staged_gifts where tenant_id=$1 and id=$2",
              [A.tenant, gift],
            )
          ).rows[0].donor_id as string;

        await db.query(
          `insert into public.email_send_logs (
             tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
             staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, metadata
           )
           values ($1, $2, $2, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'sent',
                   '{"allowed":true}'::jsonb, $5, '{}'::jsonb)`,
          [
            A.tenant,
            `returned-receipt-${randomUUID()}`,
            c1.stageId,
            await donorOf(c1.stageId),
            "a".repeat(64),
          ],
        );
        expect(outcomeOf(await resend(c1))).toMatchObject({
          outcome: "queued",
          staged_gift_id: c1.stageId,
        });

        const postedGift = await stage(A, "PostedThenRefunded");
        expect((await approve(postedGift)).ok).toBe(true);
        await db.query(
          "update public.staged_gifts set status='refunded' where tenant_id=$1 and id=$2",
          [A.tenant, postedGift.stageId],
        );
        expect(outcomeOf(await resend(postedGift))).toMatchObject({
          outcome: "queued",
          staged_gift_id: postedGift.stageId,
        });

        const legacyDonor = await existingDonor(db, A, {
          name: "Ada Legacy",
          email: uniqueEmail("legacy"),
        });

        const legacyDonation = (
          await db.query(
            `insert into public.donations (tenant_id, donor_id, fund_id, amount, currency, status, intake_format)
             values ($1, $2, $3, 2500, 'usd', 'completed', 'legacy_header') returning id`,
            [A.tenant, legacyDonor, A.fund],
          )
        ).rows[0].id as string;

        const legacyGift = (
          await db.query(
            `insert into public.staged_gifts (tenant_id, donation_id, donor_id, fund_id, amount, currency, status, intake_format)
             values ($1, $2, $3, $4, 2500, 'usd', 'refunded', 'legacy_header') returning id`,
            [A.tenant, legacyDonation, legacyDonor, A.fund],
          )
        ).rows[0].id as string;

        await expect(
          resend(c1, legacyDonation, legacyGift),
        ).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: "legacy_staged_gift_refused",
        });

        await role(db, null);
        await db.query("rollback to savepoint resend_controls");
        await db.query("release savepoint resend_controls");

        await expect(closeTenant(await operator(), A.tenant)).resolves.toBe(
          "closed",
        );

        await expect(ledgerRows(A.tenant)).resolves.toBe(0);
        await expect(state(control)).resolves.toEqual(controlBefore);
        expect(controlBefore.status).toBe("needs_review");
        await expect(history(control)).resolves.toEqual([]);
        await expect(ledgerRows(B.tenant)).resolves.toBe(0);
      }));

    it("reopens a closed gift when a confirmed refund fails or a lost dispute is won, keeps the dispute hold so nothing posts silently, and blocks closure again", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const bTwin = await twin(B, false);

        const r1 = await stage(A, "FailedFull");
        const full = await change(r1, "refund", 10_000, "succeeded");
        expect((await state(r1)).status).toBe("refunded");
        await bTwin.untouched();
        await change(r1, "refund", 10_000, "failed", full.id);
        await bTwin.untouched();
        await expect(state(r1)).resolves.toMatchObject({
          status: "needs_review",
          review_reason: "Refund failed after confirmation",
          refund_amount: 0,
        });

        const r2 = await stage(A, "FailedAfterLoss", true);
        await change(r2, "dispute", 6000, "lost");
        const part = await change(r2, "refund", 4000, "succeeded");
        expect((await state(r2)).status).toBe("voided");
        await bTwin.untouched();
        await change(r2, "refund", 4000, "failed", part.id);
        await bTwin.untouched();
        await expect(state(r2)).resolves.toMatchObject({
          status: "needs_review",
          review_reason: "Refund failed after confirmation",
        });

        const r3 = await stage(A, "WonAfterLoss", true);
        const dispute = await change(r3, "dispute", 10_000, "lost");
        expect((await state(r3)).status).toBe("voided");
        await bTwin.untouched();
        await change(r3, "dispute", 10_000, "won", dispute.id);
        await bTwin.untouched();
        await expect(state(r3)).resolves.toMatchObject({
          status: "needs_review",
          review_reason: "held",
        });

        for (const [s, previous, trigger] of [
          [r1, "refunded", "refund_failed"],
          [r2, "voided", "refund_failed"],
          [r3, "voided", "dispute_won"],
        ] as const) {
          const entries = await history(s);
          expect(entries.map((e) => e.action)).toEqual([
            "staged_gift_closed_returned",
            "staged_gift_reopened_after_reversal",
          ]);
          expect(entries[1]!.details).toMatchObject({
            previous_status: previous,
            status: "needs_review",
            trigger,
          });
        }

        for (const s of [r2, r3]) {
          expect((await openHolds(s)).map((h) => h.reason)).toEqual([
            "dispute_review",
          ]);
          await expect(
            rpc("select public.auto_post_staged_gift($1) r", [s.stageId]),
          ).resolves.not.toMatchObject({ outcome: "posted" });
        }

        await expect(ledgerRows(A.tenant)).resolves.toBe(0);
        await expect(closeTenant(await operator(), A.tenant)).resolves.toBe(
          "tenant_has_active_obligations",
        );
      }));

    it("leaves a gift open while a reversal is not final, or does not cover the amount, and posting raises no exhaustion for it", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const bTwin = await twin(B, true);

        const pending = await stage(A, "PendingRefund");
        await change(pending, "refund", 10_000, "pending");

        const open = await stage(A, "OpenDispute");
        await change(open, "dispute", 10_000, "needs_response");

        const warning = await stage(A, "WarningDispute");
        await change(warning, "dispute", 10_000, "warning_needs_response");

        const partial = await stage(A, "PartialLoss");
        await change(partial, "dispute", 6000, "lost");

        const inFlight = await stage(A, "RefundInFlight");
        await role(db, null);
        await db.query(
          "insert into public.contribution_refund_attempts (tenant_id, donation_id, idempotency_key, requested_amount, state) values ($1, $2, $3, 10000, 'claimed')",
          [A.tenant, inFlight.donation, `in-flight-${randomUUID()}`],
        );

        for (const s of [pending, open, warning, partial, inFlight]) {
          const before = await state(s);
          expect(["received", "needs_review"]).toContain(before.status);
          expect(
            outcomeOf(await closeCommand(s.finance, A.tenant, s.stageId)),
          ).toMatchObject({ status: before.status, changed: false });
          await expect(history(s)).resolves.toEqual([]);
          await expect(postingAnswer(s)).resolves.not.toBe(EXHAUSTED);
          await bTwin.untouched();
        }

        await expect(postingAnswer(partial)).resolves.toBe("posted");
        await expect(ledgerRows(A.tenant)).resolves.toBe(0);
      }));

    it("refuses posting and hold resolution on a closed gift, and closes a gift stuck open before this change on the sweep's refusal or on its last hold", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const bTwin = await twin(B, true);

        const closed = await stage(A, "ClosedHeld");
        await change(closed, "dispute", 10_000, "lost");
        const [hold] = await openHolds(closed);
        expect(hold?.reason).toBe("dispute_review");
        await expect(resolveHold(closed, hold!.id)).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: CLOSED,
        });
        await expect(approve(closed)).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: CLOSED,
        });
        await expect(openHolds(closed)).resolves.toHaveLength(1);

        const unheld = await stage(A, "StuckUnheld");
        await change(unheld, "refund", 6000, "succeeded");
        await change(unheld, "refund", 4000, "succeeded");
        expect((await state(unheld)).status).toBe("refunded");
        await db.query(
          "update public.staged_gifts set status='needs_review', review_reason='held' where tenant_id=$1 and id=$2",
          [A.tenant, unheld.stageId],
        );
        await db.query(
          "update public.donations set refund_amount=0, refunded_at=null where tenant_id=$1 and id=$2",
          [A.tenant, unheld.donation],
        );
        outcomeOf(
          await asCaller(
            db,
            unheld.admin,
            "select public.set_auto_posting_enabled($1,true,$2) r",
            [A.tenant, "Enable sweep for stuck gift"],
          ),
        );
        await expect(
          rpc("select public.auto_post_staged_gift($1) r", [unheld.stageId]),
        ).resolves.toMatchObject({ outcome: "refused", refusal: CLOSED });
        expect((await state(unheld)).status).toBe("refunded");
        await bTwin.untouched();
        expect(
          (await history(unheld)).find(
            (e) => e.details.trigger === "auto_post",
          ),
        ).toMatchObject({
          action: "staged_gift_closed_returned",
          user_id: null,
          details: { previous_status: "needs_review", trigger: "auto_post" },
        });

        const held = await stage(A, "StuckHeld");
        await change(held, "dispute", 6000, "lost");
        await change(held, "refund", 4000, "succeeded");
        await db.query(
          "update public.staged_gifts set status='needs_review', review_reason='held' where tenant_id=$1 and id=$2",
          [A.tenant, held.stageId],
        );
        const [heldHold] = await openHolds(held);
        outcomeOf(await resolveHold(held, heldHold!.id));
        await expect(state(held)).resolves.toMatchObject({
          status: "voided",
          review_reason: REASON.both,
        });
        await bTwin.untouched();
        expect(
          (await history(held)).find(
            (e) => e.details.trigger === "hold_resolved",
          ),
        ).toMatchObject({
          action: "staged_gift_closed_returned",
          user_id: held.finance.user,
          details: {
            previous_status: "needs_review",
            trigger: "hold_resolved",
          },
        });

        await expect(ledgerRows(A.tenant)).resolves.toBe(0);
      }));

    it("gives staff one command that closes a stuck exhausted gift, leaves others alone, changes nothing twice and refuses anyone without the posting capability in the organization", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const bTwin = await twin(B, true);

        const stuck = await stage(A, "StuckByHand");
        await change(stuck, "refund", 6000, "succeeded");
        await change(stuck, "refund", 4000, "succeeded");
        await db.query(
          "update public.staged_gifts set status='needs_review', review_reason='held' where tenant_id=$1 and id=$2",
          [A.tenant, stuck.stageId],
        );
        await expect(openHolds(stuck)).resolves.toEqual([]);
        const before = (await history(stuck)).length;

        const open = await stage(A, "PartlyRefunded");
        await change(open, "refund", 3000, "succeeded");
        const openBefore = await state(open);

        const otherStaff = await staff(db, B, "finance");
        const development = await staff(db, A, "development");

        const member = async (kind: "donor" | "missionary") => {
          const user = randomUUID();
          await role(db, null);
          await db.query(
            "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
            [user, uniqueEmail(kind)],
          );

          const assignment = (
            await db.query(
              "insert into authz.memberships (user_id, tenant_id, role, is_active) values ($1, $2, $3, true) returning id",
              [user, A.tenant, kind],
            )
          ).rows[0].id as string;

          return { user, assignment, tenant: A.tenant };
        };

        for (const who of [
          otherStaff,
          await member("donor"),
          await member("missionary"),
          development,
        ]) {
          const refused = await closeCommand(who, A.tenant, stuck.stageId);
          expect(refused.ok).toBe(false);
          expect(refused.code).toBe("42501");
        }

        expect((await state(stuck)).status).toBe("needs_review");

        expect(
          outcomeOf(await closeCommand(stuck.finance, A.tenant, stuck.stageId)),
        ).toEqual({
          tenant_id: A.tenant,
          staged_gift_id: stuck.stageId,
          status: "refunded",
          changed: true,
        });
        const entries = await history(stuck);
        expect(entries).toHaveLength(before + 1);
        expect(
          entries.find((e) => e.details.trigger === "staff_close"),
        ).toMatchObject({
          action: "staged_gift_closed_returned",
          user_id: stuck.finance.user,
          details: { trigger: "staff_close", status: "refunded" },
        });

        expect(
          outcomeOf(await closeCommand(stuck.finance, A.tenant, stuck.stageId)),
        ).toMatchObject({ status: "refunded", changed: false });
        await expect(history(stuck)).resolves.toHaveLength(before + 1);
        await bTwin.untouched();

        const answer = (r: Awaited<ReturnType<typeof closeCommand>>) => ({
          ok: r.ok,
          code: r.code,
          message: r.message,
          constraint: r.constraint,
          hint: r.hint,
        });

        const missing = await closeCommand(
          stuck.finance,
          A.tenant,
          randomUUID(),
        );

        expect(missing).toMatchObject({
          ok: false,
          code: "P0002",
          message: "staged_gift_not_found",
        });
        expect(
          answer(await closeCommand(stuck.finance, A.tenant, bTwin.stageId)),
        ).toEqual(answer(missing));
        await bTwin.untouched();

        expect(
          outcomeOf(await closeCommand(open.finance, A.tenant, open.stageId)),
        ).toMatchObject({ status: openBefore.status, changed: false });
        await expect(state(open)).resolves.toEqual(openBefore);
        await expect(history(open)).resolves.toEqual([]);
        await expect(ledgerRows(A.tenant)).resolves.toBe(0);
      }));

    it("keeps the helpers off every request role, and its rollback restores the previous catalog exactly", () =>
      inTx(db, async () => {
        const may = async (fn: string, who: string) =>
          (
            await db.query(
              "select has_function_privilege($2, $1::regprocedure, 'EXECUTE') ok",
              [fn, who],
            )
          ).rows[0].ok as boolean;

        for (const fn of NEW_FUNCTIONS.slice(0, 4)) {
          for (const who of ["anon", "authenticated", "service_role"]) {
            await expect(may(fn, who), `${who} ${fn}`).resolves.toBe(false);
          }
        }

        for (const fn of NEW_FUNCTIONS.slice(0, 3)) {
          await expect(may(fn, "tenant_guard")).resolves.toBe(true);
        }

        await expect(may(NEW_FUNCTIONS[3]!, "tenant_guard")).resolves.toBe(
          false,
        );

        for (const fn of NEW_FUNCTIONS.slice(4)) {
          await expect(may(fn, "authenticated")).resolves.toBe(true);
          await expect(may(fn, "anon")).resolves.toBe(false);
          await expect(may(fn, "service_role")).resolves.toBe(false);
        }

        const catalog = async () =>
          (
            await db.query(
              `select p.oid::regprocedure::text fn, md5(pg_get_functiondef(p.oid)) def, p.proacl::text acl,
                      p.proowner::regrole::text owner
                 from pg_proc p where p.oid = any($1::regprocedure[]) order by 1`,
              [Object.keys(BASE_DEFINITIONS)],
            )
          ).rows as { fn: string; def: string; acl: string; owner: string }[];

        const forward = await catalog();
        expect(forward.map((r) => r.def)).not.toEqual(
          forward.map((r) => BASE_DEFINITIONS[r.fn]),
        );

        await db.query(migrationSql(ROLLBACK));

        const restored = await catalog();
        expect(Object.fromEntries(restored.map((r) => [r.fn, r.def]))).toEqual(
          BASE_DEFINITIONS,
        );
        expect(restored.map((r) => [r.fn, r.acl, r.owner])).toEqual(
          forward.map((r) => [r.fn, r.acl, r.owner]),
        );
        expect(
          (
            await db.query(
              "select count(*)::int n from pg_proc p where p.oid::regprocedure::text = any($1)",
              [NEW_FUNCTIONS],
            )
          ).rows[0].n,
        ).toBe(0);

        await db.query(migrationSql(MIGRATION));
        await expect(catalog()).resolves.toEqual(forward);
      }));
  },
);

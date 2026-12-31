import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { leftovers, removeTenantsAndLogins } from "./money-proofs-lane-harness";
import {
  reapplyGiftDateAtPayment,
  unwindGiftDateAtPayment,
} from "./wp8a-p2r1a-harness";
import {
  ADMIN_URL,
  readFailure,
  compareText,
  requiredFixture,
  IN_MIGRATE_JOB,
  ageIntake,
  asCaller,
  blockedBy,
  digest,
  existingDonor,
  giftIntake,
  giftOf,
  pay,
  paymentIntent,
  pidOf,
  recordReference,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  work,
} from "./wp8a-rest2a-harness";
import type { Outcome, Side, Staff } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const DAY = 86_400;
const STARTED_AT = Math.floor(Date.now() / 1000);
const now = () => STARTED_AT;

const reversalId = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

const compareCase = (a: string[], b: string[]) =>
  compareText(a.join(","), b.join(","));

type Listed = JsonObject & { id: string };

const refundOf = (pi: string, over: Partial<Listed> = {}): Listed => ({
  id: reversalId("re"),
  object: "refund",
  status: "succeeded",
  amount: 4000,
  currency: "usd",
  payment_intent: pi,
  created: now() - 7200,
  ...over,
});

const disputeOf = (pi: string, over: Partial<Listed> = {}): Listed => ({
  id: reversalId("dp"),
  object: "dispute",
  status: "needs_response",
  amount: 10_300,
  currency: "usd",
  payment_intent: pi,
  livemode: false,
  created: now() - 7200,
  ...over,
});

const listedPayment = (pi: string, over: JsonObject = {}) => ({
  id: pi,
  object: "payment_intent",
  status: "succeeded",
  amount: 10_300,
  amount_received: 10_300,
  currency: "usd",
  livemode: false,
  created: now() - 7200,
  paid_at: now() - 7200,
  ...over,
});

const reversalPage = (kind: "refund" | "dispute", items: Listed[]) => ({
  kind,
  items,
  complete: true,
  next_cursor: null,
  listed_at: Date.now() / 1000,
  created_gte: now() - 120 * DAY,
  starting_after: null,
});

const paymentPage = (payments: unknown[], gte = now() - 30 * DAY) => ({
  payments,
  complete: true,
  next_cursor: null,
  listed_at: Date.now() / 1000,
  created_gte: gte,
  starting_after: null,
});

const PRIVATE_HELPERS = [
  "private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamptz)",
  "private.open_comparison_case(uuid,uuid,text,text,text,uuid,uuid,jsonb,text,text)",
  "private.compare_bound_payment(uuid,uuid,text,uuid,uuid,jsonb,timestamptz)",
  "private.compare_payment_absences(uuid,uuid,text,uuid,boolean,timestamptz,boolean,jsonb)",
];

const GUARDED = [
  "tenant_guard.money_apply_payment_event(uuid)",
  "tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)",
  "tenant_guard.compare_provider_reversals(uuid,uuid,jsonb)",
];

const ADOPTION = "20270357365020_al3339_parked_payment_adoption.sql";
const SETTLE_MESSAGE = "20270357366510_al3702_settle_provider_message.sql";
const REFUND_TOTALS = "20270357366674_al3702_refund_totals.sql";

const FORWARD = "20270198010000_al2681_reconciliation_recovery.sql";
const ROLLBACK = "rollback_20270198010000_al2681_reconciliation_recovery.sql";

const LATER_FORWARD = "20270203010000_al2681_reconciliation_worker_guards.sql";

const LATER_ROLLBACK =
  "rollback_20270203010000_al2681_reconciliation_worker_guards.sql";

const migration = (name: string) =>
  readFileSync(
    path.resolve(process.cwd(), "supabase/migrations", name),
    "utf-8",
  )
    .replace(/^\s*BEGIN;\s*$/m, "")
    .replace(/^\s*COMMIT;\s*$/m, "");

const bodyOf = (file: string, fn: string) =>
  readText(
    new RegExp(
      `FUNCTION private\\.${fn}\\([\\s\\S]*?AS \\$\\$([\\s\\S]*?)\\$\\$;`,
    ).exec(migration(file))?.[1],
  );

describe.skipIf(!ADMIN_URL)(
  "provider reconciliation recovery: settled refund attempts no longer hide a refund, a late event after a snapshot adoption is stale, each reversal keeps its own case and a dismissal holds, snapshot adoption waits for an account's event writes, and a reversal page names where it continues from",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function inTx<T>(fn: () => Promise<T>) {
      await db.query("BEGIN");

      try {
        return await fn();
      } finally {
        await db.query("ROLLBACK");
      }
    }

    async function asService(sql: string, params: unknown[]): Promise<Outcome> {
      await role(db, null);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");
      await db.query("SAVEPOINT recovery_service");

      let result: unknown;

      try {
        result = (await db.query(sql, params)).rows[0];
        await db.query("RELEASE SAVEPOINT recovery_service");
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT recovery_service");
        const err = readFailure(error);

        return { refusal: `${err.code} ${err.message}` };
      } finally {
        await role(db, null);
      }

      return readCommand(result);
    }

    const compareReversals = (accountRow: string, page: unknown) =>
      asService(
        "SELECT public.compare_provider_reversals($1, $2::jsonb) AS r",
        [accountRow, JSON.stringify(page)],
      );

    const comparePayments = (accountRow: string, page: unknown) =>
      asService("SELECT public.compare_provider_payments($1, $2::jsonb) AS r", [
        accountRow,
        JSON.stringify(page),
      ]);

    const position = (accountRow: string, kind: "refund" | "dispute") =>
      compareReversals(accountRow, { kind, position: true });

    async function accountRowOf(tenant: string) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            "SELECT id FROM public.payment_provider_accounts WHERE tenant_id = $1 AND livemode = false ORDER BY created_at LIMIT 1",
            [tenant],
          )
        ).rows[0],
      );
    }

    async function casesOf(tenant: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT id, kind, provenance, payment_object_id, donation_id, provider_object, resolution, resolved_at
             FROM public.payment_event_cases WHERE tenant_id = $1 ORDER BY created_at, id`,
            [tenant],
          )
        ).rows,
      );
    }

    async function moneyOf(tenant: string, observations = true) {
      await role(db, null);

      const q = async (sql: string) =>
        readRows((await db.query(sql, [tenant])).rows);

      return digest({
        donations: await q(
          "SELECT id, status, amount, refund_amount, stripe_refund_ids, stripe_payment_intent_id FROM public.donations WHERE tenant_id=$1 ORDER BY id",
        ),
        staged: await q(
          "SELECT id, status, amount, currency FROM public.staged_gifts WHERE tenant_id=$1 ORDER BY id",
        ),
        observations: observations
          ? await q(
              "SELECT donation_id, event_id, effect_kind, amount FROM public.payment_observations WHERE tenant_id=$1 ORDER BY event_id, effect_kind",
            )
          : null,
        posted: await q(
          "SELECT id, donation_id FROM public.posted_gifts WHERE tenant_id=$1 ORDER BY id",
        ),
        entries: await q(
          "SELECT posted_gift_id, entry_kind, amount_delta_cents FROM public.posted_gift_entries WHERE tenant_id=$1 ORDER BY id",
        ),
        receipts: await q(
          "SELECT id, posted_gift_id, facts_version, total_amount_cents FROM public.gift_receipt_facts WHERE tenant_id=$1 ORDER BY id",
        ),
        refunds: await q(
          "SELECT refund_id, amount, state, posted FROM private.gift_refunds WHERE tenant_id=$1 ORDER BY refund_id",
        ),
        reservations: await q(
          "SELECT operation_id, refund_id, state, amount FROM private.posted_refund_reservations WHERE tenant_id=$1 ORDER BY operation_id",
        ),
        disputes: await q(
          "SELECT dispute_id, amount_cents, status FROM public.gift_disputes WHERE tenant_id=$1 ORDER BY dispute_id",
        ),
        attempts: await q(
          "SELECT id, state, provider_outcome, provider_reference_id FROM public.contribution_refund_attempts WHERE tenant_id=$1 ORDER BY id",
        ),
      });
    }

    async function everythingOf(tenant: string) {
      await role(db, null);

      const q = async (sql: string) =>
        readRows((await db.query(sql, [tenant])).rows);

      return digest({
        money: await moneyOf(tenant),
        cases: await casesOf(tenant),
        passes: await q(
          "SELECT account_id, kind, cursor, window_from FROM private.provider_comparison_passes WHERE tenant_id=$1 ORDER BY account_id, kind",
        ),
        resolutions: await q(
          "SELECT item_id, outcome, evidence_event_id FROM public.parked_provider_resolutions WHERE tenant_id=$1 ORDER BY item_id",
        ),
        tasks: await q(
          "SELECT id, issue_type FROM public.mission_control_tasks WHERE tenant_id=$1 ORDER BY id",
        ),
      });
    }

    async function paidGift(side: Side, ageDays: number) {
      const intake = await giftIntake(db, side);
      const paid = await pay(db, intake);

      if (ageDays > 0) {
        await ageIntake(db, intake.donationId, ageDays);
      }

      return { donationId: intake.donationId, pi: paid.pi, event: paid.event };
    }

    async function reversalEvent(
      side: Side,
      type: string,
      object: JsonObject,
      status: { processing: string; spent?: boolean },
    ) {
      const stored = await storeEvent(db, side, {
        type,
        payload: (base) => ({ ...base, data: { object } }),
      });

      await role(db, null);
      await db.query(
        `UPDATE public.stripe_connect_events
            SET processing_status = $2,
                process_attempts = CASE WHEN $3 THEN max_attempts ELSE 0 END
          WHERE id = $1`,
        [stored.id, status.processing, status.spent ?? false],
      );

      return stored;
    }

    const RESOLVE_SQL =
      "select public.resolve_parked_provider_work('event_case',$1,0,$2,$3,true,$4::uuid,$5::jsonb) r";

    const resolveArgs = (
      id: string,
      action: string,
      reason: string,
      event: string | null,
      lines: unknown,
    ) => [
      id,
      action,
      reason,
      event,
      lines === undefined || lines === null ? null : JSON.stringify(lines),
    ];

    const resolve = (
      who: Staff,
      id: string,
      action: string,
      reason = "Reviewed provider listing",
      options: { event?: string | null; lines?: unknown } = {},
    ) =>
      asCaller(
        db,
        who,
        RESOLVE_SQL,
        resolveArgs(id, action, reason, options.event ?? null, options.lines),
      );

    async function inCoreCase(side: Side) {
      const rowA = await accountRowOf(side.tenant);

      const intake = await giftIntake(db, side, {
        lines: [{ amount: 10_300, fund: side.fund }],
      });

      const pi = paymentIntent();
      await recordReference(db, intake.donationId, pi);
      await comparePayments(rowA, paymentPage([listedPayment(pi)]));

      const found = (await casesOf(side.tenant)).find(
        (c) =>
          c.kind === "effect_missing_in_core" && c.payment_object_id === pi,
      );

      return { pi, caseId: readRowId(found), donationId: intake.donationId };
    }

    async function snapshotAdopted(side: Side, admin: Staff) {
      const listed = await inCoreCase(side);

      const adopted = await resolve(
        admin,
        listed.caseId,
        "adopt",
        "Provider listing shows the collection",
        { lines: [{ fund_id: side.fund, amount: 10_300 }] },
      );

      expect(adopted.ok, adopted.message).toBe(true);

      return {
        pi: listed.pi,
        donationId: readText(readCommand(adopted.rows[0]).donationId),
      };
    }

    async function donationRow(id: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            "select status, amount, refund_amount, stripe_payment_intent_id from public.donations where id=$1",
            [id],
          )
        ).rows,
      )[0];
    }

    async function localRefund(
      side: Side,
      donationId: string,
      refundId: string,
      state: string,
    ) {
      await role(db, null);
      await db.query(
        `INSERT INTO private.gift_refunds(tenant_id,donation_id,account,livemode,refund_id,amount,currency,state)
         VALUES ($1,$2,$3,false,$4,3000,'usd',$5)`,
        [side.tenant, donationId, side.account, refundId, state],
      );
    }

    async function savepointed<T>(fn: () => Promise<T>) {
      await role(db, null);
      await db.query("SAVEPOINT recovery_variant");

      try {
        return await fn();
      } finally {
        await role(db, null);
        await db.query("ROLLBACK TO SAVEPOINT recovery_variant");
        await db.query("RELEASE SAVEPOINT recovery_variant");
      }
    }

    const opened = (r: Outcome) => {
      const cases = r.opened;

      if (cases !== undefined && cases !== null && !Array.isArray(cases)) {
        throw new TypeError("Expected opened cases");
      }

      return cases?.map((item: unknown) => {
        const c = readRow(item);

        return [
          readText(c.kind),
          readText(c.reversal_id ?? c.payment_object_id),
        ];
      });
    };

    it("a finalized failed or canceled refund attempt that names a refund the provider lists as succeeded no longer hides it; a claimed attempt or one finalized as local_update_failed or pending still does, and nothing else changes", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const rowA = await accountRowOf(A.tenant);
        const listed: Listed[] = [];

        for (const outcome of [
          "failed",
          "canceled",
          "claimed",
          "local_update_failed",
          "pending",
        ]) {
          const gift = await paidGift(A, 70);
          const refund = refundOf(gift.pi);
          listed.push(refund);
          await role(db, null);
          await db.query(
            `INSERT INTO public.contribution_refund_attempts
               (tenant_id, donation_id, idempotency_key, requested_amount, state, provider_outcome, finalized_at, provider_reference_id)
             VALUES ($1, $2, $3, 4000,
                     CASE WHEN $4 = 'claimed' THEN 'claimed' ELSE 'finalized' END,
                     CASE WHEN $4 = 'claimed' THEN NULL ELSE jsonb_build_object('status', $4::text) END,
                     CASE WHEN $4 = 'claimed' THEN NULL ELSE now() END, $5)`,
            [
              A.tenant,
              gift.donationId,
              `refund:${randomUUID()}`,
              outcome,
              refund.id,
            ],
          );
        }

        const moneyA = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        const compared = await compareReversals(
          rowA,
          reversalPage("refund", listed),
        );

        expect(opened(compared)?.sort(compareCase)).toEqual(
          [
            ["refund_missing_in_core", readRowId(listed[0])],
            ["refund_missing_in_core", readRowId(listed[1])],
          ].sort(compareCase),
        );
        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    it.each([
      { upgrade: false, paidAt: null },
      { upgrade: true, paidAt: null },
      { upgrade: false, paidAt: now() - 3600 },
      { upgrade: true, paidAt: now() - 3600 },
    ])(
      "dates a snapshot adoption only from the selected case (upgrade=$upgrade, time=$paidAt)",
      ({ upgrade, paidAt }) =>
        inTx(async () => {
          if (upgrade) {
            await unwindGiftDateAtPayment(db);
          }

          const { A } = await seedTwoTenants(db);
          const admin = await staff(db, A, "admin");
          const account = await accountRowOf(A.tenant);
          const pi = paymentIntent();

          await comparePayments(account, paymentPage([listedPayment(pi)]));

          const intake = await giftIntake(db, A, {
            lines: [{ amount: 10_300, fund: A.fund }],
          });

          await recordReference(db, intake.donationId, pi);
          await comparePayments(
            account,
            paymentPage([listedPayment(pi, { paid_at: paidAt })]),
          );
          const cases = await casesOf(A.tenant);
          expect(cases.map((c) => c.kind)).toContain("unmatched_payment");

          const selected = cases.find(
            (c) => c.kind === "effect_missing_in_core",
          );

          const adopted = await resolve(
            admin,
            readRowId(selected),
            "adopt",
            "Adopt the comparison linked to this intake",
            { lines: [{ fund_id: A.fund, amount: 10_300 }] },
          );

          expect(adopted.ok, adopted.message).toBe(true);
          await role(db, null);

          if (upgrade) {
            await reapplyGiftDateAtPayment(db);
          }

          const dates = await db.query(
            `SELECT extract(epoch FROM s.paid_at)::integer AS paid_at,
                  s.gift_date_time_zone AS zone,
                  s.gift_date IS NOT DISTINCT FROM
                    (s.paid_at AT TIME ZONE 'America/New_York')::date AS correct_date,
                  s.gift_date IS NULL OR s.gift_date = d.gift_date AS mirrored
             FROM public.staged_gifts s
             JOIN public.donations d ON d.tenant_id = s.tenant_id AND d.id = s.donation_id
            WHERE s.tenant_id = $1 AND s.donation_id = $2`,
            [A.tenant, readCommand(adopted.rows[0]).donationId],
          );

          expect(dates.rows).toEqual([
            {
              paid_at: paidAt,
              zone: paidAt === null ? null : "America/New_York",
              correct_date: true,
              mirrored: true,
            },
          ]);
        }),
    );

    it("keeps the selected payment time until the issuer sets a zone, then dates both gift and intake", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");

        await role(db, null);
        await db.query(
          "UPDATE public.legal_entities SET tax_time_zone = NULL WHERE id = $1",
          [A.entity],
        );

        const { donationId } = await snapshotAdopted(A, admin);

        await role(db, null);

        const waiting = await db.query(
          `SELECT extract(epoch FROM paid_at)::integer AS paid_at, gift_date, gift_date_time_zone
             FROM public.staged_gifts WHERE tenant_id = $1 AND donation_id = $2`,
          [A.tenant, donationId],
        );

        expect(waiting.rows).toEqual([
          { paid_at: now() - 7200, gift_date: null, gift_date_time_zone: null },
        ]);

        const configured = await asCaller(
          db,
          admin,
          "SELECT public.set_legal_entity_tax_time_zone($1, $2, $3, $4)",
          [A.tenant, A.entity, "America/New_York", "Date waiting gifts"],
        );

        expect(configured.ok, configured.message).toBe(true);
        await role(db, null);

        const dated = await db.query(
          `SELECT s.gift_date_time_zone AS zone,
                  s.gift_date = (to_timestamp($3) AT TIME ZONE 'America/New_York')::date AS correct_date,
                  d.gift_date = s.gift_date AS mirrored
             FROM public.staged_gifts s
             JOIN public.donations d ON d.tenant_id = s.tenant_id AND d.id = s.donation_id
            WHERE s.tenant_id = $1 AND s.donation_id = $2`,
          [A.tenant, donationId, now() - 7200],
        );

        expect(dated.rows).toEqual([
          { zone: "America/New_York", correct_date: true, mirrored: true },
        ]);
      }));

    it("a posted snapshot adoption stores its payment time and names the payment as evidence, without a gift method", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const { pi, donationId } = await snapshotAdopted(A, admin);

        const donor = await existingDonor(db, A, {
          name: "Ada Adopted",
          email: `${randomUUID()}@example.test`,
        });

        const staged = readStagedGift(await giftOf(db, donationId));

        const revision = async () => {
          await role(db, null);

          const row = await db.query(
            "SELECT updated_at::text AS rev FROM public.staged_gifts WHERE id = $1",
            [staged.id],
          );

          return readText(readRow(row.rows[0]).rev);
        };

        const linked = await asCaller(
          db,
          admin,
          "SELECT public.relink_staged_gift_donor($1, $2, $3, $4, $5, $6, true) AS r",
          [
            A.tenant,
            staged.id,
            donor,
            await revision(),
            "The giver called about this gift",
            "contribution_hub",
          ],
        );

        expect(linked.ok, linked.message).toBe(true);

        await role(db, null);

        const hold = await db.query(
          "SELECT id FROM public.staged_gift_holds WHERE staged_gift_id = $1 AND reason = 'provider_adoption_review' AND resolved_at IS NULL",
          [staged.id],
        );

        const cleared = await asCaller(
          db,
          admin,
          "SELECT public.resolve_gift_hold($1, $2, $3) AS r",
          [A.tenant, readRowId(hold.rows[0]), "Reviewed the adoption"],
        );

        expect(cleared.ok, cleared.message).toBe(true);

        const posted = await asCaller(
          db,
          admin,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
          [
            A.tenant,
            staged.id,
            await revision(),
            randomUUID(),
            "Post the adopted gift",
          ],
        );

        expect(posted.ok, posted.message).toBe(true);
        await role(db, null);

        const facts = await db.query(
          `SELECT f.delivery_basis, f.gift_method, f.evidence_ref,
                  extract(epoch FROM f.settlement_at)::integer AS settled_at,
                  f.gift_date = p.gift_date AS as_posted
             FROM public.contribution_dating_facts f
             JOIN public.posted_gifts p ON p.id = f.posted_gift_id
            WHERE p.donation_id = $1`,
          [donationId],
        );

        expect(facts.rows).toEqual([
          {
            delivery_basis: "settlement",
            gift_method: null,
            evidence_ref: pi,
            settled_at: now() - 7200,
            as_posted: true,
          },
        ]);
      }));

    it("after a snapshot adoption, a late signed processing or payment_failed event is stale: the gift stays completed and no money row moves, while a pending intake with no adoption still moves to processing", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const adopted = await snapshotAdopted(A, admin);
        const before = await donationRow(adopted.donationId);
        const ledgerA = await moneyOf(A.tenant, false);
        const stateB = await everythingOf(B.tenant);

        for (const type of [
          "payment_intent.processing",
          "payment_intent.payment_failed",
        ]) {
          const late = await storeEvent(db, A, {
            type,
            pi: adopted.pi,
            amount: 10_300,
          });

          await expect(work(db, late.id)).resolves.toMatchObject({
            outcome: "stale",
            donation_id: adopted.donationId,
            status: "completed",
          });
        }

        await expect(donationRow(adopted.donationId)).resolves.toEqual(before);
        expect(before).toMatchObject({ status: "completed" });
        await expect(moneyOf(A.tenant, false)).resolves.toBe(ledgerA);
        expect(
          (await casesOf(A.tenant)).filter(
            (c) => c.kind === "payment_contradiction",
          ),
        ).toEqual([]);

        const pending = await giftIntake(db, A);
        const pendingPi = paymentIntent();
        await recordReference(db, pending.donationId, pendingPi);

        const moving = await storeEvent(db, A, {
          type: "payment_intent.processing",
          pi: pendingPi,
          amount: 10_300,
        });

        await expect(work(db, moving.id)).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(donationRow(pending.donationId)).resolves.toMatchObject({
          status: "processing",
        });
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    it("two refunds and two disputes on one payment each open their own case, listing one again opens no duplicate, and payment cases on one payment still open once", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const rowA = await accountRowOf(A.tenant);
        const gift = await paidGift(A, 70);

        const refunds: [Listed, Listed] = [
          refundOf(gift.pi),
          refundOf(gift.pi),
        ];

        const disputes: [Listed, Listed] = [
          disputeOf(gift.pi),
          disputeOf(gift.pi),
        ];

        const moneyA = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        expect(
          opened(await compareReversals(rowA, reversalPage("refund", refunds))),
        ).toEqual(refunds.map((r) => ["refund_missing_in_core", r.id]));
        expect(
          opened(
            await compareReversals(rowA, reversalPage("dispute", disputes)),
          ),
        ).toEqual(disputes.map((d) => ["dispute_missing_in_core", d.id]));
        expect(
          opened(
            await compareReversals(rowA, reversalPage("refund", [refunds[0]])),
          ),
        ).toEqual([]);
        expect(
          opened(
            await compareReversals(
              rowA,
              reversalPage("dispute", [disputes[0]]),
            ),
          ),
        ).toEqual([]);

        const unmatched = paymentIntent();

        for (let pass = 0; pass < 2; pass += 1) {
          await expect(
            comparePayments(rowA, paymentPage([listedPayment(unmatched)])),
          ).resolves.toMatchObject({ outcome: "compared" });
        }

        const cases = await casesOf(A.tenant);

        expect(
          cases
            .map((c) => [
              readText(c.kind),
              readRowId(c.provider_object),
              readText(c.payment_object_id),
            ])
            .sort(compareCase),
        ).toEqual(
          [
            ...refunds.map((r) => ["refund_missing_in_core", r.id, gift.pi]),
            ...disputes.map((d) => ["dispute_missing_in_core", d.id, gift.pi]),
            ["unmatched_payment", unmatched, unmatched],
          ].sort(compareCase),
        );
        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    it("a dismissed refund case stays dismissed while the provider lists the refund unchanged, and a changed status, amount or currency each opens exactly one new case; the payment's other refund and the other organization's refund of the same id are untouched", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const rowA = await accountRowOf(A.tenant);
        const rowB = await accountRowOf(B.tenant);
        const gift = await paidGift(A, 70);
        const giftB = await paidGift(B, 70);
        const first = refundOf(gift.pi, { status: "failed", amount: 3000 });
        const second = refundOf(gift.pi);
        await localRefund(A, gift.donationId, first.id, "pending");
        const sameIdB = refundOf(giftB.pi, { id: first.id });
        const moneyA = await moneyOf(A.tenant);
        const moneyB = await moneyOf(B.tenant);

        expect(
          opened(
            await compareReversals(
              rowA,
              reversalPage("refund", [first, second]),
            ),
          ),
        ).toEqual([
          ["refund_mismatch", first.id],
          ["refund_missing_in_core", second.id],
        ]);
        expect(
          opened(
            await compareReversals(rowB, reversalPage("refund", [sameIdB])),
          ),
        ).toEqual([["refund_missing_in_core", first.id]]);

        const stateB = await everythingOf(B.tenant);

        const firstCase = (await casesOf(A.tenant)).find(
          (c) => c.kind === "refund_mismatch",
        );

        const dismissed = await resolve(
          admin,
          readRowId(firstCase),
          "abandon",
          "Refund reviewed at Stripe",
        );

        expect(dismissed.ok, dismissed.message).toBe(true);
        const casesA = await casesOf(A.tenant);
        const casesB = await casesOf(B.tenant);

        for (let pass = 0; pass < 2; pass += 1) {
          expect(
            opened(
              await compareReversals(
                rowA,
                reversalPage("refund", [first, second]),
              ),
            ),
          ).toEqual([]);
        }

        await expect(casesOf(A.tenant)).resolves.toEqual(casesA);

        for (const change of [
          { status: "canceled" },
          { amount: 2500 },
          { currency: "eur" },
        ]) {
          await savepointed(async () => {
            expect(
              opened(
                await compareReversals(
                  rowA,
                  reversalPage("refund", [{ ...first, ...change }, second]),
                ),
              ),
              JSON.stringify(change),
            ).toEqual([["refund_mismatch", first.id]]);
          });
        }

        expect(
          opened(
            await compareReversals(rowB, reversalPage("refund", [sameIdB])),
          ),
        ).toEqual([]);
        await expect(casesOf(B.tenant)).resolves.toEqual(casesB);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
        await expect(moneyOf(B.tenant)).resolves.toBe(moneyB);
        expect(casesB).toEqual([
          expect.objectContaining({
            kind: "refund_missing_in_core",
            resolved_at: null,
          }),
        ]);
        expect(
          casesA.find((c) => readRow(c.provider_object).id === second.id),
        ).toMatchObject({ resolved_at: null, resolution: null });
        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
      }));

    it("a dismissed dispute case stays dismissed while the provider lists the dispute unchanged, and a changed status, amount or currency each opens exactly one new case", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const rowA = await accountRowOf(A.tenant);
        const gift = await paidGift(A, 70);
        const dispute = disputeOf(gift.pi);
        const moneyA = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        expect(
          opened(
            await compareReversals(rowA, reversalPage("dispute", [dispute])),
          ),
        ).toEqual([["dispute_missing_in_core", dispute.id]]);

        const [open] = await casesOf(A.tenant);

        const dismissed = await resolve(
          admin,
          readRowId(open),
          "abandon",
          "Dispute reviewed at Stripe",
        );

        expect(dismissed.ok, dismissed.message).toBe(true);
        const casesA = await casesOf(A.tenant);

        for (let pass = 0; pass < 2; pass += 1) {
          expect(
            opened(
              await compareReversals(rowA, reversalPage("dispute", [dispute])),
            ),
          ).toEqual([]);
        }

        await expect(casesOf(A.tenant)).resolves.toEqual(casesA);

        for (const change of [
          { status: "under_review" },
          { amount: 9000 },
          { currency: "eur" },
        ]) {
          await savepointed(async () => {
            expect(
              opened(
                await compareReversals(
                  rowA,
                  reversalPage("dispute", [{ ...dispute, ...change }]),
                ),
              ),
              JSON.stringify(change),
            ).toEqual([["dispute_missing_in_core", dispute.id]]);
          });
        }

        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    it("a dismissed payment case stays dismissed while the provider lists the payment unchanged, and a changed status, amount or currency each opens exactly one new case", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const rowA = await accountRowOf(A.tenant);
        const gift = await paidGift(A, 0);
        const moneyA = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        const canceled = listedPayment(gift.pi, {
          status: "canceled",
          amount_received: 0,
          paid_at: null,
        });

        expect(
          opened(await comparePayments(rowA, paymentPage([canceled]))),
        ).toEqual([["effect_missing_at_provider", gift.pi]]);

        const [open] = await casesOf(A.tenant);

        const dismissed = await resolve(
          admin,
          readRowId(open),
          "abandon",
          "Payment reviewed at Stripe",
        );

        expect(dismissed.ok, dismissed.message).toBe(true);
        const casesA = await casesOf(A.tenant);

        for (let pass = 0; pass < 2; pass += 1) {
          expect(
            opened(await comparePayments(rowA, paymentPage([canceled]))),
          ).toEqual([]);
        }

        await expect(casesOf(A.tenant)).resolves.toEqual(casesA);

        for (const change of [
          { status: "requires_payment_method" },
          { amount: 10_400 },
          { currency: "eur" },
        ]) {
          await savepointed(async () => {
            expect(
              opened(
                await comparePayments(
                  rowA,
                  paymentPage([{ ...canceled, ...change }]),
                ),
              ),
              JSON.stringify(change),
            ).toEqual([["effect_missing_at_provider", gift.pi]]);
          });
        }

        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    it("a dismissed reversal case whose listed amount is null stays dismissed while the listed amount stays null, and opens one new case when the listed amount becomes a number", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const rowA = await accountRowOf(A.tenant);
        const gift = await paidGift(A, 70);
        const nullRefund = refundOf(gift.pi, { amount: null });
        const nullDispute = disputeOf(gift.pi, { amount: null });
        const moneyA = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        expect(
          opened(
            await compareReversals(rowA, reversalPage("refund", [nullRefund])),
          ),
        ).toEqual([["refund_missing_in_core", nullRefund.id]]);
        expect(
          opened(
            await compareReversals(
              rowA,
              reversalPage("dispute", [nullDispute]),
            ),
          ),
        ).toEqual([["dispute_missing_in_core", nullDispute.id]]);

        for (const open of await casesOf(A.tenant)) {
          const dismissed = await resolve(
            admin,
            readRowId(open),
            "abandon",
            "Null-amount reversal reviewed at Stripe",
          );

          expect(dismissed.ok, dismissed.message).toBe(true);
        }

        const casesA = await casesOf(A.tenant);

        for (let pass = 0; pass < 2; pass += 1) {
          expect(
            opened(
              await compareReversals(
                rowA,
                reversalPage("refund", [nullRefund]),
              ),
            ),
            `pass ${pass + 1}: dismissed null-amount refund must stay suppressed`,
          ).toEqual([]);
          expect(
            opened(
              await compareReversals(
                rowA,
                reversalPage("dispute", [nullDispute]),
              ),
            ),
            `pass ${pass + 1}: dismissed null-amount dispute must stay suppressed`,
          ).toEqual([]);
        }

        await expect(casesOf(A.tenant)).resolves.toEqual(casesA);

        await savepointed(async () => {
          expect(
            opened(
              await compareReversals(
                rowA,
                reversalPage("refund", [{ ...nullRefund, amount: 4000 }]),
              ),
            ),
            "refund amount changing from null to a number must open a new case",
          ).toEqual([["refund_missing_in_core", nullRefund.id]]);
          expect(
            opened(
              await compareReversals(
                rowA,
                reversalPage("dispute", [{ ...nullDispute, amount: 10_300 }]),
              ),
            ),
            "dispute amount changing from null to a number must open a new case",
          ).toEqual([["dispute_missing_in_core", nullDispute.id]]);
        });

        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    it("a dismissed payment case stays dismissed while amount_received is unchanged and opens one new case when only amount_received changes", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const rowA = await accountRowOf(A.tenant);
        const gift = await paidGift(A, 0);
        const underpaid = listedPayment(gift.pi, { amount_received: 9000 });
        const moneyA = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        expect(
          opened(await comparePayments(rowA, paymentPage([underpaid]))),
        ).toEqual([["amount_mismatch", gift.pi]]);

        const [open] = await casesOf(A.tenant);

        const dismissed = await resolve(
          admin,
          readRowId(open),
          "abandon",
          "Underpaid payment reviewed at Stripe",
        );

        expect(dismissed.ok, dismissed.message).toBe(true);
        const casesA = await casesOf(A.tenant);

        for (let pass = 0; pass < 2; pass += 1) {
          expect(
            opened(await comparePayments(rowA, paymentPage([underpaid]))),
            `pass ${pass + 1}: unchanged amount_received must keep payment case dismissed`,
          ).toEqual([]);
        }

        await expect(casesOf(A.tenant)).resolves.toEqual(casesA);

        expect(
          opened(
            await comparePayments(
              rowA,
              paymentPage([{ ...underpaid, amount_received: 9500 }]),
            ),
          ),
          "changing only amount_received must break payment dismissal and open one new case",
        ).toEqual([["amount_mismatch", gift.pi]]);

        const after = await casesOf(A.tenant);
        expect(after).toHaveLength(2);

        const dismissedIds = new Set(casesA.map((row) => row.id));
        const kept = after.filter((row) => dismissedIds.has(row.id));
        const fresh = after.filter((row) => !dismissedIds.has(row.id));

        expect(
          kept,
          "the dismissed case is unchanged; both cases share one created_at, so they are matched by id, not by row order",
        ).toEqual(casesA);
        expect(fresh, "exactly one case is new").toHaveLength(1);

        const received: unknown = expect.objectContaining({
          amount_received: 9500,
        });

        expect(fresh[0]).toMatchObject({
          kind: "amount_mismatch",
          resolved_at: null,
          provider_object: received,
        });

        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    it("a reversal page that omits where it continues from is refused, a page continuing from another cursor is refused, and a page naming the stored cursor continues the pass", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const rowA = await accountRowOf(A.tenant);
        const gift = await paidGift(A, 70);
        const first = refundOf(gift.pi);
        const moneyA = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        const { starting_after: _omitted, ...fresh } = reversalPage("refund", [
          first,
        ]);

        const malformedPage: unknown = expect.stringMatching(
          /^22023 comparison_page_malformed/,
        );

        await expect(compareReversals(rowA, fresh)).resolves.toMatchObject({
          refusal: malformedPage,
        });
        await expect(casesOf(A.tenant)).resolves.toEqual([]);

        await expect(
          compareReversals(rowA, {
            ...reversalPage("refund", [first]),
            complete: false,
            next_cursor: first.id,
          }),
        ).resolves.toMatchObject({ outcome: "compared", cursor: first.id });

        const { starting_after: _dropped, ...resumed } = reversalPage(
          "refund",
          [],
        );

        const changedCursor: unknown = expect.stringMatching(
          /^22023 comparison_cursor_changed/,
        );

        await expect(compareReversals(rowA, resumed)).resolves.toMatchObject({
          refusal: malformedPage,
        });
        await expect(
          compareReversals(rowA, {
            ...reversalPage("refund", []),
            starting_after: reversalId("re"),
          }),
        ).resolves.toMatchObject({
          refusal: changedCursor,
        });
        await expect(
          compareReversals(rowA, {
            ...reversalPage("refund", []),
            starting_after: first.id,
          }),
        ).resolves.toMatchObject({ outcome: "compared", complete: true });
        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    it("a complete payment pass marks the account's refund and dispute passes due, an unfinished one does not, and a complete reversal pass clears its own mark", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const rowA = await accountRowOf(A.tenant);
        const rowB = await accountRowOf(B.tenant);
        const moneyA = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        const idle = {
          outcome: "position",
          cursor: null,
          created_gte: null,
          due: false,
        };

        await expect(position(rowA, "refund")).resolves.toEqual({
          ...idle,
          kind: "refund",
        });

        const midway = paymentIntent();

        await expect(
          comparePayments(rowA, {
            ...paymentPage([listedPayment(midway, { status: "processing" })]),
            complete: false,
            next_cursor: midway,
          }),
        ).resolves.toMatchObject({ outcome: "compared" });
        await expect(position(rowA, "dispute")).resolves.toEqual({
          ...idle,
          kind: "dispute",
        });

        await expect(
          comparePayments(rowA, { ...paymentPage([]), starting_after: midway }),
        ).resolves.toMatchObject({ outcome: "compared" });

        for (const kind of ["refund", "dispute"] as const) {
          await expect(position(rowA, kind)).resolves.toEqual({
            ...idle,
            kind,
            due: true,
          });
        }

        await expect(position(rowB, "refund")).resolves.toEqual({
          ...idle,
          kind: "refund",
        });

        await expect(
          compareReversals(rowA, reversalPage("refund", [])),
        ).resolves.toMatchObject({ outcome: "compared", complete: true });
        await expect(position(rowA, "refund")).resolves.toEqual({
          ...idle,
          kind: "refund",
        });
        await expect(position(rowA, "dispute")).resolves.toEqual({
          ...idle,
          kind: "dispute",
          due: true,
        });
        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    it("a reversal's own spent deferred or failed event does not hide it, its own event the worker will still process does, and a live event of one refund does not hide another refund of the same payment", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const rowA = await accountRowOf(A.tenant);
        const spentDeferred = refundOf((await paidGift(A, 70)).pi);
        const spentFailed = refundOf((await paidGift(A, 70)).pi);
        const liveFailed = refundOf((await paidGift(A, 70)).pi);
        const shared = await paidGift(A, 70);
        const pendingOne = refundOf(shared.pi);
        const other = refundOf(shared.pi);
        const moneyA = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        await reversalEvent(A, "refund.updated", spentDeferred, {
          processing: "deferred",
          spent: true,
        });
        await reversalEvent(A, "refund.updated", spentFailed, {
          processing: "failed",
          spent: true,
        });
        await reversalEvent(A, "refund.updated", liveFailed, {
          processing: "failed",
        });
        await reversalEvent(A, "refund.created", pendingOne, {
          processing: "received",
        });

        const compared = await compareReversals(
          rowA,
          reversalPage("refund", [
            spentDeferred,
            spentFailed,
            liveFailed,
            pendingOne,
            other,
          ]),
        );

        expect(opened(compared)?.sort(compareCase)).toEqual(
          [
            ["refund_missing_in_core", spentDeferred.id],
            ["refund_missing_in_core", spentFailed.id],
            ["refund_missing_in_core", other.id],
          ].sort(compareCase),
        );
        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    async function refundsEnabled(side: Side, admin: Staff) {
      await role(db, null);
      await db.query(
        "update public.legal_entities set tax_id='99-0011223' where id=$1",
        [side.entity],
      );
      await db.query(
        "insert into private.staff_refund_activation(tenant_id) values($1)",
        [side.tenant],
      );

      const policy = await asCaller(
        db,
        admin,
        "select public.set_contribution_approval_policy($1,'{}','{}',$2,true) r",
        ["one_approver", "Finance policy"],
      );

      expect(policy.ok, policy.message).toBe(true);
    }

    async function postedGift(side: Side, admin: Staff) {
      const intake = await giftIntake(db, side, {
        lines: [{ amount: 10_000, fund: side.fund }],
      });

      const { pi } = await pay(db, intake);
      const stage = readStagedGift(await giftOf(db, intake.donationId));

      const rev = readText(
        readRow(
          (
            await db.query(
              "select updated_at::text rev from public.staged_gifts where id=$1",
              [stage.id],
            )
          ).rows[0],
        ).rev,
      );

      const posted = await asCaller(
        db,
        admin,
        "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
        [side.tenant, stage.id, rev, randomUUID(), "Post test gift"],
      );

      expect(posted.ok, posted.message).toBe(true);

      return { pi, gift: readText(readCommand(posted.rows[0]).posted_gift_id) };
    }

    async function reservation(
      admin: Staff,
      gift: string,
      refundId: string,
      state: string,
    ) {
      const asked = await asCaller(
        db,
        admin,
        "select public.request_gift_refund($1,$2,null,$3,$4,true) r",
        [gift, 3000, randomUUID(), "Reviewed refund"],
      );

      expect(asked.ok, asked.message).toBe(true);
      await role(db, null);

      const updated = await db.query(
        "update private.posted_refund_reservations set refund_id=$2, state=$3 where operation_id=$1",
        [readText(readCommand(asked.rows[0]).id), refundId, state],
      );

      expect(updated.rowCount).toBe(1);
    }

    it("a local refund still pending after the provider canceled it opens a mismatch, a confirmed reservation hides a succeeded refund, and adopting a webhook-less case with another payment's event is refused", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const rowA = await accountRowOf(A.tenant);
        const canceledOn = await paidGift(A, 45);

        const canceled = refundOf(canceledOn.pi, {
          amount: 3000,
          status: "canceled",
        });

        await localRefund(A, canceledOn.donationId, canceled.id, "pending");
        await refundsEnabled(A, admin);
        const confirmedGift = await postedGift(A, admin);
        const confirmed = refundOf(confirmedGift.pi);
        await reservation(admin, confirmedGift.gift, confirmed.id, "confirmed");
        const moneyBeforeCompare = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        expect(
          opened(
            await compareReversals(
              rowA,
              reversalPage("refund", [canceled, confirmed]),
            ),
          ),
        ).toEqual([["refund_mismatch", canceled.id]]);
        await expect(moneyOf(A.tenant)).resolves.toBe(moneyBeforeCompare);

        const listed = await inCoreCase(A);
        const other = await paidGift(A, 3);
        const stateA = await everythingOf(A.tenant);

        await expect(
          resolve(admin, listed.caseId, "adopt", "Provider shows it", {
            event: other.event.id,
            lines: [{ fund_id: A.fund, amount: 10_300 }],
          }),
        ).resolves.toMatchObject({ ok: false, code: "22023" });
        await expect(everythingOf(A.tenant)).resolves.toBe(stateA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    async function committedCases() {
      await db.query("BEGIN");

      try {
        const fx = await seedTwoTenants(db);
        const admin = await staff(db, fx.A, "admin");
        const waiting = await inCoreCase(fx.A);
        const adopting = await inCoreCase(fx.A);
        await db.query("COMMIT");

        return { fx, admin, waiting, adopting };
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    async function removeLockFixtures(
      fx: Awaited<ReturnType<typeof seedTwoTenants>>,
      adminUser: string | undefined,
    ) {
      await db.query("ROLLBACK").catch(() => undefined);
      const users = adminUser ? [adminUser] : [];

      await removeTenantsAndLogins(db, {
        tenants: [fx.A.tenant, fx.B.tenant],
        users,
      });

      await expect(
        leftovers(db, { tenants: [fx.A.tenant], users }),
        `organization A (${fx.A.tenant}) leaked committed rows after lock-case cleanup`,
      ).resolves.toEqual({});
      await expect(
        leftovers(db, { tenants: [fx.B.tenant], users: [] }),
        `organization B (${fx.B.tenant}) leaked committed rows after lock-case cleanup`,
      ).resolves.toEqual({});

      const sealed = await db.query(
        "SELECT tgenabled FROM pg_catalog.pg_trigger WHERE tgrelid = 'public.parked_provider_resolutions'::regclass AND tgname = 'parked_decisions_sealed'",
      );

      expect(
        sealed.rows,
        "parked_decisions_sealed trigger must remain ENABLE ALWAYS after lock-case cleanup",
      ).toEqual([{ tgenabled: "A" }]);
    }

    it("a snapshot adoption waits for an uncommitted event write of the same account and then refuses for signed evidence, an event write waits for an open adoption and then applies without a second staged gift, and the other organization's writes never wait", async () => {
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });
      const connected: Client[] = [];
      let fx: Awaited<ReturnType<typeof seedTwoTenants>> | undefined;
      let adminUser: string | undefined;

      try {
        await s1.connect();
        connected.push(s1);
        await s2.connect();
        connected.push(s2);
        const world = await committedCases();
        fx = world.fx;
        adminUser = world.admin.user;
        const { A, B } = world.fx;
        const s1Pid = await pidOf(s1);
        const s2Pid = await pidOf(s2);

        await s1.query("BEGIN");
        await storeEvent(s1, A, { pi: world.waiting.pi, amount: 10_300 });
        await s2.query("BEGIN");

        const waitingAdopt = asCaller(
          s2,
          world.admin,
          RESOLVE_SQL,
          resolveArgs(
            world.waiting.caseId,
            "adopt",
            "Provider listing shows the collection",
            null,
            [{ fund_id: A.fund, amount: 10_300 }],
          ),
        );

        void waitingAdopt.catch(() => undefined);
        const adoptWaited = await blockedBy(db, s2Pid);
        await s1.query("COMMIT");
        const refused = await waitingAdopt;
        await s2.query("ROLLBACK");

        expect(adoptWaited).toBe(true);
        expect(refused).toMatchObject({ ok: false, code: "55000" });

        await s2.query("BEGIN");

        const adopted = await asCaller(
          s2,
          world.admin,
          RESOLVE_SQL,
          resolveArgs(
            world.adopting.caseId,
            "adopt",
            "Provider listing shows the collection",
            null,
            [{ fund_id: A.fund, amount: 10_300 }],
          ),
        );

        expect(adopted.ok, adopted.message).toBe(true);
        const donationId = readText(readCommand(adopted.rows[0]).donationId);

        await s1.query("BEGIN");

        const waitingWrite = storeEvent(s1, A, {
          pi: world.adopting.pi,
          amount: 10_300,
        });

        void waitingWrite.catch(() => undefined);
        const writeWaited = await blockedBy(db, s1Pid);

        await db.query("BEGIN");

        try {
          await storeEvent(db, B, { amount: 10_300 });
        } finally {
          await db.query("ROLLBACK");
        }

        await s2.query("COMMIT");
        const written = await waitingWrite;
        await s1.query("COMMIT");

        expect(writeWaited).toBe(true);

        await db.query("BEGIN");

        try {
          await work(db, written.id);
          await role(db, null);

          const staged = await db.query(
            "SELECT count(*)::int AS n FROM public.staged_gifts WHERE tenant_id=$1 AND donation_id=$2",
            [A.tenant, donationId],
          );

          expect(readRow(staged.rows[0]).n).toBe(1);
          await expect(donationRow(donationId)).resolves.toMatchObject({
            status: "completed",
          });
        } finally {
          await db.query("ROLLBACK");
        }
      } finally {
        await Promise.all(
          connected.map((client) => client.end().catch(() => undefined)),
        );

        if (fx) {
          await removeLockFixtures(fx, adminUser);
        }
      }
    });

    it("the comparison helpers stay refused to every request role, the parked-work command still refuses a missing capability, another organization and a reason out of bounds, and the previous worker's reversal and payment pages are still compared", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        await role(db, null);

        for (const fn of PRIVATE_HELPERS) {
          const grants = await db.query(
            `select r.rolname, has_function_privilege(r.rolname, $1, 'EXECUTE') ok
               from pg_roles r where r.rolname in ('anon','authenticated','service_role','tenant_guard') order by r.rolname`,
            [fn],
          );

          expect(grants.rows, fn).toEqual([
            { rolname: "anon", ok: false },
            { rolname: "authenticated", ok: false },
            { rolname: "service_role", ok: false },
            { rolname: "tenant_guard", ok: true },
          ]);

          const publicAcl = await db.query(
            "select coalesce(bool_or(a.grantee = 0), false) granted from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = $1::regprocedure",
            [fn],
          );

          expect(readRow(publicAcl.rows[0]).granted, fn).toBe(false);
        }

        const admin = await staff(db, A, "admin");
        const finance = await staff(db, A, "finance");
        const foreign = await staff(db, B, "admin");
        const rowA = await accountRowOf(A.tenant);
        const gift = await paidGift(A, 70);
        const moneyA = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        await expect(
          compareReversals(rowA, reversalPage("refund", [refundOf(gift.pi)])),
        ).resolves.toMatchObject({ outcome: "compared", complete: true });
        await expect(
          comparePayments(rowA, {
            payments: [],
            complete: true,
            next_cursor: null,
            listed_at: Date.now() / 1000,
          }),
        ).resolves.toMatchObject({ outcome: "compared" });

        const [open] = await casesOf(A.tenant);
        expect(open).toMatchObject({ kind: "refund_missing_in_core" });
        const id = readRowId(open);

        await expect(
          resolve(finance, id, "abandon", "Stripe holds none"),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
        await expect(
          resolve(foreign, id, "abandon", "Stripe holds none"),
        ).resolves.toMatchObject({ ok: false, code: "P0002" });
        await expect(
          resolve(admin, id, "abandon", "ok"),
        ).resolves.toMatchObject({ ok: false, code: "22023" });
        await expect(casesOf(A.tenant)).resolves.toEqual([
          expect.objectContaining({ id, resolution: null }),
        ]);
        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    async function catalog() {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `select p.oid::regprocedure::text fn, pg_get_functiondef(p.oid) def, p.proacl::text acl,
                  p.proowner::regrole::text owner, p.provolatile, p.proparallel, p.prosecdef, p.proconfig
             from pg_proc p where p.oid = any($1::regprocedure[]) order by 1`,
            [[...PRIVATE_HELPERS, ...GUARDED]],
          )
        ).rows,
      ).map((row) => ({
        ...row,
        fn: readText(row.fn),
        def: readText(row.def),
        acl: row.acl === null ? null : readText(row.acl),
        owner: readText(row.owner),
      }));
    }

    async function indexes() {
      return (
        await db.query(
          "select indexname from pg_indexes where schemaname='public' and tablename='payment_event_cases' and indexname like 'payment_event_cases_one_open_comparison%' order by 1",
        )
      ).rows.map((r) => readText(readRow(r).indexname));
    }

    it("the rollback restores each previous body, the previous open-case key and every owner, grant and mark, keeps every case and pass row, and the forward migration then restores the same catalog (D-18, AL-2681 reconciliation worker guards: the later worker-guards migration replaces compare_bound_reversal again, so it is rolled back first and applied again last)", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const rowA = await accountRowOf(A.tenant);
        const gift = await paidGift(A, 70);
        const moneyA = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);
        await compareReversals(
          rowA,
          reversalPage("refund", [refundOf(gift.pi)]),
        );
        await comparePayments(rowA, paymentPage([]));
        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);

        const forward = await catalog();
        const cases = await casesOf(A.tenant);
        const state = await everythingOf(A.tenant);
        expect(cases).toHaveLength(1);
        await expect(indexes()).resolves.toEqual([
          "payment_event_cases_one_open_comparison_per_object",
        ]);

        await db.query(migration(`rollback_${REFUND_TOTALS}`));
        await db.query(migration(`rollback_${SETTLE_MESSAGE}`));
        await db.query(migration(`rollback_${ADOPTION}`));
        await db.query(migration(LATER_ROLLBACK));
        await db.query(migration(ROLLBACK));

        const restored = await catalog();

        const def = (name: string) =>
          requiredFixture(restored.find((r) => r.fn.startsWith(name))).def;

        expect(def("private.compare_bound_reversal(")).toContain(
          bodyOf(
            "20270190010000_al2681_reconciliation_follow_up.sql",
            "compare_bound_reversal",
          ),
        );
        expect(def("private.open_comparison_case(")).toContain(
          bodyOf(
            "20270179010000_al2681_reconciliation_and_parked_work.sql",
            "open_comparison_case",
          ),
        );
        expect(def("private.compare_bound_payment(")).toContain(
          bodyOf(
            "20270126020000_wp8c2_ended_accounts.sql",
            "compare_bound_payment",
          ),
        );
        expect(def("tenant_guard.compare_provider_reversals(")).toContain(
          "pg_catalog.jsonb_typeof(p_page->'starting_after') IS NULL",
        );
        expect(def("tenant_guard.compare_provider_reversals(")).not.toContain(
          "'due'",
        );
        expect(def("private.compare_payment_absences(")).not.toContain(
          "'refund'",
        );
        expect(def("tenant_guard.resolve_parked_provider_work(")).not.toMatch(
          /payment_provider_accounts a[^;]*FOR UPDATE;/,
        );
        expect(def("tenant_guard.money_apply_payment_event(")).toContain(
          "IF v_earlier IS NOT NULL OR NOT v_newer OR v_intake.status = 'abandoned' THEN",
        );
        expect(restored.map(({ def: _def, ...marks }) => marks)).toEqual(
          forward.map(({ def: _def, ...marks }) => marks),
        );
        await expect(indexes()).resolves.toEqual([
          "payment_event_cases_one_open_comparison",
        ]);
        await expect(everythingOf(A.tenant)).resolves.toBe(state);

        await db.query(migration(FORWARD));
        await db.query(migration(LATER_FORWARD));
        await db.query(migration(ADOPTION));
        await db.query(migration(SETTLE_MESSAGE));
        await db.query(migration(REFUND_TOTALS));
        await expect(catalog()).resolves.toEqual(forward);
        await expect(indexes()).resolves.toEqual([
          "payment_event_cases_one_open_comparison_per_object",
        ]);
        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    it("the rollback refuses with a unique violation and changes nothing while two open refund cases share one payment", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const rowA = await accountRowOf(A.tenant);
        const gift = await paidGift(A, 70);
        const moneyA = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);
        await compareReversals(
          rowA,
          reversalPage("refund", [refundOf(gift.pi), refundOf(gift.pi)]),
        );

        const forward = await catalog();
        const stateA = await everythingOf(A.tenant);
        await db.query("SAVEPOINT recovery_rollback");

        await expect(db.query(migration(ROLLBACK))).rejects.toMatchObject({
          code: "23505",
        });
        await db.query("ROLLBACK TO SAVEPOINT recovery_rollback");
        await expect(catalog()).resolves.toEqual(forward);
        await expect(indexes()).resolves.toEqual([
          "payment_event_cases_one_open_comparison_per_object",
        ]);
        await expect(everythingOf(A.tenant)).resolves.toBe(stateA);
        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));
  },
);

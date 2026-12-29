import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  digest,
  giftIntake,
  pay,
  paymentIntent,
  recordReference,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  work,
} from "./wp8a-rest2a-harness";
import type { Outcome, Side, Staff } from "./wp8a-rest2a-harness";
import { readCommand, readRow, readRows, readRowId } from "./postgres-result";

function isText(value: unknown): value is string {
  return typeof value === "string";
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const DAY = 86_400;
const now = () => Math.floor(Date.now() / 1000);

const reversalId = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

type Listed = ReturnType<typeof refundOf> | ReturnType<typeof disputeOf>;

const refundOf = (pi: string) => ({
  id: reversalId("re"),
  object: "refund",
  status: "succeeded",
  amount: 4000,
  currency: "usd",
  payment_intent: pi,
  created: now() - 7200,
});

const disputeOf = (pi: string) => ({
  id: reversalId("dp"),
  object: "dispute",
  status: "needs_response",
  amount: 10_300,
  currency: "usd",
  payment_intent: pi,
  livemode: false,
  created: now() - 7200,
});

const listedPayment = (pi: string) => ({
  id: pi,
  object: "payment_intent",
  status: "succeeded",
  amount: 10_300,
  amount_received: 10_300,
  currency: "usd",
  livemode: false,
  created: now() - 7200,
  paid_at: now() - 7200,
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

const paymentPage = (payments: unknown[]) => ({
  payments,
  complete: true,
  next_cursor: null,
  listed_at: Date.now() / 1000,
  created_gte: now() - 30 * DAY,
  starting_after: null,
});

const REPLACED = [
  "private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamptz)",
  "private.parked_case_snapshot(uuid,uuid,text,boolean)",
];

const ADOPTION = "20270357365020_al3339_parked_payment_adoption.sql";
const SETTLE_MESSAGE = "20270357366510_al3702_settle_provider_message.sql";
const REFUND_TOTALS = "20270357366581_al3702_refund_totals.sql";
const MESSAGE_READS = "20270357366591_al2671_message_history_reads.sql";

const FORWARD = "20270203010000_al2681_reconciliation_worker_guards.sql";

const ROLLBACK =
  "rollback_20270203010000_al2681_reconciliation_worker_guards.sql";

const CHAIN = [
  [
    "20270190010000_al2681_reconciliation_follow_up.sql",
    "rollback_20270190010000_al2681_reconciliation_follow_up.sql",
  ],
  [
    "20270198010000_al2681_reconciliation_recovery.sql",
    "rollback_20270198010000_al2681_reconciliation_recovery.sql",
  ],
  [FORWARD, ROLLBACK],
  [ADOPTION, `rollback_${ADOPTION}`],
  [SETTLE_MESSAGE, `rollback_${SETTLE_MESSAGE}`],
  [REFUND_TOTALS, `rollback_${REFUND_TOTALS}`],
  [MESSAGE_READS, `rollback_${MESSAGE_READS}`],
] as const;

const migration = (name: string) =>
  readFileSync(
    path.resolve(process.cwd(), "supabase/migrations", name),
    "utf-8",
  )
    .replace(/^\s*BEGIN;\s*$/m, "")
    .replace(/^\s*COMMIT;\s*$/m, "");

const bodyOf = (file: string, fn: string) =>
  new RegExp(
    `FUNCTION private\\.${fn}\\([\\s\\S]*?AS \\$\\$([\\s\\S]*?)\\$\\$;`,
  ).exec(migration(file))?.[1] ?? `no body of ${fn} in ${file}`;

type CatalogRow = {
  fn: string;
  def: string;
  acl: string | null;
  owner: string;
  provolatile: string;
  proparallel: string;
  prosecdef: boolean;
  proconfig: string[] | null;
};

function firstRow<T>(rows: readonly T[], label: string): T {
  const row = rows[0];

  if (row === undefined) {
    throw new Error(`Expected a ${label} row`);
  }

  return row;
}

function recordOf(value: unknown) {
  if (!isRecord(value)) {
    throw new Error("Expected a JSON object");
  }

  return Object.fromEntries(Object.entries(value));
}

function errorRefusal(error: unknown): Outcome {
  const code = isRecord(error) && isText(error.code) ? error.code : undefined;

  const detail =
    isRecord(error) && isText(error.message) ? error.message : undefined;

  const message = error instanceof Error ? error.message : detail;

  return { refusal: `${code} ${message}` };
}

describe.skipIf(!ADMIN_URL)(
  "reconciliation worker guards: a snapshot adoption refuses a payment the provider reported canceled, and a deferred reversal event hides its reversal only while the scheduler will list it again",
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

    async function asService(sql: string, params: unknown[]) {
      await role(db, null);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");
      await db.query("SAVEPOINT guards_service");

      try {
        const result = await db.query(sql, params);
        const r = readCommand(firstRow(result.rows, "service call"));
        await db.query("RELEASE SAVEPOINT guards_service");

        return r;
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT guards_service");

        return errorRefusal(error);
      } finally {
        await role(db, null);
      }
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

    async function accountRowOf(tenant: string) {
      await role(db, null);

      const result = await db.query(
        "SELECT id FROM public.payment_provider_accounts WHERE tenant_id = $1 AND livemode = false ORDER BY created_at LIMIT 1",
        [tenant],
      );

      return readRowId(firstRow(result.rows, "payment provider account"));
    }

    async function rowsOf(sql: string, tenant: string) {
      await role(db, null);

      return readRows((await db.query(sql, [tenant])).rows);
    }

    const casesOf = async (tenant: string) =>
      (
        await rowsOf(
          `SELECT to_jsonb(c) AS whole FROM public.payment_event_cases c
            WHERE c.tenant_id = $1 ORDER BY c.created_at, c.id`,
          tenant,
        )
      ).map((r) => recordOf(r.whole));

    async function everythingOf(tenant: string) {
      const q = (sql: string) => rowsOf(sql, tenant);

      return digest({
        donations: await q(
          "SELECT id, status, amount, refund_amount, stripe_refund_ids, stripe_payment_intent_id FROM public.donations WHERE tenant_id=$1 ORDER BY id",
        ),
        staged: await q(
          "SELECT id, status, amount, currency FROM public.staged_gifts WHERE tenant_id=$1 ORDER BY id",
        ),
        observations: await q(
          "SELECT donation_id, event_id, effect_kind, amount FROM public.payment_observations WHERE tenant_id=$1 ORDER BY event_id, effect_kind",
        ),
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
        disputes: await q(
          "SELECT dispute_id, amount_cents, status FROM public.gift_disputes WHERE tenant_id=$1 ORDER BY dispute_id",
        ),
        cases: await casesOf(tenant),
        resolutions: await q(
          "SELECT to_jsonb(r) row FROM public.parked_provider_resolutions r WHERE tenant_id=$1 ORDER BY to_jsonb(r)::text",
        ),
        audit: await q(
          "SELECT to_jsonb(a) row FROM public.audit_logs a WHERE tenant_id=$1 AND action='parked_provider_work_resolved' ORDER BY to_jsonb(a)::text",
        ),
        tasks: await q(
          "SELECT id, issue_type FROM public.mission_control_tasks WHERE tenant_id=$1 ORDER BY id",
        ),
      });
    }

    async function paidGift(side: Side) {
      const intake = await giftIntake(db, side);
      const paid = await pay(db, intake);

      return { donationId: intake.donationId, pi: paid.pi };
    }

    async function referencedIntake(side: Side) {
      const intake = await giftIntake(db, side);
      const pi = paymentIntent();
      await recordReference(db, intake.donationId, pi);

      return { donationId: intake.donationId, pi };
    }

    const RESOLVE_SQL =
      "select public.resolve_parked_provider_work('event_case',$1,0,$2,$3,true,null,$4::jsonb) r";

    const adopt = (who: Staff, side: Side, caseId: string) =>
      asCaller(db, who, RESOLVE_SQL, [
        caseId,
        "adopt",
        "Provider listing shows the collection",
        JSON.stringify([{ fund_id: side.fund, amount: 10_300 }]),
      ]);

    const dismiss = (who: Staff, caseId: string) =>
      asCaller(db, who, RESOLVE_SQL, [
        caseId,
        "abandon",
        "Provider reported the payment canceled",
        null,
      ]);

    async function listedCase(side: Side) {
      const rowA = await accountRowOf(side.tenant);
      const intake = await referencedIntake(side);
      await comparePayments(rowA, paymentPage([listedPayment(intake.pi)]));

      const found = (await casesOf(side.tenant)).find(
        (c) =>
          c.kind === "effect_missing_in_core" &&
          c.payment_object_id === intake.pi,
      );

      expect(found, "the listing opened an adoptable case").toBeDefined();

      return { ...intake, caseId: String(found?.id) };
    }

    const cancelOf = (side: Side, pi: string) =>
      storeEvent(db, side, {
        type: "payment_intent.canceled",
        pi,
        amount: 10_300,
      });

    it("a snapshot adoption refuses with PARKED_PAYMENT_CANCELED when the payment's cancel is recorded, applied or only received: nothing is written for either organization, the case stays open, and staff can then dismiss it", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");

        for (const applied of [true, false]) {
          const listed = await listedCase(A);
          const cancel = await cancelOf(A, listed.pi);

          const applyCancellation = async () => {
            await work(db, cancel.id);
            await role(db, null);
            expect(
              (
                await db.query(
                  "SELECT effect_kind FROM public.payment_observations WHERE tenant_id=$1 AND event_id=$2",
                  [A.tenant, cancel.id],
                )
              ).rows,
            ).toEqual([{ effect_kind: "canceled" }]);
          };

          if (applied) {
            await applyCancellation();
          }

          const stateA = await everythingOf(A.tenant);
          const stateB = await everythingOf(B.tenant);

          await expect(adopt(admin, A, listed.caseId)).resolves.toMatchObject({
            ok: false,
            code: "55000",
            hint: "PARKED_PAYMENT_CANCELED",
            message: "Payment canceled at the provider",
          });
          await expect(everythingOf(A.tenant)).resolves.toBe(stateA);
          await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
          expect(
            (await casesOf(A.tenant)).find((c) => c.id === listed.caseId),
          ).toMatchObject({ resolution: null, resolved_at: null });

          const dismissed = await dismiss(admin, listed.caseId);

          expect(dismissed.ok, dismissed.message).toBe(true);
          expect(
            (await casesOf(A.tenant)).find((c) => c.id === listed.caseId),
          ).toMatchObject({ resolution: "dismissed" });
          await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
        }
      }));

    it("another organization's cancel of the same PaymentIntent id does not refuse the adoption, and an adoption with no cancel works as before", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const listed = await listedCase(A);
        await cancelOf(B, listed.pi);

        const stateB = await everythingOf(B.tenant);
        const adopted = await adopt(admin, A, listed.caseId);

        expect(adopted.ok, adopted.message).toBe(true);
        expect(
          (await casesOf(A.tenant)).find((c) => c.id === listed.caseId),
        ).toMatchObject({ resolution: "adopted" });
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    async function reversalEvent(
      side: Side,
      type: string,
      object: Listed,
      state: {
        processing: string;
        outcome?: {
          outcome: string;
          awaiting_stage?: boolean;
          recovery_attempt?: number;
        };
        spent?: boolean;
      },
    ) {
      const stored = await storeEvent(db, side, {
        type,
        payload: (base) => ({ ...base, data: { object } }),
      });

      await role(db, null);
      await db.query(
        `UPDATE public.stripe_connect_events
            SET processing_status = $2,
                processing_outcome = coalesce($3::jsonb, processing_outcome),
                process_attempts = CASE WHEN $4 THEN max_attempts ELSE 0 END,
                next_attempt_at = CASE WHEN $2 = 'failed' THEN clock_timestamp() - interval '1 minute' ELSE next_attempt_at END
          WHERE id = $1`,
        [
          stored.id,
          state.processing,
          state.outcome ? JSON.stringify(state.outcome) : null,
          state.spent ?? false,
        ],
      );

      return stored.id;
    }

    async function listedByScheduler(eventIds: string[]) {
      await role(db, null);

      const listed = (
        await db.query(
          "SELECT w.id FROM public.money_due_work(10000) w WHERE w.id = ANY($1::uuid[])",
          [eventIds],
        )
      ).rows.map(readRowId);

      return new Set(listed);
    }

    const opened = (r: Outcome) => {
      if (r.opened === undefined) {
        return new Set<string>();
      }

      if (!Array.isArray(r.opened)) {
        throw new TypeError("Expected opened array");
      }

      return new Set(r.opened.map((c) => String(recordOf(c).reversal_id)));
    };

    it("a deferred refund or dispute event hides its reversal only while it has ordinary attempts left, never when left for staff review or waiting for a stage, and every event that hides a reversal is one money_due_work lists; the scheduler also lists a spent event and a waiting event whose stage arrived, and those are compared; the other organization is untouched", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const rowA = await accountRowOf(A.tenant);
        const awaiting = { outcome: "awaiting_stage", awaiting_stage: true };

        const states = [
          {
            name: "plain deferral, attempts left",
            staged: true,
            spent: false,
            hides: true,
            listed: true,
          },
          {
            name: "left for staff review, attempts left",
            staged: true,
            spent: false,
            outcome: { outcome: "needs_review" },
            hides: false,
            listed: false,
          },
          {
            name: "awaiting a stage that exists, spent",
            staged: true,
            spent: true,
            outcome: awaiting,
            hides: false,
            listed: true,
          },
          {
            name: "awaiting a stage that does not exist, spent",
            staged: false,
            spent: true,
            outcome: awaiting,
            hides: false,
            listed: false,
          },
          {
            name: "awaiting a stage whose recovery was tried, spent",
            staged: true,
            spent: true,
            outcome: { ...awaiting, recovery_attempt: 1 },
            hides: false,
            listed: false,
          },
          {
            name: "plain deferral, spent",
            staged: true,
            spent: true,
            hides: false,
            listed: true,
          },
        ];

        for (const kind of ["refund", "dispute"] as const) {
          const cases: { name: string; id: string; event: string }[] = [];
          const items: Listed[] = [];

          for (const state of states) {
            const gift = state.staged
              ? await paidGift(A)
              : await referencedIntake(A);

            const item =
              kind === "refund" ? refundOf(gift.pi) : disputeOf(gift.pi);

            const event = await reversalEvent(
              A,
              kind === "refund" ? "refund.updated" : "charge.dispute.updated",
              item,
              {
                processing: "deferred",
                outcome: state.outcome,
                spent: state.spent,
              },
            );

            items.push(item);
            cases.push({ name: state.name, id: item.id, event });
          }

          const listed = await listedByScheduler(cases.map((c) => c.event));
          const stateB = await everythingOf(B.tenant);

          const found = opened(
            await compareReversals(rowA, reversalPage(kind, items)),
          );

          const hidden = cases.map((c) => [c.name, !found.has(c.id)]);
          const due = cases.map((c) => [c.name, listed.has(c.event)]);

          expect(hidden, `${kind}: hides`).toEqual(
            states.map((s) => [s.name, s.hides]),
          );
          expect(due, `${kind}: listed by money_due_work`).toEqual(
            states.map((s) => [s.name, s.listed]),
          );
          expect(
            cases.flatMap((c) =>
              !found.has(c.id) && !listed.has(c.event) ? [c.name] : [],
            ),
            `${kind}: every hidden state is a listed one`,
          ).toEqual([]);
          await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
        }
      }));

    it("a refund event that failed with attempts left still hides its refund, and a spent deferred event still does not, as before", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const rowA = await accountRowOf(A.tenant);
        const failing = refundOf((await paidGift(A)).pi);
        const spent = refundOf((await paidGift(A)).pi);
        const stateB = await everythingOf(B.tenant);

        await reversalEvent(A, "refund.updated", failing, {
          processing: "failed",
        });
        await reversalEvent(A, "refund.updated", spent, {
          processing: "deferred",
          spent: true,
        });

        const found = opened(
          await compareReversals(
            rowA,
            reversalPage("refund", [failing, spent]),
          ),
        );

        expect([found.has(failing.id), found.has(spent.id)]).toEqual([
          false,
          true,
        ]);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    async function catalog() {
      await role(db, null);

      return (
        await db.query<CatalogRow>(
          `select p.oid::regprocedure::text fn, pg_get_functiondef(p.oid) def, p.proacl::text acl,
                  p.proowner::regrole::text owner, p.provolatile, p.proparallel, p.prosecdef, p.proconfig
             from pg_proc p where p.oid = any($1::regprocedure[]) order by 1`,
          [REPLACED],
        )
      ).rows;
    }

    it("both replaced helpers stay refused to every request role and granted to tenant_guard, and the previous worker's reversal and payment pages, with no due read, are still compared", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        await role(db, null);

        for (const fn of REPLACED) {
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

        const rowA = await accountRowOf(A.tenant);
        const gift = await paidGift(A);
        const stateB = await everythingOf(B.tenant);

        await expect(
          compareReversals(rowA, reversalPage("refund", [refundOf(gift.pi)])),
        ).resolves.toMatchObject({ outcome: "compared", complete: true });
        await expect(
          comparePayments(rowA, paymentPage([])),
        ).resolves.toMatchObject({ outcome: "compared", complete: true });
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    it("the rollback restores each previous body with its owner, grants and marks, and the forward migration then restores the same catalog", () =>
      inTx(async () => {
        const forward = await catalog();

        await db.query(migration(`rollback_${MESSAGE_READS}`));
        await db.query(migration(`rollback_${REFUND_TOTALS}`));
        await db.query(migration(`rollback_${SETTLE_MESSAGE}`));
        await db.query(migration(`rollback_${ADOPTION}`));
        await db.query(migration(ROLLBACK));

        const restored = await catalog();

        const def = (name: string) =>
          restored.find((r) => r.fn.startsWith(name))?.def ?? "";

        expect(def("private.compare_bound_reversal(")).toContain(
          bodyOf(
            "20270198010000_al2681_reconciliation_recovery.sql",
            "compare_bound_reversal",
          ),
        );
        expect(def("private.parked_case_snapshot(")).toContain(
          bodyOf(
            "20270179010000_al2681_reconciliation_and_parked_work.sql",
            "parked_case_snapshot",
          ),
        );
        expect(restored.map(({ def: _def, ...marks }) => marks)).toEqual(
          forward.map(({ def: _def, ...marks }) => marks),
        );

        await db.query(migration(FORWARD));
        await db.query(migration(ADOPTION));
        await db.query(migration(SETTLE_MESSAGE));
        await db.query(migration(REFUND_TOTALS));
        await db.query(migration(MESSAGE_READS));
        await expect(catalog()).resolves.toEqual(forward);
      }));

    it("rolling back this migration, the recovery migration and the follow-up migration, then applying them again, keeps every case, resolution and audit row of an adoption and a dismissal byte for byte", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const kept = await listedCase(A);
        const adopted = await adopt(admin, A, kept.caseId);
        expect(adopted.ok, adopted.message).toBe(true);

        const dropped = await listedCase(A);
        const dismissed = await dismiss(admin, dropped.caseId);
        expect(dismissed.ok, dismissed.message).toBe(true);

        const stateA = await everythingOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        expect(
          (await casesOf(A.tenant))
            .map((c) => c.resolution)
            .sort(
              (a, b) =>
                Number(String(a) > String(b)) - Number(String(a) < String(b)),
            ),
        ).toEqual(["adopted", "dismissed"]);

        for (const [, down] of [...CHAIN].reverse()) {
          await db.query(migration(down));
        }

        await expect(everythingOf(A.tenant)).resolves.toBe(stateA);

        for (const [up] of CHAIN) {
          await db.query(migration(up));
        }

        await expect(everythingOf(A.tenant)).resolves.toBe(stateA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));
  },
);

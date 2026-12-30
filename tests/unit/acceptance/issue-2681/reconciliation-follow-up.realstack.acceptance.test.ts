import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { runMoneySchedule } from "../../../../packages/api/src/donate/money-schedule";
import type {
  MoneyScheduleRpc,
  ProviderRefund,
  ProviderDispute,
  ProviderPayment,
  PaymentReader,
} from "../../../../packages/api/src/donate/money-schedule";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  ageIntake,
  asCaller,
  digest,
  giftIntake,
  giftOf,
  pay,
  paymentIntent,
  recordReference,
  role,
  secondEntityBinding,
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

const malformedPage: unknown = expect.stringMatching(
  /^22023 comparison_page_malformed/,
);

const invalidInput: unknown = expect.stringMatching(/^22023/);
const issueType: unknown = expect.any(String);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const DAY = 86_400;
const now = () => Math.floor(Date.now() / 1000);

const reversalId = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

type ListedRefund = Omit<ProviderRefund, "created"> & {
  created: number | null;
};

type ListedDispute = Omit<ProviderDispute, "created"> & {
  created: number | null;
};

type Listed = ListedRefund | ListedDispute;

function compareStrings(a: unknown, b: unknown) {
  const left = String(a);
  const right = String(b);

  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

const refundOf = (
  pi: string,
  over: Partial<ListedRefund> = {},
): ListedRefund => ({
  id: reversalId("re"),
  object: "refund",
  status: "succeeded",
  amount: 4000,
  currency: "usd",
  payment_intent: pi,
  created: now() - 7200,
  ...over,
});

const disputeOf = (
  pi: string,
  over: Partial<ListedDispute> = {},
): ListedDispute => ({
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

const REPLACED = [
  "private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamptz)",
  "private.compare_payment_absences(uuid,uuid,text,uuid,boolean,timestamptz,boolean,jsonb)",
];

const PATCHED = [
  "tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)",
  "tenant_guard.money_apply_payment_event(uuid)",
];

const ADOPTION = "20270357365020_al3339_parked_payment_adoption.sql";
const SETTLE_MESSAGE = "20270357366510_al3702_settle_provider_message.sql";
const REFUND_TOTALS = "20270357366674_al3702_refund_totals.sql";

const migration = (name: string) =>
  readFileSync(
    path.resolve(process.cwd(), "supabase/migrations", name),
    "utf-8",
  )
    .replace(/^\s*BEGIN;\s*$/m, "")
    .replace(/^\s*COMMIT;\s*$/m, "");

describe.skipIf(!ADMIN_URL)(
  "provider reconciliation follow-up: malformed listings fail closed, stuck events and settled reservations no longer hide a reversal, adopted gifts are not reported missing, dismissal evidence names the case, and a late cancel after a snapshot adoption opens a contradiction",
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
      await db.query("SAVEPOINT follow_up_service");

      try {
        const r = readCommand((await db.query(sql, params)).rows[0]);
        await db.query("RELEASE SAVEPOINT follow_up_service");

        return r;
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT follow_up_service");
        const err = readRow(error);

        return { refusal: `${String(err.code)} ${String(err.message)}` };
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

    async function accountRowOf(tenant: string, account?: string) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            "SELECT id FROM public.payment_provider_accounts WHERE tenant_id = $1 AND livemode = false AND ($2::text IS NULL OR provider_account_id = $2) ORDER BY created_at LIMIT 1",
            [tenant, account ?? null],
          )
        ).rows[0],
      );
    }

    async function casesOf(tenant: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT id, kind, provenance, event_id, payment_object_id, donation_id, provider_object,
                  resolution, resolution_reason, resolution_details
             FROM public.payment_event_cases WHERE tenant_id = $1 ORDER BY created_at, id`,
            [tenant],
          )
        ).rows,
      );
    }

    async function moneyOf(tenant: string) {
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
        reservations: await q(
          "SELECT operation_id, refund_id, state, amount FROM private.posted_refund_reservations WHERE tenant_id=$1 ORDER BY operation_id",
        ),
        disputes: await q(
          "SELECT dispute_id, amount_cents, status FROM public.gift_disputes WHERE tenant_id=$1 ORDER BY dispute_id",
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
        seen: await q(
          "SELECT account_id, payment_intent FROM private.provider_comparison_seen WHERE tenant_id=$1 ORDER BY account_id, payment_intent",
        ),
        resolutions: await q(
          "SELECT item_id, outcome, evidence_event_id FROM public.parked_provider_resolutions WHERE tenant_id=$1 ORDER BY item_id",
        ),
        tasks: await q(
          "SELECT id, issue_type FROM public.mission_control_tasks WHERE tenant_id=$1 ORDER BY id",
        ),
        audits: await q(
          "SELECT action, resource_id FROM public.audit_logs WHERE tenant_id=$1 ORDER BY id",
        ),
      });
    }

    async function passesOf(accountRow: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            "SELECT kind, cursor FROM private.provider_comparison_passes WHERE account_id=$1 ORDER BY kind",
            [accountRow],
          )
        ).rows,
      );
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
      object:
        | Listed
        | {
            id: string;
            object: "charge";
            payment_intent: string;
            amount_refunded: number;
            currency: string;
          },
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

    const resolve = (
      who: Staff,
      id: string,
      action: string,
      reason = "Reviewed provider listing",
      options: {
        event?: string | null;
        lines?: unknown;
        headers?: Record<string, string>;
      } = {},
    ) =>
      asCaller(
        db,
        who,
        "select public.resolve_parked_provider_work('event_case',$1,0,$2,$3,true,$4::uuid,$5::jsonb) r",
        [
          id,
          action,
          reason,
          options.event ?? null,
          options.lines === undefined || options.lines === null
            ? null
            : JSON.stringify(options.lines),
        ],
        options.headers,
      );

    function realStackRpc(accounts: string[]): MoneyScheduleRpc {
      return async (fn, args) => {
        if (fn === "purge_intake_attempts") {
          return { data: null, error: null };
        }

        await role(db, null);
        await db.query(
          "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
        );
        await role(db, "service_role");
        await db.query("SAVEPOINT follow_up_tick");

        try {
          const r =
            fn === "money_due_work"
              ? await db.query(
                  `SELECT coalesce(jsonb_agg(to_jsonb(w)), '[]'::jsonb) AS r
                     FROM public.money_due_work(NULL) AS w
                    WHERE w.kind = 'account' AND w.id = ANY($1::uuid[])`,
                  [accounts],
                )
              : await db.query(
                  `SELECT public.${fn}(${Object.keys(args)
                    .map((name, i) => `${name} => $${i + 1}`)
                    .join(", ")}) AS r`,
                  Object.values(args).map((v) =>
                    Array.isArray(v) || isRecord(v) ? JSON.stringify(v) : v,
                  ),
                );

          await db.query("RELEASE SAVEPOINT follow_up_tick");

          return { data: readRow(r.rows[0]).r, error: null };
        } catch (error) {
          await db.query("ROLLBACK TO SAVEPOINT follow_up_tick");
          const err = readRow(error);

          return {
            data: null,
            error: {
              code: err.code === undefined ? undefined : readText(err.code),
              message: readText(err.message ?? ""),
            },
          };
        } finally {
          await role(db, null);
        }
      };
    }

    async function tick(
      accounts: string[],
      listings: Record<
        string,
        {
          refunds?: ListedRefund[];
          disputes?: ProviderDispute[];
          payments?: ProviderPayment[];
        }
      >,
    ) {
      const reader: PaymentReader = {
        list: async (account) => ({
          payments: listings[account]?.payments ?? [],
          hasMore: false,
        }),
        // @ts-expect-error AL-2728: a listed refund with null created must reach the reconciliation refusal in this tick.
        listRefunds: async (account) => ({
          items: listings[account]?.refunds ?? [],
          hasMore: false,
        }),
        listDisputes: async (account) => ({
          items: listings[account]?.disputes ?? [],
          hasMore: false,
        }),
      };

      return await runMoneySchedule({
        rpc: realStackRpc(accounts),
        paymentAdapter: () => {
          throw new Error("no provider operation runs in this tick");
        },
        accountReader: () => ({
          retrieve: async (id: string) => ({
            id,
            object: "account",
            livemode: false,
            charges_enabled: true,
            payouts_enabled: true,
            details_submitted: true,
            requirements: {
              currently_due: [],
              past_due: [],
              disabled_reason: null,
            },
          }),
        }),
        paymentReader: () => reader,
      });
    }

    it("refuses a listed refund or dispute with no creation time, opens nothing and moves no cursor, and records the refused pass as a failed run while the organization's other account and the other organization complete theirs in the same tick", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const second = await secondEntityBinding(db, A);

        const A2: Side = {
          ...A,
          entity: A.otherEntity,
          account: second.account,
          binding: second.binding,
          fund: second.fund,
        };

        const giftA = await paidGift(A, 70);
        const giftA2 = await paidGift(A2, 70);
        const giftB = await paidGift(B, 70);
        const rowA = await accountRowOf(A.tenant, A.account);
        const rowA2 = await accountRowOf(A.tenant, A2.account);
        const rowB = await accountRowOf(B.tenant);
        const moneyA = await moneyOf(A.tenant);
        const moneyB = await moneyOf(B.tenant);

        const nullRefund = refundOf(giftA.pi, { created: null });
        const nullDispute = disputeOf(giftA.pi, { created: null });

        for (const [kind, item] of [
          ["refund", nullRefund],
          ["dispute", nullDispute],
        ] as const) {
          await expect(
            compareReversals(rowA, reversalPage(kind, [item])),
          ).resolves.toMatchObject({
            refusal: malformedPage,
          });
          await expect(
            compareReversals(rowA, {
              ...reversalPage(kind, [item]),
              complete: false,
              next_cursor: item.id,
            }),
          ).resolves.toMatchObject({
            refusal: invalidInput,
          });
        }

        await expect(casesOf(A.tenant)).resolves.toEqual([]);
        await expect(passesOf(rowA)).resolves.toEqual([]);

        const okA2 = refundOf(giftA2.pi);
        const okB = refundOf(giftB.pi);

        const result = await tick([rowA, rowA2, rowB], {
          [A.account]: { refunds: [nullRefund] },
          [A2.account]: { refunds: [okA2] },
          [B.account]: { refunds: [okB] },
        });

        const part = result.parts.find((p) => p.part === "reconciliation");
        expect(part).toMatchObject({ handled: 2, failures: 1, deferred: 0 });
        expect(part?.error).toMatch(
          /^comparison_refused 22023 comparison_page_malformed/,
        );

        const casesA = await casesOf(A.tenant);
        expect(casesA).toEqual([
          expect.objectContaining({
            kind: "refund_missing_in_core",
            donation_id: giftA2.donationId,
            payment_object_id: giftA2.pi,
          }),
        ]);
        await expect(casesOf(B.tenant)).resolves.toEqual([
          expect.objectContaining({
            kind: "refund_missing_in_core",
            donation_id: giftB.donationId,
          }),
        ]);
        expect(
          (await passesOf(rowA)).filter((p) => p.kind !== "payment"),
          "the complete payment pass marks both reversal passes due, and the refused refund page stores no cursor",
        ).toEqual([
          { kind: "dispute", cursor: null },
          { kind: "refund", cursor: null },
        ]);
        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
        await expect(moneyOf(B.tenant)).resolves.toBe(moneyB);
      }));

    it("a spent refund event no longer hides another refund on the same payment; a live one still hides its own refund, a charge.refunded in flight still hides the payment's refunds, and a pending dispute event hides only its own dispute", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const rowA = await accountRowOf(A.tenant);
        const spentOn = await paidGift(A, 70);
        const liveOn = await paidGift(A, 70);
        const chargeOn = await paidGift(A, 70);
        const disputeOn = await paidGift(A, 70);
        const suppressedDispute = await paidGift(A, 70);
        const moneyA = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        const refundA = refundOf(spentOn.pi);
        const refundB = refundOf(spentOn.pi);
        await reversalEvent(A, "refund.updated", refundA, {
          processing: "deferred",
          spent: true,
        });

        const liveRefund = refundOf(liveOn.pi);
        await reversalEvent(A, "refund.created", liveRefund, {
          processing: "deferred",
        });

        await reversalEvent(
          A,
          "charge.refunded",
          {
            id: `ch_${randomUUID().replaceAll("-", "")}`,
            object: "charge",
            payment_intent: chargeOn.pi,
            amount_refunded: 4000,
            currency: "usd",
          },
          { processing: "received" },
        );

        const chargeRefund = refundOf(chargeOn.pi);
        const disputeA = disputeOf(disputeOn.pi);
        const disputeB = disputeOf(disputeOn.pi);
        await reversalEvent(A, "charge.dispute.updated", disputeA, {
          processing: "received",
        });

        const refunds = await compareReversals(
          rowA,
          reversalPage("refund", [refundB, liveRefund, chargeRefund]),
        );

        expect(refunds.opened).toEqual([
          expect.objectContaining({
            kind: "refund_missing_in_core",
            payment_object_id: spentOn.pi,
            reversal_id: refundB.id,
          }),
        ]);

        const disputes = await compareReversals(
          rowA,
          reversalPage("dispute", [disputeB]),
        );

        expect(disputes.opened).toEqual([
          expect.objectContaining({
            kind: "dispute_missing_in_core",
            payment_object_id: disputeOn.pi,
            reversal_id: disputeB.id,
          }),
        ]);

        const ownDispute = disputeOf(suppressedDispute.pi);
        await reversalEvent(A, "charge.dispute.created", ownDispute, {
          processing: "deferred",
        });
        await expect(
          compareReversals(rowA, reversalPage("dispute", [ownDispute])),
        ).resolves.toMatchObject({ opened: [] });

        expect(
          (await casesOf(A.tenant)).map((c) => c.kind).sort(compareStrings),
        ).toEqual(["dispute_missing_in_core", "refund_missing_in_core"]);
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

      return {
        pi,
        donationId: intake.donationId,
        gift: readText(readCommand(posted.rows[0]).posted_gift_id),
      };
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

    it("a local refund still pending after the provider finished it opens a mismatch, a released reservation no longer hides a succeeded refund, and a held reservation or a refund under an hour old opens nothing", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const rowA = await accountRowOf(A.tenant);
        const succeededOn = await paidGift(A, 45);
        const failedOn = await paidGift(A, 45);
        const youngOn = await paidGift(A, 45);

        const succeeded = refundOf(succeededOn.pi, { amount: 3000 });

        const failed = refundOf(failedOn.pi, {
          amount: 3000,
          status: "failed",
        });

        const young = refundOf(youngOn.pi, {
          amount: 3000,
          created: now() - 60,
        });

        await db.query(
          `INSERT INTO private.gift_refunds(tenant_id,donation_id,account,livemode,refund_id,amount,currency,state)
           VALUES ($1,$2,$3,false,$4,3000,'usd','pending'),
                  ($1,$5,$3,false,$6,3000,'usd','pending'),
                  ($1,$7,$3,false,$8,3000,'usd','pending')`,
          [
            A.tenant,
            succeededOn.donationId,
            A.account,
            succeeded.id,
            failedOn.donationId,
            failed.id,
            youngOn.donationId,
            young.id,
          ],
        );

        const admin = await staff(db, A, "admin");
        await refundsEnabled(A, admin);
        const releasedGift = await postedGift(A, admin);
        const heldGift = await postedGift(A, admin);
        const released = refundOf(releasedGift.pi);
        const held = refundOf(heldGift.pi);
        await reservation(admin, releasedGift.gift, released.id, "released");
        await reservation(admin, heldGift.gift, held.id, "held");

        const moneyA = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        const compared = await compareReversals(
          rowA,
          reversalPage("refund", [succeeded, failed, young, released, held]),
        );

        const { opened } = compared;

        if (!Array.isArray(opened)) {
          throw new TypeError("Expected opened reconciliation cases");
        }

        expect(
          readRows(opened)
            .map((c) => [c.kind, c.reversal_id])
            .sort(compareStrings),
        ).toEqual(
          [
            ["refund_mismatch", succeeded.id],
            ["refund_mismatch", failed.id],
            ["refund_missing_in_core", released.id],
          ].sort(compareStrings),
        );
        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    it("leaves out a gift adopted from parked work whose payment was created before the window, and still reports an ordinary paid gift a complete listing does not hold", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const rowA = await accountRowOf(A.tenant);
        const parkedIntake = await giftIntake(db, A);
        const oldPi = paymentIntent();
        await recordReference(db, parkedIntake.donationId, oldPi);

        await comparePayments(rowA, {
          payments: [
            {
              id: oldPi,
              object: "payment_intent",
              status: "succeeded",
              amount: 10_300,
              amount_received: 10_300,
              currency: "usd",
              livemode: false,
              created: now() - 40 * DAY,
              paid_at: now() - 40 * DAY,
            },
          ],
          complete: true,
          next_cursor: null,
          listed_at: Date.now() / 1000,
        });

        const [inCore] = await casesOf(A.tenant);
        expect(inCore).toMatchObject({ kind: "effect_missing_in_core" });

        const adopted = await resolve(
          admin,
          readRowId(inCore),
          "adopt",
          "Provider listing shows the collection",
          { lines: [{ fund_id: A.fund, amount: 10_300 }] },
        );

        expect(adopted.ok, adopted.message).toBe(true);
        const target = readText(readCommand(adopted.rows[0]).donationId);
        await ageIntake(db, target, 3);

        const ordinary = await paidGift(A, 3);
        const moneyA = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        const pass = await comparePayments(rowA, paymentPage([]));

        expect(pass.opened).toEqual([
          expect.objectContaining({
            kind: "effect_missing_at_provider",
            payment_object_id: ordinary.pi,
          }),
        ]);
        expect(
          (await casesOf(A.tenant)).filter(
            (c) =>
              c.kind === "effect_missing_at_provider" &&
              c.donation_id === target,
          ),
        ).toEqual([]);
        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    it("dismissing a webhook-less case refuses evidence of another payment and writes nothing, and accepts no evidence or evidence of the case's own payment", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const rowA = await accountRowOf(A.tenant);
        const first = await paidGift(A, 3);
        const own = await paidGift(A, 3);
        const plain = await paidGift(A, 3);
        const other = await paidGift(A, 3);
        await comparePayments(rowA, paymentPage([]));

        const caseFor = async (pi: string) =>
          readRow(
            (await casesOf(A.tenant)).find(
              (c) =>
                c.kind === "effect_missing_at_provider" &&
                c.payment_object_id === pi,
            ),
          );

        const wrong = await caseFor(first.pi);
        const stateA = await everythingOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        await expect(
          resolve(admin, readRowId(wrong), "abandon", "Stripe holds none", {
            event: other.event.id,
          }),
        ).resolves.toMatchObject({ ok: false, code: "22023" });
        await expect(
          resolve(admin, readRowId(wrong), "adopt", "Stripe holds none", {
            event: other.event.id,
            lines: [{ fund_id: A.fund, amount: 10_300 }],
          }),
        ).resolves.toMatchObject({ ok: false, code: "22023" });
        await expect(everythingOf(A.tenant)).resolves.toBe(stateA);

        const plainCase = await caseFor(plain.pi);

        const dismissed = await resolve(
          admin,
          readRowId(plainCase),
          "abandon",
          "Stripe holds no such payment",
        );

        expect(dismissed.ok, dismissed.message).toBe(true);

        const ownCase = await caseFor(own.pi);

        const named = await resolve(
          admin,
          readRowId(ownCase),
          "abandon",
          "Signed event reviewed",
          { event: own.event.id },
        );

        expect(named.ok, named.message).toBe(true);

        const records = await db.query(
          "select item_id, outcome, evidence_event_id from public.parked_provider_resolutions where tenant_id=$1 order by reason",
          [A.tenant],
        );

        expect(records.rows).toEqual([
          {
            item_id: ownCase.id,
            outcome: "abandoned",
            evidence_event_id: own.event.id,
          },
          {
            item_id: plainCase.id,
            outcome: "abandoned",
            evidence_event_id: null,
          },
        ]);
        await expect(caseFor(first.pi)).resolves.toMatchObject({
          resolution: null,
        });
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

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

    async function snapshotAdopted(side: Side, admin: Staff) {
      const rowA = await accountRowOf(side.tenant);

      const intake = await giftIntake(db, side, {
        lines: [{ amount: 10_300, fund: side.fund }],
      });

      const pi = paymentIntent();
      await recordReference(db, intake.donationId, pi);
      await comparePayments(rowA, {
        payments: [
          {
            id: pi,
            object: "payment_intent",
            status: "succeeded",
            amount: 10_300,
            amount_received: 10_300,
            currency: "usd",
            livemode: false,
            created: now() - 7200,
            paid_at: now() - 7200,
          },
        ],
        complete: true,
        next_cursor: null,
        listed_at: Date.now() / 1000,
      });

      const inCore = (await casesOf(side.tenant)).find(
        (c) =>
          c.kind === "effect_missing_in_core" && c.payment_object_id === pi,
      );

      const adopted = await resolve(
        admin,
        readRowId(inCore),
        "adopt",
        "Provider listing shows the collection",
        { lines: [{ fund_id: side.fund, amount: 10_300 }] },
      );

      expect(adopted.ok, adopted.message).toBe(true);

      return {
        pi,
        donationId: readText(readCommand(adopted.rows[0]).donationId),
      };
    }

    it("a signed cancel after a snapshot adoption opens a payment contradiction case and its task, keeps the gift paid and changes no money row", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const adopted = await snapshotAdopted(A, admin);
        const intakeBefore = await donationRow(adopted.donationId);
        const moneyA = await moneyOf(A.tenant);
        const stateB = await everythingOf(B.tenant);

        const cancel = await storeEvent(db, A, {
          type: "payment_intent.canceled",
          pi: adopted.pi,
          amount: 10_300,
        });

        await expect(work(db, cancel.id)).resolves.toMatchObject({
          outcome: "contradiction",
          reason: "cancel_after_success",
        });

        const contradictions = (await casesOf(A.tenant)).filter(
          (c) => c.kind === "payment_contradiction",
        );

        expect(contradictions).toEqual([
          expect.objectContaining({
            provenance: "event",
            event_id: cancel.id,
            payment_object_id: adopted.pi,
            donation_id: adopted.donationId,
            resolution: null,
          }),
        ]);

        const link = await db.query(
          "select l.metadata->>'case_id' case_id, t.issue_type from public.mission_control_task_links l join public.mission_control_tasks t on t.id=l.task_id where l.tenant_id=$1 and l.record_id=$2 and l.relationship='payment_contradiction'",
          [A.tenant, cancel.id],
        );

        expect(link.rows).toEqual([
          {
            case_id: readRow(contradictions[0]).id,
            issue_type: issueType,
          },
        ]);

        const event = await db.query(
          "select processing_status from public.stripe_connect_events where id=$1",
          [cancel.id],
        );

        expect(readRow(event.rows[0]).processing_status).not.toMatch(
          /^(failed|dead_letter)$/,
        );
        await expect(donationRow(adopted.donationId)).resolves.toEqual(
          intakeBefore,
        );
        expect(intakeBefore).toMatchObject({ status: "completed" });
        await expect(moneyOf(A.tenant)).resolves.toBe(moneyA);
        await expect(everythingOf(B.tenant)).resolves.toBe(stateB);
      }));

    it("a webhook-paid gift and a pending intake with no adoption meet a signed cancel exactly as before", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const paid = await paidGift(A, 0);

        const paidCancel = await storeEvent(db, A, {
          type: "payment_intent.canceled",
          pi: paid.pi,
          amount: 10_300,
        });

        await expect(work(db, paidCancel.id)).resolves.toMatchObject({
          outcome: "contradiction",
          reason: "cancel_after_success",
        });

        const pending = await giftIntake(db, A);
        const pendingPi = paymentIntent();
        await recordReference(db, pending.donationId, pendingPi);

        const pendingCancel = await storeEvent(db, A, {
          type: "payment_intent.canceled",
          pi: pendingPi,
          amount: 10_300,
        });

        const applied = await work(db, pendingCancel.id);
        expect(applied).not.toMatchObject({ outcome: "contradiction" });
        await expect(donationRow(pending.donationId)).resolves.toMatchObject({
          status: "failed",
        });
        expect(
          (await casesOf(A.tenant)).filter(
            (c) => c.payment_object_id === pendingPi,
          ),
        ).toEqual([]);
      }));

    it("the replaced comparison functions stay refused to every request role, the dismissal still refuses a missing capability, another tenant and a reason out of bounds, and the previous worker's payment pages are still compared", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        await role(db, null);

        for (const fn of REPLACED) {
          const grants = await db.query(
            `select r.rolname, has_function_privilege(r.rolname, $1, 'EXECUTE') ok
               from pg_roles r where r.rolname in ('anon','authenticated','service_role','tenant_guard') order by r.rolname`,
            [fn],
          );

          expect(grants.rows).toEqual([
            { rolname: "anon", ok: false },
            { rolname: "authenticated", ok: false },
            { rolname: "service_role", ok: false },
            { rolname: "tenant_guard", ok: true },
          ]);

          const publicAcl = await db.query(
            "select coalesce(bool_or(a.grantee = 0), false) granted from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = $1::regprocedure",
            [fn],
          );

          expect(readRow(publicAcl.rows[0]).granted).toBe(false);
        }

        const admin = await staff(db, A, "admin");
        const finance = await staff(db, A, "finance");
        const foreign = await staff(db, B, "admin");
        const rowA = await accountRowOf(A.tenant);
        await paidGift(A, 3);

        const previous = await comparePayments(rowA, {
          payments: [],
          complete: true,
          next_cursor: null,
          listed_at: Date.now() / 1000,
        });

        expect(previous).toMatchObject({ outcome: "compared" });
        await expect(
          comparePayments(rowA, paymentPage([])),
        ).resolves.toMatchObject({ outcome: "compared" });

        const [open] = await casesOf(A.tenant);
        expect(open).toMatchObject({ kind: "effect_missing_at_provider" });
        const id = readRowId(open);

        await expect(
          resolve(finance, id, "abandon", "Stripe holds none"),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
        await expect(
          resolve(foreign, id, "abandon", "Stripe holds none"),
        ).resolves.toMatchObject({ ok: false, code: "P0002" });
        await expect(
          resolve(admin, id, "abandon", "Stripe holds none", {
            headers: {
              "x-asym-tenant": B.tenant,
              "x-asym-assignment": admin.assignment,
            },
          }),
        ).resolves.toMatchObject({ ok: false });
        await expect(
          resolve(admin, id, "abandon", "ok"),
        ).resolves.toMatchObject({ ok: false, code: "22023" });
        await expect(
          resolve(admin, id, "abandon", "x".repeat(501)),
        ).resolves.toMatchObject({ ok: false, code: "22023" });
        await expect(casesOf(A.tenant)).resolves.toEqual([
          expect.objectContaining({ id, resolution: null }),
        ]);
      }));

    it("the rollback, run after the forward migration and after the later recovery migration is rolled back first, restores each previous body exactly and keeps every case, resolution and audit row (D-18, AL-2681 reconciliation worker guards: the later worker-guards migration is rolled back before the recovery migration and applied again last)", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const rowA = await accountRowOf(A.tenant);
        await paidGift(A, 3);
        await comparePayments(rowA, paymentPage([]));
        await role(db, null);

        const catalog = async () =>
          readRows(
            (
              await db.query(
                `select p.oid::regprocedure::text fn, pg_get_functiondef(p.oid) def, p.proacl::text acl,
                      p.proowner::regrole::text owner
                 from pg_proc p where p.oid = any($1::regprocedure[]) order by 1`,
                [[...REPLACED, ...PATCHED]],
              )
            ).rows,
          ).map((row) => ({
            ...row,
            fn: readText(row.fn),
            def: readText(row.def),
            acl: row.acl === null ? null : readText(row.acl),
            owner: readText(row.owner),
          }));

        const forward = await catalog();
        const cases = await casesOf(A.tenant);
        expect(cases).toHaveLength(1);

        await db.query(migration(`rollback_${REFUND_TOTALS}`));
        await db.query(migration(`rollback_${SETTLE_MESSAGE}`));
        await db.query(migration(`rollback_${ADOPTION}`));
        await db.query(
          migration(
            "rollback_20270203010000_al2681_reconciliation_worker_guards.sql",
          ),
        );
        await db.query(
          migration(
            "rollback_20270198010000_al2681_reconciliation_recovery.sql",
          ),
        );
        await db.query(
          migration(
            "rollback_20270190010000_al2681_reconciliation_follow_up.sql",
          ),
        );

        const restored = await catalog();

        const base = migration(
          "20270179010000_al2681_reconciliation_and_parked_work.sql",
        );

        for (const fn of [
          "compare_bound_reversal",
          "compare_payment_absences",
        ]) {
          const body = readText(
            new RegExp(
              `FUNCTION private\\.${fn}\\([\\s\\S]*?AS \\$\\$([\\s\\S]*?)\\$\\$;`,
            ).exec(base)?.[1],
          );

          const def = readText(
            restored.find((r) => r.fn.startsWith(`private.${fn}(`))?.def,
          );

          expect(def).toContain(body);
        }

        expect(restored.map((r) => [r.fn, r.acl, r.owner])).toEqual(
          forward.map((r) => [r.fn, r.acl, r.owner]),
        );
        await expect(casesOf(A.tenant)).resolves.toEqual(cases);

        await db.query(
          migration("20270190010000_al2681_reconciliation_follow_up.sql"),
        );
        await db.query(
          migration("20270198010000_al2681_reconciliation_recovery.sql"),
        );
        await db.query(
          migration("20270203010000_al2681_reconciliation_worker_guards.sql"),
        );
        await db.query(migration(ADOPTION));
        await db.query(migration(SETTLE_MESSAGE));
        await db.query(migration(REFUND_TOTALS));
        await expect(catalog()).resolves.toEqual(forward);
      }));
  },
);

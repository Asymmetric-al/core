import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { runWorker } from "./wp8a-p2r2a-worker";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  ageIntake,
  asCaller,
  claim,
  digest,
  enqueue,
  enterAs,
  giftIntake,
  giftOf,
  guardUpdate,
  inTx,
  makeDue,
  pay,
  paymentIntent,
  recordReference,
  report,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  windowEndsIn,
  work,
} from "./wp8a-rest2a-harness";
import type { Outcome, Side, Staff } from "./wp8a-rest2a-harness";
import {
  createStripeProviderFake,
  refundPage,
} from "../../../fixtures/stripe-provider-fake";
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

function compareKinds(left: unknown, right: unknown) {
  const a = String(left);
  const b = String(right);

  if (a === b) {
    return 0;
  }

  return a < b ? -1 : 1;
}

const DAY = 86_400;
const now = () => Math.floor(Date.now() / 1000);

type Listed = {
  id: string;
  object: string;
  status: string;
  amount: number;
  currency: string;
  payment_intent: string;
  created: number;
  livemode?: boolean;
};

const refundOf = (pi: string, over: Partial<Listed> = {}): Listed => ({
  id: `re_${randomUUID().replaceAll("-", "")}`,
  object: "refund",
  status: "succeeded",
  amount: 4000,
  currency: "usd",
  payment_intent: pi,
  created: now() - 7200,
  ...over,
});

const disputeOf = (pi: string, over: Partial<Listed> = {}): Listed => ({
  id: `dp_${randomUUID().replaceAll("-", "")}`,
  object: "dispute",
  status: "needs_response",
  amount: 10_300,
  currency: "usd",
  payment_intent: pi,
  livemode: false,
  created: now() - 7200,
  ...over,
});

const reversalPage = (
  kind: "refund" | "dispute",
  items: Listed[],
  options: {
    complete?: boolean;
    next?: string | null;
    after?: string | null;
    gte?: number;
  } = {},
) => ({
  kind,
  items,
  complete: options.complete ?? true,
  next_cursor: options.next ?? null,
  listed_at: Date.now() / 1000,
  created_gte: options.gte ?? now() - 120 * DAY,
  starting_after: options.after ?? null,
});

const paymentOf = (
  pi: string,
  over: {
    status?: string;
    paid_at?: number;
    amount_received?: number;
    invoice_reference?: string | null;
  } = {},
) => ({
  id: pi,
  object: "payment_intent",
  status: "succeeded",
  amount: 10_300,
  amount_received: 10_300,
  currency: "usd",
  livemode: false,
  created: now() - 7200,
  ...over,
});

describe.skipIf(!ADMIN_URL)(
  "provider reversal comparison, parked work for webhook-less cases, contradiction cases and recorded reconciliation runs",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function asService(sql: string, params: unknown[]): Promise<Outcome> {
      await role(db, null);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");
      await db.query("SAVEPOINT reconciliation_service");

      try {
        const result = readCommand((await db.query(sql, params)).rows[0]);
        await db.query("RELEASE SAVEPOINT reconciliation_service");

        return result;
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT reconciliation_service");
        const err = readRow(error);

        if (!("code" in err)) {
          throw error;
        }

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

    async function accountRowOf(tenant: string) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            "SELECT id FROM public.payment_provider_accounts WHERE tenant_id = $1 AND livemode = false",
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
            `SELECT id, kind, provenance, event_id, payment_object_id, donation_id, provider_object,
                  resolution, resolution_reason
             FROM public.payment_event_cases WHERE tenant_id = $1 ORDER BY created_at, id`,
            [tenant],
          )
        ).rows,
      );
    }

    async function ledgerOf(tenant: string) {
      await role(db, null);

      const q = async (sql: string) =>
        readRows((await db.query(sql, [tenant])).rows);

      return digest({
        donations: await q(
          "SELECT id, status, amount, refund_amount, stripe_payment_intent_id FROM public.donations WHERE tenant_id=$1 ORDER BY id",
        ),
        staged: await q(
          "SELECT id, status, amount, currency FROM public.staged_gifts WHERE tenant_id=$1 ORDER BY id",
        ),
        observations: await q(
          "SELECT donation_id, event_id, effect_kind, amount FROM public.payment_observations WHERE tenant_id=$1 ORDER BY event_id, effect_kind",
        ),
        entries: await q(
          "SELECT posted_gift_id, entry_kind, amount_delta_cents FROM public.posted_gift_entries WHERE tenant_id=$1 ORDER BY id",
        ),
        refunds: await q(
          "SELECT refund_id, amount, state, posted FROM private.gift_refunds WHERE tenant_id=$1 ORDER BY refund_id",
        ),
        disputes: await q(
          "SELECT dispute_id, amount_cents, status FROM public.gift_disputes WHERE tenant_id=$1 ORDER BY dispute_id",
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

    const runResult = (row: unknown) => readRow(readRow(row).page);

    const queue = async (who: Staff) => {
      const page = await asCaller(
        db,
        who,
        "select public.parked_provider_work(null,null,50) r",
      );

      expect(page.ok, page.message).toBe(true);

      const items = readCommand(page.rows[0]).items;

      if (!Array.isArray(items)) {
        throw new TypeError("Expected parked provider work items");
      }

      return readRows(items);
    };

    const resolve = (
      who: Staff,
      id: string,
      action: string,
      reason = "Reviewed provider listing",
      lines: unknown = null,
      headers?: Record<string, string>,
    ) =>
      asCaller(
        db,
        who,
        "select public.resolve_parked_provider_work('event_case',$1,0,$2,$3,true,null,$4::jsonb) r",
        [id, action, reason, lines === null ? null : JSON.stringify(lines)],
        headers,
      );

    const destinations = (
      who: Staff,
      id: unknown,
      event: string | null,
      candidates: string[],
      kind = "event_case",
    ) =>
      asCaller(
        db,
        who,
        "select public.parked_allocation_destinations($1,$2,0,$3,'fund',$4::uuid[]) r",
        [kind, id, event, candidates],
      );

    it("opens one case for a refund and one for a dispute Core never recorded on a charge older than 30 days, once, without touching the ledger", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const gift = await paidGift(A, 70);
        const accountRow = await accountRowOf(A.tenant);
        const before = await ledgerOf(A.tenant);
        const refund = refundOf(gift.pi);
        const young = refundOf(gift.pi, { created: now() - 60 });
        const pending = refundOf(gift.pi, { status: "pending" });
        const foreign = refundOf(paymentIntent());

        await expect(
          compareReversals(accountRow, { kind: "refund", position: true }),
        ).resolves.toEqual({
          outcome: "position",
          kind: "refund",
          cursor: null,
          created_gte: null,
          due: false,
        });

        const first = await compareReversals(
          accountRow,
          reversalPage("refund", [refund, young, pending, foreign]),
        );

        expect(first).toMatchObject({
          outcome: "compared",
          kind: "refund",
          compared: 4,
          complete: true,
          cursor: null,
        });
        expect(first.opened).toEqual([
          expect.objectContaining({
            kind: "refund_missing_in_core",
            payment_object_id: gift.pi,
            reversal_id: refund.id,
          }),
        ]);

        const dispute = disputeOf(gift.pi);

        const disputed = await compareReversals(
          accountRow,
          reversalPage("dispute", [dispute]),
        );

        expect(disputed.opened).toEqual([
          expect.objectContaining({
            kind: "dispute_missing_in_core",
            payment_object_id: gift.pi,
            reversal_id: dispute.id,
          }),
        ]);

        for (const [kind, page] of [
          ["refund", reversalPage("refund", [refund, young, pending])],
          ["dispute", reversalPage("dispute", [dispute])],
        ] as const) {
          await expect(
            compareReversals(accountRow, page),
          ).resolves.toMatchObject({ outcome: "compared", kind, opened: [] });
        }

        const cases = await casesOf(A.tenant);
        expect(cases.map((c) => c.kind).sort(compareKinds)).toEqual([
          "dispute_missing_in_core",
          "refund_missing_in_core",
        ]);

        for (const c of cases) {
          expect(c).toMatchObject({
            provenance: "reconciliation",
            event_id: null,
            payment_object_id: gift.pi,
            donation_id: gift.donationId,
            resolution: null,
          });
        }

        const byKind = (kind: string) =>
          readRow(cases.find((c) => c.kind === kind));

        expect(byKind("refund_missing_in_core").provider_object).toMatchObject({
          id: refund.id,
          object: "refund",
          status: "succeeded",
          amount: 4000,
        });
        expect(byKind("dispute_missing_in_core").provider_object).toMatchObject(
          {
            id: dispute.id,
            object: "dispute",
            status: "needs_response",
          },
        );

        const tasks = await db.query(
          "SELECT count(*)::int n FROM public.mission_control_tasks WHERE tenant_id=$1 AND issue_type='payment_comparison_case'",
          [A.tenant],
        );

        expect(readRow(tasks.rows[0]).n).toBe(2);
        await expect(ledgerOf(A.tenant)).resolves.toBe(before);
        await expect(casesOf(B.tenant)).resolves.toEqual([]);
      }));

    it("opens a mismatch case when the local refund or dispute disagrees in amount or status, and none when they agree", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const gift = await paidGift(A, 45);
        const agreed = await paidGift(A, 45);
        const accountRow = await accountRowOf(A.tenant);
        const differs = refundOf(gift.pi, { amount: 4000 });
        const same = refundOf(agreed.pi, { amount: 2500 });

        await db.query(
          `INSERT INTO private.gift_refunds(tenant_id,donation_id,account,livemode,refund_id,amount,currency,state)
           VALUES ($1,$2,$3,false,$4,3000,'usd','confirmed'),($1,$5,$3,false,$6,2500,'usd','confirmed')`,
          [
            A.tenant,
            gift.donationId,
            A.account,
            differs.id,
            agreed.donationId,
            same.id,
          ],
        );

        const lost = disputeOf(gift.pi, { status: "lost" });
        const open = disputeOf(agreed.pi, { status: "under_review" });

        await db.query(
          `INSERT INTO public.gift_disputes(tenant_id,donation_id,provider_account_ref,livemode,payment_intent_id,dispute_id,
             amount_cents,gift_cents,currency,status,last_event_id,observed_at)
           VALUES ($1,$2,$3,false,$4,$5,10300,10300,'usd','open',$6,now()-interval '2 days'),
                  ($1,$7,$3,false,$8,$9,10300,10300,'usd','open',$10,now()-interval '2 days')`,
          [
            A.tenant,
            gift.donationId,
            A.account,
            gift.pi,
            lost.id,
            gift.event.id,
            agreed.donationId,
            agreed.pi,
            open.id,
            agreed.event.id,
          ],
        );

        const before = await ledgerOf(A.tenant);

        await expect(
          compareReversals(accountRow, reversalPage("refund", [differs, same])),
        ).resolves.toMatchObject({
          opened: [
            expect.objectContaining({
              kind: "refund_mismatch",
              reversal_id: differs.id,
            }),
          ],
        });
        await expect(
          compareReversals(accountRow, reversalPage("dispute", [lost, open])),
        ).resolves.toMatchObject({
          opened: [
            expect.objectContaining({
              kind: "dispute_mismatch",
              reversal_id: lost.id,
            }),
          ],
        });
        expect(
          (await casesOf(A.tenant)).map((c) => c.kind).sort(compareKinds),
        ).toEqual(["dispute_mismatch", "refund_mismatch"]);
        await expect(ledgerOf(A.tenant)).resolves.toBe(before);
        await expect(
          compareReversals(
            accountRow,
            reversalPage("dispute", [disputeOf(gift.pi, { livemode: true })]),
          ),
        ).resolves.toHaveProperty("refusal", expect.stringMatching(/^22023/));
        await expect(
          compareReversals(accountRow, {
            ...reversalPage("refund", [differs]),
            starting_after: "re_notheld",
          }),
        ).resolves.toHaveProperty("refusal", expect.stringMatching(/^22023/));
      }));

    it("keeps an unfinished reversal pass's cursor and window, and hands them back to the next tick", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const accountRow = await accountRowOf(A.tenant);
        const gte = now() - 120 * DAY;
        const first = refundOf(paymentIntent(), { status: "pending" });

        await expect(
          compareReversals(
            accountRow,
            reversalPage("refund", [first], {
              complete: false,
              next: first.id,
              gte,
            }),
          ),
        ).resolves.toMatchObject({ complete: false, cursor: first.id });
        await expect(
          compareReversals(accountRow, { kind: "refund", position: true }),
        ).resolves.toEqual({
          outcome: "position",
          kind: "refund",
          cursor: first.id,
          created_gte: gte,
          due: true,
        });
        await expect(
          compareReversals(accountRow, { kind: "dispute", position: true }),
        ).resolves.toMatchObject({ cursor: null, created_gte: null });
        await expect(
          compareReversals(
            accountRow,
            reversalPage("refund", [], { after: first.id, gte: gte + 5 }),
          ),
        ).resolves.toHaveProperty("refusal", expect.stringMatching(/^22023/));
        await expect(
          compareReversals(
            accountRow,
            reversalPage("refund", [], { after: first.id, gte }),
          ),
        ).resolves.toMatchObject({ complete: true, cursor: null });
        await expect(
          compareReversals(accountRow, { kind: "refund", position: true }),
        ).resolves.toMatchObject({ cursor: null, created_gte: null });
      }));

    it("opens effect_missing_at_provider for a locally paid PaymentIntent a complete listing does not hold, and nothing for an unfinished listing", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const absent = await paidGift(A, 3);
        const listed = await paidGift(A, 3);
        const fresh = await paidGift(A, 0);
        const accountRow = await accountRowOf(A.tenant);
        const gte = now() - 30 * DAY;
        const before = await ledgerOf(A.tenant);

        const page = (
          payments: unknown[],
          complete: boolean,
          next: string | null,
          after: string | null,
        ) => ({
          payments,
          complete,
          next_cursor: next,
          listed_at: Date.now() / 1000,
          created_gte: gte,
          starting_after: after,
        });

        await expect(
          comparePayments(
            accountRow,
            page([paymentOf(listed.pi)], false, listed.pi, null),
          ),
        ).resolves.toMatchObject({ outcome: "compared", opened: [] });
        await expect(casesOf(A.tenant)).resolves.toEqual([]);

        const done = await comparePayments(
          accountRow,
          page([], true, null, listed.pi),
        );

        expect(done.opened).toEqual([
          expect.objectContaining({
            kind: "effect_missing_at_provider",
            payment_object_id: absent.pi,
          }),
        ]);

        const [opened] = await casesOf(A.tenant);
        expect(opened).toMatchObject({
          kind: "effect_missing_at_provider",
          provenance: "reconciliation",
          donation_id: absent.donationId,
          provider_object: { id: absent.pi, absent: true, livemode: false },
        });
        expect(fresh.pi).not.toBe(absent.pi);
        await comparePayments(
          accountRow,
          page([paymentOf(listed.pi)], true, null, null),
        );
        await expect(casesOf(A.tenant)).resolves.toHaveLength(1);
        await comparePayments(accountRow, {
          payments: [],
          complete: true,
          next_cursor: null,
          listed_at: Date.now() / 1000,
        });
        await expect(casesOf(A.tenant)).resolves.toHaveLength(1);
        await expect(ledgerOf(A.tenant)).resolves.toBe(before);
      }));

    async function postedFixture() {
      const { A, B } = await seedTwoTenants(db);
      const admin = await staff(db, A, "admin");
      const foreign = await staff(db, B, "admin");
      await db.query(
        "update public.legal_entities set tax_id='99-0011223' where id=$1",
        [A.entity],
      );

      const intake = await giftIntake(db, A, {
        lines: [{ amount: 10_000, fund: A.fund }],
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
        [A.tenant, stage.id, rev, randomUUID(), "Post test gift"],
      );

      expect(posted.ok, posted.message).toBe(true);

      return {
        A,
        B,
        admin,
        foreign,
        intake,
        pi,
        gift: readText(readCommand(posted.rows[0]).posted_gift_id),
      };
    }

    it("lists both comparison effect kinds and keeps a linked pending refund visible after a day", () =>
      inTx(db, async () => {
        const f = await postedFixture();
        const accountRow = await accountRowOf(f.A.tenant);
        const pendingIntake = await giftIntake(db, f.A);
        const missing = paymentIntent();
        await recordReference(db, pendingIntake.donationId, missing);
        const paidInCore = await paidGift(f.A, 1);

        await comparePayments(accountRow, {
          payments: [
            paymentOf(missing, { paid_at: now() - 7200 }),
            paymentOf(paidInCore.pi, {
              status: "requires_payment_method",
              amount_received: 0,
            }),
          ],
          complete: true,
          next_cursor: null,
          listed_at: Date.now() / 1000,
        });

        const cases = await casesOf(f.A.tenant);
        const items = await queue(f.admin);

        for (const kind of [
          "effect_missing_in_core",
          "effect_missing_at_provider",
        ]) {
          const c = readRow(cases.find((v) => v.kind === kind));
          expect(items).toContainEqual(
            expect.objectContaining({
              id: c.id,
              kind: "event_case",
              state: kind,
              provenance: "reconciliation",
            }),
          );
        }

        await db.query(
          "insert into private.staff_refund_activation(tenant_id) values($1)",
          [f.A.tenant],
        );

        const policy = await asCaller(
          db,
          f.admin,
          "select public.set_contribution_approval_policy($1,'{}','{}',$2,true) r",
          ["one_approver", "Finance policy"],
        );

        expect(policy.ok, policy.message).toBe(true);

        const asked = await asCaller(
          db,
          f.admin,
          "select public.request_gift_refund($1,$2,null,$3,$4,true) r",
          [f.gift, 7000, randomUUID(), "Reviewed refund"],
        );

        expect(asked.ok, asked.message).toBe(true);
        const op = readText(readCommand(asked.rows[0]).id);
        const sent = await claim(db, op, 900);
        await report(db, op, Number(sent.attempt), {
          result: "unknown",
          retry_delay_seconds: 30,
        });
        await makeDue(db, op);
        await windowEndsIn(db, op, -1);
        await expect(claim(db, op, 900)).resolves.toMatchObject({
          outcome: "parked",
        });

        const fake = createStripeProviderFake();
        fake.script(
          refundPage([
            {
              object: "refund",
              id: `re_${randomUUID().replaceAll("-", "")}`,
              amount: 7000,
              currency: "usd",
              status: "pending",
              payment_intent: f.pi,
              metadata: {
                asym_operation: op,
                asym_intake: f.intake.donationId,
              },
            },
          ]),
        );
        await runWorker(db, op, fake);

        const linked = (await queue(f.admin)).find((v) => v.id === op);
        expect(linked).toMatchObject({
          state: "linked",
          refundCheck: "pending",
        });
        await db.query(
          "update private.posted_refund_reservations set read_started_at=now()-interval '2 days',read_answer=jsonb_set(read_answer,'{observed_at}',to_jsonb(now()-interval '2 days')) where operation_id=$1",
          [op],
        );
        expect((await queue(f.admin)).find((v) => v.id === op)).toMatchObject({
          state: "linked",
          refundCheck: "pending",
        });
      }));

    it("resolves webhook-less reconciliation cases by snapshot adoption or an audited dismissal, and refuses another tenant, a missing capability and a short reason", () =>
      inTx(db, async () => {
        const f = await postedFixture();
        const accountRow = await accountRowOf(f.A.tenant);
        const pendingIntake = await giftIntake(db, f.A);
        const missing = paymentIntent();
        await recordReference(db, pendingIntake.donationId, missing);
        const paidInCore = await paidGift(f.A, 1);

        await comparePayments(accountRow, {
          payments: [
            paymentOf(missing, { paid_at: now() - 7200 }),
            paymentOf(paidInCore.pi, {
              status: "requires_payment_method",
              amount_received: 0,
            }),
          ],
          complete: true,
          next_cursor: null,
          listed_at: Date.now() / 1000,
        });

        const cases = await casesOf(f.A.tenant);

        const inCore = readRow(
          cases.find((c) => c.kind === "effect_missing_in_core"),
        );

        const atProvider = readRow(
          cases.find((c) => c.kind === "effect_missing_at_provider"),
        );

        const finance = await staff(db, f.A, "finance");

        const postedBefore = await db.query(
          "select count(*)::int n from public.posted_gift_entries where tenant_id=$1",
          [f.A.tenant],
        );

        expect(
          (await resolve(finance, readRowId(atProvider), "abandon")).code,
        ).toBe("42501");
        expect(
          (await resolve(f.foreign, readRowId(atProvider), "abandon")).code,
        ).toBe("P0002");
        expect(
          (
            await resolve(
              f.admin,
              readRowId(atProvider),
              "abandon",
              undefined,
              null,
              {
                "x-asym-tenant": f.B.tenant,
                "x-asym-assignment": f.admin.assignment,
              },
            )
          ).ok,
        ).toBe(false);
        expect(
          (await resolve(f.admin, readRowId(atProvider), "abandon", "ok")).code,
        ).toBe("22023");
        expect(
          (await resolve(f.admin, readRowId(atProvider), "adopt")).code,
        ).toBe("55000");

        const dismissed = await resolve(
          f.admin,
          readRowId(atProvider),
          "abandon",
          "Stripe holds no such payment",
        );

        expect(dismissed.ok, dismissed.message).toBe(true);
        expect(readRow(dismissed.rows[0]).r).toMatchObject({
          outcome: "abandoned",
          replayed: false,
        });
        await expect(
          resolve(
            f.admin,
            readRowId(atProvider),
            "abandon",
            "Stripe holds no such payment",
          ),
        ).resolves.toMatchObject({
          ok: true,
          rows: [{ r: { outcome: "abandoned", replayed: true } }],
        });

        const adopted = await resolve(
          f.admin,
          readRowId(inCore),
          "adopt",
          "Provider listing shows the collection",
          [{ fund_id: f.A.fund, amount: 10_300 }],
        );

        expect(adopted.ok, adopted.message).toBe(true);
        expect(readRow(adopted.rows[0]).r).toMatchObject({
          outcome: "adopted",
        });
        const target = readText(readCommand(adopted.rows[0]).donationId);
        expect((await giftOf(db, target))?.status).toBe("needs_review");

        const after = await casesOf(f.A.tenant);
        expect(after.find((c) => c.id === atProvider.id)).toMatchObject({
          resolution: "dismissed",
          resolution_reason: "Stripe holds no such payment",
        });
        expect(after.find((c) => c.id === inCore.id)).toMatchObject({
          resolution: "adopted",
        });

        const records = await db.query(
          `select r.item_id,r.outcome,r.evidence_event_id,r.reason,
             (select count(*)::int from public.audit_logs a where a.tenant_id=r.tenant_id
               and a.action='parked_provider_work_resolved' and a.resource_id=r.item_id::text) audits
           from public.parked_provider_resolutions r where r.tenant_id=$1 order by r.outcome`,
          [f.A.tenant],
        );

        expect(records.rows).toEqual([
          {
            item_id: atProvider.id,
            outcome: "abandoned",
            evidence_event_id: null,
            reason: "Stripe holds no such payment",
            audits: 1,
          },
          {
            item_id: inCore.id,
            outcome: "adopted",
            evidence_event_id: null,
            reason: "Provider listing shows the collection",
            audits: 1,
          },
        ]);
        await expect(
          db.query(
            "select count(*)::int n from public.posted_gift_entries where tenant_id=$1",
            [f.A.tenant],
          ),
        ).resolves.toMatchObject({ rows: [postedBefore.rows[0]] });
      }));

    it("refuses snapshot adoption when signed payment evidence exists, and keeps the signed-proof rule for webhook cases", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const accountRow = await accountRowOf(A.tenant);
        const signedPi = paymentIntent();
        const intake = await giftIntake(db, A);
        await recordReference(db, intake.donationId, signedPi);

        await comparePayments(accountRow, {
          payments: [paymentOf(signedPi, { amount_received: 9999 })],
          complete: true,
          next_cursor: null,
          listed_at: Date.now() / 1000,
        });
        await storeEvent(db, A, { pi: signedPi, amount: 9999 });

        const [mismatch] = await casesOf(A.tenant);
        expect(mismatch).toMatchObject({ kind: "amount_mismatch" });
        await expect(
          resolve(admin, readRowId(mismatch), "adopt", "Reviewed listing", [
            { fund_id: A.fund, amount: 9999 },
          ]),
        ).resolves.toMatchObject({
          ok: false,
          code: "55000",
          message: "Use the signed payment evidence",
        });

        const unmatchedPi = paymentIntent();
        const unmatched = await storeEvent(db, A, { pi: unmatchedPi });
        await enterAs(db, "tenant_guard", A.tenant);
        await db.query(
          "insert into public.payment_event_cases(tenant_id,kind,event_id,payment_object_id) values($1,'unmatched_payment',$2,$3)",
          [A.tenant, unmatched.id, unmatchedPi],
        );
        await role(db, null);

        const webhook = (await casesOf(A.tenant)).find(
          (c) => c.provenance === "event",
        );

        expect(webhook).toMatchObject({ kind: "unmatched_payment" });
        await expect(
          resolve(admin, readRowId(webhook), "abandon", "Dismiss signed case"),
        ).resolves.toMatchObject({ ok: false, code: "55000" });
      }));

    it("offers a webhook-less snapshot case for adoption in parked work with its collection and destinations, never its provider object, and keeps signed and cancel precedence", () =>
      inTx(db, async () => {
        const f = await postedFixture();
        const accountRow = await accountRowOf(f.A.tenant);
        const missing = paymentIntent();
        const canceled = paymentIntent();
        const signed = paymentIntent();

        for (const pi of [missing, canceled, signed]) {
          await recordReference(db, (await giftIntake(db, f.A)).donationId, pi);
        }

        const paidInCore = await paidGift(f.A, 1);

        await comparePayments(accountRow, {
          payments: [
            paymentOf(missing, { paid_at: now() - 7200 }),
            paymentOf(canceled, { paid_at: now() - 7200 }),
            paymentOf(signed, { paid_at: now() - 7200 }),
            paymentOf(paidInCore.pi, {
              status: "requires_payment_method",
              amount_received: 0,
            }),
          ],
          complete: true,
          next_cursor: null,
          listed_at: Date.now() / 1000,
        });
        await storeEvent(db, f.A, {
          type: "payment_intent.canceled",
          pi: canceled,
          amount: 10_300,
        });

        const signedEvent = await storeEvent(db, f.A, {
          pi: signed,
          amount: 10_300,
        });

        const cases = await casesOf(f.A.tenant);

        const caseOf = (pi: string) =>
          readRow(cases.find((c) => c.payment_object_id === pi));

        const inCore = caseOf(missing);

        const atProvider = readRow(
          cases.find((c) => c.kind === "effect_missing_at_provider"),
        );

        expect(inCore).toMatchObject({ kind: "effect_missing_in_core" });

        const items = await queue(f.admin);

        const itemOf = (id: unknown) =>
          readRow(items.find((item) => item.id === id));

        const snapshot = itemOf(inCore.id);
        expect(snapshot).toMatchObject({
          kind: "event_case",
          provenance: "reconciliation",
          state: "effect_missing_in_core",
          generation: 0,
          evidenceStatus: "succeeded",
          collectedAmount: 10_300,
          collectedCurrency: "usd",
          requiresLines: true,
        });
        expect(snapshot).not.toHaveProperty("evidenceEventId");
        expect(snapshot).not.toHaveProperty("decisionOperationId");
        expect(JSON.stringify(items)).not.toContain("provider_object");
        expect(JSON.stringify(items)).not.toContain("paid_at");

        for (const refused of [caseOf(canceled), atProvider]) {
          expect(itemOf(refused.id)).not.toHaveProperty("evidenceStatus");
          expect(itemOf(refused.id)).not.toHaveProperty("collectedAmount");
        }

        expect(itemOf(caseOf(signed).id)).not.toHaveProperty("evidenceStatus");

        const offered = await destinations(f.admin, inCore.id, null, [
          f.A.fund,
          f.B.fund,
        ]);

        expect(offered.ok, offered.message).toBe(true);
        expect(readRow(offered.rows[0]).r).toEqual([f.A.fund]);

        for (const refused of [caseOf(canceled), atProvider, caseOf(signed)]) {
          await expect(
            destinations(f.admin, refused.id, null, [f.A.fund]),
          ).resolves.toMatchObject({ ok: false, code: "P0002" });
        }

        await expect(
          destinations(f.admin, inCore.id, signedEvent.id, [f.A.fund]),
        ).resolves.toMatchObject({ ok: false, code: "P0002" });
        await expect(
          destinations(f.admin, inCore.id, null, [f.A.fund], "operation"),
        ).resolves.toMatchObject({ ok: false, code: "22023" });
        await expect(
          destinations(await staff(db, f.A, "finance"), inCore.id, null, [
            f.A.fund,
          ]),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
        await expect(
          destinations(f.foreign, inCore.id, null, [f.A.fund]),
        ).resolves.toMatchObject({ ok: false });

        const adopted = await resolve(
          f.admin,
          readRowId(inCore),
          "adopt",
          "Provider listing shows the collection",
          [{ fund_id: f.A.fund, amount: 10_300 }],
        );

        expect(adopted.ok, adopted.message).toBe(true);
        expect(
          (await queue(f.admin)).find((item) => item.id === inCore.id),
        ).toBeUndefined();
      }));

    it("offers no snapshot adoption for an ended-account comparison case, whose binding the command refuses", () =>
      inTx(db, async () => {
        const f = await postedFixture();
        await role(db, null);
        await db.query(
          "update public.payment_account_bindings set status='disconnected',disconnected_at=clock_timestamp()-interval '1 hour' where id=$1",
          [f.A.binding],
        );

        const tail = (reply: unknown) =>
          asService("select public.ended_payment_comparison($1,$2::jsonb) r", [
            f.A.binding,
            reply === null ? null : JSON.stringify(reply),
          ]);

        const read = await tail(null);
        expect(read).toMatchObject({ outcome: "read", kind: "page" });

        const unmatched = paymentIntent();
        await expect(
          tail({
            ticket: read.ticket,
            account: read.account,
            payments: [paymentOf(unmatched, { invoice_reference: null })],
            has_more: false,
            listed_at: Date.now() / 1000,
          }),
        ).resolves.toMatchObject({ outcome: "recorded" });

        const opened = readRow(
          (await casesOf(f.A.tenant)).find(
            (c) => c.payment_object_id === unmatched,
          ),
        );

        expect(opened).toMatchObject({
          kind: "unmatched_payment",
          provenance: "reconciliation",
          donation_id: null,
        });

        const item = readRow(
          (await queue(f.admin)).find((i) => i.id === opened.id),
        );

        expect(item).toMatchObject({
          state: "unmatched_payment",
          provenance: "reconciliation",
        });
        expect(item).not.toHaveProperty("evidenceStatus");
        expect(item).not.toHaveProperty("collectedAmount");
        await expect(
          destinations(f.admin, opened.id, null, [f.A.fund]),
        ).resolves.toMatchObject({ ok: false, code: "P0002" });

        const before = await ledgerOf(f.A.tenant);

        await expect(
          resolve(f.admin, readRowId(opened), "adopt", undefined, [
            { fund_id: f.A.fund, amount: 10_300 },
          ]),
        ).resolves.toMatchObject({
          ok: false,
          code: "55000",
          message: "Binding unavailable",
        });
        await expect(ledgerOf(f.A.tenant)).resolves.toEqual(before);
      }));

    it("offers no snapshot adoption of an unmatched payment while a payment operation on the account may own it, and the command refuses it until that operation names another payment", () =>
      inTx(db, async () => {
        const f = await postedFixture();
        const accountRow = await accountRowOf(f.A.tenant);
        const intake = await giftIntake(db, f.A);

        const op = readRowId(
          (await enqueue(db, f.A, intake.donationId)).rows[0],
        );

        const lost = paymentIntent();

        await comparePayments(accountRow, {
          payments: [paymentOf(lost, { invoice_reference: null })],
          complete: true,
          next_cursor: null,
          listed_at: Date.now() / 1000,
        });

        const opened = readRow(
          (await casesOf(f.A.tenant)).find((c) => c.payment_object_id === lost),
        );

        expect(opened).toMatchObject({
          kind: "unmatched_payment",
          provenance: "reconciliation",
          donation_id: null,
        });

        const offered = async () =>
          readRow((await queue(f.admin)).find((i) => i.id === opened.id));

        const adopt = () =>
          resolve(
            f.admin,
            readRowId(opened),
            "adopt",
            "Provider listing shows the collection",
            [{ fund_id: f.A.fund, amount: 10_300 }],
          );

        await expect(offered()).resolves.not.toHaveProperty("evidenceStatus");

        const sent = await claim(db, op, 900);
        await report(db, op, Number(sent.attempt), {
          result: "unknown",
          retry_delay_seconds: 30,
          error_code: "stripe_timeout",
        });
        expect(
          (
            await guardUpdate(
              db,
              f.A.tenant,
              "UPDATE public.donation_saga_outbox SET status='parked' WHERE id=$1",
              [op],
            )
          ).ok,
        ).toBe(true);

        const parked = await offered();
        expect(parked).not.toHaveProperty("evidenceStatus");
        expect(parked).not.toHaveProperty("collectedAmount");
        expect(parked).not.toHaveProperty("decisionOperationId");
        expect((await queue(f.admin)).find((i) => i.id === op)).toMatchObject({
          kind: "operation",
          state: "parked",
        });
        await expect(
          destinations(f.admin, opened.id, null, [f.A.fund]),
        ).resolves.toMatchObject({ ok: false, code: "P0002" });

        const before = await ledgerOf(f.A.tenant);

        await expect(adopt()).resolves.toMatchObject({
          ok: false,
          code: "55000",
          message: "Resolve the open payment operation first",
          hint: "PARKED_OPERATION_OPEN",
        });
        await expect(ledgerOf(f.A.tenant)).resolves.toEqual(before);

        await recordReference(db, intake.donationId, paymentIntent());
        await expect(offered()).resolves.toMatchObject({
          evidenceStatus: "succeeded",
          collectedAmount: 10_300,
          requiresLines: true,
        });
        await expect(
          destinations(f.admin, opened.id, null, [f.A.fund]),
        ).resolves.toMatchObject({ ok: true });

        const holder = await giftIntake(db, f.A);
        await recordReference(db, holder.donationId, lost);
        await expect(offered()).resolves.not.toHaveProperty("evidenceStatus");
        await expect(
          destinations(f.admin, opened.id, null, [f.A.fund]),
        ).resolves.toMatchObject({ ok: false, code: "P0002" });

        const held = await ledgerOf(f.A.tenant);

        await expect(adopt()).resolves.toMatchObject({
          ok: false,
          code: "55000",
          message: "Collection already has an intake",
        });
        await expect(ledgerOf(f.A.tenant)).resolves.toEqual(held);
      }));

    it.each(["sending", "retry_wait", "dead_letter"])(
      "refuses to adopt an unmatched payment while an open payment operation is %s, and says why",
      (status) =>
        inTx(db, async () => {
          const f = await postedFixture();
          const accountRow = await accountRowOf(f.A.tenant);
          const intake = await giftIntake(db, f.A);
          const lost = paymentIntent();

          const op = readRowId(
            (await enqueue(db, f.A, intake.donationId)).rows[0],
          );

          const sent = await claim(db, op, 900);

          if (status === "retry_wait") {
            await report(db, op, Number(sent.attempt), {
              result: "unknown",
              retry_delay_seconds: 30,
              error_code: "stripe_timeout",
            });
          }

          if (status === "dead_letter") {
            await guardUpdate(
              db,
              f.A.tenant,
              "update public.donation_saga_outbox set status='dead_letter',lease_expires_at=null where id=$1",
              [op],
            );
          }

          await expect(
            db.query(
              "select status from public.donation_saga_outbox where id=$1",
              [op],
            ),
          ).resolves.toMatchObject({ rows: [{ status }] });

          await comparePayments(accountRow, {
            payments: [paymentOf(lost, { invoice_reference: null })],
            complete: true,
            next_cursor: null,
            listed_at: Date.now() / 1000,
          });

          const opened = readRow(
            (await casesOf(f.A.tenant)).find(
              (c) => c.payment_object_id === lost,
            ),
          );

          expect(
            readRow((await queue(f.admin)).find((i) => i.id === opened.id)),
          ).not.toHaveProperty("evidenceStatus");
          await expect(
            resolve(f.admin, readRowId(opened), "adopt", undefined, [
              { fund_id: f.A.fund, amount: 10_300 },
            ]),
          ).resolves.toMatchObject({
            ok: false,
            code: "55000",
            message: "Resolve the open payment operation first",
            hint: "PARKED_OPERATION_OPEN",
          });
        }),
    );

    it("offers no snapshot adoption of a payment with no intake until the provider listing shows that it has no invoice", () =>
      inTx(db, async () => {
        const f = await postedFixture();
        const accountRow = await accountRowOf(f.A.tenant);
        const [unstated, renewal] = [paymentIntent(), paymentIntent()];

        const list = (...payments: ReturnType<typeof paymentOf>[]) =>
          comparePayments(accountRow, {
            payments,
            complete: true,
            next_cursor: null,
            listed_at: Date.now() / 1000,
          });

        await list(paymentOf(unstated), paymentOf(renewal));
        const cases = await casesOf(f.A.tenant);

        const caseId = (pi: string) =>
          readRowId(cases.find((c) => c.payment_object_id === pi));

        const offered = async (pi: string) =>
          readRow((await queue(f.admin)).find((i) => i.id === caseId(pi)));

        const adopt = (pi: string) =>
          resolve(
            f.admin,
            caseId(pi),
            "adopt",
            "Provider listing shows the collection",
            [{ fund_id: f.A.fund, amount: 10_300 }],
          );

        const before = await ledgerOf(f.A.tenant);

        const refused = async (pi: string, message: string, hint: string) => {
          await expect(offered(pi)).resolves.not.toHaveProperty(
            "evidenceStatus",
          );
          await expect(
            destinations(f.admin, caseId(pi), null, [f.A.fund]),
          ).resolves.toMatchObject({ ok: false, code: "P0002" });
          await expect(adopt(pi)).resolves.toMatchObject({
            ok: false,
            code: "55000",
            message,
            hint,
          });
          await expect(ledgerOf(f.A.tenant)).resolves.toEqual(before);
        };

        const unknown =
          "The provider listing has not shown whether this payment has an invoice";

        await refused(unstated, unknown, "PARKED_INVOICE_UNKNOWN");
        await refused(renewal, unknown, "PARKED_INVOICE_UNKNOWN");

        await list(
          paymentOf(unstated, { invoice_reference: null }),
          paymentOf(renewal, { invoice_reference: null }),
        );
        await list(paymentOf(renewal, { invoice_reference: "in_Renewal1" }));
        await list(paymentOf(renewal, { invoice_reference: null }));
        await refused(
          renewal,
          "This payment belongs to an invoice",
          "PARKED_PAYMENT_AWAITS_INVOICE",
        );

        await expect(offered(unstated)).resolves.toMatchObject({
          evidenceStatus: "succeeded",
          collectedAmount: 10_300,
          requiresLines: true,
        });
        await expect(
          destinations(f.admin, caseId(unstated), null, [f.A.fund]),
        ).resolves.toMatchObject({
          ok: true,
          rows: [{ r: [f.A.fund] }],
        });
        await expect(adopt(unstated)).resolves.toMatchObject({ ok: true });
      }));

    it("offers no snapshot adoption of an intake's payment while the intake's own payment operation is still being sent", () =>
      inTx(db, async () => {
        const f = await postedFixture();
        const accountRow = await accountRowOf(f.A.tenant);
        const intake = await giftIntake(db, f.A);
        const pi = paymentIntent();
        await enqueue(db, f.A, intake.donationId);
        await recordReference(db, intake.donationId, pi);

        await comparePayments(accountRow, {
          payments: [paymentOf(pi, { paid_at: now() - 7200 })],
          complete: true,
          next_cursor: null,
          listed_at: Date.now() / 1000,
        });

        const [opened] = await casesOf(f.A.tenant);
        expect(opened).toMatchObject({
          kind: "effect_missing_in_core",
          donation_id: intake.donationId,
        });

        const item = (await queue(f.admin)).find((i) => i.id === opened?.id);
        expect(readRow(item)).not.toHaveProperty("evidenceStatus");
        await expect(
          resolve(f.admin, readRowId(opened), "adopt", undefined, [
            { fund_id: f.A.fund, amount: 10_300 },
          ]),
        ).resolves.toMatchObject({
          ok: false,
          code: "55000",
          message: "Resolve the open payment operation first",
          hint: "PARKED_OPERATION_OPEN",
        });
      }));

    it("opens a structured contradiction case for a late cancel, keeps the paid gift, and resolves it through parked work", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const foreign = await staff(db, B, "admin");

        const intake = await giftIntake(db, A, {
          lines: [{ amount: 10_000, fund: A.fund }],
        });

        const { pi } = await pay(db, intake);
        const gift = await giftOf(db, intake.donationId);
        const before = await ledgerOf(A.tenant);

        const cancel = await storeEvent(db, A, {
          type: "payment_intent.canceled",
          pi,
          amount: 10_000,
        });

        const applied = await work(db, cancel.id);

        expect(applied).toMatchObject({
          outcome: "contradiction",
          reason: "cancel_after_success",
        });

        const cases = await casesOf(A.tenant);
        expect(cases).toEqual([
          expect.objectContaining({
            kind: "payment_contradiction",
            provenance: "event",
            event_id: cancel.id,
            payment_object_id: pi,
            donation_id: intake.donationId,
            resolution: null,
          }),
        ]);

        const link = await db.query(
          "select metadata->>'case_id' case_id from public.mission_control_task_links where tenant_id=$1 and record_id=$2 and relationship='payment_contradiction'",
          [A.tenant, cancel.id],
        );

        expect(link.rows).toEqual([{ case_id: readRow(cases[0]).id }]);
        await expect(ledgerOf(A.tenant)).resolves.toBe(before);
        await expect(giftOf(db, intake.donationId)).resolves.toEqual(gift);

        const item = (await queue(admin)).find(
          (v) => v.id === readRow(cases[0]).id,
        );

        expect(item).toMatchObject({
          kind: "event_case",
          state: "payment_contradiction",
          provenance: "event",
        });
        expect(
          (await resolve(foreign, readRowId(cases[0]), "abandon")).code,
        ).toBe("P0002");
        expect((await resolve(admin, readRowId(cases[0]), "adopt")).code).toBe(
          "55000",
        );
        await expect(
          resolve(
            admin,
            readRowId(cases[0]),
            "abandon",
            "Late cancel after a paid gift",
          ),
        ).resolves.toMatchObject({
          ok: true,
          rows: [{ r: { outcome: "abandoned" } }],
        });
        expect((await casesOf(A.tenant))[0]).toMatchObject({
          resolution: "dismissed",
        });
        await expect(ledgerOf(A.tenant)).resolves.toBe(before);
        await expect(giftOf(db, intake.donationId)).resolves.toEqual(gift);
      }));

    const runPage =
      "SELECT public.run_local_giving_reconciliation($1::uuid) AS page";

    it("records each reconciliation run and reports open cases, aged reservations, exhausted reversal events and receipt parity", () =>
      inTx(db, async () => {
        const f = await postedFixture();
        const accountRow = await accountRowOf(f.A.tenant);
        const finance = await staff(db, f.A, "finance");
        const pendingIntake = await giftIntake(db, f.A);
        const missing = paymentIntent();
        await recordReference(db, pendingIntake.donationId, missing);
        await comparePayments(accountRow, {
          payments: [paymentOf(missing, { paid_at: now() - 7200 })],
          complete: true,
          next_cursor: null,
          listed_at: Date.now() / 1000,
        });

        const openCase = readRow((await casesOf(f.A.tenant))[0]);

        const exhausted = await storeEvent(db, f.A, {
          type: "charge.dispute.created",
          payload: (base) => ({
            ...base,
            data: {
              object: {
                object: "dispute",
                id: `dp_${randomUUID().replaceAll("-", "")}`,
                status: "needs_response",
                amount: 10_000,
                currency: "usd",
                livemode: false,
                payment_intent: f.pi,
              },
            },
          }),
        });

        await db.query(
          "update public.stripe_connect_events set processing_status='deferred',process_attempts=max_attempts where id=$1",
          [exhausted.id],
        );
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          `insert into public.gift_receipt_facts(tenant_id,posted_gift_id,legal_entity_id,donor_id,receipt_number,facts_version,
             fact_reason,donor_legal_name,donor_address,issuer_legal_name,issuer_country_code,issuer_tax_id,currency,gift_date,
             total_amount_cents,tax_deductible_amount_cents,lines_snapshot,issued_at)
           select tenant_id,posted_gift_id,legal_entity_id,donor_id,receipt_number,facts_version+1,'correction',donor_legal_name,
             donor_address,issuer_legal_name,issuer_country_code,issuer_tax_id,currency,gift_date,total_amount_cents+1,
             tax_deductible_amount_cents,lines_snapshot,issued_at
             from public.gift_receipt_facts where posted_gift_id=$1 order by facts_version desc limit 1`,
          [f.gift],
        );
        await db.query("SET LOCAL session_replication_role = origin");

        const runs = async () =>
          readRows(
            (
              await db.query(
                "select id,run_type,status,checked_counts,findings,finished_at is not null finished from public.giving_reconciliation_runs where tenant_id=$1 order by created_at",
                [f.A.tenant],
              )
            ).rows,
          );

        const page = await asCaller(db, finance, runPage, [null]);
        expect(page.ok, page.message).toBe(true);
        const result = runResult(page.rows[0]);

        expect(result.runId).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        );
        expect(result.status).toBe("failed");
        expect(result.invariants).toMatchObject({
          openCases: {
            count: 1,
            items: [{ caseId: openCase.id, kind: "effect_missing_in_core" }],
          },
          exhaustedEvents: {
            count: 1,
            items: [{ eventId: exhausted.id }],
          },
          receiptParity: {
            count: 1,
            items: [{ postedGiftId: f.gift }],
          },
        });
        expect(readRow(result.invariants).agedReservations).toMatchObject({
          count: 0,
        });

        const recorded = await runs();
        expect(recorded).toEqual([
          expect.objectContaining({
            id: result.runId,
            run_type: "full",
            status: "failed",
            checked_counts: result.checkedCounts,
            finished: true,
          }),
        ]);

        const second = await asCaller(db, finance, runPage, [null]);
        expect(runResult(second.rows[0]).runId).not.toBe(result.runId);
        await expect(runs()).resolves.toHaveLength(2);
        expect(
          runResult((await asCaller(db, f.foreign, runPage, [null])).rows[0])
            .invariants,
        ).toMatchObject({ openCases: { count: 0 } });
      }));

    it("reports a held refund reservation parked for more than a day", () =>
      inTx(db, async () => {
        const f = await postedFixture();
        const finance = await staff(db, f.A, "finance");
        await db.query(
          "insert into private.staff_refund_activation(tenant_id) values($1)",
          [f.A.tenant],
        );
        await asCaller(
          db,
          f.admin,
          "select public.set_contribution_approval_policy($1,'{}','{}',$2,true) r",
          ["one_approver", "Finance policy"],
        );

        const asked = await asCaller(
          db,
          f.admin,
          "select public.request_gift_refund($1,$2,null,$3,$4,true) r",
          [f.gift, 7000, randomUUID(), "Reviewed refund"],
        );

        expect(asked.ok, asked.message).toBe(true);
        const op = readText(readCommand(asked.rows[0]).id);
        const sent = await claim(db, op, 900);
        await report(db, op, Number(sent.attempt), {
          result: "unknown",
          retry_delay_seconds: 30,
        });
        await makeDue(db, op);
        await windowEndsIn(db, op, -1);
        await claim(db, op, 900);
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          "update public.donation_saga_outbox set updated_at=now()-interval '2 days',created_at=now()-interval '2 days' where id=$1",
          [op],
        );
        await db.query("SET LOCAL session_replication_role = origin");

        const page = await asCaller(db, finance, runPage, [null]);
        expect(page.ok, page.message).toBe(true);
        expect(
          readRow(runResult(page.rows[0]).invariants).agedReservations,
        ).toMatchObject({
          count: 1,
          items: [{ operationId: op }],
        });
      }));
  },
);

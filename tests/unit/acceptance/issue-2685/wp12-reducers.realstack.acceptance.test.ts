import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import type { RecurringSession } from "../../../../packages/api/src/admin/recurring/service";
import {
  adoptInvoiceCase,
  staffCancelArgs,
  staffCommitmentsArgs,
} from "../../../../packages/api/src/admin/recurring/service";
import {
  claimArgs,
  reportArgs,
} from "../../../../packages/api/src/donate/recurring-operations/run";
import {
  invoiceApplyArgs,
  subscriptionApplyArgs,
} from "../../../../packages/api/src/stripe/payment-event-types";
import {
  isObjectValue,
  isText,
} from "../../../../packages/api/src/shared/json-coerce";
import { migrationBody } from "../issue-2674/harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
  endClean,
  existingDonor,
  feeFund,
  giftOf,
  holdsOf,
  identityRows,
  inTx,
  outcomeOf,
  person,
  removeTwoTenants,
  requiredFixture,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  work,
} from "../issue-2681/wp8a-rest1-harness";
import { blockedBy, pidOf } from "../issue-2681/wp8a-rest2a-harness";
import type {
  Attempt,
  Outcome,
  Side,
  Staff,
} from "../issue-2681/wp8a-rest1-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const T0 = 1_800_000_000;
const MONTH = 30 * 86_400;

const sid = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`;

type Line = { id: string; si: string; fund: string; amount: number };

type Commitment = {
  side: Side;
  group: string;
  cohort: string;
  leg: string;
  sub: string;
  customer: string;
  lines: Line[];
  occurrence: string;
};

type InvoiceEventOutcome = Outcome & { event: string };

type InvoiceOptions = {
  id?: string;
  reason?: string;
  cycle?: number;
  due?: number;
  paid?: number;
  lines?: { si: string; amount: number }[];
  created?: number;
  sub?: string;
};

type Contact = {
  email?: string;
  first?: string | null;
  last?: string | null;
  address?: Record<string, string>;
  actor?: string | null;
  actorEmail?: string | null;
  confirmed?: boolean;
};

function lineAt(c: Commitment, index: number) {
  return requiredFixture(c.lines[index]);
}

describe.skipIf(!ADMIN_URL)(
  "AL-2685 WP12: invoice and subscription reducers and staff adoption (real stack, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in WP12 reducer test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await endClean(db);
    });

    async function asService(sql: string, params: unknown[] = []) {
      await role(db, null);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");
      const r = await attempt(db, sql, params);
      await role(db, null);

      return r;
    }

    async function rows(sql: string, params: unknown[] = []) {
      await role(db, null);

      return readRows((await db.query(sql, params)).rows);
    }

    async function closeFundBeforeGuard(fund: string) {
      await role(db, null);
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(
        "UPDATE public.funds SET is_active = false WHERE id = $1",
        [fund],
      );
      await db.query("SET LOCAL session_replication_role = origin");
    }

    async function secondFund(side: Side) {
      const [fund] = await rows(
        `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility)
           VALUES ($1, $2, 'WP12 second fund', 'direct_link_only') RETURNING id`,
        [side.tenant, side.entity],
      );

      return readRowId(fund);
    }

    async function commitment(
      side: Side,
      options: {
        status?: string;
        amounts?: number[];
        fee?: number;
        contact?: Contact;
      } = {},
    ): Promise<Commitment> {
      const gifts = options.amounts ?? [4000, 3000];
      const feeAmount = options.fee ?? 0;
      const coverFees = Boolean(feeAmount);
      const amounts = coverFees ? [...gifts, feeAmount] : gifts;
      const contact = options.contact ?? {};
      const group = randomUUID();
      const cohort = randomUUID();
      const leg = randomUUID();
      const sub = sid("sub");
      const customer = sid("cus");
      const funds = [side.fund, await secondFund(side)];

      await rows(
        `INSERT INTO public.recurring_groups
           (id, tenant_id, legal_entity_id, binding_id, provider_account_id, livemode, currency, cadence,
            cover_fees, pm_class, is_anonymous, surface, key_digest, req_digest, needs_proof, commitment_status, commitment_revision)
         VALUES ($1, $2, $3, $4, $5, false, 'usd', 'monthly', $9, 'card', false, 'donor_account',
                 $6, $7, false, $8, 1)`,
        [
          group,
          side.tenant,
          side.entity,
          side.binding,
          side.account,
          randomUUID(),
          randomUUID(),
          options.status ?? "pending",
          coverFees,
        ],
      );
      await rows(
        `INSERT INTO public.recurring_intake_contacts
           (group_id, tenant_id, email, first_name, last_name, actor_user_id, actor_email, email_confirmed, address)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          group,
          side.tenant,
          contact.email ?? `giver-${randomUUID()}@example.test`,
          contact.first === undefined ? "Grace" : contact.first,
          contact.last === undefined ? "Hopper" : contact.last,
          contact.actor ?? null,
          contact.actorEmail ?? null,
          contact.confirmed ?? false,
          contact.address ?? null,
        ],
      );

      const lines: Line[] = [];

      for (const [i, amount] of amounts.entries()) {
        const id = randomUUID();
        const fee = i === gifts.length;

        const fund = fee
          ? await feeFund(db, side)
          : requiredFixture(funds[i % funds.length]);

        await rows(
          `INSERT INTO public.recurring_lines
             (id, tenant_id, group_id, legal_entity_id, line_num, fund_id, is_fee_cover, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'active')`,
          [id, side.tenant, group, side.entity, i + 1, fund, fee],
        );
        await rows(
          `INSERT INTO public.recurring_line_terms
             (tenant_id, group_id, line_id, term_rev, version_num, fund_id, is_fee_cover, amount_cents,
              effective_date, by_kind, created_at)
           VALUES ($1, $2, $3, 1, 1, $4, $6, $5, '2026-12-01', 'intake', '2026-12-01T00:00:00Z')`,
          [side.tenant, group, id, fund, amount, fee],
        );
        lines.push({ id, si: sid("si"), fund, amount });
      }

      await rows(
        `INSERT INTO public.recurring_cohorts
           (id, tenant_id, group_id, binding_id, provider_account_id, livemode, customer_id, ctrl_state, cohort_rev)
         VALUES ($1, $2, $3, $4, $5, false, $6, 'managed', 1)`,
        [cohort, side.tenant, group, side.binding, side.account, customer],
      );

      const [epochRow] = await rows(
        `INSERT INTO public.recurring_schedule_epochs
             (tenant_id, cohort_id, epoch_num, cadence, giving_tz, anchor_date, anchor_day, effective_date)
           VALUES ($1, $2, 1, 'monthly', 'UTC', '2027-01-15', 15, '2027-01-15') RETURNING id`,
        [side.tenant, cohort],
      );

      const epoch = readRowId(epochRow);

      await rows(
        `INSERT INTO public.recurring_execution_legs
           (id, tenant_id, cohort_id, leg_index, binding_epoch, provider_account_id, livemode, sub_id,
            p_status, is_current)
         VALUES ($1, $2, $3, 1, 1, $4, false, $5, 'incomplete', true)`,
        [leg, side.tenant, cohort, side.account, sub],
      );

      for (const line of lines) {
        await rows(
          `INSERT INTO public.recurring_item_bindings
             (tenant_id, leg_id, line_id, item_id, active_cents, is_current)
           VALUES ($1, $2, $3, $4, $5, true)`,
          [side.tenant, leg, line.id, line.si, line.amount],
        );
      }

      const [occurrenceRow] = await rows(
        `INSERT INTO public.recurring_occurrences
             (tenant_id, cohort_id, leg_id, epoch_id, term_rev, occ_num, scheduled_date, expected_cents, status)
           VALUES ($1, $2, $3, $4, 1, 1, '2027-01-15', $5, 'scheduled') RETURNING id`,
        [side.tenant, cohort, leg, epoch, amounts.reduce((a, b) => a + b, 0)],
      );

      const occurrence = readRowId(occurrenceRow);

      return {
        side,
        group,
        cohort,
        leg,
        sub,
        customer,
        lines,
        occurrence,
      };
    }

    async function addRevision(
      c: Commitment,
      line: Line,
      amount: number,
      at: number,
      effective: string,
    ) {
      await rows(
        `INSERT INTO public.recurring_line_terms
           (tenant_id, group_id, line_id, term_rev, version_num, fund_id, is_fee_cover, amount_cents,
            effective_date, by_kind, created_at)
         SELECT $1, $2, $3, 2, 2, $4, is_fee_cover, $5, $6::date, 'donor', to_timestamp($7)
           FROM public.recurring_lines WHERE tenant_id = $1 AND group_id = $2 AND id = $3`,
        [c.side.tenant, c.group, line.id, line.fund, amount, effective, at],
      );
    }

    function invoiceObject(c: Commitment, o: InvoiceOptions = {}) {
      const cycle = o.cycle ?? 0;
      const start = T0 + cycle * MONTH;

      const lines =
        o.lines ?? c.lines.map((l) => ({ si: l.si, amount: l.amount }));

      const due = o.due ?? lines.reduce((a, l) => a + l.amount, 0);

      return {
        id: o.id ?? sid("in"),
        object: "invoice",
        amount_due: due,
        amount_paid: o.paid ?? 0,
        currency: "usd",
        livemode: false,
        customer: c.customer,
        created: o.created ?? start,
        billing_reason:
          o.reason ??
          (cycle === 0 ? "subscription_create" : "subscription_cycle"),
        parent: {
          type: "subscription_details",
          subscription_details: { subscription: o.sub ?? c.sub },
        },
        lines: {
          object: "list",
          has_more: false,
          data: lines.map((l) => ({
            id: sid("il"),
            object: "line_item",
            amount: l.amount,
            currency: "usd",
            period: { start, end: start + MONTH },
            parent: {
              type: "subscription_item_details",
              subscription_item_details: { subscription_item: l.si },
            },
          })),
        },
      };
    }

    async function deliver(
      side: Side,
      type: string,
      object: JsonObject,
      created?: number,
    ) {
      return await storeEvent(db, side, {
        type,
        created,
        payload: (e) => ({ ...e, data: { object } }),
      });
    }

    function paymentsOf(invoice: string, pi: string) {
      return {
        id: invoice,
        object: "invoice",
        payments: {
          object: "list",
          data: [
            {
              id: sid("inpay"),
              object: "invoice_payment",
              status: "paid",
              payment: { type: "payment_intent", payment_intent: pi },
            },
          ],
        },
      };
    }

    async function tryInvoice(
      side: Side,
      type: string,
      object: JsonObject,
      payments: Parameters<typeof invoiceApplyArgs>[2] = null,
      created?: number,
    ): Promise<Attempt & { event: string }> {
      const stored = await deliver(side, type, object, created);
      const claimed = await claimEvent(db, stored.id);

      const args = invoiceApplyArgs(
        stored.id,
        readInteger(claimed.attempt),
        payments,
      );

      const r = await asService(
        "SELECT public.apply_invoice(p_event => $1::uuid, p_attempt => $2::integer, p_payments => $3::jsonb) AS r",
        [
          args.p_event,
          args.p_attempt,
          args.p_payments === null ? null : JSON.stringify(args.p_payments),
        ],
      );

      return { ...r, event: stored.id };
    }

    async function invoiceEvent(
      side: Side,
      type: string,
      object: JsonObject,
      payments: Parameters<typeof invoiceApplyArgs>[2] = null,
      created?: number,
    ): Promise<InvoiceEventOutcome> {
      const r = await tryInvoice(side, type, object, payments, created);

      return { ...outcomeOf(r), event: r.event };
    }

    async function paid(
      c: Commitment,
      o: InvoiceOptions = {},
      eventAt?: number,
    ): Promise<InvoiceEventOutcome & { invoice: string; pi: string }> {
      const object = invoiceObject(c, o);
      const pi = sid("pi");

      return {
        ...(await invoiceEvent(
          c.side,
          "invoice.paid",
          { ...object, amount_paid: o.paid ?? object.amount_due },
          paymentsOf(object.id, pi),
          eventAt,
        )),
        invoice: object.id,
        pi,
      };
    }

    async function subscriptionEvent(
      c: Commitment,
      status: string,
      options: {
        type?: string;
        reason?: string | null;
        created?: number;
        cycle?: number | null;
      } = {},
    ) {
      const start = T0 + (options.cycle ?? 0) * MONTH;

      const stored = await deliver(
        c.side,
        options.type ?? "customer.subscription.updated",
        {
          id: c.sub,
          object: "subscription",
          status,
          customer: c.customer,
          livemode: false,
          items: {
            object: "list",
            data: c.lines.map((l) => ({
              id: l.si,
              object: "subscription_item",
              current_period_start: options.cycle === null ? undefined : start,
              current_period_end:
                options.cycle === null ? undefined : start + MONTH,
            })),
          },
          cancellation_details: { reason: options.reason ?? null },
        },
        options.created,
      );

      const claimed = await claimEvent(db, stored.id);

      const args = subscriptionApplyArgs(
        stored.id,
        readInteger(claimed.attempt),
      );

      return outcomeOf(
        await asService(
          "SELECT public.apply_subscription_state(p_event => $1::uuid, p_attempt => $2::integer) AS r",
          [args.p_event, args.p_attempt],
        ),
      );
    }

    async function groupOf(c: Commitment) {
      return (
        await rows(
          `SELECT commitment_status AS status, ended_reason, cancel_kind, donor_id, party_id, needs_proof, commitment_revision AS revision
             FROM public.recurring_groups WHERE id = $1`,
          [c.group],
        )
      )[0];
    }

    async function giftsOf(side: Side) {
      return await rows(
        `SELECT d.id, d.amount, d.status, d.is_recurring, d.intake_format, d.stripe_payment_intent_id AS pi,
                d.donor_id, s.id AS staged_gift_id, s.amount AS staged_amount, s.donor_match_status,
                s.review_reason,
                (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('fund', a.fund_id, 'amount', a.amount)
                                             ORDER BY a.line_number)
                   FROM public.staged_gift_allocations AS a WHERE a.staged_gift_id = s.id) AS allocations
           FROM public.donations AS d
           LEFT JOIN public.staged_gifts AS s ON s.donation_id = d.id
          WHERE d.tenant_id = $1
          ORDER BY d.amount, d.stripe_payment_intent_id`,
        [side.tenant],
      );
    }

    async function invoiceRow(side: Side, invoice: string) {
      return (
        await rows(
          `SELECT invoice_status AS status, due_cents, paid_cents, pi_id, donation_id, occurrence_id, term_rev
             FROM public.recurring_invoices WHERE tenant_id = $1 AND invoice_id = $2`,
          [side.tenant, invoice],
        )
      )[0];
    }

    async function casesOf(side: Side) {
      return await rows(
        `SELECT c.id, c.kind, c.expected_cents, c.paid_cents, c.res_outcome, c.adopted_id, i.invoice_id
           FROM public.recurring_invoice_cases AS c
           JOIN public.recurring_invoices AS i ON i.id = c.inv_row_id
          WHERE c.tenant_id = $1 ORDER BY i.period_start, c.kind`,
        [side.tenant],
      );
    }

    async function tasksOf(side: Side) {
      return await rows(
        `SELECT t.issue_type, t.description, l.record_type, l.record_id, l.relationship
           FROM public.mission_control_tasks AS t
           LEFT JOIN public.mission_control_task_links AS l ON l.task_id = t.id
          WHERE t.tenant_id = $1 ORDER BY t.created_at, t.id`,
        [side.tenant],
      );
    }

    async function opsOf(side: Side) {
      return await rows(
        `SELECT request_kind, idem_key, req_params, status
           FROM public.recurring_provider_ops WHERE tenant_id = $1 ORDER BY cohort_seq`,
        [side.tenant],
      );
    }

    async function acknowledgeDisable(op: string, invoice: string) {
      const claim = claimArgs(op);

      const claimed = outcomeOf(
        await asService("SELECT public.claim_recurring_op($1, $2) AS r", [
          claim.p_op,
          claim.p_lease,
        ]),
      );

      expect(claimed.outcome).toBe("claimed");

      const result = reportArgs(op, readInteger(claimed.attempt), {
        result: "succeeded",
        providerObjectId: invoice,
      });

      expect(
        outcomeOf(
          await asService(
            "SELECT public.record_recurring_op_result($1, $2, $3) AS r",
            [result.p_op, result.p_attempt, result.p_res],
          ),
        ).status,
      ).toBe("linked");

      const [opRow] = await rows(
        "SELECT floor(extract(epoch FROM updated_at))::integer AS acknowledged FROM public.recurring_provider_ops WHERE id = $1",
        [op],
      );

      return readInteger(readRow(opRow).acknowledged);
    }

    const allocations = (c: Commitment, amounts: number[]) =>
      amounts.map((amount, i) => ({ fund: lineAt(c, i).fund, amount }));

    async function enableAutoPosting(side: Side) {
      await rows("UPDATE public.legal_entities SET tax_id = $2 WHERE id = $1", [
        side.entity,
        "99-0011223",
      ]);
      const admin = await staff(db, side, "admin");
      outcomeOf(
        await asCaller(
          db,
          admin,
          "SELECT public.set_auto_posting_enabled($1, true, 'Enable auto-posting for WP12') AS r",
          [side.tenant],
        ),
      );
    }

    async function identityHolds(invoice: Outcome, donor: unknown) {
      await expect(
        giftOf(db, readText(invoice.donation_id)),
      ).resolves.toMatchObject({
        donor_id: donor,
        donor_match_status: "needs_review",
        review_reason: "held",
      });

      return await holdsOf(db, readText(invoice.staged_gift_id));
    }

    it("one invoice delivered twice, and two delivered out of order, yield exactly one gift each", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A);

        const first = await paid(c);
        expect(first.outcome).toBe("applied");
        expect(first.occurrence_id).toBe(c.occurrence);

        const replay = outcomeOf(
          await asService(
            "SELECT public.apply_invoice($1::uuid, 1, NULL::jsonb) AS r",
            [first.event],
          ),
        );

        expect(replay).toMatchObject({
          replayed: true,
          donation_id: first.donation_id,
        });

        const again = await invoiceEvent(
          A,
          "invoice.paid",
          { ...invoiceObject(c, { id: first.invoice }), amount_paid: 7000 },
          paymentsOf(first.invoice, first.pi),
        );

        expect(again.outcome).toBe("already_recorded");
        expect(again.donation_id).toBe(first.donation_id);

        const third = invoiceObject(c, { cycle: 2 });
        const second = invoiceObject(c, { cycle: 1 });
        const thirdPi = sid("pi");
        const secondPi = sid("pi");

        const late = await invoiceEvent(
          A,
          "invoice.paid",
          { ...third, amount_paid: 7000 },
          paymentsOf(third.id, thirdPi),
        );

        const early = await invoiceEvent(
          A,
          "invoice.paid",
          { ...second, amount_paid: 7000 },
          paymentsOf(second.id, secondPi),
        );

        const created = await invoiceEvent(A, "invoice.created", second);
        expect([late.outcome, early.outcome, created.outcome]).toEqual([
          "applied",
          "applied",
          "recorded",
        ]);
        await expect(invoiceRow(A, second.id)).resolves.toMatchObject({
          status: "paid",
          pi_id: secondPi,
        });

        const gifts = await giftsOf(A);
        expect(gifts).toHaveLength(3);

        const paymentIntents = gifts.map(({ pi }) => {
          if (!isText(pi)) {
            throw new TypeError(
              "Expected the gift to have a payment intent ID.",
            );
          }

          return pi;
        });

        expect(paymentIntents.sort()).toEqual(
          [first.pi, thirdPi, secondPi].sort(),
        );

        for (const g of gifts) {
          expect(g).toMatchObject({
            amount: "7000",
            status: "completed",
            is_recurring: true,
            intake_format: "line_based",
            staged_amount: "7000",
            allocations: allocations(c, [4000, 3000]),
          });

          const lines = await rows(
            `SELECT fund_id, amount::int AS amount, purpose_snapshot AS purpose
               FROM public.donation_intake_lines WHERE donation_id = $1 ORDER BY line_number`,
            [g.id],
          );

          expect(lines.map(({ amount }) => amount)).toEqual([4000, 3000]);
          expect(lines.map(({ purpose }) => purpose)).toMatchObject(
            lines.map(({ fund_id, amount }) => ({
              version: 1,
              identity: { fund_id },
              identity_as_of: "giving",
              coverage: { amount, currency: "usd" },
              donor_terms: { state: "not_captured" },
              monthly_signup_terms: {
                state: "found",
                term_rev: 1,
                identity: { fund_id },
                coverage: { amount, currency: "usd" },
              },
            })),
          );
        }

        await expect(
          rows(
            `SELECT status FROM public.recurring_occurrences WHERE leg_id = $1 ORDER BY occ_num`,
            [c.leg],
          ),
        ).resolves.toEqual([
          { status: "paid" },
          { status: "paid" },
          { status: "paid" },
        ]);
        expect(readRow(await groupOf(c)).status).toBe("active");
      }));

    it("queues exactly one disable for a failed renewal and records a payment while queued without alleging a provider retry", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });

        const firstFail = await invoiceEvent(
          A,
          "invoice.payment_failed",
          invoiceObject(c, { id: sid("in"), reason: "subscription_create" }),
        );

        expect(firstFail.disable_op_id).toBeUndefined();

        const renewal = invoiceObject(c, { cycle: 1 });
        const failed = await invoiceEvent(A, "invoice.payment_failed", renewal);

        const failedAgain = await invoiceEvent(
          A,
          "invoice.payment_failed",
          renewal,
        );

        expect(failed.disable_op_id).toEqual(expect.any(String));
        expect(failedAgain.disable_op_id).toBe(failed.disable_op_id);
        await expect(opsOf(A)).resolves.toEqual([
          {
            request_kind: "disable_invoice_auto_advance",
            idem_key: `inv:${A.account}:false:${renewal.id}:disable_auto_advance`,
            req_params: { invoice_id: renewal.id },
            status: "queued",
          },
        ]);
        await expect(invoiceRow(A, renewal.id)).resolves.toMatchObject({
          status: "payment_failed",
        });
        expect(
          (
            await rows(
              "SELECT status FROM public.recurring_occurrences WHERE id = $1",
              [failed.occurrence_id],
            )
          )[0],
        ).toEqual({ status: "failed" });

        const collected = await paid(c, { cycle: 1, id: renewal.id });

        expect(collected.outcome).toBe("applied");
        await expect(giftsOf(A)).resolves.toHaveLength(1);
        expect(collected.case_id).toBeUndefined();
        await expect(casesOf(A)).resolves.toEqual([]);
        await expect(tasksOf(A)).resolves.toEqual([]);
      }));

    it("records a payment made before acknowledgement without a retry alert even when delivered afterwards", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });
        const renewal = invoiceObject(c, { cycle: 1 });
        const failed = await invoiceEvent(A, "invoice.payment_failed", renewal);

        const acknowledged = await acknowledgeDisable(
          readText(failed.disable_op_id),
          renewal.id,
        );

        const collected = await invoiceEvent(
          A,
          "invoice.paid",
          {
            ...renewal,
            amount_paid: 7000,
            status_transitions: { paid_at: acknowledged - 1 },
          },
          paymentsOf(renewal.id, sid("pi")),
          acknowledged + 1,
        );

        expect(collected.outcome).toBe("applied");
        await expect(giftsOf(A)).resolves.toHaveLength(1);
        await expect(casesOf(A)).resolves.toEqual([]);
        await expect(tasksOf(A)).resolves.toEqual([]);
      }));

    it("a payment after confirmed disable yields one gift and one task naming the retry setting", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });
        const renewal = invoiceObject(c, { cycle: 1 });
        const failed = await invoiceEvent(A, "invoice.payment_failed", renewal);

        const acknowledged = await acknowledgeDisable(
          readText(failed.disable_op_id),
          renewal.id,
        );

        const retried = await invoiceEvent(
          A,
          "invoice.paid",
          {
            ...renewal,
            amount_paid: 7000,
            status_transitions: { paid_at: acknowledged + 1 },
          },
          paymentsOf(renewal.id, sid("pi")),
          acknowledged + 2,
        );

        expect(retried.outcome).toBe("applied");
        expect(retried.case_id).toEqual(expect.any(String));
        await expect(giftsOf(A)).resolves.toHaveLength(1);
        await expect(casesOf(A)).resolves.toMatchObject([
          { kind: "retry_fired_anyway", invoice_id: renewal.id },
        ]);
        const tasks = await tasksOf(A);
        expect(tasks).toHaveLength(1);
        expect(tasks[0]).toMatchObject({
          issue_type: "recurring_retry_fired",
          record_type: "recurring_invoice_case",
          record_id: retried.case_id,
        });
        expect(readRow(tasks[0]).description).toContain("Smart Retries");
        await expect(opsOf(A)).resolves.toHaveLength(1);
        await expect(
          rows(
            "SELECT id FROM public.donation_saga_outbox WHERE tenant_id = $1 AND donation_id = $2 AND request_kind = 'refund'",
            [A.tenant, retried.donation_id],
          ),
        ).resolves.toEqual([]);

        const resolvedCases = await rows(
          `SELECT resolved_at IS NOT NULL AS resolved, res_outcome, res_reason
               FROM public.recurring_invoice_cases WHERE tenant_id = $1`,
          [A.tenant],
        );

        const reason: unknown = expect.stringContaining(
          "recorded automatically",
        );

        expect(resolvedCases).toEqual([
          {
            resolved: true,
            res_outcome: "dismissed",
            res_reason: reason,
          },
        ]);

        await expect(
          subscriptionEvent(c, "unpaid", { created: acknowledged + 3 }),
        ).resolves.toMatchObject({
          status: "cancelled",
        });
        await expect(
          attempt(
            db,
            "UPDATE public.tenants SET status = 'closed' WHERE id = $1",
            [A.tenant],
          ),
        ).resolves.toMatchObject({
          code: "40001",
          message: "tenant_has_active_obligations",
        });
        await expect(
          subscriptionEvent(c, "canceled", { created: acknowledged + 4 }),
        ).resolves.toMatchObject({
          status: "cancelled",
        });
        await expect(
          attempt(
            db,
            "UPDATE public.tenants SET status = 'closed' WHERE id = $1",
            [A.tenant],
          ),
        ).resolves.toMatchObject({ ok: true });
      }));

    it.each([
      { evidence: "an earlier payment", cycle: 2, offset: -1 },
      { evidence: "an older period paid later", cycle: 1, offset: 1 },
      {
        evidence: "an unordered payment in the same second",
        cycle: 2,
        offset: 0,
      },
    ])(
      "records $evidence without clearing newer past due evidence",
      ({ cycle, offset }) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const c = await commitment(A, { status: "active" });
          const at = T0 + 2 * MONTH + 3600;
          await subscriptionEvent(c, "past_due", { created: at, cycle: 2 });
          const before = await groupOf(c);
          const result = await paid(c, { cycle }, at + offset);

          expect(result.outcome).toBe("applied");
          await expect(giftsOf(A)).resolves.toMatchObject([
            { pi: result.pi, amount: "7000" },
          ]);
          await expect(groupOf(c)).resolves.toMatchObject({
            status: "past_due",
            revision: readRow(before).revision,
          });

          await paid(c, { cycle: 3 }, at + MONTH);
          expect(readRow(await groupOf(c)).status).toBe("active");
        }),
    );

    it("a delayed past due report cannot undo a later payment of that period", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });
        const at = T0 + MONTH + 3600;
        await paid(c, { cycle: 1 }, at + 1);
        await subscriptionEvent(c, "past_due", { created: at, cycle: 1 });
        expect(readRow(await groupOf(c)).status).toBe("active");
        await subscriptionEvent(c, "past_due", {
          created: at + MONTH,
          cycle: 2,
        });
        expect(readRow(await groupOf(c)).status).toBe("past_due");
      }));

    it.each(["unknown", "expired"])(
      "collecting an old invoice cannot clear an undated past due report when the previous billing period is %s",
      (period) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const c = await commitment(A, { status: "active" });
          const at = T0 + 2 * MONTH;

          if (period === "expired") {
            await subscriptionEvent(c, "active", {
              created: at - MONTH,
              cycle: 1,
            });
          }

          await subscriptionEvent(c, "past_due", { created: at, cycle: null });
          await paid(c, { cycle: 1 }, at + 2);
          expect(readRow(await groupOf(c)).status).toBe("past_due");
          await expect(giftsOf(A)).resolves.toHaveLength(1);
        }),
    );

    it.each(["first", "last"])(
      "keeps a newer failed renewal outstanding when the subscription report naming an older period arrives %s",
      (order) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const c = await commitment(A, { status: "active" });
          const at = T0 + 2 * MONTH - 1;
          const missed = invoiceObject(c, { cycle: 2 });

          const report = () =>
            subscriptionEvent(c, "past_due", { created: at, cycle: 1 });

          if (order === "first") {
            await report();
          }

          await invoiceEvent(A, "invoice.payment_failed", missed, null, at + 1);
          await paid(c, { cycle: 1 }, at + 2);

          if (order === "last") {
            await report();
          }

          expect(readRow(await groupOf(c)).status).toBe("past_due");
          expect((await invoiceRow(A, missed.id))?.status).toBe(
            "payment_failed",
          );
          await paid(c, { cycle: 2, id: missed.id }, at + 3);
          expect(readRow(await groupOf(c)).status).toBe("active");
          await expect(giftsOf(A)).resolves.toHaveLength(2);
        }),
    );

    it.each([
      ["active", "past_due"],
      ["past_due", "active"],
    ] as const)(
      "holds an unordered %s to %s conflict for staff without changing either stored status",
      (first, second) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const c = await commitment(A, { status: "active" });
          await subscriptionEvent(c, first, { created: T0 });
          const before = await groupOf(c);
          const conflict = await subscriptionEvent(c, second, { created: T0 });
          expect(conflict).toMatchObject({
            outcome: "reconciliation",
            status: first,
            p_status: first,
          });
          await expect(groupOf(c)).resolves.toEqual(before);
          await expect(
            rows(
              "SELECT p_status FROM public.recurring_execution_legs WHERE id = $1",
              [c.leg],
            ),
          ).resolves.toEqual([{ p_status: first }]);
          expect(
            outcomeOf(
              await asService(
                "SELECT public.apply_subscription_state($1, $2) AS r",
                [conflict.event_id, conflict.attempt],
              ),
            ),
          ).toMatchObject({ replayed: true, outcome: "reconciliation" });
          const conflictTasks = await tasksOf(A);
          const description: unknown = expect.stringContaining(c.sub);
          expect(conflictTasks).toMatchObject([
            {
              issue_type: "recurring_subscription_conflict",
              record_type: "recurring_group",
              record_id: c.group,
              description,
            },
          ]);
          await expect(casesOf(A)).resolves.toEqual([]);
          await expect(giftsOf(A)).resolves.toEqual([]);
          await expect(
            subscriptionEvent(c, second, { created: T0 + 1 }),
          ).resolves.toMatchObject({
            outcome: "applied",
            status: second,
            p_status: second,
          });
        }),
    );

    it("accepts a same-second cancellation and never replaces that terminal evidence with a live snapshot", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });
        await subscriptionEvent(c, "active", { created: T0 });
        await expect(
          subscriptionEvent(c, "canceled", {
            type: "customer.subscription.deleted",
            created: T0,
          }),
        ).resolves.toMatchObject({ status: "cancelled", p_status: "canceled" });
        await expect(
          subscriptionEvent(c, "past_due", { created: T0 }),
        ).resolves.toMatchObject({
          status: "cancelled",
          p_status: "canceled",
        });
        await expect(tasksOf(A)).resolves.toEqual([]);
      }));

    it("a paid renewal delivered after the cancellation it preceded yields one gift and the commitment stays cancelled; an unpaid invoice for a cancelled commitment creates no gift", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });
        const renewal = invoiceObject(c, { cycle: 1 });

        const ended = await subscriptionEvent(c, "canceled", {
          type: "customer.subscription.deleted",
          reason: "cancellation_requested",
        });

        expect(ended).toMatchObject({
          outcome: "applied",
          status: "cancelled",
        });

        const late = await invoiceEvent(
          A,
          "invoice.paid",
          { ...renewal, amount_paid: 7000 },
          paymentsOf(renewal.id, sid("pi")),
        );

        expect(late.outcome).toBe("applied");

        const unpaid = invoiceObject(c, { cycle: 2 });
        await invoiceEvent(A, "invoice.finalized", unpaid);
        await invoiceEvent(A, "invoice.payment_failed", unpaid);
        await invoiceEvent(A, "invoice.voided", unpaid);

        await expect(giftsOf(A)).resolves.toHaveLength(1);
        await expect(groupOf(c)).resolves.toMatchObject({
          status: "cancelled",
          ended_reason: "provider_cancelled",
          cancel_kind: "provider",
        });
      }));

    it("an invoice raised before an amount change, or while its renewal is a draft, keeps its original amount and the earlier revision's lines; the next renewal uses the new revision", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });
        const raised = T0 + MONTH;
        await addRevision(c, lineAt(c, 0), 5000, raised + 1800, "2027-02-14");

        const draft = invoiceObject(c, { cycle: 1 });
        await invoiceEvent(A, "invoice.created", draft);

        const applied = await invoiceEvent(
          A,
          "invoice.paid",
          { ...draft, amount_paid: 7000 },
          paymentsOf(draft.id, sid("pi")),
        );

        expect(applied.outcome).toBe("applied");
        await expect(invoiceRow(A, draft.id)).resolves.toMatchObject({
          term_rev: 1,
        });

        const next = await paid(c, {
          cycle: 2,
          lines: [
            { si: lineAt(c, 0).si, amount: 5000 },
            { si: lineAt(c, 1).si, amount: 3000 },
          ],
        });

        expect(next.outcome).toBe("applied");

        expect((await giftsOf(A)).map((g) => g.allocations)).toEqual([
          allocations(c, [4000, 3000]),
          allocations(c, [5000, 3000]),
        ]);
      }));

    it("a paginated renewal with an unchanged total but a different split opens one case and no gift", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { amounts: [1000, 1000] });

        const invoice = invoiceObject(c, {
          cycle: 1,
          paid: 2000,
          lines: [
            { si: lineAt(c, 0).si, amount: 600 },
            { si: lineAt(c, 1).si, amount: 1400 },
          ],
        });

        invoice.lines.has_more = true;
        invoice.lines.data.pop();
        const pi = sid("pi");

        const apply = () =>
          invoiceEvent(A, "invoice.paid", invoice, paymentsOf(invoice.id, pi));

        const held = await apply();
        expect(held.outcome).toBe("reconciliation");
        expect((await apply()).outcome).toBe("already_recorded");
        await expect(invoiceRow(A, invoice.id)).resolves.toMatchObject({
          status: "reconciliation_needed",
          paid_cents: "2000",
          donation_id: null,
          pi_id: pi,
        });
        await expect(casesOf(A)).resolves.toMatchObject([
          {
            id: held.case_id,
            kind: "amount_mismatch",
            expected_cents: "2000",
            paid_cents: "2000",
          },
        ]);
        await expect(tasksOf(A)).resolves.toMatchObject([
          { issue_type: "recurring_reconciliation", record_id: held.case_id },
        ]);
        await expect(giftsOf(A)).resolves.toEqual([]);
      }));

    it.each([
      "missing",
      "empty",
      "paginated",
      "unknownPagination",
      "missingItem",
      "malformedAmount",
      "wrongCurrency",
    ] as const)(
      "an invoice with %s line evidence needs reconciliation",
      (problem) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const c = await commitment(A, { amounts: [1234, 4567] });
          const invoice = invoiceObject(c, { cycle: 1, paid: 5801 });
          const { data } = invoice.lines;

          const lines = {
            missing: undefined,
            empty: { has_more: false, data: [] },
            paginated: { has_more: true, data },
            unknownPagination: { data },
            missingItem: { has_more: false, data: data.slice(0, 1) },
            malformedAmount: {
              has_more: false,
              data: [...data, { ...data[0], amount: null }],
            },
            wrongCurrency: {
              has_more: false,
              data: [{ ...data[0], currency: "eur" }, requiredFixture(data[1])],
            },
          }[problem];

          const result = await invoiceEvent(
            A,
            "invoice.paid",
            { ...invoice, lines },
            paymentsOf(invoice.id, sid("pi")),
          );

          expect(result.outcome).toBe("reconciliation");
          await expect(giftsOf(A)).resolves.toEqual([]);
        }),
    );

    it("a complete split uses item bindings even when the invoice lines are reversed", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { amounts: [1234, 4567] });

        const verified = await paid(c, {
          cycle: 1,
          lines: [...c.lines].reverse(),
        });

        expect(verified.outcome).toBe("applied");
        const recordedGifts = await giftsOf(A);
        expect(recordedGifts).toMatchObject([
          { allocations: allocations(c, [1234, 4567]) },
        ]);
      }));

    async function staffCommitments(admin: Staff) {
      const args = staffCommitmentsArgs(admin.tenant, {});

      const read = await asCaller(
        db,
        admin,
        "SELECT public.staff_recurring_commitments($1, $2, $3, $4) AS r",
        [args.p_tenant, args.p_donor, args.p_status, args.p_limit],
      );

      expect(read.ok, read.message).toBe(true);

      return read.rows[0]?.r;
    }

    function adoptSplit(
      admin: Staff,
      held: Outcome,
      lines: { line_id: string; amount_cents: number }[],
    ) {
      return asCaller(
        db,
        admin,
        "SELECT public.adopt_recurring_invoice_case($1, $2, $3, $4) AS r",
        [admin.tenant, held.case_id, JSON.stringify(lines), "Checked invoice"],
      );
    }

    it("keeps each paid invoice's bound fee cover through a change of terms, adoption and replay", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const c = await commitment(A, { amounts: [5000], fee: 180 });
        const ordinary = lineAt(c, 0);
        const fee = lineAt(c, 1);
        const draft = invoiceObject(c);
        await invoiceEvent(A, "invoice.created", draft);
        await addRevision(c, fee, 210, T0 + 1, "2027-01-16");
        await rows(
          "UPDATE public.recurring_item_bindings SET active_cents = 210 WHERE tenant_id = $1 AND line_id = $2",
          [A.tenant, fee.id],
        );

        const first = await paid(c, {
          id: draft.id,
          lines: [fee, { si: ordinary.si, amount: 4900 }],
        });

        const next = await paid(c, {
          cycle: 1,
          lines: [
            { si: ordinary.si, amount: 4870 },
            { si: fee.si, amount: 210 },
          ],
        });

        expect(first.outcome).toBe("reconciliation");
        expect(next.outcome).toBe("reconciliation");
        await expect(invoiceRow(A, first.invoice)).resolves.toMatchObject({
          paid_cents: "5080",
          term_rev: 1,
        });
        await expect(invoiceRow(A, next.invoice)).resolves.toMatchObject({
          paid_cents: "5080",
          term_rev: 2,
        });

        const split = [
          { line_id: ordinary.id, amount_cents: 4900 },
          { line_id: fee.id, amount_cents: 180 },
        ];

        const commitments = await staffCommitments(admin);

        const cases: unknown = expect.arrayContaining([
          expect.objectContaining({
            case_id: first.case_id,
            fee_cover: split[1],
          }),
          expect.objectContaining({
            case_id: next.case_id,
            fee_cover: { line_id: fee.id, amount_cents: 210 },
          }),
        ]);

        expect.soft(commitments).toMatchObject([
          {
            lines: [
              { is_fee_cover: false },
              { is_fee_cover: true, amount_cents: 210 },
            ],
            cases,
          },
        ]);
        const accepted = outcomeOf(await adoptSplit(admin, first, split));
        expect(accepted.outcome).toBe("adopted");

        const expected = [
          { fund_id: ordinary.fund, is_fee_cover: false, amount: "4900" },
          { fund_id: fee.fund, is_fee_cover: true, amount: "180" },
        ];

        await expect(
          rows(
            "SELECT fund_id, is_fee_cover, amount FROM public.donation_intake_lines WHERE tenant_id = $1 AND donation_id = $2 ORDER BY line_number",
            [A.tenant, accepted.donation_id],
          ),
        ).resolves.toEqual(expected);
        await expect(
          rows(
            "SELECT fund_id, is_fee_cover, amount FROM public.staged_gift_allocations WHERE tenant_id = $1 AND staged_gift_id = $2 ORDER BY line_number",
            [A.tenant, accepted.staged_gift_id],
          ),
        ).resolves.toEqual(expected);
        expect(
          outcomeOf(await adoptSplit(admin, first, [...split].reverse())),
        ).toMatchObject({
          ...accepted,
          outcome: "already_adopted",
        });
        expect(
          outcomeOf(
            await adoptSplit(admin, first, [
              { line_id: ordinary.id, amount_cents: 5080 },
            ]),
          ),
        ).toMatchObject({
          ...accepted,
          outcome: "allocation_conflict",
          recorded_lines: split,
        });
        await expect(giftsOf(A)).resolves.toHaveLength(1);
        await expect(adoptSplit(admin, next, split)).resolves.toMatchObject({
          ok: false,
          code: "22023",
        });
        expect(
          outcomeOf(
            await adoptSplit(admin, next, [
              { line_id: ordinary.id, amount_cents: 4870 },
              { line_id: fee.id, amount_cents: 210 },
            ]),
          ).outcome,
        ).toBe("adopted");
      }));

    it("refuses to shift or omit fee cover but allows a different ordinary split", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const c = await commitment(A, { amounts: [3000, 2000], fee: 180 });

        const held = await paid(c, {
          lines: [{ si: lineAt(c, 0).si, amount: 2900 }, ...c.lines.slice(1)],
        });

        const fee = { line_id: lineAt(c, 2).id, amount_cents: 180 };
        const ordinary = { line_id: lineAt(c, 1).id, amount_cents: 4900 };

        await expect(
          adoptSplit(admin, held, [
            { ...ordinary, amount_cents: 4901 },
            { ...fee, amount_cents: 179 },
          ]),
        ).resolves.toMatchObject({ ok: false, code: "22023" });
        await expect(
          adoptSplit(admin, held, [{ ...ordinary, amount_cents: 5080 }]),
        ).resolves.toMatchObject({ ok: false, code: "22023" });
        await expect(giftsOf(A)).resolves.toEqual([]);
        expect(
          outcomeOf(await adoptSplit(admin, held, [ordinary, fee])).outcome,
        ).toBe("adopted");
      }));

    it("applies a fully collected covered invoice and holds a partial payment even when its lines match the terms", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { amounts: [5000], fee: 180 });
        expect((await paid(c)).outcome).toBe("applied");

        const held = await paid(c, { cycle: 1, due: 5280, paid: 5180 });
        expect(held.outcome).toBe("reconciliation");
        await expect(giftsOf(A)).resolves.toHaveLength(1);

        const commitments = await staffCommitments(await staff(db, A, "admin"));
        expect(commitments).toMatchObject([
          { cases: [{ case_id: held.case_id, fee_cover: "unverified" }] },
        ]);
      }));

    describe("AL-3339 ISM-28: a covered renewal with more lines than its event lists", () => {
      const gifts = Array.from({ length: 11 }, (_, i) => 500 + i);
      const fee = 180;
      const total = gifts.reduce((a, b) => a + b, fee);

      type LineItems = ReturnType<typeof invoiceObject>["lines"]["data"];

      type LineList = { has_more?: boolean; data: LineItems } | undefined;

      async function cutShort(complete: (data: LineItems) => LineList) {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { amounts: gifts, fee });
        const invoice = invoiceObject(c, { paid: total });
        const all = invoice.lines.data;
        const pi = sid("pi");

        const outcome = await invoiceEvent(
          A,
          "invoice.paid",
          {
            ...invoice,
            lines: { ...invoice.lines, has_more: true, data: all.slice(0, 10) },
          },
          { ...paymentsOf(invoice.id, pi), lines: complete(all) },
        );

        return { A, c, outcome, pi };
      }

      it("applies one gift with its verified fee from the provider's complete line list", () =>
        inTx(db, async () => {
          const { A, c, outcome, pi } = await cutShort((data) => ({
            has_more: false,
            data,
          }));

          expect(outcome).toMatchObject({
            outcome: "applied",
            fee_cover: {
              line_id: requiredFixture(c.lines.at(-1)).id,
              amount_cents: fee,
            },
          });
          await expect(casesOf(A)).resolves.toEqual([]);
          const [gift] = await giftsOf(A);
          expect(gift).toMatchObject({ amount: String(total), pi });
          expect(gift?.allocations).toHaveLength(c.lines.length);
        }));

      it.each([
        ["still incomplete", (data: LineItems) => ({ has_more: true, data })],
        ["missing", () => undefined],
        [
          "short of a line",
          (data: LineItems) => ({ has_more: false, data: data.slice(1) }),
        ],
      ] as const)(
        "keeps the invoice in review when the provider's list is %s",
        (_problem, complete) =>
          inTx(db, async () => {
            const { A, outcome } = await cutShort(complete);

            expect(outcome.outcome).toBe("reconciliation");
            await expect(casesOf(A)).resolves.toMatchObject([
              { kind: "amount_mismatch", res_outcome: null },
            ]);
            await expect(giftsOf(A)).resolves.toEqual([]);
          }),
      );
    });

    it.each([
      "changed",
      "missing",
      "duplicate",
      "paginated",
      "wrong currency",
      "wrong item",
      "unbalanced",
      "no terms",
      "non-numeric",
      "prorated",
    ] as const)(
      "leaves a paid invoice with %s fee cover evidence in review",
      (problem) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const admin = await staff(db, A, "admin");
          const c = await commitment(A, { amounts: [5000], fee: 180 });
          const invoice = invoiceObject(c, { paid: 5080, due: 5080 });
          const ordinary = requiredFixture(invoice.lines.data[0]);
          const fee = requiredFixture(invoice.lines.data[1]);
          ordinary.amount = 4900;

          if (problem === "changed") {
            fee.amount = 181;
            ordinary.amount = 4899;
          } else if (problem === "missing") {
            invoice.lines.data.pop();
            ordinary.amount = 5080;
          } else if (problem === "duplicate") {
            invoice.lines.data.push({ ...fee, id: sid("il") });
            ordinary.amount = 4720;
          } else if (problem === "paginated") {
            invoice.lines.has_more = true;
          } else if (problem === "wrong currency") {
            fee.currency = "eur";
          } else if (problem === "wrong item") {
            fee.parent.subscription_item_details.subscription_item = sid("si");
          } else if (problem === "unbalanced") {
            ordinary.amount = 5000;
          } else if (problem === "non-numeric") {
            Object.assign(fee, { amount: "180" });
          } else if (problem === "prorated") {
            Object.assign(fee.parent.subscription_item_details, {
              proration: true,
            });
          } else {
            invoice.billing_reason = "manual";
          }

          const held = await invoiceEvent(
            A,
            "invoice.paid",
            invoice,
            paymentsOf(invoice.id, sid("pi")),
          );

          expect(held.outcome).toBe("reconciliation");
          expect
            .soft(await staffCommitments(admin))
            .toMatchObject([
              { cases: [{ case_id: held.case_id, fee_cover: "unverified" }] },
            ]);
          const ordinaryLine = { line_id: lineAt(c, 0).id, amount_cents: 4900 };
          await expect(
            adoptSplit(admin, held, [
              ordinaryLine,
              { line_id: lineAt(c, 1).id, amount_cents: 180 },
            ]),
          ).resolves.toMatchObject({ ok: false, code: "22023" });
          await expect(
            adoptSplit(admin, held, [{ ...ordinaryLine, amount_cents: 5080 }]),
          ).resolves.toMatchObject({
            ok: false,
            code: "22023",
          });
          await expect(casesOf(A)).resolves.toMatchObject([
            { res_outcome: null },
          ]);
          await expect(giftsOf(A)).resolves.toEqual([]);
        }),
    );

    it.each(["closed", "hidden", "duplicate UUID"] as const)(
      "refuses a %s allocation during adoption and keeps the collected amount available for an eligible line",
      (problem) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const c = await commitment(A, { status: "active" });
          const admin = await staff(db, A, "admin");
          const held = await paid(c, { cycle: 1, due: 9000 });
          expect(held.outcome).toBe("reconciliation");
          const target = lineAt(c, 0);
          const alternate = lineAt(c, 1);

          if (problem === "closed") {
            await closeFundBeforeGuard(target.fund);
          } else if (problem === "hidden") {
            await rows(
              "UPDATE public.funds SET public_visibility = 'hidden' WHERE id = $1",
              [target.fund],
            );
          }

          const adopt = (lines: { line_id: string; amount_cents: number }[]) =>
            asCaller(
              db,
              admin,
              "SELECT public.adopt_recurring_invoice_case($1, $2, $3, $4) AS r",
              [
                A.tenant,
                held.case_id,
                JSON.stringify(lines),
                "Confirmed the new split",
              ],
            );

          const refused = await adopt(
            problem === "duplicate UUID"
              ? [
                  { line_id: target.id, amount_cents: 4000 },
                  { line_id: target.id.toUpperCase(), amount_cents: 5000 },
                ]
              : [{ line_id: target.id, amount_cents: 9000 }],
          );

          expect(refused).toMatchObject({ ok: false, code: "22023" });
          await expect(giftsOf(A)).resolves.toEqual([]);
          await expect(invoiceRow(A, held.invoice)).resolves.toMatchObject({
            status: "reconciliation_needed",
            donation_id: null,
            paid_cents: "9000",
            pi_id: held.pi,
          });
          await expect(casesOf(A)).resolves.toMatchObject([
            { res_outcome: null },
          ]);

          const accepted = outcomeOf(
            await adopt([
              { line_id: alternate.id.toUpperCase(), amount_cents: 9000 },
            ]),
          );

          expect(accepted.outcome).toBe("adopted");
          await expect(giftsOf(A)).resolves.toMatchObject([
            {
              id: accepted.donation_id,
              amount: "9000",
              pi: held.pi,
              allocations: [{ fund: alternate.fund, amount: 9000 }],
            },
          ]);
        }),
    );

    it("keeps a collected renewal on its unchanged sealed lines after a fund closes", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });
        const renewal = invoiceObject(c, { cycle: 1 });
        await invoiceEvent(A, "invoice.finalized", renewal);
        await closeFundBeforeGuard(A.fund);
        const result = await paid(c, { cycle: 1, id: renewal.id });
        expect(result.outcome).toBe("applied");
        const recordedGifts = await giftsOf(A);
        expect(recordedGifts).toMatchObject([
          {
            amount: "7000",
            allocations: allocations(c, [4000, 3000]),
          },
        ]);
      }));

    it("refuses reducer rollback when a collected invoice still needs adoption before the first gift", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A);
        const held = await paid(c, { due: 9000 });
        expect(held.outcome).toBe("reconciliation");
        await expect(giftsOf(A)).resolves.toEqual([]);

        const down = migrationBody(
          "supabase/migrations/rollback_20270232010000_wp12_reducers.sql",
        );

        const rollback = db.query(down);
        const message: unknown = expect.stringMatching(/repair forward/i);
        await expect(rollback).rejects.toMatchObject({
          code: "55000",
          message,
        });
      }));

    it("an invoice whose amount or line split differs from its revision's goes to reconciliation once, and once adopted becomes one gift at the amount paid", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });
        const admin = await staff(db, A, "admin");
        const development = await staff(db, A, "development");
        const otherAdmin = await staff(db, B, "admin");

        const wrong = invoiceObject(c, {
          cycle: 1,
          lines: [
            { si: lineAt(c, 0).si, amount: 6000 },
            { si: lineAt(c, 1).si, amount: 3000 },
          ],
        });

        const pi = sid("pi");

        const held = await invoiceEvent(
          A,
          "invoice.paid",
          { ...wrong, amount_paid: 9000 },
          paymentsOf(wrong.id, pi),
        );

        expect(held.outcome).toBe("reconciliation");
        expect(held.donation_id).toBeUndefined();

        const again = await invoiceEvent(
          A,
          "invoice.paid",
          { ...wrong, amount_paid: 9000 },
          paymentsOf(wrong.id, pi),
        );

        expect(again.outcome).toBe("already_recorded");

        const split = invoiceObject(c, {
          cycle: 2,
          lines: [
            { si: lineAt(c, 0).si, amount: 5000 },
            { si: lineAt(c, 1).si, amount: 2000 },
          ],
        });

        const splitHeld = await invoiceEvent(
          A,
          "invoice.paid",
          { ...split, amount_paid: 7000 },
          paymentsOf(split.id, sid("pi")),
        );

        expect(splitHeld.outcome).toBe("reconciliation");

        await expect(giftsOf(A)).resolves.toEqual([]);
        await expect(invoiceRow(A, wrong.id)).resolves.toMatchObject({
          status: "reconciliation_needed",
          paid_cents: "9000",
          pi_id: pi,
        });
        await expect(casesOf(A)).resolves.toMatchObject([
          {
            kind: "amount_mismatch",
            expected_cents: "7000",
            paid_cents: "9000",
          },
          { kind: "amount_mismatch", paid_cents: "7000" },
        ]);
        expect((await tasksOf(A)).map((t) => t.issue_type)).toEqual([
          "recurring_reconciliation",
          "recurring_reconciliation",
        ]);

        const other = await commitment(A, { status: "active" });

        const adopt = async (
          who: Staff,
          lines: { line_id: string; amount_cents: number }[],
          tenant = A.tenant,
        ) => {
          let code: string | undefined;

          const session: RecurringSession = {
            rpc: async (name, args) => {
              const named = Object.keys(args).map(
                (arg, i) => `${arg} => $${i + 1}`,
              );

              const r = await asCaller(
                db,
                who,
                `SELECT public.${name}(${named.join(", ")}) AS r`,
                Object.values<Json | undefined>(args).map((v) =>
                  isObjectValue(v) ? JSON.stringify(v) : v,
                ),
              );

              code = r.ok ? undefined : r.code;

              return {
                data: r.rows?.[0]?.r,
                error: r.ok ? null : { code: r.code, message: r.message ?? "" },
              };
            },
          };

          try {
            return {
              ok: true as const,
              value: await adoptInvoiceCase(
                session,
                tenant,
                readText(held.case_id),
                { lines, reason: "Donor raised the gift by phone" },
              ),
            };
          } catch {
            return { ok: false as const, code };
          }
        };

        const line = (i: number, amount: number) => ({
          line_id: lineAt(c, i).id,
          amount_cents: amount,
        });

        expect((await adopt(development, [line(0, 9000)])).code).toBe("42501");
        expect((await adopt(otherAdmin, [line(0, 9000)], B.tenant)).ok).toBe(
          false,
        );
        expect((await adopt(admin, [line(0, 8000)])).code).toBe("22023");
        expect(
          (
            await adopt(admin, [
              line(0, 6000),
              { line_id: lineAt(other, 1).id, amount_cents: 3000 },
            ])
          ).code,
        ).toBe("22023");

        const lineWithFund = {
          ...line(0, 6000),
          fund_id: lineAt(other, 1).fund,
        };

        expect((await adopt(admin, [lineWithFund, line(1, 3000)])).code).toBe(
          "22023",
        );
        await expect(giftsOf(A)).resolves.toEqual([]);

        const first = await adopt(admin, [line(0, 6000), line(1, 3000)]);
        expect(first.ok).toBe(true);
        const adopted = requiredFixture(first.value);

        expect(adopted).toMatchObject({
          outcome: "adopted",
          case_id: held.case_id,
        });

        const repeated = await adopt(admin, [line(0, 9000)]);

        expect(repeated.ok && repeated.value).toMatchObject({
          donation_id: adopted.donation_id,
          staged_gift_id: adopted.staged_gift_id,
        });

        const gifts = await giftsOf(A);
        expect(gifts).toHaveLength(1);
        expect(gifts[0]).toMatchObject({
          id: adopted.donation_id,
          amount: "9000",
          pi,
          is_recurring: true,
          review_reason: "held",
          allocations: allocations(c, [6000, 3000]),
        });
        await expect(
          rows(
            "SELECT reason FROM public.staged_gift_holds WHERE staged_gift_id = $1",
            [adopted.staged_gift_id],
          ),
        ).resolves.toEqual([{ reason: "provider_adoption_review" }]);
        await expect(invoiceRow(A, wrong.id)).resolves.toMatchObject({
          status: "paid",
          donation_id: adopted.donation_id,
        });
        expect((await casesOf(A))[0]).toMatchObject({
          res_outcome: "adopted",
          adopted_id: adopted.donation_id,
        });
      }));

    it("an invoice for a suspended tenant is recorded and its renewal becomes a gift", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });
        await rows(
          "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
          [A.tenant],
        );

        const renewal = await paid(c, { cycle: 1 });
        expect(renewal.outcome).toBe("applied");
        await expect(giftsOf(A)).resolves.toHaveLength(1);
      }));

    it("with automatic posting on, a clean renewal posts and its receipt issues with no staff action", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);

        const email = `linked-${randomUUID()}@example.test`;

        const giver = await person(db, A, {
          link: true,
          donor: true,
          donorName: "Grace Hopper",
          donorEmail: email,
        });

        const unverified = await commitment(A, { contact: { email } });
        await paid(unverified);
        await expect(groupOf(unverified)).resolves.toMatchObject({
          donor_id: giver.donor,
          needs_proof: true,
        });

        const c = await commitment(A, {
          status: "active",
          contact: {
            actor: giver.user,
            actorEmail: giver.email,
            confirmed: true,
          },
        });

        await enableAutoPosting(A);

        expect((await paid(c)).outcome).toBe("applied");
        const renewal = await paid(c, { cycle: 1 });
        expect(renewal.outcome).toBe("applied");

        const due = await asService(
          "SELECT d.id FROM public.money_due_work(NULL) AS d WHERE d.kind = 'auto_post'",
        );

        expect(due.rows.map((r) => r.id)).toContain(renewal.staged_gift_id);
        expect(
          outcomeOf(
            await asService(
              "SELECT public.auto_post_staged_gift($1::uuid) AS r",
              [renewal.staged_gift_id],
            ),
          ),
        ).toMatchObject({ outcome: "posted", receipt_eligibility: "eligible" });

        await expect(
          rows(
            `SELECT p.donor_id, (f.receipt_number IS NOT NULL) AS receipted
               FROM public.posted_gifts AS p
               JOIN public.gift_receipt_facts AS f ON f.posted_gift_id = p.id
              WHERE p.staged_gift_id = $1`,
            [renewal.staged_gift_id],
          ),
        ).resolves.toEqual([{ donor_id: giver.donor, receipted: true }]);

        await expect(
          rows(
            `SELECT f.revision, f.delivery_basis, f.settlement_at = s.paid_at AS paid_then,
                    f.evidence_ref = s.stripe_event_id AS from_event,
                    f.gift_date = p.gift_date AS as_posted, f.time_zone = p.gift_date_time_zone AS same_zone
               FROM public.contribution_dating_facts AS f
               JOIN public.posted_gifts AS p ON p.id = f.posted_gift_id
               JOIN public.staged_gifts AS s ON s.id = p.staged_gift_id
              WHERE p.staged_gift_id = $1`,
            [renewal.staged_gift_id],
          ),
        ).resolves.toEqual([
          {
            revision: 1,
            delivery_basis: "settlement",
            paid_then: true,
            from_event: true,
            as_posted: true,
            same_zone: true,
          },
        ]);
      }));

    it("a monthly renewal is dated by its paid invoice's payment time in the issuer's tax time zone, however late its event is applied (AL-2671 FR-01)", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        outcomeOf(
          await asCaller(
            db,
            admin,
            "SELECT public.set_legal_entity_tax_time_zone($1, $2, $3, $4) AS r",
            [
              A.tenant,
              A.entity,
              "America/Los_Angeles",
              "Issuer tax time zone for receipts",
            ],
          ),
        );

        const c = await commitment(A, { status: "active" });
        expect((await paid(c)).outcome).toBe("applied");

        const renewal = invoiceObject(c, { cycle: 1 });
        const paidAt = 1_802_676_600;
        const appliedAt = 1_802_952_000;
        const pi = sid("pi");

        const applied = await invoiceEvent(
          A,
          "invoice.paid",
          {
            ...renewal,
            amount_paid: renewal.amount_due,
            status_transitions: { paid_at: paidAt },
          },
          paymentsOf(renewal.id, pi),
          appliedAt,
        );

        expect(applied.outcome).toBe("applied");

        await expect(
          rows(
            `SELECT pg_catalog.to_char(paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS paid_at,
                    gift_date::text AS gift_date, gift_date_time_zone
               FROM public.staged_gifts WHERE id = $1`,
            [applied.staged_gift_id],
          ),
        ).resolves.toEqual([
          {
            paid_at: "2027-02-15T07:30:00Z",
            gift_date: "2027-02-14",
            gift_date_time_zone: "America/Los_Angeles",
          },
        ]);
      }));

    it("a monthly gift whose first payment is never made reads as not started and creates no gift, in any event order", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A);
        const first = invoiceObject(c);
        const pi = sid("pi");

        const voided = await invoiceEvent(A, "invoice.voided", first);
        expect(voided.outcome).toBe("recorded");

        const canceled = await storeEvent(db, A, {
          type: "payment_intent.canceled",
          pi,
          amount: 7000,
          payload: (e) => {
            const object = readRow(readRow(e.data).object);
            object.payment_details = { order_reference: first.id };

            return e;
          },
        });

        await expect(work(db, canceled.id)).resolves.toMatchObject({
          outcome: "handled_by_invoice",
          invoice_id: first.id,
        });
        const expired = await subscriptionEvent(c, "incomplete_expired");
        expect(expired).toMatchObject({ status: "not_started" });

        await expect(groupOf(c)).resolves.toMatchObject({
          status: "not_started",
          ended_reason: "first_invoice_expired",
        });
        await expect(
          rows(
            "SELECT status FROM public.recurring_occurrences WHERE id = $1",
            [c.occurrence],
          ),
        ).resolves.toEqual([{ status: "not_started" }]);
        await expect(giftsOf(A)).resolves.toEqual([]);
        await expect(opsOf(A)).resolves.toEqual([]);
        await expect(tasksOf(A)).resolves.toEqual([]);
      }));

    it("keeps a requested stop pending across an unpaid report until cancellation is confirmed", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "past_due" });
        const finance = await staff(db, A, "finance");

        const args = staffCancelArgs(A.tenant, c.group, {
          reason: "Donor requested a stop",
          revision: 1,
          key: randomUUID(),
        });

        const request = outcomeOf(
          await asCaller(
            db,
            finance,
            "SELECT public.cancel_recurring_staff($1,$2,$3,$4,$5) AS r",
            [
              args.p_tenant,
              args.p_group,
              args.p_reason,
              args.p_rev,
              args.p_key,
            ],
          ),
        );

        expect(request).toMatchObject({
          outcome: "stop_requested",
          status: "stop_pending",
          revision: 2,
        });

        const unpaid = await subscriptionEvent(c, "unpaid", {
          created: T0 + 2,
        });

        expect(unpaid).toMatchObject({
          outcome: "applied",
          p_status: "unpaid",
          status: "stop_pending",
        });
        await expect(groupOf(c)).resolves.toMatchObject({
          status: "stop_pending",
          ended_reason: null,
          cancel_kind: "staff",
          revision: 2,
        });
        await expect(
          rows(
            "SELECT p_status FROM public.recurring_execution_legs WHERE tenant_id = $1 AND id = $2",
            [A.tenant, c.leg],
          ),
        ).resolves.toEqual([{ p_status: "unpaid" }]);

        const down = migrationBody(
          "supabase/migrations/rollback_20270234010000_wp12_staff_msn.sql",
        );

        await db.query("SAVEPOINT pending_stop");
        const rollback = db.query(down);

        const message: unknown = expect.stringMatching(
          /stops still need confirmation/i,
        );

        await expect(rollback).rejects.toMatchObject({
          code: "55000",
          message,
        });
        await db.query("ROLLBACK TO SAVEPOINT pending_stop");
        await expect(
          subscriptionEvent(c, "canceled", { created: T0 + 3 }),
        ).resolves.toMatchObject({ status: "cancelled", p_status: "canceled" });
        await expect(groupOf(c)).resolves.toMatchObject({
          status: "cancelled",
          ended_reason: "staff_cancelled",
          revision: 3,
        });
      }));

    async function donorStop(c: Commitment) {
      const owner = await person(db, c.side, { link: true, donor: true });

      const [membership] = await rows(
        `INSERT INTO authz.memberships (tenant_id, user_id, role, is_active)
         VALUES ($1, $2, 'donor', true) RETURNING id`,
        [c.side.tenant, owner.user],
      );

      await rows(
        "UPDATE public.recurring_groups SET party_id = $3, donor_id = $4 WHERE tenant_id = $1 AND id = $2",
        [c.side.tenant, c.group, owner.party, owner.donor],
      );

      return outcomeOf(
        await asCaller(
          db,
          {
            user: owner.user,
            tenant: c.side.tenant,
            assignment: readRowId(membership),
          },
          "SELECT public.cancel_recurring($1, $2, 1, $3) AS r",
          [c.side.tenant, c.group, randomUUID()],
        ),
      );
    }

    async function legOf(c: Commitment) {
      return await rows(
        `SELECT p_status, floor(extract(epoch FROM last_event_at))::integer AS last_event
           FROM public.recurring_execution_legs WHERE tenant_id = $1 AND id = $2`,
        [c.side.tenant, c.leg],
      );
    }

    it("a late active report never revives a donor's pending stop: the cancellation stays queued, nothing is charged, and only the provider's cancellation ends the gift (AL-2671 FR-19)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);

        const stopped = await commitment(A, {
          status: "active",
          amounts: [4150, 3025],
        });

        const sibling = await commitment(A, {
          status: "active",
          amounts: [2075, 1050],
        });

        const foreign = await commitment(B, {
          status: "active",
          amounts: [5150, 1475],
        });

        for (const c of [stopped, sibling, foreign]) {
          await expect(
            subscriptionEvent(c, "active", { created: T0 + 1 }),
          ).resolves.toMatchObject({ outcome: "applied", status: "active" });
        }

        await expect(donorStop(stopped)).resolves.toMatchObject({
          outcome: "queued",
          status: "stop_pending",
          revision: 2,
        });

        const pendingStop = {
          status: "stop_pending",
          cancel_kind: "donor",
          ended_reason: null,
          revision: 2,
        };

        for (const late of [
          { created: T0 + 60, cycle: 0 },
          { created: T0 + MONTH + 60, cycle: 1 },
        ]) {
          await expect(
            subscriptionEvent(stopped, "active", late),
          ).resolves.toMatchObject({
            outcome: "applied",
            p_status: "active",
            status: "stop_pending",
          });
          await expect(legOf(stopped)).resolves.toEqual([
            { p_status: "active", last_event: late.created },
          ]);
          await expect(groupOf(stopped)).resolves.toMatchObject(pendingStop);
        }

        await expect(opsOf(A)).resolves.toMatchObject([
          {
            request_kind: "cancel_subscription",
            idem_key: `rec:${stopped.group}:cancel`,
            status: "queued",
            req_params: { sub_id: stopped.sub },
          },
        ]);
        await expect(giftsOf(A)).resolves.toEqual([]);

        await expect(
          subscriptionEvent(stopped, "canceled", {
            type: "customer.subscription.deleted",
            created: T0 + MONTH + 120,
          }),
        ).resolves.toMatchObject({
          outcome: "applied",
          p_status: "canceled",
          status: "cancelled",
        });
        await expect(
          subscriptionEvent(stopped, "active", { created: T0 + MONTH + 180 }),
        ).resolves.toMatchObject({ outcome: "stale", status: "cancelled" });
        await expect(groupOf(stopped)).resolves.toMatchObject({
          status: "cancelled",
          cancel_kind: "donor",
          ended_reason: "donor_cancelled",
          revision: 3,
        });

        for (const c of [sibling, foreign]) {
          await expect(groupOf(c)).resolves.toMatchObject({
            status: "active",
            cancel_kind: null,
            ended_reason: null,
            revision: 1,
          });
          await expect(legOf(c)).resolves.toEqual([
            { p_status: "active", last_event: T0 + 1 },
          ]);
        }

        await expect(opsOf(B)).resolves.toEqual([]);
      }));

    it("a renewal paid while a donor's stop is pending is recorded as a gift and does not revive the monthly gift (AL-2671 FR-19)", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);

        const c = await commitment(A, {
          status: "past_due",
          amounts: [4150, 3025],
        });

        await expect(donorStop(c)).resolves.toMatchObject({
          status: "stop_pending",
          revision: 2,
        });

        const renewal = await paid(c, { cycle: 1 });

        expect(renewal.outcome).toBe("applied");
        await expect(giftsOf(A)).resolves.toMatchObject([
          { amount: "7175", status: "completed", pi: renewal.pi },
        ]);
        await expect(groupOf(c)).resolves.toMatchObject({
          status: "stop_pending",
          cancel_kind: "donor",
          ended_reason: null,
          revision: 2,
        });
        await expect(opsOf(A)).resolves.toMatchObject([
          { request_kind: "cancel_subscription", status: "queued" },
        ]);
      }));

    it("a subscription that goes past due, recovers and goes past due again shows each state; trialing and paused change nothing; the provider's cancellation after failed renewals ends the commitment", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });
        const seen: unknown[] = [];

        for (const status of [
          "past_due",
          "active",
          "past_due",
          "trialing",
          "paused",
        ]) {
          await subscriptionEvent(c, status);
          seen.push(readRow(await groupOf(c)).status);
        }

        expect(seen).toEqual([
          "past_due",
          "active",
          "past_due",
          "past_due",
          "past_due",
        ]);
        await expect(
          rows(
            "SELECT p_status FROM public.recurring_execution_legs WHERE id = $1",
            [c.leg],
          ),
        ).resolves.toEqual([{ p_status: "paused" }]);

        const stale = await subscriptionEvent(c, "active", {
          created: 1_700_000_000,
        });

        expect(stale.outcome).toBe("stale");

        await subscriptionEvent(c, "canceled", {
          type: "customer.subscription.deleted",
          reason: "payment_failed",
        });
        await expect(groupOf(c)).resolves.toMatchObject({
          status: "cancelled",
          ended_reason: "provider_unpaid",
          cancel_kind: "provider",
        });
      }));

    type Renewal = { id: string; reference?: string | null; paidAgo?: number };

    async function compareRenewal(side: Side, renewal: Renewal) {
      const [account] = await rows(
        "SELECT id FROM public.payment_provider_accounts WHERE tenant_id = $1 AND NOT livemode",
        [side.tenant],
      );

      const now = Math.floor(Date.now() / 1000);

      const page = {
        payments: [
          {
            id: renewal.id,
            object: "payment_intent",
            status: "succeeded",
            amount: 7000,
            amount_received: 7000,
            currency: "usd",
            livemode: false,
            created: now - 7200,
            paid_at: now - (renewal.paidAgo ?? 7200),
            invoice_reference: renewal.reference,
          },
        ],
        complete: true,
        next_cursor: null,
        listed_at: now,
      };

      expect(
        outcomeOf(
          await asService(
            "SELECT public.compare_provider_payments($1, $2::jsonb) AS r",
            [readRowId(account), JSON.stringify(page)],
          ),
        ),
      ).toMatchObject({ outcome: "compared", compared: 1 });

      return await rows(
        `SELECT id, kind FROM public.payment_event_cases
          WHERE tenant_id = $1 AND payment_object_id = $2 AND resolved_at IS NULL ORDER BY created_at, id`,
        [side.tenant, renewal.id],
      );
    }

    async function paymentEvent(
      side: Side,
      pi: string,
      reference?: string,
      customer?: string,
    ) {
      const stored = await storeEvent(db, side, {
        type: "payment_intent.succeeded",
        pi,
        amount: 7000,
        payload: (e) => {
          if (customer) {
            readRow(readRow(e.data).object).customer = customer;
          }

          if (reference) {
            readRow(readRow(e.data).object).payment_details = {
              order_reference: reference,
            };
          }

          return e;
        },
      });

      if (customer) {
        await rows(
          "UPDATE public.stripe_connect_events SET max_attempts = 1 WHERE id = $1",
          [stored.id],
        );
      }

      return { id: stored.id, outcome: await work(db, stored.id) };
    }

    const adoptOneTime = (
      admin: Staff,
      side: Side,
      id: string,
      event: string | null,
    ) =>
      asCaller(
        db,
        admin,
        "SELECT public.resolve_parked_provider_work('event_case', $1, 0, 'adopt', 'Checked provider payment', true, $2, $3) AS r",
        [id, event, JSON.stringify([{ fund_id: side.fund, amount: 7000 }])],
      );

    const dismissCase = (admin: Staff, id: string) =>
      asCaller(
        db,
        admin,
        "SELECT public.resolve_parked_provider_work('event_case', $1, 0, 'abandon', 'Left for its invoice', true, null, null) AS r",
        [id],
      );

    async function parkedItem(admin: Staff, id: unknown) {
      const { items } = outcomeOf(
        await asCaller(
          db,
          admin,
          "SELECT public.parked_provider_work(null, null, 50) AS r",
        ),
      );

      if (!Array.isArray(items)) {
        throw new TypeError("Expected parked provider work items");
      }

      return readRow(readRows(items).find((item) => item.id === id));
    }

    const openCase = async (side: Side, pi: string) => {
      const opened = await rows(
        `SELECT id, kind, provenance FROM public.payment_event_cases
          WHERE tenant_id = $1 AND payment_object_id = $2 AND resolved_at IS NULL`,
        [side.tenant, pi],
      );

      expect(opened).toEqual([
        { id: opened[0]?.id, kind: "unmatched_payment", provenance: "event" },
      ]);

      return readRowId(opened[0]);
    };

    const awaitsInvoice = {
      ok: false,
      code: "55000",
      message: "This payment belongs to an invoice",
    };

    it.each(["not seen", "open"] as const)(
      "a renewal whose payment arrives before its invoice (%s) cannot be adopted as a one-time gift, and the late invoice books one monthly gift",
      (known) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const c = await commitment(A, { status: "active" });
          const invoice = invoiceObject(c, { cycle: 1 });
          const pi = sid("pi");
          const admin = await staff(db, A, "admin");

          if (known === "open") {
            await invoiceEvent(A, "invoice.finalized", invoice);
          }

          const event = await paymentEvent(A, pi, invoice.id);
          expect(event.outcome).toMatchObject({
            outcome: "handled_by_invoice",
          });

          await expect(
            compareRenewal(A, { id: pi, paidAgo: 60 }),
          ).resolves.toEqual([]);

          const cases = await compareRenewal(A, { id: pi });
          expect(cases).toMatchObject([{ kind: "effect_missing_in_core" }]);
          await expect(compareRenewal(A, { id: pi })).resolves.toEqual(cases);

          await expect(
            adoptOneTime(admin, A, readRowId(cases[0]), event.id),
          ).resolves.toMatchObject(awaitsInvoice);
          await expect(giftsOf(A)).resolves.toEqual([]);

          await expect(
            invoiceEvent(
              A,
              "invoice.paid",
              { ...invoice, amount_paid: 7000 },
              paymentsOf(invoice.id, pi),
            ),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(giftsOf(A)).resolves.toMatchObject([
            { is_recurring: true, pi },
          ]);
        }),
    );

    it("a listing that names the invoice protects the payment when no payment event names it, and a later payment event opens no case", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const pi = sid("pi");
        const invoice = sid("in");
        const admin = await staff(db, A, "admin");

        const cases = await compareRenewal(A, { id: pi });
        expect(cases).toMatchObject([{ kind: "unmatched_payment" }]);

        await expect(
          compareRenewal(A, { id: pi, reference: invoice }),
        ).resolves.toEqual(cases);
        await expect(
          adoptOneTime(admin, A, readRowId(cases[0]), null),
        ).resolves.toMatchObject(awaitsInvoice);

        const event = await paymentEvent(A, pi);
        expect(event.outcome).toMatchObject({ outcome: "handled_by_invoice" });
        await expect(
          adoptOneTime(admin, A, readRowId(cases[0]), event.id),
        ).resolves.toMatchObject(awaitsInvoice);

        const queue = outcomeOf(
          await asCaller(
            db,
            admin,
            "SELECT public.parked_provider_work(null, null, 50) AS r",
          ),
        );

        expect(queue.items).toMatchObject([{ id: cases[0]?.id }]);
        expect(JSON.stringify(queue.items)).not.toContain("evidenceStatus");

        await expect(compareRenewal(B, { id: pi })).resolves.toMatchObject([
          { kind: "unmatched_payment" },
        ]);
      }));

    it("a payment whose paid invoice is not a monthly gift can still be adopted", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });
        const invoice = invoiceObject(c, { cycle: 1, sub: sid("sub") });
        const pi = sid("pi");
        const admin = await staff(db, A, "admin");
        const event = await paymentEvent(A, pi, invoice.id);

        await expect(
          invoiceEvent(
            A,
            "invoice.paid",
            { ...invoice, amount_paid: 7000 },
            paymentsOf(invoice.id, pi),
          ),
        ).resolves.toMatchObject({ outcome: "not_recurring" });

        const cases = await compareRenewal(A, { id: pi });
        expect(cases).toMatchObject([{ kind: "unmatched_payment" }]);
        await expect(
          adoptOneTime(admin, A, readRowId(cases[0]), event.id),
        ).resolves.toMatchObject({ ok: true });
        await expect(giftsOf(A)).resolves.toMatchObject([
          { is_recurring: false, pi },
        ]);
      }));

    it.each(["an unpaid invoice", "another invoice"] as const)(
      "an answer about %s that is not a monthly gift does not release the payment",
      (answer) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const c = await commitment(A, { status: "active" });
          const invoice = invoiceObject(c, { cycle: 1, sub: sid("sub") });
          const other = invoiceObject(c, { cycle: 2, sub: sid("sub") });
          const pi = sid("pi");
          const admin = await staff(db, A, "admin");
          const event = await paymentEvent(A, pi, invoice.id);

          await expect(
            answer === "an unpaid invoice"
              ? invoiceEvent(A, "invoice.finalized", invoice)
              : invoiceEvent(
                  A,
                  "invoice.paid",
                  { ...other, amount_paid: 7000 },
                  paymentsOf(other.id, sid("pi")),
                ),
          ).resolves.toMatchObject({ outcome: "not_recurring" });

          const cases = await compareRenewal(A, { id: pi });
          expect(cases).toMatchObject([{ kind: "effect_missing_in_core" }]);
          await expect(
            adoptOneTime(admin, A, readRowId(cases[0]), event.id),
          ).resolves.toMatchObject(awaitsInvoice);
          await expect(giftsOf(A)).resolves.toEqual([]);
        }),
    );

    it("a signed payment by a monthly customer that names no invoice opens a case staff can dismiss but not adopt, and its late invoice books the monthly gift", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });
        const invoice = invoiceObject(c, { cycle: 1 });
        const pi = sid("pi");
        const admin = await staff(db, A, "admin");
        const event = await paymentEvent(A, pi, undefined, c.customer);
        const id = await openCase(A, pi);

        const item = await parkedItem(admin, id);
        expect(item).toMatchObject({ canDismiss: true });
        expect(item).not.toHaveProperty("evidenceStatus");

        await expect(
          adoptOneTime(admin, A, id, event.id),
        ).resolves.toMatchObject({
          ok: false,
          code: "55000",
          message: "This payment may belong to a monthly gift",
          hint: "PARKED_PAYMENT_MONTHLY_CUSTOMER",
        });
        await expect(giftsOf(A)).resolves.toEqual([]);

        await expect(dismissCase(admin, id)).resolves.toMatchObject({
          ok: true,
          rows: [{ r: { outcome: "abandoned", replayed: false } }],
        });
        await expect(
          rows(
            "SELECT resolution, resolution_reason FROM public.payment_event_cases WHERE id = $1",
            [id],
          ),
        ).resolves.toEqual([
          {
            resolution: "dismissed",
            resolution_reason: "Left for its invoice",
          },
        ]);

        await expect(
          invoiceEvent(
            A,
            "invoice.paid",
            { ...invoice, amount_paid: 7000 },
            paymentsOf(invoice.id, pi),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(giftsOf(A)).resolves.toMatchObject([
          { is_recurring: true, pi },
        ]);
      }));

    it.each(["an unrelated customer", "another tenant's monthly customer"])(
      "a signed payment by %s that names no invoice can still be adopted, and not dismissed",
      (payer) =>
        inTx(db, async () => {
          const { A, B } = await seedTwoTenants(db);
          await commitment(A, { status: "active" });
          const foreign = await commitment(B, { status: "active" });
          const pi = sid("pi");
          const admin = await staff(db, A, "admin");

          const event = await paymentEvent(
            A,
            pi,
            undefined,
            payer === "an unrelated customer" ? sid("cus") : foreign.customer,
          );

          const id = await openCase(A, pi);
          const item = await parkedItem(admin, id);
          expect(item).toMatchObject({ evidenceStatus: "succeeded" });
          expect(item).not.toHaveProperty("canDismiss");
          await expect(dismissCase(admin, id)).resolves.toMatchObject({
            ok: false,
            code: "55000",
          });
          await expect(
            adoptOneTime(admin, A, id, event.id),
          ).resolves.toMatchObject({ ok: true });
          await expect(giftsOf(A)).resolves.toMatchObject([
            { is_recurring: false, pi },
          ]);
        }),
    );

    it("a monthly customer's signed payment follows the invoice a listing names for it: dismissable while awaited, adoptable once that invoice is no monthly gift", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });
        const invoice = invoiceObject(c, { cycle: 1, sub: sid("sub") });
        const admin = await staff(db, A, "admin");
        const [left, released] = [sid("pi"), sid("pi")];
        await paymentEvent(A, left, undefined, c.customer);
        const event = await paymentEvent(A, released, undefined, c.customer);
        const leftId = await openCase(A, left);
        const releasedId = await openCase(A, released);

        await compareRenewal(A, { id: left, reference: sid("in") });
        await compareRenewal(A, { id: released, reference: invoice.id });
        await expect(parkedItem(admin, leftId)).resolves.toMatchObject({
          canDismiss: true,
        });
        await expect(
          adoptOneTime(admin, A, releasedId, event.id),
        ).resolves.toMatchObject(awaitsInvoice);
        await expect(dismissCase(admin, leftId)).resolves.toMatchObject({
          ok: true,
        });

        await expect(
          invoiceEvent(
            A,
            "invoice.paid",
            { ...invoice, amount_paid: 7000 },
            paymentsOf(invoice.id, released),
          ),
        ).resolves.toMatchObject({ outcome: "not_recurring" });
        await expect(parkedItem(admin, releasedId)).resolves.not.toHaveProperty(
          "canDismiss",
        );
        await expect(
          adoptOneTime(admin, A, releasedId, event.id),
        ).resolves.toMatchObject({ ok: true });
      }));

    it("a renewal waiting for staff in its own invoice case gets no second case and no one-time adoption", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });
        const pi = sid("pi");
        const admin = await staff(db, A, "admin");
        const opened = await compareRenewal(A, { id: pi });
        const invoice = invoiceObject(c, { cycle: 1, due: 6000 });

        await invoiceEvent(
          A,
          "invoice.paid",
          { ...invoice, amount_paid: 6000 },
          paymentsOf(invoice.id, pi),
        );
        await expect(casesOf(A)).resolves.toHaveLength(1);
        await expect(compareRenewal(A, { id: pi })).resolves.toEqual(opened);

        const event = await paymentEvent(A, pi);
        await expect(
          adoptOneTime(admin, A, readRowId(opened[0]), event.id),
        ).resolves.toMatchObject(awaitsInvoice);
        await expect(giftsOf(A)).resolves.toEqual([]);
      }));

    it("a refunded renewal and a disputed renewal each find their gift, and a renewal's payment raises no unmatched-payment task", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });
        const renewal = await paid(c, { cycle: 1 });

        const byReference = await storeEvent(db, A, {
          type: "payment_intent.succeeded",
          pi: renewal.pi,
          amount: 7000,
          payload: (e) => {
            const object = readRow(readRow(e.data).object);
            object.payment_details = { order_reference: renewal.invoice };

            return e;
          },
        });

        await expect(work(db, byReference.id)).resolves.toMatchObject({
          outcome: "handled_by_invoice",
          invoice_id: renewal.invoice,
        });

        const byRecord = await storeEvent(db, A, {
          type: "payment_intent.succeeded",
          pi: renewal.pi,
          amount: 7000,
        });

        await expect(work(db, byRecord.id)).resolves.toMatchObject({
          outcome: "handled_by_invoice",
          payment_object_id: renewal.pi,
        });
        await expect(
          rows(
            "SELECT id FROM public.payment_event_cases WHERE tenant_id = $1",
            [A.tenant],
          ),
        ).resolves.toEqual([]);
        await expect(tasksOf(A)).resolves.toEqual([]);

        for (const [type, object] of [
          [
            "charge.refunded",
            {
              id: sid("ch"),
              object: "charge",
              payment_intent: renewal.pi,
              amount: 7000,
              amount_refunded: 7000,
              currency: "usd",
            },
          ],
          [
            "charge.dispute.created",
            {
              id: sid("dp"),
              object: "dispute",
              payment_intent: renewal.pi,
              charge: sid("ch"),
              amount: 7000,
              currency: "usd",
            },
          ],
        ] as const) {
          const stored = await deliver(A, type, object);
          const claimed = await claimEvent(db, stored.id);

          const deferred = outcomeOf(
            await asService(
              "SELECT public.defer_payment_event($1::uuid, $2) AS r",
              [stored.id, claimed.attempt],
            ),
          );

          expect(deferred.donation_id).toBe(renewal.donation_id);
        }
      }));

    it("a provider invoice with nothing due, and a voided one, is recorded against its commitment and creates no gift, case or task", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });

        const zero = invoiceObject(c, {
          cycle: 1,
          due: 0,
          reason: "subscription_update",
          lines: [],
        });

        const zeroDue = await invoiceEvent(A, "invoice.paid", zero);
        const voided = invoiceObject(c, { cycle: 2 });
        await invoiceEvent(A, "invoice.finalized", voided);
        const voidedOutcome = await invoiceEvent(A, "invoice.voided", voided);

        expect([zeroDue.outcome, voidedOutcome.outcome]).toEqual([
          "recorded",
          "recorded",
        ]);
        await expect(invoiceRow(A, zero.id)).resolves.toMatchObject({
          status: "zero_due",
        });
        await expect(invoiceRow(A, voided.id)).resolves.toMatchObject({
          status: "void",
        });
        await expect(
          rows(
            `SELECT effect_kind FROM public.recurring_invoice_effects
              WHERE tenant_id = $1 ORDER BY provider_at, effect_kind`,
            [A.tenant],
          ),
        ).resolves.toEqual([
          { effect_kind: "zero_due" },
          { effect_kind: "finalized" },
          { effect_kind: "voided" },
        ]);
        await expect(giftsOf(A)).resolves.toEqual([]);
        await expect(casesOf(A)).resolves.toEqual([]);
        await expect(tasksOf(A)).resolves.toEqual([]);
        expect(readRow(await groupOf(c)).status).toBe("active");
      }));

    it("keeps the first guest payment and each renewal in review without assigning an archived email match", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        await enableAutoPosting(A);
        const email = `archived-${randomUUID()}@example.test`;
        const contact = { name: "Grace Hopper", email };
        const archived = await existingDonor(db, A, contact);
        const active = await existingDonor(db, B, contact);
        await rows(
          "UPDATE public.donors SET status = 'archived' WHERE tenant_id = $1 AND id = $2",
          [A.tenant, archived],
        );
        const before = await identityRows(db, A.tenant);

        const guest = await commitment(A, {
          contact: { email: email.toUpperCase() },
        });

        const first = await paid(guest);

        const again = await invoiceEvent(
          A,
          "invoice.paid",
          { ...invoiceObject(guest, { id: first.invoice }), amount_paid: 7000 },
          paymentsOf(first.invoice, first.pi),
        );

        expect(again).toMatchObject({
          outcome: "already_recorded",
          donation_id: first.donation_id,
        });
        const renewal = await paid(guest, { cycle: 1 });
        await expect(groupOf(guest)).resolves.toMatchObject({
          donor_id: null,
          party_id: null,
        });
        const gifts = await giftsOf(A);
        expect(gifts).toHaveLength(2);

        for (const invoice of [first, renewal]) {
          expect(invoice.outcome).toBe("applied");
          expect(gifts.find((g) => g.pi === invoice.pi)).toMatchObject({
            id: invoice.donation_id,
            amount: "7000",
            status: "completed",
            donor_id: null,
          });
          await expect(
            giftOf(db, readText(invoice.donation_id)),
          ).resolves.toMatchObject({
            id: invoice.staged_gift_id,
            donor_id: null,
            status: "needs_review",
            donor_match_status: "needs_review",
          });
          expect(
            outcomeOf(
              await asService(
                "SELECT public.auto_post_staged_gift($1::uuid) AS r",
                [invoice.staged_gift_id],
              ),
            ),
          ).toMatchObject({
            outcome: "refused",
            refusal: "staged_gift_donor_required",
          });
        }

        await expect(identityRows(db, A.tenant)).resolves.toEqual(before);
        await expect(
          rows(
            "SELECT donor_id FROM public.donor_provider_customers WHERE tenant_id = $1",
            [A.tenant],
          ),
        ).resolves.toEqual([]);

        const other = await commitment(B, { contact: { email } });
        await paid(other);
        await expect(groupOf(other)).resolves.toMatchObject({
          donor_id: active,
          needs_proof: true,
        });
      }));

    it("a staff relink of one monthly gift is not the payer's proof, so it binds no commitment and the next renewal waits for review again (ISM-20, ADR-0215)", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        await enableAutoPosting(A);
        const finance = await staff(db, A, "finance");
        const email = `archived-relink-${randomUUID()}@example.test`;

        const archived = await existingDonor(db, A, {
          name: "Grace Hopper",
          email,
        });

        await rows(
          "UPDATE public.donors SET status = 'archived' WHERE tenant_id = $1 AND id = $2",
          [A.tenant, archived],
        );

        const chosen = await existingDonor(db, A, {
          name: "Grace Hopper",
          email: `chosen-${randomUUID()}@example.test`,
        });

        const guest = await commitment(A, { contact: { email } });
        const first = await paid(guest);

        await role(db, null);

        const [stamp] = await rows(
          "SELECT updated_at::text AS u FROM public.staged_gifts WHERE id = $1",
          [first.staged_gift_id],
        );

        const revision = readText(readRow(stamp).u);

        expect(
          outcomeOf(
            await asCaller(
              db,
              finance,
              `SELECT public.relink_staged_gift_donor(
                 p_tenant_id => $1::uuid, p_staged_gift_id => $2::uuid, p_donor_id => $3::uuid,
                 p_expected_updated_at => $4::timestamptz, p_reason => $5, p_source_surface => $6, p_confirmed => true) AS r`,
              [
                A.tenant,
                first.staged_gift_id,
                chosen,
                revision,
                "Payer confirmed by phone",
                "contribution_hub",
              ],
            ),
          ),
        ).toMatchObject({ donor_id: chosen, from_donor_id: null });

        const unbound = { donor_id: null, party_id: null, needs_proof: false };

        await expect(groupOf(guest)).resolves.toMatchObject(unbound);

        const renewal = await paid(guest, { cycle: 1 });

        expect(renewal.outcome).toBe("applied");
        await expect(groupOf(guest)).resolves.toMatchObject(unbound);

        const gifts = await giftsOf(A);

        expect(gifts.find((g) => g.pi === first.pi)).toMatchObject({
          donor_id: chosen,
          donor_match_status: "corrected",
        });
        expect(gifts.find((g) => g.pi === renewal.pi)).toMatchObject({
          donor_id: null,
          donor_match_status: "needs_review",
        });
        expect(
          outcomeOf(
            await asService(
              "SELECT public.auto_post_staged_gift($1::uuid) AS r",
              [renewal.staged_gift_id],
            ),
          ),
        ).toMatchObject({
          outcome: "refused",
          refusal: "staged_gift_donor_required",
        });
        await expect(
          rows(
            "SELECT donor_id FROM public.donor_provider_customers WHERE tenant_id = $1",
            [A.tenant],
          ),
        ).resolves.toEqual([]);
      }));

    it("rechecks the donor after a concurrent archive releases the Party lock", async () => {
      const archive = new Client({ connectionString: ADMIN_URL });
      const fixture = await seedTwoTenants(db);
      const { A } = fixture;

      try {
        await archive.connect();
        const email = `archiving-${randomUUID()}@example.test`;

        const donor = await existingDonor(db, A, {
          name: "Grace Hopper",
          email,
        });

        const key = [A.tenant, donor];
        await inTx(db, async () => {
          const guest = await commitment(A, { contact: { email } });
          const payer = await pidOf(db);
          await archive.query("BEGIN");
          await archive.query(
            `SELECT p.id FROM public.parties p
               JOIN public.donors d ON d.tenant_id = p.tenant_id AND d.party_id = p.id
              WHERE d.tenant_id = $1 AND d.id = $2 FOR UPDATE OF p`,
            key,
          );

          async function finishArchive() {
            try {
              const payerBlocked = await blockedBy(archive, payer);
              expect(payerBlocked).toBe(true);
              await archive.query(
                "SELECT id FROM public.donors WHERE tenant_id = $1 AND id = $2 FOR UPDATE NOWAIT",
                key,
              );
              await archive.query(
                "UPDATE public.donors SET status = 'archived' WHERE tenant_id = $1 AND id = $2",
                key,
              );
              await archive.query("COMMIT");
            } catch (error) {
              await archive.query("ROLLBACK");
              throw error;
            }
          }

          const [first] = await Promise.all([paid(guest), finishArchive()]);
          expect(first.outcome).toBe("applied");
          await expect(groupOf(guest)).resolves.toMatchObject({
            party_id: null,
            donor_id: null,
          });
          await expect(
            giftOf(db, readText(first.donation_id)),
          ).resolves.toMatchObject({
            donor_id: null,
            donor_match_status: "needs_review",
          });
        });
      } finally {
        await archive.end();
        await removeTwoTenants(db, fixture);
      }
    });

    it("matching names and email do not prove the giver for the first payment or its renewals", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        await enableAutoPosting(A);
        const email = `unverified-${randomUUID()}@example.test`;

        const donor = await existingDonor(db, A, {
          name: "Grace Hopper",
          email,
        });

        const c = await commitment(A, {
          contact: { first: " GRACE ", last: "hopper", email },
        });

        const first = await paid(c);
        const renewal = await paid(c, { cycle: 1 });
        await expect(groupOf(c)).resolves.toMatchObject({
          donor_id: donor,
          needs_proof: true,
        });
        expect(
          outcomeOf(
            await asService(
              "SELECT public.auto_post_staged_gift($1::uuid) AS r",
              [renewal.staged_gift_id],
            ),
          ).outcome,
        ).toBe("held");

        for (const invoice of [first, renewal]) {
          await expect(identityHolds(invoice, donor)).resolves.toMatchObject([
            {
              reason: "possible_duplicate",
              details: { donor_id: donor, needs_proof: true },
              resolved_at: null,
            },
          ]);
        }
      }));

    it("adopting a split cannot verify a matching name and email, even on the first invoice", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const email = `adopt-${randomUUID()}@example.test`;

        const donor = await existingDonor(db, A, {
          name: "Grace Hopper",
          email,
        });

        const c = await commitment(A, { contact: { email }, amounts: [2000] });

        const held = await paid(c, {
          lines: [{ si: lineAt(c, 0).si, amount: 2045 }],
        });

        expect(held.outcome).toBe("reconciliation");
        const admin = await staff(db, A, "admin");

        const adopted = outcomeOf(
          await asCaller(
            db,
            admin,
            "SELECT public.adopt_recurring_invoice_case($1, $2, $3, $4) AS r",
            [
              A.tenant,
              held.case_id,
              JSON.stringify([
                { line_id: lineAt(c, 0).id, amount_cents: 2045 },
              ]),
              "Confirmed the allocation only",
            ],
          ),
        );

        await expect(identityHolds(adopted, donor)).resolves.toMatchObject([
          {
            reason: "possible_duplicate",
            details: { donor_id: donor, needs_proof: true },
          },
          { reason: "provider_adoption_review" },
        ]);
      }));

    it("a new giver's possible duplicate follows only that commitment until all its identity holds are resolved", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const address = { street: "10 Main St", city: "Springfield" };

        const candidate = await existingDonor(db, A, {
          name: "Grace Hopper",
          address,
        });

        const c = await commitment(A, { contact: { address } });
        const finance = await staff(db, A, "finance");
        const first = await paid(c);
        const group = readRow(await groupOf(c));
        expect(group.needs_proof).toBe(false);
        expect(group.donor_id).not.toBe(candidate);
        const renewal = await paid(c, { cycle: 1 });
        const open = [];

        for (const invoice of [first, renewal]) {
          const holds = await identityHolds(invoice, group.donor_id);
          expect(holds).toMatchObject([
            {
              reason: "possible_duplicate",
              details: { donor_id: group.donor_id, candidates: [candidate] },
              resolved_at: null,
            },
          ]);
          open.push(readRow(holds[0]).id);
        }

        const separate = await paid(await commitment(A, { amounts: [1045] }));
        expect(separate.outcome).toBe("applied");
        await expect(
          holdsOf(db, readText(separate.staged_gift_id)),
        ).resolves.toEqual([]);

        for (const hold of open) {
          outcomeOf(
            await asCaller(
              db,
              finance,
              "SELECT public.resolve_gift_hold($1, $2, $3) AS r",
              [A.tenant, hold, "Confirmed two different donors"],
            ),
          );
        }

        const cleared = await paid(c, { cycle: 2 });
        await expect(
          holdsOf(db, readText(cleared.staged_gift_id)),
        ).resolves.toEqual([]);
        await expect(
          giftOf(db, readText(cleared.donation_id)),
        ).resolves.toMatchObject({
          donor_id: group.donor_id,
          donor_match_status: "matched",
        });
      }));

    it("a possible duplicate on a first invoice still awaiting adoption holds the next payment", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const address = { street: "10 Main St", city: "Springfield" };

        const candidate = await existingDonor(db, A, {
          name: "Grace Hopper",
          address,
        });

        const c = await commitment(A, {
          contact: { address },
          amounts: [1575],
        });

        const held = await paid(c, {
          lines: [{ si: lineAt(c, 0).si, amount: 1600 }],
        });

        expect(held.outcome).toBe("reconciliation");
        await expect(giftsOf(A)).resolves.toEqual([]);
        const renewal = await paid(c, { cycle: 1 });
        await expect(
          holdsOf(db, readText(renewal.staged_gift_id)),
        ).resolves.toMatchObject([
          {
            reason: "possible_duplicate",
            details: { candidates: [candidate] },
          },
        ]);
      }));

    it("every renewal of an email match whose name differs is held like the first gift, and an adopted invoice keeps that hold", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const email = `renew-${randomUUID()}@example.test`;
        const admin = await staff(db, A, "admin");

        const donor = await existingDonor(db, A, {
          name: "Grace Hopper",
          email,
        });

        const c = await commitment(A, {
          contact: { email, first: "Gracie", last: "Hopkins" },
        });

        const first = await paid(c);
        const second = await paid(c, { cycle: 1 });

        expect([first.outcome, second.outcome]).toEqual(["applied", "applied"]);
        await expect(groupOf(c)).resolves.toMatchObject({
          donor_id: donor,
          needs_proof: true,
        });

        const holds = async (gift: unknown) =>
          (
            await rows(
              "SELECT reason FROM public.staged_gift_holds WHERE staged_gift_id = $1 ORDER BY reason",
              [gift],
            )
          ).map((h) => h.reason);

        const gifts = await giftsOf(A);
        expect(gifts).toHaveLength(2);

        for (const g of gifts) {
          expect(g).toMatchObject({
            donor_id: donor,
            donor_match_status: "needs_review",
            review_reason: "held",
          });
          await expect(holds(g.staged_gift_id)).resolves.toEqual([
            "name_mismatch",
          ]);
        }

        const wrong = invoiceObject(c, {
          cycle: 2,
          lines: [
            { si: lineAt(c, 0).si, amount: 6000 },
            { si: lineAt(c, 1).si, amount: 3000 },
          ],
        });

        const held = await invoiceEvent(
          A,
          "invoice.paid",
          { ...wrong, amount_paid: 9000 },
          paymentsOf(wrong.id, sid("pi")),
        );

        expect(held.outcome).toBe("reconciliation");

        const adopted = outcomeOf(
          await asCaller(
            db,
            admin,
            "SELECT public.adopt_recurring_invoice_case(p_tenant => $1, p_case => $2, p_lines => $3, p_reason => $4) AS r",
            [
              A.tenant,
              held.case_id,
              JSON.stringify([
                { line_id: lineAt(c, 0).id, amount_cents: 6000 },
                { line_id: lineAt(c, 1).id, amount_cents: 3000 },
              ]),
              "Donor raised the gift by phone",
            ],
          ),
        );

        expect(adopted.outcome).toBe("adopted");
        await expect(holds(adopted.staged_gift_id)).resolves.toEqual([
          "name_mismatch",
          "provider_adoption_review",
        ]);
      }));

    it("a guest whose email matches a donor needs proof and stores the provider customer on the commitment only; an account link records it for the donor", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const email = `match-${randomUUID()}@example.test`;

        const donor = await existingDonor(db, A, {
          name: "Grace Hopper",
          email,
        });

        const guest = await commitment(A, { contact: { email } });

        const linked = await person(db, A, {
          link: true,
          donor: true,
          donorName: "Ada Lovelace",
        });

        const member = await commitment(A, {
          contact: {
            actor: linked.user,
            actorEmail: linked.email,
            confirmed: true,
          },
        });

        await paid(guest);
        await paid(member);

        await expect(groupOf(guest)).resolves.toMatchObject({
          donor_id: donor,
          needs_proof: true,
          status: "active",
        });
        await expect(groupOf(member)).resolves.toMatchObject({
          donor_id: linked.donor,
          needs_proof: false,
        });

        const cohorts = await rows(
          "SELECT group_id, customer_id FROM public.recurring_cohorts WHERE tenant_id = $1 ORDER BY customer_id",
          [A.tenant],
        );

        expect(cohorts).toEqual(
          [
            { group_id: guest.group, customer_id: guest.customer },
            { group_id: member.group, customer_id: member.customer },
          ].sort((a, b) => a.customer_id.localeCompare(b.customer_id)),
        );
        await expect(
          rows(
            "SELECT donor_id, customer_id FROM public.donor_provider_customers WHERE tenant_id = $1",
            [A.tenant],
          ),
        ).resolves.toEqual([
          { donor_id: linked.donor, customer_id: member.customer },
        ]);
      }));

    async function recurringLinksOf(side: Side) {
      return await rows(
        `SELECT d.id, d.amount, d.intake_format, d.is_recurring, d.recurring_interval, d.pledge_id,
                (SELECT pg_catalog.array_agg(i.invoice_id ORDER BY i.invoice_id)
                   FROM public.recurring_invoices AS i
                  WHERE i.tenant_id = d.tenant_id AND i.donation_id = d.id AND i.group_id IS NOT NULL) AS invoices
           FROM public.donations AS d
          WHERE d.tenant_id = $1
          ORDER BY d.amount`,
        [side.tenant],
      );
    }

    it("a paid invoice and an adopted one each write a line-based recurring gift with exactly one invoice link (AL-2671 FR-115)", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const c = await commitment(A, { status: "active" });

        const linked = (id: unknown, amount: string, invoice: string) => ({
          id,
          amount,
          intake_format: "line_based",
          is_recurring: true,
          recurring_interval: null,
          pledge_id: null,
          invoices: [invoice],
        });

        const collected = await paid(c);
        expect(collected.outcome).toBe("applied");

        const paidGift = linked(
          collected.donation_id,
          "7000",
          collected.invoice,
        );

        await expect(recurringLinksOf(A)).resolves.toEqual([paidGift]);

        const held = await paid(c, {
          cycle: 1,
          lines: [
            { si: lineAt(c, 0).si, amount: 6000 },
            { si: lineAt(c, 1).si, amount: 3000 },
          ],
        });

        expect(held.outcome).toBe("reconciliation");
        await expect(recurringLinksOf(A)).resolves.toEqual([paidGift]);

        const split = [
          { line_id: lineAt(c, 0).id, amount_cents: 6000 },
          { line_id: lineAt(c, 1).id, amount_cents: 3000 },
        ];

        const adopted = outcomeOf(await adoptSplit(admin, held, split));
        expect(adopted.outcome).toBe("adopted");

        const both = [
          paidGift,
          linked(adopted.donation_id, "9000", held.invoice),
        ];

        await expect(recurringLinksOf(A)).resolves.toEqual(both);

        expect(outcomeOf(await adoptSplit(admin, held, split)).outcome).toBe(
          "already_adopted",
        );
        await expect(recurringLinksOf(A)).resolves.toEqual(both);
      }));

    async function recurringGiftWriters() {
      return (
        await rows(
          `SELECT f.name
             FROM (SELECT pg_catalog.format('%I.%I', n.nspname, p.proname) AS name,
                          pg_catalog.regexp_replace(
                            pg_catalog.regexp_replace(pg_catalog.pg_get_functiondef(p.oid),
                              '/[*].*?[*]/', '', 'g'),
                            '--[^\\n]*', '', 'g') AS body
                     FROM pg_catalog.pg_proc AS p
                     JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
                    WHERE p.prokind IN ('f', 'p')
                      AND n.nspname <> 'information_schema'
                      AND n.nspname !~ '^pg_') AS f
            WHERE (f.body ~* '\\mis_recurring\\M'
                   AND f.body ~* '\\m(insert\\s+into|update|update\\s+only|merge\\s+into)\\s+("?public"?\\s*[.]\\s*)?"?donations\\M')
               OR f.body ~* '\\mnew\\s*[.]\\s*"?is_recurring"?\\s*:?='
               OR f.body ~* '\\minsert\\s+into\\s+("?public"?\\s*[.]\\s*)?"?donations"?\\s*[(]?\\s*\\m(select|values|table|with)\\M'
            ORDER BY 1`,
        )
      ).map((row) => readText(row.name));
    }

    it("only the invoice reducer's gift writer can mark a gift recurring, and only a paid or adopted invoice calls it (AL-2671 FR-115)", () =>
      inTx(db, async () => {
        await expect(recurringGiftWriters()).resolves.toEqual([
          "private.recurring_gift",
        ]);
        await expect(
          rows(
            `SELECT pg_catalog.format('%I.%I', n.nspname, p.proname) AS name
               FROM pg_catalog.pg_proc AS p
               JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
              WHERE p.prokind IN ('f', 'p')
                AND n.nspname <> 'information_schema'
                AND n.nspname !~ '^pg_'
                AND pg_catalog.format('%I.%I', n.nspname, p.proname) <> 'private.recurring_gift'
                AND pg_catalog.pg_get_functiondef(p.oid) ~* '\\mrecurring_gift\\s*[(]'
              ORDER BY 1`,
          ),
        ).resolves.toEqual([
          { name: "tenant_guard.adopt_recurring_invoice_case" },
          { name: "tenant_guard.apply_invoice" },
        ]);

        const probes = {
          fr115_a_names_the_column:
            "BEGIN INSERT INTO public.donations (tenant_id, is_recurring) SELECT NULL, true; END",
          fr115_b_names_no_column:
            "BEGIN INSERT INTO donations SELECT * FROM public.donations; END",
          fr115_c_updates:
            "BEGIN UPDATE public.donations SET is_recurring = true WHERE false; END",
          fr115_d_builds_text:
            "BEGIN EXECUTE 'INSERT INTO public.donations (is_recurring) VALUES (true)'; END",
          fr115_f_between_comments:
            "/* one */ BEGIN UPDATE ONLY public.donations SET is_recurring = true WHERE false; END /* two */",
        };

        for (const [name, body] of Object.entries(probes)) {
          await rows(
            `CREATE FUNCTION private.${name}() RETURNS void LANGUAGE plpgsql AS $probe$ ${body} $probe$`,
          );
        }

        await rows(
          "CREATE FUNCTION private.fr115_e_trigger() RETURNS trigger LANGUAGE plpgsql AS $probe$ BEGIN NEW.is_recurring := true; RETURN NEW; END $probe$",
        );
        await rows(
          `CREATE FUNCTION private.fr115_reader() RETURNS bigint LANGUAGE sql AS $probe$
             -- INSERT INTO public.donations (is_recurring)
             SELECT count(*) FROM public.donations WHERE is_recurring $probe$`,
        );

        await expect(recurringGiftWriters()).resolves.toEqual(
          [
            ...Object.keys(probes).map((name) => `private.${name}`),
            "private.fr115_e_trigger",
            "private.recurring_gift",
          ].sort(),
        );
      }));

    it("a reducer reaches only its own tenant's commitments and events", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const c = await commitment(A, { status: "active" });
        const stray = invoiceObject(c, { cycle: 1 });

        const elsewhere = await invoiceEvent(
          B,
          "invoice.paid",
          { ...stray, amount_paid: 7000 },
          paymentsOf(stray.id, sid("pi")),
        );

        expect(elsewhere.outcome).toBe("not_recurring");

        const stored = await deliver(B, "invoice.created", stray);
        const claimed = await claimEvent(db, stored.id);

        const crossed = await asService(
          "SELECT tenant_guard.apply_invoice($1::uuid, $2::uuid, $3, NULL::jsonb) AS r",
          [A.tenant, stored.id, claimed.attempt],
        );

        expect(crossed.code).toBe("42501");

        await expect(giftsOf(A)).resolves.toEqual([]);
        await expect(giftsOf(B)).resolves.toEqual([]);
        await expect(
          rows(
            "SELECT id FROM public.recurring_invoices WHERE tenant_id = ANY($1::uuid[])",
            [[A.tenant, B.tenant]],
          ),
        ).resolves.toEqual([]);
      }));
  },
);

import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  claimArgs,
  reportArgs,
} from "../../../../packages/api/src/donate/recurring-operations/run";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  enterAs,
  inTx,
  role,
  seedTwoTenants,
  storeEvent,
} from "../issue-2681/wp8a-rest1-harness";

import type { RecurringProviderAnswer } from "../../../../packages/api/src/donate/recurring-contract";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migration database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("monthly provider operations", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
  });

  async function fixture(anchorDate = new Date().toISOString().slice(0, 10)) {
    const { A, B } = await seedTwoTenants(db);
    const group = randomUUID();
    const cohort = randomUUID();
    const lines = [randomUUID(), randomUUID()];

    await db.query(
      `INSERT INTO public.recurring_groups
      (tenant_id,id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,commitment_status,commitment_revision)
      VALUES ($1,$2,$3,$4,$5,false,'usd','monthly',false,'card',false,'website',repeat('a',64),repeat('b',64),false,'pending',1)`,
      [A.tenant, group, A.entity, A.binding, A.account],
    );
    await db.query(
      `INSERT INTO public.recurring_cohorts (tenant_id,id,group_id,binding_id,provider_account_id,livemode,ctrl_state,cohort_rev)
      VALUES ($1,$2,$3,$4,$5,false,'managed',1)`,
      [A.tenant, cohort, group, A.binding, A.account],
    );
    await db.query(
      `INSERT INTO public.recurring_schedule_epochs
       (tenant_id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date)
       VALUES ($1,$2,1,'monthly','UTC',$3,extract(day FROM $3::date),$3)`,
      [A.tenant, cohort, anchorDate],
    );
    await db.query(
      `INSERT INTO public.recurring_execution_legs (tenant_id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,is_current)
      VALUES ($1,$2,1,1,$3,false,true)`,
      [A.tenant, cohort, A.account],
    );

    for (const [i, line] of lines.entries()) {
      await db.query(
        `INSERT INTO public.recurring_lines (id,tenant_id,group_id,legal_entity_id,line_num,fund_id,is_fee_cover,status)
        VALUES ($1,$2,$3,$4,$5,$6,false,'active')`,
        [line, A.tenant, group, A.entity, i + 1, A.fund],
      );
      await db.query(
        `INSERT INTO public.recurring_line_terms (tenant_id,group_id,line_id,term_rev,version_num,fund_id,is_fee_cover,amount_cents,effective_date,by_kind)
        VALUES ($1,$2,$3,1,1,$4,false,$5,current_date,'intake')`,
        [A.tenant, group, line, A.fund, 2000 + i * 1000],
      );
    }

    async function queue(
      seq: number,
      kind: string,
      params: Record<string, unknown> = {},
    ) {
      const id = randomUUID();
      await role(db, null);
      await db.query(
        `INSERT INTO public.recurring_provider_ops
        (id,tenant_id,group_id,cohort_id,binding_id,provider_account_id,livemode,cohort_seq,request_kind,idem_key,req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out)
        VALUES ($1,$2,$3,$4,$5,$6,false,$7,$8,$9,$10,repeat('c',64),'queued',0,3,now(),false)`,
        [
          id,
          A.tenant,
          group,
          cohort,
          A.binding,
          A.account,
          seq,
          kind,
          `rec:${group}:${kind}`,
          params,
        ],
      );

      return id;
    }

    const op = await queue(1, "create_subscription");

    const success: RecurringProviderAnswer = {
      result: "succeeded",
      providerObjectId: "sub_A",
      subscriptionId: "sub_A",
      productId: "prod_A",
      customerId: "cus_A",
      latestInvoiceId: "in_A",
      paymentIntentId: "pi_A",
      status: "incomplete",
      items: lines.map((lineId, i) => ({
        lineId,
        itemId: `si_${i}`,
        priceId: `price_${i}`,
      })),
    };

    return { A, B, group, cohort, lines, op, success, queue };
  }

  async function claim(id: string) {
    const args = claimArgs(id);

    await role(db, "service_role");

    const result = await db.query(
      "SELECT public.claim_recurring_op($1,$2) AS answer",
      [args.p_op, args.p_lease],
    );

    await role(db, null);

    return result.rows[0].answer;
  }

  async function report(
    id: string,
    attemptNo: number,
    result: RecurringProviderAnswer,
  ) {
    const args = reportArgs(id, attemptNo, result);

    await role(db, "service_role");

    const res = await db.query(
      "SELECT public.record_recurring_op_result($1,$2,$3) AS answer",
      [args.p_op, args.p_attempt, args.p_res],
    );

    await role(db, null);

    return res.rows[0].answer;
  }

  it("serializes two changes, retains the exact two bindings and cannot re-create a linked gift", () =>
    inTx(db, async () => {
      const { op, A, B, success, queue } = await fixture();
      const pm = await queue(2, "set_payment_method", { pm_id: "pm_A" });

      await enterAs(db, "service_role", B.tenant);
      expect(
        await attempt(db, "SELECT tenant_guard.claim_recurring_op($1,$2,120)", [
          B.tenant,
          op,
        ]),
      ).toMatchObject({ ok: false, code: "42501" });
      await enterAs(db, "service_role", A.tenant);
      expect(await claim(op)).toMatchObject({
        outcome: "claimed",
        attempt: 1,
        provider_account_id: A.account,
        request: { items: [{ amount_cents: 2000 }, { amount_cents: 3000 }] },
      });
      expect(await claim(op)).toMatchObject({ outcome: "not_due" });
      expect(await claim(pm)).toMatchObject({ outcome: "blocked" });
      expect(await report(op, 1, success)).toMatchObject({
        outcome: "linked",
        sub_id: "sub_A",
        latest_invoice_id: "in_A",
        pi_id: "pi_A",
      });
      expect(await report(op, 1, success)).toMatchObject({
        outcome: "already_linked",
      });
      expect(await claim(op)).toMatchObject({ outcome: "already_linked" });
      expect(
        (
          await db.query(
            "SELECT item_id,active_cents::int FROM public.recurring_item_bindings WHERE tenant_id=$1 ORDER BY item_id",
            [A.tenant],
          )
        ).rows,
      ).toEqual([
        { item_id: "si_0", active_cents: 2000 },
        { item_id: "si_1", active_cents: 3000 },
      ]);
      expect(await claim(pm)).toMatchObject({ outcome: "not_due" });
      await db.query(
        "UPDATE public.recurring_provider_ops SET next_at=now() WHERE id=$1",
        [pm],
      );
      expect(await claim(pm)).toMatchObject({
        outcome: "claimed",
        request: { sub_id: "sub_A", pm_id: "pm_A" },
      });
    }));

  it("carries the frozen date to a delayed first send and distinguishes an unsent retry from an uncertain one", () =>
    inTx(db, async () => {
      const anchor_date = "2024-02-29";
      const { op } = await fixture(anchor_date);
      const first = await claim(op);
      expect(first.request).toMatchObject({ anchor_date, recovering: false });
      await report(op, 1, {
        result: "not_performed",
        errorCode: "lease_budget_spent",
      });
      await db.query(
        "UPDATE public.recurring_provider_ops SET next_at=now() WHERE id=$1",
        [op],
      );
      const unsent = await claim(op);
      expect(unsent.request).toEqual(first.request);
      await report(op, 2, { result: "unknown", errorCode: "stripe_timeout" });
      await db.query(
        "UPDATE public.recurring_provider_ops SET next_at=now() WHERE id=$1",
        [op],
      );
      const retry = await claim(op);
      expect(retry.request).toEqual({ ...first.request, recovering: true });
      expect(retry.idem_key).toBe(first.idem_key);
      expect(retry.send_deadline).toBe(first.send_deadline);
    }));

  it("retains the original key across a lost lease and parks an unresolved outcome outside the safe send window", () =>
    inTx(db, async () => {
      const { op, success } = await fixture();
      const first = await claim(op);

      await db.query(
        "UPDATE public.recurring_provider_ops SET lease_at=now()-interval '1 second' WHERE id=$1",
        [op],
      );
      expect(await report(op, 1, success)).toMatchObject({
        outcome: "lease_lost",
      });
      expect(await claim(op)).toMatchObject({
        attempt: 2,
        idem_key: first.idem_key,
        request: { ...first.request, recovering: true },
        send_deadline: first.send_deadline,
      });
      expect(await report(op, 1, success)).toMatchObject({
        outcome: "lease_lost",
      });
      expect(
        await report(op, 2, { result: "unknown", errorCode: "stripe_timeout" }),
      ).toMatchObject({ status: "retry_wait" });
      await db.query(
        "UPDATE public.recurring_provider_ops SET next_at=now(),send_deadline=now() WHERE id=$1",
        [op],
      );
      expect(await claim(op)).toMatchObject({ outcome: "parked" });
      expect(
        (
          await db.query(
            "SELECT status,park_reason,unknown_out FROM public.recurring_provider_ops WHERE id=$1",
            [op],
          )
        ).rows[0],
      ).toEqual({
        status: "parked",
        park_reason: "outcome_unknown",
        unknown_out: true,
      });
    }));

  it("changes the named item and lets retry suppression through while the change is leased", () =>
    inTx(db, async () => {
      const { A, group, cohort, lines, op, success, queue } = await fixture();

      await claim(op);
      await report(op, 1, success);
      await db.query(
        `INSERT INTO public.recurring_line_terms
        (tenant_id,group_id,line_id,term_rev,version_num,fund_id,is_fee_cover,amount_cents,effective_date,by_kind)
        VALUES ($1,$2,$3,2,2,$4,false,4000,current_date+28,'donor')`,
        [A.tenant, group, lines[0], A.fund],
      );
      await db.query(
        `INSERT INTO public.recurring_invoices (tenant_id,group_id,leg_id,provider_account_id,livemode,invoice_id,due_cents,paid_cents,currency,invoice_status)
         SELECT tenant_id,$2,id,provider_account_id,false,'in_B',5000,0,'usd','payment_failed'
         FROM public.recurring_execution_legs WHERE tenant_id=$1 AND cohort_id=$3`,
        [A.tenant, group, cohort],
      );

      const update = await queue(2, "update_item_amount", { term_rev: 2 });

      const disable = await queue(3, "disable_invoice_auto_advance", {
        invoice_id: "in_B",
      });

      expect(await claim(update)).toMatchObject({
        request: {
          items: [{ line_id: lines[0], item_id: "si_0", amount_cents: 4000 }],
        },
      });
      expect(await claim(disable)).toMatchObject({ outcome: "claimed" });
      expect(
        await report(disable, 1, {
          result: "succeeded",
          providerObjectId: "in_B",
        }),
      ).toMatchObject({ status: "linked" });
      expect(
        await report(update, 1, {
          result: "succeeded",
          providerObjectId: "sub_A",
          items: [{ lineId: lines[0]!, itemId: "si_0", priceId: "price_2" }],
        }),
      ).toMatchObject({ status: "linked" });
      expect(
        (
          await db.query(
            "SELECT active_cents::int FROM public.recurring_item_bindings WHERE tenant_id=$1 ORDER BY item_id",
            [A.tenant],
          )
        ).rows,
      ).toEqual([{ active_cents: 4000 }, { active_cents: 3000 }]);
    }));

  it("parks only operations on the disconnected binding", () =>
    inTx(db, async () => {
      const { op, A, B, queue } = await fixture();

      await db.query(
        "UPDATE public.payment_account_bindings SET status='disconnected',disconnected_at=now() WHERE tenant_id=$1 AND id=$2",
        [B.tenant, B.binding],
      );
      expect(await claim(op)).toMatchObject({ outcome: "claimed" });
      await report(op, 1, {
        result: "not_performed",
        errorCode: "stripe_unreachable",
      });
      const stop = await queue(2, "cancel_subscription");
      await db.query(
        "UPDATE public.payment_account_bindings SET status='disconnected',disconnected_at=now() WHERE tenant_id=$1 AND id=$2",
        [A.tenant, A.binding],
      );
      expect(
        (
          await db.query(
            "SELECT ctrl_state FROM public.recurring_cohorts WHERE tenant_id=$1",
            [A.tenant],
          )
        ).rows[0].ctrl_state,
      ).toBe("control_lost");
      expect(
        (
          await db.query(
            "SELECT count(*)::int AS n FROM public.recurring_provider_ops WHERE tenant_id=$1 AND status='parked' AND park_reason='binding_disconnected'",
            [A.tenant],
          )
        ).rows[0].n,
      ).toBe(2);
      expect(await claim(stop)).not.toHaveProperty("outcome", "claimed");
    }));

  it("lists the exact connected invoice and permits cancellation of a suspended tenant's subscription", () =>
    inTx(db, async () => {
      const { A, op, success, queue } = await fixture();

      const event = await storeEvent(db, A, {
        type: "invoice.payment_failed",
        pi: "in_A",
      });

      const paid = await storeEvent(db, A, {
        type: "invoice.paid",
        payload: (base) => ({
          ...base,
          data: {
            object: {
              id: "in_B",
              object: "invoice",
              parent: { subscription_details: { subscription: "sub_A" } },
            },
          },
        }),
      });

      await role(db, "service_role");
      expect(
        (
          await db.query(
            "SELECT * FROM public.recurring_due_work(100) WHERE tenant_id=$1",
            [A.tenant],
          )
        ).rows,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "recurring_op", id: op }),
          expect.objectContaining({
            kind: "invoice_event",
            id: event.id,
            detail: expect.objectContaining({
              event_type: "invoice.payment_failed",
              invoice_id: "in_A",
              provider_account_id: A.account,
              has_subscription: false,
            }),
          }),
          expect.objectContaining({
            kind: "invoice_event",
            id: paid.id,
            detail: expect.objectContaining({
              event_type: "invoice.paid",
              invoice_id: "in_B",
              provider_account_id: A.account,
              has_subscription: true,
            }),
          }),
        ]),
      );
      await claim(op);
      await report(op, 1, success);
      const stop = await queue(2, "cancel_subscription");

      await db.query(
        "UPDATE public.tenants SET status='suspended' WHERE id=$1",
        [A.tenant],
      );
      expect(await claim(stop)).toMatchObject({
        outcome: "claimed",
        request: { sub_id: "sub_A" },
      });
    }));

  it("keeps the monthly event types out of the payment event slice, so a one-time gift is not starved", () =>
    inTx(db, async () => {
      const { A } = await fixture();
      const monthly = await storeEvent(db, A, { type: "invoice.paid" });

      const gift = await storeEvent(db, A, {
        type: "payment_intent.succeeded",
      });

      const other = await storeEvent(db, A, { type: "invoice.updated" });

      for (const [day, event] of [monthly, gift, other].entries()) {
        await db.query(
          "UPDATE public.stripe_connect_events SET received_at=timestamptz '2000-01-01'+make_interval(days=>$2) WHERE id=$1",
          [event.id, day],
        );
      }

      async function payments(limit: number) {
        await role(db, "service_role");

        const rows = (
          await db.query(
            "SELECT id FROM public.money_due_work($1) WHERE kind='payment_event'",
            [limit],
          )
        ).rows.map((row) => row.id);

        await role(db, null);

        return rows;
      }

      expect(await payments(1)).toEqual([gift.id]);
      expect(await payments(2)).toEqual([gift.id, other.id]);
      await role(db, "service_role");
      expect(
        (
          await db.query(
            "SELECT id FROM public.recurring_due_work(1000) WHERE tenant_id=$1 AND kind='invoice_event'",
            [A.tenant],
          )
        ).rows.map((row) => row.id),
      ).toEqual([monthly.id]);
      await role(db, null);
    }));

  it("moves an operation that cannot be claimed out of the head of the due queue", () =>
    inTx(db, async () => {
      const first = await fixture();
      const second = await fixture();

      await db.query(
        "UPDATE public.recurring_provider_ops SET status='parked',park_reason='outcome_unknown',parked_at=now(),unknown_out=true WHERE id=$1",
        [first.op],
      );

      const stuck = [
        await first.queue(2, "set_payment_method", { pm_id: "pm_A" }),
        await first.queue(3, "cancel_subscription"),
      ];

      for (const [day, id] of [...stuck, second.op].entries()) {
        await db.query(
          "UPDATE public.recurring_provider_ops SET next_at=timestamptz '2000-01-01'+make_interval(days=>$2) WHERE id=$1",
          [id, day],
        );
      }

      async function due() {
        await role(db, "service_role");

        const rows = (
          await db.query(
            "SELECT id FROM public.recurring_due_work(2) WHERE kind='recurring_op'",
          )
        ).rows.map((row) => row.id);

        await role(db, null);

        return rows;
      }

      expect(await due()).toEqual(stuck);

      for (const id of stuck) {
        expect(await claim(id)).toMatchObject({ outcome: "blocked" });
      }

      expect(await due()).toContain(second.op);
      await enterAs(db, "service_role", second.A.tenant);
      expect(await claim(second.op)).toMatchObject({ outcome: "claimed" });
      await enterAs(db, "service_role", first.A.tenant);
      await role(db, null);

      await db.query(
        "UPDATE public.tenants SET status='suspended' WHERE id=$1",
        [first.A.tenant],
      );

      const later = await first.queue(4, "update_item_amount", {
        term_rev: 1,
      });

      expect(await claim(later)).toMatchObject({ outcome: "inactive" });
      expect(await claim(later)).toMatchObject({ outcome: "not_due" });
    }));

  it("lets a donor's cancellation past an earlier parked or uncertain change, but not past one being sent", () =>
    inTx(db, async () => {
      const { op, success, queue } = await fixture();

      await claim(op);
      await report(op, 1, success);
      const change = await queue(2, "set_payment_method", { pm_id: "pm_A" });
      const stop = await queue(3, "cancel_subscription");

      await db.query(
        "UPDATE public.recurring_provider_ops SET status='sending',attempts=1,lease_at=now()+interval '1 minute' WHERE id=$1",
        [change],
      );
      expect(await claim(stop)).toMatchObject({ outcome: "blocked" });

      for (const state of [
        "status='parked',park_reason='outcome_unknown',parked_at=now(),unknown_out=true",
        "status='retry_wait',park_reason=NULL,parked_at=NULL,unknown_out=true",
      ]) {
        await db.query(
          `UPDATE public.recurring_provider_ops SET ${state},lease_at=NULL WHERE id=$1`,
          [change],
        );
        await db.query(
          "UPDATE public.recurring_provider_ops SET next_at=now() WHERE id=$1",
          [stop],
        );
        expect(await claim(stop)).toMatchObject({
          outcome: "claimed",
          request: { sub_id: "sub_A" },
        });
        await db.query(
          "UPDATE public.recurring_provider_ops SET status='queued',attempts=0,lease_at=NULL,sent_at=NULL,send_deadline=NULL WHERE id=$1",
          [stop],
        );
      }
    }));

  it("lets a cancellation past an unsent change that waits behind a parked one, and drops that change", () =>
    inTx(db, async () => {
      const { op, success, queue } = await fixture();

      await claim(op);
      await report(op, 1, success);
      const parked = await queue(2, "set_payment_method", { pm_id: "pm_A" });
      const waiting = await queue(3, "update_item_amount", { term_rev: 2 });
      const stop = await queue(4, "cancel_subscription");

      await db.query(
        "UPDATE public.recurring_provider_ops SET status='parked',park_reason='outcome_unknown',parked_at=now(),unknown_out=true,attempts=1,sent_at=now() WHERE id=$1",
        [parked],
      );

      expect(await claim(waiting)).toMatchObject({ outcome: "blocked" });
      expect(await claim(stop)).toMatchObject({
        outcome: "claimed",
        request: { sub_id: "sub_A" },
      });
      expect(
        (
          await db.query(
            "SELECT id, status FROM public.recurring_provider_ops WHERE id = ANY($1::uuid[]) ORDER BY cohort_seq",
            [[parked, waiting]],
          )
        ).rows,
      ).toEqual([
        { id: parked, status: "parked" },
        { id: waiting, status: "abandoned" },
      ]);
    }));

  it("retries a lost card update only with the same terms and key inside the original deadline", () =>
    inTx(db, async () => {
      const { op, success, queue } = await fixture();
      await claim(op);
      await report(op, 1, success);

      const id = await queue(2, "set_payment_method", {
        pm_id: "pm_A",
        setup_intent_id: "seti_A",
      });

      const first = await claim(id);
      expect(first).toMatchObject({
        outcome: "claimed",
        attempt: 1,
        request: {
          sub_id: "sub_A",
          customer_id: "cus_A",
          pm_id: "pm_A",
          setup_intent_id: "seti_A",
        },
      });
      expect(
        await report(id, 1, {
          result: "unknown",
          errorCode: "stripe_unconfirmed",
        }),
      ).toMatchObject({
        status: "retry_wait",
      });
      await db.query(
        "UPDATE public.recurring_provider_ops SET next_at=now() WHERE id=$1",
        [id],
      );
      const second = await claim(id);
      expect(second).toMatchObject({
        outcome: "claimed",
        attempt: 2,
        provider_account_id: first.provider_account_id,
        idem_key: first.idem_key,
        send_deadline: first.send_deadline,
      });
      expect(second.request).toEqual(first.request);
      await report(id, 2, {
        result: "not_performed",
        errorCode: "lease_budget_spent",
      });
      await db.query(
        "UPDATE public.recurring_provider_ops SET next_at=now(), send_deadline=now() WHERE id=$1",
        [id],
      );
      expect(await claim(id)).toMatchObject({ outcome: "parked" });

      const row = await db.query(
        "SELECT attempts, unknown_out, park_reason FROM public.recurring_provider_ops WHERE id=$1",
        [id],
      );

      expect(row.rows).toEqual([
        { attempts: 2, unknown_out: true, park_reason: "outcome_unknown" },
      ]);
    }));

  it("sends a card change with the gift's own customer and the stored setup, and a refused one never blocks the next operation", () =>
    inTx(db, async () => {
      const { op, success, queue } = await fixture();

      await claim(op);
      await report(op, 1, success);

      const card = await queue(2, "set_payment_method", {
        pm_id: "pm_A",
        setup_intent_id: "seti_A",
        customer_id: "cus_Caller",
      });

      const stop = await queue(3, "cancel_subscription");

      expect(await claim(card)).toMatchObject({
        outcome: "claimed",
        request: {
          sub_id: "sub_A",
          customer_id: "cus_A",
          setup_intent_id: "seti_A",
          pm_id: "pm_A",
        },
      });
      expect(
        await report(card, 1, {
          result: "refused",
          errorCode: "setup_unverified",
        }),
      ).toMatchObject({ status: "refused" });
      expect(await claim(stop)).toMatchObject({ outcome: "claimed" });
    }));
});

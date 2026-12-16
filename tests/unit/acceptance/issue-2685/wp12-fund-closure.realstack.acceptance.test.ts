import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { rpcErrorResponse } from "../../../../packages/api/src/admin/funds/contract";
import { recurringCommand } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";
import {
  claimArgs,
  reportArgs,
} from "../../../../packages/api/src/donate/recurring-operations/run";
import {
  invoiceApplyArgs,
  subscriptionApplyArgs,
} from "../../../../packages/api/src/stripe/payment-event-types";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  admitHosts,
  asCaller,
  attempt,
  blockedBy,
  claimEvent,
  inTx,
  outcomeOf,
  paymentIntent,
  pidOf,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  uniqueEmail,
} from "../issue-2681/wp8a-rest2a-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migration database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

const providerId = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

async function service(
  client: pg.Client,
  name: string,
  args: Record<string, unknown>,
) {
  const values = Object.entries(args);
  const params = values.map(([key], i) => `${key} => $${i + 1}`).join(",");
  await role(client, null);
  await client.query("SELECT set_config('app.current_tenant_id','',true)");
  await role(client, "service_role");

  const result = await attempt(
    client,
    `SELECT public.${name}(${params}) AS r`,
    values.map(([, value]) =>
      value !== null && typeof value === "object"
        ? JSON.stringify(value)
        : value,
    ),
  );

  await role(client, null);

  return result;
}

describe.skipIf(!ADMIN_URL)(
  "closing an organization fund with monthly gifts",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    async function setup() {
      const { A, B } = await seedTwoTenants(db);
      const { site } = await admitHosts(db, A);
      const admin = await staff(db, A, "admin");
      const fund = randomUUID();

      await db.query(
        `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, fund_kind, public_visibility, shortcut_rank)
       VALUES ($1, $2, $3, 'Relief', 'organization', 'listed', 1)`,
        [fund, A.tenant, A.entity],
      );

      const close = (client: pg.Client, id = fund) =>
        asCaller(
          client,
          admin,
          "SELECT public.close_organization_fund($1,$2,'Program ending') AS r",
          [A.tenant, id],
        );

      function checkout(client: pg.Client, split = false) {
        const lines = [{ fundId: fund, amountCents: 4317 }];

        if (split) {
          lines.unshift({ fundId: A.fund, amountCents: 1273 });
        }

        const { fn, args } = recurringCommand(
          site,
          {
            key: randomUUID(),
            surface: "website",
            mode: "guest",
            cadence: "monthly",
            anchorDate: new Date().toISOString().slice(0, 10),
            paymentMethod: "card",
            isAnonymous: false,
            coverFees: false,
            lines,
            contact: {
              email: uniqueEmail(),
              firstName: "Alex",
              lastName: "River",
            },
            challengeToken: "test",
          },
          null,
        );

        return service(client, fn, args);
      }

      return { A, B, admin, fund, close, checkout };
    }

    async function subscription() {
      const fx = await setup();
      const gift = outcomeOf(await fx.checkout(db));
      const op = gift.op_id as string;
      const sub = providerId("sub");
      const item = providerId("si");
      const customer = providerId("cus");

      const claim = outcomeOf(
        await service(db, "claim_recurring_op", claimArgs(op)),
      );

      const request = claim.request as { items: { line_id: string }[] };

      const report = reportArgs(op, claim.attempt as number, {
        result: "succeeded",
        providerObjectId: sub,
        subscriptionId: sub,
        customerId: customer,
        productId: providerId("prod"),
        latestInvoiceId: providerId("in"),
        status: "incomplete",
        items: [
          {
            lineId: request.items[0]!.line_id,
            itemId: item,
            priceId: providerId("price"),
          },
        ],
      });

      expect(
        outcomeOf(await service(db, "record_recurring_op_result", report)),
      ).toMatchObject({ status: "linked" });

      async function state(status: string, created?: number) {
        const event = await storeEvent(db, fx.A, {
          created,
          type:
            status === "canceled"
              ? "customer.subscription.deleted"
              : "customer.subscription.updated",
          payload: (e) => ({
            ...e,
            data: { object: { id: sub, object: "subscription", status } },
          }),
        });

        const claimed = await claimEvent(db, event.id);

        return outcomeOf(
          await service(
            db,
            "apply_subscription_state",
            subscriptionApplyArgs(event.id, claimed.attempt as number),
          ),
        );
      }

      return { ...fx, gift, state, sub, item, customer };
    }

    it("keeps the pinned fund open and guides staff without changing a pending split gift or queuing a stop", () =>
      inTx(db, async () => {
        const { A, B, admin, fund, checkout, close } = await setup();
        const gift = outcomeOf(await checkout(db, true));
        expect(await close(db, B.fund)).toMatchObject({ code: "P0002" });

        const unrelated = outcomeOf(
          await asCaller(
            db,
            admin,
            "SELECT public.create_organization_fund($1,$2,'Other program','unrestricted','listed',NULL) AS r",
            [A.tenant, A.entity],
          ),
        );

        expect(
          outcomeOf(await close(db, unrelated.id as string)).is_active,
        ).toBe(false);

        const refusal = await close(db);
        expect(refusal).toMatchObject({ ok: false, code: "23514" });

        const response = rpcErrorResponse(
          { code: refusal.code, message: refusal.message ?? "" },
          "Could not close fund.",
          "request",
        );

        expect(response.status).toBe(409);
        const { error } = await response.json();
        expect(error).toMatch(/monthly gift/i);
        expect(error).toMatch(/donor/i);
        expect(error).toMatch(/confirm.*stop/i);

        const { rows } = await db.query(
          `SELECT f.is_active,f.shortcut_rank,g.commitment_status AS status,g.commitment_revision AS revision,o.request_kind,o.status AS operation,
            (SELECT count(*)::int FROM public.audit_logs a WHERE a.tenant_id=f.tenant_id
             AND a.action='organization_fund_closed' AND a.resource_id=f.id::text) AS closures
         FROM public.funds f JOIN public.recurring_groups g ON g.tenant_id=f.tenant_id
         JOIN public.recurring_provider_ops o ON o.tenant_id=g.tenant_id AND o.group_id=g.id
         WHERE f.tenant_id=$1 AND f.id=$2 AND g.id=$3`,
          [A.tenant, fund, gift.group_id],
        );

        expect(rows).toEqual([
          {
            is_active: true,
            shortcut_rank: 1,
            status: "pending",
            revision: 1,
            request_kind: "create_subscription",
            operation: "queued",
            closures: 0,
          },
        ]);
      }));

    it("blocks active, past-due and stop-pending commitments until the subscription stop is confirmed", () =>
      inTx(db, async () => {
        const { A, admin, close, checkout, gift, state, sub } =
          await subscription();

        expect(await state("active")).toMatchObject({ status: "active" });
        expect(await close(db)).toMatchObject({ code: "23514" });
        expect(await state("past_due")).toMatchObject({ status: "past_due" });
        expect(await close(db)).toMatchObject({ code: "23514" });

        const stop = outcomeOf(
          await asCaller(
            db,
            admin,
            "SELECT public.cancel_recurring_staff($1,$2,'Donor requested stop',3,$3) AS r",
            [A.tenant, gift.group_id, randomUUID()],
          ),
        );

        expect(stop.status).toBe("stop_pending");
        expect(await close(db)).toMatchObject({ code: "23514" });

        const op = stop.op_id as string;

        const claim = outcomeOf(
          await service(db, "claim_recurring_op", claimArgs(op)),
        );

        const report = reportArgs(op, claim.attempt as number, {
          result: "succeeded",
          providerObjectId: sub,
        });

        expect(
          outcomeOf(await service(db, "record_recurring_op_result", report)),
        ).toMatchObject({ status: "linked" });
        expect(await close(db)).toMatchObject({ code: "23514" });
        expect(await state("canceled")).toMatchObject({ status: "cancelled" });
        expect(outcomeOf(await close(db))).toMatchObject({
          is_active: false,
          pin_removed: true,
        });
        expect(await checkout(db)).toMatchObject({
          code: "22023",
          message: "target_not_found",
        });
      }));

    it("will not treat an unpaid subscription or a still-payable renewal as proof that collection stopped", () =>
      inTx(db, async () => {
        const { A, gift, state, close } = await subscription();
        await state("active");
        expect(await state("unpaid")).toMatchObject({ status: "cancelled" });
        expect(await close(db)).toMatchObject({ code: "23514" });
        await state("canceled");

        const invoice = providerId("in");

        await db.query(
          `INSERT INTO public.recurring_invoices (tenant_id,group_id,leg_id,provider_account_id,livemode,invoice_id,reason,due_cents,paid_cents,currency,invoice_status)
         SELECT tenant_id,$2,id,provider_account_id,livemode,$3,'subscription_cycle',4317,0,'usd','open'
         FROM public.recurring_execution_legs WHERE tenant_id=$1 AND cohort_id=$4`,
          [A.tenant, gift.group_id, invoice, gift.cohort_id],
        );

        expect(await close(db)).toMatchObject({ code: "23514" });

        await db.query(
          "UPDATE public.recurring_invoices SET invoice_status='void' WHERE tenant_id=$1 AND invoice_id=$2",
          [A.tenant, invoice],
        );

        expect(outcomeOf(await close(db)).is_active).toBe(false);
      }));

    it("distinguishes an uncertain create from a confirmed no-effect refusal even for a never-started gift", () =>
      inTx(db, async () => {
        const { A, close, checkout } = await setup();
        const gift = outcomeOf(await checkout(db));

        await db.query(
          "UPDATE public.recurring_groups SET commitment_status='not_started' WHERE tenant_id=$1 AND id=$2",
          [A.tenant, gift.group_id],
        );

        expect(await close(db)).toMatchObject({ code: "23514" });

        await db.query(
          "UPDATE public.recurring_provider_ops SET status='dead_letter',unknown_out=true WHERE tenant_id=$1 AND id=$2",
          [A.tenant, gift.op_id],
        );

        expect(await close(db)).toMatchObject({ code: "23514" });

        await db.query(
          "UPDATE public.recurring_provider_ops SET status='refused',unknown_out=false WHERE tenant_id=$1 AND id=$2",
          [A.tenant, gift.op_id],
        );

        expect(outcomeOf(await close(db)).is_active).toBe(false);
      }));

    it("permits closure after the first invoice expires", () =>
      inTx(db, async () => {
        const { state, close } = await subscription();
        expect(await state("incomplete_expired")).toMatchObject({
          status: "not_started",
        });
        expect(outcomeOf(await close(db)).is_active).toBe(false);
      }));

    it("keeps a collected renewal on its original fund when evidence arrives after cancellation and closure", () =>
      inTx(db, async () => {
        const { A, fund, state, close, sub, customer, item, gift } =
          await subscription();

        const anchor = Date.parse(`${gift.anchor_date}T00:00:00Z`) / 1000;
        await state("active", anchor + 60);

        const invoice = providerId("in");
        const pi = paymentIntent();
        const start = anchor + 31 * 86_400;

        const object = {
          id: invoice,
          object: "invoice",
          customer,
          livemode: false,
          billing_reason: "subscription_cycle",
          amount_due: 4317,
          amount_paid: 4317,
          currency: "usd",
          created: start,
          parent: { subscription_details: { subscription: sub } },
          lines: {
            has_more: false,
            data: [
              {
                amount: 4317,
                currency: "usd",
                period: { start, end: start + 30 * 86_400 },
                parent: {
                  subscription_item_details: { subscription_item: item },
                },
              },
            ],
          },
        };

        await state("canceled", start + 60);
        expect(outcomeOf(await close(db)).is_active).toBe(false);

        const event = await storeEvent(db, A, {
          type: "invoice.paid",
          created: start,
          payload: (e) => ({ ...e, data: { object } }),
        });

        const claimed = await claimEvent(db, event.id);

        const args = invoiceApplyArgs(event.id, claimed.attempt as number, {
          id: invoice,
          object: "invoice",
          payments: {
            object: "list",
            has_more: false,
            data: [
              {
                id: providerId("inpay"),
                object: "invoice_payment",
                status: "paid",
                payment: { type: "payment_intent", payment_intent: pi },
              },
            ],
          },
        });

        const payment = outcomeOf(await service(db, "apply_invoice", args));
        expect(payment.outcome).toBe("applied");
        expect(
          outcomeOf(await service(db, "apply_invoice", args)).donation_id,
        ).toBe(payment.donation_id);

        const { rows } = await db.query(
          `SELECT a.fund_id,a.amount::int,g.commitment_status AS status,i.pi_id FROM public.recurring_invoices i
         JOIN public.recurring_groups g ON g.tenant_id=i.tenant_id AND g.id=i.group_id
         JOIN public.staged_gifts s ON s.tenant_id=i.tenant_id AND s.donation_id=i.donation_id
         JOIN public.staged_gift_allocations a ON a.tenant_id=s.tenant_id AND a.staged_gift_id=s.id
         WHERE i.tenant_id=$1 AND i.invoice_id=$2`,
          [A.tenant, invoice],
        );

        expect(rows).toEqual([
          { fund_id: fund, amount: 4317, status: "cancelled", pi_id: pi },
        ]);
      }));

    it("serializes checkout and closure in both orders and rechecks eligibility after waiting", async () => {
      const other = new pg.Client({ connectionString: ADMIN_URL });
      await other.connect();

      try {
        const waiter = await pidOf(other);
        const { A, fund, checkout, close } = await setup();
        await db.query("BEGIN");
        const gift = outcomeOf(await checkout(db));
        await other.query("BEGIN");

        const edit = await attempt(
          other,
          "SELECT id FROM public.funds WHERE tenant_id=$1 AND id=$2 FOR NO KEY UPDATE NOWAIT",
          [A.tenant, fund],
        );

        await other.query("ROLLBACK");
        await other.query("BEGIN");

        const closing = close(other);
        const closeWaited = await blockedBy(db, waiter);
        await db.query("COMMIT");
        const refused = await closing;
        await other.query("ROLLBACK");

        await db.query("BEGIN");
        await db.query(
          "UPDATE public.recurring_provider_ops SET status='refused' WHERE tenant_id=$1 AND id=$2",
          [A.tenant, gift.op_id],
        );
        await db.query(
          "UPDATE public.recurring_groups SET commitment_status='not_started' WHERE tenant_id=$1 AND id=$2",
          [A.tenant, gift.group_id],
        );
        expect(outcomeOf(await close(db)).is_active).toBe(false);
        await other.query("BEGIN");

        const starting = checkout(other);
        const checkoutWaited = await blockedBy(db, waiter);
        await db.query("COMMIT");
        const rejected = await starting;
        expect(closeWaited).toBe(true);
        expect(checkoutWaited).toBe(true);
        expect(rejected).toMatchObject({
          code: "22023",
          message: "target_not_found",
        });
        expect.soft(refused).toMatchObject({ code: "23514" });
        expect(edit).toMatchObject({ code: "55P03" });
      } finally {
        await db.query("ROLLBACK");
        await other.end();
      }
    }, 20_000);
  },
);

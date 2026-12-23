import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readInteger, readText } from "../../../fixtures/pg-results";
import { isObject, isString } from "../../helpers/workflow-values";
import { creation } from "../../../../packages/api/src/donate/recurring-operations/contract";
import { firstMonthlyCheckout } from "./monthly-checkout-fixture";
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
import { donorAssignment } from "../issue-2671/n5-2-signed-in-checkout-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  admitHosts,
  asCaller,
  attempt,
  blockedBy,
  claimEvent,
  endClean,
  feeFund,
  inTx,
  outcomeOf,
  paymentIntent,
  person,
  pidOf,
  requiredFixture,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  uniqueEmail,
  worker,
} from "../issue-2681/wp8a-rest2a-harness";

import type { RpcFunctionName } from "@asym/database/types";
import type { RecurringRpcArgs } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

type GiftPlan = "single" | "split" | "covered";

const OTHER_KINDS = ["missionary", "project", "campaign", "other"] as const;

type FundKind = "organization" | (typeof OTHER_KINDS)[number];

const providerId = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

async function service(
  client: Client,
  name: RpcFunctionName,
  args: RecurringRpcArgs,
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
      isObject(value) ? JSON.stringify(value) : value,
    ),
  );

  await role(client, null);

  return result;
}

describe.skipIf(!ADMIN_URL)("closing a fund with monthly gifts", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(async () => {
    await db.connect();
  });

  afterAll(() => endClean(db));

  async function setup(amountCents = 4317, kind: FundKind = "organization") {
    const { A, B } = await seedTwoTenants(db);
    const { site } = await admitHosts(db, A);
    const admin = await staff(db, A, "admin");
    const fund = randomUUID();

    await db.query(
      `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, fund_kind, public_visibility, shortcut_rank, missionary_id)
       VALUES ($1, $2, $3, 'Relief', $4, 'listed', $5, $6)`,
      [
        fund,
        A.tenant,
        A.entity,
        kind,
        kind === "organization" ? 1 : null,
        kind === "missionary" ? await worker(db, A, "standard") : null,
      ],
    );

    const close = (client: Client, id: string = fund) =>
      asCaller(
        client,
        admin,
        "SELECT public.close_organization_fund($1,$2,'Program ending') AS r",
        [A.tenant, id],
      );

    async function checkout(client: Client, plan: GiftPlan = "single") {
      const key = randomUUID();
      const email = uniqueEmail();
      const target = { fundId: fund, amountCents };

      const { result } = await firstMonthlyCheckout(client, (anchorDate) => {
        const { fn, args } = recurringCommand(
          site,
          {
            key,
            surface: "website",
            mode: "guest",
            cadence: "monthly",
            anchorDate,
            paymentMethod: "card",
            isAnonymous: false,
            coverFees: plan === "covered",
            lines:
              plan === "split"
                ? [{ fundId: A.fund, amountCents: 1273 }, target]
                : [target],
            contact: {
              email,
              firstName: "Alex",
              lastName: "River",
            },
            challengeToken: "test",
          },
          null,
        );

        return service(client, fn, args);
      });

      return result;
    }

    return { A, B, admin, fund, close, checkout };
  }

  async function subscription(
    amountCents = 4317,
    plan: GiftPlan = "single",
    kind: FundKind = "organization",
  ) {
    const fx = await setup(amountCents, kind);
    const feeTarget = plan === "covered" ? await feeFund(db, fx.A) : null;
    const gift = outcomeOf(await fx.checkout(db, plan));
    const op = readText(gift.op_id);
    const sub = providerId("sub");
    const customer = providerId("cus");

    const claim = outcomeOf(
      await service(db, "claim_recurring_op", claimArgs(op)),
    );

    const request = creation.pick({ items: true }).parse(claim.request);

    const items = request.items.map(({ line_id }) => ({
      lineId: line_id,
      itemId: providerId("si"),
      priceId: providerId("price"),
    }));

    const report = reportArgs(op, readInteger(claim.attempt), {
      result: "succeeded",
      providerObjectId: sub,
      subscriptionId: sub,
      customerId: customer,
      productId: providerId("prod"),
      latestInvoiceId: providerId("in"),
      status: "incomplete",
      items,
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
          subscriptionApplyArgs(event.id, readInteger(claimed.attempt)),
        ),
      );
    }

    async function renewal(
      start: number,
      amounts: number[],
      options: {
        paidAt?: number;
        reportedAt?: number;
        unbound?: boolean;
        more?: boolean;
      } = {},
    ) {
      const invoice = providerId("in");
      const pi = paymentIntent();
      const paid = amounts.reduce((sum, amount) => sum + amount, 0);

      const object = {
        id: invoice,
        object: "invoice",
        customer,
        livemode: false,
        billing_reason: "subscription_cycle",
        amount_due: paid,
        amount_paid: paid,
        currency: "usd",
        created: start,
        status_transitions: { paid_at: options.paidAt },
        parent: { subscription_details: { subscription: sub } },
        lines: {
          has_more: options.more ?? false,
          data: amounts.map((amount, index) => ({
            amount,
            currency: "usd",
            period: { start, end: start + 30 * 86_400 },
            parent: {
              subscription_item_details: {
                subscription_item: options.unbound
                  ? providerId("si")
                  : requiredFixture(items[index]).itemId,
              },
            },
          })),
        },
      };

      const event = await storeEvent(db, fx.A, {
        type: "invoice.paid",
        created: options.reportedAt ?? start,
        payload: (e) => ({ ...e, data: { object } }),
      });

      const claimed = await claimEvent(db, event.id);

      const args = invoiceApplyArgs(event.id, readInteger(claimed.attempt), {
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

      const adopt = (allocation = amounts) =>
        asCaller(
          db,
          fx.admin,
          "SELECT public.adopt_recurring_invoice_case($1,$2,$3,'Verified invoice items') AS r",
          [
            fx.A.tenant,
            payment.case_id,
            JSON.stringify(
              allocation.map((amount, index) => ({
                line_id: requiredFixture(items[index]).lineId,
                amount_cents: amount,
              })),
            ),
          ],
        );

      return { invoice, pi, args, payment, adopt };
    }

    async function recordStop(stopOp: string) {
      const stopClaim = outcomeOf(
        await service(db, "claim_recurring_op", claimArgs(stopOp)),
      );

      const stopReport = reportArgs(stopOp, readInteger(stopClaim.attempt), {
        result: "succeeded",
        providerObjectId: sub,
        status: "canceled",
      });

      expect(
        outcomeOf(await service(db, "record_recurring_op_result", stopReport)),
      ).toMatchObject({ status: "linked" });
    }

    return { ...fx, gift, state, recordStop, renewal, feeTarget };
  }

  async function closedSubscription(
    plan: GiftPlan = "single",
    visibility: "listed" | "hidden" = "listed",
    kind: FundKind = "organization",
  ) {
    const fx = await subscription(5000, plan, kind);
    const start = Math.floor(Date.now() / 1000) - 120;
    await fx.state("active", start - 60);
    await expect(fx.state("canceled", start + 60)).resolves.toMatchObject({
      status: "cancelled",
    });

    if (visibility === "hidden") {
      outcomeOf(
        await asCaller(
          db,
          fx.admin,
          "SELECT public.set_organization_fund_visibility($1,$2,'hidden','Appeal ended') AS r",
          [fx.A.tenant, fx.fund],
        ),
      );
    }

    const fund = await db.query(
      "SELECT public_visibility FROM public.funds WHERE tenant_id=$1 AND id=$2",
      [fx.A.tenant, fx.fund],
    );

    expect(fund.rows).toEqual([{ public_visibility: visibility }]);
    expect(outcomeOf(await fx.close(db)).is_active).toBe(false);

    return { ...fx, start };
  }

  it("keeps the pinned fund open and guides staff without changing a pending split gift or queuing a stop", () =>
    inTx(db, async () => {
      const { A, B, admin, fund, checkout, close } = await setup();
      const gift = outcomeOf(await checkout(db, "split"));
      await expect(close(db, B.fund)).resolves.toMatchObject({
        code: "P0002",
      });

      const unrelated = outcomeOf(
        await asCaller(
          db,
          admin,
          "SELECT public.create_organization_fund($1,$2,'Other program','unrestricted','listed',NULL) AS r",
          [A.tenant, A.entity],
        ),
      );

      expect(outcomeOf(await close(db, readText(unrelated.id))).is_active).toBe(
        false,
      );

      const refusal = await close(db);
      expect(refusal).toMatchObject({ ok: false, code: "23514" });

      const response = rpcErrorResponse(
        { code: refusal.code, message: refusal.message ?? "" },
        "Could not close fund.",
        "request",
      );

      expect(response.status).toBe(409);

      const { error } = z
        .object({ error: z.string() })
        .parse(await response.json());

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

  it("AL-696: lets staff change the fund's code until a monthly sign-up names the fund", () =>
    inTx(db, async () => {
      const { A, admin, fund, checkout } = await setup();

      const setCode = (code: string) =>
        asCaller(
          db,
          admin,
          "SELECT public.set_organization_fund_code($1,$2,$3) AS r",
          [A.tenant, fund, code],
        );

      await expect(setCode("relief")).resolves.toMatchObject({ ok: true });
      outcomeOf(await checkout(db));
      await expect(setCode("relief-2027")).resolves.toMatchObject({
        ok: false,
        code: "23514",
        hint: "fund_code_fixed",
      });
    }));

  it("blocks active, past-due and stop-pending commitments until the subscription stop is confirmed", () =>
    inTx(db, async () => {
      const { A, admin, close, checkout, gift, state, recordStop } =
        await subscription();

      await expect(state("active")).resolves.toMatchObject({
        status: "active",
      });
      await expect(close(db)).resolves.toMatchObject({ code: "23514" });
      await expect(state("past_due")).resolves.toMatchObject({
        status: "past_due",
      });
      await expect(close(db)).resolves.toMatchObject({ code: "23514" });

      const stop = outcomeOf(
        await asCaller(
          db,
          admin,
          "SELECT public.cancel_recurring_staff($1,$2,'Donor requested stop',3,$3) AS r",
          [A.tenant, gift.group_id, randomUUID()],
        ),
      );

      expect(stop.status).toBe("stop_pending");
      await expect(close(db)).resolves.toMatchObject({ code: "23514" });

      await recordStop(readText(stop.op_id));
      expect(outcomeOf(await close(db))).toMatchObject({
        is_active: false,
        pin_removed: true,
      });
      await expect(state("canceled")).resolves.toMatchObject({
        status: "cancelled",
      });
      await expect(checkout(db)).resolves.toMatchObject({
        code: "22023",
        message: "target_not_found",
      });
    }));

  it("will not treat an unpaid subscription or a still-payable renewal as proof that collection stopped", () =>
    inTx(db, async () => {
      const { A, gift, state, close } = await subscription();
      await state("active");
      await expect(state("unpaid")).resolves.toMatchObject({
        status: "cancelled",
      });
      await expect(close(db)).resolves.toMatchObject({ code: "23514" });
      await state("canceled");

      const invoice = providerId("in");

      await db.query(
        `INSERT INTO public.recurring_invoices (tenant_id,group_id,leg_id,provider_account_id,livemode,invoice_id,reason,due_cents,paid_cents,currency,invoice_status)
         SELECT tenant_id,$2,id,provider_account_id,livemode,$3,'subscription_cycle',4317,0,'usd','open'
         FROM public.recurring_execution_legs WHERE tenant_id=$1 AND cohort_id=$4`,
        [A.tenant, gift.group_id, invoice, gift.cohort_id],
      );

      await expect(close(db)).resolves.toMatchObject({ code: "23514" });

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

      await expect(close(db)).resolves.toMatchObject({ code: "23514" });

      await db.query(
        "UPDATE public.recurring_provider_ops SET status='dead_letter',unknown_out=true WHERE tenant_id=$1 AND id=$2",
        [A.tenant, gift.op_id],
      );

      await expect(close(db)).resolves.toMatchObject({ code: "23514" });

      await db.query(
        "UPDATE public.recurring_provider_ops SET status='refused',unknown_out=false WHERE tenant_id=$1 AND id=$2",
        [A.tenant, gift.op_id],
      );

      expect(outcomeOf(await close(db)).is_active).toBe(false);
    }));

  it("permits closure after the first invoice expires", () =>
    inTx(db, async () => {
      const { state, close } = await subscription();
      await expect(state("incomplete_expired")).resolves.toMatchObject({
        status: "not_started",
      });
      expect(outcomeOf(await close(db)).is_active).toBe(false);
    }));

  it("keeps a collected renewal on its original fund when evidence arrives after cancellation and closure", () =>
    inTx(db, async () => {
      const { A, fund, state, close, renewal, gift } = await subscription();

      if (!isString(gift.anchor_date)) {
        throw new TypeError(
          "Expected the monthly gift to have an anchor date.",
        );
      }

      const anchor = Date.parse(`${gift.anchor_date}T00:00:00Z`) / 1000;
      await state("active", anchor + 60);

      const start = anchor + 31 * 86_400;

      await state("canceled", start + 60);
      expect(outcomeOf(await close(db)).is_active).toBe(false);

      const { invoice, pi, args, payment } = await renewal(start, [4317]);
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

  it("keeps the fund open after cancellation until staff adopt the collected $45 of a $50 renewal", () =>
    inTx(db, async () => {
      const { A, gift, state, close, recordStop, renewal } =
        await subscription(5000);

      const start = Math.floor(Date.now() / 1000) - 120;
      await state("active", start - 60);
      const { payment, adopt } = await renewal(start, [4500]);
      expect(payment.outcome).toBe("reconciliation");
      const { user } = await person(db, A, {});
      const assignment = await donorAssignment(db, A.tenant, user);
      await db.query(
        `INSERT INTO public.account_links (tenant_id,user_id,party_id,linked_via)
           SELECT tenant_id,$3,party_id,'account_claim' FROM public.recurring_groups
           WHERE tenant_id=$1 AND id=$2`,
        [A.tenant, gift.group_id, user],
      );

      const stop = outcomeOf(
        await asCaller(
          db,
          { user, assignment, tenant: A.tenant },
          "SELECT public.cancel_recurring($1,$2,2,$3) AS r",
          [A.tenant, gift.group_id, randomUUID()],
        ),
      );

      expect(stop.status).toBe("stop_pending");
      await recordStop(readText(stop.op_id));
      await expect(state("canceled", start + 60)).resolves.toMatchObject({
        status: "cancelled",
      });
      expect(
        (
          await db.query(
            `SELECT c.expected_cents::int,c.paid_cents::int,c.resolved_at,i.donation_id
           FROM public.recurring_invoice_cases c JOIN public.recurring_invoices i
             ON i.tenant_id=c.tenant_id AND i.id=c.inv_row_id
           WHERE c.tenant_id=$1 AND c.id=$2`,
            [A.tenant, payment.case_id],
          )
        ).rows,
      ).toEqual([
        {
          expected_cents: 5000,
          paid_cents: 4500,
          resolved_at: null,
          donation_id: null,
        },
      ]);
      const refusal = await close(db);
      const collected: unknown = expect.stringMatching(/collected/i);
      expect(refusal).toMatchObject({
        ok: false,
        code: "23514",
        message: collected,
      });
      const first = outcomeOf(await adopt());
      expect(first.outcome).toBe("adopted");
      expect(outcomeOf(await close(db))).toMatchObject({
        is_active: false,
        pin_removed: true,
      });
      expect(outcomeOf(await adopt())).toMatchObject({
        outcome: "already_adopted",
        donation_id: first.donation_id,
        staged_gift_id: first.staged_gift_id,
      });
    }));

  it("adopts a proven pre-closure short payment once on its original designation when reported late", () =>
    inTx(db, async () => {
      const { A, fund, start, renewal, checkout } = await closedSubscription();

      const { payment, adopt, pi } = await renewal(start, [4500], {
        paidAt: start,
        reportedAt: start + 180,
      });

      expect(payment.outcome).toBe("reconciliation");
      const first = outcomeOf(await adopt());
      expect(first.outcome).toBe("adopted");
      expect(outcomeOf(await adopt())).toMatchObject({
        outcome: "already_adopted",
        donation_id: first.donation_id,
        staged_gift_id: first.staged_gift_id,
      });
      expect(
        (
          await db.query(
            `SELECT d.fund_id,d.amount::int,a.fund_id AS staged_fund,a.amount::int AS staged_amount,s.stripe_payment_intent_id
           FROM public.donation_intake_lines d JOIN public.staged_gifts s
             ON s.tenant_id=d.tenant_id AND s.donation_id=d.donation_id
           JOIN public.staged_gift_allocations a ON a.tenant_id=s.tenant_id AND a.staged_gift_id=s.id
           WHERE d.tenant_id=$1 AND d.donation_id=$2`,
            [A.tenant, first.donation_id],
          )
        ).rows,
      ).toEqual([
        {
          fund_id: fund,
          amount: 4500,
          staged_fund: fund,
          staged_amount: 4500,
          stripe_payment_intent_id: pi,
        },
      ]);
      await expect(checkout(db)).resolves.toMatchObject({
        code: "22023",
        message: "target_not_found",
      });
    }));

  it.each(["listed", "hidden"] as const)(
    "keeps the proven fee separate on a late payment for a %s fund closed after collection",
    (visibility) =>
      inTx(db, async () => {
        const { A, fund, start, renewal, feeTarget } = await closedSubscription(
          "covered",
          visibility,
        );

        const { payment, adopt } = await renewal(start, [4900, 180], {
          paidAt: start,
          reportedAt: start + 180,
        });

        expect(payment.outcome).toBe("reconciliation");
        await expect(adopt([5080])).resolves.toMatchObject({
          ok: false,
          code: "22023",
        });
        await expect(adopt([5000, 80])).resolves.toMatchObject({
          ok: false,
          code: "22023",
        });

        const first = outcomeOf(await adopt());
        expect(first.outcome).toBe("adopted");
        expect(outcomeOf(await adopt())).toMatchObject({
          outcome: "already_adopted",
          donation_id: first.donation_id,
          staged_gift_id: first.staged_gift_id,
        });

        const lines = await db.query<{
          source: string;
          fund_id: string;
          is_fee_cover: boolean;
          amount: number;
        }>(
          `SELECT 'intake' AS source, fund_id, is_fee_cover, amount::int
             FROM public.donation_intake_lines WHERE tenant_id=$1 AND donation_id=$2
           UNION ALL
           SELECT 'staged', fund_id, is_fee_cover, amount::int
             FROM public.staged_gift_allocations WHERE tenant_id=$1 AND staged_gift_id=$3
           ORDER BY source, is_fee_cover`,
          [A.tenant, first.donation_id, first.staged_gift_id],
        );

        expect(lines.rows).toEqual([
          {
            source: "intake",
            fund_id: fund,
            is_fee_cover: false,
            amount: 4900,
          },
          {
            source: "intake",
            fund_id: feeTarget,
            is_fee_cover: true,
            amount: 180,
          },
          {
            source: "staged",
            fund_id: fund,
            is_fee_cover: false,
            amount: 4900,
          },
          {
            source: "staged",
            fund_id: feeTarget,
            is_fee_cover: true,
            amount: 180,
          },
        ]);
      }),
  );

  it("accepts only the bound invoice split when a late payment includes a closed fund", () =>
    inTx(db, async () => {
      const { start, renewal } = await closedSubscription("split");
      const { payment, adopt } = await renewal(start, [1273, 4500]);
      expect(payment.outcome).toBe("reconciliation");
      await expect(adopt([773, 5000])).resolves.toMatchObject({
        ok: false,
        code: "22023",
      });
      expect(outcomeOf(await adopt()).outcome).toBe("adopted");
    }));

  it.each([
    "post-closure payment",
    "unknown item",
    "incomplete items",
  ] as const)(
    "keeps a %s in review instead of adopting to a closed fund",
    (problem) =>
      inTx(db, async () => {
        const { A, start, renewal } = await closedSubscription();

        const { payment, adopt } = await renewal(start, [4500], {
          reportedAt: problem === "post-closure payment" ? start + 180 : start,
          unbound: problem === "unknown item",
          more: problem === "incomplete items",
        });

        expect(payment.outcome).toBe("reconciliation");
        await expect(adopt()).resolves.toMatchObject({
          ok: false,
          code: "22023",
        });
        expect(
          (
            await db.query(
              "SELECT resolved_at,adopted_id FROM public.recurring_invoice_cases WHERE tenant_id=$1 AND id=$2",
              [A.tenant, payment.case_id],
            )
          ).rows,
        ).toEqual([{ resolved_at: null, adopted_id: null }]);
      }),
  );

  describe.each(OTHER_KINDS)("a %s fund", (kind) => {
    it("AL-696: stays open for a monthly gift that may still charge and for an unknown provider answer", () =>
      inTx(db, async () => {
        const { A, close, checkout } = await setup(4317, kind);
        const gift = outcomeOf(await checkout(db));
        const monthly: unknown = expect.stringMatching(/monthly gifts/i);

        await expect(close(db)).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: monthly,
        });

        await db.query(
          "UPDATE public.recurring_groups SET commitment_status='not_started' WHERE tenant_id=$1 AND id=$2",
          [A.tenant, gift.group_id],
        );
        await db.query(
          "UPDATE public.recurring_provider_ops SET status='dead_letter',unknown_out=true WHERE tenant_id=$1 AND id=$2",
          [A.tenant, gift.op_id],
        );
        await expect(close(db)).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: monthly,
        });

        await db.query(
          "UPDATE public.recurring_provider_ops SET status='refused',unknown_out=false WHERE tenant_id=$1 AND id=$2",
          [A.tenant, gift.op_id],
        );
        expect(outcomeOf(await close(db))).toMatchObject({
          is_active: false,
          fund_kind: kind,
        });
        await expect(checkout(db)).resolves.toMatchObject({
          code: "22023",
          message: "target_not_found",
        });
      }));

    it("AL-696: stays open until staff allocate the money collected for it", () =>
      inTx(db, async () => {
        const { state, close, renewal } = await subscription(
          5000,
          "single",
          kind,
        );

        const start = Math.floor(Date.now() / 1000) - 120;
        await state("active", start - 60);
        const { payment, adopt } = await renewal(start, [4500]);
        expect(payment.outcome).toBe("reconciliation");
        await state("canceled", start + 60);

        const collected: unknown = expect.stringMatching(/collected/i);
        await expect(close(db)).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: collected,
        });
        expect(outcomeOf(await adopt()).outcome).toBe("adopted");
        expect(outcomeOf(await close(db)).is_active).toBe(false);
      }));

    it("AL-696: takes a late payment collected before the stop, and no payment made after it", () =>
      inTx(db, async () => {
        const { A, fund, start, renewal } = await closedSubscription(
          "single",
          "listed",
          kind,
        );

        const late = await renewal(start, [4500], {
          paidAt: start,
          reportedAt: start + 180,
        });

        const adopted = outcomeOf(await late.adopt());
        expect(adopted.outcome).toBe("adopted");
        expect(
          (
            await db.query(
              "SELECT fund_id, amount::int FROM public.donation_intake_lines WHERE tenant_id=$1 AND donation_id=$2",
              [A.tenant, adopted.donation_id],
            )
          ).rows,
        ).toEqual([{ fund_id: fund, amount: 4500 }]);

        const after = await renewal(start + 1, [4500], {
          paidAt: start + 180,
          reportedAt: start + 180,
        });

        await expect(after.adopt()).resolves.toMatchObject({
          ok: false,
          code: "22023",
        });
      }));
  });

  it("keeps a fund open when closure races a paid invoice entering staff review", async () => {
    const other = new Client({ connectionString: ADMIN_URL });
    await other.connect();

    try {
      const waiter = await pidOf(other);
      const start = Math.floor(Date.now() / 1000) - 120;
      await db.query("BEGIN");
      const { A, fund, state, renewal, close } = await subscription(5000);
      await state("active", start - 60);
      await state("canceled", start + 60);
      await db.query("COMMIT");

      await db.query("BEGIN");

      const { payment, adopt } = await renewal(start, [4500], {
        paidAt: start + 60,
        reportedAt: start + 90,
      });

      expect(payment.outcome).toBe("reconciliation");
      await other.query("BEGIN");
      const closing = close(other);
      const waited = await blockedBy(db, waiter);
      await db.query("COMMIT");
      const answer = await closing;
      await other.query("ROLLBACK");

      await db.query("BEGIN");
      expect(outcomeOf(await adopt()).outcome).toBe("adopted");
      expect(outcomeOf(await close(db)).is_active).toBe(false);
      await db.query("COMMIT");

      const collected: unknown = expect.stringMatching(/collected/i);
      expect(answer).toMatchObject({
        ok: false,
        code: "23514",
        message: collected,
      });
      expect(waited).toBe(true);

      const totals = await db.query<{ amount: string }>(
        `SELECT d.amount::text FROM public.donation_intake_lines d
           JOIN public.recurring_invoices i ON i.tenant_id=d.tenant_id AND i.donation_id=d.donation_id
           WHERE d.tenant_id=$1 AND d.fund_id=$2`,
        [A.tenant, fund],
      );

      expect(totals.rows).toEqual([{ amount: "4500" }]);
    } finally {
      await db.query("ROLLBACK");
      await other.end();
    }
  }, 20_000);

  it.each(["organization", ...OTHER_KINDS] as const)(
    "serializes checkout and closure of a %s fund in both orders and rechecks eligibility after waiting",
    async (kind) => {
      const other = new Client({ connectionString: ADMIN_URL });
      await other.connect();

      try {
        const waiter = await pidOf(other);
        const { A, fund, checkout, close } = await setup(4317, kind);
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
    },
    20_000,
  );
});

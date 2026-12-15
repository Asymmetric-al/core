import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { createStripeClient } from "../../../../../packages/api/src/stripe/client";
import {
  createInvoiceReader,
  createStripePaymentEventsWebhookHandler,
} from "../../../../../packages/api/src/stripe/payment-events-webhook";

const SECRET = "whsec_wp12_recurring_events_secret";
const TENANT = "00000000-0000-0000-0000-00000000000a";
const OP = "99999999-9999-4999-8999-999999999999";
const stripeHelper = createStripeClient("sk_test_dummy");

function invoiceObject(subscription: string | null = "sub_alpha1") {
  return {
    id: "in_alpha1",
    object: "invoice",
    livemode: false,
    amount_due: 2500,
    amount_paid: 2500,
    currency: "usd",
    billing_reason: "subscription_cycle",
    ...(subscription
      ? {
          parent: {
            type: "subscription_details",
            subscription_details: { subscription },
          },
        }
      : { parent: null }),
  };
}

function eventBody(type: string, object: Record<string, unknown>) {
  return JSON.stringify({
    id: `evt_${type.replaceAll(".", "_")}`,
    object: "event",
    api_version: "2026-05-27.dahlia",
    account: "acct_alpha1",
    created: 1_800_000_000,
    livemode: false,
    type,
    data: { object },
  });
}

function request(raw: string) {
  return new NextRequest(
    "https://admin.asymmetric.al/api/webhooks/stripe-payment-events",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": stripeHelper.webhooks.generateTestHeaderString({
          payload: raw,
          secret: SECRET,
        }),
      },
      body: raw,
    },
  );
}

function fakeDatabase(
  answers: Record<
    string,
    {
      data?: Record<string, unknown> | null;
      error?: { code?: string; message: string };
    }
  > = {},
) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  let stored: Record<string, unknown> | null = null;

  const client = {
    from: (table: string) => {
      if (table === "payment_provider_accounts") {
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({
            data: { tenant_id: TENANT },
            error: null,
          }),
        };

        return q;
      }

      return {
        insert: (row: Record<string, unknown>) => ({
          select: () => ({
            single: async () => {
              stored = { id: "00000000-0000-0000-0000-000000000201", ...row };

              return { data: stored, error: null };
            },
          }),
        }),
      };
    },
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });

      if (fn === "claim_provider_event") {
        return {
          data: {
            claimed: true,
            terminal: false,
            outcome: "claimed",
            attempt: 3,
          },
          error: null,
        };
      }

      const answer = answers[fn];

      return {
        data: answer?.error ? null : (answer?.data ?? { outcome: "applied" }),
        error: answer?.error ?? null,
      };
    }),
  };

  return { client, calls, stored: () => stored };
}

function handler(
  db: ReturnType<typeof fakeDatabase>,
  reader = vi.fn(async (_input: { account: string; invoiceId: string }) => ({
    id: "in_alpha1",
    payments: {
      data: [{ status: "paid", payment: { payment_intent: "pi_alpha1" } }],
    },
  })),
  sendOperation = vi.fn(async (_id: string) => null),
) {
  return {
    reader,
    sendOperation,
    post: createStripePaymentEventsWebhookHandler({
      getWebhookSecret: () => SECRET,
      adminClientFactory: () => ({ client: db.client, error: null }) as never,
      invoiceReader: () => ({ retrieveInvoiceWithPayments: reader }),
      dispatch: { sendOperation },
    }),
  };
}

describe("AL-2685 WP12: invoice and subscription events reach the monthly reducers", () => {
  it("a paid subscription invoice is read with its payments on the event's account, then applied once", async () => {
    const db = fakeDatabase();
    const h = handler(db);

    const res = await h.post(
      request(eventBody("invoice.paid", invoiceObject())),
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      received: true,
      outcome: "applied",
    });
    expect(h.reader).toHaveBeenCalledOnce();
    expect(h.reader.mock.calls[0]![0]).toMatchObject({
      account: "acct_alpha1",
      invoiceId: "in_alpha1",
    });
    expect(db.calls.map((c) => c.fn)).toEqual([
      "claim_provider_event",
      "apply_invoice",
    ]);
    expect(db.calls[1]!.args).toEqual({
      p_event: "00000000-0000-0000-0000-000000000201",
      p_attempt: 3,
      p_payments: {
        id: "in_alpha1",
        payments: {
          data: [{ status: "paid", payment: { payment_intent: "pi_alpha1" } }],
        },
      },
    });
    expect(h.sendOperation).not.toHaveBeenCalled();
  });

  it.each(["invoice.created", "invoice.finalized", "invoice.voided"])(
    "%s is applied without a provider read",
    async (type) => {
      const db = fakeDatabase();
      const h = handler(db);
      const res = await h.post(request(eventBody(type, invoiceObject())));

      expect(res.status).toBe(200);
      expect(h.reader).not.toHaveBeenCalled();
      expect(db.calls[1]).toEqual({
        fn: "apply_invoice",
        args: {
          p_event: "00000000-0000-0000-0000-000000000201",
          p_attempt: 3,
          p_payments: null,
        },
      });
    },
  );

  it("a paid invoice outside any subscription is answered by the reducer without a provider read", async () => {
    const db = fakeDatabase({
      apply_invoice: { data: { outcome: "not_recurring" } },
    });

    const h = handler(db);

    const res = await h.post(
      request(eventBody("invoice.paid", invoiceObject(null))),
    );

    await expect(res.json()).resolves.toMatchObject({
      outcome: "not_recurring",
    });
    expect(h.reader).not.toHaveBeenCalled();
    expect(db.calls[1]!.args.p_payments).toBeNull();
  });

  it("a failed renewal sends the queued collection stop after the apply commits", async () => {
    const db = fakeDatabase({
      apply_invoice: { data: { outcome: "applied", disable_op_id: OP } },
    });

    const order: string[] = [];

    const sendOperation = vi.fn(async (id: string) => {
      order.push(`${id}:${db.calls.map((c) => c.fn).join(",")}`);

      return null;
    });

    const h = handler(db, undefined, sendOperation);

    const res = await h.post(
      request(eventBody("invoice.payment_failed", invoiceObject())),
    );

    expect(res.status).toBe(200);
    expect(h.reader).not.toHaveBeenCalled();
    expect(order).toEqual([`${OP}:claim_provider_event,apply_invoice`]);
  });

  it("a collection stop that cannot be sent now is left to the schedule", async () => {
    const db = fakeDatabase({
      apply_invoice: { data: { outcome: "applied", disable_op_id: OP } },
    });

    const h = handler(
      db,
      undefined,
      vi.fn(async () => {
        throw new Error("Stripe unavailable");
      }),
    );

    const res = await h.post(
      request(eventBody("invoice.payment_failed", invoiceObject())),
    );

    expect(res.status).toBe(200);
    expect(h.sendOperation).toHaveBeenCalledOnce();
  });

  it("an invoice that cannot be read is recorded as a retryable failure and never applied", async () => {
    const db = fakeDatabase();

    const h = handler(
      db,
      vi.fn(async () => {
        throw new Error("timeout");
      }),
    );

    const res = await h.post(
      request(eventBody("invoice.paid", invoiceObject())),
    );

    expect(res.status).toBe(503);
    expect(db.calls.map((c) => c.fn)).toEqual([
      "claim_provider_event",
      "record_provider_event_failure",
    ]);
    expect(db.calls[1]!.args).toMatchObject({
      p_event_id: "00000000-0000-0000-0000-000000000201",
      p_attempt: 3,
      p_error_code: "invoice_fetch_failed",
      p_retryable: true,
      p_retry_delay_seconds: 60,
    });
  });

  it("a refused invoice apply is recorded for retry", async () => {
    const db = fakeDatabase({
      apply_invoice: {
        error: { code: "40001", message: "subscription_not_recorded" },
      },
    });

    const h = handler(db);

    const res = await h.post(
      request(eventBody("invoice.created", invoiceObject())),
    );

    expect(res.status).toBe(503);
    expect(db.calls.map((c) => c.fn)).toEqual([
      "claim_provider_event",
      "apply_invoice",
      "record_provider_event_failure",
    ]);
  });

  it.each(["customer.subscription.updated", "customer.subscription.deleted"])(
    "%s is applied as subscription state",
    async (type) => {
      const db = fakeDatabase({
        apply_subscription_state: {
          data: { outcome: "applied", status: "past_due" },
        },
      });

      const h = handler(db);

      const res = await h.post(
        request(
          eventBody(type, {
            id: "sub_alpha1",
            object: "subscription",
            status: "past_due",
          }),
        ),
      );

      await expect(res.json()).resolves.toMatchObject({ outcome: "applied" });
      expect(h.reader).not.toHaveBeenCalled();
      expect(db.calls[1]).toEqual({
        fn: "apply_subscription_state",
        args: { p_event: "00000000-0000-0000-0000-000000000201", p_attempt: 3 },
      });
    },
  );

  it("a payment intent event still reaches the payment outcome command", async () => {
    const db = fakeDatabase({
      apply_payment_outcome: { data: { outcome: "handled_by_invoice" } },
    });

    const h = handler(db);

    const res = await h.post(
      request(
        eventBody("payment_intent.succeeded", {
          id: "pi_alpha1",
          object: "payment_intent",
          amount: 2500,
          amount_received: 2500,
          currency: "usd",
          livemode: false,
          metadata: {},
          payment_details: { order_reference: "in_alpha1" },
        }),
      ),
    );

    await expect(res.json()).resolves.toMatchObject({
      outcome: "handled_by_invoice",
    });
    expect(db.calls[1]).toEqual({
      fn: "apply_payment_outcome",
      args: {
        p_event_id: "00000000-0000-0000-0000-000000000201",
        p_attempt: 3,
      },
    });
  });
});

describe("AL-2685 WP12: the default invoice reader", () => {
  it("passes the connected account as a request option, never as a parameter", async () => {
    const retrieve = vi.fn(async () => ({ id: "in_alpha1" }));
    const reader = createInvoiceReader({ invoices: { retrieve } });

    await expect(
      reader.retrieveInvoiceWithPayments({
        account: "acct_alpha1",
        invoiceId: "in_alpha1",
        timeoutMs: 5000,
      }),
    ).resolves.toEqual({ id: "in_alpha1" });
    expect(retrieve).toHaveBeenCalledWith(
      "in_alpha1",
      { expand: ["payments"] },
      { stripeAccount: "acct_alpha1", timeout: 5000 },
    );
  });

  it("refuses an invoice other than the one asked for", async () => {
    const reader = createInvoiceReader({
      invoices: { retrieve: vi.fn(async () => ({ id: "in_other" })) },
    });

    await expect(
      reader.retrieveInvoiceWithPayments({
        account: "acct_alpha1",
        invoiceId: "in_alpha1",
        timeoutMs: 5000,
      }),
    ).rejects.toThrow();
  });
});

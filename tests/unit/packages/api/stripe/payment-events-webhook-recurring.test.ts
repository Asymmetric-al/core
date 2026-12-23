import { createHash } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { entryAt } from "../../../../../packages/api/tests/fixtures/defined";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { createStripeClient } from "../../../../../packages/api/src/stripe/client";
import {
  POST,
  createInvoiceReader,
  createStripePaymentEventsWebhookHandler,
} from "../../../../../packages/api/src/stripe/payment-events-webhook";
import { recurringDispatch } from "../../../../../packages/api/src/workflows/functions/money-schedule";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

const { SECRET, adminKey, databaseUrl } = vi.hoisted(() => {
  const secret = "whsec_wp12_recurring_events_secret";
  const key = "offline-recurring-admin";
  const url = "https://recurring.example.test";
  vi.stubEnv("STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET", secret);
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_dummy");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", key);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);

  return { SECRET: secret, adminKey: key, databaseUrl: url };
});

function adminTransport(
  database: typeof fetch,
  provider?: () => Promise<Response>,
) {
  const transport: typeof fetch = async (input, init) => {
    const url = postgrestRequestUrl(input);

    if (
      provider &&
      url.origin === "https://api.stripe.com" &&
      url.pathname === "/v1/invoices/in_alpha1" &&
      init?.method === "POST"
    ) {
      return await provider();
    }

    if (
      url.origin !== databaseUrl ||
      new Headers(init?.headers).get("apikey") !== adminKey
    ) {
      throw new Error("Unexpected monthly webhook request");
    }

    return await database(input, init);
  };

  vi.stubGlobal("fetch", transport);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

afterAll(() => {
  vi.unstubAllEnvs();
});

const TENANT = "00000000-0000-0000-0000-00000000000a";
const OTHER = "00000000-0000-0000-0000-00000000000b";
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

function eventBody(type: string, object: JsonObject) {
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

const requestArgs = z.record(z.string(), z.json());

function fakeDatabase(
  answers: Record<
    string,
    {
      data?: JsonObject | null;
      error?: { code?: string; message: string };
    }
  > = {},
) {
  const calls: { fn: string; args: JsonObject }[] = [];
  let stored: JsonObject | null = null;

  const accounts = strictTableClient({
    payment_provider_accounts: [
      { tenant_id: OTHER, provider_account_id: "acct_other", livemode: false },
      { tenant_id: OTHER, provider_account_id: "acct_alpha1", livemode: true },
      {
        tenant_id: TENANT,
        provider_account_id: "acct_alpha1",
        livemode: false,
      },
    ],
  });

  const database: typeof fetch = async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    if (
      pathname === "/rest/v1/payment_provider_accounts" &&
      init?.method === "GET"
    ) {
      const account = searchParams.get("provider_account_id");
      const mode = searchParams.get("livemode");

      if (
        !account?.startsWith("eq.") ||
        mode !== "eq.false" ||
        searchParams.get("select") !== "tenant_id"
      ) {
        throw new Error("Missing exact test account lookup");
      }

      const result = await accounts
        .from("payment_provider_accounts")
        .select("tenant_id")
        .eq("provider_account_id", account.slice(3))
        .eq("livemode", false);

      return Response.json(result.data);
    }

    if (init?.method !== "POST") {
      throw new Error("Unexpected webhook database request");
    }

    const args = await parsePostgrestJsonBody(init, requestArgs);

    if (pathname === "/rest/v1/stripe_connect_events") {
      stored = { id: "00000000-0000-0000-0000-000000000201", ...args };

      return Response.json(stored, { status: 201 });
    }

    if (!pathname.startsWith("/rest/v1/rpc/")) {
      throw new Error("Unexpected webhook table");
    }

    const fn = pathname.slice("/rest/v1/rpc/".length);
    calls.push({ fn, args });

    if (fn === "claim_provider_event") {
      return Response.json(
        answers[fn]?.data ?? {
          provider_read_account: "acct_alpha1",
          claimed: true,
          terminal: false,
          outcome: "claimed",
          attempt: 3,
        },
      );
    }

    const answer = answers[fn];

    if (answer?.error) {
      return Response.json(answer.error, { status: 400 });
    }

    return Response.json(answer?.data ?? { outcome: "applied" });
  };

  return {
    client: createFakeSupabaseClient(database),
    database,
    calls,
    stored: () => stored,
  };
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
      adminClientFactory: () => ({ client: db.client, error: null }),
      invoiceReader: () => ({ retrieveInvoiceWithPayments: reader }),
      dispatch: { sendOperation },
    }),
  };
}

describe("AL-2685 WP12: invoice and subscription events reach the monthly reducers", () => {
  it("applies a signed zero-due renewal without asking for payment details", async () => {
    const db = fakeDatabase();
    const h = handler(db);
    h.reader.mockRejectedValue(new Error("unavailable"));

    const res = await h.post(
      request(
        eventBody("invoice.paid", {
          ...invoiceObject(),
          amount_due: 0,
          amount_paid: 0,
        }),
      ),
    );

    expect(res.status).toBe(200);
    expect(h.reader).not.toHaveBeenCalled();
    expect(db.calls.map((call) => call.fn)).toEqual([
      "claim_provider_event",
      "apply_invoice",
    ]);
    expect(db.calls[1]?.args).toMatchObject({ p_attempt: 3, p_payments: null });
  });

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
    expect(entryAt(h.reader.mock.calls, 0)[0]).toMatchObject({
      account: "acct_alpha1",
      invoiceId: "in_alpha1",
    });
    expect(db.calls.map((c) => c.fn)).toEqual([
      "claim_provider_event",
      "apply_invoice",
    ]);
    expect(entryAt(db.calls, 1).args).toEqual({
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
    expect(entryAt(db.calls, 1).args.p_payments).toBeNull();
  });

  it.each(["payment_method.updated", "payment_method.automatically_updated"])(
    "%s reaches the monthly reducer and stores only the card's four details",
    async (type) => {
      const db = fakeDatabase();
      const h = handler(db);

      const raw = eventBody(type, {
        id: "pm_alpha1",
        object: "payment_method",
        type: "card",
        customer: "cus_alpha1",
        billing_details: { name: "Private Name", email: "p@example.test" },
        card: {
          brand: "visa",
          last4: "4242",
          exp_month: 1,
          exp_year: 2031,
          country: "US",
          fingerprint: "PrivatePrint",
        },
      });

      const res = await h.post(request(raw));

      expect(res.status).toBe(200);
      expect(h.reader).not.toHaveBeenCalled();
      expect(db.calls.map(({ fn }) => fn)).toEqual([
        "claim_provider_event",
        "apply_subscription_state",
      ]);
      expect(db.stored()).toMatchObject({
        payload_sha256: createHash("sha256").update(raw).digest("hex"),
      });
      expect(db.stored()?.raw_payload).toEqual({
        ...JSON.parse(raw),
        data: {
          object: {
            id: "pm_alpha1",
            object: "payment_method",
            type: "card",
            card: {
              brand: "visa",
              last4: "4242",
              exp_month: 1,
              exp_year: 2031,
            },
          },
        },
      });
    },
  );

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
    expect(db.stored()).toMatchObject({ tenant_id: TENANT });
    expect(order).toEqual([`${OP}:claim_provider_event,apply_invoice`]);
  });

  it("the exported POST tries the committed disable once and acknowledges the event even when dispatch fails", async () => {
    const db = fakeDatabase({
      apply_invoice: { data: { outcome: "applied", disable_op_id: OP } },
    });

    adminTransport(db.database);

    const send = vi
      .spyOn(recurringDispatch, "sendOperation")
      .mockRejectedValue(new Error("unavailable"));

    const res = await POST(
      request(eventBody("invoice.payment_failed", invoiceObject())),
    );

    expect(res.status).toBe(200);
    expect(db.stored()).toMatchObject({ tenant_id: TENANT });
    expect(db.calls.map(({ fn }) => fn)).toEqual([
      "claim_provider_event",
      "apply_invoice",
    ]);
    expect(send).toHaveBeenCalledExactlyOnceWith(OP);
  });

  it("never dispatches a disable from a failed apply or a malformed operation id", async () => {
    const send = vi
      .spyOn(recurringDispatch, "sendOperation")
      .mockResolvedValue(null);

    for (const result of [
      { error: { code: "55000", message: "lease_lost" } },
      { data: { outcome: "applied", disable_op_id: "invalid" } },
    ]) {
      const db = fakeDatabase({ apply_invoice: result });
      adminTransport(db.database);

      const res = await POST(
        request(eventBody("invoice.payment_failed", invoiceObject())),
      );

      expect(res.status).toBe("error" in result ? 503 : 200);
      expect(db.calls.map(({ fn }) => fn)).toEqual([
        "claim_provider_event",
        "apply_invoice",
      ]);
    }

    expect(send).not.toHaveBeenCalled();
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

  it.each([null, "acct_other"])(
    "keeps a paid invoice unresolved if its lease does not allow this account read (%s)",
    async (permitted) => {
      const db = fakeDatabase({
        claim_provider_event: {
          data: { claimed: true, attempt: 3, provider_read_account: permitted },
        },
      });

      const h = handler(db);

      const res = await h.post(
        request(eventBody("invoice.paid", invoiceObject())),
      );

      expect(h.reader).not.toHaveBeenCalled();
      expect(res.status).toBe(503);
      expect(db.calls.map((call) => call.fn)).toEqual([
        "claim_provider_event",
        "record_provider_event_failure",
      ]);
    },
  );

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
    expect(entryAt(db.calls, 1).args).toMatchObject({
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

describe("the inline monthly dispatch budget", () => {
  it.each(["claim_recurring_op", "record_recurring_op_result"])(
    "abandons a stalled %s without assuming the operation failed or sending twice",
    async (stall) => {
      vi.useFakeTimers();
      const signals: AbortSignal[] = [];

      const claim = {
        outcome: "claimed",
        op_id: OP,
        tenant_id: TENANT,
        attempt: 2,
        lease_at: new Date(Date.now() + 120_000).toISOString(),
        send_deadline: new Date(Date.now() + 300_000).toISOString(),
        provider_account_id: "acct_alpha1",
        livemode: false,
        request_kind: "disable_invoice_auto_advance",
        idem_key: "inv:acct_alpha1:false:in_alpha1:disable_auto_advance",
        request: { invoice_id: "in_alpha1" },
        req_digest: "a".repeat(64),
        recurring_product_id: null,
      };

      const rpc = vi.fn((fn: string, _args: z.infer<typeof requestArgs>) => {
        if (fn === stall) {
          return Promise.withResolvers<Response>().promise;
        }

        return Promise.resolve(Response.json(claim));
      });

      const database: typeof fetch = async (input, init) => {
        const { pathname } = postgrestRequestUrl(input);

        if (!init?.signal || !pathname.startsWith("/rest/v1/rpc/")) {
          throw new Error("Missing dispatch deadline or RPC");
        }

        signals.push(init.signal);
        const args = await parsePostgrestJsonBody(init, requestArgs);

        return await rpc(pathname.slice("/rest/v1/rpc/".length), args);
      };

      const disable = vi.fn(async () => {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 21_000);
        });

        return Response.json({
          id: "in_alpha1",
          livemode: false,
          auto_advance: false,
          next_payment_attempt: null,
        });
      });

      adminTransport(database, disable);

      const failed = vi.fn();
      const pending = recurringDispatch.sendOperation(OP).catch(failed);
      await vi.advanceTimersByTimeAsync(25_000);

      expect(signals.at(-1)?.aborted).toBe(true);
      expect(failed).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          message: `deadline_passed ${stall}`,
        }),
      );
      await pending;
      expect(vi.getTimerCount()).toBe(0);

      const claiming = stall === "claim_recurring_op";
      expect(rpc).toHaveBeenCalledTimes(claiming ? 1 : 2);
      expect(disable).toHaveBeenCalledTimes(claiming ? 0 : 1);
      expect(rpc.mock.calls.slice(1)).toEqual(
        claiming
          ? []
          : [
              [
                "record_recurring_op_result",
                {
                  p_op: OP,
                  p_attempt: 2,
                  p_res: { result: "succeeded", providerObjectId: "in_alpha1" },
                },
              ],
            ],
      );
    },
  );
});

describe("AL-2685 WP12: the default invoice reader", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("passes the connected account as a request option, never as a parameter", async () => {
    const retrieve = vi.fn(async () => ({ id: "in_alpha1" }));

    const reader = createInvoiceReader({
      invoices: { retrieve, listLineItems: vi.fn() },
    });

    await expect(
      reader.retrieveInvoiceWithPayments({
        account: "acct_alpha1",
        invoiceId: "in_alpha1",
        timeoutMs: 5000,
      }),
    ).resolves.toEqual({ id: "in_alpha1" });
    expect(retrieve).toHaveBeenCalledWith(
      "in_alpha1",
      {
        expand: [
          "payments",
          "payments.data.payment.payment_intent",
          "parent.subscription_details.subscription.default_payment_method",
        ],
      },
      { stripeAccount: "acct_alpha1", timeout: 5000 },
    );
  });

  it("reads the rest of an invoice's lines when its own list is cut short (AL-3339 ISM-28)", async () => {
    const first = { id: "il_1", amount: 100 };
    const all = [first, { id: "il_2", amount: 200 }];

    const retrieve = vi.fn(async () => ({
      id: "in_alpha1",
      lines: { object: "list", has_more: true, data: [first] },
    }));

    const listLineItems = vi.fn(async () => ({
      object: "list",
      has_more: false,
      data: all,
    }));

    const reader = createInvoiceReader({
      invoices: { retrieve, listLineItems },
    });

    await expect(
      reader.retrieveInvoiceWithPayments({
        account: "acct_alpha1",
        invoiceId: "in_alpha1",
        timeoutMs: 5000,
      }),
    ).resolves.toEqual({
      id: "in_alpha1",
      lines: { object: "list", has_more: false, data: all },
    });

    const sent: unknown = expect.objectContaining({
      stripeAccount: "acct_alpha1",
    });

    expect(listLineItems).toHaveBeenCalledWith(
      "in_alpha1",
      { limit: 100 },
      sent,
    );
  });

  it("leaves lines that need more than one page incomplete, and lets a failed page read fail the read", async () => {
    const invoice = {
      id: "in_alpha1",
      lines: { object: "list", has_more: true, data: [{ id: "il_1" }] },
    };

    const asked = {
      account: "acct_alpha1",
      invoiceId: "in_alpha1",
      timeoutMs: 5000,
    };

    await expect(
      createInvoiceReader({
        invoices: {
          retrieve: vi.fn(async () => invoice),
          listLineItems: vi.fn(async () => ({ has_more: true, data: [] })),
        },
      }).retrieveInvoiceWithPayments(asked),
    ).resolves.toEqual(invoice);

    await expect(
      createInvoiceReader({
        invoices: {
          retrieve: vi.fn(async () => invoice),
          listLineItems: vi.fn(async () => {
            throw new Error("timeout");
          }),
        },
      }).retrieveInvoiceWithPayments(asked),
    ).rejects.toThrow("timeout");
  });

  it("gives a second invoice read only the time the first one left", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const refusedAfter = (elapsed: number) =>
      vi
        .fn()
        .mockImplementationOnce(async () => {
          vi.setSystemTime(Date.now() + elapsed);

          throw Object.assign(new Error("refused"), {
            type: "StripePermissionError",
            statusCode: 403,
          });
        })
        .mockResolvedValue({ id: "in_alpha1" });

    const asked = {
      account: "acct_alpha1",
      invoiceId: "in_alpha1",
      timeoutMs: 5000,
    };

    const inTime = refusedAfter(3000);

    await expect(
      createInvoiceReader({
        invoices: { retrieve: inTime, listLineItems: vi.fn() },
      }).retrieveInvoiceWithPayments(asked),
    ).resolves.toEqual({ id: "in_alpha1" });
    const params: unknown = expect.objectContaining({});
    expect(inTime).toHaveBeenCalledTimes(2);

    for (const [index, timeout] of [5000, 2000].entries()) {
      expect(inTime).toHaveBeenNthCalledWith(index + 1, "in_alpha1", params, {
        stripeAccount: "acct_alpha1",
        timeout,
      });
    }

    const late = refusedAfter(5000);

    await expect(
      createInvoiceReader({
        invoices: { retrieve: late, listLineItems: vi.fn() },
      }).retrieveInvoiceWithPayments(asked),
    ).rejects.toThrow("invoice_read_deadline_passed");
    expect(late).toHaveBeenCalledOnce();
  });

  it("refuses an invoice other than the one asked for", async () => {
    const reader = createInvoiceReader({
      invoices: {
        retrieve: vi.fn(async () => ({ id: "in_other" })),
        listLineItems: vi.fn(),
      },
    });

    await expect(
      reader.retrieveInvoiceWithPayments({
        account: "acct_alpha1",
        invoiceId: "in_alpha1",
        timeoutMs: 5000,
      }),
    ).rejects.toThrow("invoice_mismatch");
  });
});

import { expect, it, vi } from "vitest";

import { runMoneySchedule } from "../../../../../../packages/api/src/donate/money-schedule";

const id = "11111111-1111-4111-8111-111111111111";
const tenant = "22222222-2222-4222-8222-222222222222";

it("recovers a failed invoice through its reducer and immediately disables automatic retries", async () => {
  const calls: string[] = [];
  const invoice = { id: "in_1", payments: { data: [] } };

  const answers: Record<string, unknown> = {
    money_due_work: [
      { kind: "payment_event", id, detail: "invoice.payment_failed" },
    ],
    recurring_due_work: [
      {
        kind: "invoice_event",
        id,
        tenant_id: tenant,
        detail: { provider_account_id: "acct_A", invoice_id: "in_1" },
      },
    ],
    claim_provider_event: { claimed: true, attempt: 3 },
    apply_invoice: { outcome: "applied", disable_op_id: id },
    claim_recurring_op: {
      outcome: "claimed",
      op_id: id,
      attempt: 1,
      tenant_id: tenant,
      provider_account_id: "acct_A",
      livemode: false,
      request_kind: "disable_invoice_auto_advance",
      request: { invoice_id: "in_1" },
      idem_key: "inv:acct_A:false:in_1:disable_auto_advance",
      req_digest: "c".repeat(64),
      recurring_product_id: null,
      lease_at: new Date(Date.now() + 90_000).toISOString(),
      send_deadline: new Date(Date.now() + 3_600_000).toISOString(),
    },
    record_recurring_op_result: {
      outcome: "linked",
      op_id: id,
      status: "linked",
    },
  };

  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    calls.push(fn);

    if (fn === "apply_invoice") {
      expect(args).toMatchObject({
        p_event: id,
        p_attempt: 3,
        p_payments: invoice,
      });
    }

    return { data: answers[fn], error: null };
  });

  const disable = vi
    .fn()
    .mockResolvedValue({ result: "succeeded", providerObjectId: "in_1" });

  const deps = {
    rpc,
    accountReader: vi.fn(),
    paymentAdapter: vi.fn(),
    recurringAdapter: () => ({
      createSubscription: vi.fn(),
      updateItemAmount: vi.fn(),
      setPaymentMethod: vi.fn(),
      cancelSubscription: vi.fn(),
      disableInvoiceAutoAdvance: disable,
      retrieveInvoiceWithPayments: vi.fn().mockResolvedValue(invoice),
      retrieveInvoiceClientSecret: vi.fn(),
    }),
  };

  await runMoneySchedule(deps);

  expect(disable).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      account: "acct_A",
      params: expect.objectContaining({ invoice_id: "in_1" }),
    }),
  );
  expect(calls).not.toContain("apply_payment_outcome");
  expect(calls.filter((fn) => fn === "claim_provider_event")).toHaveLength(1);
  expect(calls).toContain("record_recurring_op_result");
});

it("settles an invoice or subscription event the monthly path does not claim as an ordinary payment event", async () => {
  const calls: string[] = [];

  const rpc = vi.fn(async (fn: string) => {
    calls.push(fn);

    if (fn === "money_due_work") {
      return {
        data: [{ kind: "payment_event", id, detail: "invoice.updated" }],
        error: null,
      };
    }

    if (fn === "claim_provider_event") {
      return { data: { claimed: true, attempt: 1 }, error: null };
    }

    return { data: { outcome: "processed" }, error: null };
  });

  await runMoneySchedule({
    rpc,
    accountReader: vi.fn(),
    paymentAdapter: vi.fn(),
  });

  expect(calls).toContain("apply_payment_outcome");
});

import { isText } from "../../../../../../packages/api/src/shared/json-coerce";
import { entryAt } from "../../../../../../packages/api/tests/fixtures/defined";
import { afterEach, expect, test, vi } from "vitest";

import {
  DATABASE_CALL_DEADLINE_MS,
  runMoneySchedule,
} from "../../../../../../packages/api/src/donate/money-schedule";
import type { MoneyScheduleRpc } from "../../../../../../packages/api/src/donate/money-schedule";
import { ACCOUNT_READ_DEADLINE_MS } from "../../../../../../packages/api/src/stripe/payment-event-types";

const id = "11111111-1111-4111-8111-111111111111";
const tenant = "22222222-2222-4222-8222-222222222222";
const stop = "33333333-3333-4333-8333-333333333333";
const invoiceParams: unknown = expect.objectContaining({ invoice_id: "in_1" });
const invoice = { id: "in_1", payments: { data: [] } };

afterEach(() => {
  vi.useRealTimers();
});

function invoiceEvent(type: string, subscription = true) {
  return {
    kind: "invoice_event",
    id,
    tenant_id: tenant,
    detail: {
      event_type: type,
      provider_account_id: "acct_A",
      invoice_id: "in_1",
      has_subscription: subscription,
    },
  };
}

type ScheduledWork = {
  kind: string;
  id: string;
  tenant_id?: string;
  detail?:
    | string
    | (ReturnType<typeof invoiceEvent>["detail"] & { zero_due?: boolean });
};

type ScheduleAnswer =
  | ScheduledWork[]
  | { claimed: true; attempt: number; provider_read_account: string | null }
  | { outcome: "applied"; disable_op_id?: string }
  | { outcome: "linked" };

function delay(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function schedule(monthly: ScheduledWork[], legacy: ScheduledWork[] = []) {
  const answers: Partial<
    Record<Parameters<MoneyScheduleRpc>[0], ScheduleAnswer>
  > = {
    money_due_work: legacy,
    recurring_due_work: monthly,
    claim_provider_event: {
      claimed: true,
      attempt: 3,
      provider_read_account: "acct_A",
    },
    apply_invoice: { outcome: "applied" },
    record_recurring_op_result: { outcome: "linked" },
  };

  const rpc = vi.fn<MoneyScheduleRpc>(async (fn, args) => {
    if (fn === "claim_recurring_op") {
      if (!("p_op" in args) || !isText(args.p_op)) {
        throw new Error("Expected an operation ID in the claim");
      }

      return {
        data: {
          outcome: "claimed",
          op_id: args.p_op,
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
        error: null,
      };
    }

    return { data: answers[fn], error: null };
  });

  const disable = vi
    .fn()
    .mockResolvedValue({ result: "succeeded", providerObjectId: "in_1" });

  const retrieve = vi.fn().mockResolvedValue(invoice);

  const deps = {
    rpc,
    clock: () => Date.now(),
    accountReader: vi.fn(),
    paymentAdapter: vi.fn(),
    recurringAdapter: () => ({
      createSubscription: vi.fn(),
      updateItemAmount: vi.fn(),
      setPaymentMethod: vi.fn(),
      cancelSubscription: vi.fn(),
      disableInvoiceAutoAdvance: disable,
      skipOccurrence: vi.fn(),
      pauseCollection: vi.fn(),
      resumeCollection: vi.fn(),
      checkCollection: vi.fn(),
      changeNextDate: vi.fn(),
      endLines: vi.fn(),
      retrieveInvoiceWithPayments: retrieve,
      retrieveInvoiceClientSecret: vi.fn(),
    }),
  };

  const calls = (name: string) =>
    rpc.mock.calls.filter(([fn]) => fn === name).map(([, args]) => args);

  return { answers, deps, rpc, calls, disable, retrieve };
}

test("recovers a failed renewal from stored evidence and immediately disables automatic retries without a Stripe read", async () => {
  const t = schedule([invoiceEvent("invoice.payment_failed")]);
  t.answers.apply_invoice = { outcome: "applied", disable_op_id: stop };
  t.retrieve.mockRejectedValue(new Error("Stripe unavailable"));
  const { parts } = await runMoneySchedule(t.deps);

  expect(t.retrieve).not.toHaveBeenCalled();
  expect(t.calls("apply_invoice")).toEqual([
    { p_event: id, p_attempt: 3, p_payments: null },
  ]);
  expect(t.calls("claim_recurring_op")).toEqual([{ p_op: stop, p_lease: 120 }]);
  expect(t.disable).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      account: "acct_A",
      params: invoiceParams,
    }),
  );
  expect(t.calls("apply_payment_outcome")).toEqual([]);
  expect(t.calls("claim_provider_event")).toHaveLength(1);
  expect(t.calls("record_recurring_op_result")).toHaveLength(1);
  expect(parts.find((part) => part.part === "events")).toMatchObject({
    handled: 1,
    failures: 0,
  });
});

test.each([
  ["invoice.created", true],
  ["invoice.finalized", true],
  ["invoice.payment_failed", true],
  ["invoice.voided", true],
  ["invoice.paid", false],
] as const)(
  "applies %s without reserving time for an unnecessary read (subscription %s)",
  async (type, subscription) => {
    const t = schedule([invoiceEvent(type, subscription)]);
    t.answers.apply_invoice = { outcome: "applied", disable_op_id: stop };
    await runMoneySchedule({ ...t.deps, budgetMs: 18_000 });

    expect(t.retrieve).not.toHaveBeenCalled();
    expect(t.calls("apply_invoice")).toEqual([
      { p_event: id, p_attempt: 3, p_payments: null },
    ]);
    expect(t.calls("claim_recurring_op")).toEqual([]);
  },
);

test("keeps an applied invoice handled when its immediate disable claim fails", async () => {
  const t = schedule([invoiceEvent("invoice.payment_failed")]);
  t.answers.apply_invoice = { outcome: "applied", disable_op_id: stop };
  const invoke = t.rpc.getMockImplementation();

  if (!invoke) {
    throw new Error("Expected the schedule RPC fixture");
  }

  t.rpc.mockImplementation(async (fn, args, options) => {
    if (fn === "claim_recurring_op") {
      return { data: null, error: { message: "claim failed" } };
    }

    return await invoke(fn, args, options);
  });
  const { parts } = await runMoneySchedule(t.deps);

  expect(t.calls("apply_invoice")).toHaveLength(1);
  expect(t.calls("claim_recurring_op")).toEqual([{ p_op: stop, p_lease: 120 }]);
  expect(t.disable).not.toHaveBeenCalled();
  expect(t.calls("record_provider_event_failure")).toEqual([]);
  expect(parts.find((part) => part.part === "events")).toMatchObject({
    handled: 1,
    failures: 0,
    unfinished: 0,
  });
  expect(parts.find((part) => part.part === "worker")).toMatchObject({
    failures: 1,
    error: "recurring_claim_failed",
  });
});

test("settles a stored zero-due invoice with just the database budget", async () => {
  const row = invoiceEvent("invoice.paid");
  const t = schedule([{ ...row, detail: { ...row.detail, zero_due: true } }]);
  t.retrieve.mockRejectedValue(new Error("unavailable"));
  const { parts } = await runMoneySchedule({ ...t.deps, budgetMs: 18_000 });
  expect(t.retrieve).not.toHaveBeenCalled();
  expect(t.calls("apply_invoice")).toEqual([
    { p_event: id, p_attempt: 3, p_payments: null },
  ]);
  expect(parts.find((part) => part.part === "events")).toMatchObject({
    handled: 1,
    failures: 0,
  });
});

test("keeps a paid subscription invoice unclaimed until its evidence read and settlement fit", async () => {
  const t = schedule([invoiceEvent("invoice.paid")]);
  await runMoneySchedule({ ...t.deps, budgetMs: 18_000 });
  expect(t.calls("claim_provider_event")).toEqual([]);

  await runMoneySchedule(t.deps);
  expect(t.retrieve).toHaveBeenCalledExactlyOnceWith({
    account: "acct_A",
    invoiceId: "in_1",
    timeoutMs: 10_000,
  });
  expect(t.calls("apply_invoice")).toEqual([
    { p_event: id, p_attempt: 3, p_payments: invoice },
  ]);
});

test("records a retryable read failure without applying a paid subscription invoice", async () => {
  const t = schedule([invoiceEvent("invoice.paid")]);
  t.retrieve.mockRejectedValue(new Error("Stripe unavailable"));
  await runMoneySchedule(t.deps);

  expect(t.calls("apply_invoice")).toEqual([]);
  expect(t.calls("record_provider_event_failure")).toEqual([
    {
      p_event_id: id,
      p_attempt: 3,
      p_error_code: "invoice_fetch_failed",
      p_error_message: "invoice_fetch_failed",
      p_retryable: true,
      p_retry_delay_seconds: 60,
    },
  ]);
});

test.each([
  ["invoice", null],
  ["invoice", "acct_other"],
  ["account", null],
  ["account", "acct_other"],
])(
  "never reads Stripe for an %s event whose claim does not allow this account (%s), because only the claim knows the account is still connected (AL-2671 FR-54)",
  async (kind, permitted) => {
    const t =
      kind === "invoice"
        ? schedule([invoiceEvent("invoice.paid")])
        : schedule(
            [],
            [
              {
                kind: "account_event",
                id,
                detail: "v2.core.account.updated|acct_A",
              },
            ],
          );

    t.answers.claim_provider_event = {
      claimed: true,
      attempt: 3,
      provider_read_account: permitted,
    };

    const retrieve = vi.fn();
    await runMoneySchedule({ ...t.deps, accountReader: () => ({ retrieve }) });

    expect(t.calls("claim_provider_event")).toHaveLength(1);
    expect(t.retrieve).not.toHaveBeenCalled();
    expect(retrieve).not.toHaveBeenCalled();
  },
);

test("reads an account under its lease, so an older snapshot can never replace a newer one (AL-2671 FR-54)", async () => {
  const t = schedule(
    [],
    [{ kind: "account_event", id, detail: "v2.core.account.updated|acct_A" }],
  );

  const before: string[] = [];

  const retrieve = vi.fn(async () => {
    before.push(...t.rpc.mock.calls.map(([fn]) => fn));

    return { id: "acct_A", livemode: false };
  });

  await runMoneySchedule({ ...t.deps, accountReader: () => ({ retrieve }) });

  expect(retrieve).toHaveBeenCalledOnce();
  expect(before).toContain("claim_provider_event");
  expect(before).not.toContain("apply_account_event");
  expect(t.calls("apply_account_event")).toHaveLength(1);
});

test("holds an account for longer than its slowest event can take", async () => {
  const t = schedule([invoiceEvent("invoice.paid")]);
  await runMoneySchedule(t.deps);

  expect(t.calls("claim_provider_event")).toEqual([
    { p_event_id: id, p_lease_seconds: 30 },
  ]);
  expect(3 * DATABASE_CALL_DEADLINE_MS + ACCOUNT_READ_DEADLINE_MS).toBeLessThan(
    30_000,
  );
});

test("aborts a stalled monthly scan and reports it while legacy work still completes", async () => {
  vi.useFakeTimers();
  const t = schedule([], [{ kind: "unpaid", id }]);

  const rpc: MoneyScheduleRpc = (fn, args, options) =>
    fn === "recurring_due_work"
      ? Promise.withResolvers<never>().promise
      : t.rpc(fn, args, options);

  const tracked = vi.fn(rpc);
  const pending = runMoneySchedule({ ...t.deps, rpc: tracked });
  await vi.advanceTimersByTimeAsync(5000);
  const { parts } = await pending;

  expect(
    tracked.mock.calls.find(([fn]) => fn === "recurring_due_work")?.[2]?.signal
      ?.aborted,
  ).toBe(true);
  expect(parts.find((part) => part.part === "worker")).toMatchObject({
    status: "failed",
    failures: 1,
    error: "recurring_due_work_failed",
  });
  expect(t.calls("abandon_unpaid_intake")).toEqual([{ p_donation_id: id }]);
  expect(parts.find((part) => part.part === "sweep")).toMatchObject({
    handled: 1,
    deferred: 0,
  });
});

test("processes monthly events when the legacy scan times out", async () => {
  vi.useFakeTimers();
  const t = schedule([invoiceEvent("invoice.payment_failed")]);

  const rpc: MoneyScheduleRpc = (fn, args, options) =>
    fn === "money_due_work"
      ? Promise.withResolvers<never>().promise
      : t.rpc(fn, args, options);

  const pending = runMoneySchedule({ ...t.deps, rpc });
  await vi.advanceTimersByTimeAsync(5000);
  const { parts } = await pending;
  expect(t.calls("apply_invoice")).toHaveLength(1);
  expect(parts.find((part) => part.part === "events")).toMatchObject({
    status: "failed",
    handled: 1,
    error: "deadline_passed money_due_work",
  });
});

test("makes progress on both queues when each has enough slow operations to use the whole tick", async () => {
  vi.useFakeTimers();

  const t = schedule(
    [
      ...[stop, id, tenant].map((key) => ({ kind: "recurring_op", id: key })),
      invoiceEvent("invoice.payment_failed"),
    ],
    [id, tenant, stop].map((key) => ({ kind: "operation", id: key })),
  );

  t.disable.mockImplementation(async () => {
    await delay(15_000);

    return { result: "succeeded", providerObjectId: "in_1" };
  });

  const runOperation = vi.fn(async (_request: { operationId: string }) => {
    await delay(15_000);

    return {
      sent: false as const,
      claim: { data: { outcome: "not_due" }, error: null },
    };
  });

  const pending = runMoneySchedule({ ...t.deps, runOperation });
  await vi.advanceTimersByTimeAsync(1);
  expect(t.calls("claim_recurring_op").length).toBeLessThanOrEqual(1);
  await vi.advanceTimersByTimeAsync(44_999);
  const { parts } = await pending;

  expect(runOperation).toHaveBeenCalledWith(
    expect.objectContaining({ operationId: id }),
  );
  expect(t.disable).toHaveBeenCalledWith(
    expect.objectContaining({
      account: "acct_A",
      idempotencyKey: "inv:acct_A:false:in_1:disable_auto_advance",
      params: invoiceParams,
    }),
  );
  expect(t.calls("apply_invoice")).toHaveLength(1);
  expect(t.calls("claim_recurring_op")).toHaveLength(
    t.disable.mock.calls.length,
  );
  expect(parts.map((part) => part.part)).toEqual([
    "worker",
    "sweep",
    "events",
    "posting",
    "reconciliation",
  ]);
  const worker = entryAt(parts, 0);
  expect(worker.handled).toBe(
    runOperation.mock.calls.length + t.disable.mock.calls.length,
  );
  expect(worker.deferred).toBe(6 - worker.handled);
  expect(worker.deferred).toBeGreaterThan(0);
  expect(vi.getTimerCount()).toBe(0);
});

test("settles both event streams without competing for the same connected account lease", async () => {
  vi.useFakeTimers();

  const t = schedule(
    [invoiceEvent("invoice.payment_failed")],
    [{ kind: "payment_event", id: stop, detail: "payment_intent.succeeded" }],
  );

  let busy = false;

  const rpc: MoneyScheduleRpc = async (fn, args, options) => {
    if (fn === "claim_provider_event") {
      if (busy) {
        return {
          data: { claimed: false, outcome: "account_busy" },
          error: null,
        };
      }

      busy = true;
    }

    if (fn === "apply_invoice" || fn === "apply_payment_outcome") {
      await delay(100);
      busy = false;
    }

    return await t.rpc(fn, args, options);
  };

  const pending = runMoneySchedule({ ...t.deps, rpc });
  await vi.advanceTimersByTimeAsync(500);
  const { parts } = await pending;
  expect(parts.find((part) => part.part === "events")).toMatchObject({
    handled: 2,
    deferred: 0,
  });
  expect(t.calls("apply_payment_outcome")).toEqual([
    { p_event_id: stop, p_attempt: 3 },
  ]);
  expect(t.calls("apply_invoice")).toHaveLength(1);
});

test("keeps legacy events moving after a failed renewal releases its account lease, even during a slow disable", async () => {
  vi.useFakeTimers();

  const t = schedule(
    [invoiceEvent("invoice.payment_failed")],
    [{ kind: "payment_event", id: stop, detail: "payment_intent.succeeded" }],
  );

  t.answers.apply_invoice = { outcome: "applied", disable_op_id: stop };
  t.disable.mockImplementation(async () => {
    await delay(35_000);

    return { result: "succeeded", providerObjectId: "in_1" };
  });

  const rpc: MoneyScheduleRpc = async (fn, args, options) => {
    if (fn === "money_due_work") {
      await delay(100);
    }

    return await t.rpc(fn, args, options);
  };

  const pending = runMoneySchedule({ ...t.deps, rpc });
  await vi.advanceTimersByTimeAsync(45_000);
  const { parts } = await pending;

  expect(t.disable).toHaveBeenCalledOnce();
  expect(t.calls("apply_payment_outcome")).toEqual([
    { p_event_id: stop, p_attempt: 3 },
  ]);
  expect(parts.find((part) => part.part === "events")).toMatchObject({
    handled: 2,
    deferred: 0,
  });
});

test("settles an invoice or subscription event the monthly path does not claim as an ordinary payment event", async () => {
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

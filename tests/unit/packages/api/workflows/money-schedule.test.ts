import { Stripe } from "../../../../../packages/api/node_modules/stripe/esm/stripe.esm.node";
import { STRIPE_API_VERSION } from "../../../../../packages/api/src/stripe/api-version";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import type { JsonObject } from "@asym/database/types";
import {
  isText,
  isNumeric,
  isObjectValue,
} from "../../../../../packages/auth/guards";
import { z } from "zod";
import { afterAll, afterEach, assert, describe, expect, it, vi } from "vitest";
import {
  AUTO_POSTING_BUDGET_MS,
  MONEY_SCHEDULE_PARTS,
  POSTING_FAILURE_STOP,
  POSTING_LOST_STOP,
  PROVIDER_REVERSAL_WINDOW_SECONDS,
  runMoneySchedule,
  classifyProviderReadFailure,
  sendOneOperation,
} from "../../../../../packages/api/src/donate/money-schedule";
import type {
  MoneyScheduleDeps,
  MoneyScheduleRpc,
  PaymentReader,
  ProviderDispute,
  ProviderPayment,
  ProviderRefund,
} from "../../../../../packages/api/src/donate/money-schedule";
import {
  accountReaderFor,
  moneySchedule,
  moneyScheduleHandler,
  paymentReaderFor,
  paymentStateFor,
} from "../../../../../packages/api/src/workflows/functions/money-schedule";

const transportFailures: unknown[] = [];

const stripeConfig = vi.spyOn(Stripe.prototype, "_getPropsFromConfig");
const stripeAuth = vi.spyOn(Stripe.prototype, "_setAuthenticator");

function refuseStripeRead(): never {
  const error = new Error("Unexpected Stripe request");
  transportFailures.push(error);
  throw error;
}

const stripeRequest = vi
  .spyOn(Stripe.StripeResource.prototype, "_makeRequest")
  .mockImplementation(refuseStripeRead);

afterEach(() => {
  stripeRequest.mockImplementation(refuseStripeRead);
  const rejected = transportFailures.splice(0);

  if (rejected.length > 0) {
    throw new AggregateError(rejected, "Unexpected offline request");
  }
});

afterAll(() => {
  vi.restoreAllMocks();
});

type StripeRequest = Parameters<
  typeof Stripe.StripeResource.prototype._makeRequest
>;

type StripeList = (
  params: StripeRequest[2],
  options: StripeRequest[3],
) => Promise<{ data: readonly unknown[]; has_more: unknown }>;

function stripeReads(
  replies: {
    paymentIntents?: {
      list?: StripeList;
      retrieve?: (
        id: string,
        params: StripeRequest[2],
        options: StripeRequest[3],
      ) => Promise<{ id: string; status: unknown }>;
    };
    refunds?: { list: StripeList };
    disputes?: { list: StripeList };
    account?: (
      id: string,
      params: { include: string[] },
    ) => Promise<{ id: string; livemode: boolean }>;
  },
  multipleClients = false,
) {
  let client: InstanceType<typeof Stripe.StripeResource>["_stripe"] | undefined;
  stripeRequest.mockImplementation(async function readStripe(
    this: InstanceType<typeof Stripe.StripeResource>,
    method,
    path,
    params,
    options,
  ) {
    try {
      client ??= this._stripe;

      if (method !== "GET" || (!multipleClients && this._stripe !== client)) {
        throw new Error("Unexpected Stripe operation or client");
      }

      if (path === "/v1/payment_intents" && replies.paymentIntents?.list) {
        return await replies.paymentIntents.list(params, options);
      }

      if (path === "/v1/refunds" && replies.refunds) {
        return await replies.refunds.list(params, options);
      }

      if (path === "/v1/disputes" && replies.disputes) {
        return await replies.disputes.list(params, options);
      }

      if (
        path.startsWith("/v1/payment_intents/") &&
        replies.paymentIntents?.retrieve
      ) {
        return await replies.paymentIntents.retrieve(
          path.slice("/v1/payment_intents/".length),
          params,
          options,
        );
      }

      if (path.startsWith("/v2/core/accounts/") && replies.account) {
        return await replies.account(
          path.slice("/v2/core/accounts/".length),
          z.strictObject({ include: z.array(z.string()) }).parse(params),
        );
      }

      throw new Error(`Unexpected Stripe read ${path}`);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  });
}

const OP = "11111111-1111-4111-8111-111111111111";
const INTAKE = "22222222-2222-4222-8222-222222222222";
const EVENT = "33333333-3333-4333-8333-333333333333";
const ACCOUNT_EVENT = "44444444-4444-4444-8444-444444444444";
const ACCOUNT_ROW = "55555555-5555-4555-8555-555555555555";
const TENANT = "66666666-6666-4666-8666-666666666666";
const OP2 = "77777777-7777-4777-8777-777777777777";
const OP3 = "88888888-8888-4888-8888-888888888888";

type Due = {
  kind: string;
  id: string;
  tenant_id: string;
  detail: string | null;
};

type RpcArgs = Parameters<MoneyScheduleRpc>[1] & JsonObject;

const hasReply = (args: RpcArgs) => Boolean(args.p_reply);

type RpcResult = Awaited<ReturnType<MoneyScheduleRpc>>;

type RpcAnswer = RpcResult | ((args: RpcArgs) => RpcResult);

const paymentPage = z.object({
  payments: z.array(z.object({ id: z.string() })),
  complete: z.boolean(),
  next_cursor: z.string().nullable(),
  created_gte: z.number().optional(),
  starting_after: z.string().nullable(),
});

const reversalPage = z.union([
  z.object({ kind: z.string(), position: z.literal(true) }),
  z.object({
    kind: z.string(),
    position: z.undefined().optional(),
    items: z.array(z.unknown()),
    complete: z.boolean(),
    next_cursor: z.string().nullable(),
    created_gte: z.number(),
    starting_after: z.string().nullable(),
  }),
]);

function fakeRpc(
  due: Due[] | { error: string },
  answers: Record<string, RpcAnswer> = {},
) {
  const calls: { fn: string; args: RpcArgs }[] = [];

  const rpc = vi.fn(async (fn: string, args: RpcArgs) => {
    calls.push({ fn, args });

    if (fn === "money_due_work") {
      return "error" in due
        ? { data: null, error: { message: due.error } }
        : { data: due, error: null };
    }

    if (fn === "claim_provider_operation") {
      return {
        data: { outcome: "not_due", operation_id: args.p_operation_id },
        error: null,
      };
    }

    if (fn === "claim_provider_event") {
      return {
        data: {
          claimed: true,
          terminal: false,
          outcome: "claimed",
          provider_read_account: "acct_alpha1",
          attempt: 2,
        },
        error: null,
      };
    }

    if (fn in answers) {
      const answer = answers[fn];
      assert.isDefined(answer);

      return "data" in answer ? answer : answer(args);
    }

    if (fn === "reconcile_payment_account") {
      return {
        data: {
          outcome: "in_line",
          binding_status: "active",
          payments_cursor: null,
          tenant_id: TENANT,
        },
        error: null,
      };
    }

    return { data: { outcome: "ok" }, error: null };
  });

  return { rpc, calls };
}

function comparedPage(args: RpcArgs) {
  const page = paymentPage.parse(args.p_page);

  return {
    data: {
      outcome: "compared",
      compared: page.payments.length,
      opened: [],
      complete: page.complete,
      payments_cursor: page.complete ? null : page.next_cursor,
      tenant_id: TENANT,
    },
    error: null,
  };
}

function deps(
  over: Partial<MoneyScheduleDeps> = {},
  rpc: MoneyScheduleRpc = fakeRpc([]).rpc,
): MoneyScheduleDeps {
  return {
    rpc,
    paymentAdapter: vi.fn(() => ({
      createPayment: vi.fn(),
      cancelPayment: vi.fn(),
    })),
    accountReader: vi.fn(() => ({
      retrieve: vi.fn(async (id: string) => ({ id, livemode: false })),
    })),
    ...over,
  };
}

const expectedParts = [
  "worker",
  "sweep",
  "events",
  "posting",
  "reconciliation",
];

describe("AL-2681 PR 2a: the money schedule, one step-free function on the */30 cadence (D-18, AL-2681 PR 2b: every tick first purges the limit's expired attempts)", () => {
  it("has five parts in a fixed order, posting after the events and before the reconciliation (AL-2681 WP8b 2a-worker)", () => {
    expect(MONEY_SCHEDULE_PARTS).toEqual(expectedParts);
  });

  it("with nothing due it reads once, every part leaves at once, and no provider or account client is made", async () => {
    const { rpc, calls } = fakeRpc([]);
    const d = deps({}, rpc);
    const result = await runMoneySchedule(d);
    expect(calls.map((c) => c.fn)).toEqual([
      "purge_intake_attempts",
      "money_due_work",
    ]);
    expect(result.parts.map((p) => [p.part, p.status, p.handled])).toEqual([
      ["worker", "idle", 0],
      ["sweep", "idle", 0],
      ["events", "idle", 0],
      ["posting", "idle", 0],
      ["reconciliation", "idle", 0],
    ]);
    expect(d.paymentAdapter).not.toHaveBeenCalled();
    expect(d.accountReader).not.toHaveBeenCalled();
  });

  it("a part that fails does not stop the others", async () => {
    const { rpc, calls } = fakeRpc([
      {
        kind: "operation",
        id: OP,
        tenant_id: TENANT,
        detail: "create_payment",
      },
      { kind: "unpaid", id: INTAKE, tenant_id: TENANT, detail: null },
      {
        kind: "payment_event",
        id: EVENT,
        tenant_id: TENANT,
        detail: "payment_intent.succeeded",
      },
    ]);

    const d = deps(
      {
        paymentAdapter: vi.fn(() => {
          throw new Error("Stripe is not configured for this environment.");
        }),
      },
      rpc,
    );

    const result = await runMoneySchedule(d);
    expect(result.parts.find((p) => p.part === "worker")).toMatchObject({
      status: "failed",
      failures: 1,
    });
    expect(result.parts.find((p) => p.part === "sweep")).toMatchObject({
      status: "done",
      handled: 1,
    });
    expect(result.parts.find((p) => p.part === "events")).toMatchObject({
      status: "done",
      handled: 1,
    });
    expect(calls.map((c) => c.fn)).toEqual([
      "purge_intake_attempts",
      "money_due_work",
      "abandon_unpaid_intake",
      "claim_provider_event",
      "apply_payment_outcome",
    ]);
  });

  it("the worker runs each due request through the worker's own claim", async () => {
    const { rpc, calls } = fakeRpc([
      {
        kind: "operation",
        id: OP,
        tenant_id: TENANT,
        detail: "create_payment",
      },
    ]);

    const result = await runMoneySchedule(deps({}, rpc));
    expect(calls.map((c) => c.fn)).toEqual([
      "purge_intake_attempts",
      "money_due_work",
      "claim_provider_operation",
    ]);
    const call1 = calls[2];
    assert.isDefined(call1);
    expect(call1.args).toMatchObject({ p_operation_id: OP });
    expect(result.parts[0]).toMatchObject({
      part: "worker",
      status: "done",
      handled: 1,
    });
  });

  it("events: a refund or dispute is deferred, a payment event applied, a failure recorded for a later attempt", async () => {
    const { rpc, calls } = fakeRpc(
      [
        {
          kind: "payment_event",
          id: EVENT,
          tenant_id: TENANT,
          detail: "charge.dispute.created",
        },
        {
          kind: "payment_event",
          id: ACCOUNT_EVENT,
          tenant_id: TENANT,
          detail: "payment_intent.succeeded",
        },
      ],
      {
        apply_payment_outcome: {
          data: null,
          error: { code: "XX000", message: "boom" },
        },
      },
    );

    const result = await runMoneySchedule(deps({}, rpc));
    expect(calls.map((c) => c.fn)).toEqual([
      "purge_intake_attempts",
      "money_due_work",
      "claim_provider_event",
      "defer_payment_event",
      "claim_provider_event",
      "apply_payment_outcome",
      "record_provider_event_failure",
    ]);
    const call2 = calls[3];
    assert.isDefined(call2);
    expect(call2.args).toEqual({ p_event_id: EVENT, p_attempt: 2 });
    expect(
      calls.at(-1)?.args,
      "a scheduled payment event with a transient apply error must remain retryable",
    ).toMatchObject({
      p_event_id: ACCOUNT_EVENT,
      p_attempt: 2,
      p_retryable: true,
      p_retry_delay_seconds: 60,
    });
    expect(result.parts.find((p) => p.part === "events")).toMatchObject({
      handled: 1,
      failures: 1,
    });
  });

  it("events: an account event re-reads its account, then applies it", async () => {
    const { rpc, calls } = fakeRpc([
      {
        kind: "account_event",
        id: ACCOUNT_EVENT,
        tenant_id: TENANT,
        detail: "v2.core.account.updated|acct_alpha1",
      },
    ]);

    const retrieve = vi.fn(async (id: string) => ({ id, livemode: false }));
    await runMoneySchedule(deps({ accountReader: () => ({ retrieve }) }, rpc));
    expect(retrieve).toHaveBeenCalledWith("acct_alpha1");
    expect(calls.map((c) => c.fn)).toEqual([
      "purge_intake_attempts",
      "money_due_work",
      "claim_provider_event",
      "apply_account_event",
    ]);
    const call3 = calls[3];
    assert.isDefined(call3);
    expect(call3.args).toEqual({
      p_event_id: ACCOUNT_EVENT,
      p_attempt: 2,
      p_snapshot: { id: "acct_alpha1", livemode: false },
    });
  });

  it("applies a signed account closure under lease without reading Stripe", async () => {
    const { rpc, calls } = fakeRpc([
      {
        kind: "account_event",
        id: ACCOUNT_EVENT,
        tenant_id: TENANT,
        detail: "v2.core.account.closed|acct_alpha1",
      },
    ]);

    const retrieve = vi.fn().mockRejectedValue(new Error("access lost"));
    await runMoneySchedule(deps({ accountReader: () => ({ retrieve }) }, rpc));

    expect(retrieve).not.toHaveBeenCalled();
    expect(
      calls.find((call) => call.fn === "apply_account_event")?.args,
    ).toEqual({
      p_event_id: ACCOUNT_EVENT,
      p_attempt: 2,
      p_snapshot: null,
    });
  });

  it("keeps a claimed account event retryable when the account read fails", async () => {
    const { rpc, calls } = fakeRpc([
      {
        kind: "account_event",
        id: ACCOUNT_EVENT,
        tenant_id: TENANT,
        detail: "v2.core.account.updated|acct_alpha1",
      },
    ]);

    const retrieve = vi.fn().mockRejectedValue(new Error("read failed"));

    await runMoneySchedule(deps({ accountReader: () => ({ retrieve }) }, rpc));

    expect(
      calls.find((call) => call.fn === "record_provider_event_failure")?.args,
      "account_fetch_failed must leave the claimed account event retryable",
    ).toMatchObject({
      p_event_id: ACCOUNT_EVENT,
      p_attempt: 2,
      p_error_code: "account_fetch_failed",
      p_retryable: true,
      p_retry_delay_seconds: 60,
    });
  });

  it("reconciliation reads each mapped account from the provider and hands the snapshot to the reconcile command", async () => {
    const { rpc, calls } = fakeRpc([
      {
        kind: "account",
        id: ACCOUNT_ROW,
        tenant_id: TENANT,
        detail: "acct_alpha1",
      },
    ]);

    const retrieve = vi.fn(async (id: string) => ({
      id,
      livemode: false,
      closed: true,
    }));

    const result = await runMoneySchedule(
      deps({ accountReader: () => ({ retrieve }) }, rpc),
    );

    expect(calls.map((c) => c.fn)).toEqual([
      "purge_intake_attempts",
      "money_due_work",
      "reconcile_payment_account",
    ]);
    const call4 = calls[2];
    assert.isDefined(call4);
    expect(call4.args).toEqual({
      p_account_id: ACCOUNT_ROW,
      p_snapshot: { id: "acct_alpha1", livemode: false, closed: true },
    });
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { status: "done", handled: 1 },
    );
  });

  it("starts no new work once its time budget is spent", async () => {
    const { rpc, calls } = fakeRpc([
      { kind: "unpaid", id: INTAKE, tenant_id: TENANT, detail: null },
      { kind: "unpaid", id: OP, tenant_id: TENANT, detail: null },
    ]);

    let now = 0;
    const clock = () => now;

    const slow = vi.fn(async (fn: string, args: RpcArgs) => {
      if (fn === "abandon_unpaid_intake") {
        now += 60_000;
      }

      return await rpc(fn, args);
    });

    const result = await runMoneySchedule(
      deps({ clock, budgetMs: 45_000 }, slow),
    );

    expect(calls.filter((c) => c.fn === "abandon_unpaid_intake")).toHaveLength(
      1,
    );
    expect(result.parts.find((p) => p.part === "sweep")).toMatchObject({
      handled: 1,
      deferred: 1,
    });
  });

  it("a failed read fails every part, quietly, for the next tick", async () => {
    const { rpc } = fakeRpc({ error: "database down" });
    const result = await runMoneySchedule(deps({}, rpc));
    expect(result.parts).toMatchObject(
      expectedParts.map((part) => ({ part, status: "failed" })),
    );
  });

  it("the Inngest function: one cron, every thirty minutes, no retries, one at a time, and no step", async () => {
    expect(moneySchedule.opts.id).toBe("money-schedule");
    expect(moneySchedule.opts.triggers).toEqual([{ cron: "*/30 * * * *" }]);
    expect(moneySchedule.opts.retries).toBe(0);
    expect(moneySchedule.opts.concurrency).toEqual([{ limit: 1 }]);

    const step = new Proxy(
      {},
      {
        get: () => () => {
          throw new Error("the money schedule takes no step");
        },
      },
    );

    const run = vi.fn(async () => ({ parts: [] }));
    await expect(moneyScheduleHandler({ step }, run)).resolves.toEqual({
      parts: [],
    });
    expect(run).toHaveBeenCalledOnce();
  });
});

describe("AL-2681 part 2a fix round: the schedule tells the truth and keeps its time (D-18, AL-2681 PR 2b: every tick first purges the limit's expired attempts)", () => {
  it("F7 (a): a provider operation whose claim or whose result report came back as an RPC error is a failure, not handled; a benign skip is handled; each runs once", async () => {
    const { rpc } = fakeRpc(
      [OP, OP2, OP3].map((id) => ({
        kind: "operation",
        id,
        tenant_id: TENANT,
        detail: "create_payment",
      })),
    );

    const runOperation = vi.fn<RunOperation>(async ({ operationId }) => {
      if (operationId === OP) {
        return {
          sent: false,
          claim: { data: null, error: { message: "claim failed" } },
        };
      }

      if (operationId === OP2) {
        return {
          sent: true,
          claim: { data: { outcome: "claimed" }, error: null },
          attempt: 1,
          answer: { result: "succeeded", providerObjectId: "pi_inline1" },
          report: { data: null, error: { message: "report failed" } },
        };
      }

      return {
        sent: false,
        claim: { data: { outcome: "not_due" }, error: null },
      };
    });

    const result = await runMoneySchedule(deps({ runOperation }, rpc));

    expect(result.parts[0]).toMatchObject({
      part: "worker",
      status: "done",
      handled: 1,
      failures: 2,
    });
    expect(runOperation).toHaveBeenCalledTimes(3);
  });

  it("F7 (b): no provider read starts when less than the reader's deadline remains of the budget", async () => {
    const { rpc, calls } = fakeRpc([
      {
        kind: "account",
        id: ACCOUNT_ROW,
        tenant_id: TENANT,
        detail: "acct_alpha1",
      },
      {
        kind: "account_event",
        id: ACCOUNT_EVENT,
        tenant_id: TENANT,
        detail: "v2.core.account.updated|acct_alpha1",
      },
    ]);

    let now = 0;

    const timed = vi.fn(async (fn: string, args: RpcArgs) => {
      const answer = await rpc(fn, args);

      if (fn === "money_due_work") {
        now = 40_000;
      }

      return answer;
    });

    const retrieve = vi.fn(async (id: string) => ({ id, livemode: false }));

    const result = await runMoneySchedule(
      deps(
        {
          clock: () => now,
          budgetMs: 45_000,
          readerDeadlineMs: 10_000,
          accountReader: () => ({ retrieve }),
        },
        timed,
      ),
    );

    expect(retrieve).not.toHaveBeenCalled();
    expect(calls.map((c) => c.fn)).toEqual([
      "purge_intake_attempts",
      "money_due_work",
    ]);
    expect(result.parts.find((p) => p.part === "events")).toMatchObject({
      handled: 0,
      deferred: 1,
    });
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      {
        handled: 0,
        deferred: 1,
      },
    );
  });

  it("F7 (b): the schedule's account reader has a ten-second deadline and no automatic retry", () => {
    stripeConfig.mockClear();
    stripeAuth.mockClear();
    accountReaderFor("sk_test_schedule_reader");
    expect(stripeAuth).toHaveBeenCalledWith("sk_test_schedule_reader", null);
    expect(stripeConfig).toHaveBeenCalledWith({
      apiVersion: STRIPE_API_VERSION,
      timeout: 10_000,
      maxNetworkRetries: 0,
    });
  });

  it("F5: a reconciliation whose provider read throws hands the failure to the reconcile command and counts it failed", async () => {
    const { rpc, calls } = fakeRpc([
      {
        kind: "account",
        id: ACCOUNT_ROW,
        tenant_id: TENANT,
        detail: "acct_alpha1",
      },
    ]);

    const retrieve = vi.fn(async () => {
      throw new Error("Stripe timed out");
    });

    const result = await runMoneySchedule(
      deps({ accountReader: () => ({ retrieve }) }, rpc),
    );

    expect(calls.map((c) => c.fn)).toEqual([
      "purge_intake_attempts",
      "money_due_work",
      "reconcile_payment_account",
    ]);
    const call5 = calls[2];
    assert.isDefined(call5);
    expect(call5.args).toEqual({
      p_account_id: ACCOUNT_ROW,
      p_snapshot: { id: "acct_alpha1", livemode: false, read_failed: true },
    });
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      {
        handled: 0,
        failures: 1,
      },
    );
  });
});

describe("AL-2681 PR 2b: the schedule purges the limit's expired rows and keeps a send inside its budget", () => {
  it("each tick removes the limit's expired attempts first, also when nothing is due", async () => {
    const { rpc, calls } = fakeRpc([]);
    await runMoneySchedule(deps({}, rpc));
    expect(calls.map((c) => c.fn)).toEqual([
      "purge_intake_attempts",
      "money_due_work",
    ]);
  });

  it("guard (passes on the base): a failed purge does not stop the tick", async () => {
    const { rpc, calls } = fakeRpc([], {
      purge_intake_attempts: { data: null, error: { message: "purge failed" } },
    });

    const result = await runMoneySchedule(deps({}, rpc));
    expect(calls.map((c) => c.fn)).toContain("money_due_work");
    expect(result.parts).toMatchObject(
      expectedParts.map((part) => ({ part, status: "idle" })),
    );
  });

  it("item 34: an operation is handed the time left of the budget, and none starts with less than a send and its report left", async () => {
    const { rpc } = fakeRpc(
      [OP, OP2].map((id) => ({
        kind: "operation",
        id,
        tenant_id: TENANT,
        detail: null,
      })),
    );

    let now = 0;
    const budgets: (number | undefined)[] = [];

    const runOperation = vi.fn<RunOperation>(async (input) => {
      budgets.push(input.budgetMs);
      now += 31_000;

      return {
        sent: true,
        claim: { data: { outcome: "claimed" }, error: null },
        attempt: 1,
        answer: { result: "succeeded", providerObjectId: "pi_inline1" },
        report: linked(),
      };
    });

    const result = await runMoneySchedule(
      deps(
        {
          clock: () => now,
          budgetMs: 45_000,
          runOperation,
        },
        rpc,
      ),
    );

    expect(runOperation).toHaveBeenCalledOnce();
    expect(budgets).toEqual([45_000]);
    expect(result.parts.find((p) => p.part === "worker")).toMatchObject({
      handled: 1,
      deferred: 1,
    });
  });
});

type RunOperation = NonNullable<MoneyScheduleDeps["runOperation"]>;

type SentRun = Extract<Awaited<ReturnType<RunOperation>>, { report: unknown }>;

const linked = (objectId = "pi_inline1"): SentRun["report"] => ({
  data: {
    outcome: "linked",
    operation_id: OP,
    attempt: 1,
    provider_object_id: objectId,
  },
  error: null,
});

const sentWith = (
  report: SentRun["report"],
  objectId = "pi_inline1",
): RunOperation =>
  vi.fn<RunOperation>(async () => ({
    sent: true,
    claim: { data: { outcome: "claimed" }, error: null },
    attempt: 1,
    answer: { result: "succeeded", providerObjectId: objectId },
    report,
  }));

describe("AL-2681 PR 2b: one operation sent inline for the intake route", () => {
  it("runs the operation through the runner with a 25-second budget and answers its PaymentIntent only when it succeeded", async () => {
    const runOperation = vi
      .fn<RunOperation>()
      .mockResolvedValueOnce({
        sent: true,
        claim: { data: { outcome: "claimed" }, error: null },
        attempt: 1,
        answer: { result: "succeeded", providerObjectId: "pi_inline1" },
        report: linked(),
      })
      .mockResolvedValueOnce({
        sent: true,
        claim: { data: { outcome: "claimed" }, error: null },
        attempt: 2,
        answer: { result: "unknown", errorCode: "stripe_timeout" },
        report: {
          data: { outcome: "retry_scheduled", operation_id: OP, attempt: 2 },
          error: null,
        },
      });

    const { rpc } = fakeRpc([]);
    const base = deps({ runOperation }, rpc);
    await expect(sendOneOperation(base, OP)).resolves.toEqual({
      paymentIntentId: "pi_inline1",
    });
    await expect(sendOneOperation(base, OP)).resolves.toBeNull();
    expect(runOperation.mock.calls.map(([input]) => input.budgetMs)).toEqual([
      25_000, 25_000,
    ]);
  });
});

describe("AL-2681 part C item 50: a payment is handed to the browser only when its provider result is recorded", () => {
  it("Stripe created the payment but recording its result failed: no PaymentIntent is answered, so the route answers 503 and hands out no client secret", async () => {
    const runOperation = sentWith({
      data: null,
      error: { message: "could not record the result" },
    });

    await expect(
      sendOneOperation(deps({ runOperation }), OP),
    ).resolves.toBeNull();
  });

  it("the result recorded as linked to this PaymentIntent: the PaymentIntent is answered", async () => {
    await expect(
      sendOneOperation(deps({ runOperation: sentWith(linked()) }), OP),
    ).resolves.toEqual({ paymentIntentId: "pi_inline1" });
  });
});

describe("AL-2681 part C fix round F2: a client secret is handed out only when the result was recorded as linked to this provider object", () => {
  it("already_linked to the same PaymentIntent counts as linked", async () => {
    const runOperation = sentWith({
      data: {
        outcome: "already_linked",
        operation_id: OP,
        attempt: 1,
        provider_object_id: "pi_inline1",
      },
      error: null,
    });

    await expect(sendOneOperation(deps({ runOperation }), OP)).resolves.toEqual(
      {
        paymentIntentId: "pi_inline1",
      },
    );
  });

  it.each<[string, SentRun["report"]]>([
    [
      "unknown_anchor with no error",
      { data: { outcome: "unknown_anchor", operation_id: OP }, error: null },
    ],
    ["a null body with no error", { data: null, error: null }],
    ["linked to another PaymentIntent", linked("pi_other")],
    [
      "an outcome the command gives for another result",
      { data: { outcome: "refused", operation_id: OP }, error: null },
    ],
  ])("%s: no PaymentIntent is answered", async (_case, report) => {
    await expect(
      sendOneOperation(deps({ runOperation: sentWith(report) }), OP),
    ).resolves.toBeNull();
  });
});

describe("AL-2681 part C item 55: a refusal is a deferral, never work done", () => {
  it("a claim refused for an organization or a binding that is not active is counted as deferred, not handled", async () => {
    const { rpc } = fakeRpc(
      [OP, OP2, OP3].map((id) => ({
        kind: "operation",
        id,
        tenant_id: TENANT,
        detail: "create_payment",
      })),
    );

    const outcomes = new Map([
      [OP, "organization_inactive"],
      [OP2, "binding_inactive"],
      [OP3, "closed"],
    ]);

    const runOperation = vi.fn<RunOperation>(async ({ operationId }) => ({
      sent: false,
      claim: {
        data: { outcome: outcomes.get(operationId), operation_id: operationId },
        error: null,
      },
    }));

    const result = await runMoneySchedule(deps({ runOperation }, rpc));
    expect(result.parts[0]).toMatchObject({
      part: "worker",
      status: "done",
      handled: 1,
      failures: 0,
      deferred: 2,
    });
  });
});

describe("AL-2681 WP8c pull request 1, issue 2857 items 20, 21, 27, 28 and 29: the schedule compares payments, flags lost access, and spends nothing it should not", () => {
  const accountDue = (id = ACCOUNT_ROW, detail = "acct_alpha1"): Due => ({
    kind: "account",
    id,
    tenant_id: TENANT,
    detail,
  });

  const accountRefusal = () =>
    Object.assign(new Error("The account no longer grants access."), {
      type: "StripePermissionError",
      code: "account_invalid",
      statusCode: 403,
    });

  const intent = (id: string, status = "succeeded") => ({
    id,
    object: "payment_intent" as const,
    status,
    amount: 2000,
    amount_received: status === "succeeded" ? 2000 : 0,
    currency: "usd",
    livemode: false,
    created: 1_895_000_000,
  });

  it("item 21: a read the provider refuses for the account itself is handed to reconcile as access lost and counts as handled", async () => {
    const { rpc, calls } = fakeRpc([accountDue()]);

    const retrieve = vi.fn(async () => {
      throw accountRefusal();
    });

    const result = await runMoneySchedule(
      deps({ accountReader: () => ({ retrieve }) }, rpc),
    );

    expect(
      calls.find((c) => c.fn === "reconcile_payment_account")?.args,
    ).toEqual({
      p_account_id: ACCOUNT_ROW,
      p_snapshot: { id: "acct_alpha1", livemode: false, access_lost: true },
    });
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { handled: 1, failures: 0 },
    );
  });

  it.each([
    [
      "a bad platform key (401)",
      { type: "StripeAuthenticationError", statusCode: 401 },
    ],
    ["a generic 403", { type: "StripePermissionError", statusCode: 403 }],
    ["a timeout", { type: "StripeConnectionError" }],
    ["a 429", { type: "StripeRateLimitError", statusCode: 429 }],
    ["a 5xx", { type: "StripeAPIError", statusCode: 503 }],
  ])(
    "item 21: %s is a failed read for every account that shares it, never access lost",
    async (_label, fields) => {
      const { rpc, calls } = fakeRpc([
        accountDue(),
        accountDue(OP2, "acct_beta2"),
      ]);

      const retrieve = vi.fn(async () => {
        throw Object.assign(new Error("refused"), fields);
      });

      const result = await runMoneySchedule(
        deps({ accountReader: () => ({ retrieve }) }, rpc),
      );

      const snapshots = calls
        .filter((c) => c.fn === "reconcile_payment_account")
        .map((c) => c.args.p_snapshot);

      expect(snapshots).toEqual([
        { id: "acct_alpha1", livemode: false, read_failed: true },
        { id: "acct_beta2", livemode: false, read_failed: true },
      ]);
      expect(
        result.parts.find((p) => p.part === "reconciliation"),
      ).toMatchObject({ handled: 0, failures: 2 });
    },
  );

  it("item 20: after a reconciliation the account's payments are compared page by page past has_more, from the cursor reconcile handed back, and the last page completes the pass", async () => {
    const { rpc, calls } = fakeRpc([accountDue()], {
      reconcile_payment_account: {
        data: { outcome: "in_line", payments_cursor: "pi_resume1" },
        error: null,
      },
      compare_provider_payments: comparedPage,
    });

    const list = vi
      .fn<PaymentReader["list"]>()
      .mockResolvedValueOnce({
        payments: [intent("pi_page1a"), intent("pi_page1b")],
        hasMore: true,
      })
      .mockResolvedValueOnce({
        payments: [intent("pi_page2a", "canceled")],
        hasMore: false,
      });

    const result = await runMoneySchedule(
      deps({ paymentReader: () => ({ list }) }, rpc),
    );

    expect(list.mock.calls.map((c) => [c[0], c[1].startingAfter])).toEqual([
      ["acct_alpha1", "pi_resume1"],
      ["acct_alpha1", "pi_page1b"],
    ]);
    const timestamp: unknown = expect.any(Number);
    expect(
      calls
        .filter((c) => c.fn === "compare_provider_payments")
        .map((c) => c.args),
    ).toEqual([
      {
        p_account_id: ACCOUNT_ROW,
        p_page: {
          payments: [intent("pi_page1a"), intent("pi_page1b")],
          complete: false,
          next_cursor: "pi_page1b",
          listed_at: timestamp,
          created_gte: timestamp,
          starting_after: "pi_resume1",
        },
      },
      {
        p_account_id: ACCOUNT_ROW,
        p_page: {
          payments: [intent("pi_page2a", "canceled")],
          complete: true,
          next_cursor: null,
          listed_at: timestamp,
          created_gte: timestamp,
          starting_after: "pi_page1b",
        },
      },
    ]);
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { handled: 1, failures: 0 },
    );
  });

  it("PR 2901 review, note 4: every page names the cursor it continued from (none when it starts the pass), so the database takes it only from the cursor it holds; a refusal of a stale cursor is a refusal, as the window's is", async () => {
    const { rpc, calls } = fakeRpc([accountDue()], {
      reconcile_payment_account: {
        data: { outcome: "in_line", payments_cursor: null },
        error: null,
      },
      compare_provider_payments: (args: RpcArgs) =>
        paymentPage.parse(args.p_page).starting_after === null
          ? comparedPage(args)
          : {
              data: null,
              error: { code: "22023", message: "comparison_cursor_changed" },
            },
    });

    const list = vi
      .fn()
      .mockResolvedValueOnce({ payments: [intent("pi_one")], hasMore: true })
      .mockResolvedValueOnce({ payments: [intent("pi_two")], hasMore: false });

    const result = await runMoneySchedule(
      deps({ paymentReader: () => ({ list }) }, rpc),
    );

    expect(
      calls
        .filter((c) => c.fn === "compare_provider_payments")
        .map((c) => paymentPage.parse(c.args.p_page).starting_after),
    ).toEqual([null, "pi_one"]);
    const part = result.parts.find((p) => p.part === "reconciliation");
    assert.isDefined(part);
    expect(part).toMatchObject({ handled: 0, failures: 1 });
    expect(part.error).toMatch(
      /^comparison_refused 22023 comparison_cursor_changed/,
    );
    await expect(
      moneyScheduleHandler({ step: {} }, async () => result),
    ).rejects.toThrow(/comparison_cursor_changed/);
  });

  it("item 20: a list interrupted by a failure keeps the cursor of the last compared page, and the next tick resumes there; a pass the budget cuts short does the same", async () => {
    const { rpc, calls } = fakeRpc([accountDue()], {
      reconcile_payment_account: {
        data: { outcome: "in_line", payments_cursor: null },
        error: null,
      },
      compare_provider_payments: comparedPage,
    });

    const list = vi
      .fn()
      .mockResolvedValueOnce({ payments: [intent("pi_one")], hasMore: true })
      .mockRejectedValueOnce(new Error("socket hang up"));

    const result = await runMoneySchedule(
      deps({ paymentReader: () => ({ list }) }, rpc),
    );

    const compared = calls.filter((c) => c.fn === "compare_provider_payments");
    const timestamp: unknown = expect.any(Number);
    expect(compared.map((c) => c.args.p_page)).toEqual([
      {
        payments: [intent("pi_one")],
        complete: false,
        next_cursor: "pi_one",
        listed_at: timestamp,
        created_gte: timestamp,
        starting_after: null,
      },
    ]);
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { handled: 0, failures: 1 },
    );

    let now = 0;

    const budgeted = fakeRpc([accountDue()], {
      reconcile_payment_account: {
        data: { outcome: "in_line", payments_cursor: "pi_one" },
        error: null,
      },
      compare_provider_payments: comparedPage,
    });

    const slowList = vi.fn<PaymentReader["list"]>(async () => {
      now += 36_000;

      return { payments: [intent("pi_two")], hasMore: true };
    });

    await runMoneySchedule(
      deps(
        {
          clock: () => now,
          budgetMs: 45_000,
          readerDeadlineMs: 10_000,
          paymentReader: () => ({ list: slowList }),
        },
        budgeted.rpc,
      ),
    );
    expect(slowList).toHaveBeenCalledOnce();
    const firstCall = slowList.mock.calls[0];
    assert.isDefined(firstCall);
    expect(firstCall[1]).toMatchObject({
      startingAfter: "pi_one",
    });
  });

  it("item 20: no comparison when the account's read failed or its access was lost; a reconcile error compares nothing", async () => {
    for (const retrieve of [
      vi.fn(async () => {
        throw new Error("Stripe timed out");
      }),
      vi.fn(async () => {
        throw accountRefusal();
      }),
    ]) {
      const list = vi.fn();
      const { rpc } = fakeRpc([accountDue()]);
      await runMoneySchedule(
        deps(
          {
            accountReader: () => ({ retrieve }),
            paymentReader: () => ({ list }),
          },
          rpc,
        ),
      );
      expect(list).not.toHaveBeenCalled();
    }

    const list = vi.fn();

    const { rpc } = fakeRpc([accountDue()], {
      reconcile_payment_account: {
        data: null,
        error: { code: "22023", message: "snapshot_mismatch" },
      },
    });

    await runMoneySchedule(deps({ paymentReader: () => ({ list }) }, rpc));
    expect(list).not.toHaveBeenCalled();
  });

  it("item 28: with 26 accounts listed and a budget that reads only some, the unread accounts are never reconciled, so they keep their place at the front; a failed read is reconciled and rotates behind", async () => {
    const due = Array.from({ length: 26 }, (_, n) =>
      accountDue(
        `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
        `acct_n${n}`,
      ),
    );

    const { rpc, calls } = fakeRpc(due);
    let now = 0;

    const retrieve = vi.fn(async (id: string) => {
      now += 9000;

      if (id === "acct_n1") {
        throw new Error("Stripe timed out");
      }

      return { id, livemode: false };
    });

    const result = await runMoneySchedule(
      deps(
        {
          clock: () => now,
          budgetMs: 45_000,
          readerDeadlineMs: 10_000,
          accountReader: () => ({ retrieve }),
        },
        rpc,
      ),
    );

    const reconciled = calls
      .filter((c) => c.fn === "reconcile_payment_account")
      .map((c) => c.args.p_account_id);

    expect(reconciled).toEqual(
      due.slice(0, reconciled.length).map((d) => d.id),
    );
    expect(reconciled.length).toBeLessThan(26);
    const second = due[1];
    assert.isDefined(second);
    expect(
      calls.find(
        (c) =>
          c.fn === "reconcile_payment_account" &&
          c.args.p_account_id === second.id,
      )?.args.p_snapshot,
    ).toEqual({ id: "acct_n1", livemode: false, read_failed: true });
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { deferred: 26 - reconciled.length },
    );
  });

  it("item 27: an event whose claim is neither taken nor final (a busy account) is deferred, not handled", async () => {
    const { rpc } = fakeRpc(
      [
        {
          kind: "payment_event",
          id: EVENT,
          tenant_id: TENANT,
          detail: "payment_intent.succeeded",
        },
      ],
      {},
    );

    const busy = vi.fn(async (fn: string, args: RpcArgs) =>
      fn === "claim_provider_event"
        ? {
            data: {
              claimed: false,
              terminal: false,
              outcome: "account_busy",
            },
            error: null,
          }
        : await rpc(fn, args),
    );

    const result = await runMoneySchedule(deps({}, busy));
    expect(result.parts.find((p) => p.part === "events")).toMatchObject({
      handled: 0,
      deferred: 1,
      failures: 0,
    });
  });

  it("item 27: a claim that answers a final state (already processed) is handled", async () => {
    const { rpc } = fakeRpc([
      {
        kind: "payment_event",
        id: EVENT,
        tenant_id: TENANT,
        detail: "payment_intent.succeeded",
      },
    ]);

    const final = vi.fn(async (fn: string, args: RpcArgs) =>
      fn === "claim_provider_event"
        ? {
            data: { claimed: false, terminal: true, outcome: "processed" },
            error: null,
          }
        : await rpc(fn, args),
    );

    const result = await runMoneySchedule(deps({}, final));
    expect(result.parts.find((p) => p.part === "events")).toMatchObject({
      handled: 1,
      deferred: 0,
    });
  });

  it.each([
    ["awaiting_staff_posting", 1, 0],
    ["total_explained", 1, 0],
    ["waiting_for_evidence", 0, 1],
  ] as const)(
    "counts a refund reduction answered %s",
    async (outcome, handled, deferred) => {
      const { rpc } = fakeRpc(
        [{ kind: "refund_event", id: EVENT, tenant_id: TENANT, detail: null }],
        {
          claim_deferred_refund: {
            data: { claimed: true, attempt: 7 },
            error: null,
          },
          reduce_deferred_refund: { data: { outcome }, error: null },
        },
      );

      const result = await runMoneySchedule(deps({}, rpc));
      expect(result.parts.find((part) => part.part === "events")).toMatchObject(
        {
          handled,
          deferred,
          failures: 0,
        },
      );
    },
  );

  it.each(["refund", "dispute"])(
    "claims a deferred %s and passes its winning attempt to the reducer",
    async (kind) => {
      const { rpc, calls } = fakeRpc(
        [{ kind: `${kind}_event`, id: EVENT, tenant_id: TENANT, detail: null }],
        {
          [`claim_deferred_${kind}`]: {
            data: { claimed: true, attempt: 7 },
            error: null,
          },
          [`reduce_deferred_${kind}`]: {
            data: { outcome: "applied" },
            error: null,
          },
        },
      );

      const result = await runMoneySchedule(deps({}, rpc));
      expect(calls.filter((c) => c.fn.includes(kind))).toEqual([
        { fn: `claim_deferred_${kind}`, args: { p_event_id: EVENT } },
        {
          fn: `reduce_deferred_${kind}`,
          args: { p_event_id: EVENT, p_attempt: 7 },
        },
      ]);
      expect(result.parts.find((p) => p.part === "events")).toMatchObject({
        handled: 1,
        failures: 0,
      });
    },
  );

  it("item 29: an account reader that cannot be built claims no account event and records no failure, so no attempt is spent", async () => {
    const { rpc, calls } = fakeRpc([
      {
        kind: "account_event",
        id: ACCOUNT_EVENT,
        tenant_id: TENANT,
        detail: "v2.core.account.updated|acct_alpha1",
      },
    ]);

    const result = await runMoneySchedule(
      deps(
        {
          accountReader: () => {
            throw new Error("STRIPE_SECRET_KEY must be a test key");
          },
        },
        rpc,
      ),
    );

    expect(calls.map((c) => c.fn)).not.toContain("claim_provider_event");
    expect(calls.map((c) => c.fn)).not.toContain(
      "record_provider_event_failure",
    );
    expect(result.parts.find((p) => p.part === "events")).toMatchObject({
      handled: 0,
      failures: 1,
    });
  });

  it("item 20: the schedule's payment reader is test-mode only, reads one account with a ten-second deadline and no automatic retry, and pages within the comparison window", async () => {
    stripeConfig.mockClear();
    stripeAuth.mockClear();

    const listMock = vi.fn(async () => ({
      data: [
        {
          ...intent("pi_listed"),
          metadata: { asym_gift: "x" },
          client_secret: "pi_listed_secret_should_not_travel",
        },
      ],
      has_more: false,
    }));

    stripeReads({
      paymentIntents: { list: listMock },
    });
    const reader = paymentReaderFor("sk_test_schedule_reader");
    expect(stripeAuth).toHaveBeenCalledWith("sk_test_schedule_reader", null);
    expect(stripeConfig).toHaveBeenCalledWith({
      apiVersion: STRIPE_API_VERSION,
      timeout: 10_000,
      maxNetworkRetries: 0,
    });

    const page = await reader.list("acct_alpha1", {
      startingAfter: "pi_after",
      createdGte: 1_890_000_000,
    });

    expect(listMock).toHaveBeenCalledWith(
      {
        limit: 100,
        starting_after: "pi_after",
        created: { gte: 1_890_000_000 },
        expand: ["data.latest_charge"],
      },
      { stripeAccount: "acct_alpha1" },
    );
    expect(page).toEqual({
      payments: [{ ...intent("pi_listed"), paid_at: null }],
      hasMore: false,
    });
  });
});

describe("AL-2681 WP8c fix round: the schedule's comparison, access loss and cancel (R3, R4, R6, R9, R11)", () => {
  const accountDue = (id = ACCOUNT_ROW, detail = "acct_alpha1"): Due => ({
    kind: "account",
    id,
    tenant_id: TENANT,
    detail,
  });

  const stripeError = (fields: {
    statusCode?: number;
    type?: string;
    code?: string;
    raw?: { code: string; statusCode?: number };
  }) => Object.assign(new Error("refused"), fields);

  const intent = (id: string) => ({
    id,
    object: "payment_intent" as const,
    status: "succeeded",
    amount: 2000,
    amount_received: 2000,
    currency: "usd",
    livemode: false,
    created: 1_895_000_000,
  });

  it.each([
    [
      "a 403 permission error coded account_invalid",
      {
        type: "StripePermissionError",
        statusCode: 403,
        code: "account_invalid",
      },
      "access_lost",
    ],
    [
      "a 403 whose raw answer is coded account_invalid",
      { statusCode: 403, raw: { code: "account_invalid" } },
      "access_lost",
    ],
    [
      "a 403 whose raw answer carries the status and the code",
      { raw: { statusCode: 403, code: "account_invalid" } },
      "access_lost",
    ],
    [
      "account_invalid with no status",
      { code: "account_invalid" },
      "read_failed",
    ],
    [
      "account_invalid on a 400",
      { statusCode: 400, code: "account_invalid" },
      "read_failed",
    ],
    [
      "a 401 (a bad platform key)",
      { type: "StripeAuthenticationError", statusCode: 401 },
      "read_failed",
    ],
    [
      "a generic 403",
      { type: "StripePermissionError", statusCode: 403 },
      "read_failed",
    ],
    [
      "a 404 not_found (an account read v2 may answer)",
      { statusCode: 404, code: "not_found" },
      "read_failed",
    ],
    ["a 429", { type: "StripeRateLimitError", statusCode: 429 }, "read_failed"],
    ["a 5xx", { type: "StripeAPIError", statusCode: 503 }, "read_failed"],
    ["a timeout", { type: "StripeConnectionError" }, "read_failed"],
  ])("R4: %s classifies as %s", (_label, fields, expected) => {
    expect(classifyProviderReadFailure(stripeError(fields))).toBe(expected);
  });

  it("R4: anything that is not an error object reads as failed", () => {
    for (const value of [null, undefined, "account_invalid", 403]) {
      expect(classifyProviderReadFailure(value)).toBe("read_failed");
    }
  });

  it("R4: a 403 account_invalid on a page of the payment list flags the account once and stops its comparison", async () => {
    for (const failingPage of [1, 2]) {
      const { rpc, calls } = fakeRpc([accountDue()], {
        reconcile_payment_account: {
          data: { outcome: "in_line", payments_cursor: null },
          error: null,
        },
        compare_provider_payments: comparedPage,
      });

      const list = vi.fn(async () => {
        if (list.mock.calls.length >= failingPage) {
          throw stripeError({
            type: "StripePermissionError",
            statusCode: 403,
            code: "account_invalid",
          });
        }

        return { payments: [intent("pi_one")], hasMore: true };
      });

      const result = await runMoneySchedule(
        deps({ paymentReader: () => ({ list }) }, rpc),
      );

      const reconciles = calls
        .filter((c) => c.fn === "reconcile_payment_account")
        .map((c) => c.args.p_snapshot);

      expect(reconciles).toEqual([
        { id: "acct_alpha1", livemode: false },
        { id: "acct_alpha1", livemode: false, access_lost: true },
      ]);
      expect(
        calls.filter((c) => c.fn === "compare_provider_payments"),
      ).toHaveLength(failingPage - 1);
      expect(list).toHaveBeenCalledTimes(failingPage);
      expect(
        result.parts.find((p) => p.part === "reconciliation"),
      ).toMatchObject({ handled: 1, failures: 0 });
    }
  });

  it("R4: any other failure on the payment list flags nobody and counts as a failed read", async () => {
    const { rpc, calls } = fakeRpc([accountDue()], {
      reconcile_payment_account: {
        data: { outcome: "in_line", payments_cursor: null },
        error: null,
      },
    });

    const list = vi.fn(async () => {
      throw stripeError({ type: "StripePermissionError", statusCode: 403 });
    });

    const result = await runMoneySchedule(
      deps({ paymentReader: () => ({ list }) }, rpc),
    );

    expect(
      calls.filter((c) => c.fn === "reconcile_payment_account"),
    ).toHaveLength(1);
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { handled: 0, failures: 1 },
    );
  });

  it("R3, with the read reserved (PR 2901 review, note 3): an account with less time left than its read, its reconcile and one page is deferred before the provider is read, so it keeps its place and spends no read", async () => {
    let now = 0;
    const base = fakeRpc([accountDue()]);

    const rpc = vi.fn(async (fn: string, args: RpcArgs) => {
      const answer = await base.rpc(fn, args);

      if (fn === "money_due_work") {
        now = 34_000;
      }

      return answer;
    });

    const list = vi.fn();

    const retrieve = vi.fn(async (id: string) => {
      now += 1500;

      return { id, livemode: false };
    });

    const result = await runMoneySchedule(
      deps(
        {
          clock: () => now,
          budgetMs: 45_000,
          readerDeadlineMs: 10_000,
          accountReader: () => ({ retrieve }),
          paymentReader: () => ({ list }),
        },
        rpc,
      ),
    );

    expect(retrieve).not.toHaveBeenCalled();
    expect(base.calls.map((c) => c.fn)).not.toContain(
      "reconcile_payment_account",
    );
    expect(list).not.toHaveBeenCalled();
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { handled: 0, deferred: 1, failures: 0 },
    );
  });

  it("R3, as the comparison pass now reads it (PR 2901 review, outcome 3): a tick begins no page it cannot finish, so an account whose reconcile returns with less time than a list and its comparison is deferred, with its pass where the database has it", async () => {
    let now = 0;

    const base = fakeRpc([accountDue()], {
      compare_provider_payments: comparedPage,
    });

    const rpc = vi.fn(async (fn: string, args: RpcArgs) => {
      const answer = await base.rpc(fn, args);

      if (fn === "money_due_work") {
        now = 10_000;
      }

      if (fn === "reconcile_payment_account") {
        now += 20_000;
      }

      return answer;
    });

    const list = vi.fn(async () => ({
      payments: [intent("pi_one")],
      hasMore: true,
    }));

    const result = await runMoneySchedule(
      deps(
        {
          clock: () => now,
          budgetMs: 45_000,
          readerDeadlineMs: 10_000,
          databaseDeadlineMs: 5000,
          paymentReader: () => ({ list }),
        },
        rpc,
      ),
    );

    expect(
      base.calls.filter((c) => c.fn === "reconcile_payment_account"),
    ).toHaveLength(1);
    expect(list).not.toHaveBeenCalled();
    expect(
      base.calls.filter((c) => c.fn === "compare_provider_payments"),
    ).toHaveLength(0);
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { handled: 0, failures: 0, deferred: 1 },
    );
  });

  it("R6: the payment reader never normalises a list item's object or mode (D-18, AL-2681 reconciliation worker guards: the reader now refuses such an item itself as provider_listing_malformed, naming it, so the page never reaches the comparison)", async () => {
    for (const item of [
      { ...intent("pi_charge"), object: "charge" },
      { ...intent("pi_nomode"), livemode: undefined },
      { ...intent("pi_textmode"), livemode: "true" },
    ]) {
      stripeReads({
        paymentIntents: {
          list: vi.fn(async () => ({ data: [item], has_more: false })),
        },
      });

      await expect(
        paymentReaderFor("sk_test_schedule_reader").list("acct_alpha1", {
          createdGte: 1_890_000_000,
        }),
      ).rejects.toThrow(
        new RegExp(`^provider_listing_malformed \\S+ ${item.id} `),
      );
    }
  });

  it("R9: a claim that answers unknown_anchor is a failure of the tick's count, not a deferral", async () => {
    const { rpc } = fakeRpc([
      {
        kind: "payment_event",
        id: EVENT,
        tenant_id: TENANT,
        detail: "payment_intent.succeeded",
      },
    ]);

    const unknown = vi.fn(async (fn: string, args: RpcArgs) =>
      fn === "claim_provider_event"
        ? {
            data: {
              claimed: false,
              terminal: true,
              outcome: "unknown_anchor",
              event_id: EVENT,
            },
            error: null,
          }
        : await rpc(fn, args),
    );

    const result = await runMoneySchedule(deps({}, unknown));
    expect(result.parts.find((p) => p.part === "events")).toMatchObject({
      handled: 0,
      deferred: 0,
      failures: 1,
    });
  });

  it("R11: a fourth decline the schedule applies has its cancel sent in the same tick, after the apply", async () => {
    const order: string[] = [];

    const { rpc } = fakeRpc(
      [
        {
          kind: "payment_event",
          id: EVENT,
          tenant_id: TENANT,
          detail: "payment_intent.payment_failed",
        },
      ],
      {
        apply_payment_outcome: {
          data: {
            outcome: "abandoned",
            reason: "fourth_decline",
            cancel_operation_id: OP3,
          },
          error: null,
        },
      },
    );

    const traced = vi.fn(async (fn: string, args: RpcArgs) => {
      order.push(fn);

      return await rpc(fn, args);
    });

    const runOperation = vi.fn<RunOperation>(async ({ operationId }) => {
      order.push(`send:${operationId}`);

      return {
        sent: true,
        claim: { data: { outcome: "claimed" }, error: null },
        attempt: 1,
        answer: { result: "succeeded", providerObjectId: "pi_inline1" },
        report: linked(),
      };
    });

    const result = await runMoneySchedule(deps({ runOperation }, traced));

    expect(runOperation).toHaveBeenCalledOnce();
    const firstCall1 = runOperation.mock.calls[0];
    assert.isDefined(firstCall1);
    expect(firstCall1[0]).toMatchObject({ operationId: OP3 });
    expect(order.indexOf(`send:${OP3}`)).toBeGreaterThan(
      order.indexOf("apply_payment_outcome"),
    );
    expect(result.parts.find((p) => p.part === "events")).toMatchObject({
      handled: 1,
      failures: 0,
    });
  });

  it("R11: no cancel is sent when the apply queued none, when the tick has no budget left for a send, or when the send fails (the next tick sends it)", async () => {
    const due = [
      {
        kind: "payment_event",
        id: EVENT,
        tenant_id: TENANT,
        detail: "payment_intent.payment_failed",
      },
    ];

    const none = fakeRpc(due, {
      apply_payment_outcome: { data: { outcome: "applied" }, error: null },
    });

    const idle = vi.fn<RunOperation>();
    await runMoneySchedule(deps({ runOperation: idle }, none.rpc));
    expect(idle).not.toHaveBeenCalled();

    let now = 0;

    const late = fakeRpc(due, {
      apply_payment_outcome: {
        data: { outcome: "abandoned", cancel_operation_id: OP3 },
        error: null,
      },
    });

    const lateRpc = vi.fn(async (fn: string, args: RpcArgs) => {
      const answer = await late.rpc(fn, args);

      if (fn === "apply_payment_outcome") {
        now = 44_000;
      }

      return answer;
    });

    const skipped = vi.fn<RunOperation>();
    await runMoneySchedule(
      deps(
        { runOperation: skipped, clock: () => now, budgetMs: 45_000 },
        lateRpc,
      ),
    );
    expect(skipped).not.toHaveBeenCalled();

    const failing = fakeRpc(due, {
      apply_payment_outcome: {
        data: { outcome: "abandoned", cancel_operation_id: OP3 },
        error: null,
      },
    });

    const broken = vi.fn(async () => {
      throw new Error("Stripe unavailable");
    });

    const result = await runMoneySchedule(
      deps({ runOperation: broken }, failing.rpc),
    );

    expect(broken).toHaveBeenCalledOnce();
    expect(result.parts.find((p) => p.part === "events")).toMatchObject({
      handled: 1,
      failures: 0,
    });
  });
});

describe("AL-2681 WP8c second addendum A11 and A12: the provider's page as Stripe listed it", () => {
  const listed = (over: {
    amount?: number | null;
    amount_received?: number | null;
    latest_charge?: unknown;
    created?: number | null;
    status?: unknown;
    object?: string;
    livemode?: unknown;
    id?: string;
  }) => ({
    id: "pi_listed2",
    object: "payment_intent",
    status: "succeeded",
    amount: 2000,
    amount_received: 2000,
    currency: "usd",
    livemode: false,
    created: 1_895_000_000,
    ...over,
  });

  it("A11: the list expands each intent's latest charge and passes that charge's time as when the payment was made; an intent with no charge passes none", async () => {
    const listMock = vi.fn(async () => ({
      data: [
        listed({
          id: "pi_paid2",
          latest_charge: {
            id: "ch_1",
            object: "charge",
            created: 1_895_007_000,
          },
        }),
        listed({
          id: "pi_open2",
          status: "requires_payment_method",
          amount_received: 0,
          latest_charge: null,
        }),
      ],
      has_more: false,
    }));

    stripeReads({
      paymentIntents: { list: listMock },
    });

    const page = await paymentReaderFor("sk_test_schedule_reader").list(
      "acct_alpha1",
      { createdGte: 1_890_000_000 },
    );

    expect(listMock).toHaveBeenCalledWith(
      {
        limit: 100,
        created: { gte: 1_890_000_000 },
        expand: ["data.latest_charge"],
      },
      { stripeAccount: "acct_alpha1" },
    );
    expect(page.payments.map((p) => [p.id, p.paid_at])).toEqual([
      ["pi_paid2", 1_895_007_000],
      ["pi_open2", null],
    ]);
  });

  it("A12: an amount Stripe did not give is passed as it came, never as zero, so the comparison refuses the page", async () => {
    const listMock = vi.fn(async () => ({
      data: [listed({ amount: null, amount_received: null })],
      has_more: false,
    }));

    stripeReads({
      paymentIntents: { list: listMock },
    });

    const page = await paymentReaderFor("sk_test_schedule_reader").list(
      "acct_alpha1",
      { createdGte: 1_890_000_000 },
    );

    expect(page.payments[0]).toMatchObject({
      amount: null,
      amount_received: null,
    });
  });

  it("issue 2857 item 103: a status Stripe did not give, or gave as something other than text, is never passed as the text 'undefined' or 'null' (D-18, AL-2681 reconciliation worker guards: the reader now refuses it, and an empty status, as provider_listing_malformed before any comparison, while a text status passes as it came)", async () => {
    for (const status of [undefined, null, 7, ""]) {
      stripeReads({
        paymentIntents: {
          list: vi.fn(async () => ({
            data: [listed({ id: "pi_badstatus", status })],
            has_more: false,
          })),
        },
      });

      await expect(
        paymentReaderFor("sk_test_schedule_reader").list("acct_alpha1", {
          createdGte: 1_890_000_000,
        }),
      ).rejects.toThrow(
        /^provider_listing_malformed payment_intent pi_badstatus /,
      );
    }

    stripeReads({
      paymentIntents: {
        list: vi.fn(async () => ({
          data: [listed({ id: "pi_textstatus" })],
          has_more: false,
        })),
      },
    });

    const page = await paymentReaderFor("sk_test_schedule_reader").list(
      "acct_alpha1",
      { createdGte: 1_890_000_000 },
    );

    expect(page.payments.map((p) => [p.id, p.status])).toEqual([
      ["pi_textstatus", "succeeded"],
    ]);
  });
});

describe("AL-2681 WP8c third list A16: a page the comparison refuses is never silent", () => {
  const account = (id: string, detail: string): Due => ({
    kind: "account",
    id,
    tenant_id: TENANT,
    detail,
  });

  it("(a) the refusal is kept with its code in the account's part, every other account is still compared, and the run ends failed", async () => {
    const second = "77777777-7777-4777-8777-777777777777";

    const { rpc, calls } = fakeRpc(
      [account(ACCOUNT_ROW, "acct_alpha1"), account(second, "acct_beta1")],
      {
        reconcile_payment_account: {
          data: { outcome: "in_line", payments_cursor: null },
          error: null,
        },
        compare_provider_payments: {
          data: null,
          error: { code: "22023", message: "comparison_page_malformed" },
        },
      },
    );

    const list = vi.fn(async () => ({
      payments: [
        {
          id: "pi_listed3",
          object: "payment_intent" as const,
          status: "succeeded",
          amount: 2000,
          amount_received: null,
          currency: "usd",
          livemode: false,
          created: 1_895_000_000,
        },
      ],
      hasMore: false,
    }));

    const result = await runMoneySchedule(
      deps({ paymentReader: () => ({ list }) }, rpc),
    );

    expect(
      calls
        .filter((c) => c.fn === "compare_provider_payments")
        .map((c) => c.args.p_account_id),
    ).toEqual([ACCOUNT_ROW, second]);
    const part = result.parts.find((p) => p.part === "reconciliation");
    assert.isDefined(part);
    expect(part).toMatchObject({ failures: 2 });
    expect(part.error).toMatch(/22023/);
    expect(part.error).toMatch(/comparison_page_malformed/);
    await expect(
      moneyScheduleHandler({ step: {} }, async () => result),
    ).rejects.toThrow(/comparison_page_malformed/);
  });

  it("(b) a creation time Stripe did not give is never passed as zero (D-18, AL-2681 reconciliation worker guards: the reader now refuses it as provider_listing_malformed before any comparison)", async () => {
    const listMock = vi.fn(async () => ({
      data: [
        {
          id: "pi_listed4",
          object: "payment_intent",
          status: "succeeded",
          amount: 2000,
          amount_received: 2000,
          currency: "usd",
          livemode: false,
          created: null,
        },
      ],
      has_more: false,
    }));

    stripeReads({
      paymentIntents: { list: listMock },
    });

    await expect(
      paymentReaderFor("sk_test_schedule_reader").list("acct_alpha1", {
        createdGte: 1_890_000_000,
      }),
    ).rejects.toThrow(/^provider_listing_malformed payment_intent pi_listed4 /);
  });
});

describe("AL-2681 WP8c corrections 4 (1): a refused page is never overwritten by a later account's other failure", () => {
  it("account 1's page is refused, account 2's list then throws: the part keeps the refusal and the run ends failed", async () => {
    const second = "88888888-8888-4888-8888-888888888888";

    const { rpc } = fakeRpc(
      [
        {
          kind: "account",
          id: ACCOUNT_ROW,
          tenant_id: TENANT,
          detail: "acct_alpha1",
        },
        {
          kind: "account",
          id: second,
          tenant_id: TENANT,
          detail: "acct_beta1",
        },
      ],
      {
        reconcile_payment_account: {
          data: { outcome: "in_line", payments_cursor: null },
          error: null,
        },
        compare_provider_payments: {
          data: null,
          error: { code: "22023", message: "comparison_page_malformed" },
        },
      },
    );

    const list = vi
      .fn()
      .mockResolvedValueOnce({
        payments: [
          {
            id: "pi_listed5",
            object: "payment_intent" as const,
            status: "succeeded",
            amount: 2000,
            amount_received: null,
            currency: "usd",
            livemode: false,
            created: 1_895_000_000,
          },
        ],
        hasMore: false,
      })
      .mockRejectedValueOnce(new Error("Stripe timed out"));

    const result = await runMoneySchedule(
      deps({ paymentReader: () => ({ list }) }, rpc),
    );

    const part = result.parts.find((p) => p.part === "reconciliation");
    assert.isDefined(part);
    expect(part).toMatchObject({ failures: 2 });
    expect(part.error).toMatch(/^comparison_refused 22023/);
    await expect(
      moneyScheduleHandler({ step: {} }, async () => result),
    ).rejects.toThrow(/comparison_page_malformed/);
  });
});

describe("AL-2681 issue 2857 item 61: the repeat check's provider reading", () => {
  it("reads one PaymentIntent on its own connected account in test mode, with a short deadline and no retry, and hands back five fields only", async () => {
    stripeConfig.mockClear();
    stripeAuth.mockClear();

    const retrieve = vi.fn(async () => ({
      id: "pi_read1",
      object: "payment_intent",
      status: "requires_action",
      amount: 6000,
      currency: "usd",
      livemode: false,
      client_secret: "pi_read1_secret_never",
      metadata: { asym_gift: "x" },
      last_payment_error: null,
    }));

    stripeReads({
      paymentIntents: { retrieve },
    });

    const reading = await paymentStateFor(
      { account: "acct_alpha1", paymentIntentId: "pi_read1" },
      "sk_test_repeat_reader",
    );

    expect(stripeAuth).toHaveBeenCalledWith("sk_test_repeat_reader", null);
    expect(stripeConfig).toHaveBeenCalledWith({
      apiVersion: STRIPE_API_VERSION,
      timeout: 5000,
      maxNetworkRetries: 0,
    });
    expect(retrieve).toHaveBeenCalledWith("pi_read1", undefined, {
      stripeAccount: "acct_alpha1",
    });
    expect(reading).toEqual({
      id: "pi_read1",
      status: "requires_action",
      amount: 6000,
      currency: "usd",
      livemode: false,
    });
  });

  it("a live key is refused before any client is made", async () => {
    stripeConfig.mockClear();
    stripeAuth.mockClear();
    await expect(
      paymentStateFor(
        { account: "acct_alpha1", paymentIntentId: "pi_read1" },
        "sk_live_never",
      ),
    ).rejects.toThrow(/Live Stripe keys are refused/);
    expect(stripeConfig).not.toHaveBeenCalled();
    expect(stripeAuth).not.toHaveBeenCalled();
  });
});

describe("AL-2681 WP8b 2a-worker: the schedule posts an organization's clean gifts through the worker's own entry, in the same run", () => {
  const GIFTS = [
    "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1",
    "b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2",
    "c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3",
    "d4d4d4d4-d4d4-4d4d-8d4d-d4d4d4d4d4d4",
    "e5e5e5e5-e5e5-4e5e-8e5e-e5e5e5e5e5e5",
    "f6f6f6f6-f6f6-4f6f-8f6f-f6f6f6f6f6f6",
    "a7a7a7a7-a7a7-4a7a-8a7a-a7a7a7a7a7a7",
    "b8b8b8b8-b8b8-4b8b-8b8b-b8b8b8b8b8b8",
    "c9c9c9c9-c9c9-4c9c-8c9c-c9c9c9c9c9c9",
  ];

  function postingRpc(
    answers: (
      | { data: unknown; error: null }
      | { data: null; error: { code?: string; message: string } }
      | Error
    )[],
  ) {
    const calls: { fn: string; args: RpcArgs }[] = [];

    const due = answers.map((_, i) => ({
      kind: "auto_post",
      id: GIFTS[i],
      tenant_id: TENANT,
      detail: null,
    }));

    const rpc = vi.fn(async (fn: string, args: RpcArgs) => {
      calls.push({ fn, args });

      if (fn === "money_due_work") {
        return { data: due, error: null };
      }

      if (fn === "auto_post_staged_gift") {
        const answer =
          answers[GIFTS.indexOf(z.string().parse(args.p_staged_gift_id))];

        assert.isDefined(answer);

        if (answer instanceof Error) {
          throw answer;
        }

        return answer;
      }

      return { data: { outcome: "ok" }, error: null };
    });

    return { rpc, calls };
  }

  it("each due gift goes to public.auto_post_staged_gift by its id alone, never with an organization, and no provider or account client is made", async () => {
    const { rpc, calls } = postingRpc([
      { data: { outcome: "posted" }, error: null },
    ]);

    const d = deps({}, rpc);
    const result = await runMoneySchedule(d);
    expect(calls.map((c) => c.fn)).toEqual([
      "purge_intake_attempts",
      "money_due_work",
      "auto_post_staged_gift",
    ]);
    const call6 = calls[2];
    assert.isDefined(call6);
    expect(call6.args).toEqual({ p_staged_gift_id: GIFTS[0] });
    expect(result.parts.find((p) => p.part === "posting")).toMatchObject({
      status: "done",
      handled: 1,
      failures: 0,
      deferred: 0,
    });
    expect(d.paymentAdapter).not.toHaveBeenCalled();
    expect(d.accountReader).not.toHaveBeenCalled();
  });

  it("a gift posted, already posted, sent to a person or refused is handled; one that waits or whose setting went off is deferred; unknown_anchor, an RPC error or an answer with no outcome is a failure", async () => {
    const { rpc } = postingRpc([
      { data: { outcome: "posted" }, error: null },
      { data: { outcome: "already_posted" }, error: null },
      { data: { outcome: "held" }, error: null },
      { data: { outcome: "refused" }, error: null },
      { data: { outcome: "waiting" }, error: null },
      { data: { outcome: "auto_posting_off" }, error: null },
      { data: { outcome: "unknown_anchor" }, error: null },
      { data: null, error: { code: "42501", message: "not_found" } },
      { data: null, error: null },
    ]);

    const result = await runMoneySchedule(deps({}, rpc));
    expect(result.parts.find((p) => p.part === "posting")).toMatchObject({
      status: "done",
      handled: 4,
      deferred: 2,
      failures: 3,
    });
  });

  it("a failed post of one gift does not stop the next, in the order money_due_work listed them", async () => {
    const { rpc, calls } = postingRpc([
      new Error("connection reset"),
      { data: null, error: { code: "40P01", message: "deadlock detected" } },
      { data: { outcome: "posted" }, error: null },
    ]);

    const result = await runMoneySchedule(deps({}, rpc));
    expect(
      calls
        .filter((c) => c.fn === "auto_post_staged_gift")
        .map((c) => c.args.p_staged_gift_id),
    ).toEqual([GIFTS[0], GIFTS[1], GIFTS[2]]);
    expect(result.parts.find((p) => p.part === "posting")).toMatchObject({
      status: "done",
      handled: 1,
      failures: 2,
      error: "connection reset",
    });
  });

  it("once the run's time is spent no further gift is posted; the rest are deferred to the next run", async () => {
    let now = 0;

    const { rpc, calls } = postingRpc([
      { data: { outcome: "posted" }, error: null },
      { data: { outcome: "posted" }, error: null },
      { data: { outcome: "posted" }, error: null },
    ]);

    const timed = vi.fn(async (fn: string, args: RpcArgs) => {
      const answer = await rpc(fn, args);

      if (fn === "auto_post_staged_gift") {
        now += 30_000;
      }

      return answer;
    });

    const result = await runMoneySchedule(
      deps({ clock: () => now, budgetMs: 45_000 }, timed),
    );

    expect(calls.filter((c) => c.fn === "auto_post_staged_gift")).toHaveLength(
      2,
    );
    expect(result.parts.find((p) => p.part === "posting")).toMatchObject({
      handled: 2,
      deferred: 1,
    });
  });

  it("the batch is money_due_work's own limit: the schedule asks for the same bounded number as before and posts only what it was given", async () => {
    const { rpc, calls } = postingRpc([
      { data: { outcome: "posted" }, error: null },
      { data: { outcome: "posted" }, error: null },
    ]);

    await runMoneySchedule(deps({ limit: 2 }, rpc));
    expect(calls.find((c) => c.fn === "money_due_work")?.args).toEqual({
      p_limit: 2,
    });
    expect(calls.filter((c) => c.fn === "auto_post_staged_gift")).toHaveLength(
      2,
    );
  });
});

describe("AL-2671 FR-33: one run posts due gifts page after page within its own time, and stops when posting itself is failing", () => {
  const giftId = (n: number) =>
    `a1a1a1a1-a1a1-4a1a-8a1a-${String(n).padStart(12, "0")}`;

  const tenantId = (n: number) =>
    `b2b2b2b2-b2b2-4b2b-8b2b-${String(n).padStart(12, "0")}`;

  type Gift = { id: string; tenant_id: string };

  const gifts = (count: number, tenantOf: (n: number) => number = () => 1) =>
    Array.from({ length: count }, (_, n) => ({
      id: giftId(n),
      tenant_id: tenantId(tenantOf(n)),
    }));

  function queueRpc(
    due: Gift[],
    answer: (id: string) => RpcResult | Promise<RpcResult> = () => ({
      data: { outcome: "posted" },
      error: null,
    }),
  ) {
    const waiting = new Map(due.map((gift) => [gift.id, gift]));
    const posts: string[] = [];
    const reads: RpcArgs[] = [];

    const rpc = vi.fn(async (fn: string, args: RpcArgs): Promise<RpcResult> => {
      if (fn === "money_due_work") {
        return {
          data: [...waiting.values()]
            .slice(0, Number(args.p_limit))
            .map((gift) => ({ kind: "auto_post", ...gift, detail: null })),
          error: null,
        };
      }

      if (fn === "auto_post_due_work") {
        reads.push(structuredClone(args));

        const tried = new Set(z.array(z.string()).parse(args.p_tried));
        const all = [...waiting.values()];

        return {
          data: [
            ...all.filter((gift) => !tried.has(gift.id)),
            ...all.filter((gift) => tried.has(gift.id)),
          ]
            .slice(0, Number(args.p_limit))
            .map((gift) => ({
              ...gift,
              due: waiting.size,
              oldest_due_seconds: 7200,
            })),
          error: null,
        };
      }

      if (fn === "auto_post_staged_gift") {
        const id = z.string().parse(args.p_staged_gift_id);
        posts.push(id);
        const answered = await answer(id);

        if (
          z
            .object({ outcome: z.enum(["posted", "held"]) })
            .safeParse(answered.data).success
        ) {
          waiting.delete(id);
        }

        return answered;
      }

      return { data: null, error: null };
    });

    return { rpc, posts, reads };
  }

  const posting = (result: Awaited<ReturnType<typeof runMoneySchedule>>) =>
    result.parts.find((p) => p.part === "posting");

  it("a run with nothing to post still says so: none due and no oldest one, and the queue is not read again", async () => {
    const queue = queueRpc([]);
    const result = await runMoneySchedule(deps({}, queue.rpc));

    expect(posting(result)).toEqual({
      part: "posting",
      status: "idle",
      handled: 0,
      failures: 0,
      deferred: 0,
      unfinished: 0,
      due: 0,
      oldestDueSeconds: null,
    });
    expect(queue.reads).toEqual([]);
  });

  it("reads the next page only while the last one was full, and tries each gift once", async () => {
    const due = gifts(560);
    const queue = queueRpc(due);
    const result = await runMoneySchedule(deps({}, queue.rpc));

    expect(queue.posts).toEqual(due.map((gift) => gift.id));
    expect(queue.reads).toEqual(
      [25, 525].map((tried) => ({
        p_limit: 500,
        p_tried: due.slice(0, tried).map((gift) => gift.id),
      })),
    );
    expect(posting(result)).toMatchObject({
      handled: 560,
      due: 0,
      oldestDueSeconds: null,
    });
  });

  it("names every gift it has tried, posted or not, so each organization's turns go on from one page to the next and none is tried again", async () => {
    const due = gifts(40);

    const queue = queueRpc(due, (id) =>
      id === giftId(0)
        ? {
            data: { outcome: "failed", failed_sqlstate: "40001" },
            error: null,
          }
        : { data: { outcome: "posted" }, error: null },
    );

    const result = await runMoneySchedule(deps({}, queue.rpc));

    expect(queue.posts.filter((id) => id === giftId(0))).toHaveLength(1);
    expect(queue.reads).toEqual([
      { p_limit: 500, p_tried: due.slice(0, 25).map((gift) => gift.id) },
      { p_limit: 1, p_tried: due.map((gift) => gift.id) },
    ]);
    expect(posting(result)).toMatchObject({
      handled: 39,
      failures: 1,
      due: 1,
      oldestDueSeconds: 7200,
    });
  });

  it("25 failed posts in a row end posting for the run, held ones included, so a broken release puts no more gifts on hold in a run than before; one success starts the count again", async () => {
    expect(POSTING_FAILURE_STOP).toBe(25);

    const broken = queueRpc(gifts(200), () => ({
      data: {
        outcome: "held",
        recorded: ["auto_post_failed"],
        failed_sqlstate: "P0001",
      },
      error: null,
    }));

    const stopped = await runMoneySchedule(deps({}, broken.rpc));

    expect(broken.posts).toHaveLength(25);
    expect(posting(stopped)).toMatchObject({ handled: 25, due: 175 });

    const once = queueRpc(gifts(200), (id) =>
      id === giftId(20)
        ? { data: { outcome: "posted" }, error: null }
        : { data: null, error: { code: "XX000", message: "refused" } },
    );

    await runMoneySchedule(deps({}, once.rpc));

    expect(once.posts).toHaveLength(46);
  });

  it("a post lost at its deadline ends the run for that organization alone, never beside a second post in it; three organizations lost end posting", async () => {
    const never = () => new Promise<never>(() => {});

    const one = queueRpc(
      gifts(12, (n) => n % 3),
      (id) =>
        id === giftId(0)
          ? never()
          : { data: { outcome: "posted" }, error: null },
    );

    const result = await runMoneySchedule(
      deps({ databaseDeadlineMs: 20 }, one.rpc),
    );

    expect(one.posts).toEqual(
      gifts(12)
        .map((gift) => gift.id)
        .filter((_id, n) => n === 0 || n % 3 !== 0),
    );
    expect(posting(result)).toMatchObject({
      handled: 8,
      unfinished: 1,
      deferred: 3,
      due: 4,
    });

    expect(POSTING_LOST_STOP).toBe(3);

    const all = queueRpc(
      gifts(12, (n) => n),
      never,
    );

    await runMoneySchedule(deps({ databaseDeadlineMs: 20 }, all.rpc));

    expect(all.posts).toHaveLength(3);
  });

  it("posting has its own time: it goes on past the other parts' 45 seconds, and the accounts after it still get theirs", async () => {
    let now = 0;
    const queue = queueRpc(gifts(100));

    const rpc: MoneyScheduleRpc = async (fn, args) => {
      if (fn === "money_due_work") {
        const page = await queue.rpc(fn, args);

        return {
          data: [
            ...z.array(z.json()).parse(page.data),
            { kind: "account", id: ACCOUNT_ROW, detail: "acct_alpha1" },
          ],
          error: null,
        };
      }

      if (fn === "auto_post_staged_gift") {
        now += 2000;
      }

      return fn === "reconcile_payment_account"
        ? {
            data: { outcome: "in_line", payments_cursor: null },
            error: null,
          }
        : await queue.rpc(fn, args);
    };

    const result = await runMoneySchedule(
      deps({ clock: () => now, postingBudgetMs: AUTO_POSTING_BUDGET_MS }, rpc),
    );

    expect(queue.posts).toHaveLength(88);
    expect(now).toBeLessThan(AUTO_POSTING_BUDGET_MS);
    expect(posting(result)).toMatchObject({ handled: 88, due: 12 });
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { handled: 1, deferred: 0 },
    );
  });

  it("a next page of the queue that cannot be read leaves the run's posts in place, says the rest is unknown, and fails the part with a code (AL-2671 FR-149)", async () => {
    const queue = queueRpc(gifts(60));

    const rpc: MoneyScheduleRpc = async (fn, args) =>
      fn === "auto_post_due_work"
        ? { data: null, error: { code: "57014", message: "canceled" } }
        : await queue.rpc(fn, args);

    const result = await runMoneySchedule(deps({}, rpc));

    expect(posting(result)).toMatchObject({
      status: "failed",
      handled: 25,
      due: null,
      oldestDueSeconds: null,
      error: "auto_post_due_work_failed 57014",
    });
  });
});

describe("AL-2681 the payments comparison pass (PR 2901 review, outcome 1): only a page the database compared is progress", () => {
  const accountDue = (id = ACCOUNT_ROW, detail = "acct_alpha1"): Due => ({
    kind: "account",
    id,
    tenant_id: TENANT,
    detail,
  });

  const intent = (id: string) => ({
    id,
    object: "payment_intent" as const,
    status: "succeeded",
    amount: 2000,
    amount_received: 2000,
    currency: "usd",
    livemode: false,
    created: 1_895_000_000,
  });

  const unknownAnchor = {
    data: { outcome: "unknown_anchor", account_id: ACCOUNT_ROW },
    error: null,
  };

  const onePageThenNone = () =>
    vi
      .fn()
      .mockResolvedValueOnce({ payments: [intent("pi_one")], hasMore: true })
      .mockResolvedValue({ payments: [], hasMore: false });

  const reconciliation = (
    result: Awaited<ReturnType<typeof runMoneySchedule>>,
  ) => {
    const part = result.parts.find((p) => p.part === "reconciliation");
    assert.isDefined(part);

    return part;
  };

  it("the page that would complete the pass is answered unknown_anchor: the pass is not done, the account fails with its reason, and the run is not failed as a refusal", async () => {
    const { rpc } = fakeRpc([accountDue()], {
      compare_provider_payments: unknownAnchor,
    });

    const list = vi.fn(async () => ({
      payments: [intent("pi_one")],
      hasMore: false,
    }));

    const result = await runMoneySchedule(
      deps({ paymentReader: () => ({ list }) }, rpc),
    );

    expect(reconciliation(result)).toMatchObject({ handled: 0, failures: 1 });
    expect(reconciliation(result).error).toMatch(
      /^comparison_unfinished unknown_anchor/,
    );
    await expect(
      moneyScheduleHandler({ step: {} }, async () => result),
    ).resolves.toBe(result);
  });

  it("a page that does not complete the pass is answered unknown_anchor: no next page is listed from a cursor the database never stored", async () => {
    const { rpc, calls } = fakeRpc([accountDue()], {
      compare_provider_payments: unknownAnchor,
    });

    const list = onePageThenNone();

    const result = await runMoneySchedule(
      deps({ paymentReader: () => ({ list }) }, rpc),
    );

    expect(list).toHaveBeenCalledOnce();
    expect(
      calls.filter((c) => c.fn === "compare_provider_payments"),
    ).toHaveLength(1);
    expect(reconciliation(result)).toMatchObject({ handled: 0, failures: 1 });
  });

  it.each<[string, unknown]>([
    ["no answer at all", null],
    ["an outcome the function never gives", { outcome: "skipped" }],
    [
      "compared, without saying whether the pass is complete",
      { outcome: "compared", payments_cursor: "pi_one" },
    ],
    [
      "compared and not complete, naming no cursor",
      { outcome: "compared", complete: false, payments_cursor: null },
    ],
    [
      "compared and complete, for a page the schedule sent as not complete",
      { outcome: "compared", complete: true, payments_cursor: null },
    ],
    [
      "compared, storing a cursor other than the page's",
      { outcome: "compared", complete: false, payments_cursor: "pi_other" },
    ],
  ])(
    "an answer that is none of the function's own (%s) throws: nothing further is listed, the account fails, and the run fails as a refusal",
    async (_label, data) => {
      const { rpc } = fakeRpc([accountDue()], {
        compare_provider_payments: { data, error: null },
      });

      const list = onePageThenNone();

      const result = await runMoneySchedule(
        deps({ paymentReader: () => ({ list }) }, rpc),
      );

      expect(list).toHaveBeenCalledOnce();
      expect(reconciliation(result)).toMatchObject({
        handled: 0,
        failures: 1,
      });
      expect(reconciliation(result).error).toMatch(
        /^comparison_refused unrecognized_answer/,
      );
      await expect(
        moneyScheduleHandler({ step: {} }, async () => result),
      ).rejects.toThrow(/unrecognized_answer/);
    },
  );

  it("each page goes on from the cursor the database answered for the page before", async () => {
    const { rpc } = fakeRpc([accountDue()], {
      compare_provider_payments: comparedPage,
    });

    const list = vi
      .fn<PaymentReader["list"]>()
      .mockResolvedValueOnce({
        payments: [intent("pi_first"), intent("pi_second")],
        hasMore: true,
      })
      .mockResolvedValueOnce({
        payments: [intent("pi_third")],
        hasMore: false,
      });

    const result = await runMoneySchedule(
      deps({ paymentReader: () => ({ list }) }, rpc),
    );

    expect(list.mock.calls.map((c) => c[1].startingAfter)).toEqual([
      undefined,
      "pi_second",
    ]);
    expect(reconciliation(result)).toMatchObject({ handled: 1, failures: 0 });
  });
});

describe("AL-2681 the money schedule's other commands (PR 2901 review, the class of outcome 1): an answer that found nothing to act on is never work done", () => {
  const unknownAnchor = (key: string, id: string) => ({
    data: { outcome: "unknown_anchor", [key]: id },
    error: null,
  });

  it("reconciliation: reconcile_payment_account answers unknown_anchor, so the account fails and its payments are not listed", async () => {
    const { rpc } = fakeRpc(
      [
        {
          kind: "account",
          id: ACCOUNT_ROW,
          tenant_id: TENANT,
          detail: "acct_alpha1",
        },
      ],
      { reconcile_payment_account: unknownAnchor("account_id", ACCOUNT_ROW) },
    );

    const list = vi.fn();

    const result = await runMoneySchedule(
      deps({ paymentReader: () => ({ list }) }, rpc),
    );

    expect(list).not.toHaveBeenCalled();
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { handled: 0, failures: 1 },
    );
  });

  it("reconciliation: an answer that is none of reconcile's own throws, so nothing is listed and the account fails", async () => {
    const { rpc } = fakeRpc(
      [
        {
          kind: "account",
          id: ACCOUNT_ROW,
          tenant_id: TENANT,
          detail: "acct_alpha1",
        },
      ],
      { reconcile_payment_account: { data: { outcome: "ok" }, error: null } },
    );

    const list = vi.fn();

    const result = await runMoneySchedule(
      deps({ paymentReader: () => ({ list }) }, rpc),
    );

    expect(list).not.toHaveBeenCalled();
    const part = result.parts.find((p) => p.part === "reconciliation");
    assert.isDefined(part);
    expect(part).toMatchObject({ handled: 0, failures: 1 });
    expect(part.error).toMatch(/^reconcile_unrecognized_answer/);
  });

  it("reconciliation: access lost, flagged to a reconcile that answers unknown_anchor, is a failure on the account read and on the payment list alike", async () => {
    const refusal = () =>
      Object.assign(new Error("The account no longer grants access."), {
        type: "StripePermissionError",
        code: "account_invalid",
        statusCode: 403,
      });

    const flaggedUnknown = (args: RpcArgs) =>
      z.object({ access_lost: z.boolean().optional() }).parse(args.p_snapshot)
        .access_lost === true
        ? unknownAnchor("account_id", ACCOUNT_ROW)
        : {
            data: {
              outcome: "in_line",
              binding_status: "active",
              payments_cursor: null,
              tenant_id: TENANT,
            },
            error: null,
          };

    const due = [
      {
        kind: "account",
        id: ACCOUNT_ROW,
        tenant_id: TENANT,
        detail: "acct_alpha1",
      },
    ];

    const onRead = fakeRpc(due, { reconcile_payment_account: flaggedUnknown });

    const readRefused = await runMoneySchedule(
      deps(
        {
          accountReader: () => ({
            retrieve: vi.fn(async () => {
              throw refusal();
            }),
          }),
        },
        onRead.rpc,
      ),
    );

    const onList = fakeRpc(due, { reconcile_payment_account: flaggedUnknown });

    const listRefused = await runMoneySchedule(
      deps(
        {
          paymentReader: () => ({
            list: vi.fn(async () => {
              throw refusal();
            }),
          }),
        },
        onList.rpc,
      ),
    );

    for (const result of [readRefused, listRefused]) {
      expect(
        result.parts.find((p) => p.part === "reconciliation"),
      ).toMatchObject({ handled: 0, failures: 1 });
    }
  });

  it("the sweep: abandon_unpaid_intake answers unknown_anchor, which is a failure, not an intake handled", async () => {
    const { rpc } = fakeRpc(
      [{ kind: "unpaid", id: INTAKE, tenant_id: TENANT, detail: null }],
      { abandon_unpaid_intake: unknownAnchor("donation_id", INTAKE) },
    );

    const result = await runMoneySchedule(deps({}, rpc));
    expect(result.parts.find((p) => p.part === "sweep")).toMatchObject({
      handled: 0,
      failures: 1,
    });
  });

  it("the events: a payment event applied, a refund deferred and an account event applied, each answered unknown_anchor, are failures with no failure recorded for an event that is not there", async () => {
    const { rpc, calls } = fakeRpc(
      [
        {
          kind: "payment_event",
          id: EVENT,
          tenant_id: TENANT,
          detail: "payment_intent.succeeded",
        },
        {
          kind: "payment_event",
          id: OP2,
          tenant_id: TENANT,
          detail: "charge.refunded",
        },
        {
          kind: "account_event",
          id: ACCOUNT_EVENT,
          tenant_id: TENANT,
          detail: "v2.core.account.updated|acct_alpha1",
        },
      ],
      {
        apply_payment_outcome: unknownAnchor("event_id", EVENT),
        defer_payment_event: unknownAnchor("event_id", OP2),
        apply_account_event: unknownAnchor("event_id", ACCOUNT_EVENT),
      },
    );

    const result = await runMoneySchedule(deps({}, rpc));
    expect(result.parts.find((p) => p.part === "events")).toMatchObject({
      handled: 0,
      failures: 3,
    });
    expect(calls.map((c) => c.fn)).not.toContain(
      "record_provider_event_failure",
    );
  });

  it("the worker: an operation whose claim, or whose result report, answers unknown_anchor is a failure, not handled", async () => {
    const { rpc } = fakeRpc(
      [OP, OP2].map((id) => ({
        kind: "operation",
        id,
        tenant_id: TENANT,
        detail: "create_payment",
      })),
    );

    const runOperation = vi.fn<RunOperation>(async ({ operationId }) =>
      operationId === OP
        ? {
            sent: false,
            claim: {
              data: { outcome: "unknown_anchor", operation_id: OP },
              error: null,
            },
          }
        : {
            sent: true,
            claim: { data: { outcome: "claimed" }, error: null },
            attempt: 1,
            answer: { result: "succeeded", providerObjectId: "pi_sent1" },
            report: {
              data: { outcome: "unknown_anchor", operation_id: OP2 },
              error: null,
            },
          },
    );

    const result = await runMoneySchedule(deps({ runOperation }, rpc));

    expect(result.parts[0]).toMatchObject({
      part: "worker",
      handled: 0,
      failures: 2,
    });
  });
});

describe("AL-2681 the payments comparison pass (PR 2901 review, outcome 3): the whole step is inside the budget", () => {
  const SECOND_ACCOUNT = "99999999-9999-4999-8999-999999999999";

  const accountDue = (id = ACCOUNT_ROW, detail = "acct_alpha1"): Due => ({
    kind: "account",
    id,
    tenant_id: TENANT,
    detail,
  });

  const intent = (id: string) => ({
    id,
    object: "payment_intent" as const,
    status: "succeeded",
    amount: 2000,
    amount_received: 2000,
    currency: "usd",
    livemode: false,
    created: 1_895_000_000,
  });

  type Options = { signal?: AbortSignal };

  function slowly(
    base: ReturnType<typeof fakeRpc>,
    slowFn: string,
    signals: AbortSignal[],
  ) {
    return vi.fn(async (fn: string, args: RpcArgs, options?: Options) => {
      if (fn !== slowFn) {
        return await base.rpc(fn, args);
      }

      if (options?.signal) {
        signals.push(options.signal);
      }

      const answer = await base.rpc(fn, args);
      await new Promise((resolve) => {
        setTimeout(resolve, 300);
      });

      return answer;
    });
  }

  const reconciledIds = (base: ReturnType<typeof fakeRpc>) =>
    base.calls
      .filter((c) => c.fn === "reconcile_payment_account")
      .map((c) => c.args.p_account_id);

  it("a slow comparison: the call is bounded and abandoned at its bound, the account fails as unfinished with its pass where the database has it, and the tick begins no further account", async () => {
    const base = fakeRpc(
      [accountDue(), accountDue(SECOND_ACCOUNT, "acct_beta2")],
      { compare_provider_payments: comparedPage },
    );

    const signals: AbortSignal[] = [];

    const list = vi.fn(async () => ({
      payments: [intent("pi_one")],
      hasMore: false,
    }));

    const result = await runMoneySchedule(
      deps(
        { databaseDeadlineMs: 25, paymentReader: () => ({ list }) },
        slowly(base, "compare_provider_payments", signals),
      ),
    );

    expect(signals).toHaveLength(1);
    const signal1 = signals[0];
    assert.isDefined(signal1);
    expect(signal1.aborted).toBe(true);
    expect(list).toHaveBeenCalledOnce();
    expect(reconciledIds(base)).toEqual([ACCOUNT_ROW]);
    const part = result.parts.find((p) => p.part === "reconciliation");
    assert.isDefined(part);
    expect(part).toMatchObject({
      handled: 0,
      failures: 0,
      unfinished: 1,
      deferred: 1,
    });
    expect(part.error).toMatch(/^deadline_passed compare_provider_payments/);
    await expect(
      moneyScheduleHandler({ step: {} }, async () => result),
    ).resolves.toBe(result);
  });

  it("a slow reconcile (the class): the call is bounded and abandoned at its bound, nothing is listed, and the tick begins no further account", async () => {
    const base = fakeRpc([
      accountDue(),
      accountDue(SECOND_ACCOUNT, "acct_beta2"),
    ]);

    const signals: AbortSignal[] = [];
    const list = vi.fn();

    const result = await runMoneySchedule(
      deps(
        { databaseDeadlineMs: 25, paymentReader: () => ({ list }) },
        slowly(base, "reconcile_payment_account", signals),
      ),
    );

    expect(signals).toHaveLength(1);
    const signal2 = signals[0];
    assert.isDefined(signal2);
    expect(signal2.aborted).toBe(true);
    expect(list).not.toHaveBeenCalled();
    expect(reconciledIds(base)).toEqual([ACCOUNT_ROW]);
    const part = result.parts.find((p) => p.part === "reconciliation");
    assert.isDefined(part);
    expect(part).toMatchObject({
      handled: 0,
      failures: 0,
      unfinished: 1,
      deferred: 1,
    });
    expect(part.error).toMatch(/^deadline_passed reconcile_payment_account/);
  });

  it("a list that returns with less time left than its comparison's bound: the page is not compared, nothing is stored, and the account is deferred for the next tick", async () => {
    let now = 0;

    const { rpc, calls } = fakeRpc([accountDue()], {
      compare_provider_payments: comparedPage,
    });

    const list = vi.fn(async () => {
      now = 41_000;

      return { payments: [intent("pi_one")], hasMore: true };
    });

    const result = await runMoneySchedule(
      deps(
        {
          clock: () => now,
          budgetMs: 45_000,
          readerDeadlineMs: 10_000,
          databaseDeadlineMs: 5000,
          paymentReader: () => ({ list }),
        },
        rpc,
      ),
    );

    expect(list).toHaveBeenCalledOnce();
    expect(
      calls.filter((c) => c.fn === "compare_provider_payments"),
    ).toHaveLength(0);
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { handled: 0, failures: 0, deferred: 1 },
    );
  });

  it("a page is begun only with time for its list and its comparison, and a pass the budget leaves unfinished is deferred, not counted done", async () => {
    let now = 0;

    const { rpc, calls } = fakeRpc([accountDue()], {
      compare_provider_payments: comparedPage,
    });

    const list = vi.fn(async () => {
      now += 31_000;

      return { payments: [intent(`pi_n${now}`)], hasMore: true };
    });

    const result = await runMoneySchedule(
      deps(
        {
          clock: () => now,
          budgetMs: 45_000,
          readerDeadlineMs: 10_000,
          databaseDeadlineMs: 5000,
          paymentReader: () => ({ list }),
        },
        rpc,
      ),
    );

    expect(list).toHaveBeenCalledOnce();
    expect(
      calls.filter((c) => c.fn === "compare_provider_payments"),
    ).toHaveLength(1);
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { handled: 0, failures: 0, deferred: 1 },
    );
  });

  it.each([
    {
      mode: "with payment comparison",
      budgetMs: 29_000,
      readers: { paymentReader: () => ({ list: vi.fn() }) },
    },
    { mode: "without payment comparison", budgetMs: 14_000, readers: {} },
  ])(
    "defers before the account read $mode when only $budgetMs ms remain",
    async ({ budgetMs, readers }) => {
      const base = fakeRpc([accountDue()]);
      const retrieve = vi.fn(async (id: string) => ({ id, livemode: false }));

      const result = await runMoneySchedule(
        deps(
          {
            ...readers,
            clock: () => 0,
            budgetMs,
            readerDeadlineMs: 10_000,
            databaseDeadlineMs: 5000,
            accountReader: () => ({ retrieve }),
          },
          base.rpc,
        ),
      );

      expect(retrieve).not.toHaveBeenCalled();
      expect(reconciledIds(base)).toEqual([]);
      expect(
        result.parts.find((p) => p.part === "reconciliation"),
      ).toMatchObject({ handled: 0, failures: 0, deferred: 1, unfinished: 0 });
    },
  );

  it("an account whose read itself leaves less than reconcile's bound and one whole page is deferred after the read, before reconcile, so it keeps its place", async () => {
    let now = 0;
    const base = fakeRpc([accountDue()]);

    const rpc = vi.fn(async (fn: string, args: RpcArgs) => {
      const answer = await base.rpc(fn, args);

      if (fn === "money_due_work") {
        now = 10_000;
      }

      return answer;
    });

    const list = vi.fn();

    const retrieve = vi.fn(async (id: string) => {
      now = 26_000;

      return { id, livemode: false };
    });

    const result = await runMoneySchedule(
      deps(
        {
          clock: () => now,
          budgetMs: 45_000,
          readerDeadlineMs: 10_000,
          databaseDeadlineMs: 5000,
          accountReader: () => ({ retrieve }),
          paymentReader: () => ({ list }),
        },
        rpc,
      ),
    );

    expect(retrieve).toHaveBeenCalledOnce();
    expect(reconciledIds(base)).toEqual([]);
    expect(list).not.toHaveBeenCalled();
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { handled: 0, failures: 0, deferred: 1 },
    );
  });
});

describe("AL-2681 the payments comparison pass (PR 2901 review, outcome 2): one pass reads one window", () => {
  const DAY = 24 * 60 * 60;
  const WINDOW = 30 * DAY;
  const T0 = 1_895_000_000;

  const accountDue = (): Due => ({
    kind: "account",
    id: ACCOUNT_ROW,
    tenant_id: TENANT,
    detail: "acct_alpha1",
  });

  const intentAt = (id: string, created: number) => ({
    id,
    object: "payment_intent" as const,
    status: "canceled",
    amount: 2000,
    amount_received: 0,
    currency: "usd",
    livemode: false,
    created,
  });

  function providerAndDatabase(payments: { id: string; created: number }[]) {
    type PaymentWindow = { cursor: string | null; windowFrom: number | null };

    const stored: PaymentWindow = { cursor: null, windowFrom: null };

    const compared: string[] = [];

    const rpc = vi.fn(async (fn: string, args: RpcArgs) => {
      if (fn === "money_due_work") {
        return { data: [accountDue()], error: null };
      }

      if (fn === "reconcile_payment_account") {
        return {
          data: {
            outcome: "in_line",
            binding_status: "active",
            payments_cursor: stored.cursor,
            payments_window_from: stored.windowFrom,
            tenant_id: TENANT,
          },
          error: null,
        };
      }

      if (fn === "compare_provider_payments") {
        const page = paymentPage.parse(args.p_page);
        compared.push(...page.payments.map((p) => p.id));

        if (page.complete) {
          stored.cursor = null;
          stored.windowFrom = null;
        } else {
          stored.windowFrom =
            (stored.cursor === null ? null : stored.windowFrom) ??
            page.created_gte ??
            null;
          stored.cursor = page.next_cursor;
        }

        return comparedPage(args);
      }

      return { data: { outcome: "ok" }, error: null };
    });

    const list = vi.fn(
      async (
        _account: string,
        page: { startingAfter?: string; createdGte: number },
      ) => {
        const listed = [...payments]
          .sort((a, b) => b.created - a.created)
          .filter((p) => p.created >= page.createdGte);

        const start = page.startingAfter
          ? listed.findIndex((p) => p.id === page.startingAfter) + 1
          : 0;

        return {
          payments: listed
            .slice(start, start + 1)
            .map((p) => intentAt(p.id, p.created)),
          hasMore: start + 1 < listed.length,
        };
      },
    );

    return { rpc, list, stored, compared };
  }

  async function tick(
    world: ReturnType<typeof providerAndDatabase>,
    pages: number,
  ) {
    let now = 0;
    let listed = 0;

    const list = vi.fn(
      async (
        account: string,
        page: { startingAfter?: string; createdGte: number },
      ) => {
        listed += 1;

        if (listed >= pages) {
          now = 31_000;
        }

        return await world.list(account, page);
      },
    );

    await runMoneySchedule(
      deps(
        {
          clock: () => now,
          budgetMs: 45_000,
          readerDeadlineMs: 10_000,
          databaseDeadlineMs: 5000,
          paymentReader: () => ({ list }),
        },
        world.rpc,
      ),
    );

    return list;
  }

  it("a pass that stops after its first page, then the clock moves past a tail payment's thirtieth day: the next tick still lists and compares that payment, from the bound the pass began with", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });

    try {
      vi.setSystemTime(T0 * 1000);

      const world = providerAndDatabase([
        { id: "pi_newest", created: T0 - DAY },
        { id: "pi_tail", created: T0 - WINDOW + DAY / 2 },
      ]);

      const first = await tick(world, 1);
      expect(first.mock.calls.map((c) => c[1].createdGte)).toEqual([
        T0 - WINDOW,
      ]);
      expect(world.compared).toEqual(["pi_newest"]);
      expect(world.stored.cursor).toBe("pi_newest");

      vi.setSystemTime((T0 + DAY) * 1000);
      const second = await tick(world, 1);
      expect(second.mock.calls.map((c) => c[1])).toEqual([
        { startingAfter: "pi_newest", createdGte: T0 - WINDOW },
      ]);
      expect(world.compared).toEqual(["pi_newest", "pi_tail"]);
      expect(world.stored).toEqual({ cursor: null, windowFrom: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it("every page carries its window's bound to the comparison: a new pass takes its bound from the clock, a resumed pass the stored one, and a pass an older build began (a cursor with no bound) the clock's, which its next page hands to the database", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });

    try {
      vi.setSystemTime(T0 * 1000);

      const cases: [
        {
          payments_cursor: string | null;
          payments_window_from?: number | null;
        },
        number,
      ][] = [
        [{ payments_cursor: null, payments_window_from: null }, T0 - WINDOW],
        [
          {
            payments_cursor: "pi_resume1",
            payments_window_from: T0 - 40 * DAY,
          },
          T0 - 40 * DAY,
        ],
        [{ payments_cursor: "pi_resume1" }, T0 - WINDOW],
        [
          { payments_cursor: null, payments_window_from: T0 - 40 * DAY },
          T0 - WINDOW,
        ],
      ];

      for (const [stored, bound] of cases) {
        const { rpc, calls } = fakeRpc([accountDue()], {
          reconcile_payment_account: {
            data: {
              outcome: "in_line",
              binding_status: "active",
              tenant_id: TENANT,
              ...stored,
            },
            error: null,
          },
          compare_provider_payments: comparedPage,
        });

        const list = vi.fn<PaymentReader["list"]>(async () => ({
          payments: [intentAt("pi_page1", T0 - DAY)],
          hasMore: false,
        }));

        await runMoneySchedule(deps({ paymentReader: () => ({ list }) }, rpc));
        const first = list.mock.calls[0];
        assert.isDefined(first);
        expect(first[1].createdGte, JSON.stringify(stored)).toBe(bound);
        expect(
          paymentPage.parse(
            calls.find((c) => c.fn === "compare_provider_payments")?.args
              .p_page,
          ).created_gte,
          JSON.stringify(stored),
        ).toBe(bound);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("a stored bound that is not whole seconds is no answer reconcile gives: it throws, and nothing is listed", async () => {
    const { rpc } = fakeRpc([accountDue()], {
      reconcile_payment_account: {
        data: {
          outcome: "in_line",
          binding_status: "active",
          payments_cursor: "pi_resume1",
          payments_window_from: "1890000000",
          tenant_id: TENANT,
        },
        error: null,
      },
    });

    const list = vi.fn();

    const result = await runMoneySchedule(
      deps({ paymentReader: () => ({ list }) }, rpc),
    );

    expect(list).not.toHaveBeenCalled();
    expect(
      result.parts.find((p) => p.part === "reconciliation")?.error,
    ).toMatch(/^reconcile_unrecognized_answer/);
  });
});

describe("AL-2681 every database call of the money schedule is bounded (PR 2901 review, the class of outcome 3, as ruled)", () => {
  type Options = { signal?: AbortSignal };

  type Result = Awaited<ReturnType<typeof runMoneySchedule>>;

  const GIFT_A = "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1";
  const GIFT_B = "b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2";

  const unpaid = (id: string): Due => ({
    kind: "unpaid",
    id,
    tenant_id: TENANT,
    detail: null,
  });

  const paymentEvent = (
    id: string,
    detail = "payment_intent.succeeded",
  ): Due => ({ kind: "payment_event", id, tenant_id: TENANT, detail });

  const autoPost = (id: string): Due => ({
    kind: "auto_post",
    id,
    tenant_id: TENANT,
    detail: null,
  });

  const operation = (id: string): Due => ({
    kind: "operation",
    id,
    tenant_id: TENANT,
    detail: "create_payment",
  });

  const partOf = (result: Result, name: string) => {
    const part = result.parts.find((p) => p.part === name);
    assert.isDefined(part);

    return part;
  };

  const called = (base: ReturnType<typeof fakeRpc>, fn: string) =>
    base.calls.filter((c) => c.fn === fn).length;

  function slowOn(
    base: ReturnType<typeof fakeRpc>,
    slow: string,
    signals: AbortSignal[],
  ) {
    return vi.fn(async (fn: string, args: RpcArgs, options?: Options) => {
      const answer = await base.rpc(fn, args);

      if (fn !== slow) {
        return answer;
      }

      if (options?.signal) {
        signals.push(options.signal);
      }

      await new Promise((resolve) => {
        setTimeout(resolve, 300);
      });

      return answer;
    });
  }

  function late(base: ReturnType<typeof fakeRpc>, at: number) {
    let now = 0;

    const rpc = vi.fn(async (fn: string, args: RpcArgs) => {
      const answer = await base.rpc(fn, args);

      if (fn === "money_due_work") {
        now = at;
      }

      return answer;
    });

    return { rpc, clock: () => now };
  }

  const abandoned = (signals: AbortSignal[]) => {
    expect(signals).toHaveLength(1);
    const signal3 = signals[0];
    assert.isDefined(signal3);
    expect(signal3.aborted).toBe(true);
  };

  it("the sweep: a slow abandon is abandoned at its bound, counted unfinished, and ends the tick, so the next intake and every later part's rows are deferred", async () => {
    const base = fakeRpc([unpaid(INTAKE), unpaid(OP2), autoPost(GIFT_A)], {
      auto_post_staged_gift: { data: { outcome: "posted" }, error: null },
    });

    const signals: AbortSignal[] = [];

    const result = await runMoneySchedule(
      deps(
        { databaseDeadlineMs: 25 },
        slowOn(base, "abandon_unpaid_intake", signals),
      ),
    );

    abandoned(signals);
    expect(called(base, "abandon_unpaid_intake")).toBe(1);
    expect(called(base, "auto_post_staged_gift")).toBe(0);
    expect(partOf(result, "sweep")).toMatchObject({
      handled: 0,
      failures: 0,
      unfinished: 1,
      deferred: 1,
    });
    expect(partOf(result, "sweep").error).toMatch(
      /^deadline_passed abandon_unpaid_intake/,
    );
    expect(partOf(result, "posting")).toMatchObject({
      handled: 0,
      deferred: 1,
    });
    await expect(
      moneyScheduleHandler({ step: {} }, async () => result),
    ).resolves.toBe(result);
  });

  it("the sweep: an intake with less time left than the abandon's bound is deferred, not begun", async () => {
    const base = fakeRpc([unpaid(INTAKE)]);
    const { rpc, clock } = late(base, 41_000);

    const result = await runMoneySchedule(
      deps({ clock, budgetMs: 45_000, databaseDeadlineMs: 5000 }, rpc),
    );

    expect(called(base, "abandon_unpaid_intake")).toBe(0);
    expect(partOf(result, "sweep")).toMatchObject({ handled: 0, deferred: 1 });
  });

  it("the events: a slow claim is abandoned at its bound and counted unfinished, nothing is applied or recorded as failed, and the next event is deferred", async () => {
    const base = fakeRpc([paymentEvent(EVENT), paymentEvent(OP2)]);
    const signals: AbortSignal[] = [];

    const result = await runMoneySchedule(
      deps(
        { databaseDeadlineMs: 25 },
        slowOn(base, "claim_provider_event", signals),
      ),
    );

    abandoned(signals);
    expect(called(base, "claim_provider_event")).toBe(1);
    expect(called(base, "apply_payment_outcome")).toBe(0);
    expect(called(base, "record_provider_event_failure")).toBe(0);
    expect(partOf(result, "events")).toMatchObject({
      handled: 0,
      failures: 0,
      unfinished: 1,
      deferred: 1,
    });
    expect(partOf(result, "events").error).toMatch(
      /^deadline_passed claim_provider_event/,
    );
  });

  it("the events: a slow apply is abandoned at its bound and counted unfinished, with no failure recorded for an attempt whose outcome is not known", async () => {
    const base = fakeRpc([paymentEvent(EVENT), paymentEvent(OP2)]);
    const signals: AbortSignal[] = [];

    const result = await runMoneySchedule(
      deps(
        { databaseDeadlineMs: 25 },
        slowOn(base, "apply_payment_outcome", signals),
      ),
    );

    abandoned(signals);
    expect(called(base, "claim_provider_event")).toBe(1);
    expect(called(base, "record_provider_event_failure")).toBe(0);
    expect(partOf(result, "events")).toMatchObject({
      handled: 0,
      failures: 0,
      unfinished: 1,
      deferred: 1,
    });
  });

  it("the events (PR 2901 review, note 2): the cancel a fourth decline queued is sent through bounded calls; one that passes its bound ends the tick and is counted unfinished and named, as every passed bound is, and the next event is deferred", async () => {
    const base = fakeRpc(
      [paymentEvent(EVENT, "payment_intent.payment_failed"), paymentEvent(OP2)],
      {
        apply_payment_outcome: {
          data: { outcome: "abandoned", cancel_operation_id: OP3 },
          error: null,
        },
      },
    );

    const signals: AbortSignal[] = [];

    const result = await runMoneySchedule(
      deps(
        { databaseDeadlineMs: 25 },
        slowOn(base, "claim_provider_operation", signals),
      ),
    );

    abandoned(signals);
    expect(called(base, "claim_provider_event")).toBe(1);
    expect(partOf(result, "events")).toMatchObject({
      handled: 0,
      failures: 0,
      unfinished: 1,
      deferred: 1,
    });
    expect(partOf(result, "events").error).toMatch(
      /^deadline_passed claim_provider_operation/,
    );
  });

  it("the events: an event with less time left than its claim, apply and failure record is deferred, not claimed", async () => {
    const base = fakeRpc([paymentEvent(EVENT)]);
    const { rpc, clock } = late(base, 33_000);

    const result = await runMoneySchedule(
      deps({ clock, budgetMs: 45_000, databaseDeadlineMs: 5000 }, rpc),
    );

    expect(called(base, "claim_provider_event")).toBe(0);
    expect(partOf(result, "events")).toMatchObject({ handled: 0, deferred: 1 });
  });

  it("the posting: a slow post is abandoned at its bound, counted unfinished, and ends the tick", async () => {
    const base = fakeRpc([autoPost(GIFT_A), autoPost(GIFT_B)], {
      auto_post_staged_gift: { data: { outcome: "posted" }, error: null },
    });

    const signals: AbortSignal[] = [];

    const result = await runMoneySchedule(
      deps(
        { databaseDeadlineMs: 25 },
        slowOn(base, "auto_post_staged_gift", signals),
      ),
    );

    abandoned(signals);
    expect(called(base, "auto_post_staged_gift")).toBe(1);
    expect(partOf(result, "posting")).toMatchObject({
      handled: 0,
      failures: 0,
      unfinished: 1,
      deferred: 1,
    });
    expect(partOf(result, "posting").error).toMatch(
      /^deadline_passed auto_post_staged_gift/,
    );
  });

  it("the posting: a gift with less time left than the post's bound is deferred, not posted", async () => {
    const base = fakeRpc([autoPost(GIFT_A)]);
    const { rpc, clock } = late(base, 41_000);

    const result = await runMoneySchedule(
      deps({ clock, budgetMs: 45_000, databaseDeadlineMs: 5000 }, rpc),
    );

    expect(called(base, "auto_post_staged_gift")).toBe(0);
    expect(partOf(result, "posting")).toMatchObject({
      handled: 0,
      deferred: 1,
    });
  });

  it("the worker: a slow claim of an operation is abandoned at its bound, counted unfinished, and ends the tick", async () => {
    const base = fakeRpc([operation(OP), operation(OP2)]);
    const signals: AbortSignal[] = [];

    const result = await runMoneySchedule(
      deps(
        { databaseDeadlineMs: 25 },
        slowOn(base, "claim_provider_operation", signals),
      ),
    );

    abandoned(signals);
    expect(called(base, "claim_provider_operation")).toBe(1);
    expect(partOf(result, "worker")).toMatchObject({
      handled: 0,
      failures: 0,
      unfinished: 1,
      deferred: 1,
    });
    expect(partOf(result, "worker").error).toMatch(
      /^deadline_passed claim_provider_operation/,
    );
  });

  it("the worker: an operation with less time left than its claim's bound, a send and its report is deferred, not claimed", async () => {
    const base = fakeRpc([operation(OP)]);
    const { rpc, clock } = late(base, 26_000);

    const result = await runMoneySchedule(
      deps({ clock, budgetMs: 45_000, databaseDeadlineMs: 5000 }, rpc),
    );

    expect(called(base, "claim_provider_operation")).toBe(0);
    expect(partOf(result, "worker")).toMatchObject({ handled: 0, deferred: 1 });
  });

  it("the due read: a slow money_due_work is abandoned at its bound, and every part fails quietly for the next tick, as a failed read does", async () => {
    const base = fakeRpc([unpaid(INTAKE)]);
    const signals: AbortSignal[] = [];

    const result = await runMoneySchedule(
      deps({ databaseDeadlineMs: 25 }, slowOn(base, "money_due_work", signals)),
    );

    abandoned(signals);
    expect(called(base, "abandon_unpaid_intake")).toBe(0);

    for (const part of result.parts) {
      expect(part.status).toBe("failed");
      expect(part.error).toMatch(/^deadline_passed money_due_work/);
    }
  });

  it("the purge: a slow purge of expired gift attempts is abandoned at its bound and ends the tick before the due read, every part failing quietly for the next tick", async () => {
    const base = fakeRpc([unpaid(INTAKE)]);
    const signals: AbortSignal[] = [];

    const result = await runMoneySchedule(
      deps(
        { databaseDeadlineMs: 25 },
        slowOn(base, "purge_intake_attempts", signals),
      ),
    );

    abandoned(signals);
    expect(called(base, "money_due_work")).toBe(0);

    for (const part of result.parts) {
      expect(part.status).toBe("failed");
      expect(part.error).toMatch(/^deadline_passed purge_intake_attempts/);
    }
  });

  const unfinishedEvent = (result: Result, fn: string) => {
    expect(partOf(result, "events")).toMatchObject({
      handled: 0,
      failures: 0,
      unfinished: 1,
      deferred: 1,
    });
    expect(partOf(result, "events").error).toMatch(
      new RegExp(`^deadline_passed ${fn}`),
    );
  };

  it("guard (PR 2901 review, point 7): a slow deferral of a refund event is abandoned at its bound, counted unfinished, and ends the tick", async () => {
    const base = fakeRpc([
      paymentEvent(EVENT, "charge.refunded"),
      paymentEvent(OP2),
    ]);

    const signals: AbortSignal[] = [];

    const result = await runMoneySchedule(
      deps(
        { databaseDeadlineMs: 25 },
        slowOn(base, "defer_payment_event", signals),
      ),
    );

    abandoned(signals);
    expect(called(base, "claim_provider_event")).toBe(1);
    expect(called(base, "record_provider_event_failure")).toBe(0);
    unfinishedEvent(result, "defer_payment_event");
  });

  it("guard (PR 2901 review, point 7): a slow apply of an account event is abandoned at its bound, counted unfinished, and ends the tick", async () => {
    const base = fakeRpc([
      {
        kind: "account_event",
        id: ACCOUNT_EVENT,
        tenant_id: TENANT,
        detail: "v2.core.account.updated|acct_alpha1",
      },
      paymentEvent(OP2),
    ]);

    const signals: AbortSignal[] = [];

    const result = await runMoneySchedule(
      deps(
        { databaseDeadlineMs: 25 },
        slowOn(base, "apply_account_event", signals),
      ),
    );

    abandoned(signals);
    expect(called(base, "claim_provider_event")).toBe(1);
    expect(called(base, "record_provider_event_failure")).toBe(0);
    unfinishedEvent(result, "apply_account_event");
  });

  it("guard (PR 2901 review, point 7): a slow failure record after a failed apply is abandoned at its bound, counted unfinished, and ends the tick", async () => {
    const base = fakeRpc([paymentEvent(EVENT), paymentEvent(OP2)], {
      apply_payment_outcome: {
        data: null,
        error: { code: "XX000", message: "boom" },
      },
    });

    const signals: AbortSignal[] = [];

    const result = await runMoneySchedule(
      deps(
        { databaseDeadlineMs: 25 },
        slowOn(base, "record_provider_event_failure", signals),
      ),
    );

    abandoned(signals);
    expect(called(base, "claim_provider_event")).toBe(1);
    expect(called(base, "record_provider_event_failure")).toBe(1);
    unfinishedEvent(result, "record_provider_event_failure");
  });

  it("guard (PR 2901 review, point 7): a slow result report of an operation is abandoned at its bound, counted unfinished, and ends the tick", async () => {
    const base = fakeRpc([operation(OP), operation(OP2)]);
    const signals: AbortSignal[] = [];

    const rpc = vi.fn(async (fn: string, args: RpcArgs, options?: Options) => {
      if (fn === "claim_provider_operation") {
        base.calls.push({ fn, args });

        return {
          data: {
            outcome: "claimed",
            attempt: 1,
            operation_id: args.p_operation_id,
          },
          error: null,
        };
      }

      const answer = await base.rpc(fn, args);

      if (fn !== "record_provider_operation_result") {
        return answer;
      }

      if (options?.signal) {
        signals.push(options.signal);
      }

      await new Promise((resolve) => {
        setTimeout(resolve, 300);
      });

      return answer;
    });

    const result = await runMoneySchedule(
      deps({ databaseDeadlineMs: 25 }, rpc),
    );

    abandoned(signals);
    expect(called(base, "claim_provider_operation")).toBe(1);
    expect(called(base, "record_provider_operation_result")).toBe(1);
    expect(partOf(result, "worker")).toMatchObject({
      handled: 0,
      failures: 0,
      unfinished: 1,
      deferred: 1,
    });
    expect(partOf(result, "worker").error).toMatch(
      /^deadline_passed record_provider_operation_result/,
    );
  });
});

describe("AL-2681 the one tick in which a binding ends under the comparison (PR 2901 review)", () => {
  it("money_due_work listed the account while its binding was live, and the binding ended before reconcile: reconcile answers no_binding and leaves the provider read to the ended binding", async () => {
    const { rpc, calls } = fakeRpc(
      [
        {
          kind: "account",
          id: ACCOUNT_ROW,
          tenant_id: TENANT,
          detail: "acct_alpha1",
        },
      ],
      {
        reconcile_payment_account: {
          data: {
            outcome: "no_binding",
            account_id: ACCOUNT_ROW,
            payments_cursor: null,
            payments_window_from: null,
            tenant_id: TENANT,
          },
          error: null,
        },
        compare_provider_payments: comparedPage,
      },
    );

    const list = vi.fn(async () => ({
      payments: [
        {
          id: "pi_stray1",
          object: "payment_intent" as const,
          status: "succeeded",
          amount: 2000,
          amount_received: 2000,
          currency: "usd",
          livemode: false,
          created: 1_895_000_000,
        },
      ],
      hasMore: false,
    }));

    const result = await runMoneySchedule(
      deps({ paymentReader: () => ({ list }) }, rpc),
    );

    expect(list).not.toHaveBeenCalled();
    expect(
      calls.filter((c) => c.fn === "compare_provider_payments"),
    ).toHaveLength(0);
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { handled: 1, failures: 0 },
    );
  });
});

describe("ended account payment reads", () => {
  const due = [
    {
      kind: "ended_account",
      id: OP2,
      tenant_id: TENANT,
      detail: "acct_neverUseListDetail",
    },
  ];

  const FUTURE_EXPIRES = "2099-01-01T00:00:00.000Z";

  it.each(["intent", "page"] as const)(
    "performs one %s read on the account returned for this binding",
    async (kind) => {
      const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);

      try {
        const replies: unknown[] = [];

        const { rpc } = fakeRpc(due, {
          ended_payment_comparison: (args: RpcArgs) => {
            expect(args.p_binding_id).toBe(OP2);
            replies.push(args.p_reply);

            return {
              data: hasReply(args)
                ? { outcome: "recorded" }
                : {
                    outcome: "read",
                    kind,
                    ticket: OP3,
                    account: "acct_frozen",
                    payment_intent: "pi_old",
                    cursor: "pi_last",
                    created_gte: 1000,
                    expires_at: FUTURE_EXPIRES,
                  },
              error: null,
            };
          },
        });

        const intent = {
          id: "pi_old",
          object: "payment_intent" as const,
          amount: 100,
          amount_received: 100,
          currency: "usd",
          livemode: false,
          status: "succeeded",
          created: kind === "intent" ? 30 : 1200,
        };

        const retrieve = vi.fn(async () => intent);

        const list = vi.fn(async () => ({
          payments: [intent],
          hasMore: false,
        }));

        const result = await runMoneySchedule(
          deps({ paymentReader: () => ({ retrieve, list }) }, rpc),
        );

        const targeted = kind === "intent";
        const reader = targeted ? retrieve : list;
        const unused = targeted ? list : retrieve;

        const selection = targeted
          ? "pi_old"
          : {
              createdGte: 1000,
              startingAfter: "pi_last",
            };

        expect(reader).toHaveBeenCalledWith("acct_frozen", selection);
        expect(unused).not.toHaveBeenCalled();

        expect(replies).toEqual([
          null,
          {
            ticket: OP3,
            account: "acct_frozen",
            payments: [intent],
            has_more: false,
            listed_at: 1_800_000_000,
          },
        ]);
        expect(result.parts.at(-1)).toMatchObject({ handled: 1, failures: 0 });
      } finally {
        nowSpy.mockRestore();
      }
    },
  );

  it("skips provider I/O when the binding cutoff expires_at has already passed", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);

    try {
      const { rpc, calls } = fakeRpc(due, {
        ended_payment_comparison: {
          data: {
            outcome: "read",
            kind: "page",
            ticket: OP3,
            account: "acct_frozen",
            created_gte: 1000,
            cursor: null,
            expires_at: new Date(1_800_000_000_000 - 1).toISOString(),
          },
          error: null,
        },
      });

      const list = vi.fn();
      const retrieve = vi.fn();

      const result = await runMoneySchedule(
        deps({ paymentReader: () => ({ list, retrieve }) }, rpc),
      );

      expect(list).not.toHaveBeenCalled();
      expect(retrieve).not.toHaveBeenCalled();
      expect(
        calls.filter((c) => c.fn === "ended_payment_comparison"),
      ).toHaveLength(1);
      expect(result.parts.at(-1)).toMatchObject({
        deferred: 1,
        failures: 0,
      });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("records permanent loss once and makes no read for an expired or already stopped binding", async () => {
    const { rpc, calls } = fakeRpc(due, {
      ended_payment_comparison: (args: RpcArgs) => ({
        data: hasReply(args)
          ? { outcome: "access_lost" }
          : {
              outcome: "read",
              kind: "page",
              ticket: OP3,
              account: "acct_frozen",
              created_gte: 10,
              cursor: null,
              expires_at: FUTURE_EXPIRES,
            },
        error: null,
      }),
    });

    const list = vi
      .fn<() => Promise<never>>()
      .mockRejectedValue({ statusCode: 403, code: "account_invalid" });

    await runMoneySchedule(deps({ paymentReader: () => ({ list }) }, rpc));
    expect(calls.at(-1)?.args.p_reply).toMatchObject({
      ticket: OP3,
      account: "acct_frozen",
      access_lost: true,
    });

    const stopped = fakeRpc(due, {
      ended_payment_comparison: { data: { outcome: "expired" }, error: null },
    });

    await runMoneySchedule(
      deps({ paymentReader: () => ({ list }) }, stopped.rpc),
    );
    expect(list).toHaveBeenCalledOnce();
  });

  it("retrieves the exact older intent on the frozen connected account with the reader deadline", async () => {
    const retrieve = vi.fn(async () => ({
      id: "pi_old",
      object: "payment_intent",
      status: "succeeded",
      amount: 500,
      amount_received: 500,
      currency: "usd",
      created: 123,
      livemode: false,
      latest_charge: { created: 456 },
    }));

    stripeReads({
      paymentIntents: { retrieve },
    });
    const reader = paymentReaderFor("sk_test_schedule_reader");
    const result = await reader.retrieve("acct_frozen", "pi_old");
    expect(stripeAuth).toHaveBeenLastCalledWith(
      "sk_test_schedule_reader",
      null,
    );
    expect(stripeConfig).toHaveBeenLastCalledWith({
      apiVersion: STRIPE_API_VERSION,
      timeout: 10_000,
      maxNetworkRetries: 0,
    });
    expect(retrieve).toHaveBeenCalledWith(
      "pi_old",
      { expand: ["latest_charge"] },
      { stripeAccount: "acct_frozen" },
    );
    expect(result).toMatchObject({
      id: "pi_old",
      paid_at: 456,
      livemode: false,
    });
  });

  it("does not list an active account whose prior binding makes the payment scope ambiguous", async () => {
    const { rpc } = fakeRpc(
      [
        {
          kind: "account",
          id: ACCOUNT_ROW,
          tenant_id: TENANT,
          detail: "acct_alpha1",
        },
      ],
      {
        reconcile_payment_account: {
          data: {
            outcome: "in_line",
            payments_cursor: null,
            compare_payments: false,
            binding_id: OP2,
          },
          error: null,
        },
      },
    );

    const list = vi.fn();
    await runMoneySchedule(deps({ paymentReader: () => ({ list }) }, rpc));
    expect(list).not.toHaveBeenCalled();
  });

  it("records a missing targeted intent without inventing a payment or treating temporary provider failures as access loss", async () => {
    for (const [statusCode, code] of [
      [404, "resource_missing"],
      [429, "rate_limit"],
    ] as const) {
      const { rpc, calls } = fakeRpc(due, {
        ended_payment_comparison: (args: RpcArgs) => ({
          data: hasReply(args)
            ? { outcome: "recorded" }
            : {
                outcome: "read",
                kind: "intent",
                ticket: OP3,
                account: "acct_frozen",
                payment_intent: "pi_old",
                expires_at: FUTURE_EXPIRES,
              },
          error: null,
        }),
      });

      const retrieve = vi
        .fn<() => Promise<never>>()
        .mockRejectedValue({ statusCode, code });

      const result = await runMoneySchedule(
        deps({ paymentReader: () => ({ list: vi.fn(), retrieve }) }, rpc),
      );

      const reports = calls.filter(
        (c) => c.fn === "ended_payment_comparison" && hasReply(c.args),
      );

      const missing: unknown = expect.objectContaining({
        missing: true,
        payments: [],
        has_more: false,
      });

      expect(reports.map((c) => c.args.p_reply)).toEqual(
        statusCode === 404 ? [missing] : [],
      );

      if (statusCode === 404) {
        continue;
      }

      expect(reports).toHaveLength(0);
      expect(result.parts.at(-1)?.failures).toBe(1);
    }
  });

  it("T1: makes progress on an ended binding across repeated ticks when two active accounts consume 28s of a 45s budget", async () => {
    const account1: Due = {
      kind: "account",
      id: ACCOUNT_ROW,
      tenant_id: TENANT,
      detail: "acct_alpha1",
    };

    const account2: Due = {
      kind: "account",
      id: OP,
      tenant_id: TENANT,
      detail: "acct_alpha2",
    };

    const ended1: Due = {
      kind: "ended_account",
      id: OP2,
      tenant_id: TENANT,
      detail: null,
    };

    const runTick = async (tickDue: Due[]) => {
      let now = 0;

      const { rpc, calls } = fakeRpc(tickDue, {
        reconcile_payment_account: {
          data: {
            outcome: "in_line",
            payments_cursor: null,
            compare_payments: true,
            binding_id: OP3,
          },
          error: null,
        },
        compare_provider_payments: comparedPage,
        ended_payment_comparison: (args: RpcArgs) => ({
          data: hasReply(args)
            ? { outcome: "recorded" }
            : {
                outcome: "read",
                kind: "page",
                ticket: OP3,
                account: "acct_frozen",
                created_gte: 1000,
                cursor: null,
                expires_at: FUTURE_EXPIRES,
              },
          error: null,
        }),
      });

      const retrieve = vi.fn(async (id: string) => {
        now += 5000;

        return { id, livemode: false };
      });

      const list = vi.fn(async (accountId: string) => {
        now += accountId === "acct_frozen" ? 5000 : 9000;

        return { payments: [], hasMore: false };
      });

      const result = await runMoneySchedule(
        deps(
          {
            clock: () => now,
            budgetMs: 45_000,
            accountReader: () => ({ retrieve }),
            paymentReader: () => ({ list }),
          },
          rpc,
        ),
      );

      return { result, calls, list };
    };

    const tick1 = await runTick([account1, account2, ended1]);
    expect(tick1.result.parts.at(-1)).toMatchObject({
      part: "reconciliation",
      handled: 2,
      deferred: 1,
      failures: 0,
    });
    expect(
      tick1.calls.filter((c) => c.fn === "ended_payment_comparison"),
    ).toHaveLength(0);

    const tick2 = await runTick([ended1, account1, account2]);
    expect(
      tick2.calls.filter((c) => c.fn === "ended_payment_comparison"),
    ).toHaveLength(2);
    expect(tick2.list.mock.calls.map((c) => c[0])).toEqual([
      "acct_frozen",
      "acct_alpha1",
    ]);
    expect(tick2.result.parts.at(-1)).toMatchObject({
      part: "reconciliation",
      handled: 2,
      deferred: 1,
      failures: 0,
    });
  });

  it("records a missing targeted intent when the provider nests the 404 under its raw error", async () => {
    const { rpc, calls } = fakeRpc(due, {
      ended_payment_comparison: (args: RpcArgs) => ({
        data: hasReply(args)
          ? { outcome: "recorded" }
          : {
              outcome: "read",
              kind: "intent",
              ticket: OP3,
              account: "acct_frozen",
              payment_intent: "pi_old",
              expires_at: FUTURE_EXPIRES,
            },
        error: null,
      }),
    });

    const retrieve = vi.fn<() => Promise<never>>().mockRejectedValue({
      raw: { statusCode: 404, code: "resource_missing" },
    });

    const result = await runMoneySchedule(
      deps({ paymentReader: () => ({ list: vi.fn(), retrieve }) }, rpc),
    );

    expect(
      calls
        .filter((c) => c.fn === "ended_payment_comparison" && hasReply(c.args))
        .map((c) => c.args.p_reply),
    ).toEqual([
      expect.objectContaining({ missing: true, payments: [], has_more: false }),
    ]);
    expect(result.parts.at(-1)).toMatchObject({ handled: 1, failures: 0 });
  });

  it.each([
    [
      "the plan read fails",
      () => ({ data: null, error: { code: "22023", message: "refused" } }),
      /^comparison_refused 22023 refused/,
    ],
    [
      "the plan is not one the reader knows",
      () => ({ data: { outcome: "surprise" }, error: null }),
      /^comparison_refused unrecognized_answer/,
    ],
    [
      "recording the reply answers an unknown outcome",
      (reply: unknown) => {
        const received = Boolean(reply);

        return received ? { data: { outcome: "surprise" }, error: null } : null;
      },
      /^comparison_refused unrecognized_answer/,
    ],
  ] as const)(
    "reports a refused ended-account comparison as the run's error when %s",
    async (_case, answer, expected) => {
      const { rpc } = fakeRpc(due, {
        ended_payment_comparison: (args: RpcArgs) =>
          answer(args.p_reply) ?? {
            data: {
              outcome: "read",
              kind: "page",
              ticket: OP3,
              account: "acct_frozen",
              created_gte: 10,
              cursor: null,
              expires_at: FUTURE_EXPIRES,
            },
            error: null,
          },
      });

      const list = vi.fn(async () => ({ payments: [], hasMore: false }));

      const result = await runMoneySchedule(
        deps({ paymentReader: () => ({ list }) }, rpc),
      );

      expect(result.parts.at(-1)).toMatchObject({ failures: 1 });
      expect(result.parts.at(-1)?.error).toMatch(expected);
    },
  );

  it("reports a database error while recording a valid provider reply as its own outcome", async () => {
    const { rpc } = fakeRpc(due, {
      ended_payment_comparison: (args: RpcArgs) =>
        hasReply(args)
          ? { data: null, error: { code: "40001", message: "conflict" } }
          : {
              data: {
                outcome: "read",
                kind: "page",
                ticket: OP3,
                account: "acct_frozen",
                created_gte: 10,
                cursor: null,
                expires_at: FUTURE_EXPIRES,
              },
              error: null,
            },
    });

    const list = vi.fn(async () => ({ payments: [], hasMore: false }));

    const result = await runMoneySchedule(
      deps({ paymentReader: () => ({ list }) }, rpc),
    );

    expect(list).toHaveBeenCalledOnce();
    expect(result.parts.at(-1)).toMatchObject({ failures: 1 });
    expect(result.parts.at(-1)?.error).toMatch(
      /^comparison_unrecorded 40001 conflict/,
    );
    expect(result.parts.at(-1)?.error).not.toMatch(/comparison_refused/);
  });

  it("fails the run when a valid provider reply could not be recorded", async () => {
    const result = {
      parts: [
        { part: "reconciliation", error: undefined },
        {
          part: "ended_comparison",
          error: "comparison_unrecorded 40001 conflict",
        },
      ],
    };

    await expect(
      moneyScheduleHandler({ step: {} }, async () => result),
    ).rejects.toThrow(/^comparison_unrecorded 40001 conflict/);
  });
});

describe("AL-2681 WP8c reconciliation: the schedule compares the account's refunds and disputes over their own window", () => {
  const accountDue = (): Due => ({
    kind: "account",
    id: ACCOUNT_ROW,
    tenant_id: TENANT,
    detail: "acct_alpha1",
  });

  const refund = (id: string) => ({
    id,
    object: "refund" as const,
    status: "succeeded",
    amount: 1500,
    currency: "usd",
    payment_intent: "pi_refunded1",
    created: 1_895_000_000,
  });

  const dispute = (id: string) => ({
    id,
    object: "dispute" as const,
    status: "needs_response",
    amount: 2000,
    currency: "usd",
    payment_intent: "pi_disputed1",
    livemode: false,
    created: 1_895_000_000,
  });

  const reversals =
    (
      positions: Record<
        string,
        { cursor: string | null; gte: number | null }
      > = {},
    ) =>
    (args: RpcArgs) => {
      const page = reversalPage.parse(args.p_page);

      if (page.position) {
        return {
          data: {
            outcome: "position",
            kind: page.kind,
            cursor: positions[page.kind]?.cursor ?? null,
            created_gte: positions[page.kind]?.gte ?? null,
          },
          error: null,
        };
      }

      return {
        data: {
          outcome: "compared",
          kind: page.kind,
          compared: page.items.length,
          opened: [],
          complete: page.complete,
          cursor: page.complete ? null : page.next_cursor,
        },
        error: null,
      };
    };

  const defaultReader = () => ({
    list: vi.fn<PaymentReader["list"]>(async () => ({
      payments: [],
      hasMore: false,
    })),
    listRefunds: vi.fn<NonNullable<PaymentReader["listRefunds"]>>(async () => ({
      items: [refund("re_listed1")],
      hasMore: false,
    })),
    listDisputes: vi.fn(async () => ({
      items: [dispute("dp_listed1")],
      hasMore: false,
    })),
  });

  const reader = (over: Partial<PaymentReader> = {}) => ({
    ...defaultReader(),
    ...over,
  });

  it("probes refunds and disputes before a new payment pass, and after it completes compares refunds then disputes from 120 days back, never the payments' 30-day bound (D-18, AL-2681 reconciliation follow-up: a reversal pass in progress resumes before a new payment pass, so the probes come first)", async () => {
    const { rpc, calls } = fakeRpc([accountDue()], {
      compare_provider_payments: comparedPage,
      compare_provider_reversals: reversals(),
    });

    const read = defaultReader();
    const before = Math.floor(Date.now() / 1000);

    const result = await runMoneySchedule(
      deps({ paymentReader: () => read }, rpc),
    );

    expect(PROVIDER_REVERSAL_WINDOW_SECONDS).toBe(120 * 24 * 60 * 60);
    expect(calls.map((c) => c.fn).slice(-6)).toEqual([
      "reconcile_payment_account",
      "compare_provider_reversals",
      "compare_provider_reversals",
      "compare_provider_payments",
      "compare_provider_reversals",
      "compare_provider_reversals",
    ]);

    const reversalCalls = calls
      .filter((c) => c.fn === "compare_provider_reversals")
      .map((c) => c.args);

    const firstCall2 = read.listRefunds.mock.calls[0];
    assert.isDefined(firstCall2);
    const refundGte = firstCall2[1].createdGte;

    expect(refundGte).toBeGreaterThanOrEqual(
      before - PROVIDER_REVERSAL_WINDOW_SECONDS,
    );
    expect(refundGte).toBeLessThanOrEqual(
      Math.floor(Date.now() / 1000) - PROVIDER_REVERSAL_WINDOW_SECONDS,
    );
    expect(read.listRefunds).toHaveBeenCalledWith("acct_alpha1", {
      createdGte: refundGte,
    });
    const timestamp: unknown = expect.any(Number);
    expect(read.listDisputes).toHaveBeenCalledWith("acct_alpha1", {
      createdGte: timestamp,
    });
    const firstPayment = read.list.mock.calls[0];
    assert.isDefined(firstPayment);
    expect(firstPayment[1].createdGte).toBeGreaterThan(
      refundGte + 80 * 24 * 60 * 60,
    );
    expect(reversalCalls).toEqual([
      { p_account_id: ACCOUNT_ROW, p_page: { kind: "refund", position: true } },
      {
        p_account_id: ACCOUNT_ROW,
        p_page: { kind: "dispute", position: true },
      },
      {
        p_account_id: ACCOUNT_ROW,
        p_page: {
          kind: "refund",
          items: [refund("re_listed1")],
          complete: true,
          next_cursor: null,
          listed_at: timestamp,
          created_gte: refundGte,
          starting_after: null,
        },
      },
      {
        p_account_id: ACCOUNT_ROW,
        p_page: {
          kind: "dispute",
          items: [dispute("dp_listed1")],
          complete: true,
          next_cursor: null,
          listed_at: timestamp,
          created_gte: timestamp,
          starting_after: null,
        },
      },
    ]);
    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { handled: 1, failures: 0 },
    );
  });

  it("resumes an unfinished reversal pass from the cursor and window the database holds, past has_more", async () => {
    const { rpc, calls } = fakeRpc([accountDue()], {
      compare_provider_payments: comparedPage,
      compare_provider_reversals: reversals({
        refund: { cursor: "re_resume1", gte: 1_880_000_000 },
      }),
    });

    const listRefunds = vi
      .fn()
      .mockResolvedValueOnce({
        items: [refund("re_page1a")],
        hasMore: true,
      })
      .mockResolvedValueOnce({ items: [refund("re_page2a")], hasMore: false });

    await runMoneySchedule(
      deps({ paymentReader: () => reader({ listRefunds }) }, rpc),
    );

    expect(listRefunds.mock.calls).toEqual([
      [
        "acct_alpha1",
        { startingAfter: "re_resume1", createdGte: 1_880_000_000 },
      ],
      [
        "acct_alpha1",
        { startingAfter: "re_page1a", createdGte: 1_880_000_000 },
      ],
    ]);
    expect(
      calls
        .filter(
          (c) =>
            c.fn === "compare_provider_reversals" &&
            reversalPage.parse(c.args.p_page).kind === "refund" &&
            !reversalPage.parse(c.args.p_page).position,
        )
        .map((c) => {
          const page = reversalPage.parse(c.args.p_page);

          if (page.position) {
            throw new Error("expected a comparison page");
          }

          return [page.starting_after, page.next_cursor, page.complete];
        }),
    ).toEqual([
      ["re_resume1", "re_page1a", false],
      ["re_page1a", null, true],
    ]);
  });

  it("compares no reversal when the payment pass did not complete, when the reader cannot list them, or when the account has no binding (D-18, AL-2681 reconciliation follow-up: the position probes now come before the payment pass, so a probe is no comparison; nothing is listed and no page is compared; D-18, AL-2681 reconciliation worker guards: the clock now moves only when a payment page is listed, so the unfinished pass lists and compares its first page before the budget cuts it short, where before the probes spent the budget and no payment page was ever read)", async () => {
    const unfinished = fakeRpc([accountDue()], {
      compare_provider_payments: comparedPage,
      compare_provider_reversals: reversals(),
    });

    let now = 0;

    const read = reader({
      list: vi.fn<PaymentReader["list"]>(async () => {
        now += 25_000;

        return {
          payments: [
            {
              id: "pi_more1",
              object: "payment_intent",
              status: "succeeded",
              amount: 1,
              amount_received: 1,
              currency: "usd",
              livemode: false,
              created: 1,
            },
          ],
          hasMore: true,
        };
      }),
    });

    const cutShort = await runMoneySchedule(
      deps(
        {
          paymentReader: () => read,
          budgetMs: 30_000,
          readerDeadlineMs: 5000,
          databaseDeadlineMs: 2000,
          clock: () => now,
        },
        unfinished.rpc,
      ),
    );

    expect(read.list).toHaveBeenCalledOnce();
    expect(
      unfinished.calls.find((c) => c.fn === "compare_provider_payments")?.args
        .p_page,
    ).toMatchObject({ next_cursor: "pi_more1", complete: false });
    expect(
      cutShort.parts.find((p) => p.part === "reconciliation"),
    ).toMatchObject({ handled: 0, failures: 0, deferred: 1 });

    const comparedPages = (base: ReturnType<typeof fakeRpc>) =>
      base.calls.filter(
        (c) =>
          c.fn === "compare_provider_reversals" &&
          !reversalPage.parse(c.args.p_page).position,
      );

    expect(comparedPages(unfinished)).toEqual([]);
    expect(read.listRefunds).not.toHaveBeenCalled();
    expect(read.listDisputes).not.toHaveBeenCalled();

    const noBinding = fakeRpc([accountDue()], {
      compare_provider_payments: {
        data: { outcome: "no_binding" },
        error: null,
      },
      compare_provider_reversals: reversals(),
    });

    const unbound = reader();

    await runMoneySchedule(
      deps({ paymentReader: () => unbound }, noBinding.rpc),
    );
    expect(comparedPages(noBinding)).toEqual([]);
    expect(unbound.listRefunds).not.toHaveBeenCalled();
    expect(unbound.listDisputes).not.toHaveBeenCalled();

    const paymentsOnly = fakeRpc([accountDue()], {
      compare_provider_payments: comparedPage,
      compare_provider_reversals: reversals(),
    });

    await runMoneySchedule(
      deps(
        {
          paymentReader: () => ({
            list: vi.fn(async () => ({ payments: [], hasMore: false })),
          }),
        },
        paymentsOnly.rpc,
      ),
    );
    expect(
      paymentsOnly.calls.some((c) => c.fn === "compare_provider_reversals"),
    ).toBe(false);
  });

  it("flags lost access from a reversal listing, fails on any other listing error, and never reports a refused or unrecognized comparison as done", async () => {
    const lost = fakeRpc([accountDue()], {
      compare_provider_payments: comparedPage,
      compare_provider_reversals: reversals(),
    });

    await runMoneySchedule(
      deps(
        {
          paymentReader: () =>
            reader({
              listRefunds: vi.fn(async () => {
                throw Object.assign(new Error("gone"), {
                  code: "account_invalid",
                  statusCode: 403,
                });
              }),
            }),
        },
        lost.rpc,
      ),
    );
    expect(
      lost.calls
        .filter((c) => c.fn === "reconcile_payment_account")
        .map((c) => c.args.p_snapshot),
    ).toEqual([
      { id: "acct_alpha1", livemode: false },
      { id: "acct_alpha1", livemode: false, access_lost: true },
    ]);

    const failing = fakeRpc([accountDue()], {
      compare_provider_payments: comparedPage,
      compare_provider_reversals: reversals(),
    });

    const failed = await runMoneySchedule(
      deps(
        {
          paymentReader: () =>
            reader({
              listDisputes: vi.fn(async () => {
                throw Object.assign(new Error("timeout"), {
                  type: "StripeConnectionError",
                });
              }),
            }),
        },
        failing.rpc,
      ),
    );

    expect(failed.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { handled: 0, failures: 1 },
    );
    expect(
      failing.calls.filter(
        (c) =>
          c.fn === "compare_provider_reversals" &&
          reversalPage.parse(c.args.p_page).kind === "dispute",
      ),
    ).toHaveLength(1);

    for (const answer of [
      {
        data: null,
        error: { code: "22023", message: "comparison_cursor_changed" },
      },
      {
        data: {
          outcome: "compared",
          kind: "dispute",
          complete: true,
          cursor: null,
        },
        error: null,
      },
      { data: { outcome: "surprise" }, error: null },
    ]) {
      const refused = fakeRpc([accountDue()], {
        compare_provider_payments: comparedPage,
        compare_provider_reversals: (args: RpcArgs) =>
          reversalPage.parse(args.p_page).position ? reversals()(args) : answer,
      });

      const result = await runMoneySchedule(
        deps({ paymentReader: () => reader() }, refused.rpc),
      );

      const part = result.parts.find((p) => p.part === "reconciliation");
      expect(part).toMatchObject({ handled: 0, failures: 1 });
      expect(part?.error).toMatch(/^comparison_refused/);
      await expect(
        moneyScheduleHandler({ step: {} }, async () => result),
      ).rejects.toThrow(/^comparison_refused/);
    }
  });

  it("the schedule's reader lists the connected account's refunds and disputes in test mode, one hundred at a time, and passes on only what the comparison reads", async () => {
    stripeConfig.mockClear();
    stripeAuth.mockClear();

    const refundsList = vi.fn(async () => ({
      data: [
        {
          ...refund("re_read1"),
          metadata: { asym_operation: "x" },
          payment_intent: { id: "pi_expanded1", client_secret: "secret" },
        },
      ],
      has_more: true,
    }));

    const disputesList = vi.fn(async () => ({
      data: [{ ...dispute("dp_read1"), evidence: { secret: "x" } }],
      has_more: false,
    }));

    stripeReads({
      refunds: { list: refundsList },
      disputes: { list: disputesList },
    });

    const read = paymentReaderFor("sk_test_schedule_reader");

    expect(stripeAuth).toHaveBeenCalledWith("sk_test_schedule_reader", null);
    expect(stripeConfig).toHaveBeenCalledWith({
      apiVersion: STRIPE_API_VERSION,
      timeout: 10_000,
      maxNetworkRetries: 0,
    });
    await expect(
      read.listRefunds("acct_alpha1", {
        startingAfter: "re_after1",
        createdGte: 1_880_000_000,
      }),
    ).resolves.toEqual({
      items: [{ ...refund("re_read1"), payment_intent: "pi_expanded1" }],
      hasMore: true,
    });
    expect(refundsList).toHaveBeenCalledWith(
      {
        limit: 100,
        starting_after: "re_after1",
        created: { gte: 1_880_000_000 },
      },
      { stripeAccount: "acct_alpha1" },
    );
    await expect(
      read.listDisputes("acct_alpha1", { createdGte: 1_880_000_000 }),
    ).resolves.toEqual({ items: [dispute("dp_read1")], hasMore: false });
    expect(disputesList).toHaveBeenCalledWith(
      { limit: 100, created: { gte: 1_880_000_000 } },
      { stripeAccount: "acct_alpha1" },
    );
    expect(() => paymentReaderFor("sk_live_schedule_reader")).toThrow(
      /Live Stripe keys are refused/,
    );
  });
});

describe("AL-2681 reconciliation follow-up: a listed reversal with no creation time, and a reversal pass in progress", () => {
  const accountDue = (): Due => ({
    kind: "account",
    id: ACCOUNT_ROW,
    tenant_id: TENANT,
    detail: "acct_alpha1",
  });

  const refund = (id: string) => ({
    id,
    object: "refund" as const,
    status: "succeeded",
    amount: 1500,
    currency: "usd",
    payment_intent: "pi_refunded1",
    created: 1_895_000_000,
  });

  const dispute = (id: string) => ({
    id,
    object: "dispute" as const,
    status: "needs_response",
    amount: 2000,
    currency: "usd",
    payment_intent: "pi_disputed1",
    livemode: false,
    created: 1_895_000_000,
  });

  type ListedFrom = { startingAfter?: string };

  function storedPasses() {
    const passes = new Map<string, { cursor: string; gte: number }>();

    const answer = (args: RpcArgs) => {
      const page = reversalPage.parse(args.p_page);

      if (page.position) {
        return {
          data: {
            outcome: "position",
            kind: page.kind,
            cursor: passes.get(page.kind)?.cursor ?? null,
            created_gte: passes.get(page.kind)?.gte ?? null,
          },
          error: null,
        };
      }

      if (page.complete) {
        passes.delete(page.kind);
      } else {
        assert.isNotNull(page.next_cursor);
        passes.set(page.kind, {
          cursor: page.next_cursor,
          gte: page.created_gte,
        });
      }

      return {
        data: {
          outcome: "compared",
          kind: page.kind,
          compared: page.items.length,
          opened: [],
          complete: page.complete,
          cursor: page.complete ? null : page.next_cursor,
        },
        error: null,
      };
    };

    return { passes, answer };
  }

  it("the reader refuses a listed refund or dispute with no creation time as a failed read, and the tick compares nothing from it", async () => {
    stripeConfig.mockClear();
    stripeAuth.mockClear();

    const refundsList = vi.fn(async () => ({
      data: [{ ...refund("re_nocreated1"), created: null }],
      has_more: false,
    }));

    const disputesList = vi.fn(async () => {
      const { created: _created, ...rest } = dispute("dp_nocreated1");

      return { data: [rest], has_more: false };
    });

    stripeReads(
      {
        paymentIntents: {
          list: vi.fn(async () => ({ data: [], has_more: false })),
        },
        refunds: { list: refundsList },
        disputes: { list: disputesList },
      },
      true,
    );

    try {
      const read = paymentReaderFor("sk_test_schedule_reader");

      const [refunds] = await Promise.allSettled([
        read.listRefunds("acct_alpha1", { createdGte: 1_880_000_000 }),
      ]);

      const refused: unknown =
        refunds.status === "rejected" ? refunds.reason : null;

      expect(refused).toBeInstanceOf(Error);
      assert.instanceOf(refused, Error);
      expect(refused.message).toMatch(/re_nocreated1/);
      expect(classifyProviderReadFailure(refused)).toBe("read_failed");
      await expect(
        read.listDisputes("acct_alpha1", { createdGte: 1_880_000_000 }),
      ).rejects.toThrow(/dp_nocreated1/);

      const { rpc, calls } = fakeRpc([accountDue()], {
        compare_provider_payments: comparedPage,
        compare_provider_reversals: storedPasses().answer,
      });

      const result = await runMoneySchedule(
        deps({ paymentReader: () => paymentReaderFor("sk_test_x") }, rpc),
      );

      expect(
        calls.filter(
          (c) =>
            c.fn === "compare_provider_reversals" &&
            !reversalPage.parse(c.args.p_page).position,
        ),
      ).toEqual([]);

      const part = result.parts.find((p) => p.part === "reconciliation");
      expect(part).toMatchObject({ handled: 0, failures: 1 });
      expect(part?.error).toMatch(/re_nocreated1/);
      expect(part?.error).not.toMatch(/^comparison_/);
    } finally {
      stripeRequest.mockImplementation(refuseStripeRead);
    }
  });

  it("tick 1 completes the payment pass and leaves the refund pass deferred with a cursor; tick 2 resumes that refund listing before any payment listing, and lists no payment when its budget ends inside the refund pass", async () => {
    const stored = storedPasses();
    const order: string[] = [];
    let now = 0;
    let page = 0;

    const list = vi.fn(async () => {
      order.push("payments");

      return { payments: [], hasMore: false };
    });

    const listRefunds = vi.fn(async (_account: string, at: ListedFrom) => {
      order.push(`refunds from ${at.startingAfter ?? "the start"}`);
      now += 31_000;
      page += 1;

      return { items: [refund(`re_page${page}`)], hasMore: true };
    });

    const listDisputes = vi.fn(async (_account: string, at: ListedFrom) => {
      order.push(`disputes from ${at.startingAfter ?? "the start"}`);

      return { items: [dispute("dp_page1")], hasMore: false };
    });

    const tick = async () => {
      now = 0;
      order.length = 0;

      const { rpc } = fakeRpc([accountDue()], {
        compare_provider_payments: comparedPage,
        compare_provider_reversals: stored.answer,
      });

      return await runMoneySchedule(
        deps(
          {
            clock: () => now,
            budgetMs: 45_000,
            readerDeadlineMs: 10_000,
            databaseDeadlineMs: 5000,
            paymentReader: () => ({ list, listRefunds, listDisputes }),
          },
          rpc,
        ),
      );
    };

    const first = await tick();

    expect(order).toEqual(["payments", "refunds from the start"]);
    expect(stored.passes.get("refund")).toMatchObject({ cursor: "re_page1" });
    expect(first.parts.find((p) => p.part === "reconciliation")).toMatchObject({
      handled: 0,
      failures: 0,
      deferred: 1,
    });

    const pass = stored.passes.get("refund");
    assert.isDefined(pass);
    const window = pass.gte;
    const second = await tick();

    expect(order).toEqual(["refunds from re_page1"]);
    expect(list).toHaveBeenCalledOnce();
    const secondCall = listRefunds.mock.calls[1];
    assert.isDefined(secondCall);
    expect(secondCall[1]).toEqual({
      startingAfter: "re_page1",
      createdGte: window,
    });
    expect(stored.passes.get("refund")).toEqual({
      cursor: "re_page2",
      gte: window,
    });
    expect(second.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { handled: 0, failures: 0, deferred: 1 },
    );

    listRefunds.mockImplementationOnce(
      async (_account: string, at: ListedFrom) => {
        order.push(`refunds from ${at.startingAfter ?? "the start"}`);

        return { items: [refund("re_last")], hasMore: false };
      },
    );

    const third = await tick();

    expect(order).toEqual([
      "refunds from re_page2",
      "payments",
      "disputes from the start",
    ]);
    expect(stored.passes).toEqual(new Map());
    expect(third.parts.find((p) => p.part === "reconciliation")).toMatchObject({
      handled: 1,
      failures: 0,
      deferred: 0,
    });
  });

  it("a payment pass in progress still resumes first, before a reversal pass in progress", async () => {
    const stored = storedPasses();
    stored.passes.set("refund", { cursor: "re_held1", gte: 1_880_000_000 });
    const order: string[] = [];

    const { rpc } = fakeRpc([accountDue()], {
      reconcile_payment_account: {
        data: {
          outcome: "in_line",
          binding_status: "active",
          payments_cursor: "pi_held1",
          payments_window_from: 1_890_000_000,
          tenant_id: TENANT,
        },
        error: null,
      },
      compare_provider_payments: comparedPage,
      compare_provider_reversals: stored.answer,
    });

    const record = (name: string, at: ListedFrom) => {
      order.push(`${name} from ${at.startingAfter ?? "the start"}`);
    };

    const listedReversals =
      (name: string) => async (_account: string, at: ListedFrom) => {
        record(name, at);

        return { items: [], hasMore: false };
      };

    await runMoneySchedule(
      deps(
        {
          paymentReader: () => ({
            list: vi.fn(async (_account: string, at: ListedFrom) => {
              record("payments", at);

              return { payments: [], hasMore: false };
            }),
            listRefunds: vi.fn(listedReversals("refunds")),
            listDisputes: vi.fn(listedReversals("disputes")),
          }),
        },
        rpc,
      ),
    );

    expect(order).toEqual([
      "payments from pi_held1",
      "refunds from re_held1",
      "disputes from the start",
    ]);
  });
});

describe("AL-2681 reconciliation worker guards: a due reversal pass runs first, a failed reversal listing never starves the payment pass, a repeated cursor is refused, a stop ends the account, and the reader refuses a malformed listing", () => {
  const SECOND_ROW = "99999999-9999-4999-8999-999999999999";

  const accountDue = (id = ACCOUNT_ROW, detail = "acct_alpha1"): Due => ({
    kind: "account",
    id,
    tenant_id: TENANT,
    detail,
  });

  const guardPayment = (id: string): ProviderPayment => ({
    id,
    object: "payment_intent",
    status: "succeeded",
    amount: 2000,
    amount_received: 2000,
    currency: "usd",
    livemode: false,
    created: 1_895_000_000,
  });

  const guardRefund = (id: string): ProviderRefund => ({
    id,
    object: "refund",
    status: "succeeded",
    amount: 1500,
    currency: "usd",
    payment_intent: "pi_refunded1",
    created: 1_895_000_000,
  });

  const guardDispute = (id: string): ProviderDispute => ({
    id,
    object: "dispute",
    status: "needs_response",
    amount: 2000,
    currency: "usd",
    payment_intent: "pi_disputed1",
    livemode: false,
    created: 1_895_000_000,
  });

  type Listings = {
    list: PaymentReader["list"];
    listRefunds: NonNullable<PaymentReader["listRefunds"]>;
    listDisputes: NonNullable<PaymentReader["listDisputes"]>;
  };

  function listings(over: Partial<Listings> = {}) {
    const order: string[] = [];

    const from = (name: string, account: string, at?: string) =>
      order.push(
        `${name} of ${account} from ${at ?? "the start"}`.replace(
          " of acct_alpha1",
          "",
        ),
      );

    const list = vi.fn<Listings["list"]>(async (account, at) => {
      from("payments", account, at.startingAfter);

      return over.list
        ? await over.list(account, at)
        : { payments: [], hasMore: false };
    });

    const listRefunds = vi.fn<Listings["listRefunds"]>(async (account, at) => {
      from("refunds", account, at.startingAfter);

      return over.listRefunds
        ? await over.listRefunds(account, at)
        : { items: [guardRefund("re_listed1")], hasMore: false };
    });

    const listDisputes = vi.fn<Listings["listDisputes"]>(
      async (account, at) => {
        from("disputes", account, at.startingAfter);

        return over.listDisputes
          ? await over.listDisputes(account, at)
          : { items: [guardDispute("dp_listed1")], hasMore: false };
      },
    );

    return { order, reader: { list, listRefunds, listDisputes } };
  }

  const pageOf = (
    args: RpcArgs,
  ): {
    kind?: unknown;
    starting_after?: unknown;
    position?: unknown;
    complete?: unknown;
    next_cursor?: unknown;
    created_gte?: unknown;
    items?: unknown;
  } => {
    const page = args.p_page;

    return isObjectValue(page) ? Object.fromEntries(Object.entries(page)) : {};
  };

  const text = (value: unknown) => (isText(value) ? value : null);

  type Pass = { cursor: string | null; gte: number | null };

  function passStore(start: Record<string, Pass> = {}) {
    const passes = new Map(Object.entries(start));

    const key = (args: RpcArgs, kind: unknown) =>
      `${text(args.p_account_id)}:${text(kind)}`;

    const compare_provider_reversals = (args: RpcArgs) => {
      const page = pageOf(args);
      const at = key(args, page.kind);

      if (page.position === true) {
        return {
          data: {
            outcome: "position",
            kind: page.kind,
            cursor: passes.get(at)?.cursor ?? null,
            created_gte: passes.get(at)?.gte ?? null,
            due: passes.has(at),
          },
          error: null,
        };
      }

      if (page.complete === true) {
        passes.delete(at);
      } else {
        passes.set(at, {
          cursor: text(page.next_cursor),
          gte: isNumeric(page.created_gte) ? page.created_gte : null,
        });
      }

      return {
        data: {
          outcome: "compared",
          kind: page.kind,
          compared: Array.isArray(page.items) ? page.items.length : 0,
          opened: [],
          complete: page.complete,
          cursor: page.complete === true ? null : page.next_cursor,
        },
        error: null,
      };
    };

    const compare_provider_payments = (args: RpcArgs) => {
      if (pageOf(args).complete === true) {
        for (const kind of ["refund", "dispute"]) {
          if (!passes.has(key(args, kind))) {
            passes.set(key(args, kind), { cursor: null, gte: null });
          }
        }
      }

      return comparedPage(args);
    };

    return {
      passes,
      answers: { compare_provider_reversals, compare_provider_payments },
    };
  }

  const reversalPages = (calls: ReturnType<typeof fakeRpc>["calls"]) =>
    calls
      .filter((c) => c.fn === "compare_provider_reversals")
      .map((c) => {
        const page = pageOf(c.args);

        return `${text(page.kind)} ${page.position === true ? "probe" : `page from ${text(page.starting_after) ?? "the start"}`}`;
      });

  const accessLostWrites = (calls: ReturnType<typeof fakeRpc>["calls"]) =>
    calls.filter(
      (c) =>
        c.fn === "reconcile_payment_account" &&
        JSON.stringify(c.args.p_snapshot).includes('"access_lost":true'),
    );

  const reconciliation = (
    result: Awaited<ReturnType<typeof runMoneySchedule>>,
  ) => result.parts.find((p) => p.part === "reconciliation");

  const accessInvalid = () =>
    Object.assign(new Error("account access was revoked"), {
      statusCode: 403,
      code: "account_invalid",
    });

  const providerDown = () =>
    Object.assign(new Error("provider answered 500"), {
      type: "StripeAPIError",
      statusCode: 500,
    });

  it("C: a reversal pass the payment pass marked due is compared before the next payment pass, so an account whose payment pass leaves too little time still has its refunds and disputes compared on the next tick", async () => {
    const store = passStore();
    let now = 0;

    const { order, reader } = listings({
      list: async () => {
        now += 31_000;

        return { payments: [guardPayment("pi_large1")], hasMore: false };
      },
    });

    const tick = async () => {
      now = 0;
      order.length = 0;

      const { rpc } = fakeRpc([accountDue()], store.answers);

      return await runMoneySchedule(
        deps({ clock: () => now, paymentReader: () => reader }, rpc),
      );
    };

    const first = await tick();

    expect(order).toEqual(["payments from the start"]);
    expect(reconciliation(first)).toMatchObject({
      handled: 0,
      failures: 0,
      deferred: 1,
    });
    expect([...store.passes.keys()]).toEqual([
      `${ACCOUNT_ROW}:refund`,
      `${ACCOUNT_ROW}:dispute`,
    ]);

    const second = await tick();

    expect(order).toEqual([
      "refunds from the start",
      "disputes from the start",
      "payments from the start",
    ]);
    expect(reader.listRefunds).toHaveBeenCalledOnce();
    expect(reader.listDisputes).toHaveBeenCalledOnce();
    expect(reconciliation(second)).toMatchObject({
      handled: 1,
      failures: 0,
      deferred: 0,
    });
  });

  it("D: a stored refund cursor whose every read fails (a provider 500, or an item the reader refuses) still lets the disputes and the payments be compared; refunds are read once, and the account fails with the read's reason without failing the run (AL-2671 FR-117: a provider error is named by a code, since its text can quote the end of a key)", async () => {
    const refusedItem =
      "provider_listing_malformed refund re_bad1 has no creation time in whole seconds";

    for (const [failure, reason] of [
      [providerDown(), "refund_list_failed 500"],
      [new Error(refusedItem), refusedItem],
    ] as const) {
      const store = passStore({
        [`${ACCOUNT_ROW}:refund`]: { cursor: "re_stored1", gte: 1_880_000_000 },
      });

      const { order, reader } = listings({
        listRefunds: async () => {
          throw failure;
        },
      });

      const { rpc, calls } = fakeRpc([accountDue()], store.answers);

      const result = await runMoneySchedule(
        deps({ paymentReader: () => reader }, rpc),
      );

      expect(order).toEqual([
        "refunds from re_stored1",
        "payments from the start",
        "disputes from the start",
      ]);
      expect(reversalPages(calls)).toEqual([
        "refund probe",
        "dispute probe",
        "dispute page from the start",
      ]);
      expect(
        calls.filter((c) => c.fn === "compare_provider_payments"),
      ).toHaveLength(1);
      expect(reconciliation(result)).toMatchObject({
        handled: 0,
        failures: 1,
        deferred: 0,
        error: reason,
      });
      await expect(
        moneyScheduleHandler({ step: {} }, async () => result),
      ).resolves.toBe(result);
    }
  });

  it("D: a refused reversal comparison still stops the account before its payments, and the run fails", async () => {
    const store = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_stored1", gte: 1_880_000_000 },
    });

    const { order, reader } = listings();

    const { rpc, calls } = fakeRpc([accountDue()], {
      ...store.answers,
      compare_provider_reversals: (args: RpcArgs) =>
        pageOf(args).position === true
          ? store.answers.compare_provider_reversals(args)
          : {
              data: null,
              error: { code: "22023", message: "comparison_cursor_changed" },
            },
    });

    const result = await runMoneySchedule(
      deps({ paymentReader: () => reader }, rpc),
    );

    expect(order).toEqual(["refunds from re_stored1"]);
    expect(reversalPages(calls)).toEqual([
      "refund probe",
      "refund page from re_stored1",
    ]);
    expect(reconciliation(result)?.error).toMatch(
      /^comparison_refused 22023 comparison_cursor_changed/,
    );
    await expect(
      moneyScheduleHandler({ step: {} }, async () => result),
    ).rejects.toThrow(/^comparison_refused/);
  });

  it("D: an account whose refund reads fail leaves the next account's payment pass inside one default budget (AL-2671 FR-117: a provider error is named by a code, since its text can quote the end of a key)", async () => {
    const store = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_stored1", gte: 1_880_000_000 },
      [`${SECOND_ROW}:refund`]: { cursor: "re_stored2", gte: 1_880_000_000 },
    });

    const { order, reader } = listings({
      listRefunds: async (account) => {
        if (account === "acct_alpha1") {
          throw providerDown();
        }

        return { items: [guardRefund("re_listed2")], hasMore: false };
      },
    });

    const { rpc, calls } = fakeRpc(
      [accountDue(), accountDue(SECOND_ROW, "acct_beta1")],
      store.answers,
    );

    const result = await runMoneySchedule(
      deps({ paymentReader: () => reader }, rpc),
    );

    expect(
      calls
        .filter((c) => c.fn === "compare_provider_payments")
        .map((c) => c.args.p_account_id),
    ).toEqual([ACCOUNT_ROW, SECOND_ROW]);
    expect(order).toEqual([
      "refunds from re_stored1",
      "payments from the start",
      "disputes from the start",
      "refunds of acct_beta1 from re_stored2",
      "payments of acct_beta1 from the start",
      "disputes of acct_beta1 from the start",
    ]);
    expect(reconciliation(result)).toMatchObject({
      handled: 1,
      failures: 1,
      deferred: 0,
      error: "refund_list_failed 500",
    });
  });

  it("E: a payment page whose last item is the cursor it continued from is refused before any comparison, and the run fails (AL-2681 follow-up: repeated-cursor refusal now names the list kind and cursor id)", async () => {
    let now = 0;

    const { reader } = listings({
      list: async () => {
        now += 10_000;

        return { payments: [guardPayment("pi_again1")], hasMore: true };
      },
    });

    const { rpc, calls } = fakeRpc([accountDue()], {
      ...passStore().answers,
      reconcile_payment_account: {
        data: {
          outcome: "in_line",
          payments_cursor: "pi_again1",
          payments_window_from: 1_890_000_000,
        },
        error: null,
      },
    });

    const result = await runMoneySchedule(
      deps({ clock: () => now, paymentReader: () => reader }, rpc),
    );

    expect(reader.list).toHaveBeenCalledOnce();
    expect(calls.filter((c) => c.fn === "compare_provider_payments")).toEqual(
      [],
    );
    expect(reconciliation(result)).toMatchObject({
      handled: 0,
      failures: 1,
      error: "comparison_refused repeated_cursor payment_intent pi_again1",
    });
    await expect(
      moneyScheduleHandler({ step: {} }, async () => result),
    ).rejects.toThrow(
      "comparison_refused repeated_cursor payment_intent pi_again1",
    );
  });

  it("E: a refund page whose last item is the cursor it continued from is refused before any comparison; the disputes and the payments are still compared, and the run fails (AL-2681 follow-up: repeated-cursor refusal now names the list kind and cursor id)", async () => {
    let now = 0;

    const store = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_again1", gte: 1_880_000_000 },
    });

    const { order, reader } = listings({
      listRefunds: async () => {
        now += 5000;

        return { items: [guardRefund("re_again1")], hasMore: true };
      },
    });

    const { rpc, calls } = fakeRpc([accountDue()], store.answers);

    const result = await runMoneySchedule(
      deps({ clock: () => now, paymentReader: () => reader }, rpc),
    );

    expect(order).toEqual([
      "refunds from re_again1",
      "payments from the start",
      "disputes from the start",
    ]);
    expect(reversalPages(calls)).toEqual([
      "refund probe",
      "dispute probe",
      "dispute page from the start",
    ]);
    expect(
      calls.filter((c) => c.fn === "compare_provider_payments"),
    ).toHaveLength(1);
    expect(reconciliation(result)).toMatchObject({
      handled: 0,
      failures: 1,
      error: "comparison_refused repeated_cursor refund re_again1",
    });
    await expect(
      moneyScheduleHandler({ step: {} }, async () => result),
    ).rejects.toThrow("comparison_refused repeated_cursor refund re_again1");
  });

  it("F: access lost on a resumed refund listing, or a resumed refund page answered no_binding, stops the account at once: no dispute probe, no payment listing, one access-loss write, counted handled as before", async () => {
    const lost = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_stored1", gte: 1_880_000_000 },
    });

    const lostListing = listings({
      listRefunds: async () => {
        throw accessInvalid();
      },
    });

    const lostRun = fakeRpc([accountDue()], lost.answers);

    const lostResult = await runMoneySchedule(
      deps({ paymentReader: () => lostListing.reader }, lostRun.rpc),
    );

    expect(lostListing.order).toEqual(["refunds from re_stored1"]);
    expect(reversalPages(lostRun.calls)).toEqual(["refund probe"]);
    expect(accessLostWrites(lostRun.calls)).toHaveLength(1);
    expect(reconciliation(lostResult)).toMatchObject({
      handled: 1,
      failures: 0,
      deferred: 0,
    });

    const unbound = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_stored1", gte: 1_880_000_000 },
    });

    const unboundListing = listings();

    const unboundRun = fakeRpc([accountDue()], {
      ...unbound.answers,
      compare_provider_reversals: (args: RpcArgs) =>
        pageOf(args).position === true
          ? unbound.answers.compare_provider_reversals(args)
          : { data: { outcome: "no_binding" }, error: null },
    });

    const unboundResult = await runMoneySchedule(
      deps({ paymentReader: () => unboundListing.reader }, unboundRun.rpc),
    );

    expect(unboundListing.order).toEqual(["refunds from re_stored1"]);
    expect(reversalPages(unboundRun.calls)).toEqual([
      "refund probe",
      "refund page from re_stored1",
    ]);
    expect(accessLostWrites(unboundRun.calls)).toEqual([]);
    expect(reconciliation(unboundResult)).toMatchObject({
      handled: 1,
      failures: 0,
    });
  });

  it("F: access lost on the refund listing after a complete payment pass, or a refund probe answered no_binding after it, skips the disputes", async () => {
    const lostListing = listings({
      listRefunds: async () => {
        throw accessInvalid();
      },
    });

    const lostRun = fakeRpc([accountDue()], passStore().answers);

    const lostResult = await runMoneySchedule(
      deps({ paymentReader: () => lostListing.reader }, lostRun.rpc),
    );

    expect(lostListing.order).toEqual([
      "payments from the start",
      "refunds from the start",
    ]);
    expect(lostListing.reader.listDisputes).not.toHaveBeenCalled();
    expect(accessLostWrites(lostRun.calls)).toHaveLength(1);
    expect(reconciliation(lostResult)).toMatchObject({
      handled: 1,
      failures: 0,
    });

    const unboundListing = listings();

    const unboundRun = fakeRpc([accountDue()], {
      ...passStore().answers,
      reconcile_payment_account: {
        data: {
          outcome: "in_line",
          payments_cursor: "pi_held1",
          payments_window_from: 1_890_000_000,
        },
        error: null,
      },
      compare_provider_reversals: {
        data: { outcome: "no_binding" },
        error: null,
      },
    });

    const unboundResult = await runMoneySchedule(
      deps({ paymentReader: () => unboundListing.reader }, unboundRun.rpc),
    );

    expect(unboundListing.order).toEqual(["payments from pi_held1"]);
    expect(reversalPages(unboundRun.calls)).toEqual(["refund probe"]);
    expect(reconciliation(unboundResult)).toMatchObject({
      handled: 1,
      failures: 0,
    });
  });

  it("F: a failed access-loss write stays a failure, and a stop wins over an earlier failed refund read of the same account", async () => {
    const failedWrite = listings({
      listRefunds: async () => {
        throw accessInvalid();
      },
    });

    const failedRun = fakeRpc([accountDue()], {
      ...passStore().answers,
      reconcile_payment_account: (args: RpcArgs) =>
        JSON.stringify(args.p_snapshot).includes('"access_lost":true')
          ? { data: null, error: { message: "write failed" } }
          : {
              data: { outcome: "in_line", payments_cursor: null },
              error: null,
            },
    });

    const failedResult = await runMoneySchedule(
      deps({ paymentReader: () => failedWrite.reader }, failedRun.rpc),
    );

    expect(failedWrite.reader.listDisputes).not.toHaveBeenCalled();
    expect(reconciliation(failedResult)).toMatchObject({
      handled: 0,
      failures: 1,
    });

    const store = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_stored1", gte: 1_880_000_000 },
    });

    const stopping = listings({
      listRefunds: async () => {
        throw providerDown();
      },
      list: async () => {
        throw accessInvalid();
      },
    });

    const stoppingRun = fakeRpc([accountDue()], store.answers);

    const stopped = await runMoneySchedule(
      deps({ paymentReader: () => stopping.reader }, stoppingRun.rpc),
    );

    expect(stopping.order).toEqual([
      "refunds from re_stored1",
      "payments from the start",
    ]);
    expect(accessLostWrites(stoppingRun.calls)).toHaveLength(1);
    expect(reconciliation(stopped)).toMatchObject({
      handled: 1,
      failures: 0,
    });
    expect(reconciliation(stopped)?.error).toBeUndefined();
  });

  const listed = (over: {
    amount?: number | null;
    amount_received?: number | null;
    latest_charge?: unknown;
    created?: number | null;
    status?: unknown;
    object?: string;
    livemode?: unknown;
    id?: string;
  }) => ({
    id: "pi_odd1",
    object: "payment_intent",
    status: "succeeded",
    amount: 2000,
    amount_received: 2000,
    currency: "usd",
    livemode: false,
    created: 1_895_000_000,
    latest_charge: { id: "ch_odd1", object: "charge", created: 1_895_000_100 },
    ...over,
  });

  const listedRefund = (over: {
    created?: number;
    object?: string;
    status?: string;
  }) => ({
    ...guardRefund("re_odd1"),
    ...over,
  });

  const listedDispute = (over: {
    created?: number;
    object?: string;
    status?: string;
    livemode?: unknown;
  }) => ({
    ...guardDispute("dp_odd1"),
    ...over,
  });

  const badTimes = [Number.NaN, 1.5, -1, 1e11, undefined];

  function stripeListing(item: {
    payment?: ReturnType<typeof listed>;
    refund?: ReturnType<typeof listedRefund>;
    dispute?: ReturnType<typeof listedDispute>;
  }) {
    const page = (value?: (typeof item)[keyof typeof item]) =>
      vi.fn(async () => ({ data: value ? [value] : [], has_more: false }));

    return {
      paymentIntents: { list: page(item.payment) },
      refunds: { list: page(item.refund) },
      disputes: { list: page(item.dispute) },
    };
  }

  it("G: the reader refuses, as provider_listing_malformed naming the item, a creation time that is not whole seconds from 0 to 99999999999 on any kind, a payment time that is not, a wrong object, an empty status and a mode that is not true or false", async () => {
    const payments = [
      ...badTimes.map((created) => listed({ created })),
      listed({ latest_charge: { id: "ch_odd1", created: 1.5 } }),
      listed({ object: "charge" }),
      listed({ status: "" }),
      listed({ livemode: "false" }),
    ];

    const refunds = [
      ...badTimes.map((created) => listedRefund({ created })),
      listedRefund({ object: "charge" }),
      listedRefund({ status: "" }),
    ];

    const disputes = [
      ...badTimes.map((created) => listedDispute({ created })),
      listedDispute({ object: "charge" }),
      listedDispute({ status: "" }),
      listedDispute({ livemode: undefined }),
    ];

    const page = { createdGte: 1_880_000_000 };

    for (const payment of payments) {
      stripeReads(stripeListing({ payment }));

      await expect(
        paymentReaderFor("sk_test_schedule_reader").list("acct_alpha1", page),
      ).rejects.toThrow(/^provider_listing_malformed \S+ pi_odd1 /);
    }

    for (const refund of refunds) {
      stripeReads(stripeListing({ refund }));

      await expect(
        paymentReaderFor("sk_test_schedule_reader").listRefunds(
          "acct_alpha1",
          page,
        ),
      ).rejects.toThrow(/^provider_listing_malformed \S+ re_odd1 /);
    }

    for (const dispute of disputes) {
      stripeReads(stripeListing({ dispute }));

      await expect(
        paymentReaderFor("sk_test_schedule_reader").listDisputes(
          "acct_alpha1",
          page,
        ),
      ).rejects.toThrow(/^provider_listing_malformed \S+ dp_odd1 /);
    }

    stripeReads(
      stripeListing({
        payment: listed({ created: 0, latest_charge: null }),
        refund: listedRefund({ created: 99_999_999_999 }),
      }),
    );

    const edges = paymentReaderFor("sk_test_schedule_reader");

    await expect(edges.list("acct_alpha1", page)).resolves.toMatchObject({
      payments: [{ id: "pi_odd1", created: 0, paid_at: null }],
    });
    await expect(edges.listRefunds("acct_alpha1", page)).resolves.toMatchObject(
      { items: [{ id: "re_odd1", created: 99_999_999_999 }] },
    );
  });

  it("G: a tick whose payment listing holds a fractional creation time compares no payment page, and one whose refund listing holds one compares no refund page but still the payments and the disputes (AL-2681 follow-up: a malformed payment page now carries the comparison_refused prefix so the run fails, while a malformed refund page stays unprefixed)", async () => {
    try {
      stripeReads(stripeListing({ payment: listed({ created: 1.5 }) }), true);

      const badPayment = fakeRpc([accountDue()], passStore().answers);

      const paymentResult = await runMoneySchedule(
        deps(
          { paymentReader: () => paymentReaderFor("sk_test_x") },
          badPayment.rpc,
        ),
      );

      expect(
        badPayment.calls.filter((c) => c.fn === "compare_provider_payments"),
      ).toEqual([]);
      expect(reversalPages(badPayment.calls)).toEqual([
        "refund probe",
        "dispute probe",
      ]);
      expect(reconciliation(paymentResult)).toMatchObject({ failures: 1 });
      expect(reconciliation(paymentResult)?.error).toMatch(
        /^comparison_refused provider_listing_malformed payment_intent pi_odd1 /,
      );

      stripeReads(
        stripeListing({
          payment: listed({}),
          refund: listedRefund({ created: 1.5 }),
          dispute: listedDispute({}),
        }),
        true,
      );

      const badRefund = fakeRpc([accountDue()], passStore().answers);

      const refundResult = await runMoneySchedule(
        deps(
          { paymentReader: () => paymentReaderFor("sk_test_x") },
          badRefund.rpc,
        ),
      );

      expect(
        badRefund.calls.filter((c) => c.fn === "compare_provider_payments"),
      ).toHaveLength(1);
      expect(reversalPages(badRefund.calls)).toEqual([
        "refund probe",
        "dispute probe",
        "dispute page from the start",
      ]);
      expect(reconciliation(refundResult)?.error).toMatch(
        /^provider_listing_malformed refund re_odd1 /,
      );
    } finally {
      stripeRequest.mockImplementation(refuseStripeRead);
    }
  });

  it("AL-2681 follow-up A: a payment page with hasMore false that repeats its cursor is refused before SQL, while an empty page stays a normal end", async () => {
    const repeated = listings({
      list: async () => ({
        payments: [guardPayment("pi_again1")],
        hasMore: false,
      }),
    });

    const repeatedRun = fakeRpc([accountDue()], {
      ...passStore().answers,
      reconcile_payment_account: {
        data: {
          outcome: "in_line",
          payments_cursor: "pi_again1",
          payments_window_from: 1_890_000_000,
        },
        error: null,
      },
    });

    const repeatedResult = await runMoneySchedule(
      deps({ paymentReader: () => repeated.reader }, repeatedRun.rpc),
    );

    expect(
      repeatedRun.calls.filter((c) => c.fn === "compare_provider_payments"),
    ).toEqual([]);
    expect(reconciliation(repeatedResult)).toMatchObject({
      handled: 0,
      failures: 1,
      error: "comparison_refused repeated_cursor payment_intent pi_again1",
    });
    await expect(
      moneyScheduleHandler({ step: {} }, async () => repeatedResult),
    ).rejects.toThrow(
      "comparison_refused repeated_cursor payment_intent pi_again1",
    );

    const empty = listings({
      list: async () => ({ payments: [], hasMore: false }),
    });

    const emptyRun = fakeRpc([accountDue()], {
      ...passStore().answers,
      reconcile_payment_account: {
        data: {
          outcome: "in_line",
          payments_cursor: "pi_again1",
          payments_window_from: 1_890_000_000,
        },
        error: null,
      },
    });

    const emptyResult = await runMoneySchedule(
      deps({ paymentReader: () => empty.reader }, emptyRun.rpc),
    );

    expect(
      emptyRun.calls.filter((c) => c.fn === "compare_provider_payments"),
    ).toHaveLength(1);
    expect(reconciliation(emptyResult)).toMatchObject({
      handled: 1,
      failures: 0,
      deferred: 0,
    });
  });

  it("AL-2681 follow-up A: a reversal page with hasMore false that repeats its cursor is refused before SQL and keeps the pass row, while an empty page clears its cursor", async () => {
    const repeatedStore = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_again1", gte: 1_880_000_000 },
    });

    const repeated = listings({
      listRefunds: async () => ({
        items: [guardRefund("re_again1")],
        hasMore: false,
      }),
    });

    const repeatedRun = fakeRpc([accountDue()], repeatedStore.answers);

    const repeatedResult = await runMoneySchedule(
      deps({ paymentReader: () => repeated.reader }, repeatedRun.rpc),
    );

    expect(reversalPages(repeatedRun.calls)).toEqual([
      "refund probe",
      "dispute probe",
      "dispute page from the start",
    ]);
    expect(repeatedStore.passes.get(`${ACCOUNT_ROW}:refund`)).toEqual({
      cursor: "re_again1",
      gte: 1_880_000_000,
    });
    expect(
      repeatedRun.calls.filter((c) => c.fn === "compare_provider_payments"),
    ).toHaveLength(1);
    expect(reconciliation(repeatedResult)).toMatchObject({
      handled: 0,
      failures: 1,
      error: "comparison_refused repeated_cursor refund re_again1",
    });
    await expect(
      moneyScheduleHandler({ step: {} }, async () => repeatedResult),
    ).rejects.toThrow("comparison_refused repeated_cursor refund re_again1");

    const emptyStore = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_again1", gte: 1_880_000_000 },
    });

    const empty = listings({
      listRefunds: async () => ({ items: [], hasMore: false }),
    });

    const emptyRun = fakeRpc([accountDue()], emptyStore.answers);

    const emptyResult = await runMoneySchedule(
      deps({ paymentReader: () => empty.reader }, emptyRun.rpc),
    );

    expect(reversalPages(emptyRun.calls)).toContain(
      "refund page from re_again1",
    );
    expect(
      emptyRun.calls.find(
        (c) =>
          c.fn === "compare_provider_reversals" &&
          pageOf(c.args).kind === "refund" &&
          pageOf(c.args).position !== true,
      )?.args.p_page,
    ).toMatchObject({
      items: [],
      complete: true,
      next_cursor: null,
      starting_after: "re_again1",
    });
    expect(emptyStore.passes.get(`${ACCOUNT_ROW}:refund`)).toEqual({
      cursor: null,
      gte: null,
    });
    expect(reconciliation(emptyResult)).toMatchObject({
      handled: 1,
      failures: 0,
      deferred: 0,
    });
  });

  it("AL-2681 follow-up A: a payment or reversal page holding its cursor in the middle is refused before SQL", async () => {
    const midPayments = listings({
      list: async () => ({
        payments: [
          guardPayment("pi_before1"),
          guardPayment("pi_mid1"),
          guardPayment("pi_after1"),
        ],
        hasMore: true,
      }),
    });

    const midPaymentsRun = fakeRpc([accountDue()], {
      ...passStore().answers,
      reconcile_payment_account: {
        data: {
          outcome: "in_line",
          payments_cursor: "pi_mid1",
          payments_window_from: 1_890_000_000,
        },
        error: null,
      },
    });

    const midPaymentsResult = await runMoneySchedule(
      deps({ paymentReader: () => midPayments.reader }, midPaymentsRun.rpc),
    );

    expect(
      midPaymentsRun.calls.filter((c) => c.fn === "compare_provider_payments"),
    ).toEqual([]);
    expect(reconciliation(midPaymentsResult)).toMatchObject({
      handled: 0,
      failures: 1,
      error: "comparison_refused repeated_cursor payment_intent pi_mid1",
    });
    await expect(
      moneyScheduleHandler({ step: {} }, async () => midPaymentsResult),
    ).rejects.toThrow(
      "comparison_refused repeated_cursor payment_intent pi_mid1",
    );

    const midReversalStore = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_mid1", gte: 1_880_000_000 },
    });

    const midReversals = listings({
      listRefunds: async () => ({
        items: [
          guardRefund("re_before1"),
          guardRefund("re_mid1"),
          guardRefund("re_after1"),
        ],
        hasMore: false,
      }),
    });

    const midReversalsRun = fakeRpc([accountDue()], midReversalStore.answers);

    const midReversalsResult = await runMoneySchedule(
      deps({ paymentReader: () => midReversals.reader }, midReversalsRun.rpc),
    );

    expect(reversalPages(midReversalsRun.calls)).toEqual([
      "refund probe",
      "dispute probe",
      "dispute page from the start",
    ]);
    expect(reconciliation(midReversalsResult)).toMatchObject({
      handled: 0,
      failures: 1,
      error: "comparison_refused repeated_cursor refund re_mid1",
    });
    await expect(
      moneyScheduleHandler({ step: {} }, async () => midReversalsResult),
    ).rejects.toThrow("comparison_refused repeated_cursor refund re_mid1");
  });

  it("AL-2681 follow-up B: a later refusal or unrecorded listing error replaces an earlier ordinary listing error on the same account", async () => {
    const store = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_stored1", gte: 1_880_000_000 },
      [`${ACCOUNT_ROW}:dispute`]: { cursor: "dp_again1", gte: 1_880_000_000 },
    });

    const { reader } = listings({
      listRefunds: async () => {
        throw providerDown();
      },
      listDisputes: async () => ({
        items: [guardDispute("dp_again1")],
        hasMore: true,
      }),
    });

    const { rpc } = fakeRpc([accountDue()], store.answers);

    const result = await runMoneySchedule(
      deps({ paymentReader: () => reader }, rpc),
    );

    expect(reconciliation(result)).toMatchObject({
      handled: 0,
      failures: 1,
      error: "comparison_refused repeated_cursor dispute dp_again1",
    });
    await expect(
      moneyScheduleHandler({ step: {} }, async () => result),
    ).rejects.toThrow("comparison_refused repeated_cursor dispute dp_again1");

    const unrecordedStore = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_stored1", gte: 1_880_000_000 },
      [`${ACCOUNT_ROW}:dispute`]: { cursor: "dp_stored1", gte: 1_880_000_000 },
    });

    const unrecorded = listings({
      listRefunds: async () => {
        throw providerDown();
      },
      listDisputes: async () => {
        throw new Error("comparison_unrecorded dispute_check");
      },
    });

    const unrecordedRun = fakeRpc([accountDue()], unrecordedStore.answers);

    const unrecordedResult = await runMoneySchedule(
      deps({ paymentReader: () => unrecorded.reader }, unrecordedRun.rpc),
    );

    expect(reconciliation(unrecordedResult)).toMatchObject({
      handled: 0,
      failures: 1,
      error: "comparison_unrecorded dispute_check",
    });
    await expect(
      moneyScheduleHandler({ step: {} }, async () => unrecordedResult),
    ).rejects.toThrow("comparison_unrecorded dispute_check");
  });

  it("AL-2681 follow-up B: an earlier refusal is kept over a later ordinary listing error and over a second refusal", async () => {
    const store = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_again1", gte: 1_880_000_000 },
      [`${ACCOUNT_ROW}:dispute`]: { cursor: "dp_stored1", gte: 1_880_000_000 },
    });

    const { reader } = listings({
      listRefunds: async () => ({
        items: [guardRefund("re_again1")],
        hasMore: true,
      }),
      listDisputes: async () => {
        throw providerDown();
      },
    });

    const { rpc } = fakeRpc([accountDue()], store.answers);

    const result = await runMoneySchedule(
      deps({ paymentReader: () => reader }, rpc),
    );

    expect(reconciliation(result)).toMatchObject({
      handled: 0,
      failures: 1,
      error: "comparison_refused repeated_cursor refund re_again1",
    });
    await expect(
      moneyScheduleHandler({ step: {} }, async () => result),
    ).rejects.toThrow("comparison_refused repeated_cursor refund re_again1");

    const bothStore = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_stored1", gte: 1_880_000_000 },
      [`${ACCOUNT_ROW}:dispute`]: { cursor: "dp_stored1", gte: 1_880_000_000 },
    });

    const both = listings({
      listRefunds: async () => {
        throw new Error("comparison_refused first_refusal");
      },
      listDisputes: async () => {
        throw new Error("comparison_unrecorded second_refusal");
      },
    });

    const bothRun = fakeRpc([accountDue()], bothStore.answers);

    const bothResult = await runMoneySchedule(
      deps({ paymentReader: () => both.reader }, bothRun.rpc),
    );

    expect(reconciliation(bothResult)).toMatchObject({
      handled: 0,
      failures: 1,
      error: "comparison_refused first_refusal",
    });
  });

  it("AL-2681 follow-up C: a slow failed refund listing leaving 18s of the 45s budget breaks out of the reversal loop so payments still run while the listing error is kept (AL-2671 FR-117: a provider error is named by a code, since its text can quote the end of a key)", async () => {
    let now = 0;

    const store = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: null, gte: null },
      [`${ACCOUNT_ROW}:dispute`]: { cursor: null, gte: null },
    });

    const { order, reader } = listings({
      listRefunds: async () => {
        now += 9000;
        throw providerDown();
      },
      list: async () => {
        now += 1000;

        return {
          payments: [guardPayment("pi_after_slow_refund")],
          hasMore: false,
        };
      },
    });

    const { rpc, calls } = fakeRpc([accountDue()], {
      reconcile_payment_account: () => {
        now += 1000;

        return {
          data: {
            outcome: "in_line",
            binding_status: "active",
            payments_cursor: null,
            tenant_id: TENANT,
          },
          error: null,
        };
      },
      compare_provider_reversals: (args: RpcArgs) => {
        now += 1000;

        return store.answers.compare_provider_reversals(args);
      },
      compare_provider_payments: (args: RpcArgs) => {
        now += 1000;

        return store.answers.compare_provider_payments(args);
      },
    });

    const result = await runMoneySchedule(
      deps(
        {
          clock: () => now,
          accountReader: () => ({
            retrieve: async (id: string) => {
              now += 16_000;

              return { id, livemode: false };
            },
          }),
          paymentReader: () => reader,
        },
        rpc,
      ),
    );

    expect(order).toEqual([
      "refunds from the start",
      "payments from the start",
    ]);
    expect(reversalPages(calls)).toEqual(["refund probe"]);
    expect(
      calls.filter((c) => c.fn === "compare_provider_payments"),
    ).toHaveLength(1);
    expect(reconciliation(result)).toMatchObject({
      handled: 0,
      failures: 1,
      deferred: 0,
      error: "refund_list_failed 500",
    });
  });

  it("AL-2681 follow-up C: when no listing failed, leaving 18s of the 45s budget still defers at the dispute gate without listing payments", async () => {
    let now = 0;

    const store = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: null, gte: null },
      [`${ACCOUNT_ROW}:dispute`]: { cursor: null, gte: null },
    });

    const { order, reader } = listings({
      listRefunds: async () => {
        now += 8000;

        return { items: [guardRefund("re_ok1")], hasMore: false };
      },
    });

    const { rpc, calls } = fakeRpc([accountDue()], {
      reconcile_payment_account: () => {
        now += 1000;

        return {
          data: {
            outcome: "in_line",
            binding_status: "active",
            payments_cursor: null,
            tenant_id: TENANT,
          },
          error: null,
        };
      },
      compare_provider_reversals: (args: RpcArgs) => {
        now += 1000;

        return store.answers.compare_provider_reversals(args);
      },
      compare_provider_payments: store.answers.compare_provider_payments,
    });

    const result = await runMoneySchedule(
      deps(
        {
          clock: () => now,
          accountReader: () => ({
            retrieve: async (id: string) => {
              now += 16_000;

              return { id, livemode: false };
            },
          }),
          paymentReader: () => reader,
        },
        rpc,
      ),
    );

    expect(order).toEqual(["refunds from the start"]);
    expect(calls.filter((c) => c.fn === "compare_provider_payments")).toEqual(
      [],
    );
    expect(reconciliation(result)).toMatchObject({
      handled: 0,
      failures: 0,
      deferred: 1,
    });
    expect(reconciliation(result)?.error).toBeUndefined();
  });

  it("AL-2681 follow-up D: a present latest_charge with non-number or missing created is refused as provider_listing_malformed, while an unexpanded id string, null or absent yields paid_at null", async () => {
    const page = { createdGte: 1_880_000_000 };

    try {
      for (const payment of [
        listed({ latest_charge: { id: "ch_odd1", created: "1895000100" } }),
        listed({ latest_charge: { id: "ch_odd1" } }),
        listed({ latest_charge: { id: "ch_odd1", created: null } }),
        listed({ latest_charge: 1_895_000_100 }),
        listed({ latest_charge: [] }),
      ]) {
        stripeReads(stripeListing({ payment }));

        await expect(
          paymentReaderFor("sk_test_schedule_reader").list("acct_alpha1", page),
        ).rejects.toThrow(
          /^provider_listing_malformed payment_intent pi_odd1 has no payment time in whole seconds$/,
        );
      }

      for (const payment of [
        listed({ latest_charge: "ch_unexpanded1" }),
        listed({ latest_charge: null }),
        listed({ latest_charge: undefined }),
      ]) {
        stripeReads(stripeListing({ payment }));

        await expect(
          paymentReaderFor("sk_test_schedule_reader").list("acct_alpha1", page),
        ).resolves.toMatchObject({
          payments: [{ id: "pi_odd1", paid_at: null }],
        });
      }
    } finally {
      stripeRequest.mockImplementation(refuseStripeRead);
    }
  });

  it("AL-2681 follow-up E: a malformed payment page on a connected account fails the run with comparison_refused keeping the listing message, while an ordinary provider error stays unprefixed (AL-2671 FR-117: a provider error is named by a code, since its text can quote the end of a key)", async () => {
    try {
      stripeReads(stripeListing({ payment: listed({ status: "" }) }), true);

      const bad = fakeRpc([accountDue()], passStore().answers);

      const badResult = await runMoneySchedule(
        deps({ paymentReader: () => paymentReaderFor("sk_test_x") }, bad.rpc),
      );

      expect(
        bad.calls.filter((c) => c.fn === "compare_provider_payments"),
      ).toEqual([]);
      expect(reconciliation(badResult)).toMatchObject({
        handled: 0,
        failures: 1,
        error:
          "comparison_refused provider_listing_malformed payment_intent pi_odd1 has no status",
      });
      await expect(
        moneyScheduleHandler({ step: {} }, async () => badResult),
      ).rejects.toThrow(
        /^comparison_refused provider_listing_malformed payment_intent pi_odd1 has no status$/,
      );

      const ordinary = listings({
        list: async () => {
          throw providerDown();
        },
      });

      const ordinaryRun = fakeRpc([accountDue()], passStore().answers);

      const ordinaryResult = await runMoneySchedule(
        deps({ paymentReader: () => ordinary.reader }, ordinaryRun.rpc),
      );

      expect(reconciliation(ordinaryResult)).toMatchObject({
        handled: 0,
        failures: 1,
        error: "payment_list_failed 500",
      });
      await expect(
        moneyScheduleHandler({ step: {} }, async () => ordinaryResult),
      ).resolves.toBe(ordinaryResult);
    } finally {
      stripeRequest.mockImplementation(refuseStripeRead);
    }
  });

  it("AL-2681 follow-up E: a malformed payment page on an ended binding fails the run with comparison_unrecorded keeping the listing message, while an ordinary provider error stays unprefixed (AL-2671 FR-117: a provider error is named by a code, since its text can quote the end of a key)", async () => {
    const endedDue: Due[] = [
      {
        kind: "ended_account",
        id: OP,
        tenant_id: TENANT,
        detail: "acct_frozen",
      },
    ];

    const endedPlan = (args: RpcArgs) =>
      hasReply(args)
        ? { data: { outcome: "recorded" }, error: null }
        : {
            data: {
              outcome: "read",
              kind: "page",
              ticket: OP3,
              account: "acct_frozen",
              created_gte: 10,
              cursor: null,
              expires_at: "2099-01-01T00:00:00.000Z",
            },
            error: null,
          };

    try {
      stripeReads(stripeListing({ payment: listed({ status: "" }) }), true);

      const bad = fakeRpc(endedDue, { ended_payment_comparison: endedPlan });

      const badResult = await runMoneySchedule(
        deps({ paymentReader: () => paymentReaderFor("sk_test_x") }, bad.rpc),
      );

      expect(
        bad.calls.filter(
          (c) => c.fn === "ended_payment_comparison" && hasReply(c.args),
        ),
      ).toEqual([]);
      expect(reconciliation(badResult)).toMatchObject({
        handled: 0,
        failures: 1,
        error:
          "comparison_unrecorded provider_listing_malformed payment_intent pi_odd1 has no status",
      });
      await expect(
        moneyScheduleHandler({ step: {} }, async () => badResult),
      ).rejects.toThrow(
        /^comparison_unrecorded provider_listing_malformed payment_intent pi_odd1 has no status$/,
      );

      const ordinary = listings({
        list: async () => {
          throw providerDown();
        },
      });

      const ordinaryRun = fakeRpc(endedDue, {
        ended_payment_comparison: endedPlan,
      });

      const ordinaryResult = await runMoneySchedule(
        deps({ paymentReader: () => ordinary.reader }, ordinaryRun.rpc),
      );

      expect(reconciliation(ordinaryResult)).toMatchObject({
        handled: 0,
        failures: 1,
        error: "ended_payment_read_failed 500",
      });
      await expect(
        moneyScheduleHandler({ step: {} }, async () => ordinaryResult),
      ).resolves.toBe(ordinaryResult);
    } finally {
      stripeRequest.mockImplementation(refuseStripeRead);
    }
  });

  it("AL-2681 review 1(a): a kept refund refusal after more than 25s of the 45s budget is not lost when the payment listing then throws an ordinary error", async () => {
    let now = 0;

    const store = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_again1", gte: 1_880_000_000 },
      [`${ACCOUNT_ROW}:dispute`]: { cursor: null, gte: null },
    });

    const { order, reader } = listings({
      listRefunds: async () => {
        now += 9000;

        return { items: [guardRefund("re_again1")], hasMore: false };
      },
      list: async () => {
        now += 1000;
        throw providerDown();
      },
    });

    const { rpc } = fakeRpc([accountDue()], {
      reconcile_payment_account: () => {
        now += 1000;

        return {
          data: {
            outcome: "in_line",
            binding_status: "active",
            payments_cursor: null,
            tenant_id: TENANT,
          },
          error: null,
        };
      },
      compare_provider_reversals: (args: RpcArgs) => {
        now += 1000;

        return store.answers.compare_provider_reversals(args);
      },
      compare_provider_payments: store.answers.compare_provider_payments,
    });

    const result = await runMoneySchedule(
      deps(
        {
          clock: () => now,
          accountReader: () => ({
            retrieve: async (id: string) => {
              now += 16_000;

              return { id, livemode: false };
            },
          }),
          paymentReader: () => reader,
        },
        rpc,
      ),
    );

    expect(order).toEqual([
      "refunds from re_again1",
      "payments from the start",
    ]);
    expect(reconciliation(result)).toMatchObject({
      handled: 0,
      failures: 1,
      deferred: 0,
    });
    expect(reconciliation(result)?.error).toMatch(
      /^comparison_refused repeated_cursor/,
    );
    await expect(
      moneyScheduleHandler({ step: {} }, async () => result),
    ).rejects.toThrow(/^comparison_refused repeated_cursor/);
  });

  it("AL-2681 review 1(b): with full budget, a kept refund refusal is not lost when payments throw an ordinary error, when compare_provider_payments answers unknown_anchor, or when a later reversal probe throws", async () => {
    const providerFailStore = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_again1", gte: 1_880_000_000 },
    });

    const providerFail = listings({
      listRefunds: async () => ({
        items: [guardRefund("re_again1")],
        hasMore: true,
      }),
      list: async () => {
        throw providerDown();
      },
    });

    const providerFailRun = fakeRpc([accountDue()], providerFailStore.answers);

    const providerFailResult = await runMoneySchedule(
      deps({ paymentReader: () => providerFail.reader }, providerFailRun.rpc),
    );

    expect(reconciliation(providerFailResult)).toMatchObject({
      handled: 0,
      failures: 1,
    });
    expect(reconciliation(providerFailResult)?.error).toMatch(
      /^comparison_refused repeated_cursor/,
    );
    await expect(
      moneyScheduleHandler({ step: {} }, async () => providerFailResult),
    ).rejects.toThrow(/^comparison_refused repeated_cursor/);

    const anchorStore = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_again1", gte: 1_880_000_000 },
    });

    const anchorListings = listings({
      listRefunds: async () => ({
        items: [guardRefund("re_again1")],
        hasMore: true,
      }),
    });

    const anchorRun = fakeRpc([accountDue()], {
      ...anchorStore.answers,
      compare_provider_payments: {
        data: { outcome: "unknown_anchor" },
        error: null,
      },
    });

    const anchorResult = await runMoneySchedule(
      deps({ paymentReader: () => anchorListings.reader }, anchorRun.rpc),
    );

    expect(reconciliation(anchorResult)?.error).toMatch(
      /^comparison_refused repeated_cursor/,
    );
    await expect(
      moneyScheduleHandler({ step: {} }, async () => anchorResult),
    ).rejects.toThrow(/^comparison_refused repeated_cursor/);

    const probeStore = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_again1", gte: 1_880_000_000 },
    });

    const probeListings = listings({
      listRefunds: async () => ({
        items: [guardRefund("re_again1")],
        hasMore: true,
      }),
    });

    const probeRun = fakeRpc([accountDue()], {
      ...probeStore.answers,
      compare_provider_reversals: (args: RpcArgs) =>
        pageOf(args).kind === "dispute"
          ? { data: { outcome: "unknown_anchor" }, error: null }
          : probeStore.answers.compare_provider_reversals(args),
    });

    const probeResult = await runMoneySchedule(
      deps({ paymentReader: () => probeListings.reader }, probeRun.rpc),
    );

    expect(reconciliation(probeResult)?.error).toMatch(
      /^comparison_refused repeated_cursor/,
    );
    await expect(
      moneyScheduleHandler({ step: {} }, async () => probeResult),
    ).rejects.toThrow(/^comparison_refused repeated_cursor/);
  });

  it("AL-2681 review 1(c): a kept ordinary listing error stays unchanged when the payment step throws a later ordinary error (AL-2671 FR-117: a provider error is named by a code, since its text can quote the end of a key)", async () => {
    const store = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_stored1", gte: 1_880_000_000 },
    });

    const { reader } = listings({
      listRefunds: async () => {
        throw providerDown();
      },
      list: async () => {
        throw new Error("payments timed out");
      },
    });

    const { rpc } = fakeRpc([accountDue()], store.answers);

    const result = await runMoneySchedule(
      deps({ paymentReader: () => reader }, rpc),
    );

    expect(reconciliation(result)).toMatchObject({
      handled: 0,
      failures: 1,
      error: "payment_list_failed no_answer",
    });
    await expect(
      moneyScheduleHandler({ step: {} }, async () => result),
    ).resolves.toBe(result);
  });

  it("AL-2681 review 1(d): a payment step that answers stopped wins over a kept refusal without failing the run, because access loss or an ended binding supersedes per-page comparison alerts", async () => {
    const store = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_again1", gte: 1_880_000_000 },
    });

    const { order, reader } = listings({
      listRefunds: async () => ({
        items: [guardRefund("re_again1")],
        hasMore: true,
      }),
      list: async () => {
        throw accessInvalid();
      },
    });

    const { rpc, calls } = fakeRpc([accountDue()], store.answers);

    const result = await runMoneySchedule(
      deps({ paymentReader: () => reader }, rpc),
    );

    expect(order).toEqual([
      "refunds from re_again1",
      "payments from the start",
    ]);
    expect(accessLostWrites(calls)).toHaveLength(1);
    expect(reconciliation(result)).toMatchObject({
      handled: 1,
      failures: 0,
      deferred: 0,
    });
    expect(reconciliation(result)?.error).toBeUndefined();
    await expect(
      moneyScheduleHandler({ step: {} }, async () => result),
    ).resolves.toBe(result);
  });

  it("AL-2681 review 2: a repeated-cursor refusal appends the list kind and repeated cursor id with no account or tenant data", async () => {
    const paymentListings = listings({
      list: async () => ({
        payments: [guardPayment("pi_repeat2")],
        hasMore: false,
      }),
    });

    const paymentRun = fakeRpc([accountDue()], {
      ...passStore().answers,
      reconcile_payment_account: {
        data: {
          outcome: "in_line",
          payments_cursor: "pi_repeat2",
          payments_window_from: 1_890_000_000,
        },
        error: null,
      },
    });

    const paymentResult = await runMoneySchedule(
      deps({ paymentReader: () => paymentListings.reader }, paymentRun.rpc),
    );

    expect(reconciliation(paymentResult)?.error).toBe(
      "comparison_refused repeated_cursor payment_intent pi_repeat2",
    );
    expect(reconciliation(paymentResult)?.error).not.toContain("acct_alpha1");
    expect(reconciliation(paymentResult)?.error).not.toContain(TENANT);
    await expect(
      moneyScheduleHandler({ step: {} }, async () => paymentResult),
    ).rejects.toThrow(
      /^comparison_refused repeated_cursor payment_intent pi_repeat2$/,
    );

    const refundStore = passStore({
      [`${ACCOUNT_ROW}:refund`]: { cursor: "re_repeat2", gte: 1_880_000_000 },
    });

    const refundListings = listings({
      listRefunds: async () => ({
        items: [guardRefund("re_repeat2")],
        hasMore: false,
      }),
    });

    const refundRun = fakeRpc([accountDue()], refundStore.answers);

    const refundResult = await runMoneySchedule(
      deps({ paymentReader: () => refundListings.reader }, refundRun.rpc),
    );

    expect(reconciliation(refundResult)?.error).toBe(
      "comparison_refused repeated_cursor refund re_repeat2",
    );
    await expect(
      moneyScheduleHandler({ step: {} }, async () => refundResult),
    ).rejects.toThrow(/^comparison_refused repeated_cursor refund re_repeat2$/);

    const disputeStore = passStore({
      [`${ACCOUNT_ROW}:dispute`]: { cursor: "dp_repeat2", gte: 1_880_000_000 },
    });

    const disputeListings = listings({
      listDisputes: async () => ({
        items: [guardDispute("dp_repeat2")],
        hasMore: false,
      }),
    });

    const disputeRun = fakeRpc([accountDue()], disputeStore.answers);

    const disputeResult = await runMoneySchedule(
      deps({ paymentReader: () => disputeListings.reader }, disputeRun.rpc),
    );

    expect(reconciliation(disputeResult)?.error).toBe(
      "comparison_refused repeated_cursor dispute dp_repeat2",
    );
    await expect(
      moneyScheduleHandler({ step: {} }, async () => disputeResult),
    ).rejects.toThrow(
      /^comparison_refused repeated_cursor dispute dp_repeat2$/,
    );
  });

  it("AL-2681 review 3: targeted retrieve refuses a present malformed latest_charge as provider_listing_malformed, allows absent/null/unexpanded id as paid_at null, and fails an ended-binding intent run with comparison_unrecorded", async () => {
    const retrieved = (over: {
      created?: number;
      status?: unknown;
      object?: string;
      id?: string;
      livemode?: unknown;
      latest_charge?: unknown;
    }) => ({
      id: "pi_old",
      object: "payment_intent",
      status: "succeeded",
      amount: 500,
      amount_received: 500,
      currency: "usd",
      livemode: false,
      created: 1_895_000_000,
      ...over,
    });

    try {
      for (const intent of [
        retrieved({ latest_charge: { id: "ch_old", created: "1895000100" } }),
        retrieved({ latest_charge: { id: "ch_old" } }),
        retrieved({ latest_charge: { id: "ch_old", created: 1.5 } }),
        retrieved({ latest_charge: { id: "ch_old", created: null } }),
        retrieved({ latest_charge: 1_895_000_100 }),
        retrieved({ latest_charge: [] }),
      ]) {
        stripeReads({
          paymentIntents: { retrieve: vi.fn(async () => intent) },
        });

        await expect(
          paymentReaderFor("sk_test_schedule_reader").retrieve(
            "acct_frozen",
            "pi_old",
          ),
        ).rejects.toThrow(
          /^provider_listing_malformed payment_intent pi_old has no payment time in whole seconds$/,
        );
      }

      for (const intent of [
        retrieved({ latest_charge: "ch_unexpanded1" }),
        retrieved({ latest_charge: null }),
        retrieved({ latest_charge: undefined }),
      ]) {
        stripeReads({
          paymentIntents: { retrieve: vi.fn(async () => intent) },
        });

        await expect(
          paymentReaderFor("sk_test_schedule_reader").retrieve(
            "acct_frozen",
            "pi_old",
          ),
        ).resolves.toMatchObject({ id: "pi_old", paid_at: null });
      }

      const endedDue: Due[] = [
        {
          kind: "ended_account",
          id: OP,
          tenant_id: TENANT,
          detail: "acct_frozen",
        },
      ];

      stripeReads(
        {
          paymentIntents: {
            retrieve: vi.fn(async () =>
              retrieved({
                latest_charge: { id: "ch_old", created: "1895000100" },
              }),
            ),
          },
        },
        true,
      );

      const endedRun = fakeRpc(endedDue, {
        ended_payment_comparison: (args: RpcArgs) =>
          hasReply(args)
            ? { data: { outcome: "recorded" }, error: null }
            : {
                data: {
                  outcome: "read",
                  kind: "intent",
                  ticket: OP3,
                  account: "acct_frozen",
                  payment_intent: "pi_old",
                  expires_at: "2099-01-01T00:00:00.000Z",
                },
                error: null,
              },
      });

      const endedResult = await runMoneySchedule(
        deps(
          { paymentReader: () => paymentReaderFor("sk_test_x") },
          endedRun.rpc,
        ),
      );

      expect(
        endedRun.calls.filter(
          (c) => c.fn === "ended_payment_comparison" && hasReply(c.args),
        ),
      ).toEqual([]);
      expect(reconciliation(endedResult)).toMatchObject({
        handled: 0,
        failures: 1,
        error:
          "comparison_unrecorded provider_listing_malformed payment_intent pi_old has no payment time in whole seconds",
      });
      await expect(
        moneyScheduleHandler({ step: {} }, async () => endedResult),
      ).rejects.toThrow(
        /^comparison_unrecorded provider_listing_malformed payment_intent pi_old has no payment time in whole seconds$/,
      );
    } finally {
      stripeRequest.mockImplementation(refuseStripeRead);
    }
  });

  it("a listed and a targeted payment both state the invoice the provider names, state none only without a customer, and copy nothing else", async () => {
    const intent = (
      id: string,
      reference?: string,
      customer: string | null = "cus_1",
      customerAccount: string | null = null,
    ) => ({
      ...guardPayment(id),
      customer,
      customer_account: customerAccount,
      ...(reference && {
        payment_details: {
          order_reference: reference,
          customer_reference: "private",
        },
      }),
    });

    stripeReads({
      paymentIntents: {
        list: vi.fn(async () => ({
          data: [
            intent("pi_listed0", "in_Abc123"),
            intent("pi_listed1", "order_123"),
            intent("pi_listed2"),
            intent("pi_listed3", undefined, null),
            intent("pi_listed4", "order_123", null),
            intent("pi_listed5", undefined, null, "acct_customer"),
          ],
          has_more: false,
        })),
        retrieve: vi.fn(async () => intent("pi_target", "in_Def456")),
      },
    });

    const reader = paymentReaderFor("sk_test_schedule_reader");

    const page = await reader.list("acct_alpha1", {
      createdGte: 1_890_000_000,
    });

    expect(page.payments).toEqual([
      {
        ...guardPayment("pi_listed0"),
        paid_at: null,
        invoice_reference: "in_Abc123",
      },
      { ...guardPayment("pi_listed1"), paid_at: null },
      { ...guardPayment("pi_listed2"), paid_at: null },
      {
        ...guardPayment("pi_listed3"),
        paid_at: null,
        invoice_reference: null,
      },
      {
        ...guardPayment("pi_listed4"),
        paid_at: null,
        invoice_reference: null,
      },
      { ...guardPayment("pi_listed5"), paid_at: null },
    ]);
    await expect(
      reader.retrieve("acct_alpha1", "pi_target"),
    ).resolves.toMatchObject({ invoice_reference: "in_Def456" });
  });
});

describe("AL-2728: the money schedule sends, reads and counts as it did before its lint repair", () => {
  const accountDue = (): Due => ({
    kind: "account",
    id: ACCOUNT_ROW,
    tenant_id: TENANT,
    detail: "acct_alpha1",
  });

  const position = (kind: string) => ({
    data: { outcome: "position", kind, cursor: null, created_gte: null },
    error: null,
  });

  const compared = (kind: string) => ({
    data: { outcome: "compared", kind, complete: true, cursor: null },
    error: null,
  });

  type Listed = { startingAfter?: string; createdGte: number };

  it.each([null, undefined, {}])(
    "passes through a schedule result without parts (%j)",
    async (value) => {
      await expect(
        moneyScheduleHandler({ step: {} }, async () => value),
      ).resolves.toBe(value);
    },
  );

  async function compareOnce(reconciled: {
    outcome: string;
    payments_cursor: null;
    binding_id?: string;
  }) {
    const reversalAnswers = [
      position("refund"),
      position("dispute"),
      compared("refund"),
      compared("dispute"),
    ];

    const { rpc, calls } = fakeRpc([accountDue()], {
      reconcile_payment_account: { data: reconciled, error: null },
      compare_provider_payments: comparedPage,
      compare_provider_reversals: () => {
        const next = reversalAnswers.shift();
        assert.isDefined(next);

        return next;
      },
    });

    const read = {
      list: vi.fn(async (_account: string, _page: Listed) => ({
        payments: [],
        hasMore: false,
      })),
      listRefunds: vi.fn(async (_account: string, _page: Listed) => ({
        items: [],
        hasMore: false,
      })),
      listDisputes: vi.fn(async (_account: string, _page: Listed) => ({
        items: [],
        hasMore: false,
      })),
    };

    const result = await runMoneySchedule(
      deps({ paymentReader: () => read }, rpc),
    );

    return {
      read,
      reconciliation: result.parts.find((p) => p.part === "reconciliation"),
      sent: calls
        .filter((c) => c.fn.startsWith("compare_provider_"))
        .map((c) => {
          const page = c.args.p_page;
          assert(isObjectValue(page) && !Array.isArray(page));

          return Object.keys(page);
        }),
    };
  }

  const pageKeys = [
    "complete",
    "next_cursor",
    "listed_at",
    "created_gte",
    "starting_after",
  ];

  it("sends each probe and page with the keys in the order it always sent them, with no binding_id when there is no binding", async () => {
    const { read, reconciliation, sent } = await compareOnce({
      outcome: "in_line",
      payments_cursor: null,
    });

    expect(reconciliation).toMatchObject({
      status: "done",
      handled: 1,
      failures: 0,
    });
    expect(sent).toStrictEqual([
      ["kind", "position"],
      ["kind", "position"],
      ["payments", ...pageKeys],
      ["kind", "items", ...pageKeys],
      ["kind", "items", ...pageKeys],
    ]);
    expect(
      [read.list, read.listRefunds, read.listDisputes].flatMap((list) =>
        list.mock.calls.map(([account, page]) => [account, Object.keys(page)]),
      ),
    ).toStrictEqual([
      ["acct_alpha1", ["createdGte"]],
      ["acct_alpha1", ["createdGte"]],
      ["acct_alpha1", ["createdGte"]],
    ]);
  });

  it("sends the binding_id after the position on a probe and after listed_at on a page", async () => {
    const { reconciliation, sent } = await compareOnce({
      outcome: "in_line",
      payments_cursor: null,
      binding_id: OP2,
    });

    const boundKeys = [
      "complete",
      "next_cursor",
      "listed_at",
      "binding_id",
      "created_gte",
      "starting_after",
    ];

    expect(reconciliation).toMatchObject({
      status: "done",
      handled: 1,
      failures: 0,
    });
    expect(sent).toStrictEqual([
      ["kind", "position", "binding_id"],
      ["kind", "position", "binding_id"],
      ["payments", ...boundKeys],
      ["kind", "items", ...boundKeys],
      ["kind", "items", ...boundKeys],
    ]);
  });

  it("counts an account whose binding ended during the payment comparison as handled, never as a failure", async () => {
    const { rpc } = fakeRpc([accountDue()], {
      compare_provider_payments: {
        data: { outcome: "no_binding" },
        error: null,
      },
    });

    const result = await runMoneySchedule(
      deps(
        {
          paymentReader: () => ({
            list: vi.fn(async () => ({ payments: [], hasMore: false })),
          }),
        },
        rpc,
      ),
    );

    expect(result.parts.find((p) => p.part === "reconciliation")).toMatchObject(
      { status: "done", handled: 1, failures: 0, deferred: 0, unfinished: 0 },
    );
  });

  it.each([
    { kind: "account", id: ACCOUNT_ROW, tenant_id: TENANT, detail: 7 },
    { kind: "account", id: ACCOUNT_ROW, tenant_id: TENANT },
  ])(
    "reads a due row whose detail is not text as a row with no detail",
    async (row) => {
      const retrieve = vi.fn(async (id: string) => ({ id, livemode: false }));
      const { rpc } = fakeRpc([]);

      await runMoneySchedule(
        deps({
          rpc: async (fn, args) =>
            fn === "money_due_work"
              ? { data: [row], error: null }
              : await rpc(fn, args),
          accountReader: () => ({ retrieve }),
        }),
      );

      expect(retrieve).toHaveBeenCalledExactlyOnceWith("");
    },
  );

  it.each([
    ["7", "7"],
    [0, 0],
    [-1, -1],
    [undefined, undefined],
  ] as const)(
    "passes a deferred refund's claimed attempt %s to the reducer as it came",
    async (attempt, sent) => {
      const { rpc, calls } = fakeRpc(
        [{ kind: "refund_event", id: EVENT, tenant_id: TENANT, detail: null }],
        {
          claim_deferred_refund: {
            data: { claimed: true, attempt },
            error: null,
          },
          reduce_deferred_refund: {
            data: { outcome: "applied" },
            error: null,
          },
        },
      );

      await runMoneySchedule(deps({}, rpc));

      expect(
        calls
          .filter((c) => c.fn === "reduce_deferred_refund")
          .map((c) => c.args),
      ).toStrictEqual([{ p_event_id: EVENT, p_attempt: sent }]);
    },
  );

  it("asks Stripe for payments, refunds and disputes with the same parameters in the same order, with a cursor only when there is one", async () => {
    const intents = vi.spyOn(Stripe.resources.PaymentIntents.prototype, "list");
    const refunds = vi.spyOn(Stripe.resources.Refunds.prototype, "list");
    const disputes = vi.spyOn(Stripe.resources.Disputes.prototype, "list");
    const list = async () => ({ data: [], has_more: false });
    stripeReads({
      paymentIntents: { list },
      refunds: { list },
      disputes: { list },
    });

    const reader = paymentReaderFor("sk_test_schedule_reader");

    await reader.list("acct_alpha1", { createdGte: 1_890_000_000 });
    await reader.list("acct_alpha1", {
      startingAfter: "pi_after",
      createdGte: 1_890_000_000,
    });
    await reader.listRefunds?.("acct_alpha1", { createdGte: 1_890_000_000 });
    await reader.listDisputes?.("acct_alpha1", {
      startingAfter: "du_after",
      createdGte: 1_890_000_000,
    });

    const account = { stripeAccount: "acct_alpha1" };

    expect(intents.mock.calls).toStrictEqual([
      [
        {
          limit: 100,
          created: { gte: 1_890_000_000 },
          expand: ["data.latest_charge"],
        },
        account,
      ],
      [
        {
          limit: 100,
          starting_after: "pi_after",
          created: { gte: 1_890_000_000 },
          expand: ["data.latest_charge"],
        },
        account,
      ],
    ]);
    expect(refunds.mock.calls).toStrictEqual([
      [{ limit: 100, created: { gte: 1_890_000_000 } }, account],
    ]);
    expect(disputes.mock.calls).toStrictEqual([
      [
        {
          limit: 100,
          starting_after: "du_after",
          created: { gte: 1_890_000_000 },
        },
        account,
      ],
    ]);
    expect(
      [intents, refunds, disputes].flatMap((resource) =>
        resource.mock.calls.map(([params]) => Object.keys(defined(params))),
      ),
    ).toStrictEqual([
      ["limit", "created", "expand"],
      ["limit", "starting_after", "created", "expand"],
      ["limit", "created"],
      ["limit", "starting_after", "created"],
    ]);
  });

  it("hands the schedule the connected account snapshot exactly as the account read made it", async () => {
    const retrieve = vi.fn(
      async (_id: string, _params: { include: string[] }) => ({
        id: "acct_alpha1",
        livemode: false,
        closed: true,
        configuration: {
          merchant: { capabilities: { card_payments: { status: "active" } } },
        },
        metadata: { asym_onboarding_intent: "intent_1" },
      }),
    );

    stripeReads({
      account: retrieve,
    });

    await expect(
      accountReaderFor("sk_test_schedule_reader").retrieve("acct_alpha1"),
    ).resolves.toStrictEqual({
      id: "acct_alpha1",
      livemode: false,
      closed: true,
      dashboard: null,
      card_payments_status: "active",
      metadata: { asym_onboarding_intent: "intent_1" },
    });
  });

  it.each([
    [0, 0],
    [-1, -1],
    [Number.NaN, Number.NaN],
    [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
    [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
    ["12", null],
    [undefined, null],
  ])(
    "sends a listed amount %s to the comparison as %s",
    async (amount, sent) => {
      stripeReads({
        paymentIntents: {
          list: vi.fn(async () => ({
            data: [
              {
                id: "pi_amount1",
                object: "payment_intent",
                status: "succeeded",
                amount,
                amount_received: amount,
                currency: "usd",
                livemode: false,
                created: 1_895_000_000,
              },
            ],
            has_more: false,
          })),
        },
      });

      const page = await paymentReaderFor("sk_test_schedule_reader").list(
        "acct_alpha1",
        { createdGte: 1_890_000_000 },
      );

      expect(page.payments).toStrictEqual([
        {
          id: "pi_amount1",
          object: "payment_intent",
          status: "succeeded",
          amount: sent,
          amount_received: sent,
          currency: "usd",
          livemode: false,
          created: 1_895_000_000,
          paid_at: null,
        },
      ]);
    },
  );

  it.each([
    ["pi_text1", "pi_text1"],
    [{ id: "pi_object1", object: "payment_intent" }, "pi_object1"],
    [{ object: "payment_intent" }, null],
    [{ id: 7, object: "payment_intent" }, null],
    [["pi_listed1"], null],
    [7, null],
    [null, null],
  ])(
    "reads a refund's payment intent %j as %s",
    async (paymentIntent, sent) => {
      stripeReads({
        refunds: {
          list: vi.fn(async () => ({
            data: [
              {
                id: "re_one1",
                object: "refund",
                status: "succeeded",
                amount: 500,
                currency: "usd",
                payment_intent: paymentIntent,
                created: 1_895_000_000,
              },
            ],
            has_more: false,
          })),
        },
      });

      const refunds = await paymentReaderFor(
        "sk_test_schedule_reader",
      ).listRefunds?.("acct_alpha1", { createdGte: 1_890_000_000 });

      expect(refunds?.items.map((item) => item.payment_intent)).toStrictEqual([
        sent,
      ]);
    },
  );

  it.each([
    ["not-an-operation", 0],
    [7, 0],
    [OP3, 1],
  ])(
    "sends a cancel the apply queued as %s only when it names an operation",
    async (cancel, sends) => {
      const { rpc } = fakeRpc(
        [
          {
            kind: "payment_event",
            id: EVENT,
            tenant_id: TENANT,
            detail: "payment_intent.payment_failed",
          },
        ],
        {
          apply_payment_outcome: {
            data: { outcome: "abandoned", cancel_operation_id: cancel },
            error: null,
          },
        },
      );

      const send = vi.fn(async () => {
        throw new Error("Stripe unavailable");
      });

      await runMoneySchedule(deps({ runOperation: send }, rpc));

      expect(send).toHaveBeenCalledTimes(sends);
    },
  );

  it("builds one payment adapter in a tick and lends the worker's adapter to a cancel the events queue", async () => {
    const { rpc } = fakeRpc(
      [
        { kind: "operation", id: OP, tenant_id: TENANT, detail: null },
        {
          kind: "payment_event",
          id: EVENT,
          tenant_id: TENANT,
          detail: "payment_intent.payment_failed",
        },
      ],
      {
        apply_payment_outcome: {
          data: { outcome: "abandoned", cancel_operation_id: OP3 },
          error: null,
        },
      },
    );

    const adapter = { createPayment: vi.fn(), cancelPayment: vi.fn() };
    const paymentAdapter = vi.fn(() => adapter);

    const send = vi.fn(async (_input: { operationId: string }) => {
      throw new Error("Stripe unavailable");
    });

    await runMoneySchedule(deps({ paymentAdapter, runOperation: send }, rpc));

    expect(paymentAdapter).toHaveBeenCalledOnce();
    expect(send.mock.calls.map(([input]) => input.operationId)).toStrictEqual([
      OP,
      OP3,
    ]);
  });

  it.each([
    ["usd", "usd"],
    [840, "840"],
    [undefined, "undefined"],
  ])(
    "sends a listed currency %s to the comparison as the text %s",
    async (currency, sent) => {
      stripeReads({
        paymentIntents: {
          list: vi.fn(async () => ({
            data: [
              {
                id: "pi_currency1",
                object: "payment_intent",
                status: "succeeded",
                amount: 500,
                amount_received: 500,
                currency,
                livemode: false,
                created: 1_895_000_000,
              },
            ],
            has_more: false,
          })),
        },
      });

      const page = await paymentReaderFor("sk_test_schedule_reader").list(
        "acct_alpha1",
        { createdGte: 1_890_000_000 },
      );

      expect(page.payments.map((payment) => payment.currency)).toStrictEqual([
        sent,
      ]);
    },
  );

  it.each([
    [true, true],
    [false, false],
    ["true", false],
    [1, false],
    [undefined, false],
  ])(
    "reads a Stripe page whose has_more is %s as hasMore %s",
    async (hasMore, sent) => {
      const empty = vi.fn(async () => ({ data: [], has_more: hasMore }));

      stripeReads({
        paymentIntents: { list: empty },
        refunds: { list: empty },
        disputes: { list: empty },
      });

      const reader = paymentReaderFor("sk_test_schedule_reader");
      const page = { createdGte: 1_890_000_000 };

      expect([
        await reader.list("acct_alpha1", page),
        await reader.listRefunds?.("acct_alpha1", page),
        await reader.listDisputes?.("acct_alpha1", page),
      ]).toStrictEqual([
        { payments: [], hasMore: sent },
        { items: [], hasMore: sent },
        { items: [], hasMore: sent },
      ]);
    },
  );
});

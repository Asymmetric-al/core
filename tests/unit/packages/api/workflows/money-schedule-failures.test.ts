import type { Json, JsonObject } from "@asym/database/types";
import { InngestTestEngine } from "@inngest/test";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { z } from "zod";

import { Stripe } from "../../../../../packages/api/node_modules/stripe/esm/stripe.esm.node";
import {
  runFailure,
  runMoneySchedule,
} from "../../../../../packages/api/src/donate/money-schedule";
import type {
  AccountReader,
  MoneyScheduleDeps,
  MoneyScheduleRpc,
  PaymentReader,
} from "../../../../../packages/api/src/donate/money-schedule";
import { createStripePaymentAdapter } from "../../../../../packages/api/src/donate/provider-operations/stripe-adapter";
import { createStripeRecurringAdapter } from "../../../../../packages/api/src/donate/recurring-operations/stripe-adapter";
import { assertStripeTestModeKey } from "../../../../../packages/api/src/stripe/test-mode-key";
import {
  accountReaderFor,
  moneySchedule,
  moneyScheduleHandler,
  runScheduledTick,
} from "../../../../../packages/api/src/workflows/functions/money-schedule";
import {
  answer,
  createStripeProviderFake,
  serverError,
} from "../../../../fixtures/stripe-provider-fake";

const TENANT = "66666666-6666-4666-8666-666666666666";
const OPERATION = "6f1c2c1e-6a43-4c8e-9a51-0d8f2d6c1a10";
const INTAKE = "1b7d4e2a-3c5f-4a6b-8d9e-0f1a2b3c4d5e";
const MONTHLY = "2f3b5c7d-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const SECOND_MONTHLY = "3f3b5c7d-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const EVENT = "4a5b6c7d-8e9f-4a1b-8c2d-3e4f5a6b7c8d";
const SECOND_EVENT = "5a5b6c7d-8e9f-4a1b-8c2d-3e4f5a6b7c8d";
const HALF_HOUR = 30 * 60 * 1000;
const EVEN_SLOT = Date.parse("2026-12-23T12:00:00Z");
const PAUSED_AFTER = 20;
const KEY_TAIL = "wXyZ";

type Reply = Awaited<ReturnType<MoneyScheduleRpc>>;

type Args = Parameters<MoneyScheduleRpc>[1];

const accountId = (n: number) =>
  `55555555-5555-4555-8555-${String(n).padStart(12, "0")}`;

const accounts = (count: number) =>
  Array.from({ length: count }, (_, n) => ({
    kind: "account",
    id: accountId(n),
    tenant_id: TENANT,
    detail: `acct_fr117n${n}`,
  }));

const endedDue = (count: number) =>
  Array.from({ length: count }, (_, n) => ({
    kind: "ended_account",
    id: accountId(n),
    tenant_id: TENANT,
    detail: null,
  }));

const endedRead = {
  ended_payment_comparison: {
    data: {
      outcome: "read",
      kind: "page",
      ticket: "6f1c2c1e-6a43-4c8e-9a51-0d8f2d6c1a10",
      account: "acct_frozen",
      created_gte: 10,
      cursor: null,
      expires_at: "2999-01-01T00:00:00Z",
    },
    error: null,
  },
};

const operation = {
  kind: "operation",
  id: OPERATION,
  tenant_id: TENANT,
  detail: "create_payment",
};

const claimed = {
  outcome: "claimed",
  operation_id: OPERATION,
  tenant_id: TENANT,
  attempt: 1,
  lease_expires_at: "2026-12-23T12:02:00Z",
  send_deadline: "2026-12-24T12:00:00Z",
  request_kind: "create_payment",
  idempotency_key: `gift:${INTAKE}:create_payment`,
  request: {
    amount: 10_300,
    currency: "usd",
    metadata: {
      asym_operation: OPERATION,
      asym_intake: INTAKE,
      payment_method: "card",
      gift_amount_cents: "10000",
      cover_fees: "true",
      cover_amount_cents: "300",
      estimated_fee_cents: "300",
    },
    payment_method_types: ["card"],
  },
  request_digest: "digest",
  provider_account: "acct_1ProviderFake0001",
  livemode: false,
};

const reversalPage = z.object({
  p_page: z.object({ kind: z.string(), complete: z.boolean().optional() }),
});

function database(
  due: readonly object[],
  over: Record<string, Reply | ((args: Args) => Reply)> = {},
) {
  const calls: { fn: string; args: Args }[] = [];

  const answers: typeof over = {
    money_due_work: { data: due, error: null },
    claim_provider_operation: { data: claimed, error: null },
    record_provider_operation_result: {
      data: { outcome: "recorded" },
      error: null,
    },
    reconcile_payment_account: {
      data: { outcome: "in_line", payments_cursor: null },
      error: null,
    },
    ...over,
  };

  const rpc: MoneyScheduleRpc = async (fn, args) => {
    calls.push({ fn, args });
    const reply = answers[fn] ?? { data: { outcome: "ok" }, error: null };

    return "data" in reply ? reply : reply(args);
  };

  return {
    rpc,
    calls,
    snapshots: () =>
      calls.flatMap(({ args }) =>
        "p_snapshot" in args && "p_account_id" in args ? [args] : [],
      ),
  };
}

const unusedAdapter: MoneyScheduleDeps["paymentAdapter"] = () => {
  throw new Error("no operation is due in this case");
};

const reading = (retrieve: AccountReader["retrieve"]) => (): AccountReader => ({
  retrieve,
});

const readable = reading(async (id) => ({ id, livemode: false }));

const refusing = (error: Error) =>
  reading(async () => {
    throw error;
  });

const { errors } = Stripe;

const revokedKey = () =>
  new errors.StripeAuthenticationError({
    message: `Invalid API Key provided: sk_test_********${KEY_TAIL}`,
    type: "invalid_request_error",
    statusCode: 401,
  });

const forbiddenKey = () =>
  new errors.StripePermissionError({
    message: `The provided key 'rk_test_********${KEY_TAIL}' does not have the required permissions for this endpoint.`,
    type: "invalid_request_error",
    statusCode: 403,
  });

const lostAccess = () =>
  new errors.StripePermissionError({
    message: `The provided key 'sk_test_********${KEY_TAIL}' does not have access to account 'acct_fr117n0'.`,
    type: "invalid_request_error",
    code: "account_invalid",
    statusCode: 403,
  });

const providerDown = () =>
  new errors.StripeAPIError({
    message: `Sorry, request req_${KEY_TAIL} failed.`,
    type: "api_error",
    statusCode: 500,
  });

const timedOut = () =>
  new errors.StripeConnectionError({
    message: `An error occurred with our connection to Stripe (${KEY_TAIL}).`,
    type: "api_error",
  });

const noKey = (): never => {
  assertStripeTestModeKey("");
  throw new Error("the missing key was accepted");
};

const missingKey = { paymentAdapter: noKey, accountReader: noKey };

const schedule = (
  rpc: MoneyScheduleRpc,
  over: Partial<MoneyScheduleDeps> = {},
) =>
  runMoneySchedule({
    rpc,
    paymentAdapter: unusedAdapter,
    accountReader: readable,
    ...over,
  });

const part = (
  result: Awaited<ReturnType<typeof runMoneySchedule>>,
  name: string,
) => result.parts.find((entry) => entry.part === name);

async function ended(result: Awaited<ReturnType<typeof runMoneySchedule>>) {
  try {
    await moneyScheduleHandler({ step: {} }, async () => result);

    return "COMPLETED";
  } catch (error) {
    return error instanceof Error ? error.message : "unknown";
  }
}

async function tick(
  at: number,
  run: Parameters<typeof moneyScheduleHandler>[1],
) {
  try {
    const output = await runScheduledTick(
      () => moneyScheduleHandler({ step: {} }, run),
      at,
    );

    return { status: "COMPLETED", output, reason: "" };
  } catch (error) {
    return {
      status: "FAILED",
      output: null,
      reason: error instanceof Error ? error.message : "unknown",
    };
  }
}

const longestFailedRow = (statuses: readonly string[]) => {
  let row = 0;
  let longest = 0;

  for (const status of statuses) {
    row = status === "FAILED" ? row + 1 : 0;
    longest = Math.max(longest, row);
  }

  return longest;
};

let logged = vi.spyOn(console, "error");

beforeEach(() => {
  logged = vi.spyOn(console, "error").mockReturnValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("AL-2671 FR-117: a money schedule run whose parts failed says so", () => {
  it("1: a missing key fails the run with its reason, one operation and eight accounts due", async () => {
    const { rpc, snapshots } = database([operation, ...accounts(8)]);
    const result = await schedule(rpc, missingKey);

    expect(part(result, "worker")).toMatchObject({
      status: "failed",
      failures: 1,
    });
    expect(part(result, "reconciliation")).toMatchObject({
      handled: 0,
      failures: 8,
    });
    expect(snapshots()).toHaveLength(8);
    await expect(ended(result)).resolves.toBe(
      "provider_credentials_refused no_usable_key",
    );
  });

  it.each([
    ["one operation and no account", [operation]],
    ["one account and no operation", accounts(1)],
  ])(
    "1: a missing key fails the run with its reason, %s due",
    async (_label, due) => {
      const { rpc } = database(due);

      await expect(ended(await schedule(rpc, missingKey))).resolves.toBe(
        "provider_credentials_refused no_usable_key",
      );
    },
  );

  it("1: over two ticks in a row both name a missing key, and one of them is FAILED", async () => {
    const ticks = [];

    for (const at of [EVEN_SLOT, EVEN_SLOT + HALF_HOUR]) {
      const { rpc } = database([operation, ...accounts(8)]);
      ticks.push(await tick(at, () => schedule(rpc, missingKey)));
    }

    const reason = "provider_credentials_refused no_usable_key";

    expect(ticks).toMatchObject([
      { status: "FAILED", reason },
      { status: "COMPLETED", output: { failed: reason } },
    ]);
  });

  it("2: an operation the provider refuses for our key (401, through the real adapter) is a failure and not handled, after its result is recorded", async () => {
    const provider = createStripeProviderFake({ wait: async () => {} });
    provider.script(
      answer({
        status: 401,
        body: {
          error: {
            type: "invalid_request_error",
            message: revokedKey().message,
          },
        },
      }),
    );

    const { rpc, calls } = database([operation]);

    const result = await schedule(rpc, {
      paymentAdapter: () =>
        createStripePaymentAdapter({
          secretKey: "sk_test_provider_fake",
          transport: provider.transport,
        }),
    });

    expect(provider.calls()).toBe(1);
    expect(calls.map(({ fn }) => fn)).toEqual([
      "purge_intake_attempts",
      "money_due_work",
      "claim_provider_operation",
      "record_provider_operation_result",
    ]);
    expect(calls.at(-1)?.args).toMatchObject({
      p_operation_id: OPERATION,
      p_attempt: 1,
      p_result: {
        result: "not_performed",
        error_code: "stripe_authentication",
      },
    });
    expect(part(result, "worker")).toMatchObject({
      status: "done",
      handled: 0,
      failures: 1,
      error: "provider_credentials_refused operation 401",
    });
    await expect(ended(result)).resolves.toBe(
      "provider_credentials_refused operation 401",
    );
  });

  it("guard: an operation answered with a 500 keeps its result for a later attempt and is handled, as before", async () => {
    const provider = createStripeProviderFake({ wait: async () => {} });
    provider.script(serverError());

    const { rpc } = database([operation]);

    const result = await schedule(rpc, {
      paymentAdapter: () =>
        createStripePaymentAdapter({
          secretKey: "sk_test_provider_fake",
          transport: provider.transport,
        }),
    });

    expect(part(result, "worker")).toMatchObject({ handled: 1, failures: 0 });
    await expect(ended(result)).resolves.toBe("COMPLETED");
  });

  it.each([
    ["a 401", revokedKey, 401],
    ["a 403 that is not about the account", forbiddenKey, 403],
  ])(
    "3: %s on the read of one account fails the run, because every organization shares the key; the account still has its turn moved",
    async (_label, refusal, status) => {
      const { rpc, snapshots } = database(accounts(1));

      const result = await schedule(rpc, {
        accountReader: refusing(refusal()),
      });

      expect(snapshots()).toEqual([
        {
          p_account_id: accountId(0),
          p_snapshot: {
            id: "acct_fr117n0",
            livemode: false,
            read_failed: true,
          },
        },
      ]);
      expect(part(result, "reconciliation")).toMatchObject({
        handled: 0,
        failures: 1,
      });
      await expect(ended(result)).resolves.toBe(
        `provider_credentials_refused account_read ${status}`,
      );
    },
  );

  it.each([
    ["500", providerDown, "every_account_failed 2 account_read_failed 500"],
    [
      "timeout",
      timedOut,
      "every_account_failed 2 account_read_failed no_answer",
    ],
  ])(
    "4: two accounts, both answered with a %s, fail the run as every account failing",
    async (_label, failure, reason) => {
      const { rpc, snapshots } = database(accounts(2));

      const result = await schedule(rpc, {
        accountReader: refusing(failure()),
      });

      expect(snapshots()).toHaveLength(2);
      await expect(ended(result)).resolves.toBe(reason);
    },
  );

  it("5: a failed read of the due work fails the run with the database's code and not its message", async () => {
    const { rpc } = database([], {
      money_due_work: {
        data: null,
        error: { code: "57014", message: `canceling statement ${KEY_TAIL}` },
      },
    });

    const result = await schedule(rpc);

    expect(result.parts.map(({ status }) => status)).toEqual(
      result.parts.map(() => "failed"),
    );
    await expect(ended(result)).resolves.toBe(
      "part_failed worker money_due_work_failed 57014",
    );
  });

  it("5: a due work read lost at its deadline, and one that answers with no code, each fail the run with a reason", async () => {
    const { promise: noAnswer } = Promise.withResolvers<Reply>();

    const lost = await schedule(() => noAnswer, { databaseDeadlineMs: 1 });

    await expect(ended(lost)).resolves.toBe(
      "part_failed worker deadline_passed purge_intake_attempts",
    );

    const { rpc } = database([], {
      money_due_work: {
        data: null,
        error: { code: "", message: "TypeError: fetch failed" },
      },
    });

    await expect(ended(await schedule(rpc))).resolves.toBe(
      "part_failed worker money_due_work_failed no_code",
    );
  });

  it("a comparison the database refused is named before a refused key, as it was before", async () => {
    expect(
      runFailure([
        {
          part: "worker",
          error: "provider_credentials_refused operation 401",
        },
        {
          part: "reconciliation",
          error: "comparison_refused 22023 comparison_page_malformed",
        },
      ]),
    ).toBe("comparison_refused 22023 comparison_page_malformed");
  });
});

describe("AL-2671 FR-149: a refused or missing key is named on every path, and the rest of the run is done", () => {
  const missing = "provider_credentials_refused no_usable_key";
  const done = (data: Json): Reply => ({ data, error: null });
  const { promise: noAnswer } = Promise.withResolvers<never>();

  const unanswered =
    (fn: string, rpc: MoneyScheduleRpc): MoneyScheduleRpc =>
    async (name, args) =>
      await (name === fn ? noAnswer : rpc(name, args));

  const monthlyOperation = (id = MONTHLY) => ({
    kind: "recurring_op",
    id,
    tenant_id: TENANT,
    detail: null,
  });

  const invoiceEvent = (type = "invoice.paid") => ({
    kind: "invoice_event",
    id: EVENT,
    tenant_id: TENANT,
    detail: {
      event_type: type,
      provider_account_id: "acct_fr149",
      invoice_id: "in_fr149",
      has_subscription: true,
    },
  });

  const accountEvent = {
    kind: "account_event",
    id: EVENT,
    tenant_id: TENANT,
    detail: "v2.core.account.updated|acct_fr149",
  };

  const paymentEvent = {
    kind: "payment_event",
    id: EVENT,
    tenant_id: TENANT,
    detail: "payment_intent.succeeded",
  };

  const eventClaim = done({
    claimed: true,
    attempt: 1,
    provider_read_account: "acct_fr149",
  });

  const monthlyClaim = (kind: string, request: JsonObject) => (args: Args) =>
    done({
      outcome: "claimed",
      op_id: "p_op" in args ? args.p_op : null,
      tenant_id: TENANT,
      attempt: 1,
      lease_at: new Date(Date.now() + 120_000).toISOString(),
      send_deadline: new Date(Date.now() + 3_600_000).toISOString(),
      provider_account_id: "acct_fr149",
      livemode: false,
      request_kind: kind,
      idem_key: "rec:fr149",
      request,
      req_digest: "digest",
      recurring_product_id: null,
    });

  const monthlyDue = (due: JsonObject[], legacy: JsonObject[] = []) =>
    ({
      recurring_due_work: done(due),
      claim_recurring_op: monthlyClaim("cancel_subscription", {
        sub_id: "sub_fr149",
      }),
      record_recurring_op_result: done({ outcome: "retry_wait" }),
      claim_provider_event: eventClaim,
      money_due_work: done(legacy),
    }) satisfies Parameters<typeof database>[1];

  const stripeRefusal = (
    failure: () => InstanceType<typeof errors.StripeError>,
  ) => {
    const { statusCode, message, code, rawType } = failure();

    return () =>
      Response.json(
        { error: { type: rawType, message, code } },
        { status: statusCode },
      );
  };

  function stripeAnswers(...replies: (() => Response)[]) {
    let sent = 0;

    const transport = vi.fn<typeof fetch>(async () => {
      const reply = replies[Math.min(sent, replies.length - 1)];
      sent += 1;

      if (!reply) {
        throw new Error("No Stripe answer is scripted");
      }

      return reply();
    });

    vi.stubGlobal("fetch", transport);

    return transport;
  }

  const monthlyKey = {
    recurringAdapter: () =>
      createStripeRecurringAdapter({ secretKey: "sk_test_fr149" }),
  };

  const names = (calls: { fn: string }[]) => calls.map(({ fn }) => fn);

  const argsOf = (calls: { fn: string; args: Args }[], name: string) =>
    calls.flatMap(({ fn, args }) => (fn === name ? [args] : []));

  const giftAdapter = (
    ...replies: Parameters<
      ReturnType<typeof createStripeProviderFake>["script"]
    >
  ) => {
    const provider = createStripeProviderFake({ wait: async () => {} });
    provider.script(...replies);

    return {
      paymentAdapter: () =>
        createStripePaymentAdapter({
          secretKey: "sk_test_provider_fake",
          transport: provider.transport,
        }),
    };
  };

  const giftRefusal = (
    failure: () => InstanceType<typeof errors.StripeError>,
  ) => {
    const { statusCode, message, code, rawType } = failure();

    return answer({
      status: statusCode ?? 0,
      body: { error: { type: rawType, message, code } },
    });
  };

  it("a: a missing key is named when only monthly requests are due, and no request is claimed", async () => {
    const { rpc, calls } = database(
      [],
      monthlyDue([monthlyOperation(), monthlyOperation(SECOND_MONTHLY)]),
    );

    const result = await schedule(rpc, {
      ...missingKey,
      recurringAdapter: noKey,
    });

    expect(names(calls)).not.toContain("claim_recurring_op");
    expect(part(result, "worker")).toMatchObject({ handled: 0, failures: 2 });
    await expect(ended(result)).resolves.toBe(missing);
  });

  it("a: a missing key leaves an invoice that has to be read unclaimed and names itself, and the stored events are still applied", async () => {
    const { rpc, calls } = database(
      [],
      monthlyDue([
        invoiceEvent(),
        { kind: "subscription_event", id: SECOND_EVENT, tenant_id: TENANT },
      ]),
    );

    const result = await schedule(rpc, {
      ...missingKey,
      recurringAdapter: noKey,
    });

    expect(argsOf(calls, "claim_provider_event")).toEqual([
      { p_event_id: SECOND_EVENT, p_lease_seconds: 30 },
    ]);
    expect(names(calls)).toContain("apply_subscription_state");
    expect(names(calls)).not.toContain("record_provider_event_failure");
    expect(part(result, "events")).toMatchObject({ handled: 1, failures: 1 });
    await expect(ended(result)).resolves.toBe(missing);
  });

  it("b: a monthly request the provider refuses for our key keeps its unknown result, fails the run by name, and the next request is still sent", async () => {
    const { rpc, calls } = database([], {
      ...monthlyDue([monthlyOperation(), monthlyOperation(SECOND_MONTHLY)]),
      record_recurring_op_result: (args) =>
        done({
          outcome:
            "p_op" in args && args.p_op === SECOND_MONTHLY
              ? "linked"
              : "retry_wait",
        }),
    });

    const transport = stripeAnswers(stripeRefusal(revokedKey), () =>
      Response.json({
        id: "sub_fr149",
        object: "subscription",
        status: "canceled",
        livemode: false,
      }),
    );

    const result = await schedule(rpc, monthlyKey);

    expect(transport).toHaveBeenCalledTimes(2);
    expect(argsOf(calls, "record_recurring_op_result")).toEqual([
      {
        p_op: MONTHLY,
        p_attempt: 1,
        p_res: { result: "unknown", errorCode: "stripe_authentication" },
      },
      {
        p_op: SECOND_MONTHLY,
        p_attempt: 1,
        p_res: {
          result: "succeeded",
          providerObjectId: "sub_fr149",
          status: "canceled",
        },
      },
    ]);
    expect(part(result, "worker")).toMatchObject({
      handled: 1,
      failures: 1,
      deferred: 0,
    });
    await expect(ended(result)).resolves.toBe(
      "provider_credentials_refused recurring_operation 401",
    );
  });

  it.each([
    ["is refused", false, { failures: 1, unfinished: 0 }],
    ["is never answered", true, { failures: 0, unfinished: 1 }],
  ])(
    "b: the refused key is still named when the report of the monthly request %s",
    async (_label, lost, counts) => {
      stripeAnswers(stripeRefusal(revokedKey));

      const { rpc } = database([], {
        ...monthlyDue([monthlyOperation()]),
        record_recurring_op_result: {
          data: null,
          error: { code: "57014", message: "canceled" },
        },
      });

      const result = await schedule(
        lost ? unanswered("record_recurring_op_result", rpc) : rpc,
        { ...monthlyKey, databaseDeadlineMs: 50 },
      );

      expect(part(result, "worker")).toMatchObject(counts);
      await expect(ended(result)).resolves.toBe(
        "provider_credentials_refused recurring_operation 401",
      );
    },
  );

  it.each([
    ["500", providerDown],
    ["403", lostAccess],
  ])(
    "b guard: a monthly request answered with a %s waits for its next attempt and the run completes, as before",
    async (_status, failure) => {
      stripeAnswers(stripeRefusal(failure));
      const { rpc, calls } = database([], monthlyDue([monthlyOperation()]));
      const result = await schedule(rpc, monthlyKey);

      expect(argsOf(calls, "record_recurring_op_result")).toEqual([
        {
          p_op: MONTHLY,
          p_attempt: 1,
          p_res: { result: "unknown", errorCode: "stripe_unconfirmed" },
        },
      ]);
      expect(part(result, "worker")).toMatchObject({
        failures: 0,
        deferred: 1,
      });
      await expect(ended(result)).resolves.toBe("COMPLETED");
    },
  );

  it("b: a key refused while a failed renewal's automatic retries are switched off is named, and the invoice stays applied", async () => {
    stripeAnswers(stripeRefusal(revokedKey));

    const { rpc, calls } = database([], {
      ...monthlyDue([invoiceEvent("invoice.payment_failed")]),
      apply_invoice: done({ outcome: "applied", disable_op_id: MONTHLY }),
      claim_recurring_op: monthlyClaim("disable_invoice_auto_advance", {
        invoice_id: "in_fr149",
      }),
    });

    const result = await schedule(rpc, monthlyKey);

    expect(argsOf(calls, "record_recurring_op_result")).toHaveLength(1);
    expect(part(result, "events")).toMatchObject({ handled: 1, failures: 0 });
    expect(part(result, "events")?.error).toBeUndefined();
    expect(part(result, "worker")).toMatchObject({
      status: "done",
      failures: 1,
      error: "provider_credentials_refused recurring_operation 401",
    });
    await expect(ended(result)).resolves.toBe(
      "provider_credentials_refused recurring_operation 401",
    );
  });

  const refundRead = {
    claim_provider_operation: done({
      outcome: "refund_read",
      operation_id: OPERATION,
      attempt: 2,
      provider_account: "acct_1ProviderFake0001",
      payment_intent: "pi_fr149",
      livemode: false,
    }),
  };

  const refundDue = {
    ...operation,
    kind: "refund_operation",
    detail: "refund",
  };

  const unread = [
    {
      p_operation_id: OPERATION,
      p_attempt: 2,
      p_result: {
        result: "refund_read",
        account: "acct_1ProviderFake0001",
        payment_intent: "pi_fr149",
        complete: false,
      },
    },
  ];

  it.each([
    ["401", revokedKey],
    ["403", forbiddenKey],
  ])(
    "c: a %s on the read that looks for a refund already made fails the run by name, and the refund is recorded as not read",
    async (status, failure) => {
      const { rpc, calls } = database([refundDue], refundRead);
      const result = await schedule(rpc, giftAdapter(giftRefusal(failure)));

      expect(argsOf(calls, "record_provider_operation_result")).toEqual(unread);
      expect(part(result, "worker")).toMatchObject({ handled: 0, failures: 1 });
      await expect(ended(result)).resolves.toBe(
        `provider_credentials_refused refund_read ${status}`,
      );
    },
  );

  it.each([
    ["an account that took its access back", () => giftRefusal(lostAccess)],
    ["a server error", () => serverError()],
  ])(
    "c guard: %s on that read is recorded as not read and the run completes, as before",
    async (_label, reply) => {
      const { rpc, calls } = database([refundDue], refundRead);
      const result = await schedule(rpc, giftAdapter(reply()));

      expect(argsOf(calls, "record_provider_operation_result")).toEqual(unread);
      expect(part(result, "worker")).toMatchObject({ handled: 1, failures: 0 });
      await expect(ended(result)).resolves.toBe("COMPLETED");
    },
  );

  it("c: the refused key is still named when the report of that read is never answered", async () => {
    const { rpc } = database([refundDue], refundRead);

    const result = await schedule(
      unanswered("record_provider_operation_result", rpc),
      { ...giftAdapter(giftRefusal(revokedKey)), databaseDeadlineMs: 50 },
    );

    expect(part(result, "worker")).toMatchObject({
      failures: 0,
      unfinished: 1,
    });
    await expect(ended(result)).resolves.toBe(
      "provider_credentials_refused refund_read 401",
    );
  });

  it("a gift request refused for our key is still named when its report is never answered", async () => {
    const { rpc } = database([operation]);

    const result = await schedule(
      unanswered("record_provider_operation_result", rpc),
      { ...giftAdapter(giftRefusal(revokedKey)), databaseDeadlineMs: 50 },
    );

    expect(part(result, "worker")).toMatchObject({
      failures: 0,
      unfinished: 1,
    });
    await expect(ended(result)).resolves.toBe(
      "provider_credentials_refused operation 401",
    );
  });

  it("d: a refused account read is still named when the command that records it is never answered", async () => {
    const { rpc } = database(accounts(1));

    const result = await schedule(
      unanswered("reconcile_payment_account", rpc),
      {
        accountReader: refusing(revokedKey()),
        databaseDeadlineMs: 50,
      },
    );

    expect(part(result, "reconciliation")).toMatchObject({
      failures: 0,
      unfinished: 1,
    });
    await expect(ended(result)).resolves.toBe(
      "provider_credentials_refused account_read 401",
    );
  });

  it("d: a refused account read is still named when the time of the run ends before it is recorded", async () => {
    let now = 0;
    const { rpc, snapshots } = database(accounts(1));

    const result = await schedule(rpc, {
      clock: () => now,
      accountReader: reading(async () => {
        now = 44_000;
        throw revokedKey();
      }),
    });

    expect(snapshots()).toEqual([]);
    expect(part(result, "reconciliation")).toMatchObject({ deferred: 1 });
    await expect(ended(result)).resolves.toBe(
      "provider_credentials_refused account_read 401",
    );
  });

  it("d guard: an account that did not answer and could not be recorded is left for the next tick, and the run completes", async () => {
    const { rpc } = database(accounts(1));

    const result = await schedule(
      unanswered("reconcile_payment_account", rpc),
      {
        accountReader: refusing(timedOut()),
        databaseDeadlineMs: 50,
      },
    );

    expect(part(result, "reconciliation")).toMatchObject({
      failures: 0,
      unfinished: 1,
    });
    await expect(ended(result)).resolves.toBe("COMPLETED");
  });

  it("a refund listing refused for our key is still named when the account turns out to be disconnected", async () => {
    const { rpc } = database(accounts(1), {
      compare_provider_reversals: done({
        outcome: "position",
        kind: "refund",
        cursor: "re_fr149",
        created_gte: 1_880_000_000,
      }),
      compare_provider_payments: done({ outcome: "no_binding" }),
    });

    const result = await schedule(rpc, {
      paymentReader: () => ({
        list: async () => ({ payments: [], hasMore: false }),
        listRefunds: async () => {
          throw forbiddenKey();
        },
      }),
    });

    await expect(ended(result)).resolves.toBe(
      "provider_credentials_refused refund_list 403",
    );
  });

  it.each([
    ["401", revokedKey],
    ["403", forbiddenKey],
  ])(
    "a %s on the read of a paid invoice fails the run by name, and the event keeps its own retry",
    async (status, failure) => {
      stripeAnswers(stripeRefusal(failure));
      const { rpc, calls } = database([], monthlyDue([invoiceEvent()]));
      const result = await schedule(rpc, monthlyKey);

      expect(names(calls)).not.toContain("apply_invoice");
      expect(argsOf(calls, "record_provider_event_failure")).toMatchObject([
        {
          p_event_id: EVENT,
          p_error_code: "invoice_fetch_failed",
          p_error_message: "invoice_fetch_failed",
          p_retryable: true,
        },
      ]);
      expect(part(result, "events")).toMatchObject({ handled: 0, failures: 1 });
      await expect(ended(result)).resolves.toBe(
        `provider_credentials_refused invoice_read ${status}`,
      );
    },
  );

  it.each([
    ["401", revokedKey, "provider_credentials_refused invoice_read 401"],
    ["403", forbiddenKey, "provider_credentials_refused invoice_read 403"],
    ["403 of an account that took its access back", lostAccess, "COMPLETED"],
  ])(
    "a %s on a later page of a paid invoice's lines ends the run as it does on the invoice",
    async (_answer, failure, ending) => {
      stripeAnswers(
        () =>
          Response.json({
            id: "in_fr149",
            object: "invoice",
            livemode: false,
            payments: { object: "list", data: [], has_more: false },
            lines: {
              object: "list",
              data: [{ id: "il_fr149", object: "line_item" }],
              has_more: true,
            },
          }),
        stripeRefusal(failure),
      );

      const { rpc } = database([], monthlyDue([invoiceEvent()]));

      await expect(ended(await schedule(rpc, monthlyKey))).resolves.toBe(
        ending,
      );
    },
  );

  it.each([
    ["500", providerDown],
    ["403", lostAccess],
  ])(
    "guard: a paid invoice whose read is answered with a %s that is not about our key keeps its retry, and the run completes",
    async (_status, failure) => {
      stripeAnswers(stripeRefusal(failure));
      const { rpc, calls } = database([], monthlyDue([invoiceEvent()]));
      const result = await schedule(rpc, monthlyKey);

      expect(argsOf(calls, "record_provider_event_failure")).toHaveLength(1);
      await expect(ended(result)).resolves.toBe("COMPLETED");
    },
  );

  it.each([
    ["401", revokedKey, "provider_credentials_refused account_read 401"],
    ["403", forbiddenKey, "provider_credentials_refused account_read 403"],
    ["500", providerDown, "COMPLETED"],
    ["lost access", lostAccess, "COMPLETED"],
  ])(
    "an account event whose account read is answered with a %s keeps its own retry, stores no provider text, and ends the run as expected",
    async (_label, failure, outcome) => {
      const { rpc, calls } = database([accountEvent], {
        claim_provider_event: eventClaim,
      });

      const result = await schedule(rpc, {
        accountReader: refusing(failure()),
      });

      const [recorded] = argsOf(calls, "record_provider_event_failure");

      expect(recorded).toMatchObject({
        p_event_id: EVENT,
        p_error_code: "account_fetch_failed",
        p_retryable: true,
      });
      expect(JSON.stringify(recorded)).not.toMatch(
        new RegExp(`${KEY_TAIL}|sk_|rk_|Stripe|Sorry`),
      );
      expect(part(result, "events")).toMatchObject({ handled: 0, failures: 1 });
      await expect(ended(result)).resolves.toBe(outcome);
    },
  );

  it("an account read whose answer never ends is given up after ten seconds in all, inside the event's 30-second lease, and the event keeps its retry (AL-2671 FR-160)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });

    const { promise: endless } = Promise.withResolvers<never>();

    const send = vi
      .spyOn(
        Object.getPrototypeOf(Stripe.createNodeHttpClient()),
        "makeRequest",
      )
      .mockResolvedValue({
        getStatusCode: () => 200,
        getHeaders: () => ({}),
        getRawResponse: () => ({}),
        toStream: () => null,
        toJSON: () => endless,
      });

    const { rpc, calls } = database([accountEvent], {
      claim_provider_event: eventClaim,
    });

    let settled = false;

    const run = schedule(rpc, {
      accountReader: () => accountReaderFor("sk_test_fr160"),
    }).finally(() => {
      settled = true;
    });

    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledOnce();
    });
    await vi.advanceTimersByTimeAsync(9000);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => {
      expect(settled).toBe(true);
    });
    const result = await run;

    expect(argsOf(calls, "claim_provider_event")).toMatchObject([
      { p_lease_seconds: 30 },
    ]);
    expect(argsOf(calls, "record_provider_event_failure")).toMatchObject([
      {
        p_event_id: EVENT,
        p_error_code: "account_fetch_failed",
        p_error_message: "account_read_failed no_answer",
        p_retryable: true,
      },
    ]);
    await expect(ended(result)).resolves.toBe("COMPLETED");
  });

  it.each(["payment", "refund", "dispute"] as const)(
    "a %s listing whose answer never ends is given up at the read's own deadline, and the next account is still compared",
    async (kind) => {
      const { rpc } = database(accounts(2), {
        compare_provider_reversals: (args) => {
          const { p_page: page } = reversalPage.parse(args);

          return done({
            ...page,
            outcome: page.complete === undefined ? "position" : "compared",
            cursor: null,
            created_gte: null,
          });
        },
        compare_provider_payments: done({
          outcome: "compared",
          complete: true,
          payments_cursor: null,
        }),
      });

      const listed: string[] = [];

      const listPage = async <T>(
        listing: typeof kind,
        account: string,
        page: T,
      ): Promise<T> => {
        listed.push(`${listing} ${account}`);

        return listing === kind && account === "acct_fr117n0"
          ? await Promise.withResolvers<never>().promise
          : page;
      };

      const result = await schedule(rpc, {
        readerDeadlineMs: 20,
        paymentReader: () => ({
          list: async (account) =>
            await listPage("payment", account, {
              payments: [],
              hasMore: false,
            }),
          listRefunds: async (account) =>
            await listPage("refund", account, { items: [], hasMore: false }),
          listDisputes: async (account) =>
            await listPage("dispute", account, { items: [], hasMore: false }),
        }),
      });

      expect(part(result, "reconciliation")).toMatchObject({
        handled: 1,
        failures: 1,
        error: `${kind}_list_failed no_answer`,
      });
      expect(listed.filter((read) => read.endsWith("acct_fr117n1"))).toEqual([
        "payment acct_fr117n1",
        "refund acct_fr117n1",
        "dispute acct_fr117n1",
      ]);
    },
  );

  it("a missing key is named when only an account event is due, and the event is not claimed", async () => {
    const { rpc, calls } = database([accountEvent]);
    const result = await schedule(rpc, missingKey);

    expect(names(calls)).not.toContain("claim_provider_event");
    await expect(ended(result)).resolves.toBe(missing);
  });

  it("an invoice event that needs no read of the provider is applied without a key, and the run completes", async () => {
    const { rpc, calls } = database(
      [],
      monthlyDue([invoiceEvent("invoice.payment_failed")]),
    );

    const result = await schedule(rpc, {
      ...missingKey,
      recurringAdapter: noKey,
    });

    expect(argsOf(calls, "claim_provider_event")).toHaveLength(1);
    expect(argsOf(calls, "apply_invoice")).toMatchObject([
      { p_event: EVENT, p_attempt: 1, p_payments: null },
    ]);
    expect(argsOf(calls, "record_provider_event_failure")).toEqual([]);
    expect(part(result, "events")).toMatchObject({ handled: 1, failures: 0 });
    await expect(ended(result)).resolves.toBe("COMPLETED");
  });

  it("a missing key is named only on the parts that need it", async () => {
    const { rpc } = database([
      operation,
      { kind: "unpaid", id: INTAKE, tenant_id: TENANT },
      paymentEvent,
      ...accounts(1),
    ]);

    const result = await schedule(rpc, missingKey);

    expect(result.parts.map(({ part: name, error }) => [name, error])).toEqual([
      ["worker", missing],
      ["sweep", undefined],
      ["events", undefined],
      ["posting", undefined],
      ["reconciliation", missing],
    ]);
  });

  const cancelQueued = {
    claim_provider_event: eventClaim,
    apply_payment_outcome: done({
      outcome: "applied",
      cancel_operation_id: OPERATION,
    }),
    claim_provider_operation: done({
      ...claimed,
      request_kind: "cancel_payment",
      idempotency_key: `gift:${INTAKE}:cancel_payment`,
      request: {
        payment_intent: "pi_fr149",
        cancellation_reason: "abandoned",
      },
    }),
  };

  it.each([
    [
      "the provider refuses our key",
      () => giftAdapter(giftRefusal(revokedKey)),
      "provider_credentials_refused operation 401",
    ],
    ["no key is set", () => ({ paymentAdapter: noKey }), missing],
  ])(
    "a cancel sent right after its payment event is named when %s, and the event stays applied",
    async (_label, adapter, reason) => {
      const { rpc } = database([paymentEvent], cancelQueued);
      const result = await schedule(rpc, adapter());

      expect(part(result, "events")).toMatchObject({ handled: 1, failures: 0 });
      await expect(ended(result)).resolves.toBe(reason);
    },
  );

  it("a refused monthly request is named although a gift request of the same run failed for another reason", async () => {
    stripeAnswers(stripeRefusal(revokedKey));

    const { rpc } = database([], {
      ...monthlyDue([monthlyOperation()], [operation]),
    });

    const result = await schedule(
      unanswered("record_provider_operation_result", rpc),
      {
        ...giftAdapter(serverError()),
        ...monthlyKey,
        databaseDeadlineMs: 50,
      },
    );

    expect(part(result, "worker")).toMatchObject({
      failures: 1,
      unfinished: 1,
    });
    await expect(ended(result)).resolves.toBe(
      "provider_credentials_refused recurring_operation 401",
    );
  });

  it("a refused gift request is named although a monthly request of the same run failed for another reason", async () => {
    stripeAnswers(stripeRefusal(providerDown));

    const { rpc } = database([], {
      ...monthlyDue([monthlyOperation()], [operation]),
    });

    const result = await schedule(
      unanswered("record_recurring_op_result", rpc),
      {
        ...giftAdapter(giftRefusal(revokedKey)),
        ...monthlyKey,
        databaseDeadlineMs: 50,
      },
    );

    expect(part(result, "worker")).toMatchObject({
      failures: 1,
      unfinished: 1,
    });
    await expect(ended(result)).resolves.toBe(
      "provider_credentials_refused operation 401",
    );
  });

  it("a refused monthly request is named although the other due work could not be read", async () => {
    stripeAnswers(stripeRefusal(revokedKey));

    const { rpc } = database([], {
      ...monthlyDue([monthlyOperation()]),
      money_due_work: {
        data: null,
        error: { code: "57014", message: "canceled" },
      },
    });

    const result = await schedule(rpc, monthlyKey);

    expect(part(result, "worker")).toMatchObject({ status: "failed" });
    await expect(ended(result)).resolves.toBe(
      "provider_credentials_refused recurring_operation 401",
    );
  });

  it("a comparison the database refused is still named before a refused monthly request", async () => {
    stripeAnswers(stripeRefusal(revokedKey));

    const { rpc } = database([], {
      ...monthlyDue([monthlyOperation()], accounts(1)),
      compare_provider_payments: {
        data: null,
        error: { code: "22023", message: "comparison_page_malformed" },
      },
    });

    const result = await schedule(rpc, {
      ...monthlyKey,
      paymentReader: () => ({
        list: async () => ({ payments: [], hasMore: false }),
      }),
    });

    await expect(ended(result)).resolves.toBe(
      "comparison_refused 22023 comparison_page_malformed",
    );
  });

  const gifts = (count: number) =>
    Array.from({ length: count }, (_, n) => ({
      kind: "auto_post",
      id: `7a7a7a7a-7a7a-4a7a-8a7a-${String(n).padStart(12, "0")}`,
      tenant_id: TENANT,
      detail: null,
    }));

  const failedRead = (code: string): Reply => ({
    data: null,
    error: { code, message: `canceling statement ${KEY_TAIL}` },
  });

  it.each([
    ["57014", failedRead("57014"), "auto_post_due_work_failed 57014"],
    ["no code", failedRead(""), "auto_post_due_work_failed no_code"],
    [
      "an answer that is no queue",
      done([{ id: 1 }]),
      "auto_post_due_work_failed malformed",
    ],
  ])(
    "e: the next page of the posting queue answered with %s fails the run with a code, after the first page was posted and the other parts ran",
    async (_label, reply, reason) => {
      const { rpc, snapshots } = database([...gifts(25), ...accounts(1)], {
        auto_post_staged_gift: done({ outcome: "posted" }),
        auto_post_due_work: reply,
      });

      const result = await schedule(rpc);

      expect(part(result, "posting")).toMatchObject({
        status: "failed",
        handled: 25,
        due: null,
        error: reason,
      });
      expect(snapshots()).toHaveLength(1);
      await expect(ended(result)).resolves.toBe(
        `part_failed posting ${reason}`,
      );
    },
  );

  it("e: the next page of the posting queue that is never answered fails the run", async () => {
    const { rpc } = database(gifts(25), {
      auto_post_staged_gift: done({ outcome: "posted" }),
    });

    const result = await schedule(unanswered("auto_post_due_work", rpc), {
      databaseDeadlineMs: 50,
    });

    await expect(ended(result)).resolves.toBe(
      "part_failed posting deadline_passed auto_post_due_work",
    );
  });

  it("e guard: a count of the queue that could not be read once every page was tried stays in the part, as a code, and the run completes", async () => {
    const { rpc } = database(gifts(1), {
      auto_post_staged_gift: done({ outcome: "waiting" }),
      auto_post_due_work: failedRead("57014"),
    });

    const result = await schedule(rpc);

    expect(part(result, "posting")).toMatchObject({
      status: "done",
      deferred: 1,
      due: null,
      error: "auto_post_due_work_failed 57014",
    });
    await expect(ended(result)).resolves.toBe("COMPLETED");
  });
});

describe("AL-2671 FR-117: what stays quiet", () => {
  it.each([
    ["500", providerDown],
    ["timeout", timedOut],
  ])(
    "one account answered with a %s is counted and named, and the run completes",
    async (_label, failure) => {
      const { rpc, snapshots } = database(accounts(1));

      const result = await schedule(rpc, {
        accountReader: refusing(failure()),
      });

      expect(snapshots()).toHaveLength(1);
      expect(part(result, "reconciliation")).toMatchObject({
        handled: 0,
        failures: 1,
      });
      await expect(ended(result)).resolves.toBe("COMPLETED");
    },
  );

  it("several accounts failing beside one that was compared completes", async () => {
    const { rpc } = database(accounts(3));

    const result = await schedule(rpc, {
      accountReader: reading(async (id) => {
        if (id !== "acct_fr117n2") {
          throw providerDown();
        }

        return { id, livemode: false };
      }),
    });

    expect(part(result, "reconciliation")).toMatchObject({
      handled: 1,
      failures: 2,
    });
    await expect(ended(result)).resolves.toBe("COMPLETED");
  });

  it("an account that took its access back is handled as access lost, never as a refused key", async () => {
    const { rpc, snapshots } = database(accounts(2));

    const result = await schedule(rpc, {
      accountReader: refusing(lostAccess()),
    });

    expect(snapshots().map(({ p_snapshot }) => p_snapshot)).toEqual([
      { id: "acct_fr117n0", livemode: false, access_lost: true },
      { id: "acct_fr117n1", livemode: false, access_lost: true },
    ]);
    expect(part(result, "reconciliation")).toMatchObject({
      handled: 2,
      failures: 0,
    });
    await expect(ended(result)).resolves.toBe("COMPLETED");
  });

  it("a posting queue that could not be read at its end keeps its error in the part and completes", async () => {
    await expect(
      moneyScheduleHandler({ step: {} }, async () => ({
        parts: [
          {
            part: "posting",
            status: "done",
            handled: 0,
            failures: 0,
            error: "auto_post_due_work_failed canceled",
          },
        ],
      })),
    ).resolves.toBeDefined();
  });

  it("work left for the next tick is not a failure", () => {
    expect(
      runFailure([
        {
          part: "reconciliation",
          status: "done",
          handled: 0,
          failures: 0,
          deferred: 6,
          unfinished: 1,
          error: "deadline_passed reconcile_payment_account",
        },
      ]),
    ).toBeNull();
  });
});

describe("AL-2671 FR-117: a key that may read accounts but not their payments", () => {
  const empty = async () => ({ payments: [], hasMore: false });

  const refusal = (failure: () => Error) => async (): Promise<never> => {
    throw failure();
  };

  const compared = {
    compare_provider_reversals: {
      data: {
        outcome: "position",
        kind: "refund",
        cursor: "re_fr117",
        created_gte: 1_880_000_000,
      },
      error: null,
    },
    compare_provider_payments: {
      data: { outcome: "compared", complete: true, payments_cursor: null },
      error: null,
    },
  } satisfies Record<string, Reply>;

  it.each([
    ["401", revokedKey],
    ["403", forbiddenKey],
  ])(
    "a %s on the payment listing of the only account due fails the run",
    async (status, failure) => {
      const { rpc } = database(accounts(1));

      const result = await schedule(rpc, {
        paymentReader: () => ({ list: refusal(failure) }),
      });

      expect(part(result, "reconciliation")).toMatchObject({
        handled: 0,
        failures: 1,
      });
      await expect(ended(result)).resolves.toBe(
        `provider_credentials_refused payment_list ${status}`,
      );
    },
  );

  it("a 403 on the refund listing alone fails the run, after the payments were compared", async () => {
    const { rpc, calls } = database(accounts(1), compared);

    const result = await schedule(rpc, {
      paymentReader: () => ({
        list: empty,
        listRefunds: refusal(forbiddenKey),
      }),
    });

    expect(calls.map(({ fn }) => fn)).toContain("compare_provider_payments");
    await expect(ended(result)).resolves.toBe(
      "provider_credentials_refused refund_list 403",
    );
  });

  it("guard: a 500 on the payment listing of the only account due stays in the counts", async () => {
    const { rpc } = database(accounts(1));

    const result = await schedule(rpc, {
      paymentReader: () => ({ list: refusal(providerDown) }),
    });

    expect(part(result, "reconciliation")).toMatchObject({
      failures: 1,
      error: "payment_list_failed 500",
    });
    await expect(ended(result)).resolves.toBe("COMPLETED");
  });

  it("guard: an account that took its access back before its payments were listed is not a refused key", async () => {
    const { rpc, snapshots } = database(accounts(1));

    const result = await schedule(rpc, {
      paymentReader: () => ({ list: refusal(lostAccess) }),
    });

    expect(snapshots().at(-1)?.p_snapshot).toEqual({
      id: "acct_fr117n0",
      livemode: false,
      access_lost: true,
    });
    await expect(ended(result)).resolves.not.toContain("credentials");
  });

  it.each([1, 2])(
    "a missing key is named when only ended accounts are due, %i of them",
    async (count) => {
      const { rpc } = database(endedDue(count), endedRead);

      const result = await schedule(rpc, {
        ...missingKey,
        paymentReader: noKey,
      });

      expect(part(result, "reconciliation")).toMatchObject({
        handled: 0,
        failures: count,
      });
      await expect(ended(result)).resolves.toBe(
        "provider_credentials_refused no_usable_key",
      );
    },
  );

  it("a refused key stays named when a later account fails for another reason", async () => {
    const { rpc } = database(accounts(2));

    const result = await schedule(rpc, {
      paymentReader: () => ({
        list: async (account) =>
          await refusal(
            account === "acct_fr117n0" ? forbiddenKey : providerDown,
          )(),
      }),
    });

    expect(part(result, "reconciliation")).toMatchObject({ failures: 2 });
    await expect(ended(result)).resolves.toBe(
      "provider_credentials_refused payment_list 403",
    );
  });

  it("a comparison the database refused is named before the same account's refused refund listing", async () => {
    const { rpc } = database(accounts(1), {
      ...compared,
      compare_provider_payments: {
        data: null,
        error: { code: "22023", message: "comparison_page_malformed" },
      },
    });

    const result = await schedule(rpc, {
      paymentReader: () => ({
        list: empty,
        listRefunds: refusal(forbiddenKey),
      }),
    });

    await expect(ended(result)).resolves.toBe(
      "comparison_refused 22023 comparison_page_malformed",
    );
  });

  it("a comparison the database refused on a later account is named before an earlier account's refused listing", async () => {
    const { rpc } = database(accounts(2), {
      ...compared,
      compare_provider_payments: {
        data: null,
        error: { code: "22023", message: "comparison_page_malformed" },
      },
    });

    const result = await schedule(rpc, {
      paymentReader: () => ({
        list: async (account) =>
          await (account === "acct_fr117n0" ? refusal(forbiddenKey) : empty)(),
      }),
    });

    await expect(ended(result)).resolves.toBe(
      "comparison_refused 22023 comparison_page_malformed",
    );
  });
});

describe("AL-2671 FR-117: a reason carries codes only", () => {
  const secret = new RegExp(`sk_|rk_|${KEY_TAIL}|provided|Stripe|connection`);

  const refusal = (failure: () => Error) => async (): Promise<never> => {
    throw failure();
  };

  const listing = (failure: () => Error) => (): PaymentReader => ({
    list: refusal(failure),
  });

  it.each([
    ["401", revokedKey],
    ["403", forbiddenKey],
    ["500", providerDown],
    ["timeout", timedOut],
  ])(
    "7: a %s on every account read reaches the reason, the parts and the log as a code",
    async (_label, failure) => {
      const { rpc } = database(accounts(8));
      const run = () => schedule(rpc, { accountReader: refusing(failure()) });

      const failedTick = await tick(EVEN_SLOT, run);
      const quietTick = await tick(EVEN_SLOT + HALF_HOUR, run);

      expect(failedTick.status).toBe("FAILED");
      expect(quietTick.status).toBe("COMPLETED");
      expect(JSON.stringify([failedTick, quietTick])).not.toMatch(secret);
      expect(logged).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(logged.mock.calls)).not.toMatch(secret);
    },
  );

  it.each([
    ["401", revokedKey, "provider_credentials_refused payment_list 401"],
    ["403", forbiddenKey, "provider_credentials_refused payment_list 403"],
    ["500", providerDown, "every_account_failed 8 payment_list_failed 500"],
    [
      "timeout",
      timedOut,
      "every_account_failed 8 payment_list_failed no_answer",
    ],
  ])(
    "7: a %s on every payment listing reaches the reason, the parts and the log as a code",
    async (_label, failure, reason) => {
      const { rpc } = database(accounts(8));

      const run = () => schedule(rpc, { paymentReader: listing(failure) });

      const failedTick = await tick(EVEN_SLOT, run);
      const quietTick = await tick(EVEN_SLOT + HALF_HOUR, run);

      expect(failedTick).toMatchObject({ status: "FAILED", reason });
      expect(quietTick).toMatchObject({
        status: "COMPLETED",
        output: { failed: reason },
      });
      expect(JSON.stringify([failedTick, quietTick])).not.toMatch(secret);
      expect(JSON.stringify(logged.mock.calls)).not.toMatch(secret);
    },
  );

  it("7: refund and dispute listings and an ended account's read are named by code in their part too", async () => {
    const paged = {
      compare_provider_reversals: {
        data: {
          outcome: "position",
          kind: "refund",
          cursor: "re_fr117",
          created_gte: 1_880_000_000,
        },
        error: null,
      },
      compare_provider_payments: {
        data: { outcome: "compared", complete: true, payments_cursor: null },
        error: null,
      },
    } satisfies Record<string, Reply>;

    const refunds = await schedule(database(accounts(1), paged).rpc, {
      paymentReader: () => ({
        list: async () => ({ payments: [], hasMore: false }),
        listRefunds: refusal(forbiddenKey),
      }),
    });

    expect(part(refunds, "reconciliation")).toMatchObject({
      error: "provider_credentials_refused refund_list 403",
    });

    const endedAccount = await schedule(database(endedDue(1), endedRead).rpc, {
      paymentReader: listing(revokedKey),
    });

    expect(part(endedAccount, "reconciliation")).toMatchObject({
      failures: 1,
      error: "provider_credentials_refused ended_payment_read 401",
    });
  });

  it("7: text that is no code of the schedule's never becomes a reason", () => {
    for (const error of [
      revokedKey().message,
      forbiddenKey().message,
      `sk_test_${KEY_TAIL}`,
      `rk_test_abc 401`,
      `account_read_failed ${revokedKey().message}`,
    ]) {
      const reasons = [
        runFailure([{ part: "worker", status: "failed", error }]),
        runFailure([
          {
            part: "reconciliation",
            status: "done",
            handled: 0,
            failures: 2,
            error,
          },
        ]),
      ];

      expect(reasons).toEqual([
        "part_failed worker unknown",
        "every_account_failed 2 unknown",
      ]);
    }
  });
});

describe("AL-2671 FR-117: a schedule that keeps failing is never paused (a function that fails 20 times in a row is)", () => {
  const refused = async () => ({
    parts: [
      {
        part: "reconciliation",
        status: "done",
        handled: 0,
        failures: 1,
        error: "comparison_refused 22023 comparison_page_malformed",
      },
    ],
  });

  const reason = "comparison_refused 22023 comparison_page_malformed";

  it("6: over 48 bad ticks, one a half hour, every other one is FAILED and the quiet ones carry the reason and the parts", async () => {
    const ticks = [];

    for (let n = 0; n < 48; n++) {
      ticks.push(await tick(EVEN_SLOT + n * HALF_HOUR, refused));
    }

    const statuses = ticks.map(({ status }) => status);

    expect(statuses.filter((status) => status === "FAILED")).toHaveLength(24);
    expect(longestFailedRow(statuses)).toBe(1);

    const quiet = {
      status: "COMPLETED",
      output: { ...(await refused()), failed: reason },
      reason: "",
    };

    expect(ticks).toEqual(
      ticks.map((_, n) =>
        n % 2 === 0 ? { status: "FAILED", output: null, reason } : quiet,
      ),
    );

    expect(logged).toHaveBeenCalledTimes(48);
  });

  it("6: ticks that start up to 25 minutes late still fail at most a few times in a row", async () => {
    const statuses = [];

    for (let n = 0; n < 480; n++) {
      const late = ((n * 7919) % 26) * 60 * 1000;
      const { status } = await tick(EVEN_SLOT + n * HALF_HOUR + late, refused);
      statuses.push(status);
    }

    expect(statuses).toContain("FAILED");
    expect(longestFailedRow(statuses)).toBeLessThan(PAUSED_AFTER / 2);
  });

  it("6: a run that stops before it has parts is quiet in the same slots, and says what kind of error stopped it without its text", async () => {
    const stopped = () =>
      Promise.reject(new TypeError(`fetch failed ${KEY_TAIL}`));

    const failedTick = await tick(EVEN_SLOT, stopped);
    const quietTick = await tick(EVEN_SLOT + HALF_HOUR, stopped);

    expect(failedTick).toMatchObject({
      status: "FAILED",
      reason: `fetch failed ${KEY_TAIL}`,
    });
    expect(quietTick).toEqual({
      status: "COMPLETED",
      output: { failed: "run_stopped TypeError" },
      reason: "",
    });
  });

  it("6: a good run is handed on untouched in either slot, and nothing is logged", async () => {
    const good = { parts: [] };

    for (const at of [EVEN_SLOT, EVEN_SLOT + HALF_HOUR]) {
      await expect(runScheduledTick(async () => good, at)).resolves.toBe(good);
    }

    expect(logged).not.toHaveBeenCalled();
  });

  it("6: the function Inngest runs goes by the tick's own time, so a backlog of ticks started in one half hour does not fail 20 times in a row", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    vi.stubEnv("SUPABASE_SECRET_KEY", "");

    const statuses = [];

    for (let n = 0; n < PAUSED_AFTER; n++) {
      const run = await new InngestTestEngine({
        function: moneySchedule,
        events: [
          {
            name: "inngest/scheduled.timer",
            data: { cron: "*/30 * * * *" },
            ts: EVEN_SLOT + n * HALF_HOUR,
          },
        ],
      }).execute();

      statuses.push(run.error === undefined ? "COMPLETED" : "FAILED");
    }

    expect(statuses.filter((status) => status === "FAILED")).toHaveLength(
      PAUSED_AFTER / 2,
    );
    expect(longestFailedRow(statuses)).toBe(1);
  });

  it("6: a tick whose own time is not given goes by the clock", async () => {
    vi.useFakeTimers({ now: EVEN_SLOT });

    try {
      await expect(
        runScheduledTick(() => moneyScheduleHandler({ step: {} }, refused)),
      ).rejects.toThrow(reason);

      vi.setSystemTime(EVEN_SLOT + HALF_HOUR);
      await expect(
        runScheduledTick(() => moneyScheduleHandler({ step: {} }, refused)),
      ).resolves.toMatchObject({ failed: reason });
    } finally {
      vi.useRealTimers();
    }
  });
});

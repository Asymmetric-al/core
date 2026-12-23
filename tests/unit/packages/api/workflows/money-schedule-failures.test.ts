import { InngestTestEngine } from "@inngest/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import { assertStripeTestModeKey } from "../../../../../packages/api/src/stripe/test-mode-key";
import {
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

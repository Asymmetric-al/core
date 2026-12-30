import type { JsonObject } from "@asym/database/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Stripe } from "../../../../../packages/api/node_modules/stripe/esm/stripe.esm.node";
import { SettlementEvidenceMalformedError } from "../../../../../packages/api/src/admin/accounting/settlement-malformed-error";
import { runSettlementSchedule } from "../../../../../packages/api/src/admin/accounting/settlement-schedule";
import type {
  SettlementReader,
  SettlementRpc,
} from "../../../../../packages/api/src/admin/accounting/settlement-schedule";
import {
  runSettlementTick,
  settlementReaderFor,
  settlementSchedule,
  settlementScheduleHandler,
} from "../../../../../packages/api/src/workflows/functions/settlement-schedule";

const TICKET = "99999999-9999-4999-8999-999999999999";

const idOf = (n: number) =>
  `${String(n).repeat(8)}-1111-4111-8111-111111111111`;

const readOf = (over: JsonObject = {}) => ({
  stage: "balance",
  created_gte: null,
  created_lt: 1_700_000_000,
  starting_after: null,
  ...over,
});

const reading = (account: string) => ({
  outcome: "read",
  ticket: TICKET,
  account,
  next: readOf(),
});

const emptyPage = { items: [], hasMore: false, requestId: "req_1" };

function reader(over: Partial<SettlementReader> = {}): SettlementReader {
  return {
    listBalance: vi.fn(async () => emptyPage),
    retrieveBalanceTransaction: vi.fn(async () => ({
      item: null,
      requestId: null,
    })),
    listPayouts: vi.fn(async () => emptyPage),
    retrievePayout: vi.fn(async () => ({ item: null, requestId: null })),
    listPayoutMembers: vi.fn(async () => emptyPage),
    ...over,
  };
}

type Answers = Record<
  string,
  (args: JsonObject) => {
    data: unknown;
    error: { code: string; message: string } | null;
  }
>;

function rpc(answers: Answers) {
  const calls: { fn: string; args: JsonObject }[] = [];

  const call: SettlementRpc = async (fn, args) => {
    const sent: JsonObject = { ...args };
    calls.push({ fn, args: sent });
    const answer = answers[fn];

    if (!answer) {
      throw new Error(`Unexpected call ${fn}`);
    }

    return answer(sent);
  };

  return { call, calls };
}

const ok = (data: unknown) => ({ data, error: null });

const due = (...numbers: number[]) =>
  ok(numbers.map((n) => ({ id: idOf(n), tenant_id: idOf(9) })));

const stripeRequest = vi.spyOn(Stripe.StripeResource.prototype, "_makeRequest");

afterEach(() => {
  stripeRequest.mockReset();
});

const refusal = (statusCode?: number, code?: string) =>
  Object.assign(new Error("Ann Donor secret"), { statusCode, code });

describe("the settlement schedule", () => {
  it("runs once an hour, once at a time, without retries", () => {
    expect(settlementSchedule.opts).toMatchObject({
      id: "settlement-schedule",
      triggers: [{ cron: "43 * * * *" }],
      retries: 0,
      concurrency: [{ limit: 1 }],
    });
  });

  it("calls neither the provider nor the database while the switch is off", async () => {
    const run = vi.fn<() => Promise<never>>();
    await expect(settlementScheduleHandler(false, run)).resolves.toStrictEqual({
      enabled: false,
    });
    expect(run).not.toHaveBeenCalled();
    await expect(settlementScheduleHandler()).resolves.toStrictEqual({
      enabled: false,
    });
  });

  it("reads a pass to its end and sends the facts with the bounds it was given", async () => {
    const provider = reader({
      retrievePayout: vi.fn(async (_account: string, id: string) =>
        id === "po_b"
          ? { item: null, requestId: "req_b" }
          : { item: { id }, requestId: "req_a" },
      ),
    });

    const later = [
      readOf({ stage: "payouts", created_gte: 5 }),
      { stage: "payout_reads", payouts: ["po_a", "po_b"] },
      null,
    ];

    const { call, calls } = rpc({
      settlement_due_work: () => due(1),
      start_settlement_read: () => ok(reading("acct_one")),
      record_settlement_page: () =>
        ok({ outcome: "kept", kept: 0, unread: null, next: later.shift() }),
    });

    const result = await runSettlementSchedule({
      rpc: call,
      reader: () => provider,
    });

    expect(result).toStrictEqual({
      enabled: true,
      accounts: [{ id: idOf(1), pages: 3, state: "complete" }],
      failed: [],
    });
    expect(
      calls
        .filter((c) => c.fn === "record_settlement_page")
        .map((c) => c.args.p_page),
    ).toStrictEqual([
      {
        account: "acct_one",
        request_id: "req_1",
        items: [],
        has_more: false,
        ...readOf(),
      },
      {
        account: "acct_one",
        request_id: "req_1",
        items: [],
        has_more: false,
        ...readOf({ stage: "payouts", created_gte: 5 }),
      },
      {
        account: "acct_one",
        stage: "payout_reads",
        request_ids: { po_a: "req_a" },
        items: [{ id: "po_a" }],
        missing: ["po_b"],
      },
    ]);
  });

  it("gives every account five pages before any gets more", async () => {
    const read: string[] = [];

    const left = new Map([
      ["acct_1", 7],
      ["acct_2", 2],
    ]);

    const { call } = rpc({
      settlement_due_work: () => due(1, 2),
      start_settlement_read: ({ p_account_id }) =>
        ok(reading(p_account_id === idOf(1) ? "acct_1" : "acct_2")),
      record_settlement_page: ({ p_account_id }) => {
        const account = p_account_id === idOf(1) ? "acct_1" : "acct_2";
        const pages = (left.get(account) ?? 0) - 1;
        left.set(account, pages);

        return ok({
          outcome: "kept",
          kept: 0,
          unread: null,
          next: pages > 0 ? readOf({ starting_after: `txn_${pages}` }) : null,
        });
      },
    });

    await runSettlementSchedule({
      rpc: call,
      reader: () =>
        reader({
          listBalance: async (account) => {
            read.push(account);

            return emptyPage;
          },
        }),
    });
    expect(read.map((account) => account.at(-1)).join("")).toBe("111112211");
  });

  it.each([
    ["access_lost", refusal(403, "account_invalid"), []],
    ["rate_limited", refusal(429), ["rate_limited"]],
    ["read_failed", refusal(500), ["read_failed"]],
    ["no_answer", refusal(), ["no_answer"]],
  ])(
    "records %s, goes on with the next account and keeps the provider's words out",
    async (failure, error, failed) => {
      const { call, calls } = rpc({
        settlement_due_work: () => due(1, 2),
        start_settlement_read: ({ p_account_id }) =>
          ok(reading(p_account_id === idOf(1) ? "acct_1" : "acct_2")),
        record_settlement_page: () =>
          ok({ outcome: "kept", kept: 0, unread: null, next: null }),
        record_settlement_failure: () => ok({ outcome: "recorded" }),
      });

      const result = await runSettlementSchedule({
        rpc: call,
        reader: () =>
          reader({
            listBalance: async (account) => {
              if (account === "acct_1") {
                throw error;
              }

              return emptyPage;
            },
          }),
      });

      expect(result).toStrictEqual({
        enabled: true,
        accounts: [
          { id: idOf(1), pages: 0, state: failure },
          { id: idOf(2), pages: 1, state: "complete" },
        ],
        failed,
      });
      expect(
        calls.find((c) => c.fn === "record_settlement_failure")?.args,
      ).toStrictEqual({
        p_account_id: idOf(1),
        p_ticket: TICKET,
        p_class: failure,
        p_object_id: null,
      });
      expect(JSON.stringify([result, calls])).not.toContain("Ann Donor");
    },
  );

  it("stops the run when the provider refuses the key, because it is the same for every account", async () => {
    const { call, calls } = rpc({
      settlement_due_work: () => due(1, 2),
      start_settlement_read: () => ok(reading("acct_1")),
      record_settlement_failure: () => ok({ outcome: "recorded" }),
    });

    const result = await runSettlementSchedule({
      rpc: call,
      reader: () =>
        reader({
          listBalance: async () => {
            throw refusal(401);
          },
        }),
    });

    expect(result.failed).toStrictEqual(["key_refused"]);
    expect(calls.filter((c) => c.fn === "start_settlement_read")).toHaveLength(
      1,
    );
  });

  it("stops the run for a refused key also when the database can't record it, and names both", async () => {
    const { call, calls } = rpc({
      settlement_due_work: () => due(1, 2),
      start_settlement_read: () => ok(reading("acct_1")),
      record_settlement_failure: () => ({
        data: null,
        error: { code: "57014", message: "timeout" },
      }),
    });

    const result = await runSettlementSchedule({
      rpc: call,
      reader: () =>
        reader({
          listBalance: async () => {
            throw refusal(401);
          },
        }),
    });

    expect(result.accounts).toStrictEqual([
      { id: idOf(1), pages: 0, state: "key_refused" },
    ]);
    expect(result.failed).toStrictEqual(["key_refused", "database_failed"]);
    expect(calls.filter((c) => c.fn === "start_settlement_read")).toHaveLength(
      1,
    );
  });

  const refusedFor = (...refused: number[]) => {
    const { call, calls } = rpc({
      settlement_due_work: () => due(1, 2, 3, 4),
      start_settlement_read: ({ p_account_id }) =>
        ok(
          reading(`acct_${[1, 2, 3, 4].find((n) => idOf(n) === p_account_id)}`),
        ),
      record_settlement_page: () =>
        ok({ outcome: "kept", kept: 0, unread: null, next: null }),
      record_settlement_failure: () => ok({ outcome: "recorded" }),
    });

    const run = async (code?: string) =>
      await runSettlementSchedule({
        rpc: call,
        reader: () =>
          reader({
            listBalance: async (account) => {
              if (refused.includes(Number(account.at(-1)))) {
                throw refusal(403, code);
              }

              return emptyPage;
            },
          }),
      });

    return { calls, run };
  };

  it("counts one 403 for its own account only and reads the others", async () => {
    const { calls, run } = refusedFor(1);
    const result = await run("more_permissions_required_for_application");
    expect(result.accounts.map((a) => a.state)).toStrictEqual([
      "access_refused",
      "complete",
      "complete",
      "complete",
    ]);
    expect(result.failed).toStrictEqual(["access_refused"]);
    expect(
      calls.find((c) => c.fn === "record_settlement_failure")?.args.p_class,
    ).toBe("access_refused");
  });

  it("stops the run at a second 403 from another account", async () => {
    const result = await refusedFor(1, 3, 4).run();
    expect(result.accounts.map((a) => a.state)).toStrictEqual([
      "access_refused",
      "complete",
      "access_refused",
    ]);
  });

  it("does not stop the run for accounts that took their access back", async () => {
    const result = await refusedFor(1, 2, 3).run("account_invalid");
    expect(result.accounts.map((a) => a.state)).toStrictEqual([
      "access_lost",
      "access_lost",
      "access_lost",
      "complete",
    ]);
    expect(result.failed).toStrictEqual([]);
  });

  const members = (starting_after: string | null = null) => ({
    stage: "payout_members",
    payout: "po_a",
    starting_after,
  });

  const readMembers = (
    listPayoutMembers: SettlementReader["listPayoutMembers"],
    refuse: (page: string) => boolean = () => false,
  ) => {
    const pages: unknown[] = [];
    const left = [members("txn_1"), null];

    const { call, calls } = rpc({
      settlement_due_work: () => due(1),
      start_settlement_read: () =>
        ok({ ...reading("acct_1"), next: members() }),
      record_settlement_page: ({ p_page }) => {
        pages.push(p_page);

        return refuse(JSON.stringify(p_page))
          ? { data: null, error: { code: "22023", message: "refused" } }
          : ok({ outcome: "kept", unread: null, next: left.shift() ?? null });
      },
      record_settlement_failure: () => ok({ outcome: "recorded" }),
    });

    return {
      calls,
      pages,
      result: runSettlementSchedule({
        rpc: call,
        reader: () => reader({ listPayoutMembers }),
      }),
    };
  };

  it("reads what a payout is made of page by page", async () => {
    const list = vi.fn(
      async (_account: string, _id: string, after: unknown) => ({
        items: [{ id: after === null ? "txn_1" : "txn_2" }],
        hasMore: after === null,
        requestId: "req_m",
      }),
    );

    const { pages, result } = readMembers(list);
    await expect(result).resolves.toMatchObject({
      accounts: [{ pages: 2, state: "complete" }],
      failed: [],
    });
    expect(list.mock.calls).toStrictEqual([
      ["acct_1", "po_a", null],
      ["acct_1", "po_a", "txn_1"],
    ]);
    expect(pages).toStrictEqual([
      {
        account: "acct_1",
        request_id: "req_m",
        items: [{ id: "txn_1" }],
        has_more: true,
        ...members(),
      },
      {
        account: "acct_1",
        request_id: "req_m",
        items: [{ id: "txn_2" }],
        has_more: false,
        ...members("txn_1"),
      },
    ]);
  });

  it.each([
    ["read_failed", refusal(404, "resource_missing")],
    ["no_answer", refusal()],
    ["malformed", new SettlementEvidenceMalformedError("txn_9")],
  ])("ends one payout's list for %s and not the pass", async (why, error) => {
    const { calls, pages, result } = readMembers(async () => {
      throw error;
    });

    await result;
    expect(pages[0]).toStrictEqual({
      account: "acct_1",
      request_id: null,
      items: [],
      has_more: false,
      unread: why,
      ...members(),
    });
    expect(calls.map((c) => c.fn)).not.toContain("record_settlement_failure");
    expect(JSON.stringify(calls)).not.toContain("Ann Donor");
  });

  it("ends the pass when the provider refuses the account during a list", async () => {
    const { calls, result } = readMembers(async () => {
      throw refusal(429);
    });

    await expect(result).resolves.toMatchObject({ failed: ["rate_limited"] });
    expect(calls.map((c) => c.fn)).not.toContain("record_settlement_page");
  });

  it("gives up one list whose page the database refuses, not the pass", async () => {
    const { calls, pages, result } = readMembers(
      async () => ({
        items: [{ id: "txn_1" }],
        hasMore: false,
        requestId: null,
      }),
      (page) => page.includes('"txn_1"') && !page.includes("unread"),
    );

    await result;
    expect(pages[1]).toMatchObject({ unread: "malformed", items: [] });
    expect(calls.map((c) => c.fn)).not.toContain("record_settlement_failure");
  });

  const readById = (
    retrievePayout: SettlementReader["retrievePayout"],
    unread: string | null,
  ) => {
    const { call, calls } = rpc({
      settlement_due_work: () => due(1),
      start_settlement_read: () =>
        ok({
          ...reading("acct_1"),
          next: { stage: "payout_reads", payouts: ["po_a", "po_b", "po_c"] },
        }),
      record_settlement_page: () =>
        ok({ outcome: "kept", kept: 1, unread, next: null }),
      record_settlement_failure: () => ok({ outcome: "recorded" }),
    });

    return {
      calls,
      result: runSettlementSchedule({
        rpc: call,
        reader: () => reader({ retrievePayout }),
      }),
    };
  };

  it.each([
    ["read_failed", refusal(400)],
    ["read_failed", refusal(500)],
    ["no_answer", refusal()],
    ["malformed", new SettlementEvidenceMalformedError("po_b")],
  ])(
    "names one payout as unread for %s and hands on the others",
    async (why, error) => {
      const { calls, result } = readById(async (_account, id) => {
        if (id === "po_b") {
          throw error;
        }

        return { item: { id }, requestId: `req_for_${id}` };
      }, why);

      await expect(result).resolves.toMatchObject({
        accounts: [{ pages: 1, state: why }],
        failed: [why],
      });
      expect(
        calls.find((c) => c.fn === "record_settlement_page")?.args.p_page,
      ).toStrictEqual({
        account: "acct_1",
        stage: "payout_reads",
        request_ids: { po_a: "req_for_po_a", po_b: null, po_c: "req_for_po_c" },
        items: [
          { id: "po_a" },
          { id: "po_b", created: null, unread: why },
          { id: "po_c" },
        ],
        missing: [],
      });
      expect(JSON.stringify(calls)).not.toContain("Ann Donor");
    },
  );

  it("names a payout as malformed when the provider answers with another one", async () => {
    const { calls, result } = readById(
      async (_account, id) => ({
        item: { id: id === "po_b" ? "po_other" : id },
        requestId: null,
      }),
      "malformed",
    );

    await result;
    expect(
      calls.find((c) => c.fn === "record_settlement_page")?.args.p_page,
    ).toMatchObject({
      items: [{ id: "po_a" }, { id: "po_b", unread: "malformed" }, {}],
    });
  });

  it("does not let one payout that never answers keep the others", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    try {
      const { calls, result } = readById(
        async (_account, id) =>
          id === "po_b"
            ? await Promise.withResolvers<never>().promise
            : { item: { id }, requestId: null },
        "no_answer",
      );

      await vi.advanceTimersByTimeAsync(10_000);
      await expect(result).resolves.toMatchObject({ failed: ["no_answer"] });
      expect(
        calls.find((c) => c.fn === "record_settlement_page")?.args.p_page,
      ).toMatchObject({
        items: [
          { id: "po_a" },
          { id: "po_b", unread: "no_answer" },
          { id: "po_c" },
        ],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["access_lost", refusal(403, "account_invalid")],
    ["access_refused", refusal(403)],
    ["key_refused", refusal(401)],
    ["rate_limited", refusal(429)],
  ])(
    "ends the read of the account when a payout answers %s",
    async (failure, error) => {
      const { calls, result } = readById(async () => {
        throw error;
      }, null);

      await expect(result).resolves.toMatchObject({
        accounts: [{ pages: 0, state: failure }],
      });
      expect(calls.map((c) => c.fn)).not.toContain("record_settlement_page");
    },
  );

  it("names the refused key when another payout of the page was refused before it", async () => {
    const slower = Promise.withResolvers<undefined>();

    const { calls, result } = readById(async (_account, id) => {
      if (id === "po_a") {
        setTimeout(() => {
          slower.resolve(undefined);
        }, 0);
        throw refusal(429);
      }

      await slower.promise;
      throw refusal(id === "po_b" ? 403 : 401);
    }, null);

    await expect(result).resolves.toMatchObject({
      accounts: [{ pages: 0, state: "key_refused" }],
      failed: ["key_refused"],
    });
    expect(
      calls.find((c) => c.fn === "record_settlement_failure")?.args.p_class,
    ).toBe("key_refused");
  });

  it.each([
    ["txn_bad", "txn_bad"],
    [null, null],
  ])(
    "records the object that is malformed when it has an ID (%s)",
    async (named, recorded) => {
      const { call, calls } = rpc({
        settlement_due_work: () => due(1),
        start_settlement_read: () => ok(reading("acct_1")),
        record_settlement_failure: () => ok({ outcome: "recorded" }),
      });

      await runSettlementSchedule({
        rpc: call,
        reader: () =>
          reader({
            listBalance: async () => {
              throw new SettlementEvidenceMalformedError(named);
            },
          }),
      });
      expect(calls.at(-1)?.args).toMatchObject({
        p_class: "malformed",
        p_object_id: recorded,
      });
    },
  );

  it("records a page the database refuses, and fails on one that does not add up", async () => {
    const { call, calls } = rpc({
      settlement_due_work: () => due(1, 2),
      start_settlement_read: () => ok(reading("acct_1")),
      record_settlement_page: ({ p_account_id }) =>
        p_account_id === idOf(1)
          ? {
              data: null,
              error: { code: "22023", message: "settlement_page_order" },
            }
          : ok({ outcome: "arithmetic", object_id: "txn_bad" }),
      record_settlement_failure: () => ok({ outcome: "recorded" }),
    });

    await expect(
      runSettlementSchedule({ rpc: call, reader: () => reader() }),
    ).resolves.toMatchObject({
      accounts: [{ state: "page_refused" }, { state: "arithmetic" }],
      failed: ["page_refused", "arithmetic"],
    });
    expect(
      calls.filter((c) => c.fn === "record_settlement_failure"),
    ).toHaveLength(1);
  });

  it("counts a busy, disconnected or stopped account as no failure and a lost database as one", async () => {
    const answers = [
      ok({ outcome: "busy" }),
      ok({ outcome: "no_binding" }),
      ok({ outcome: "organization_inactive" }),
      { data: null, error: { code: "57014", message: "timeout" } },
    ];

    const { call } = rpc({
      settlement_due_work: () => due(1, 2, 3, 4),
      start_settlement_read: () => answers.shift() ?? ok(null),
    });

    await expect(
      runSettlementSchedule({ rpc: call, reader: () => reader() }),
    ).resolves.toMatchObject({
      accounts: [
        { state: "busy" },
        { state: "no_binding" },
        { state: "organization_inactive" },
        { state: "database_failed" },
      ],
      failed: ["database_failed"],
    });
  });

  it("begins no page without the time to end it", async () => {
    const { call, calls } = rpc({ settlement_due_work: () => due(1) });
    await expect(
      runSettlementSchedule({
        rpc: call,
        reader: () => reader(),
        budgetMs: 1000,
      }),
    ).resolves.toStrictEqual({ enabled: true, accounts: [], failed: [] });
    expect(calls).toHaveLength(1);
  });

  it("ends a failed run as failed in one slot and tells it in the next", async () => {
    const logged = vi.spyOn(console, "error").mockReturnValue(undefined);

    const run = async () =>
      await settlementScheduleHandler(true, async () => ({
        enabled: true as const,
        accounts: [],
        failed: ["read_failed"],
      }));

    await expect(runSettlementTick(run, 43 * 60 * 1000)).rejects.toThrow(
      "settlement_evidence_failed read_failed",
    );
    await expect(
      runSettlementTick(run, 103 * 60 * 1000),
    ).resolves.toStrictEqual({
      failed: "settlement_evidence_failed read_failed",
    });

    expect(logged.mock.calls).toStrictEqual(
      Array.from({ length: 2 }, () => [
        "[settlement-schedule] run_failed",
        { failed: "settlement_evidence_failed read_failed" },
      ]),
    );
    logged.mockRestore();
  });
});

const transaction = {
  id: "txn_1",
  object: "balance_transaction",
  amount: 1000,
  available_on: 1_700_000_100,
  balance_type: "payments",
  created: 1_699_999_000,
  currency: "usd",
  description: "Gift of Ann Donor",
  exchange_rate: 0.0067,
  fee: 59,
  fee_details: [
    {
      amount: 59,
      application: null,
      currency: "usd",
      description: "Ann Donor fee",
      type: "stripe_fee",
    },
  ],
  net: 941,
  reporting_category: "charge",
  source: {
    id: "ch_1",
    object: "charge",
    livemode: false,
    payment_intent: "pi_1",
    billing_details: { name: "Ann Donor", email: "ann@example.test" },
  },
  status: "pending",
  type: "charge",
};

const providerPayout = {
  id: "po_1",
  object: "payout",
  amount: 5000,
  arrival_date: 1_700_000_200,
  automatic: true,
  balance_transaction: "txn_2",
  created: 1_699_999_000,
  currency: "usd",
  description: "Ann Donor payout",
  destination: { id: "ba_1", last4: "6789" },
  failure_balance_transaction: null,
  failure_code: null,
  failure_message: "Ann Donor closed it",
  livemode: false,
  metadata: { name: "Ann Donor" },
  method: "standard",
  original_payout: null,
  reconciliation_status: "completed",
  reversed_by: null,
  source_type: "card",
  statement_descriptor: "Ann Donor",
  status: "paid",
  trace_id: { status: "supported", value: "trace-6789" },
  type: "bank_account",
};

const window = {
  createdGte: 5,
  createdLt: 1_700_000_000,
  startingAfter: "txn_0",
};

const digestText: unknown = expect.stringMatching(/^[0-9a-f]{64}$/);

function readPages(
  next: JsonObject,
  account = "acct_1",
  ...following: JsonObject[]
) {
  const { call, calls } = rpc({
    settlement_due_work: () => due(1),
    start_settlement_read: () => ok({ ...reading(account), next }),
    record_settlement_page: () =>
      ok({ outcome: "kept", unread: null, next: following.shift() ?? null }),
    record_settlement_failure: () => ok({ outcome: "recorded" }),
  });

  return {
    calls,
    result: runSettlementSchedule({
      rpc: call,
      reader: () => settlementReaderFor("sk_test_1"),
    }),
  };
}

describe("a historical return outside the balance window", () => {
  const first = readOf({ created_gte: 1_699_740_800 });
  const request = { ...first, return_id: "txn_old" };
  const older = { ...transaction, id: "txn_old", created: 1_699_654_400 };

  const withReturn = (retrieve: () => Promise<JsonObject>) =>
    stripeRequest.mockImplementation(async (_method, path) =>
      path === "/v1/balance_transactions/txn_old"
        ? await retrieve()
        : {
            data: [transaction],
            has_more: false,
            lastResponse: { requestId: "req_list" },
          },
    );

  it.each(["req_return", null])(
    "keeps the check and its request ID (%s) separate from the balance page",
    async (requestId) => {
      withReturn(async () =>
        requestId ? { ...older, lastResponse: { requestId } } : older,
      );
      const { calls, result } = readPages(request);
      await expect(result).resolves.toMatchObject({
        accounts: [{ pages: 1, state: "complete" }],
        failed: [],
      });
      expect(stripeRequest.mock.calls.map((args) => args.slice(0, 4))).toEqual([
        [
          "GET",
          "/v1/balance_transactions",
          {
            limit: 100,
            created: { gte: 1_699_740_800, lt: 1_700_000_000 },
            expand: ["data.source"],
          },
          { stripeAccount: "acct_1" },
        ],
        [
          "GET",
          "/v1/balance_transactions/txn_old",
          { expand: ["source"] },
          { stripeAccount: "acct_1" },
        ],
      ]);
      expect(calls.at(-1)?.args.p_page).toStrictEqual({
        ...first,
        account: "acct_1",
        request_id: "req_list",
        items: [expect.objectContaining({ id: "txn_1", sha256: digestText })],
        has_more: false,
        return_check: {
          item: {
            id: "txn_old",
            amount: 1000,
            fee: 59,
            net: 941,
            currency: "usd",
            balance_type: "payments",
            type: "charge",
            reporting_category: "charge",
            status: "pending",
            created: 1_699_654_400,
            available_on: 1_700_000_100,
            exchange_rate: "0.0067",
            source_id: "ch_1",
            source_kind: "charge",
            source_livemode: false,
            payment_intent: "pi_1",
            fee_parts: [{ amount: 59, currency: "usd", type: "stripe_fee" }],
            sha256: digestText,
          },
          request_id: requestId,
        },
      });
      expect(JSON.stringify(calls)).not.toContain("Ann Donor");
    },
  );

  it.each([
    [404, "complete", []],
    [500, "read_failed", ["read_failed"]],
    [null, "no_answer", ["no_answer"]],
  ])(
    "keeps both balance pages without proof when the check gets %s",
    async (status, state, failed) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      try {
        stripeRequest.mockImplementation(async (_method, path, params) => {
          if (path === "/v1/balance_transactions/txn_old") {
            if (status === null) {
              return await Promise.withResolvers<never>().promise;
            }

            throw refusal(
              status,
              status === 404 ? "resource_missing" : undefined,
            );
          }

          return params?.starting_after === "txn_1"
            ? { data: [], has_more: false }
            : { data: [transaction], has_more: true };
        });

        const next = { ...first, starting_after: "txn_1" };
        const { calls, result } = readPages(request, "acct_1", next);
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(result).resolves.toStrictEqual({
          enabled: true,
          accounts: [{ id: idOf(1), pages: 2, state }],
          failed,
        });
        expect(calls.slice(2).map(({ args }) => args.p_page)).toStrictEqual([
          {
            ...first,
            account: "acct_1",
            request_id: null,
            items: [expect.objectContaining({ id: "txn_1" })],
            has_more: true,
          },
          {
            ...next,
            account: "acct_1",
            request_id: null,
            items: [],
            has_more: false,
          },
        ]);
        expect(stripeRequest).toHaveBeenCalledTimes(3);
        expect(JSON.stringify(calls)).not.toContain("Ann Donor");
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([
    ["access_lost", refusal(403, "account_invalid"), []],
    ["access_refused", refusal(403), ["access_refused"]],
    ["key_refused", refusal(401), ["key_refused"]],
    ["rate_limited", refusal(429), ["rate_limited"]],
  ])(
    "stops the balance read when the check gets %s",
    async (state, error, failed) => {
      withReturn(async () => {
        throw error;
      });
      const { calls, result } = readPages(request);
      await expect(result).resolves.toMatchObject({
        accounts: [{ pages: 0, state }],
        failed,
      });
      expect(calls.slice(2)).toStrictEqual([
        {
          fn: "record_settlement_failure",
          args: {
            p_account_id: idOf(1),
            p_ticket: TICKET,
            p_class: state,
            p_object_id: null,
          },
        },
      ]);
      expect(stripeRequest).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    ["a different ID", { ...older, id: "txn_other" }],
    [
      "a live source",
      { ...older, source: { ...older.source, livemode: true } },
    ],
    ["an unreadable amount", { ...older, amount: null }],
  ])("rejects a check with %s", async (_reason, item) => {
    withReturn(async () => item);
    const { calls, result } = readPages(request);
    await expect(result).resolves.toMatchObject({
      accounts: [{ pages: 0, state: "malformed" }],
      failed: ["malformed"],
    });
    expect(calls.slice(2)).toMatchObject([
      {
        fn: "record_settlement_failure",
        args: { p_class: "malformed", p_object_id: "txn_old" },
      },
    ]);
  });

  it("refuses a check without a connected account", async () => {
    const { result } = readPages(request, "");
    await expect(result).resolves.toMatchObject({
      failed: ["database_failed"],
    });
    expect(stripeRequest).not.toHaveBeenCalled();
  });

  it.each([
    { stage: "payouts" },
    { stage: "payout_reads", payouts: ["po_1"] },
    { stage: "payout_members", payout: "po_1", debit_id: "txn_2" },
    { starting_after: "txn_1" },
    { starting_after: "" },
    { return_id: "po_1" },
    { return_id: "txn_" },
    { return_id: "txn_1/txn_2" },
    { return_id: null },
  ])(
    "refuses an invalid return request before reading Stripe (%j)",
    async (over) => {
      stripeRequest.mockResolvedValue({ data: [], has_more: false });
      const { result } = readPages({ ...request, ...over });
      await expect(result).resolves.toMatchObject({
        failed: ["database_failed"],
      });
      expect(stripeRequest).not.toHaveBeenCalled();
    },
  );

  it("refuses a second check even if a continuation repeats the empty cursor", async () => {
    stripeRequest.mockImplementation(async (_method, path) =>
      path === "/v1/balance_transactions/txn_old"
        ? older
        : { data: [transaction], has_more: true },
    );
    const { result } = readPages(request, "acct_1", request);
    await expect(result).resolves.toMatchObject({
      failed: ["database_failed"],
    });
    expect(stripeRequest).toHaveBeenCalledTimes(2);
  });
});

describe("a historical payout awaiting independent debit evidence", () => {
  const members = {
    stage: "payout_members",
    payout: "po_1",
    starting_after: null,
  };

  const read = (
    request: JsonObject = {},
    account = "acct_1",
    ...following: JsonObject[]
  ) =>
    readPages(
      { ...members, debit_id: "txn_2", ...request },
      account,
      ...following,
    );

  const debit = {
    ...transaction,
    id: "txn_2",
    type: "payout",
    reporting_category: "payout",
    amount: -941,
    fee: 0,
    fee_details: [],
    net: -941,
    source: { ...providerPayout, amount: 941 },
  };

  const withDebit = (retrieve: () => Promise<JsonObject>) =>
    stripeRequest.mockImplementation(async (_method, path) =>
      path === "/v1/balance_transactions/txn_2"
        ? await retrieve()
        : { data: [debit, transaction], has_more: false },
    );

  it("keeps the connected account's balance answer separate from a conflicting list", async () => {
    stripeRequest.mockImplementation(async (_method, path) =>
      path === "/v1/balance_transactions/txn_2"
        ? { ...debit, lastResponse: { requestId: "req_debit" } }
        : {
            data: [{ ...debit, amount: -940, net: -940 }, transaction],
            has_more: false,
            lastResponse: { requestId: "req_list" },
          },
    );

    const { calls, result } = read();
    await expect(result).resolves.toMatchObject({
      accounts: [{ pages: 1, state: "complete" }],
      failed: [],
    });
    expect(stripeRequest.mock.calls.map((args) => args.slice(0, 4))).toEqual([
      [
        "GET",
        "/v1/balance_transactions",
        { limit: 100, payout: "po_1", expand: ["data.source"] },
        { stripeAccount: "acct_1" },
      ],
      [
        "GET",
        "/v1/balance_transactions/txn_2",
        { expand: ["source"] },
        { stripeAccount: "acct_1" },
      ],
    ]);
    expect(calls.at(-1)?.args.p_page).toStrictEqual({
      ...members,
      account: "acct_1",
      request_id: "req_list",
      items: [
        expect.objectContaining({ id: "txn_2", net: -940 }),
        expect.objectContaining({ id: "txn_1", net: 941 }),
      ],
      has_more: false,
      debit: {
        request_id: "req_debit",
        item: {
          id: "txn_2",
          amount: -941,
          fee: 0,
          net: -941,
          currency: "usd",
          balance_type: "payments",
          type: "payout",
          reporting_category: "payout",
          status: "pending",
          created: 1_699_999_000,
          available_on: 1_700_000_100,
          exchange_rate: "0.0067",
          source_id: "po_1",
          source_kind: "payout",
          source_livemode: false,
          payment_intent: null,
          fee_parts: [],
          sha256: digestText,
        },
      },
    });
    expect(JSON.stringify(calls)).not.toMatch(
      /Ann Donor|example\.test|trace-6789/,
    );
  });

  it("keeps the list without a debit when the balance transaction is missing", async () => {
    withDebit(async () => {
      throw refusal(404, "resource_missing");
    });
    const { calls, result } = read();
    await expect(result).resolves.toMatchObject({ failed: [] });
    expect(calls.at(-1)?.args.p_page).toStrictEqual({
      ...members,
      account: "acct_1",
      request_id: null,
      items: [
        expect.objectContaining({ id: "txn_2", net: -941 }),
        expect.objectContaining({ id: "txn_1", net: 941 }),
      ],
      has_more: false,
    });
  });

  it.each(["read_failed", "no_answer"])(
    "keeps the member pages and reports a separate debit failure (%s)",
    async (failure) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      try {
        stripeRequest.mockImplementation(async (_method, path, params) => {
          if (path === "/v1/balance_transactions/txn_2") {
            if (failure === "no_answer") {
              return await Promise.withResolvers<never>().promise;
            }

            throw refusal(500);
          }

          return params?.starting_after === "txn_2"
            ? { data: [transaction], has_more: false }
            : {
                data: [debit],
                has_more: true,
                lastResponse: { requestId: "req_list" },
              };
        });
        const next = { ...members, starting_after: "txn_2" };
        const { calls, result } = read({}, "acct_1", next);
        await vi.advanceTimersByTimeAsync(10_000);
        const run = await result;

        expect(calls.slice(2).map(({ args }) => args.p_page)).toStrictEqual([
          {
            ...members,
            account: "acct_1",
            request_id: "req_list",
            items: [expect.objectContaining({ id: "txn_2", net: -941 })],
            has_more: true,
          },
          {
            ...next,
            account: "acct_1",
            request_id: null,
            items: [expect.objectContaining({ id: "txn_1", net: 941 })],
            has_more: false,
          },
        ]);
        expect(run).toStrictEqual({
          enabled: true,
          accounts: [{ id: idOf(1), pages: 2, state: failure }],
          failed: [failure],
        });
        expect(stripeRequest).toHaveBeenCalledTimes(3);
        expect(JSON.stringify(calls)).not.toContain("Ann Donor");
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("stops for a later refused key and still reports the earlier debit failure", async () => {
    stripeRequest.mockImplementation(async (_method, path, params) => {
      if (path === "/v1/balance_transactions/txn_2") {
        throw refusal(500);
      }

      if (params?.starting_after === "txn_1") {
        throw refusal(401);
      }

      return { data: [transaction], has_more: true };
    });

    const { calls, result } = read({}, "acct_1", {
      ...members,
      starting_after: "txn_1",
    });

    await expect(result).resolves.toMatchObject({
      accounts: [{ pages: 1, state: "key_refused" }],
      failed: ["key_refused", "read_failed"],
    });
    expect(calls.at(-1)).toMatchObject({
      fn: "record_settlement_failure",
      args: { p_class: "key_refused" },
    });
  });

  it.each([
    ["a different ID", { ...debit, id: "txn_other" }],
    [
      "a live source",
      { ...debit, source: { ...debit.source, livemode: true } },
    ],
    ["an unreadable transaction", { ...debit, net: null }],
  ])("ends this list alone when the debit has %s", async (_reason, item) => {
    withDebit(async () => item);
    const { calls, result } = read();
    await result;
    expect(calls.at(-1)?.args.p_page).toStrictEqual({
      ...members,
      account: "acct_1",
      unread: "malformed",
      request_id: null,
      items: [],
      has_more: false,
    });
  });

  it("stops when a debit read reports lost access despite a successful list", async () => {
    withDebit(async () => {
      throw refusal(403, "account_invalid");
    });
    const { calls, result } = read();
    await expect(result).resolves.toMatchObject({
      accounts: [{ pages: 0, state: "access_lost" }],
      failed: [],
    });
    expect(calls.slice(2)).toStrictEqual([
      {
        fn: "record_settlement_failure",
        args: {
          p_class: "access_lost",
          p_account_id: idOf(1),
          p_ticket: TICKET,
          p_object_id: null,
        },
      },
    ]);
  });

  it.each([
    [400, 429, "rate_limited"],
    [429, 500, "rate_limited"],
    [403, 500, "access_refused"],
    [500, 403, "access_refused"],
    [401, 500, "key_refused"],
    [500, 401, "key_refused"],
    [403, 401, "key_refused"],
    [401, 429, "key_refused"],
  ])(
    "honors the account refusal for list %i and debit %i",
    async (list, lookup, reason) => {
      stripeRequest.mockImplementation(async (_method, path) => {
        throw refusal(path === "/v1/balance_transactions" ? list : lookup);
      });
      const { calls, result } = read();
      await expect(result).resolves.toMatchObject({ failed: [reason] });
      expect(calls.at(-1)).toMatchObject({
        fn: "record_settlement_failure",
        args: { p_class: reason, p_account_id: idOf(1), p_ticket: TICKET },
      });
      expect(calls.some(({ fn }) => fn === "record_settlement_page")).toBe(
        false,
      );
      expect(JSON.stringify(calls)).not.toContain("Ann Donor");
    },
  );

  it("bounds both reads by a single page deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    try {
      stripeRequest.mockImplementation(
        async () => await Promise.withResolvers<never>().promise,
      );
      const { calls, result } = read();
      await vi.advanceTimersByTimeAsync(0);
      expect(stripeRequest).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(10_000);
      await result;
      expect(calls.at(-1)?.args.p_page).toStrictEqual({
        ...members,
        account: "acct_1",
        unread: "no_answer",
        request_id: null,
        items: [],
        has_more: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a historical lookup without a connected account", async () => {
    stripeRequest.mockResolvedValue({ data: [], has_more: false });
    const { result } = read({}, "");
    await expect(result).resolves.toMatchObject({
      failed: ["database_failed"],
    });
    expect(stripeRequest).not.toHaveBeenCalled();
  });

  it.each([{ debit_id: "not_a_transaction" }, { starting_after: "txn_1" }])(
    "refuses an invalid historical read before asking Stripe (%j)",
    async (request) => {
      stripeRequest.mockResolvedValue({ data: [], has_more: false });
      const { result } = read(request);
      await expect(result).resolves.toMatchObject({
        failed: ["database_failed"],
      });
      expect(stripeRequest).not.toHaveBeenCalled();
    },
  );
});

describe("the settlement reader", () => {
  it("refuses a live key", () => {
    expect(() => settlementReaderFor("sk_live_1")).toThrow(
      "Live Stripe keys are refused",
    );
  });

  it("lists the balance of the connected account and hands on the named facts only", async () => {
    stripeRequest.mockResolvedValue({
      data: [transaction],
      has_more: true,
      lastResponse: { requestId: "req_9" },
    });

    const page = await settlementReaderFor("sk_test_1").listBalance(
      "acct_1",
      window,
    );

    expect(stripeRequest.mock.calls[0]).toMatchObject([
      "GET",
      "/v1/balance_transactions",
      {
        limit: 100,
        created: { gte: 5, lt: 1_700_000_000 },
        starting_after: "txn_0",
        expand: ["data.source"],
      },
      { stripeAccount: "acct_1" },
      { methodType: "list" },
    ]);
    expect(page).toStrictEqual({
      hasMore: true,
      requestId: "req_9",
      items: [
        {
          id: "txn_1",
          amount: 1000,
          fee: 59,
          net: 941,
          currency: "usd",
          balance_type: "payments",
          type: "charge",
          reporting_category: "charge",
          status: "pending",
          created: 1_699_999_000,
          available_on: 1_700_000_100,
          exchange_rate: "0.0067",
          source_id: "ch_1",
          source_kind: "charge",
          source_livemode: false,
          payment_intent: "pi_1",
          fee_parts: [{ amount: 59, currency: "usd", type: "stripe_fee" }],
          sha256: digestText,
        },
      ],
    });
    expect(JSON.stringify(page)).not.toMatch(/Ann|example\.test/);
  });

  it("lists the movements of one payout, with the same facts", async () => {
    stripeRequest.mockResolvedValue({ data: [transaction], has_more: false });
    const read = settlementReaderFor("sk_test_1");
    const balance = await read.listBalance("acct_1", window);
    stripeRequest.mockClear();

    await expect(
      read.listPayoutMembers("acct_1", "po_1", null),
    ).resolves.toStrictEqual({ ...balance, requestId: null });
    await read.listPayoutMembers("acct_1", "po_1", "txn_1");
    expect(stripeRequest.mock.calls.map((call) => call.slice(1, 4))).toEqual([
      [
        "/v1/balance_transactions",
        { limit: 100, payout: "po_1", expand: ["data.source"] },
        { stripeAccount: "acct_1" },
      ],
      [
        "/v1/balance_transactions",
        {
          limit: 100,
          payout: "po_1",
          starting_after: "txn_1",
          expand: ["data.source"],
        },
        { stripeAccount: "acct_1" },
      ],
    ]);
  });

  it("gives the same digest when only the status or the expanded source differs", async () => {
    const digest = async (over: JsonObject) => {
      stripeRequest.mockResolvedValue({
        data: [{ ...transaction, ...over }],
        has_more: false,
      });

      const page = await settlementReaderFor("sk_test_1").listBalance(
        "acct_1",
        { createdGte: null, createdLt: 9, startingAfter: null },
      );

      return page.items[0]?.sha256;
    };

    const first = await digest({});
    await expect(digest({ status: "available" })).resolves.toBe(first);
    await expect(digest({ source: "ch_1" })).resolves.toBe(first);
    await expect(digest({ description: "Other" })).resolves.not.toBe(first);
    expect(stripeRequest.mock.calls[0]?.[2]).toStrictEqual({
      limit: 100,
      created: { lt: 9 },
      expand: ["data.source"],
    });
  });

  it("lists payouts, reads one by its ID and says when it is gone", async () => {
    stripeRequest.mockResolvedValueOnce({
      data: [providerPayout],
      has_more: false,
    });
    const read = settlementReaderFor("sk_test_1");
    const page = await read.listPayouts("acct_1", window);
    expect(page.items).toStrictEqual([
      {
        id: "po_1",
        amount: 5000,
        currency: "usd",
        status: "paid",
        automatic: true,
        method: "standard",
        type: "bank_account",
        source_type: "card",
        reconciliation_status: "completed",
        created: 1_699_999_000,
        arrival_date: 1_700_000_200,
        livemode: false,
        balance_transaction: "txn_2",
        failure_balance_transaction: null,
        original_payout: null,
        reversed_by: null,
        failure_code: null,
        destination: "ba_1",
        sha256: digestText,
      },
    ]);
    expect(JSON.stringify(page)).not.toMatch(/Ann|6789/);
    stripeRequest.mockResolvedValueOnce(providerPayout);
    await expect(read.retrievePayout("acct_1", "po_1")).resolves.toMatchObject({
      item: page.items[0],
    });
    stripeRequest.mockRejectedValueOnce(refusal(404, "resource_missing"));
    await expect(
      read.retrievePayout("acct_1", "po_gone"),
    ).resolves.toStrictEqual({ item: null, requestId: null });
  });

  it("hands on the ID and the time of a payout on the list it can't read, in its place", async () => {
    stripeRequest.mockResolvedValue({
      data: [
        { ...providerPayout, id: "po_3" },
        { ...providerPayout, id: "po_2", method: null },
        { ...providerPayout, id: "po_x", status: "Ann Donor" },
        providerPayout,
      ],
      has_more: false,
    });

    const page = await settlementReaderFor("sk_test_1").listPayouts(
      "acct_1",
      window,
    );

    expect(page.items.map((item) => item.id)).toStrictEqual([
      "po_3",
      "po_2",
      "po_x",
      "po_1",
    ]);
    expect(page.items.slice(1, 3)).toStrictEqual([
      { id: "po_2", created: 1_699_999_000, unread: "malformed" },
      { id: "po_x", created: 1_699_999_000, unread: "malformed" },
    ]);
    expect(JSON.stringify(page)).not.toContain("Ann");
  });

  it.each([
    ["no usable ID", { id: "Ann Donor", method: null }, "unnamed"],
    ["no time", { created: null }, "po_1"],
    ["the live mode", { livemode: true, method: null }, "po_1"],
  ])(
    "refuses the list when a payout it can't read has %s",
    async (_, over, name) => {
      stripeRequest.mockResolvedValue({
        data: [{ ...providerPayout, ...over }],
        has_more: false,
      });
      await expect(
        settlementReaderFor("sk_test_1").listPayouts("acct_1", window),
      ).rejects.toThrow(new RegExp(`^settlement_evidence_malformed ${name}$`));
    },
  );

  it("names no object whose ID is not one of the provider's", async () => {
    stripeRequest.mockResolvedValue({
      data: [{ ...transaction, id: "AnnDonor", amount: null }],
      has_more: false,
    });
    await expect(
      settlementReaderFor("sk_test_1").listBalance("acct_1", window),
    ).rejects.toMatchObject({ objectId: null });
  });

  it.each(["Ann Donor", { id: "Ann Donor" }])(
    "names the movement whose source has no usable ID (%j)",
    async (source) => {
      stripeRequest.mockResolvedValue({
        data: [{ ...transaction, source }],
        has_more: false,
      });
      await expect(
        settlementReaderFor("sk_test_1").listBalance("acct_1", window),
      ).rejects.toThrow(/^settlement_evidence_malformed txn_1$/);
    },
  );

  it("names the object that is malformed and nothing else of it", async () => {
    stripeRequest.mockResolvedValue({
      data: [{ ...transaction, amount: "Ann Donor" }],
      has_more: false,
    });
    await expect(
      settlementReaderFor("sk_test_1").listBalance("acct_1", window),
    ).rejects.toThrow(/^settlement_evidence_malformed txn_1$/);
  });
});

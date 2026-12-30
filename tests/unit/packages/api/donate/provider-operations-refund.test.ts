import { assert, describe, expect, it, onTestFinished, vi } from "vitest";

import { runProviderOperation } from "../../../../../packages/api/src/donate/provider-operations/run";
import { createStripePaymentAdapter } from "../../../../../packages/api/src/donate/provider-operations/stripe-adapter";
import {
  answer,
  bodyHangs,
  createStripeProviderFake,
  invalid,
  loseAfterActing,
  rateLimited,
  refundPage,
  serverError,
  succeed,
} from "../../../../fixtures/stripe-provider-fake";
import type { FakeBehaviour } from "../../../../fixtures/stripe-provider-fake";
import type { Json } from "@asym/database/types";

const operation = "9c26777f-cd24-4440-abc0-9aa41af32afa";
const intake = "e57f7d8e-5cf1-4e9f-8bc5-9385d2ad30b5";

const account = "acct_staffRefund";
const pi = "pi_staffRefund";
const refund = "re_staffRefund";

const metadata = { asym_operation: operation, asym_intake: intake };

const claim = {
  outcome: "claimed",
  operation_id: operation,
  tenant_id: intake,
  attempt: 1,
  lease_expires_at: "2027-01-01T00:02:00Z",
  send_deadline: "2027-01-01T23:00:00Z",
  request_kind: "refund",
  idempotency_key: `gift:${intake}:refund:${operation}`,
  request: { payment_intent: pi, amount: 7000, metadata },
  request_digest: "2".repeat(64),
  provider_account: account,
  livemode: false,
};

const refunded = (response: Record<string, Json> = {}) =>
  answer({
    status: 200,
    body: {
      id: refund,
      object: "refund",
      payment_intent: pi,
      amount: 7000,
      metadata,
      status: "pending",
      ...response,
    },
  });

async function run(
  claimBody: Record<string, Json | undefined> = claim,
  reply: FakeBehaviour = refunded(),
) {
  const fake = createStripeProviderFake();
  fake.script(reply);

  const rpc = vi.fn(async (name: string) => ({
    data:
      name === "claim_provider_operation" ? claimBody : { outcome: "linked" },
    error: null,
  }));

  const result = await runProviderOperation({
    rpc,
    adapter: createStripePaymentAdapter({
      secretKey: "sk_test_provider_fake",
      transport: fake.transport,
    }),
    operationId: operation,
    budgetMs: 45_000,
  });

  return { requests: fake.requests(), result, rpc };
}

describe("connected refund dispatch", () => {
  it("sends one frozen refund to its account and only reports its reference", async () => {
    const { requests, result, rpc } = await run();
    expect(result.sent).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "POST",
      path: "/v1/refunds",
      account,
      key: claim.idempotency_key,
      body: { payment_intent: pi, amount: "7000", metadata },
    });
    const request1 = requests[0];
    assert.isDefined(request1);
    expect(request1.timeout).toBeLessThan(45_000);
    expect(rpc).toHaveBeenLastCalledWith("record_provider_operation_result", {
      p_operation_id: operation,
      p_attempt: 1,
      p_result: { result: "succeeded", provider_object_id: refund },
    });
  });

  it.each([
    { livemode: true },
    { provider_account: "" },
    { idempotency_key: "changed" },
    {
      request: {
        ...claim.request,
        metadata: { ...metadata, asym_operation: intake },
      },
    },
  ])("refuses an invalid frozen claim before sending", async (over) => {
    expect((await run({ ...claim, ...over })).requests).toEqual([]);
  });

  it.each<[string, "unknown" | "not_performed", string, FakeBehaviour]>([
    [
      "a server error after the refund was made",
      "unknown",
      "stripe_server_error",
      serverError({ acted: true }),
    ],
    [
      "a first request that is still running",
      "unknown",
      "stripe_idempotency_in_flight",
      answer({
        status: 409,
        body: { error: { type: "idempotency_error", message: "In use." } },
      }),
    ],
    [
      "a connection lost after the refund was made",
      "unknown",
      "stripe_connection_lost",
      loseAfterActing(),
    ],
    ["an answer that never arrives", "unknown", "stripe_timeout", bodyHangs()],
    ["a rejected request", "unknown", "stripe_invalid_request", invalid()],
    [
      "a refund of another payment",
      "unknown",
      "stripe_unexpected_object",
      refunded({ payment_intent: "pi_other" }),
    ],
    [
      "a refund of a smaller amount",
      "unknown",
      "stripe_unexpected_object",
      refunded({ amount: 6999 }),
    ],
    [
      "a refund of a larger amount",
      "unknown",
      "stripe_unexpected_object",
      refunded({ amount: 7001 }),
    ],
    [
      "a refund for another operation",
      "unknown",
      "stripe_unexpected_object",
      refunded({ metadata: { ...metadata, asym_operation: intake } }),
    ],
    [
      "a refund for another gift",
      "unknown",
      "stripe_unexpected_object",
      refunded({ metadata: { ...metadata, asym_intake: operation } }),
    ],
    [
      "a request turned away by the rate limit",
      "not_performed",
      "stripe_rate_limited",
      rateLimited(),
    ],
  ])("reports %s as %s", async (_name, result, errorCode, reply) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });

    const pending = run(claim, reply);
    await vi.advanceTimersByTimeAsync(45_000);
    const { requests, rpc } = await pending;

    expect(requests).toHaveLength(1);
    expect(rpc).toHaveBeenLastCalledWith("record_provider_operation_result", {
      p_operation_id: operation,
      p_attempt: 1,
      p_result: { result, error_code: errorCode, retry_delay_seconds: 30 },
    });
  });
});

describe("reading a connected payment's refunds", () => {
  const record = {
    object: "refund",
    id: refund,
    amount: 7000,
    currency: "usd",
    payment_intent: pi,
    status: "succeeded",
    metadata,
  };

  const page = {
    object: "list",
    url: "/v1/refunds",
    has_more: false,
    data: [record],
  };

  it.each([
    { ...page, data: [{ ...record, account: "acct_other" }] },
    { ...page, data: [{ ...record, metadata: "bad" }] },
    { ...page, data: [{ ...record, metadata: { asym_operation: operation } }] },
    { ...page, data: [{ ...record, payment_intent: "pi_another" }] },
    { ...page, data: [{ ...record, livemode: true }] },
    { ...page, data: [record, record] },
    { ...page, has_more: undefined },
    { ...page, has_more: true, data: [] },
    { ...page, url: "/v1/charges" },
  ])("rejects malformed or out-of-scope pages", async (body) => {
    const fake = createStripeProviderFake();
    fake.script(answer({ status: 200, body }));

    const adapter = createStripePaymentAdapter({
      secretKey: "sk_test_provider_fake",
      transport: fake.transport,
    });

    assert(adapter.listRefunds !== undefined, "the adapter lists refunds");
    await expect(
      adapter.listRefunds({ account, paymentIntent: pi, timeoutMs: 1000 }),
    ).rejects.toThrow(
      /Inconsistent refund list|Incomplete refund list|Invalid input|Invalid option|Too small|Unrecognized key|Invalid string/iu,
    );
    expect(fake.requests()).toHaveLength(1);
  });

  it("accepts an untagged refund row with null metadata and normalizes it to an empty object", async () => {
    const untagged = {
      ...record,
      id: "re_untaggedNullMeta",
      metadata: null,
    };

    const fake = createStripeProviderFake();
    fake.script(
      answer({
        status: 200,
        body: { ...page, data: [untagged, record] },
      }),
    );

    const adapter = createStripePaymentAdapter({
      secretKey: "sk_test_provider_fake",
      transport: fake.transport,
    });

    assert(adapter.listRefunds !== undefined, "the adapter lists refunds");

    const rows = await adapter.listRefunds({
      account,
      paymentIntent: pi,
      timeoutMs: 1000,
    });

    expect(rows).toEqual([
      { ...untagged, charge: null, metadata: {} },
      { ...record, charge: null },
    ]);
    expect(fake.requests()).toHaveLength(1);
  });

  const change = {
    id: "txn_left",
    object: "balance_transaction",
    created: 1_767_441_600,
    amount: -7000,
  };

  const readRefunds = (data: unknown[]) =>
    run(
      {
        outcome: "refund_read",
        operation_id: operation,
        attempt: claim.attempt,
        provider_account: account,
        payment_intent: pi,
        livemode: false,
      },
      refundPage(data),
    );

  it("keeps each refund's charge and creation time when supplied in a parked read", async () => {
    const untagged = { ...record, metadata: {} };

    const observed = {
      ...untagged,
      id: "re_observed",
      charge: "ch_Other42",
      created: 1_767_441_555,
    };

    const dated = { ...untagged, id: "re_dated", created: 1_767_441_523 };
    const undated = { ...untagged, id: "re_undated", charge: "ch_7" };

    const { requests, rpc } = await readRefunds([
      { ...observed, balance_transaction: change, description: "ignored" },
      { ...dated, charge: null },
      undated,
      record,
    ]);

    expect(requests.map((request) => request.method)).toEqual(["GET"]);
    expect(rpc.mock.lastCall).toStrictEqual([
      "record_provider_operation_result",
      {
        p_operation_id: operation,
        p_attempt: claim.attempt,
        p_result: {
          result: "refund_read",
          account,
          payment_intent: pi,
          complete: true,
          refunds: [
            {
              ...observed,
              balance_transaction: "txn_left",
              balance_transaction_created: 1_767_441_600,
            },
            { ...dated, charge: null },
            undated,
            { ...record, charge: null },
          ],
        },
      },
    ]);
  });

  it.each([
    { charge: "" },
    { charge: "ch_" },
    { charge: "pi_other" },
    { charge: "ch_bad_id" },
    { charge: "ch_é" },
    { charge: 0 },
    { charge: { id: "ch_other" } },
    { created: 1.5 },
  ])(
    "reports the whole parked read as incomplete for %j",
    async (invalidRow) => {
      const { result, rpc } = await readRefunds([
        record,
        { ...record, id: "re_other", metadata: {}, ...invalidRow },
      ]);

      expect(result).toMatchObject({
        sent: false,
        readFailure: { message: "refund_read_failed" },
      });
      expect(rpc).toHaveBeenLastCalledWith("record_provider_operation_result", {
        p_operation_id: operation,
        p_attempt: claim.attempt,
        p_result: {
          result: "refund_read",
          account,
          payment_intent: pi,
          complete: false,
        },
      });
    },
  );

  it.each([
    [
      "in full",
      change,
      {
        balance_transaction: "txn_left",
        balance_transaction_created: 1_767_441_600,
      },
    ],
    ["by its ID", "txn_left", { balance_transaction: "txn_left" }],
    ["as none yet", null, { balance_transaction: null }],
  ])(
    "asks when the money left and reports the change of the balance that came %s",
    async (_name, balance_transaction, reported) => {
      const { requests, rpc } = await readRefunds([
        { ...record, balance_transaction },
      ]);

      const asked = new URL(requests[0]?.path ?? "", "https://api.stripe.com");

      expect([...asked.searchParams]).toEqual([
        ["payment_intent", pi],
        ["limit", "100"],
        ["expand[0]", "data.balance_transaction"],
      ]);
      expect(rpc).toHaveBeenLastCalledWith("record_provider_operation_result", {
        p_operation_id: operation,
        p_attempt: claim.attempt,
        p_result: {
          result: "refund_read",
          account,
          payment_intent: pi,
          complete: true,
          refunds: [{ ...record, ...reported, charge: null }],
        },
      });
    },
  );

  it.each([
    { created: 0 },
    { created: "soon" },
    { id: 7 },
    { object: "refund" },
  ])("rejects a change of the balance it can't read: %j", async (broken) => {
    const fake = createStripeProviderFake();
    fake.script(
      answer({
        status: 200,
        body: {
          ...page,
          data: [{ ...record, balance_transaction: { ...change, ...broken } }],
        },
      }),
    );

    const adapter = createStripePaymentAdapter({
      secretKey: "sk_test_provider_fake",
      transport: fake.transport,
    });

    assert(adapter.listRefunds !== undefined, "the adapter lists refunds");
    await expect(
      adapter.listRefunds({ account, paymentIntent: pi, timeoutMs: 1000 }),
    ).rejects.toThrow(/Invalid input|Too small/u);
  });

  it("refuses a conflicting response account even for an empty page", async () => {
    const fake = createStripeProviderFake();
    fake.script(
      answer({
        status: 200,
        headers: { "stripe-account": "acct_elsewhere" },
        body: { ...page, data: [] },
      }),
    );

    const adapter = createStripePaymentAdapter({
      secretKey: "sk_test_provider_fake",
      transport: fake.transport,
    });

    assert(adapter.listRefunds !== undefined, "the adapter lists refunds");
    await expect(
      adapter.listRefunds({ account, paymentIntent: pi, timeoutMs: 1000 }),
    ).rejects.toThrow("Unexpected refund list response.");
  });

  it("times out a stalled second page without returning a partial answer", async () => {
    vi.useFakeTimers();

    try {
      const fake = createStripeProviderFake();
      fake.script(
        answer({ status: 200, body: { ...page, has_more: true } }),
        answer({ status: 200, hangBody: true }),
      );

      const adapter = createStripePaymentAdapter({
        secretKey: "sk_test_provider_fake",
        transport: fake.transport,
      });

      let settled = false;

      assert(adapter.listRefunds !== undefined, "the adapter lists refunds");

      const pending = adapter
        .listRefunds({
          account,
          paymentIntent: pi,
          timeoutMs: 200,
        })
        .finally(() => {
          settled = true;
        });

      const advanceThroughDeadline = async () => {
        await vi.advanceTimersByTimeAsync(199);
        expect(settled).toBe(false);
        expect(fake.requests()).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(1);
      };

      await Promise.all([
        expect(pending).rejects.toThrow("Refund list timed out."),
        advanceThroughDeadline(),
      ]);
      expect(settled).toBe(true);
      expect(fake.requests()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("validates fake refund metadata in act() by rejecting scalars and defaulting omitted metadata to an empty object", async () => {
    const fake = createStripeProviderFake();
    fake.script(succeed(), succeed());

    const omitted = await fake.transport.makeRequest(
      "api.stripe.com",
      "443",
      "/v1/refunds",
      "POST",
      { "stripe-account": account },
      `payment_intent=${pi}&amount=7000`,
      "https",
      1000,
    );

    await expect(omitted.toJSON()).resolves.toMatchObject({
      object: "refund",
      payment_intent: pi,
      amount: 7000,
      metadata: {},
    });
    await expect(
      fake.transport.makeRequest(
        "api.stripe.com",
        "443",
        "/v1/refunds",
        "POST",
        { "stripe-account": account },
        `payment_intent=${pi}&amount=7000&metadata=bad`,
        "https",
        1000,
      ),
    ).rejects.toThrow(TypeError);
  });
});

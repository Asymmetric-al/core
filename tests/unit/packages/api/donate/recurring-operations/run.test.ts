import { expect, test, vi } from "vitest";

import { runRecurringOperation } from "../../../../../../packages/api/src/donate/recurring-operations/run";

const opId = "11111111-1111-4111-8111-111111111111";
const tenant = "22222222-2222-4222-8222-222222222222";

const params = {
  group_id: opId,
  currency: "usd",
  items: [{ line_id: tenant, amount_cents: 2500 }],
};

function worker(
  overrides: {
    lease_at?: string;
    livemode?: boolean;
    op_id?: string;
    provider_account_id?: string;
    outcome?: string;
  } = {},
) {
  const claimed = {
    outcome: "claimed",
    op_id: opId,
    tenant_id: tenant,
    attempt: 2,
    lease_at: new Date(Date.now() + 120_000).toISOString(),
    send_deadline: new Date(Date.now() + 300_000).toISOString(),
    provider_account_id: "acct_A",
    livemode: false,
    request_kind: "create_subscription",
    idem_key: `rec:${opId}:create_subscription`,
    request: params,
    req_digest: "a".repeat(64),
    recurring_product_id: "prod_A",
    ...overrides,
  };

  const rpc = vi
    .fn()
    .mockResolvedValueOnce({ data: claimed, error: null })
    .mockResolvedValueOnce({
      data: { outcome: "retry_wait", status: "retry_wait", op_id: opId },
      error: null,
    });

  const adapter = {
    createSubscription: vi.fn(),
    setPaymentMethod: vi.fn(),
    updateItemAmount: vi.fn(),
    cancelSubscription: vi.fn(),
    disableInvoiceAutoAdvance: vi.fn(),
    skipOccurrence: vi.fn(),
    pauseCollection: vi.fn(),
    resumeCollection: vi.fn(),
    checkCollection: vi.fn(),
    changeNextDate: vi.fn(),
    endLines: vi.fn(),
  };

  return { rpc, adapter, opId, claimed };
}

test("sends the stored operation once and records only a classified unknown result on transport failure", async () => {
  const deps = worker();

  deps.adapter.createSubscription.mockRejectedValue(
    new Error("private provider data"),
  );
  await runRecurringOperation(deps);

  expect(deps.adapter.createSubscription).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      params: { ...params, recurring_product_id: "prod_A" },
      account: "acct_A",
      idempotencyKey: `rec:${opId}:create_subscription`,
    }),
  );
  expect(deps.rpc).toHaveBeenLastCalledWith("record_recurring_op_result", {
    p_op: opId,
    p_attempt: 2,
    p_res: { result: "unknown", errorCode: "stripe_unconfirmed" },
  });
});

test("tells its caller the provider's answer before it reports it, so an unanswered report cannot hide it", async () => {
  const deps = worker();
  const answered = { result: "unknown", errorCode: "stripe_authentication" };
  const reported: number[] = [];

  const onAnswer = vi.fn(() => {
    reported.push(deps.rpc.mock.calls.length);
  });

  deps.adapter.createSubscription.mockResolvedValue(answered);
  deps.rpc
    .mockReset()
    .mockResolvedValueOnce({ data: deps.claimed, error: null })
    .mockRejectedValueOnce(new Error("no answer"));

  await expect(runRecurringOperation({ ...deps, onAnswer })).rejects.toThrow(
    "no answer",
  );
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith(answered);
  expect(reported).toEqual([1]);
});

test("reserves reporting time and will not send near lease expiry", async () => {
  const deps = worker({ lease_at: new Date(Date.now() + 3000).toISOString() });

  await runRecurringOperation(deps);

  expect(deps.adapter.createSubscription).not.toHaveBeenCalled();
  expect(deps.rpc).toHaveBeenLastCalledWith(
    "record_recurring_op_result",
    expect.objectContaining({
      p_res: { result: "not_performed", errorCode: "lease_budget_spent" },
    }),
  );
});

test.each([
  { overrides: { livemode: true }, error: "livemode" },
  { overrides: { op_id: tenant }, error: "recurring_claim_mismatch" },
  { overrides: { provider_account_id: "" }, error: "provider_account_id" },
])("will not dispatch an inconsistent claim", async ({ overrides, error }) => {
  const deps = worker(overrides);

  await expect(runRecurringOperation(deps)).rejects.toThrow(error);
  expect(deps.adapter.createSubscription).not.toHaveBeenCalled();
  expect(deps.rpc).toHaveBeenCalledOnce();
});

test("returns a terminal replay without invoking any provider method", async () => {
  const deps = worker({ outcome: "already_linked" });

  await expect(runRecurringOperation(deps)).resolves.toMatchObject({
    outcome: "already_linked",
  });
  expect(deps.rpc).toHaveBeenCalledOnce();
  expect(deps.adapter.createSubscription).not.toHaveBeenCalled();
});

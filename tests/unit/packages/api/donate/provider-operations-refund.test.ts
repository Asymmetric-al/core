import { describe, expect, it, vi } from "vitest";
import {
  runProviderOperation,
  type ProviderOperationRpc,
} from "../../../../../packages/api/src/donate/provider-operations/run";
import { createStripePaymentAdapter } from "../../../../../packages/api/src/donate/provider-operations/stripe-adapter";
import {
  answer,
  createStripeProviderFake,
} from "../../../../fixtures/stripe-provider-fake";

const operation = "9c26777f-cd24-4440-abc0-9aa41af32afa",
  intake = "e57f7d8e-5cf1-4e9f-8bc5-9385d2ad30b5";
const account = "acct_staffRefund",
  pi = "pi_staffRefund",
  refund = "re_staffRefund";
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
async function run(
  over: Record<string, unknown> = {},
  response: Record<string, unknown> = {},
) {
  const fake = createStripeProviderFake();
  fake.script(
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
    }),
  );
  const rpc = vi.fn(async (name: string) => ({
    data:
      name === "claim_provider_operation"
        ? { ...claim, ...over }
        : { outcome: "linked" },
    error: null,
  }));
  const result = await runProviderOperation({
    rpc: rpc as ProviderOperationRpc,
    adapter: createStripePaymentAdapter({
      secretKey: "sk_test_provider_fake",
      transport: fake.transport,
    }),
    operationId: operation,
    budgetMs: 45000,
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
    expect(requests[0]!.timeout).toBeLessThan(45000);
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
    expect((await run(over)).requests).toEqual([]);
  });
  it("holds an ambiguous answer for the original operation", async () => {
    const { rpc } = await run({}, { payment_intent: "pi_other" });
    expect(rpc).toHaveBeenLastCalledWith(
      "record_provider_operation_result",
      expect.objectContaining({
        p_result: expect.objectContaining({ result: "unknown" }),
      }),
    );
  });
});

import { describe, expect, it, vi } from "vitest";

import { isCallable } from "../../packages/ui/lib/guards";
import { getQueryClient } from "../../packages/database/providers/query-client";

function getRetryFunction() {
  const retry = getQueryClient().getDefaultOptions().queries?.retry;

  if (!isCallable(retry)) {
    throw new TypeError("Expected queries.retry to be a function.");
  }

  return retry;
}

describe("query provider retry policy", () => {
  const retry = getRetryFunction();

  async function firstRetryDecision(error: unknown) {
    const client = getQueryClient();
    const policy = vi.fn(retry);

    try {
      await expect(
        client.query({
          queryKey: ["retry-policy"],
          queryFn: vi.fn<() => Promise<never>>().mockRejectedValue(error),
          retry: policy,
          retryDelay: 0,
        }),
      ).rejects.toBe(error);
      expect(policy).toHaveBeenCalledExactlyOnceWith(0, error);

      const [result] = policy.mock.results;

      if (result?.type !== "return") {
        throw new Error("The retry policy did not return");
      }

      return result.value;
    } finally {
      client.clear();
    }
  }

  it("does not retry auth status codes", async () => {
    await expect(firstRetryDecision({ status: 401 })).resolves.toBe(false);
    await expect(
      firstRetryDecision({ response: { status: 403 } }),
    ).resolves.toBe(false);
  });

  it("does not retry PostgREST JWT auth error codes", async () => {
    await expect(firstRetryDecision({ code: "PGRST301" })).resolves.toBe(false);
    await expect(firstRetryDecision({ code: "PGRST302" })).resolves.toBe(false);
    await expect(firstRetryDecision({ code: "PGRST303" })).resolves.toBe(false);
  });

  it("does not retry nested auth errors", async () => {
    await expect(
      firstRetryDecision({ cause: { code: "PGRST302" } }),
    ).resolves.toBe(false);
    await expect(
      firstRetryDecision({ error: { code: "PGRST301" } }),
    ).resolves.toBe(false);
  });

  it("retries unknown errors up to three failures", () => {
    expect(retry(0, new Error("network down"))).toBe(true);
    expect(retry(2, new Error("network down"))).toBe(true);
    expect(retry(3, new Error("network down"))).toBe(false);
  });
});

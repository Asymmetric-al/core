import { describe, expect, it, vi } from "vitest";

import {
  DOCUMENTED_CLOSE_REFUSAL,
  closeStripeTestAccount,
} from "../fixtures/stripe-test-account-close";
import type { TestAccountCloseClient } from "../fixtures/stripe-test-account-close";

type Accounts = TestAccountCloseClient["v2"]["core"]["accounts"];

const ACCOUNT_ID = "acct_test_fake";

function stripeError(fields: Record<string, string>) {
  return Object.assign(new Error("Stripe refused the request"), fields);
}

function fakeClient(overrides: Partial<Accounts> = {}) {
  const accounts = {
    retrieve: vi.fn<Accounts["retrieve"]>(async () => ({
      applied_configurations: ["merchant"],
    })),
    close: vi.fn<Accounts["close"]>(async () => ({})),
    ...overrides,
  };

  return { client: { v2: { core: { accounts } } }, accounts };
}

async function closeFailure(
  client: TestAccountCloseClient,
): Promise<Error & { cause?: unknown }> {
  const report = vi.fn<(line: string) => void>();
  let outcome: unknown;

  try {
    await closeStripeTestAccount(client, ACCOUNT_ID, report);
  } catch (error: unknown) {
    outcome = error;
  }

  expect(report).not.toHaveBeenCalled();

  if (!(outcome instanceof Error)) {
    throw new TypeError("expected the close helper to throw an Error");
  }

  return outcome;
}

describe("closeStripeTestAccount with a fake Stripe client", () => {
  it("closes the account with the configurations it retrieved", async () => {
    const { client, accounts } = fakeClient();
    const report = vi.fn<(line: string) => void>();

    await closeStripeTestAccount(client, ACCOUNT_ID, report);

    expect(accounts.retrieve).toHaveBeenCalledWith(ACCOUNT_ID);
    expect(accounts.close).toHaveBeenCalledWith(ACCOUNT_ID, {
      applied_configurations: ["merchant"],
    });
    expect(report).not.toHaveBeenCalled();
  });

  it.each(["code", "rawType"])(
    "reports the documented close refusal (in %s) in one line and does not throw",
    async (field) => {
      const { client } = fakeClient({
        close: vi.fn<Accounts["close"]>(async () => {
          throw stripeError({
            type: "StripeInvalidRequestError",
            [field]: DOCUMENTED_CLOSE_REFUSAL,
            requestId: "req_refused",
          });
        }),
      });

      const report = vi.fn<(line: string) => void>();

      await expect(
        closeStripeTestAccount(client, ACCOUNT_ID, report),
      ).resolves.toBeUndefined();

      expect(report).toHaveBeenCalledOnce();
      const [line] = report.mock.calls[0] ?? [""];
      expect(line).not.toContain("\n");
      expect(line).toContain(ACCOUNT_ID);
      expect(line).toContain(DOCUMENTED_CLOSE_REFUSAL);
      expect(line).toContain("by hand in the Stripe test dashboard");
    },
  );

  it("still fails when the retrieve step carries the refusal code", async () => {
    const original = stripeError({ code: DOCUMENTED_CLOSE_REFUSAL });

    const { client, accounts } = fakeClient({
      retrieve: vi.fn<Accounts["retrieve"]>(async () => {
        throw original;
      }),
    });

    const failure = await closeFailure(client);

    expect(failure.message).toContain("retrieve");
    expect(failure.cause).toBe(original);
    expect(accounts.close).not.toHaveBeenCalled();
  });

  it("names the retrieve step, keeps the error as cause and does not close", async () => {
    const original = stripeError({
      type: "StripeAPIError",
      code: "resource_missing",
      requestId: "req_retrieve",
    });

    const { client, accounts } = fakeClient({
      retrieve: vi.fn<Accounts["retrieve"]>(async () => {
        throw original;
      }),
    });

    const failure = await closeFailure(client);

    expect(failure.message).toContain("retrieve");
    expect(failure.message).not.toContain("close step");
    expect(failure.message).toContain(ACCOUNT_ID);
    expect(failure.message).toContain("type=StripeAPIError");
    expect(failure.message).toContain("code=resource_missing");
    expect(failure.message).toContain("requestId=req_retrieve");
    expect(failure.cause).toBe(original);
    expect(accounts.close).not.toHaveBeenCalled();
  });

  it("names the close step and keeps the error as cause", async () => {
    const original = stripeError({
      type: "StripeInvalidRequestError",
      code: "configs_must_match_to_close",
      requestId: "req_close",
    });

    const { client } = fakeClient({
      close: vi.fn<Accounts["close"]>(async () => {
        throw original;
      }),
    });

    const failure = await closeFailure(client);

    expect(failure.message).toContain("close step");
    expect(failure.message).toContain(ACCOUNT_ID);
    expect(failure.message).toContain("type=StripeInvalidRequestError");
    expect(failure.message).toContain("code=configs_must_match_to_close");
    expect(failure.message).toContain("requestId=req_close");
    expect(failure.cause).toBe(original);
  });

  it("leaves out Stripe fields the error does not carry", async () => {
    const original = new Error("socket hang up");

    const { client } = fakeClient({
      close: vi.fn<Accounts["close"]>(async () => {
        throw original;
      }),
    });

    const failure = await closeFailure(client);

    expect(failure.message).toContain("close step");
    expect(failure.message).not.toContain("undefined");
    expect(failure.message).not.toContain("code=");
    expect(failure.cause).toBe(original);
  });
});

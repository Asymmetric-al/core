import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";

import {
  paymentCheck,
  watchPayment,
} from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-payment";
import type { PaymentCheck } from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-payment";
import { confirmationWords } from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-words";
import { createPaymentStateHandler } from "../../../../packages/api/src/donate/guest/payment-handler";

const check: PaymentCheck = {
  key: "22222222-2222-4222-8222-222222222222",
  intakeId: "33333333-3333-4333-8333-333333333333",
  target: { kind: "missionary", id: "44444444-4444-4444-8444-444444444444" },
  monthly: true,
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("checking collection", () => {
  it.each(["paid", "canceled", "pending", "offline"])(
    "bounds the wait for %s and never sends a payment",
    async (state) => {
      vi.useFakeTimers();

      const times: number[] = [];
      const start = Date.now();
      const report = vi.fn<(state: string, words?: string) => void>();

      const handler = createPaymentStateHandler({
        enabled: () => true,
        resolveActor: async () => null,
        rpc: () => async () => ({
          data: state,
          error: null,
        }),
      });

      vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
        times.push(Date.now() - start);

        if (state === "offline") {
          throw new Error("No connection");
        }

        const headers = new Headers(init.headers);
        headers.set("host", "give.example.test");
        headers.set("x-forwarded-for", "198.51.100.4");

        return await handler(
          new Request(new URL(path, "https://give.example.test"), {
            ...init,
            headers,
          }),
        );
      });
      watchPayment(check, (result) => {
        report(result, confirmationWords(result));
      });
      await vi.advanceTimersByTimeAsync(60_000);

      const settled = state === "paid" || state === "canceled";

      expect(times).toEqual(settled ? [0] : [0, 1000, 3000, 7000, 15_000]);

      const words = {
        paid: "Your gift was received.",
        canceled:
          "This payment was cancelled, so your card wasn't charged. You can start the gift again here.",
      };

      expect(report).toHaveBeenCalledExactlyOnceWith(
        settled ? state : "waiting",
        state === "paid" || state === "canceled"
          ? words[state]
          : "We're still confirming your payment. Please don't pay again. Check again in a few minutes, or check your card or bank statement.",
      );
    },
  );

  it("stops a stalled read at the deadline and ignores a late answer", async () => {
    vi.useFakeTimers();

    const report = vi.fn<(state: string, words?: string) => void>();
    const stalled = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", () => stalled.promise);
    watchPayment(check, report);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(report).toHaveBeenCalledExactlyOnceWith("waiting");
    stalled.resolve(Response.json({ state: "paid" }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(report).toHaveBeenCalledOnce();
  });

  it("stops scheduling after the donor leaves", async () => {
    vi.useFakeTimers();

    const report = vi.fn<(state: string, words?: string) => void>();
    const read = vi.fn(async () => Response.json({ state: "pending" }));
    vi.stubGlobal("fetch", read);

    const stop = watchPayment(check, report);
    await vi.advanceTimersByTimeAsync(500);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(report).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledOnce();
  });
});

describe("naming the payment to check", () => {
  type Attempt = Pick<PaymentCheck, "key" | "target" | "monthly">;

  it("names exactly one reference", () => {
    expectTypeOf<Attempt & { intakeId: string }>().toExtend<PaymentCheck>();
    expectTypeOf<
      Attempt & { paymentIntentId: string }
    >().toExtend<PaymentCheck>();
    expectTypeOf<Attempt>().not.toExtend<PaymentCheck>();
    expectTypeOf<
      Attempt & { intakeId: string; paymentIntentId: string }
    >().not.toExtend<PaymentCheck>();

    const stored = {
      key: check.key,
      clientSecret: "pi_1_secret_abc",
      account: "acct_1",
      publishableKey: "pk_test_1",
      target: check.target,
    };

    const attempt = { key: check.key, target: check.target, monthly: false };

    expect(paymentCheck({ ...stored, intakeId: "i-1" }, "pi_1")).toEqual({
      ...attempt,
      intakeId: "i-1",
    });
    expect(paymentCheck(stored, "pi_1")).toEqual({
      ...attempt,
      paymentIntentId: "pi_1",
    });
    expect(paymentCheck(stored, "pi_1_secret_abc")).toBeNull();
    expect(paymentCheck(stored)).toBeNull();
  });
});

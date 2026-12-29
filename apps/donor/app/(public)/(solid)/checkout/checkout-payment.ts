import { ownApiFetch } from "@asym/database/own-api";
import type { StoredPayment } from "./checkout-gift-key";
import type { CheckoutTarget } from "./checkout-targets";
import { isCheckoutJsonRecord } from "./checkout-words";
import type { PaymentResult } from "./checkout-words";

export type PaymentCheck = {
  key: string;
  target: CheckoutTarget;
  monthly: boolean;
} & ({ intakeId: string } | { paymentIntentId: string });

export function paymentCheck(
  stored: StoredPayment,
  target: CheckoutTarget,
  paymentIntentId?: string,
): PaymentCheck | null {
  const { key, intakeId, anchorDate } = stored;
  const attempt = { key, target, monthly: Boolean(anchorDate) };

  if (intakeId) {
    return { ...attempt, intakeId };
  }

  return paymentIntentId && /^pi_[A-Za-z0-9]+$/.test(paymentIntentId)
    ? { ...attempt, paymentIntentId }
    : null;
}

async function readPayment(check: PaymentCheck, signal: AbortSignal) {
  const response = await ownApiFetch("/api/checkout/config?read=payment", {
    method: "POST",
    cache: "no-store",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      key: check.key,
      ...("intakeId" in check
        ? { intakeId: check.intakeId }
        : { paymentIntentId: check.paymentIntentId }),
      monthly: check.monthly,
      target: check.target,
    }),
    signal,
  });

  const body: unknown = response.ok ? await response.json() : null;

  if (
    isCheckoutJsonRecord(body) &&
    (body.state === "paid" || body.state === "canceled")
  ) {
    return body.state;
  }

  return null;
}

export function watchPayment(
  check: PaymentCheck,
  report: (state: PaymentResult) => void,
) {
  const controller = new AbortController();
  const pauses = [1000, 2000, 4000, 8000];
  let timer: ReturnType<typeof setTimeout> | undefined;

  function stop() {
    controller.abort();
    clearTimeout(timer);
    clearTimeout(deadline);
  }

  function finish(result: PaymentResult) {
    if (!controller.signal.aborted) {
      stop();
      report(result);
    }
  }

  async function ask() {
    const result = await readPayment(check, controller.signal).catch(
      () => null,
    );

    if (controller.signal.aborted) {
      return;
    }

    const pause = pauses.shift();

    if (result || pause === undefined) {
      finish(result ?? "waiting");
    } else {
      timer = setTimeout(() => {
        ask().catch(() => finish("waiting"));
      }, pause);
    }
  }

  const deadline = setTimeout(() => finish("waiting"), 20_000);
  ask().catch(() => finish("waiting"));

  return stop;
}

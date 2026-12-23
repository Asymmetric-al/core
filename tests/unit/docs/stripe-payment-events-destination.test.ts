import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { STRIPE_API_VERSION } from "../../../packages/api/src/stripe/api-version";
import {
  DEFERRED_EVENT_TYPES,
  INVOICE_EVENT_TYPES,
  PAYMENT_METHOD_EVENT_TYPES,
  SUBSCRIPTION_EVENT_TYPES,
} from "../../../packages/api/src/stripe/payment-event-types";

const ONE_TIME_GIFT_EVENT_TYPES = [
  "payment_intent.succeeded",
  "payment_intent.payment_failed",
  "payment_intent.processing",
  "payment_intent.canceled",
];

function webhookSection(): string {
  const guide = readFileSync(
    new URL("../../../docs/ops/environments.md", import.meta.url),
    "utf-8",
  );

  const begin = guide.indexOf("### 5.5 Stripe webhooks (test mode)");
  const end = guide.indexOf("### 5.6 ", begin);

  expect(begin).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(begin);

  return guide.slice(begin, end);
}

describe("environments guide: the payment-events Stripe destination", () => {
  it("names every event type the payment-events endpoint acts on", () => {
    const section = webhookSection();

    const acted = [
      ...ONE_TIME_GIFT_EVENT_TYPES,
      ...INVOICE_EVENT_TYPES,
      ...SUBSCRIPTION_EVENT_TYPES,
      ...PAYMENT_METHOD_EVENT_TYPES,
      ...DEFERRED_EVENT_TYPES,
    ];

    const missing = acted.filter((type) => !section.includes(`\`${type}\``));

    expect(missing).toEqual([]);
  });

  it("names the API version the server pins", () => {
    expect(webhookSection()).toContain(`\`${STRIPE_API_VERSION}\``);
  });
});

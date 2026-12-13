import { existsSync, readFileSync } from "node:fs";

import { expect, it } from "vitest";

it("keeps the legacy tenant credential client out of billing, refunds, and finance reads", () => {
  const api = new URL("../../src/", import.meta.url);
  expect(existsSync(new URL("stripe/tenant-client.ts", api))).toBe(false);

  for (const file of [
    "admin/contribution-operations/provider-dashboard.ts",
    "admin/contribution-operations/refunds.ts",
    "admin/contribution-operations/pending-refund-sweep.ts",
    "stripe/refunds.ts",
    "donor-portal/billing.ts",
  ]) {
    expect(readFileSync(new URL(file, api), "utf-8")).not.toMatch(
      /stripe_secret_key|resolveTenantStripe|loadTenantStripeSecretKey|createStripeClient/,
    );
  }
});

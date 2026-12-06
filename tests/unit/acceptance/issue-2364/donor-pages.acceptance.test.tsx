import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

const checkout = "apps/donor/app/(public)/(solid)/checkout/checkout-client.tsx";
it("#2364 criterion 6: the checkout config read takes only the publishable key, the connected account, the way back and the recipient's public name (AL-2681 part C item 48), and from a refusal only its code and the organization's website for the guest link (AL-2671) [S]", () => {
  const source = readFileSync(checkout, "utf8");
  const start = source.indexOf(
    "askGiving(link.target, props.surface, sourceSiteId)",
  );
  const end = source.indexOf("const stripePromise");
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const read = source.slice(start, end);
  expect(read).toContain("setConfig(");
  expect([...new Set(read.match(/body\.[a-zA-Z_]+/g))].sort()).toEqual([
    "body.connectedAccountId",
    "body.error",
    "body.guestGivingHost",
    "body.publishableKey",
    "body.recipientName",
    "body.wayBackHost",
  ]);
  expect(
    read
      .replaceAll('"no_donor_account"', '""')
      .replaceAll('"donor_account"', '""'),
  ).not.toMatch(/designations|donor|missionaries|funds/);
});

import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

const checkout = "apps/donor/app/(public)/(solid)/checkout/checkout-client.tsx";
it("#2364 criterion 6: the checkout config read takes only the publishable key, the connected account, the way back and the recipient's public name (AL-2681 part C item 48), and from a refusal only its code and the organization's website for the guest link (AL-2671) [S]", () => {
  const source = readFileSync(checkout, "utf8");
  const read = source.slice(
    source.indexOf('ownApiFetch("/api/checkout/config"'),
    source.indexOf("const stripePromise"),
  );
  expect(read).toContain("setConfig(");
  expect([...new Set(read.match(/body\.[a-zA-Z_]+/g))].sort()).toEqual([
    "body.connectedAccountId",
    "body.error",
    "body.guestGivingHost",
    "body.publishableKey",
    "body.recipientName",
    "body.wayBackHost",
  ]);
  expect(read.replace(/"[^"]*"/g, '""')).not.toMatch(
    /designations|donor|missionaries|funds/,
  );
});

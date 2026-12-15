import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";

import { digestGiftInputs } from "../../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key";

it("never resumes a one-time confirmation for otherwise identical monthly terms", async () => {
  const once = {
    lines: [{ fundId: randomUUID(), amountCents: 2500 }],
    coverFees: false,
    isAnonymous: false,
    surface: "website",
    mode: "guest" as const,
    contact: { email: "donor@example.test" },
    sourceSiteId: null,
  };
  const monthly = { ...once, monthly: true };

  expect(await digestGiftInputs(monthly)).not.toBe(await digestGiftInputs(once));
});

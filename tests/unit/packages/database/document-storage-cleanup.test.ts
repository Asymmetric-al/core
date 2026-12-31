// @vitest-environment jsdom
import { beforeEach, describe, expect, it, test } from "vitest";

import {
  giftKeyFor,
  heldGiftKeys,
  rememberedPayment,
  rememberPayment,
} from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key";
import type { GiftKeyInputs } from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key";
import { clearScopedBrowserStorage } from "../../../../packages/database/document-storage-cleanup";

const GIFT: Omit<GiftKeyInputs, "mode"> = {
  lines: [
    { fundId: "11111111-1111-4111-8111-111111111111", amountCents: 2500 },
  ],
  coverFees: false,
  isAnonymous: false,
  surface: "website",
  contact: { email: "donor@example.test" },
  sourceSiteId: null,
};

const payment = (key: string, mode: "guest" | "signed_in") => ({
  key,
  clientSecret: `cs_${mode}`,
  account: "acct_1",
  publishableKey: "pk_test",
  target: null,
  mode,
});

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("AL-2671 N6 part 3f: the scoped storage clean-up and the checkout's records", () => {
  it("removes signed-in gift keys and the signed-in payment, and keeps guest keys and the guest payment", async () => {
    const signedIn = await giftKeyFor(
      { ...GIFT, mode: "signed_in" },
      window.localStorage,
      1000,
      () => "signed-in-key",
    );

    const guest = await giftKeyFor(
      { ...GIFT, mode: "guest" },
      window.localStorage,
      1000,
      () => "guest-key",
    );

    rememberPayment(window.sessionStorage, payment(signedIn.key, "signed_in"));

    clearScopedBrowserStorage({ liveOwner: null });
    expect(heldGiftKeys(window.localStorage)).toEqual([guest.key]);
    expect(rememberedPayment(window.sessionStorage)).toBeNull();

    rememberPayment(window.sessionStorage, payment(guest.key, "guest"));
    clearScopedBrowserStorage({ liveOwner: null });
    expect(heldGiftKeys(window.localStorage)).toEqual([guest.key]);
    expect(rememberedPayment(window.sessionStorage)?.key).toBe(guest.key);
  });

  it("with another donor signed in, removes only the leaving session's signed-in keys", () => {
    for (const [name, key, owner] of [
      ["a", "key-a", "sig-a"],
      ["b", "key-b", "sig-b"],
    ] as const) {
      window.localStorage.setItem(
        `asym.checkout.gift-key.v3:${name}`,
        JSON.stringify({
          key,
          at: 1,
          handedOut: true,
          known: false,
          target: null,
          mode: "signed_in",
          owner,
        }),
      );
    }

    clearScopedBrowserStorage({ owner: "sig-a", liveOwner: "sig-b" });

    expect(heldGiftKeys(window.localStorage)).toEqual(["key-b"]);
  });
});

test.each([true, false])(
  "clears every Web Studio confirmation when retiring a scope (explicit sign-out %s)",
  (explicitSignOut) => {
    const storage = window.sessionStorage;
    storage.setItem("web-studio-confirmation:first:page", "first");
    storage.setItem("web-studio-confirmation:second:menu", "second");
    storage.setItem("web-studio-confirmation-preference", "keep");
    clearScopedBrowserStorage({ liveOwner: null, explicitSignOut });
    expect(storage).toHaveLength(1);
    expect(storage.getItem("web-studio-confirmation-preference")).toBe("keep");
  },
);

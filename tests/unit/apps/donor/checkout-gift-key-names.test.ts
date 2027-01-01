import { describe, expect, it } from "vitest";

import {
  createGiftBook,
  GIFT_KEY_PREFIX,
  rememberPayment,
} from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key";

import type {
  GiftKeyInputs,
  GiftLocks,
} from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key";

function memoryStorage() {
  const items = new Map<string, string>();

  return {
    items,
    getItem: (name: string) => items.get(name) ?? null,
    setItem: (name: string, value: string) => {
      items.set(name, value);
    },
    removeItem: (name: string) => {
      items.delete(name);
    },
    key: (index: number) => [...items.keys()][index] ?? null,
    get length() {
      return items.size;
    },
  };
}

function recordingLocks(): GiftLocks & { names: string[] } {
  const names: string[] = [];

  return {
    names,
    request: async (name, _options, whileHeld) => {
      names.push(name);
      await whileHeld({ name });
    },
  };
}

const FUND = "11111111-1111-4111-8111-111111111111";
const OTHER_FUND = "22222222-2222-4222-8222-222222222222";
const SCOPE = `user:owner-1|fund:${FUND}`;

const guestGift: GiftKeyInputs = {
  lines: [{ fundId: FUND, amountCents: 2500 }],
  coverFees: false,
  isAnonymous: false,
  surface: "website",
  mode: "guest",
  contact: { email: "gail@example.test", firstName: "Gail", lastName: "Guest" },
  sourceSiteId: null,
};

const payment = (target: { kind: "fund" | "missionary"; id: string }) => ({
  key: "paid-key",
  digest: "an earlier gift's digest",
  clientSecret: "pi_1_secret_x",
  account: "acct_1",
  publishableKey: "pk_test_1",
  checkoutOwner: "user:owner-1",
  target,
});

describe("the checkout's gift-key book names its locks and records exactly as before", () => {
  it("a signed-in gift asks for the sending lock named for its scope", async () => {
    const locks = recordingLocks();
    const book = createGiftBook({ locks, events: null });

    const outcome = await book.beginSending(
      memoryStorage(),
      "gift-key-1",
      SCOPE,
      null,
    );

    expect(locks.names).toEqual([`asym.checkout.sending:${SCOPE}`]);
    expect(outcome).toBe("unstorable");
  });

  it.each([
    ["no digest", undefined, `${GIFT_KEY_PREFIX}held:gift-key-2`],
    ["an empty digest", "", `${GIFT_KEY_PREFIX}held:gift-key-2`],
    ["a digest", "digest-2", `${GIFT_KEY_PREFIX}digest-2`],
  ])(
    "verifying the owner of a gift with %s records it under its own slot and lock",
    async (_case, digest, slot) => {
      const locks = recordingLocks();
      const shared = memoryStorage();
      const book = createGiftBook({ locks, events: null });
      await book.verifyOwner(
        shared,
        "gift-key-2",
        SCOPE,
        null,
        "owner-1",
        () => false,
        digest,
      );
      expect(locks.names).toEqual([slot]);
      expect([...shared.items.keys()]).toEqual([slot]);
      expect(JSON.parse(shared.items.get(slot) ?? "null")).toMatchObject({
        key: "gift-key-2",
        target: SCOPE,
        mode: "signed_in",
        owner: "owner-1",
        handedOut: true,
        sending: false,
        known: false,
      });
    },
  );

  it("a payment remembered for the same owner and target but another gift counts as a different gift", async () => {
    const tab = memoryStorage();
    rememberPayment(tab, payment({ kind: "fund", id: FUND }));
    const book = createGiftBook({ locks: recordingLocks(), events: null });
    await expect(
      book.holdsDifferentGift(memoryStorage(), tab, SCOPE, guestGift),
    ).resolves.toBe(true);
  });

  it.each([
    ["another fund", { kind: "fund" as const, id: OTHER_FUND }],
    [
      "a missionary with the fund's id",
      { kind: "missionary" as const, id: FUND },
    ],
  ])(
    "a payment remembered for %s does not count as a different gift for this scope",
    async (_case, target) => {
      const tab = memoryStorage();
      rememberPayment(tab, payment(target));
      const book = createGiftBook({ locks: recordingLocks(), events: null });
      await expect(
        book.holdsDifferentGift(memoryStorage(), tab, SCOPE, guestGift),
      ).resolves.toBe(false);
    },
  );

  it("AL-2681: signed-in gift claims distinguish legal name edits so retries after fixing a typo take a fresh key", async () => {
    const shared = memoryStorage();
    const tab = memoryStorage();

    const book = createGiftBook({
      locks: recordingLocks(),
      events: null,
      settleMs: 0,
    });

    const base: GiftKeyInputs = {
      lines: [{ fundId: FUND, amountCents: 2500 }],
      coverFees: false,
      isAnonymous: false,
      surface: "donor_account",
      mode: "signed_in",
      contact: {
        email: "dana@example.test",
        firstName: "Ada",
        lastName: "Lovelace",
      },
      sourceSiteId: null,
    };

    const first = await book.claim(base, shared, {
      tab,
      target: SCOPE,
      owner: "session-1",
    });

    const same = await book.claim(base, shared, {
      tab,
      target: SCOPE,
      owner: "session-1",
    });

    const edited = await book.claim(
      {
        ...base,
        contact: {
          email: "dana@example.test",
          firstName: "Grace",
          lastName: "Hopper",
        },
      },
      shared,
      {
        tab,
        target: SCOPE,
        owner: "session-1",
      },
    );

    expect(first.state).toBe("held");
    expect(same.state).toBe("held");
    expect(edited.state).toBe("held");

    if (
      first.state !== "held" ||
      same.state !== "held" ||
      edited.state !== "held"
    ) {
      throw new Error("expected held claims");
    }

    expect(same.key).toBe(first.key);
    expect(edited.key).not.toBe(first.key);
    expect(edited.digest).not.toBe(first.digest);
  });

  it("AL-2681: does not reuse a known legacy email-only record after a legal name edit, while an unresolved legacy record still reconciles", async () => {
    const emailOnly: GiftKeyInputs = {
      lines: [{ fundId: FUND, amountCents: 2500 }],
      coverFees: false,
      isAnonymous: false,
      surface: "donor_account",
      mode: "signed_in",
      contact: { email: "dana@example.test" },
      sourceSiteId: null,
    };

    const withName: GiftKeyInputs = {
      ...emailOnly,
      contact: {
        email: "dana@example.test",
        firstName: "Ada",
        lastName: "Lovelace",
      },
    };

    const sharedKnown = memoryStorage();
    const tabKnown = memoryStorage();

    const knownBook = createGiftBook({
      locks: recordingLocks(),
      events: null,
      settleMs: 0,
    });

    const declined = await knownBook.claim(emailOnly, sharedKnown, {
      tab: tabKnown,
      target: SCOPE,
      owner: "session-1",
    });

    expect(declined.state).toBe("held");

    if (declined.state !== "held") {
      throw new Error("expected held claim");
    }

    await expect(
      knownBook.markHandedOut(sharedKnown, declined.key),
    ).resolves.toBe(true);
    rememberPayment(tabKnown, {
      key: declined.key,
      digest: declined.digest,
      clientSecret: "pi_declined_secret_x",
      account: "acct_1",
      publishableKey: "pk_test_1",
      checkoutOwner: "user:owner-1",
      target: { kind: "fund", id: FUND },
      mode: "signed_in",
      owner: "session-1",
    });
    await knownBook.markKnown(sharedKnown, declined.key);

    const freshAfterDecline = await knownBook.claim(withName, sharedKnown, {
      tab: tabKnown,
      target: SCOPE,
      owner: "session-1",
    });

    expect(freshAfterDecline.state).toBe("held");

    if (freshAfterDecline.state !== "held") {
      throw new Error("expected held claim");
    }

    expect(freshAfterDecline.reused).toBe(false);
    expect(freshAfterDecline.key).not.toBe(declined.key);
    expect(freshAfterDecline.digest).not.toBe(declined.digest);

    const sharedUnresolved = memoryStorage();
    const tabUnresolved = memoryStorage();

    const unresolvedBook = createGiftBook({
      locks: recordingLocks(),
      events: null,
      settleMs: 0,
    });

    const pending = await unresolvedBook.claim(emailOnly, sharedUnresolved, {
      tab: tabUnresolved,
      target: SCOPE,
      owner: "session-1",
    });

    expect(pending.state).toBe("held");

    if (pending.state !== "held") {
      throw new Error("expected held claim");
    }

    await expect(
      unresolvedBook.markHandedOut(sharedUnresolved, pending.key),
    ).resolves.toBe(true);
    unresolvedBook.release(pending.key);

    const reconciled = await unresolvedBook.claim(withName, sharedUnresolved, {
      tab: tabUnresolved,
      target: SCOPE,
      owner: "session-1",
    });

    expect(reconciled.state).toBe("held");

    if (reconciled.state !== "held") {
      throw new Error("expected held claim");
    }

    expect(reconciled.reused).toBe(true);
    expect(reconciled.key).toBe(pending.key);
    expect(reconciled.digest).toBe(pending.digest);
  });
});

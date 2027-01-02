import {
  assert,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { z } from "zod";

import { readdirSync, readFileSync } from "node:fs";
import nodePath from "node:path";

import {
  canRestoreHeldPayment,
  createGiftBook,
  digestGiftInputs,
  forgetGiftKey,
  forgetPageGifts,
  giftKeyFor,
  GIFT_KEY_PREFIX,
  rememberedPayment,
  rememberPayment,
} from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key";
import type {
  GiftKeyInputs,
  GiftLocks,
} from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key";
import { USD_GIFT_BOUNDS_CENTS } from "../../../../packages/api/src/donate/fee-policy";
import {
  checkoutPath,
  checkoutSurface,
  giftHandOffHref,
  parseTypedAmount,
  readCheckoutLink,
  wayBackHref,
} from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-targets";
import {
  amountBounds,
  CHECKOUT_WORDS,
  intakeRefusalWords,
  notStoredWords,
  paymentPhase,
  paymentStateNotice,
  paymentStatusOf,
} from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-words";

const FUND = "11111111-1111-4111-8111-111111111111";
const WORKER = "22222222-2222-4222-8222-222222222222";
const SITE = "33333333-3333-4333-8333-333333333333";

function memory() {
  const store = new Map<string, string>();

  return {
    store,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  };
}

const HOUR = 60 * 60 * 1000;

beforeEach(() => forgetPageGifts());

function storeWith(refuse: (write: number) => boolean) {
  const base = memory();
  let writes = 0;

  return {
    store: base.store,
    getItem: base.getItem,
    removeItem: base.removeItem,
    key: base.key,
    setItem: (k: string, v: string) => {
      writes += 1;

      if (refuse(writes)) {
        throw new DOMException(
          "The quota has been exceeded.",
          "QuotaExceededError",
        );
      }

      base.setItem(k, v);
    },
    get length() {
      return base.store.size;
    },
  };
}

function laggingTabs(lag: number) {
  const truth = new Map<string, string>();
  const caches: Map<string, string>[] = [];

  const deliver = (from: Map<string, string>, k: string) => {
    for (const other of caches) {
      if (other !== from) {
        setTimeout(() => {
          const now = truth.get(k);

          if (now === undefined) {
            other.delete(k);
          } else {
            other.set(k, now);
          }
        }, lag);
      }
    }
  };

  return () => {
    const cache = new Map(truth);
    caches.push(cache);

    return {
      getItem: (k: string) => cache.get(k) ?? null,
      setItem: (k: string, v: string) => {
        cache.set(k, v);
        truth.set(k, v);
        deliver(cache, k);
      },
      removeItem: (k: string) => {
        cache.delete(k);
        truth.delete(k);
        deliver(cache, k);
      },
      key: (i: number) => [...cache.keys()][i] ?? null,
      get length() {
        return cache.size;
      },
    };
  };
}

function lockManager(): GiftLocks & { held: Set<string> } {
  const held = new Set<string>();
  const waiting = new Map<string, (() => void)[]>();

  return {
    held,
    async request(name, options, onGrant) {
      if (held.has(name)) {
        if (options.ifAvailable) {
          await onGrant(null);

          return;
        }

        await new Promise<void>((resolve) => {
          waiting.set(name, [...(waiting.get(name) ?? []), resolve]);
        });
      }

      held.add(name);

      try {
        await onGrant({ name });
      } finally {
        held.delete(name);
        const queue = waiting.get(name) ?? [];
        const wakeWaiter = queue.shift();
        waiting.set(name, queue);
        wakeWaiter?.();
      }
    },
  };
}

const settled = (ms = 0) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const inputs = (over: Partial<GiftKeyInputs> = {}): GiftKeyInputs => ({
  lines: [{ fundId: FUND, amountCents: 2500 }],
  coverFees: false,
  isAnonymous: false,
  surface: "website",
  mode: "guest",
  contact: { email: "gail@example.test", firstName: "Gail", lastName: "Guest" },
  sourceSiteId: null,
  ...over,
});

describe("AL-2681 PR 2b: the checkout's words (the coordinator's approved sentences)", () => {
  it.each([
    [
      { status: 503, error: "giving_unavailable" },
      "Giving here is unavailable right now. Nothing was charged.",
    ],
    [{ status: 503, error: "payment_not_started" }, CHECKOUT_WORDS.notStarted],
    [{ status: 400, error: "challenge_required" }, CHECKOUT_WORDS.challenge],
    [{ status: 400, error: "challenge_failed" }, CHECKOUT_WORDS.challenge],
    [{ status: 401, error: "sign_in_required" }, CHECKOUT_WORDS.signInRequired],
    [
      { status: 400, error: "lines_span_entities" },
      CHECKOUT_WORDS.linesSpanEntities,
    ],
    [{ status: 400, error: "target_not_found" }, CHECKOUT_WORDS.targetNotFound],
    [
      { status: 400, error: "contact_required" },
      CHECKOUT_WORDS.contactRequired,
    ],
    [
      { status: 400, error: "reserved_fund_line" },
      CHECKOUT_WORDS.detailsRefused,
    ],
    [
      { status: 400, error: "client_key_invalid" },
      CHECKOUT_WORDS.detailsRefused,
    ],
    [
      { status: 400, error: "source_site_not_admitted" },
      CHECKOUT_WORDS.detailsRefused,
    ],
    [
      { status: 400, error: "fee_cover_out_of_range" },
      CHECKOUT_WORDS.detailsRefused,
    ],
    [{ status: 400, error: "invalid_request" }, CHECKOUT_WORDS.detailsRefused],
    [{ status: 400, error: "actor_not_admitted" }, CHECKOUT_WORDS.actorRefused],
    [{ status: 400, error: "actor_required" }, CHECKOUT_WORDS.actorRefused],
    [
      { status: 409, error: "idempotency_key_reused" },
      CHECKOUT_WORDS.keyReused,
    ],
    [{ status: 409, error: "gift_closed" }, CHECKOUT_WORDS.giftClosed],
    [
      { status: 409, error: "gift_already_completed" },
      "A gift with these details was already received, so nothing was charged this time. Choose Give again to make another gift.",
    ],
    [
      { status: 429, error: "too_many_requests", bucket: "address" },
      CHECKOUT_WORDS.addressBucket,
    ],
    [
      { status: 429, error: "too_many_requests", bucket: "person" },
      CHECKOUT_WORDS.personBucket,
    ],
  ])("%j reads its sentence", (refusal, words) => {
    expect(intakeRefusalWords(refusal)).toBe(words);
  });

  it("amount_out_of_range shows the bounds the server sent, in the currency the server names, and types no figure of its own", () => {
    expect(
      intakeRefusalWords({
        status: 400,
        error: "amount_out_of_range",
        minCents: 50,
        maxCents: 99_999_999,
        currency: "usd",
      }),
    ).toBe(
      "Online gifts must be between $0.50 and $999,999.99. Your card wasn't charged.",
    );
    expect(
      intakeRefusalWords({
        status: 400,
        error: "amount_out_of_range",
        minCents: 100,
        maxCents: 2000,
        currency: "cad",
      }),
    ).toBe(
      "Online gifts must be between CA$1.00 and CA$20.00. Your card wasn't charged.",
    );
    expect(
      intakeRefusalWords({
        status: 400,
        error: "amount_out_of_range",
        minCents: 100,
        maxCents: 2000,
      }),
    ).toBe(CHECKOUT_WORDS.detailsRefused);
  });

  it("the intake's unavailable sentence says we could not confirm when this browser already held the gift's key (closing round Q5)", () => {
    expect(
      intakeRefusalWords({ status: 503, error: "giving_unavailable" }, true),
    ).toBe(
      "Giving here is unavailable right now, and we could not confirm what happened to your payment. Check your card or bank statement before you give again.",
    );
  });

  it("the claim offer is conditional on verification and payment outcomes promise no match or receipt", () => {
    const { claimOffer, ...paymentWords } = CHECKOUT_WORDS;
    expect(claimOffer).toBe("Verify your email to claim your giving history.");

    for (const text of Object.values(paymentWords)) {
      expect(text).not.toMatch(
        /receipt|matched|added to your account|claim your giving history/i,
      );
    }

    expect(CHECKOUT_WORDS.keyReused).not.toContain("Your card wasn't charged");
    expect(CHECKOUT_WORDS.received).toBe("Your gift was received.");
  });

  it("a payment's state reads its sentence: browser success waits for Core, declined only of a card that was tried", () => {
    expect(paymentStateNotice({ status: "succeeded" })).toEqual({
      tone: "info",
      text: CHECKOUT_WORDS.pending,
    });
    expect(paymentStateNotice({ status: "processing" }).text).toBe(
      CHECKOUT_WORDS.pending,
    );
    expect(
      paymentStateNotice({
        status: "requires_payment_method",
        last_payment_error: { code: "card_declined", type: "card_error" },
      }).text,
    ).toBe(CHECKOUT_WORDS.declined);
    expect(
      paymentStateNotice({
        status: "requires_payment_method",
        last_payment_error: null,
      }).text,
    ).toBe(CHECKOUT_WORDS.notStarted);
    expect(paymentStateNotice({ status: "requires_confirmation" }).text).toBe(
      CHECKOUT_WORDS.notStarted,
    );
    expect(paymentStateNotice({ status: "requires_action" }).text).toBe(
      "Your bank's card check wasn't finished, so your card wasn't charged. You can try again.",
    );
    expect(
      paymentStateNotice({
        status: "requires_payment_method",
        last_payment_error: {
          code: "payment_intent_authentication_failure",
          type: "card_error",
        },
      }).text,
    ).toBe(CHECKOUT_WORDS.cancelled);
    expect(paymentStateNotice({ status: "canceled" }).text).toBe(
      "This payment was cancelled, so your card wasn't charged. You can start the gift again here.",
    );
    expect(paymentPhase("canceled")).toBe("canceled");
  });

  it.each([
    ["requires_capture", "requires_capture"],
    ["a_status_added_later", "unknown"],
    ["", "unknown"],
  ])("never calls a payment in the provider state '%s' unpaid", (raw, read) => {
    const status = paymentStatusOf(raw);
    expect(status).toBe(read);
    expect(paymentPhase(status)).toBe("may_be_paid");
    expect(paymentStateNotice({ status }).text).toBe(
      CHECKOUT_WORDS.stillConfirming,
    );
  });
});

describe("AL-2681 PR 2b, the inventory ruling 6 and fix round X4: one key for each gift across the browser's tabs", () => {
  it("two tabs with the same gift send the same key; another amount, fee choice or anonymity makes a new one", async () => {
    const shared = memory();
    let n = 0;
    const next = () => `key-${(n += 1)}`;
    const first = await giftKeyFor(inputs(), shared, 1000, next);
    expect(first).toEqual({ key: "key-1", reused: false });
    await expect(giftKeyFor(inputs(), shared, 2000, next)).resolves.toEqual({
      key: "key-1",
      reused: true,
    });

    const amount = await giftKeyFor(
      inputs({ lines: [{ fundId: FUND, amountCents: 3000 }] }),
      shared,
      3000,
      next,
    );

    expect(amount.key).not.toBe("key-1");
  });

  it("the key covers the contact as the server normalises it, the mode and the source Site", async () => {
    const shared = memory();
    let n = 0;
    const next = () => `key-${(n += 1)}`;
    const base = (await giftKeyFor(inputs(), shared, 1000, next)).key;

    const same = await giftKeyFor(
      inputs({
        contact: {
          email: "  GAIL@Example.test ",
          firstName: " Gail ",
          lastName: "Guest",
        },
      }),
      shared,
      1000,
      next,
    );

    expect(same.key).toBe(base);

    for (const changed of [
      inputs({ contact: { email: "gail@example.org" } }),
      inputs({ contact: { email: "gail@example.test", firstName: "Gale" } }),
      inputs({ mode: "signed_in" }),
      inputs({ sourceSiteId: SITE }),
    ]) {
      expect((await giftKeyFor(changed, shared, 1000, next)).key).not.toBe(
        base,
      );
    }
  });

  it("the shared store keeps one key for each gift: a second gift does not take the first's key, and the first gift's key comes back", async () => {
    const shared = memory();
    let n = 0;
    const next = () => `key-${(n += 1)}`;
    const first = (await giftKeyFor(inputs(), shared, 1000, next)).key;

    const other = (
      await giftKeyFor(
        inputs({ lines: [{ missionaryId: WORKER, amountCents: 2500 }] }),
        shared,
        2000,
        next,
      )
    ).key;

    expect(other).not.toBe(first);
    expect((await giftKeyFor(inputs(), shared, 3000, next)).key).toBe(first);
  });

  it("forgetting a key removes only that key; nothing personal is stored", async () => {
    const shared = memory();
    const tab = memory();
    let n = 0;
    const next = () => `key-${(n += 1)}`;
    const first = (await giftKeyFor(inputs(), shared, 1000, next)).key;

    const other = (
      await giftKeyFor(
        inputs({ lines: [{ missionaryId: WORKER, amountCents: 2500 }] }),
        shared,
        1000,
        next,
      )
    ).key;

    await forgetGiftKey(shared, first);
    expect((await giftKeyFor(inputs(), shared, 1000, next)).key).not.toBe(
      first,
    );
    expect(
      (
        await giftKeyFor(
          inputs({ lines: [{ missionaryId: WORKER, amountCents: 2500 }] }),
          shared,
          1000,
          next,
        )
      ).key,
    ).toBe(other);

    for (const [name, value] of shared.store) {
      expect(`${name} ${value}`).not.toMatch(/@|Gail|Guest|example/);
    }

    rememberPayment(tab, {
      key: first,
      clientSecret: "pi_1_secret_x",
      account: "acct_1",
      publishableKey: "pk_test_1",
      target: { kind: "fund", id: FUND },
    });
    expect(rememberedPayment(tab)).toMatchObject({
      clientSecret: "pi_1_secret_x",
      target: { kind: "fund", id: FUND },
    });
  });
});

describe("AL-2681 part C item 51: a gift's key is kept until its outcome is known, and two tabs writing at one instant lose no key", () => {
  it("hours or days later, the same gift still sends the same key: no window drops a key whose outcome is unknown", async () => {
    const shared = memory();
    let n = 0;
    const next = () => `key-${(n += 1)}`;
    const first = (await giftKeyFor(inputs(), shared, 1000, next)).key;

    for (const later of [31 * 60 * 1000, 6 * HOUR, 3 * 24 * HOUR]) {
      await expect(
        giftKeyFor(inputs(), shared, 1000 + later, next),
      ).resolves.toEqual({
        key: first,
        reused: true,
      });
    }
  });

  it("two tabs that read the store before either writes, each making another gift's key: both keys are kept", async () => {
    const shared = memory();
    const before = new Map(shared.store);

    const secondTab = {
      ...shared,
      getItem: (k: string) => before.get(k) ?? null,
    };

    let n = 0;
    const next = () => `key-${(n += 1)}`;
    const first = (await giftKeyFor(inputs(), shared, 1000, next)).key;

    const other = inputs({
      lines: [{ missionaryId: WORKER, amountCents: 2500 }],
    });

    const second = (await giftKeyFor(other, secondTab, 1000, next)).key;
    expect(second).not.toBe(first);
    await expect(giftKeyFor(inputs(), shared, 2000, next)).resolves.toEqual({
      key: first,
      reused: true,
    });
    await expect(giftKeyFor(other, shared, 2000, next)).resolves.toEqual({
      key: second,
      reused: true,
    });
  });
});

describe("AL-2681 part C item 52: a key is marked once a payment was handed out for it, and every tab reads the mark", () => {
  it("a key no payment was handed out for is unmarked; once marked, another tab's read of the store says so, and other gifts stay unmarked", async () => {
    const shared = memory();
    const locks = lockManager();
    const tabA = createGiftBook({ locks, events: null, settleMs: 0 });
    const tabB = createGiftBook({ locks, events: null, settleMs: 0 });
    const first = await tabA.claim(inputs(), shared, { newKey: () => "k1" });

    if (first.state !== "held") {
      throw new Error(first.state);
    }

    const other = await tabA.claim(
      inputs({ lines: [{ missionaryId: WORKER, amountCents: 2500 }] }),
      shared,
      { newKey: () => "k2" },
    );

    if (other.state !== "held") {
      throw new Error(other.state);
    }

    expect(tabB.mayHavePayment(shared, "k1")).toBe(false);
    await expect(tabA.markHandedOut(shared, "k1")).resolves.toBe(true);
    expect(tabB.mayHavePayment(shared, "k1")).toBe(true);
    expect(tabB.mayHavePayment(shared, "k2")).toBe(false);
  });
});

describe("AL-695: the organization's words are no part of what recognizes a gift", () => {
  const statement = (digest: string) => ({
    missionary: true as const,
    digest: digest.repeat(64),
    lines: [1],
  });

  const FIRST = [statement("a")];
  const LATER = [statement("b")];

  it("requires a read started after the latest guest refusal, even on a tab that read an earlier one", async () => {
    const shared = memory();
    const locks = lockManager();
    const open = () => createGiftBook({ locks, events: null, settleMs: 0 });
    const first = open();
    const other = open();
    await first.claim(inputs(), shared, {
      newKey: () => "k1",
      fundTerms: FIRST,
    });
    expect(first.dropTerms(shared, "k1")).toBe(true);
    first.release("k1");
    const earlier = other.guestTermsRefusals(shared);
    await expect(
      first.claim(inputs(), shared, {
        fundTerms: LATER,
        reviewedRefusals: first.guestTermsRefusals(shared),
      }),
    ).resolves.toMatchObject({ state: "held", key: "k1", fundTerms: LATER });
    expect(first.dropTerms(shared, "k1")).toBe(true);
    first.release("k1");
    await expect(
      other.claim(inputs(), shared, {
        fundTerms: [],
        reviewedRefusals: earlier,
      }),
    ).resolves.toMatchObject({ state: "terms_changed" });
    expect(other.holds("k1")).toBe(false);
    await expect(
      first.claim(inputs(), shared, {
        fundTerms: [],
        reviewedRefusals: first.guestTermsRefusals(shared),
      }),
    ).resolves.toMatchObject({ state: "held", key: "k1", fundTerms: [] });
    expect(other.guestTermsRefusals(shared).size).toBe(0);
  });

  it.each([false, true])(
    "rechecks a refusal received by the other fee choice after this tab claimed the gift (fees %s)",
    async (coverFees) => {
      const shared = memory();
      const locks = lockManager();
      const open = () => createGiftBook({ locks, events: null, settleMs: 0 });
      const first = open();
      const other = open();
      const current = inputs({ coverFees });
      const previous = inputs({ coverFees: !coverFees });
      await first.claim(previous, shared, {
        newKey: () => "k1",
        fundTerms: FIRST,
      });
      const reviewedRefusals = other.guestTermsRefusals(shared);
      await other.claim(current, shared, {
        newKey: () => "k2",
        fundTerms: FIRST,
        reviewedRefusals,
      });
      expect(first.dropTerms(shared, "k1", true)).toBe(true);
      first.release("k1");
      await expect(
        other.beginSending(shared, "k2", null, null),
      ).resolves.toEqual({ state: "terms_changed", key: "k1" });
      expect(other.mayHavePayment(shared, "k2")).toBe(false);
      other.release("k2");

      await other.claim(current, shared, {
        fundTerms: [],
        reviewedRefusals: other.guestTermsRefusals(shared),
      });
      await expect(other.beginSending(shared, "k2", null, null)).resolves.toBe(
        "sent",
      );
      other.release("k2");
    },
  );

  it("keeps the refusal across a failed write of a confirmed empty statement", async () => {
    let full = false;
    const shared = storeWith(() => full);

    const book = createGiftBook({
      locks: lockManager(),
      events: null,
      settleMs: 0,
    });

    await book.claim(inputs(), shared, {
      newKey: () => "k1",
      fundTerms: FIRST,
    });
    expect(book.dropTerms(shared, "k1")).toBe(true);
    book.release("k1");
    const reviewedRefusals = book.guestTermsRefusals(shared);
    full = true;
    await expect(
      book.claim(inputs(), shared, { fundTerms: [], reviewedRefusals }),
    ).resolves.toMatchObject({ state: "unstorable", mayHavePayment: false });
    full = false;
    await expect(
      book.claim(inputs(), shared, { fundTerms: [] }),
    ).resolves.toMatchObject({ state: "terms_changed" });
    await expect(
      book.claim(inputs(), shared, { fundTerms: [], reviewedRefusals }),
    ).resolves.toMatchObject({ state: "held", key: "k1", fundTerms: [] });
  });

  it.each([
    ["a guest", "guest" as const, undefined],
    ["a signed-in donor", "signed_in" as const, "login:dana"],
  ])(
    "gives %s the first payment's key and digests after staff changed or cleared the words",
    async (_who, mode, owner) => {
      const shared = memory();

      const gift = inputs({
        mode,
        lines: [{ missionaryId: WORKER, amountCents: 2500 }],
      });

      const open = () =>
        createGiftBook({ locks: lockManager(), events: null, settleMs: 0 });

      const before = open();
      await expect(
        before.claim(gift, shared, {
          newKey: () => "k1",
          fundTerms: FIRST,
          owner,
        }),
      ).resolves.toMatchObject({ key: "k1", fundTerms: FIRST });
      await before.markHandedOut(shared, "k1");

      for (const now of [LATER, []]) {
        await expect(
          open().claim(gift, shared, {
            newKey: () => "a second payment",
            fundTerms: now,
            owner,
          }),
        ).resolves.toMatchObject({
          state: "held",
          key: "k1",
          reused: true,
          fundTerms: FIRST,
        });
      }

      expect(shared.store.size).toBe(1);
    },
  );

  it("reads only digests and positions from an entry that still holds words, and doesn't write them back", async () => {
    const shared = memory();

    const open = () =>
      createGiftBook({ locks: lockManager(), events: null, settleMs: 0 });

    const before = open();
    await before.claim(inputs(), shared, { newKey: () => "k1" });
    await before.markHandedOut(shared, "k1");
    const [name] = [...shared.store.keys()];
    assert.isDefined(name);

    const older = {
      ...z.looseObject({}).parse(JSON.parse(shared.store.get(name) ?? "")),
      fundTerms: [
        { fundId: FUND, name: "Taylor", text: "For Taylor", digest: "c" },
        { ...FIRST[0], text: "For Taylor and all our missionaries" },
      ],
    };

    shared.store.set(name, JSON.stringify(older));
    const now = open();
    await expect(now.claim(inputs(), shared)).resolves.toMatchObject({
      key: "k1",
      fundTerms: [{ fundId: FUND, digest: "c" }, ...FIRST],
    });
    await now.markKnown(shared, "k1");
    expect(shared.store.get(name)).toContain('"digest":"c"');
    expect(shared.store.get(name)).not.toContain("Taylor");
  });

  it.each([
    ["that made no gift yet", FIRST, false, false],
    [
      "whose digests were dropped because Core has other words by now",
      FIRST,
      true,
      true,
    ],
    ["that may have made one and had no words", [], true, false],
  ])(
    "takes the digests of what the donor sees now for a request %s",
    async (_what, before, sentBefore, dropped) => {
      const shared = memory();

      const book = createGiftBook({
        locks: lockManager(),
        events: null,
        settleMs: 0,
      });

      await book.claim(inputs(), shared, {
        newKey: () => "k1",
        fundTerms: before,
      });

      if (sentBefore) {
        await book.markHandedOut(shared, "k1");
      }

      if (dropped) {
        book.dropTerms(shared, "k1");
      }

      await expect(
        book.claim(inputs(), shared, {
          fundTerms: LATER,
          reviewedRefusals: book.guestTermsRefusals(shared),
        }),
      ).resolves.toMatchObject({ key: "k1", fundTerms: LATER });
    },
  );
});

describe("AL-2681 part C fix round 2: a page confirms a payment only when it holds the gift's claim and has stored the gift's record", () => {
  const book = (locks: GiftLocks | null, events: EventTarget | null = null) =>
    createGiftBook({ locks, events, settleMs: 0 });

  it("finding 1: two tabs, the same gift, storage full: neither can store the gift's record, so neither may ask for a payment", async () => {
    const shared = storeWith(() => true);
    const locks = lockManager();

    const claims = await Promise.all([
      book(locks).claim(inputs(), shared, { newKey: () => "kA" }),
      book(locks).claim(inputs(), shared, { newKey: () => "kB" }),
    ]);

    expect(claims.map((c) => c.state).sort()).not.toContain("held");
    expect(claims.some((c) => c.state === "unstorable")).toBe(true);
    expect(shared.store.size).toBe(0);
  });

  it("S1: while one tab holds the gift's claim another cannot take it; once the first knows the outcome, the second takes it with the same key", async () => {
    const shared = memory();
    const locks = lockManager();
    const tabA = book(locks);
    const tabB = book(locks);
    const a = await tabA.claim(inputs(), shared, { newKey: () => "kA" });
    expect(a).toMatchObject({ state: "held", key: "kA", reused: false });
    await expect(
      tabB.claim(inputs(), shared, { newKey: () => "kB" }),
    ).resolves.toEqual({
      state: "busy",
    });
    await expect(tabA.markHandedOut(shared, "kA")).resolves.toBe(true);
    await tabA.markKnown(shared, "kA");
    await expect(
      tabB.claim(inputs(), shared, { newKey: () => "kB" }),
    ).resolves.toMatchObject({
      state: "held",
      key: "kA",
      reused: true,
    });
  });

  it("S1: a tab sent to the background keeps the claim; only pagehide (unload or the back/forward cache) lets it go", async () => {
    const shared = memory();
    const locks = lockManager();
    const pageA = new EventTarget();
    const tabA = book(locks, pageA);
    const tabB = book(locks);
    await tabA.claim(inputs(), shared, { newKey: () => "kA" });
    await tabA.markHandedOut(shared, "kA");
    pageA.dispatchEvent(new Event("visibilitychange"));
    await expect(tabB.claim(inputs(), shared)).resolves.toEqual({
      state: "busy",
    });
    pageA.dispatchEvent(new Event("pagehide"));
    await expect(tabB.claim(inputs(), shared)).resolves.toMatchObject({
      state: "held",
      key: "kA",
      reused: true,
    });
  });

  it("S1: a page restored from the back/forward cache takes the claim again and re-reads the shared record before anything else", async () => {
    const shared = memory();
    const locks = lockManager();
    const pageA = new EventTarget();
    const tabA = book(locks, pageA);
    await tabA.claim(inputs(), shared, { newKey: () => "kA" });
    pageA.dispatchEvent(new Event("pagehide"));
    const [name] = shared.store.keys();
    assert.isDefined(name);
    shared.store.set(
      name,
      JSON.stringify({
        key: "kOther",
        at: 1,
        handedOut: true,
        known: false,
        target: null,
      }),
    );
    await expect(tabA.claim(inputs(), shared)).resolves.toMatchObject({
      state: "held",
      key: "kOther",
      reused: true,
    });
  });

  it("S1: without the Web Locks API no page may take a payment", async () => {
    await expect(book(null).claim(inputs(), memory())).resolves.toEqual({
      state: "unsupported",
    });
  });

  it("S2: the mark's write refused, or the record holding another key, refuses the payment", async () => {
    const refusing = storeWith((write) => write === 2);
    const tab = book(lockManager());
    await tab.claim(inputs(), refusing, { newKey: () => "k1" });
    await expect(tab.markHandedOut(refusing, "k1")).resolves.toBe(false);

    const shared = memory();
    const other = book(lockManager());
    await other.claim(inputs(), shared, { newKey: () => "k2" });
    const [name] = shared.store.keys();
    assert.isDefined(name);
    shared.store.set(
      name,
      JSON.stringify({
        key: "k9",
        at: 1,
        handedOut: false,
        known: false,
        target: null,
      }),
    );
    await expect(other.markHandedOut(shared, "k2")).resolves.toBe(false);
  });

  it("thread 4732180778: a remembered payment whose key differs from the shared record is dropped with its secret, and no outcome flag is copied onto it", async () => {
    const shared = memory();
    const tabStore = memory();
    const digest = await digestGiftInputs(inputs());
    shared.store.set(
      `asym.checkout.gift-key.v3:${digest}`,
      JSON.stringify({
        key: "k2",
        at: 1,
        handedOut: true,
        known: true,
        target: null,
      }),
    );
    rememberPayment(tabStore, {
      key: "k1",
      digest,
      clientSecret: "pi_1_secret_x",
      account: "acct_1",
      publishableKey: "pk_test_1",
      target: { kind: "fund", id: FUND },
    });
    const tab = book(lockManager());
    await expect(
      tab.claim(inputs(), shared, { tab: tabStore }),
    ).resolves.toMatchObject({
      state: "held",
      key: "k2",
      reused: true,
    });
    expect(rememberedPayment(tabStore)).toBeNull();
  });

  it("S2: the shared record gone while this tab holds the gift's payment: the record is written again from it, marked, before anything else", async () => {
    const shared = memory();
    const tabStore = memory();
    rememberPayment(tabStore, {
      key: "k1",
      digest: await digestGiftInputs(inputs()),
      clientSecret: "pi_1_secret_x",
      account: "acct_1",
      publishableKey: "pk_test_1",
      target: { kind: "fund", id: FUND },
    });
    const tab = book(lockManager());
    await expect(
      tab.claim(inputs(), shared, { tab: tabStore }),
    ).resolves.toMatchObject({
      state: "held",
      key: "k1",
      reused: true,
    });
    expect(tab.mayHavePayment(shared, "k1")).toBe(true);
  });

  it("finding 3: storage refusing writes and the tab holding the gift's payment: no claim, and the payment's secret is dropped", async () => {
    const shared = storeWith(() => true);
    const tabStore = memory();
    rememberPayment(tabStore, {
      key: "k1",
      digest: await digestGiftInputs(inputs()),
      clientSecret: "pi_1_secret_x",
      account: "acct_1",
      publishableKey: "pk_test_1",
      target: { kind: "fund", id: FUND },
    });
    const tab = book(lockManager());
    await expect(
      tab.claim(inputs(), shared, { tab: tabStore }),
    ).resolves.toEqual({
      state: "unstorable",
      mayHavePayment: true,
    });
    expect(rememberedPayment(tabStore)).toBeNull();
  });

  it("thread 4732180800: what a tab says reads the shared record as it is now, never a copy it read earlier", async () => {
    const shared = memory();
    const locks = lockManager();
    const tabA = book(locks);
    const tabB = book(locks);
    await tabB.claim(inputs(), shared, {
      newKey: () => "k1",
      target: "fund:F",
    });
    tabB.release("k1");
    await tabA.claim(inputs(), shared, { target: "fund:F" });
    expect(tabB.unknownPaymentFor(shared, "fund:F")).toBe(false);
    await tabA.markHandedOut(shared, "k1");
    expect(tabB.unknownPaymentFor(shared, "fund:F")).toBe(true);
    await tabA.markKnown(shared, "k1");
    expect(tabB.unknownPaymentFor(shared, "fund:F")).toBe(false);
  });

  it("thread 4732180794: a payment whose outcome is known does not warn, in the card form's check or anywhere else", async () => {
    const shared = memory();
    const tab = book(lockManager());
    await tab.claim(inputs(), shared, { newKey: () => "k1" });
    await tab.markHandedOut(shared, "k1");
    await expect(tab.paymentMayExistFor(inputs(), shared)).resolves.toBe(true);
    await tab.markKnown(shared, "k1");
    await expect(tab.paymentMayExistFor(inputs(), shared)).resolves.toBe(false);
    expect(tab.mayHavePayment(shared, "k1")).toBe(false);
  });

  it("two tabs claim one gift at one instant over a lagging store: one holds the claim, the other is told the gift is open elsewhere", async () => {
    const tabStore = laggingTabs(200);
    const locks = lockManager();

    const claims = await Promise.all([
      book(locks).claim(inputs(), tabStore(), { newKey: () => "kA" }),
      book(locks).claim(inputs(), tabStore(), { newKey: () => "kB" }),
    ]);

    expect(claims.map((c) => c.state).sort()).toEqual(["busy", "held"]);
  });
});

describe("AL-2681 part C item zero, items 63 to 68: the gift book", () => {
  const book = (
    locks: GiftLocks | null,
    events: EventTarget | null = null,
    settleMs = 0,
  ) => createGiftBook({ locks, events, settleMs });

  const giftName = async () =>
    GIFT_KEY_PREFIX + (await digestGiftInputs(inputs()));

  const payment = async (key: string) => ({
    key,
    digest: await digestGiftInputs(inputs()),
    clientSecret: "pi_1_secret_x",
    account: "acct_1",
    publishableKey: "pk_test_1",
    target: { kind: "fund" as const, id: FUND },
  });

  it("restores a legacy guest payment only when its checkout owner also identifies a guest", async () => {
    const held = await payment("previous");
    expect(
      canRestoreHeldPayment(
        { ...held, owner: "login:previous@example.test" },
        "guest",
        null,
      ),
    ).toBe(false);
    expect(
      canRestoreHeldPayment({ ...held, owner: "guest" }, "guest", null),
    ).toBe(true);
    expect(canRestoreHeldPayment(held, "guest", null)).toBe(true);
  });

  it("item 63: a corrupt gift record never reads as absent: the designation's check and an unclaimed key's check are cautious", async () => {
    const shared = memory();
    const tab = book(lockManager());
    await tab.claim(inputs(), shared, { newKey: () => "k1", target: "fund:F" });
    tab.release("k1");
    expect(tab.unknownPaymentFor(shared, "fund:F")).toBe(false);
    expect(tab.mayHavePayment(shared, "k1")).toBe(false);
    shared.store.set(`${GIFT_KEY_PREFIX}corrupt`, "{not json");
    expect(tab.unknownPaymentFor(shared, "fund:F")).toBe(true);
    expect(tab.mayHavePayment(shared, "k1")).toBe(true);
  });

  it("item 63: a gift record whose read throws while the listing works is cautious too", async () => {
    const base = memory();
    const blocked = `${GIFT_KEY_PREFIX}blocked`;

    const shared = {
      ...base,
      getItem: (k: string) => {
        if (k === blocked) {
          throw new DOMException("The read was refused.", "SecurityError");
        }

        return base.getItem(k);
      },
      key: base.key,
      get length() {
        return base.store.size;
      },
    };

    base.store.set(blocked, "{}");
    const tab = book(lockManager());
    expect(tab.unknownPaymentFor(shared, "fund:F")).toBe(true);
    expect(tab.mayHavePayment(shared, "k-unknown")).toBe(true);
  });

  it("item 64: pagehide while a claim settles lets the gift's lock go at once, and that claim does not hold", async () => {
    const locks = lockManager();
    const page = new EventTarget();
    const tab = book(locks, page, 60_000);
    const pending = tab.claim(inputs(), memory(), { newKey: () => "k1" });

    while (locks.held.size === 0) {
      await settled(1);
    }

    page.dispatchEvent(new Event("pagehide"));
    await settled(0);
    expect(locks.held.size).toBe(0);
    expect((await pending).state).not.toBe("held");
    await expect(
      book(locks).claim(inputs(), memory(), { newKey: () => "k2" }),
    ).resolves.toMatchObject({ state: "held", key: "k2" });
  });

  it("item 64: a form that goes away while its claim settles lets the lock go, and that claim does not hold", async () => {
    const locks = lockManager();
    const tab = book(locks, null, 60_000);
    const gone = new AbortController();

    const pending = tab.claim(inputs(), memory(), {
      newKey: () => "k1",
      signal: gone.signal,
    });

    while (locks.held.size === 0) {
      await settled(1);
    }

    gone.abort();
    await settled(0);
    expect(locks.held.size).toBe(0);
    expect((await pending).state).not.toBe("held");
  });

  it("item 64: a form that goes away after its claim holds lets that claim go", async () => {
    const locks = lockManager();
    const tab = book(locks);
    const gone = new AbortController();
    await expect(
      tab.claim(inputs(), memory(), {
        newKey: () => "k1",
        signal: gone.signal,
      }),
    ).resolves.toMatchObject({ state: "held" });
    gone.abort();
    expect(tab.holds("k1")).toBe(false);
    await settled(0);
    expect(locks.held.size).toBe(0);
  });

  it("item 64: a key that cannot be made lets the lock go", async () => {
    const locks = lockManager();
    await expect(
      book(locks).claim(inputs(), memory(), {
        newKey: () => {
          throw new Error("no randomness");
        },
      }),
    ).rejects.toThrow("no randomness");
    expect(locks.held.size).toBe(0);
  });

  it("item 64: a second claim of the same gift on the same page while the first settles is busy and leaves the first holding", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const locks = lockManager();
    const tab = book(locks, null, 60_000);
    const shared = memory();

    const first = tab.claim(inputs(), shared, { newKey: () => "k1" });
    await vi.waitFor(() => expect(locks.held.size).toBe(1));
    const second = await tab.claim(inputs(), shared, { newKey: () => "k2" });
    await vi.advanceTimersByTimeAsync(60_000);

    await expect(first).resolves.toMatchObject({ state: "held", key: "k1" });
    expect(second).toEqual({ state: "busy" });
    expect(tab.holds("k1")).toBe(true);
  });

  it("item 64: a held claim carries its gift's digest, and the book says at once whether a key's claim is still held", async () => {
    const page = new EventTarget();
    const tab = book(lockManager(), page);

    const claimed = await tab.claim(inputs(), memory(), {
      newKey: () => "k1",
    });

    const expectedDigest = await digestGiftInputs(inputs());
    expect(claimed).toEqual({
      state: "held",
      key: "k1",
      reused: false,
      digest: expectedDigest,
    });
    expect(tab.holds("k1")).toBe(true);
    page.dispatchEvent(new Event("pagehide"));
    expect(tab.holds("k1")).toBe(false);
  });

  it("item 65 (fix round F3: the forget waits for the newer tab's lock): a restored page's markKnown and forget, made without the claim, never overwrite or remove a newer tab's key", async () => {
    const tabs = laggingTabs(40);
    const locks = lockManager();
    const staleStore = tabs();
    const stale = book(locks);
    await stale.claim(inputs(), staleStore, { newKey: () => "k1" });
    await stale.markHandedOut(staleStore, "k1");
    stale.release("k1");
    await settled(60);
    const newerStore = tabs();
    const newer = book(locks);
    await newer.claim(inputs(), newerStore);
    await newer.forget(newerStore, "k1");
    await expect(
      newer.claim(inputs(), newerStore, { newKey: () => "k2" }),
    ).resolves.toMatchObject({ state: "held", key: "k2" });
    await stale.markKnown(staleStore, "k1");
    const forgetting = stale.forget(staleStore, "k1");
    await settled(60);
    expect(
      JSON.parse(newerStore.getItem(await giftName()) ?? "null"),
    ).toMatchObject({ key: "k2", known: false });
    newer.release("k2");
    await forgetting;
    await settled(60);
    expect(
      JSON.parse(newerStore.getItem(await giftName()) ?? "null"),
    ).toMatchObject({ key: "k2", known: false });
  });

  it("item 65: with no tab holding the gift, a restored page's markKnown and forget still take effect", async () => {
    const shared = memory();
    const locks = lockManager();
    const tab = book(locks);
    await tab.claim(inputs(), shared, { newKey: () => "k1" });
    await tab.markHandedOut(shared, "k1");
    tab.release("k1");
    await settled(0);
    const restored = book(locks);
    await restored.markKnown(shared, "k1");
    expect(
      JSON.parse(shared.getItem(await giftName()) ?? "null"),
    ).toMatchObject({ key: "k1", known: true });
    await restored.forget(shared, "k1");
    expect(shared.store.size).toBe(0);
    expect(locks.held.size).toBe(0);
  });

  it("item 66: the shared record gone while this tab holds the gift's claim and its payment's outcome is unknown: the record is written again with the same key", async () => {
    const shared = memory();
    const tabStore = memory();
    const tab = book(lockManager());
    await tab.claim(inputs(), shared, { tab: tabStore, newKey: () => "k1" });
    await tab.markHandedOut(shared, "k1");
    rememberPayment(tabStore, await payment("k1"));
    shared.store.clear();
    await expect(
      tab.claim(inputs(), shared, { tab: tabStore, newKey: () => "k2" }),
    ).resolves.toMatchObject({ state: "held", key: "k1" });
    expect(rememberedPayment(tabStore)?.key).toBe("k1");
    expect(tab.mayHavePayment(shared, "k1")).toBe(true);
  });

  it("item 66: when that record cannot be written again no payment is taken, the secret is dropped, and the next claim still uses the unresolved key", async () => {
    const shared = storeWith((write) => write === 3);
    const tabStore = memory();
    const tab = book(lockManager());
    await tab.claim(inputs(), shared, { tab: tabStore, newKey: () => "k1" });
    await tab.markHandedOut(shared, "k1");
    rememberPayment(tabStore, await payment("k1"));
    shared.store.clear();
    await expect(
      tab.claim(inputs(), shared, { tab: tabStore, newKey: () => "k2" }),
    ).resolves.toEqual({ state: "unstorable", mayHavePayment: true });
    expect(rememberedPayment(tabStore)).toBeNull();
    await expect(
      tab.claim(inputs(), shared, { tab: tabStore, newKey: () => "k3" }),
    ).resolves.toMatchObject({ state: "held", key: "k1" });
    expect(tab.mayHavePayment(shared, "k1")).toBe(true);
  });

  it("fix round F1: once the unresolved key is restored and then retired (gift closed or key reused), the next claim makes a fresh key", async () => {
    const shared = storeWith((write) => write === 3);
    const tabStore = memory();
    const tab = book(lockManager());
    await tab.claim(inputs(), shared, { tab: tabStore, newKey: () => "k1" });
    await tab.markHandedOut(shared, "k1");
    rememberPayment(tabStore, await payment("k1"));
    shared.store.clear();
    await expect(
      tab.claim(inputs(), shared, { tab: tabStore, newKey: () => "k2" }),
    ).resolves.toEqual({ state: "unstorable", mayHavePayment: true });
    await expect(
      tab.claim(inputs(), shared, { tab: tabStore, newKey: () => "k3" }),
    ).resolves.toMatchObject({ state: "held", key: "k1" });
    await tab.forget(shared, "k1", tabStore);
    await expect(
      tab.claim(inputs(), shared, { tab: tabStore, newKey: () => "k4" }),
    ).resolves.toMatchObject({ state: "held", key: "k4", reused: false });
  });

  it("fix round F1: a restored key leaves no marker behind in the tab, so retiring it without the tab still lets the next claim make a fresh key", async () => {
    const shared = storeWith((write) => write === 3);
    const tabStore = memory();
    const tab = book(lockManager());
    await tab.claim(inputs(), shared, { tab: tabStore, newKey: () => "k1" });
    await tab.markHandedOut(shared, "k1");
    rememberPayment(tabStore, await payment("k1"));
    shared.store.clear();
    await tab.claim(inputs(), shared, { tab: tabStore, newKey: () => "k2" });
    await tab.claim(inputs(), shared, { tab: tabStore, newKey: () => "k3" });
    expect(tabStore.store.size).toBe(0);
    await tab.forget(shared, "k1");
    await expect(
      tab.claim(inputs(), shared, { tab: tabStore, newKey: () => "k4" }),
    ).resolves.toMatchObject({ state: "held", key: "k4" });
  });

  it("fix round F3: a key forgotten right after its claim lets go is still removed: forget waits for the lock instead of dropping the clean-up", async () => {
    const shared = memory();
    const tab = book(lockManager());
    await tab.claim(inputs(), shared, { newKey: () => "k1" });
    await tab.markHandedOut(shared, "k1");
    tab.release("k1");
    await tab.forget(shared, "k1");
    expect(shared.store.size).toBe(0);
  });

  it("fix round F3: a forget that waits for the lock still removes nothing when the record now holds a newer key (AL-2681 part C-3, issue 2857 item 71: the forget sees k1 before the newer claim replaces it under the held lock, so it waits for newer.release)", async () => {
    const shared = memory();
    const locks = lockManager();
    const stale = book(locks);
    const newer = book(locks);
    await stale.claim(inputs(), shared, { newKey: () => "k1" });
    stale.release("k1");
    await settled(0);
    const name = await giftName();
    const k1Record = shared.getItem(name);
    shared.store.delete(name);
    await newer.claim(inputs(), shared, { newKey: () => "k2" });
    const k2Record = shared.getItem(name);
    expect(locks.held.has(name)).toBe(true);
    shared.setItem(name, k1Record ?? "");
    let forgot = false;

    async function forgetStale() {
      await stale.forget(shared, "k1");
      forgot = true;
    }

    const forgetting = forgetStale();

    await settled(0);
    expect(forgot).toBe(false);
    expect(JSON.parse(shared.getItem(name) ?? "null")).toMatchObject({
      key: "k1",
    });
    shared.setItem(name, k2Record ?? "");
    newer.release("k2");
    await forgetting;
    expect(forgot).toBe(true);
    expect(JSON.parse(shared.getItem(name) ?? "null")).toMatchObject({
      key: "k2",
    });
  });

  it("AL-2681 part C-3 fix round R1 (b), issue 2857 item 72: a claim asked with an aborted signal never touches the claim another form holds for the same gift", async () => {
    const shared = memory();
    const tab = book(lockManager());
    await expect(
      tab.claim(inputs(), shared, { newKey: () => "k1" }),
    ).resolves.toMatchObject({ state: "held", key: "k1" });
    const gone = new AbortController();
    gone.abort();
    await expect(
      tab.claim(inputs(), shared, { signal: gone.signal }),
    ).resolves.toEqual({
      state: "busy",
    });
    expect(tab.holds("k1")).toBe(true);
  });

  it("item 68: a lock API that refuses the request is a browser that cannot take a payment, never a gift open elsewhere", async () => {
    const rejecting: GiftLocks = {
      request: () =>
        Promise.reject(new DOMException("Locks are blocked.", "SecurityError")),
    };

    const throwing: GiftLocks = {
      request: () => {
        throw new DOMException("Locks are blocked.", "SecurityError");
      },
    };

    await expect(book(rejecting).claim(inputs(), memory())).resolves.toEqual({
      state: "unsupported",
    });
    await expect(book(throwing).claim(inputs(), memory())).resolves.toEqual({
      state: "unsupported",
    });
  });

  it("item 68: the sentence for an attempt that could not store its record speaks of this attempt when an earlier payment may exist", () => {
    expect(notStoredWords(false)).toBe(CHECKOUT_WORDS.notStored);
    expect(notStoredWords(true)).toBe(
      "We couldn't save your gift in this browser, so this attempt took no payment. Allow this site to store data, then try again. We could not confirm what happened to an earlier payment for this gift. Check your card or bank statement before you give again.",
    );
  });
});

describe("AL-2681 part C item zero, item 57: the amount's bounds are the server's", () => {
  it("the page's bounds are the figures the intake refuses outside, read from the latest migration that states them", () => {
    const dir = nodePath.join(process.cwd(), "supabase/migrations");

    const stated = readdirSync(dir)
      .filter((name) => name.endsWith(".sql"))
      .sort()
      .map((name) => readFileSync(nodePath.join(dir, name), "utf-8"))
      .flatMap((text) => [
        ...text.matchAll(
          /v_currency = 'usd' AND \(v_sum \+ p_fee_cover NOT BETWEEN (\d+) AND (\d+)\)/g,
        ),
      ])
      .at(-1);

    expect(stated).toBeDefined();
    const bounds = z.array(z.string()).parse(stated);
    expect(USD_GIFT_BOUNDS_CENTS).toEqual({
      min: Number(bounds[1]),
      max: Number(bounds[2]),
    });
  });

  it("states the bounds in the gift's currency, and the refusal adds that the card was not charged", () => {
    expect(amountBounds(50, 99_999_999, "usd")).toBe(
      "Online gifts must be between $0.50 and $999,999.99.",
    );
    expect(
      intakeRefusalWords({
        status: 400,
        error: "amount_out_of_range",
        minCents: 50,
        maxCents: 99_999_999,
        currency: "usd",
      }),
    ).toBe(
      "Online gifts must be between $0.50 and $999,999.99. Your card wasn't charged.",
    );
  });
});

describe("AL-2681 PR 2b: what the checkout reads from its link", () => {
  it("reads a missionary, a fund, an amount, monthly, the fee choice and a source Site, and nothing that is not a UUID", () => {
    expect(
      readCheckoutLink({
        missionary_id: WORKER,
        amount: "25",
        frequency: "monthly",
        coverFees: "1",
        sourceSiteId: SITE,
      }),
    ).toEqual({
      target: { kind: "missionary", id: WORKER },
      amountCents: 2500,
      monthly: true,
      coverFees: true,
      anonymous: false,
      sourceSiteId: SITE,
      returnUrl: null,
    });
    expect(readCheckoutLink({ fund_id: FUND, amount: "10.50" }).target).toEqual(
      { kind: "fund", id: FUND },
    );
    expect(readCheckoutLink({ workerId: WORKER }).target).toEqual({
      kind: "missionary",
      id: WORKER,
    });
    expect(readCheckoutLink({ fund: "general" }).target).toBeNull();
    expect(
      readCheckoutLink({
        fund_id: "x",
        sourceSiteId: "y",
        amount: "-3",
        coverFees: "yes",
      }),
    ).toEqual({
      target: null,
      amountCents: null,
      monthly: false,
      coverFees: null,
      anonymous: false,
      sourceSiteId: null,
      returnUrl: null,
    });
  });

  it.each([
    ["a gift", { fund_id: FUND, frequency: "monthly" }],
    ["a gift that starts again", { restart: SITE }],
  ])(
    "reads the choice to give without a name for %s from exactly 1, and nothing else says anything",
    (_what, link) => {
      expect(
        ["1", "0", "true", "yes", "", undefined].map(
          (anonymous) => readCheckoutLink({ ...link, anonymous }).anonymous,
        ),
      ).toEqual([true, false, false, false, false, false]);
    },
  );

  it.each([
    [true, "&anonymous=1"],
    [false, ""],
  ])(
    "the path of a gift that starts again carries only its ID and the box (%s)",
    (anonymous, rest) => {
      const path = checkoutPath({
        target: { kind: "fund", id: FUND },
        amountCents: 2500,
        monthly: true,
        coverFees: true,
        anonymous,
        sourceSiteId: SITE,
        restart: { groupId: SITE, known: [] },
      });

      expect(path).toBe(`/checkout?restart=${SITE}${rest}`);
    },
  );

  it.each([
    [true, "1"],
    [false, null],
  ])(
    "the path and the hand-off carry a box that is ticked (%s) as %s, and read it back",
    (anonymous, value) => {
      const gift = {
        target: { kind: "fund" as const, id: FUND },
        amountCents: 2500,
        coverFees: false,
        anonymous,
      };

      const path = new URL(
        checkoutPath({ ...gift, sourceSiteId: null }),
        "https://www.hope-mission.org",
      );

      const handOff = new URL(
        giftHandOffHref({
          ...gift,
          accountOrigin: "https://give.asymmetric.al",
          siteId: SITE,
          monthly: false,
          returnUrl: null,
        }),
      );

      for (const { searchParams } of [path, handOff]) {
        expect(searchParams.get("anonymous")).toBe(value);
        expect(
          readCheckoutLink(Object.fromEntries(searchParams)).anonymous,
        ).toBe(anonymous);
      }
    },
  );

  it("tells a link that says no fee from a link that says nothing (AL-705)", () => {
    const read = (coverFees?: string) =>
      readCheckoutLink({ fund_id: FUND, coverFees }).coverFees;

    expect(read("1")).toBe(true);
    expect(read("0")).toBe(false);
    expect(read()).toBeNull();
    expect(
      checkoutPath({
        target: { kind: "fund", id: FUND },
        amountCents: 2500,
        coverFees: null,
        sourceSiteId: null,
      }),
    ).toBe(`/checkout?fund_id=${FUND}&amount=25.00`);
  });

  it("the public return is read only through the check it is given (AL-2671 N5 part 2 PR 2, invariant 1): with none it is dropped, and a refused one is dropped", () => {
    const back = "https://www.hope-mission.org/about-us";
    const allow = (raw: string | null) => (raw === back ? raw : null);
    expect(
      readCheckoutLink({ fund_id: FUND, return: back }, allow).returnUrl,
    ).toBe(back);
    expect(
      readCheckoutLink({ fund_id: FUND, return: back }).returnUrl,
    ).toBeNull();
    expect(
      readCheckoutLink(
        { fund_id: FUND, return: "https://elsewhere.example/" },
        allow,
      ).returnUrl,
    ).toBeNull();
    expect(
      readCheckoutLink({ fund_id: FUND, return: [back, back] }, allow)
        .returnUrl,
    ).toBe(back);
  });

  it("the path carries the target, the amount, monthly, the fee choice, the source Site and the public return, in that order, and leaves out what is not there", () => {
    expect(
      checkoutPath({
        target: { kind: "missionary", id: WORKER },
        amountCents: 750,
        coverFees: false,
        sourceSiteId: null,
      }),
    ).toBe(`/checkout?missionary_id=${WORKER}&amount=7.50&coverFees=0`);
    const back = "https://www.hope-mission.org/about-us";
    expect(
      checkoutPath({
        target: { kind: "fund", id: FUND },
        amountCents: 2500,
        monthly: true,
        coverFees: true,
        sourceSiteId: SITE,
        returnUrl: back,
      }),
    ).toBe(
      `/checkout?fund_id=${FUND}&amount=25.00&frequency=monthly&coverFees=1&sourceSiteId=${SITE}&return=${encodeURIComponent(back)}`,
    );
  });

  it("the hand-off to Core (AL-2671 N5 part 2 PR 2, invariant 1) goes to Core's hand-off with the Site, the checkout as destination, and every term of the gift and the public return; the home hand-off is gone", () => {
    const back = "https://www.hope-mission.org/checkout?fund_id=x";

    const url = new URL(
      giftHandOffHref({
        accountOrigin: "https://give.asymmetric.al",
        siteId: SITE,
        target: { kind: "fund", id: FUND },
        amountCents: 2500,
        monthly: true,
        coverFees: true,
        returnUrl: back,
      }),
    );

    expect(url.origin).toBe("https://give.asymmetric.al");
    expect(url.pathname).toBe("/auth/hand-off");
    expect([...url.searchParams]).toEqual([
      ["site", SITE],
      ["to", "checkout"],
      ["fund_id", FUND],
      ["amount", "25.00"],
      ["frequency", "monthly"],
      ["coverFees", "1"],
      ["return", back],
    ]);

    const worker = new URL(
      giftHandOffHref({
        accountOrigin: "https://give.asymmetric.al",
        siteId: SITE,
        target: { kind: "missionary", id: WORKER },
        amountCents: null,
        monthly: false,
        coverFees: false,
        returnUrl: null,
      }),
    );

    expect([...worker.searchParams]).toEqual([
      ["site", SITE],
      ["to", "checkout"],
      ["missionary_id", WORKER],
      ["coverFees", "0"],
    ]);
  });

  it("Core's name is the account surface and an organization's name is the website's, whatever the name serves (AL-2671 N5 part 2 PR 2: no organization's name is the home of signed-in pages)", () => {
    expect(checkoutSurface({ coreName: true })).toBe("donor_account");
    expect(checkoutSurface({ coreName: false })).toBe("website");
  });

  it("the way back is the public return when it is on the organization's website, else the website's front page", () => {
    const back = "https://www.hope-mission.org/about-us";
    expect(wayBackHref("www.hope-mission.org", back)).toBe(back);
    expect(wayBackHref("www.hope-mission.org", null)).toBe(
      "https://www.hope-mission.org",
    );
    expect(
      wayBackHref("www.hope-mission.org", "https://other.example/page"),
    ).toBe("https://www.hope-mission.org");
    expect(wayBackHref(null, back)).toBeNull();
  });
});

describe("AL-2681 closing round Q6(a): an amount typed with a comma is never another amount", () => {
  it.each([
    ["50,50", null],
    ["5,050", 505_000],
    ["1,000.50", 100_050],
    ["50,5", null],
    ["1,00", null],
    [",50", null],
    ["50,", null],
    ["12,345,678.9", 1_234_567_890],
    ["$1,000", 100_000],
    ["50.50", 5050],
    ["0", null],
  ] as const)("%s reads as %s cents", (text, cents) => {
    expect(parseTypedAmount(text)).toBe(cents);
  });
});

const UNCONFIRMED_ONLY =
  "We could not confirm what happened to your payment. Check your card or bank statement before you give again.";

const SIGN_IN_UNCONFIRMED =
  "Your sign-in has ended, and we could not confirm what happened to your payment. Check your card or bank statement before you sign in again to give.";

describe("AL-2681 bounded addition R1: with this gift's key held and no payment read back, a refusal from before the gift was looked up never says the card wasn't charged", () => {
  it.each([
    { status: 503, error: "payment_not_started" },
    { status: 400, error: "challenge_required" },
    { status: 400, error: "challenge_failed" },
    { status: 400, error: "actor_not_admitted" },
    { status: 400, error: "actor_required" },
    { status: 502, error: "bad_gateway" },
  ])("%j says we could not confirm what happened to the payment", (refusal) => {
    expect(intakeRefusalWords(refusal, true)).toBe(UNCONFIRMED_ONLY);
    expect(intakeRefusalWords(refusal, true, false)).toBe(UNCONFIRMED_ONLY);
  });

  it("a 401 says the sign-in ended and we could not confirm, and asks only to sign in, with a guest way back or without one", () => {
    const refusal = { status: 401, error: "sign_in_required" };
    expect(intakeRefusalWords(refusal, true)).toBe(SIGN_IN_UNCONFIRMED);
    expect(intakeRefusalWords(refusal, true, false)).toBe(SIGN_IN_UNCONFIRMED);
    expect(SIGN_IN_UNCONFIRMED).not.toMatch(/guest|wasn't charged/i);
  });

  it("with no key held the sentences stay as they were", () => {
    const r = (status: number, error: string) => ({ status, error });
    expect(intakeRefusalWords(r(401, "sign_in_required"))).toBe(
      CHECKOUT_WORDS.signInRequired,
    );
    expect(intakeRefusalWords(r(401, "sign_in_required"), false, false)).toBe(
      CHECKOUT_WORDS.signInRequiredNoGuest,
    );
    expect(intakeRefusalWords(r(503, "payment_not_started"))).toBe(
      CHECKOUT_WORDS.notStarted,
    );
    expect(intakeRefusalWords(r(400, "challenge_failed"))).toBe(
      CHECKOUT_WORDS.challenge,
    );
    expect(intakeRefusalWords(r(400, "actor_not_admitted"))).toBe(
      CHECKOUT_WORDS.actorRefused,
    );
    expect(intakeRefusalWords(r(502, "bad_gateway"))).toBe(
      CHECKOUT_WORDS.notStarted,
    );
  });

  it("a refusal from after the gift was looked up keeps its sentence with the key held", () => {
    expect(
      intakeRefusalWords({ status: 409, error: "gift_closed" }, true),
    ).toBe(CHECKOUT_WORDS.giftClosed);
    expect(
      intakeRefusalWords(
        { status: 409, error: "idempotency_key_reused" },
        true,
      ),
    ).toBe(CHECKOUT_WORDS.keyReused);
    expect(
      intakeRefusalWords(
        { status: 409, error: "gift_already_completed" },
        true,
      ),
    ).toBe(
      "A gift with these details was already received, so nothing was charged this time. Choose Give again to make another gift.",
    );
  });

  it("fix round 2, S4: once a payment may exist, the limit, the designation and the details refusals say we could not confirm", () => {
    for (const refusal of [
      { status: 429, error: "too_many_requests", bucket: "person" },
      { status: 429, error: "too_many_requests", bucket: "address" },
      { status: 400, error: "target_not_found" },
      { status: 400, error: "contact_required" },
      { status: 400, error: "invalid_request" },
      { status: 400, error: "amount_out_of_range" },
    ]) {
      expect(intakeRefusalWords(refusal, true), refusal.error).toBe(
        UNCONFIRMED_ONLY,
      );
    }
  });
});

describe("AL-2681 bounded addition R4: a comma group that starts with zero is not a thousands separator", () => {
  it.each([
    ["0,500", null],
    ["0,050", null],
    ["00,500", null],
    ["1,000", 100_000],
  ] as const)("%s reads as %s cents", (text, cents) => {
    expect(parseTypedAmount(text)).toBe(cents);
  });
});

describe("AL-2681 part C item 57: a 429 shows when to try again", () => {
  const limited = (bucket: string, retryAfterSeconds?: number | string) => {
    const refusal = { status: 429, error: "too_many_requests", bucket };

    return retryAfterSeconds === undefined
      ? refusal
      : { ...refusal, retryAfterSeconds };
  };

  it.each([
    [1, "1 second"],
    [40, "40 seconds"],
    [59, "59 seconds"],
    [60, "1 minute"],
    [61, "2 minutes"],
    [300, "5 minutes"],
    [600, "10 minutes"],
  ] as const)("%i seconds reads as %s", (seconds, wait) => {
    expect(intakeRefusalWords(limited("address", seconds))).toBe(
      `Many people are giving from this network. Your card wasn't charged. Your details are saved: try again in ${wait}.`,
    );
    expect(intakeRefusalWords(limited("person", seconds))).toBe(
      `You've started several gifts recently. Your card wasn't charged. Try again in ${wait}.`,
    );
  });

  it("without a wait the server stands behind, the sentences stay as they were", () => {
    for (const odd of [undefined, 0, 601, 1.5, "40"]) {
      expect(intakeRefusalWords(limited("address", odd))).toBe(
        CHECKOUT_WORDS.addressBucket,
      );
      expect(intakeRefusalWords(limited("person", odd))).toBe(
        CHECKOUT_WORDS.personBucket,
      );
    }
  });
});

describe("AL-2671 N6 part 3f: checkout-gift-key tags signed-in keys with the session that claimed them", () => {
  function memoryStorage() {
    const map = new Map<string, string>();

    return {
      get length() {
        return map.size;
      },
      key: (i: number) => [...map.keys()][i] ?? null,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };
  }

  async function claimInFlight(tag: { mode?: string; owner?: string }) {
    const shared = memoryStorage();
    const gift = inputs({ mode: "signed_in", surface: "donor_account" });
    const target = `user:donor-a|fund:${FUND}`;

    const slot =
      GIFT_KEY_PREFIX +
      (await digestGiftInputs({
        ...gift,
        contact: { email: "user:donor-a" },
      }));

    const stored = JSON.stringify({
      key: "first-payment",
      at: 1,
      target,
      sending: true,
      handedOut: false,
      known: false,
      ...tag,
    });

    shared.setItem(slot, stored);

    const book = createGiftBook({
      locks: lockManager(),
      events: null,
      settleMs: 0,
    });

    const claim = await book.claim(gift, shared, { target, owner: "sig-2" });

    return { claim, shared, slot, stored };
  }

  it("keeps an in-flight payment when a new session claims its gift (foreign)", async () => {
    const { claim, shared, slot, stored } = await claimInFlight({
      mode: "signed_in",
      owner: "sig-1",
    });

    expect.soft(claim).toEqual({ state: "unstorable", mayHavePayment: true });
    expect(shared.getItem(slot)).toBe(stored);
  });

  it("keeps an in-flight payment when a new session claims its gift (untagged)", async () => {
    const { claim, shared, slot, stored } = await claimInFlight({});

    expect(claim).toMatchObject({
      state: "held",
      key: "first-payment",
      reused: true,
    });
    expect(JSON.parse(z.string().parse(shared.getItem(slot)))).toEqual({
      ...JSON.parse(stored),
      mode: "signed_in",
      owner: "sig-2",
    });
  });

  it("B2 & B3: createGiftBook binds signed-in keys to an owner", async () => {
    const shared = memoryStorage();
    const tab = memoryStorage();

    const book = createGiftBook({
      locks: lockManager(),
      events: null,
      settleMs: 0,
    });

    const base = {
      lines: [{ fundId: "fund-1", amountCents: 2500 }],
      coverFees: false,
      isAnonymous: false,
      surface: "donor_account",
      contact: { email: "a@example.test" },
      sourceSiteId: null,
    };

    const claimA = await book.claim({ ...base, mode: "signed_in" }, shared, {
      tab,
      owner: "sig-a",
      now: 1,
      newKey: () => "key-a",
    });

    const claimB = await book.claim(
      { ...base, contact: { email: "b@example.test" }, mode: "signed_in" },
      shared,
      { tab, owner: "sig-b", now: 2, newKey: () => "key-b" },
    );

    expect(claimA.state).toBe("held");
    expect(claimB.state).toBe("held");

    const rawEntries: { key: string; mode?: string; owner?: string }[] = [];

    for (let i = 0; i < shared.length; i += 1) {
      const k = shared.key(i);

      if (k) {
        const stored = z.string().parse(shared.getItem(k));
        rawEntries.push(
          z
            .object({
              key: z.string(),
              mode: z.string().optional(),
              owner: z.string().optional(),
            })
            .parse(JSON.parse(stored)),
        );
      }
    }

    expect(rawEntries.find((e) => e.key === "key-a")?.owner).toBe("sig-a");
    expect(rawEntries.find((e) => e.key === "key-b")?.owner).toBe("sig-b");
  });

  it("B2 R2: enforces session ownership on shared-key lookup and kept-key recovery while preserving unresolved-payment refusal and guest recovery", async () => {
    const shared = memoryStorage();
    const tab = memoryStorage();

    const book = createGiftBook({
      locks: lockManager(),
      events: null,
      settleMs: 0,
    });

    const sameGift = {
      lines: [{ fundId: "fund-1", amountCents: 2500 }],
      coverFees: false,
      isAnonymous: false,
      surface: "donor_account",
      mode: "signed_in" as const,
      contact: { email: "donor@example.test" },
      sourceSiteId: null,
    };

    const first = await book.claim(sameGift, shared, {
      tab,
      owner: "sig-a",
      now: 1,
      newKey: () => "key-a",
    });

    expect(first).toMatchObject({ state: "held", key: "key-a", reused: false });
    book.release("key-a");

    const secondSameTerms = await book.claim(sameGift, shared, {
      tab,
      owner: "sig-b",
      now: 2,
      newKey: () => "key-b",
    });

    expect(secondSameTerms).toMatchObject({
      state: "held",
      key: "key-b",
      reused: false,
    });

    await book.markHandedOut(shared, "key-b");
    book.release("key-b");

    const blockedByUnresolved = await book.claim(sameGift, shared, {
      tab,
      owner: "sig-c",
      now: 3,
      newKey: () => "key-c",
    });

    expect(blockedByUnresolved).toEqual({
      state: "unstorable",
      mayHavePayment: true,
    });

    const emptyShared = memoryStorage();
    const keptTab = memoryStorage();
    const digest = await digestGiftInputs(sameGift);
    keptTab.setItem(
      "asym.checkout.gift-payment.v2",
      JSON.stringify({
        key: "kept-from-sig-a",
        digest,
        kept: true,
        mode: "signed_in",
        owner: "sig-a",
      }),
    );

    const freshBook = createGiftBook({
      locks: lockManager(),
      events: null,
      settleMs: 0,
    });

    const afterKept = await freshBook.claim(sameGift, emptyShared, {
      tab: keptTab,
      owner: "sig-b",
      now: 4,
      newKey: () => "key-fresh-b",
    });

    expect(afterKept).toMatchObject({
      state: "held",
      key: "key-fresh-b",
      reused: false,
    });

    const guestGift = { ...sameGift, mode: "guest" as const };
    const guestDigest = await digestGiftInputs(guestGift);
    const guestShared = memoryStorage();
    const guestTab = memoryStorage();
    guestTab.setItem(
      "asym.checkout.gift-payment.v2",
      JSON.stringify({
        key: "guest-kept-1",
        digest: guestDigest,
        kept: true,
        mode: "guest",
      }),
    );

    const guestBook = createGiftBook({
      locks: lockManager(),
      events: null,
      settleMs: 0,
    });

    const guestClaim = await guestBook.claim(guestGift, guestShared, {
      tab: guestTab,
      now: 5,
      newKey: () => "guest-new-2",
    });

    expect(guestClaim).toMatchObject({
      state: "held",
      key: "guest-kept-1",
      reused: true,
    });
  });
});

describe("AL-2671 N6 part 3f notes: a signed-in key stored by the build before owner tags is the signed-in caller's own once", () => {
  const gift: GiftKeyInputs = {
    lines: [{ fundId: FUND, amountCents: 2500 }],
    coverFees: false,
    isAnonymous: false,
    surface: "donor_account",
    mode: "signed_in",
    contact: { email: "donor@example.test" },
    sourceSiteId: null,
  };

  const book = () =>
    createGiftBook({ locks: lockManager(), events: null, settleMs: 0 });

  it("adopts an untagged key whose payment is unresolved, tags it for the caller, and refuses it to the next session", async () => {
    const shared = memory();
    const name = GIFT_KEY_PREFIX + (await digestGiftInputs(gift));
    shared.setItem(
      name,
      JSON.stringify({
        key: "earlier-key",
        at: 1,
        handedOut: true,
        known: false,
        target: null,
      }),
    );

    const first = book();
    await expect(
      first.claim(gift, shared, {
        tab: memory(),
        owner: "sig-b",
        now: 2,
        newKey: () => "new-key",
      }),
    ).resolves.toMatchObject({
      state: "held",
      key: "earlier-key",
      reused: true,
    });
    expect(JSON.parse(shared.getItem(name) ?? "null")).toEqual({
      key: "earlier-key",
      at: 1,
      handedOut: true,
      known: false,
      target: null,
      mode: "signed_in",
      owner: "sig-b",
    });
    first.release("earlier-key");

    await expect(
      book().claim(gift, shared, {
        tab: memory(),
        owner: "sig-b",
        now: 3,
        newKey: () => "new-key",
      }),
    ).resolves.toMatchObject({
      state: "held",
      key: "earlier-key",
      reused: true,
    });
    await expect(
      book().claim(gift, shared, {
        tab: memory(),
        owner: "sig-c",
        now: 4,
        newKey: () => "new-key",
      }),
    ).resolves.toEqual({ state: "unstorable", mayHavePayment: true });
  });

  it("still refuses an unresolved key tagged for another session", async () => {
    const shared = memory();
    const name = GIFT_KEY_PREFIX + (await digestGiftInputs(gift));

    const stored = {
      key: "their-key",
      at: 1,
      handedOut: true,
      known: false,
      target: null,
      mode: "signed_in",
      owner: "sig-a",
    };

    shared.setItem(name, JSON.stringify(stored));

    await expect(
      book().claim(gift, shared, {
        tab: memory(),
        owner: "sig-b",
        now: 2,
        newKey: () => "new-key",
      }),
    ).resolves.toEqual({ state: "unstorable", mayHavePayment: true });
    expect(JSON.parse(shared.getItem(name) ?? "null")).toEqual(stored);
  });

  it("omits amount from checkoutPath when amountCents is null, 0, or NaN", () => {
    const base = {
      target: { kind: "fund" as const, id: FUND },
      monthly: false,
      coverFees: false,
      sourceSiteId: null,
      returnUrl: null,
    };

    expect(checkoutPath({ ...base, amountCents: null })).not.toContain(
      "amount=",
    );
    expect(checkoutPath({ ...base, amountCents: 0 })).not.toContain("amount=");
    expect(checkoutPath({ ...base, amountCents: Number.NaN })).not.toContain(
      "amount=",
    );
    expect(checkoutPath({ ...base, amountCents: 2500 })).toContain(
      "amount=25.00",
    );
  });
});

describe("AL-705: two signed-in tabs choose opposite fees for the same gift", () => {
  const target = `user:dana|fund:${FUND}`;
  const owner = "dana-session";

  function tabs() {
    const locks = lockManager();
    const shared = memory();
    const book = () => createGiftBook({ locks, events: null, settleMs: 0 });
    const first = book();
    const second = book();

    const claim = async (
      tab: ReturnType<typeof book>,
      key: string,
      coverFees: boolean,
      monthly: boolean,
      pressedAt: number,
      amountCents = 2500,
    ) => {
      const gift = inputs({
        mode: "signed_in",
        surface: "donor_account",
        lines: [{ fundId: FUND, amountCents }],
        contact: { email: `${key}@example.test` },
        coverFees,
        monthly,
      });

      await expect(
        tab.claim(gift, shared, {
          target,
          owner,
          newKey: () => key,
          cardRateBps: coverFees ? 220 : undefined,
          pressedAt,
        }),
      ).resolves.toMatchObject({ state: "held", key });
    };

    return { first, second, shared, claim };
  }

  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ])(
    "stops a waiting press when payment completes under the account lock (monthly %s, fee first %s), then allows a new press",
    async (monthly, covered) => {
      const { first, second, shared, claim } = tabs();
      const pressedAt = Date.now();
      await claim(first, "first", covered, monthly, pressedAt);
      await claim(second, "second", !covered, monthly, pressedAt);
      await expect(
        first.beginSending(shared, "first", target, null),
      ).resolves.toBe("sent");
      await first.markKnown(shared, "first");

      await expect(
        second.beginSending(shared, "second", target, null),
      ).resolves.toEqual({ key: "first", cardRateBps: covered ? 220 : 290 });
      second.release("second");

      await claim(second, "second", !covered, monthly, Date.now() + 1);
      await expect(
        second.beginSending(shared, "second", target, null),
      ).resolves.toBe("sent");
    },
  );

  it("does not send either way past an unreadable account record", async () => {
    const { second, shared, claim } = tabs();
    await claim(second, "second", true, true, Date.now());
    shared.setItem(`${GIFT_KEY_PREFIX}broken`, "{");

    await expect(
      second.beginSending(shared, "second", target, null),
    ).resolves.toBe("unstorable");
  });

  it("keeps an unknown payment closed to another press but distinguishes a different amount once paid", async () => {
    const { first, second, shared, claim } = tabs();
    const pressedAt = Date.now();
    await claim(first, "first", false, true, pressedAt);
    await claim(second, "second", true, true, pressedAt, 4000);
    await expect(
      first.beginSending(shared, "first", target, null),
    ).resolves.toBe("sent");
    await expect(
      second.beginSending(shared, "second", target, null),
    ).resolves.toBe("unresolved");
    await first.markKnown(shared, "first");
    await expect(
      second.beginSending(shared, "second", target, null),
    ).resolves.toBe("sent");
  });
});

describe("AL-705: a guest's gift with the card fee and the same gift without it, one at a time", () => {
  const withFee = inputs({ coverFees: true });

  const press = async (
    book: ReturnType<typeof createGiftBook>,
    shared: ReturnType<ReturnType<typeof laggingTabs>>,
    gift: GiftKeyInputs,
    key: string,
    pressedAt?: number,
  ) => {
    await expect(
      book.claim(gift, shared, {
        newKey: () => key,
        cardRateBps: gift.coverFees ? 220 : undefined,
        pressedAt,
      }),
    ).resolves.toMatchObject({ state: "held", key });

    return await book.beginSending(shared, key, "guest|fund:F", null);
  };

  it("two tabs give it at one instant over a lagging store: one is sent, the other is told about it", async () => {
    const tabStore = laggingTabs(100);
    const locks = lockManager();
    const book = () => createGiftBook({ locks, events: null, settleMs: 150 });

    const answers = await Promise.all([
      press(book(), tabStore(), withFee, "k1"),
      press(book(), tabStore(), inputs(), "k2"),
    ]);

    const told = answers.filter((answer) => answer !== "sent");
    expect(told).toHaveLength(1);
    expect(told[0]).toHaveProperty("cardRateBps");
  });

  it("a payment received after the donor pressed Give in the other tab is told there, and a later press gives again", async () => {
    const shared = memory();
    const locks = lockManager();
    const first = createGiftBook({ locks, events: null, settleMs: 0 });
    const second = createGiftBook({ locks, events: null, settleMs: 0 });
    const pressedAt = Date.now();
    await expect(press(first, shared, withFee, "k1")).resolves.toBe("sent");
    await first.markKnown(shared, "k1");

    await expect(
      press(second, shared, inputs(), "k2", pressedAt),
    ).resolves.toEqual({ key: "k1", cardRateBps: 220 });
    await expect(
      press(second, shared, inputs(), "k2", Date.now() + 1),
    ).resolves.toBe("sent");
  });

  it("nothing is sent while the other one's record can't be read", async () => {
    const shared = memory();
    shared.setItem(GIFT_KEY_PREFIX + (await digestGiftInputs(withFee)), "{");

    const book = createGiftBook({
      locks: lockManager(),
      events: null,
      settleMs: 0,
    });

    await expect(press(book, shared, inputs(), "k1")).resolves.toBe(
      "unreadable",
    );
  });
});

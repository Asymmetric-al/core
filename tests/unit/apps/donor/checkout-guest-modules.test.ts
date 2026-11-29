import { beforeEach, describe, expect, it } from "vitest";

import {
  createGiftBook,
  digestGiftInputs,
  forgetGiftKey,
  forgetPageGifts,
  giftKeyFor,
  rememberedPayment,
  rememberPayment,
  type GiftKeyInputs,
  type GiftLocks,
} from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key";
import {
  checkoutPath,
  checkoutSurface,
  handOffHref,
  parseTypedAmount,
  readCheckoutLink,
} from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-targets";
import {
  CHECKOUT_WORDS,
  FINAL_STATES,
  intakeRefusalWords,
  paymentStateNotice,
} from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-words";

const FUND = "11111111-1111-4111-8111-111111111111";
const WORKER = "22222222-2222-4222-8222-222222222222";
const SITE = "33333333-3333-4333-8333-333333333333";

function memory() {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  };
}

const HOUR = 60 * 60 * 1000;

beforeEach(() => forgetPageGifts?.());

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
      if (refuse(writes))
        throw new DOMException(
          "The quota has been exceeded.",
          "QuotaExceededError",
        );
      base.setItem(k, v);
    },
    get length() {
      return base.store.size;
    },
  };
}

function laggingTabs(lag: number) {
  const truth = new Map<string, string>();
  const caches: Array<Map<string, string>> = [];
  const deliver = (from: Map<string, string>, k: string) => {
    for (const other of caches)
      if (other !== from)
        setTimeout(() => {
          const now = truth.get(k);
          if (now === undefined) other.delete(k);
          else other.set(k, now);
        }, lag);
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

function serialLocks(): GiftLocks {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request<T>(name: string, callback: () => Promise<T>): Promise<T> {
      const run = (tails.get(name) ?? Promise.resolve()).then(
        callback,
        callback,
      );
      tails.set(
        name,
        run.catch(() => undefined),
      );
      return run;
    },
  };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
        maxCents: 2_000,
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
        maxCents: 2_000,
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

  it("no sentence promises a receipt, a match, an account or a claim, and key reuse never says nothing was charged before", () => {
    for (const text of Object.values(CHECKOUT_WORDS)) {
      expect(text).not.toMatch(
        /receipt|matched|added to your account|claim your giving history/i,
      );
    }
    expect(CHECKOUT_WORDS.keyReused).not.toContain("Your card wasn't charged");
    expect(CHECKOUT_WORDS.received).toBe("Your gift was received.");
    expect(CHECKOUT_WORDS).not.toHaveProperty("claimOffer");
  });

  it("a payment's state reads its sentence: received only on success, declined only of a card that was tried", () => {
    expect(paymentStateNotice({ status: "succeeded" })).toEqual({
      tone: "success",
      text: "Your gift was received.",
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
    expect(FINAL_STATES.has("canceled")).toBe(false);
  });
});

describe("AL-2681 PR 2b, the inventory ruling 6 and fix round X4: one key for each gift across the browser's tabs", () => {
  it("two tabs with the same gift send the same key; another amount, fee choice or anonymity makes a new one", async () => {
    const shared = memory();
    let n = 0;
    const next = () => `key-${(n += 1)}`;
    const first = await giftKeyFor(inputs(), shared, 1_000, next);
    expect(first).toEqual({ key: "key-1", reused: false });
    expect(await giftKeyFor(inputs(), shared, 2_000, next)).toEqual({
      key: "key-1",
      reused: true,
    });
    const amount = await giftKeyFor(
      inputs({ lines: [{ fundId: FUND, amountCents: 3000 }] }),
      shared,
      3_000,
      next,
    );
    expect(amount.key).not.toBe("key-1");
  });

  it("the key covers the contact as the server normalises it, the mode and the source Site", async () => {
    const shared = memory();
    let n = 0;
    const next = () => `key-${(n += 1)}`;
    const base = (await giftKeyFor(inputs(), shared, 1_000, next)).key;
    const same = await giftKeyFor(
      inputs({
        contact: {
          email: "  GAIL@Example.test ",
          firstName: " Gail ",
          lastName: "Guest",
        },
      }),
      shared,
      1_000,
      next,
    );
    expect(same.key).toBe(base);
    for (const changed of [
      inputs({ contact: { email: "gail@example.org" } }),
      inputs({ contact: { email: "gail@example.test", firstName: "Gale" } }),
      inputs({ mode: "signed_in" }),
      inputs({ sourceSiteId: SITE }),
    ])
      expect((await giftKeyFor(changed, shared, 1_000, next)).key).not.toBe(
        base,
      );
  });

  it("the shared store keeps one key for each gift: a second gift does not take the first's key, and the first gift's key comes back", async () => {
    const shared = memory();
    let n = 0;
    const next = () => `key-${(n += 1)}`;
    const first = (await giftKeyFor(inputs(), shared, 1_000, next)).key;
    const other = (
      await giftKeyFor(
        inputs({ lines: [{ missionaryId: WORKER, amountCents: 2500 }] }),
        shared,
        2_000,
        next,
      )
    ).key;
    expect(other).not.toBe(first);
    expect((await giftKeyFor(inputs(), shared, 3_000, next)).key).toBe(first);
  });

  it("forgetting a key removes only that key; nothing personal is stored", async () => {
    const shared = memory();
    const tab = memory();
    let n = 0;
    const next = () => `key-${(n += 1)}`;
    const first = (await giftKeyFor(inputs(), shared, 1_000, next)).key;
    const other = (
      await giftKeyFor(
        inputs({ lines: [{ missionaryId: WORKER, amountCents: 2500 }] }),
        shared,
        1_000,
        next,
      )
    ).key;
    forgetGiftKey(shared, first);
    expect((await giftKeyFor(inputs(), shared, 1_000, next)).key).not.toBe(
      first,
    );
    expect(
      (
        await giftKeyFor(
          inputs({ lines: [{ missionaryId: WORKER, amountCents: 2500 }] }),
          shared,
          1_000,
          next,
        )
      ).key,
    ).toBe(other);
    for (const [name, value] of shared.store)
      expect(`${name} ${value}`).not.toMatch(/@|Gail|Guest|example/);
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
    const first = (await giftKeyFor(inputs(), shared, 1_000, next)).key;
    for (const later of [31 * 60 * 1000, 6 * HOUR, 3 * 24 * HOUR])
      expect(await giftKeyFor(inputs(), shared, 1_000 + later, next)).toEqual({
        key: first,
        reused: true,
      });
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
    const first = (await giftKeyFor(inputs(), shared, 1_000, next)).key;
    const other = inputs({
      lines: [{ missionaryId: WORKER, amountCents: 2500 }],
    });
    const second = (await giftKeyFor(other, secondTab, 1_000, next)).key;
    expect(second).not.toBe(first);
    expect(await giftKeyFor(inputs(), shared, 2_000, next)).toEqual({
      key: first,
      reused: true,
    });
    expect(await giftKeyFor(other, shared, 2_000, next)).toEqual({
      key: second,
      reused: true,
    });
  });
});

describe("AL-2681 part C item 52: a key is marked once a payment was handed out for it, and every tab reads the mark", () => {
  it("a key no payment was handed out for is unmarked; once marked, another tab's read of the store says so, and other gifts stay unmarked", async () => {
    const shared = memory();
    const tabA = createGiftBook({ settleMs: 0 });
    const tabB = createGiftBook({ settleMs: 0 });
    let n = 0;
    const next = () => `key-${(n += 1)}`;
    const first = (await tabA.keyFor(inputs(), shared, { newKey: next })).key;
    const other = (
      await tabA.keyFor(
        inputs({ lines: [{ missionaryId: WORKER, amountCents: 2500 }] }),
        shared,
        { newKey: next },
      )
    ).key;
    expect(tabA.mayHavePayment(shared, first)).toBe(false);
    expect(await tabA.markHandedOut(shared, first)).toBe(true);
    expect(await tabB.keyFor(inputs(), shared, { newKey: next })).toEqual({
      key: first,
      reused: true,
    });
    expect(tabB.mayHavePayment(shared, first)).toBe(true);
    expect(tabB.mayHavePayment(shared, other)).toBe(false);
  });
});

describe("AL-2681 part C fix round F1: a gift's key and its mark cannot be lost, by a storage that refuses or by another tab", () => {
  it("a storage that refuses every write: every Give of the gift in this page sends the key it minted first, and any refusal is worded as if a payment may exist", async () => {
    const shared = storeWith(() => true);
    const tab = createGiftBook({ settleMs: 0 });
    let n = 0;
    const next = () => `key-${(n += 1)}`;
    const first = await tab.keyFor(inputs(), shared, { newKey: next });
    expect(first).toEqual({ key: "key-1", reused: false });
    expect(await tab.keyFor(inputs(), shared, { newKey: next })).toEqual({
      key: "key-1",
      reused: true,
    });
    expect(tab.mayHavePayment(shared, "key-1")).toBe(true);
    expect(await tab.markHandedOut(shared, "key-1")).toBe(true);
    expect(shared.store.size).toBe(0);
  });

  it("before it mints, a page asks the payment this tab remembered for the same gift", async () => {
    const shared = storeWith(() => true);
    const tabStore = memory();
    rememberPayment(tabStore, {
      key: "k-remembered",
      digest: await digestGiftInputs(inputs()),
      clientSecret: "pi_1_secret_x",
      account: "acct_1",
      publishableKey: "pk_test_1",
      target: { kind: "fund", id: FUND },
    });
    const reloaded = createGiftBook({ settleMs: 0 });
    expect(
      await reloaded.keyFor(inputs(), shared, {
        tab: tabStore,
        newKey: () => "k-new",
      }),
    ).toEqual({ key: "k-remembered", reused: true });
    expect(reloaded.mayHavePayment(shared, "k-remembered")).toBe(true);
  });

  it("the key's entry is stored but the mark's write is refused: the mark is reported lost, so the page takes no payment, and a payment is held possible", async () => {
    const shared = storeWith((write) => write === 2);
    const tab = createGiftBook({ settleMs: 0 });
    const { key } = await tab.keyFor(inputs(), shared, { newKey: () => "k1" });
    expect(shared.store.size).toBe(1);
    expect(await tab.markHandedOut(shared, key)).toBe(false);
    expect(tab.mayHavePayment(shared, key)).toBe(true);
  });

  it("two tabs start one gift at one instant under a lock while storage lags less than the settle: they send one key", async () => {
    const tabStore = laggingTabs(10);
    const locks = serialLocks();
    const viewA = tabStore();
    const viewB = tabStore();
    const tabA = createGiftBook({ locks, settleMs: 50 });
    const tabB = createGiftBook({ locks, settleMs: 50 });
    const [a, b] = await Promise.all([
      tabA.keyFor(inputs(), viewA, { newKey: () => "kA" }),
      tabB.keyFor(inputs(), viewB, { newKey: () => "kB" }),
    ]);
    expect(a.key).toBe(b.key);
  });

  it("storage lagging longer than the settle can give the second tab its own key, but then the first tab's mark finds another key and takes no payment: at most one tab takes one", async () => {
    const tabStore = laggingTabs(200);
    const locks = serialLocks();
    const viewA = tabStore();
    const viewB = tabStore();
    const tabA = createGiftBook({ locks, settleMs: 50 });
    const tabB = createGiftBook({ locks, settleMs: 50 });
    const [a, b] = await Promise.all([
      tabA.keyFor(inputs(), viewA, { newKey: () => "kA" }),
      tabB.keyFor(inputs(), viewB, { newKey: () => "kB" }),
    ]);
    await wait(300);
    const marked = [
      await tabA.markHandedOut(viewA, a.key),
      await tabB.markHandedOut(viewB, b.key),
    ];
    expect(a.key === b.key || marked.filter(Boolean).length === 1).toBe(true);
    expect(marked.filter(Boolean).length).toBeGreaterThanOrEqual(1);
    if (a.key !== b.key) expect(tabA.mayHavePayment(viewA, a.key)).toBe(true);
  });

  it("without the Web Locks API, a page writes its key, waits the settle, reads again and sends the key that then stands", async () => {
    const tabStore = laggingTabs(10);
    const viewA = tabStore();
    const viewB = tabStore();
    const tabA = createGiftBook({ locks: null, settleMs: 50 });
    const tabB = createGiftBook({ locks: null, settleMs: 50 });
    const [a, b] = await Promise.all([
      tabA.keyFor(inputs(), viewA, { newKey: () => "kA" }),
      tabB.keyFor(inputs(), viewB, { newKey: () => "kB" }),
    ]);
    expect(a.key).toBe(b.key);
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
      sourceSiteId: SITE,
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
      coverFees: false,
      sourceSiteId: null,
    });
  });

  it("the hand-off to the home carries plain parameters only: the target, the amount, the fee choice and the source Site", () => {
    const href = handOffHref({
      homeHost: "home.give.example.test",
      target: { kind: "fund", id: FUND },
      amountCents: 2500,
      coverFees: true,
      sourceSiteId: SITE,
    });
    const url = new URL(href);
    expect(url.host).toBe("home.give.example.test");
    expect(url.pathname).toBe("/checkout");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      fund_id: FUND,
      amount: "25.00",
      coverFees: "1",
      sourceSiteId: SITE,
    });
    expect(
      checkoutPath({
        target: { kind: "missionary", id: WORKER },
        amountCents: 750,
        coverFees: false,
        sourceSiteId: null,
      }),
    ).toBe(`/checkout?missionary_id=${WORKER}&amount=7.50&coverFees=0`);
  });

  it("an address carrying a source Site that arrives at a home is the account surface, whatever else the name serves (fix round X6.1)", () => {
    expect(
      checkoutSurface({
        hostSurface: "website",
        isHome: true,
        sourceSiteId: SITE,
      }),
    ).toBe("donor_account");
    expect(
      checkoutSurface({
        hostSurface: "website",
        isHome: true,
        sourceSiteId: null,
      }),
    ).toBe("website");
    expect(
      checkoutSurface({
        hostSurface: "website",
        isHome: false,
        sourceSiteId: SITE,
      }),
    ).toBe("website");
    expect(
      checkoutSurface({
        hostSurface: "donor_account",
        isHome: true,
        sourceSiteId: null,
      }),
    ).toBe("donor_account");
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
    ["50.50", 5_050],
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
    expect(
      intakeRefusalWords(
        { status: 429, error: "too_many_requests", bucket: "person" },
        true,
      ),
    ).toBe(CHECKOUT_WORDS.personBucket);
    expect(
      intakeRefusalWords({ status: 400, error: "target_not_found" }, true),
    ).toBe(CHECKOUT_WORDS.targetNotFound);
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
  const limited = (bucket: string, retryAfterSeconds?: unknown) =>
    ({
      status: 429,
      error: "too_many_requests",
      bucket,
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    }) as Parameters<typeof intakeRefusalWords>[0];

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

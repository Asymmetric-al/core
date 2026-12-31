import { createHash } from "node:crypto";

import * as fc from "fast-check";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  createGiftBook,
  forgetPayment,
  GIFT_KEY_PREFIX,
  rememberedPayment,
  rememberPayment,
} from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key";
import type {
  GiftKeyInputs,
  GiftLocks,
} from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key";

const GIFT_CENTS = 10_000;
const LAG_MS = 20;
const RUNS = 5000;
const TARGET = { kind: "fund", id: "fund-1" } as const;
const SCOPE = "guest|fund:fund-1";

const FEE_CENTS = new Map([
  [220, 256],
  [290, 330],
  [500, 558],
]);

const RATE_OF_THE_EARLIER_SERVER = 290;

type Offered = { startsTicked: boolean; rateBps: number } | null;

const feeAt = (rateBps: number | undefined) =>
  FEE_CENTS.get(rateBps ?? RATE_OF_THE_EARLIER_SERVER) ?? 0;

const rateWithFee = (feeCents: number) =>
  [...FEE_CENTS].find(([, cents]) => cents === feeCents)?.[0];

const gift = (coverFees: boolean): GiftKeyInputs => ({
  lines: [{ fundId: TARGET.id, amountCents: GIFT_CENTS }],
  coverFees,
  isAnonymous: false,
  surface: "website",
  mode: "guest",
  contact: { email: "gail@example.test" },
  sourceSiteId: null,
});

type Tab = {
  number: number;
  open: boolean;
  closed: Promise<void>;
  close: () => void;
};

function newTab(number: number): Tab {
  const { promise, resolve } = Promise.withResolvers<undefined>();

  const tab: Tab = {
    number,
    open: true,
    closed: promise.then(() => undefined),
    close: () => {
      tab.open = false;
      resolve(undefined);
    },
  };

  return tab;
}

function browserLocks() {
  const held = new Set<string>();
  const waiting = new Map<string, (() => void)[]>();

  const letGo = (name: string) => {
    held.delete(name);
    waiting.get(name)?.shift()?.();
  };

  return (tab: Tab): GiftLocks => ({
    async request(name, { ifAvailable }, onGrant) {
      while (held.has(name)) {
        if (ifAvailable) {
          await onGrant(null);

          return;
        }

        const { promise, resolve } = Promise.withResolvers<undefined>();
        const queue = waiting.get(name) ?? [];
        queue.push(() => resolve(undefined));
        waiting.set(name, queue);
        await promise;
      }

      if (!tab.open) {
        waiting.get(name)?.shift()?.();

        return;
      }

      held.add(name);

      try {
        await Promise.race([onGrant({ name }), tab.closed]);
      } finally {
        letGo(name);
      }
    },
  });
}

function browserStorage() {
  const truth = new Map<string, string>();
  const views = new Map<Tab, Map<string, string>>();
  const refusals = new Map<Tab, number>();

  const change = (tab: Tab, name: string, value: string | null) => {
    if (!tab.open) {
      return;
    }

    const apply = (store: Map<string, string>) => {
      if (value === null) {
        store.delete(name);
      } else {
        store.set(name, value);
      }
    };

    apply(truth);

    for (const [other, view] of views) {
      if (other === tab) {
        apply(view);
      } else {
        setTimeout(() => apply(view), LAG_MS);
      }
    }
  };

  return {
    damage: (index: number) => {
      const names = [...truth.keys()].sort();
      const name = names[index % Math.max(1, names.length)];

      if (name) {
        for (const store of [truth, ...views.values()]) {
          store.set(name, "{");
        }
      }
    },
    refuseRead: (tab: Tab, after: number) => refusals.set(tab, after),
    viewOf: (tab: Tab) => {
      const view = new Map(truth);
      views.set(tab, view);

      return {
        getItem: (name: string) => {
          const left = refusals.get(tab);

          if (left !== undefined && name.startsWith(GIFT_KEY_PREFIX)) {
            refusals.set(tab, left - 1);

            if (left <= 0) {
              refusals.delete(tab);
              throw new DOMException("Refused", "SecurityError");
            }
          }

          return view.get(name) ?? null;
        },
        setItem: (name: string, value: string) => change(tab, name, value),
        removeItem: (name: string) => change(tab, name, null),
        key: (index: number) => [...view.keys()][index] ?? null,
        get length() {
          return view.size;
        },
      };
    },
  };
}

function sessionStorage() {
  const items = new Map<string, string>();

  return {
    getItem: (name: string) => items.get(name) ?? null,
    setItem: (name: string, value: string) => {
      items.set(name, value);
    },
    removeItem: (name: string) => {
      items.delete(name);
    },
  };
}

type Payment = {
  secret: string;
  amountCents: number;
  status: "requires_payment_method" | "succeeded";
};

type Attempt = {
  press: number;
  told: ReadonlySet<string>;
  payment: Payment;
  state: "on its way" | "paid" | "declined" | "never arrived";
  answer: (result: "paid" | "declined" | "lost") => void;
};

type DonateRequest = { key: string; coverFees: boolean; rateBps?: number };

type DonateAnswer =
  | { status: 200; secret: string; amountCents: number }
  | { status: 409; error: "fee_changed"; offered: Offered }
  | { status: 409; error: "idempotency_key_reused" | "gift_already_completed" }
  | { status: 502 };

type Sent = {
  request: DonateRequest;
  answered: DonateAnswer | null;
  answer: (answer: DonateAnswer) => void;
};

function newWorld(first: Offered) {
  const storage = browserStorage();
  const locks = browserLocks();
  const sessions = [sessionStorage(), sessionStorage()];
  const requests: Sent[] = [];
  const attempts: Attempt[] = [];
  const payments = new Map<string, Payment>();
  const told = new Set<string>();
  const givenAgain = new Set<string>();
  const failures: unknown[] = [];

  const gifts = new Map<
    string,
    { coverFees: boolean; feeCents: number; payment: Payment }
  >();

  const world = { offered: first, earlierServer: false, presses: 0 };

  const taken = ({ secret, amountCents }: Payment): DonateAnswer => ({
    status: 200,
    secret,
    amountCents,
  });

  const serve = (request: DonateRequest): DonateAnswer => {
    const { key, coverFees, rateBps } = request;

    const chargedRate = world.earlierServer
      ? RATE_OF_THE_EARLIER_SERVER
      : rateBps;

    const feeCents = coverFees ? feeAt(chargedRate) : 0;
    const known = gifts.get(key);

    if (known) {
      if (known.coverFees !== coverFees || known.feeCents !== feeCents) {
        return { status: 409, error: "idempotency_key_reused" };
      }

      return known.payment.status === "succeeded"
        ? { status: 409, error: "gift_already_completed" }
        : taken(known.payment);
    }

    if (
      coverFees &&
      !world.earlierServer &&
      world.offered?.rateBps !== rateBps
    ) {
      return { status: 409, error: "fee_changed", offered: world.offered };
    }

    const payment: Payment = {
      secret: `pi_${gifts.size + 1}`,
      amountCents: GIFT_CENTS + feeCents,
      status: "requires_payment_method",
    };

    gifts.set(key, { coverFees, feeCents, payment });
    payments.set(payment.secret, payment);

    return taken(payment);
  };

  return {
    world,
    storage,
    locks,
    sessions,
    told,
    givenAgain,
    failures,
    attempts,
    requests,
    payment: (secret: string) => {
      const payment = payments.get(secret);
      assert.isDefined(payment);

      return payment;
    },
    paymentUnder: (key: string) => gifts.get(key)?.payment.secret ?? "none",
    donate: (request: DonateRequest) => {
      const { promise, resolve } = Promise.withResolvers<DonateAnswer>();
      requests.push({ request, answered: null, answer: resolve });

      return promise;
    },
    arrive: (sent: Sent) => {
      sent.answered ??= serve(sent.request);
    },
    confirm: (payment: Payment, press: number, heard: ReadonlySet<string>) => {
      const { promise, resolve } = Promise.withResolvers<
        "paid" | "declined" | "lost"
      >();

      attempts.push({
        press,
        told: heard,
        payment,
        state: "on its way",
        answer: resolve,
      });

      return promise;
    },
    land: (attempt: Attempt, result: "paid" | "declined") => {
      if (attempt.state !== "on its way") {
        return;
      }

      for (const before of attempts.slice(0, attempts.indexOf(attempt))) {
        if (
          before.payment === attempt.payment &&
          before.state === "on its way"
        ) {
          before.state = "never arrived";
        }
      }

      if (attempt.payment.status === "succeeded") {
        attempt.state = "never arrived";

        return;
      }

      attempt.state = result;

      if (result === "paid") {
        attempt.payment.status = "succeeded";
      }
    },
  };
}

type World = ReturnType<typeof newWorld>;

type ShownPage = {
  offered: Offered;
  chosen: boolean | null;
  earlier: { coverFees: boolean; feeCents?: number } | null;
  final: string | null;
  busy: boolean;
};

type Press = { number: number; told: ReadonlySet<string> };

type NotSent = Exclude<
  Awaited<ReturnType<ReturnType<typeof createGiftBook>["beginSending"]>>,
  "sent"
>;

function openPage(at: World, number: number) {
  const tab = newTab(number);
  const shared = at.storage.viewOf(tab);
  const session = at.sessions[number];
  assert.isDefined(session);
  const events = new EventTarget();
  const book = createGiftBook({ locks: at.locks(tab), events });

  const page: ShownPage = {
    offered: at.world.offered,
    chosen: null,
    earlier: null,
    final: null,
    busy: false,
  };

  const noted = async (step: Promise<void>) => {
    try {
      await step;
    } catch (error) {
      at.failures.push(error);
    }
  };

  const covers = () =>
    page.earlier?.coverFees ??
    (page.offered !== null && (page.chosen ?? page.offered.startsTicked));

  const fee = () => {
    if (!covers()) {
      return 0;
    }

    return (
      page.earlier?.feeCents ?? (page.offered ? feeAt(page.offered.rateBps) : 0)
    );
  };

  const showOtherAnswer = (other: NotSent, coverFees: boolean) => {
    if (
      other === "unreadable" ||
      other === "unresolved" ||
      other === "unstorable" ||
      "state" in other
    ) {
      return;
    }

    page.earlier = {
      coverFees: !coverFees,
      feeCents: coverFees ? undefined : feeAt(other.cardRateBps),
    };
  };

  const received = (key: string) => {
    at.told.add(at.paymentUnder(key));
    page.final = key;
  };

  const confirm = async (
    secret: string,
    key: string,
    mayBePaid: boolean,
    press: Press,
  ) => {
    const payment = at.payment(secret);

    if (!book.holds(key)) {
      return;
    }

    if (payment.amountCents !== GIFT_CENTS + fee()) {
      if (!mayBePaid) {
        book.markUnpaid(shared, key);
      }

      const feeCents = payment.amountCents - GIFT_CENTS;
      const paymentRate = covers() ? rateWithFee(feeCents) : undefined;

      if (paymentRate !== undefined) {
        book.replaceCardRate(shared, key, paymentRate);
        page.earlier = { coverFees: true, feeCents };
      }

      book.release(key);

      return;
    }

    const result = await at.confirm(
      payment,
      press.number,
      new Set([...press.told, ...at.givenAgain]),
    );

    if (!tab.open) {
      return;
    }

    if (result === "declined") {
      book.markUnpaid(shared, key);
    } else if (at.payment(secret).status === "succeeded") {
      await book.markKnown(shared, key);
      received(key);
    }
  };

  const give = async (press: Press) => {
    const pressedAt = Date.now();
    const coverFees = covers();
    const inputs = gift(coverFees);

    const other = await book.withOtherFeeAnswer(
      shared,
      session,
      inputs,
      pressedAt,
    );

    if (!tab.open) {
      return;
    }

    if (other !== null) {
      showOtherAnswer(other, coverFees);

      return;
    }

    const claimed = await book.claim(inputs, shared, {
      tab: session,
      target: SCOPE,
      cardRateBps: coverFees ? page.offered?.rateBps : undefined,
      pressedAt,
    });

    if (!tab.open || claimed.state !== "held") {
      return;
    }

    const { key, digest, cardRateBps } = claimed;
    const mayBePaid = book.mayBePaid(shared, key, []);
    const held = rememberedPayment(session);

    if (held?.key !== key && coverFees && feeAt(cardRateBps) !== fee()) {
      book.release(key);
      page.earlier =
        cardRateBps === page.offered?.rateBps
          ? null
          : { coverFees, feeCents: feeAt(cardRateBps) };

      return;
    }

    if (held?.key === key) {
      if (at.payment(held.clientSecret).status === "succeeded") {
        await book.markKnown(shared, key);
        received(key);

        return;
      }

      const reserved = await book.beginSending(shared, key, SCOPE, null);

      if (!tab.open) {
        return;
      }

      if (reserved !== "sent") {
        book.release(key);
        showOtherAnswer(reserved, coverFees);

        return;
      }

      if (!(await book.markHandedOut(shared, key))) {
        forgetPayment(session);
        book.release(key);

        return;
      }

      await confirm(held.clientSecret, key, mayBePaid, press);

      return;
    }

    const wasUnresolved = book.mayHavePayment(shared, key);
    const reserved = await book.beginSending(shared, key, SCOPE, null);

    if (!tab.open) {
      return;
    }

    if (reserved !== "sent") {
      book.release(key);
      showOtherAnswer(reserved, coverFees);

      return;
    }

    const answer = await at.donate({
      key,
      coverFees,
      rateBps: coverFees ? cardRateBps : undefined,
    });

    if (!tab.open) {
      return;
    }

    if (answer.status === 502) {
      book.release(key);

      return;
    }

    if (answer.status === 409) {
      if (!mayBePaid) {
        await book.markAnswered(shared, key);
      }

      if (answer.error === "fee_changed") {
        const { offered } = answer;

        if (offered && book.replaceCardRate(shared, key, offered.rateBps)) {
          book.release(key);
        } else if (offered && book.mayHavePayment(shared, key)) {
          book.release(key);

          return;
        } else {
          await book.forget(shared, key, session);
        }

        page.earlier = null;
        page.offered = offered;
        page.chosen = offered ? true : page.chosen;

        return;
      }

      if (answer.error === "idempotency_key_reused") {
        if (wasUnresolved) {
          book.release(key);

          return;
        }

        page.earlier = null;
        await book.forget(shared, key, session);

        return;
      }

      await book.markKnown(shared, key);
      received(key);

      return;
    }

    if (!(await book.markHandedOut(shared, key))) {
      forgetPayment(session);
      book.release(key);

      return;
    }

    rememberPayment(session, {
      key,
      cardRateBps: coverFees ? cardRateBps : undefined,
      digest,
      clientSecret: answer.secret,
      account: "acct_1",
      publishableKey: "pk_test_1",
      target: TARGET,
      mode: "guest",
    });
    await confirm(answer.secret, key, mayBePaid, press);
  };

  const held = rememberedPayment(session);

  if (held && at.payment(held.clientSecret).status === "succeeded") {
    received(held.key);
    book.markKnown(shared, held.key).catch(() => undefined);
  }

  return {
    tab,
    close: () => {
      events.dispatchEvent(new Event("pagehide"));
      tab.close();
    },
    tick: () => {
      if (!page.busy && page.final === null && page.offered) {
        page.chosen = !covers();
        page.earlier = null;
      }
    },
    press: async () => {
      if (page.busy) {
        return;
      }

      if (page.final !== null) {
        at.givenAgain.add(at.paymentUnder(page.final));
        forgetPayment(session);
        const again = page.final;
        page.final = null;
        page.earlier = null;
        await noted(book.forget(shared, again));

        return;
      }

      page.busy = true;
      at.world.presses += 1;

      await noted(give({ number: at.world.presses, told: new Set(at.told) }));
      page.busy = false;
    },
  };
}

const tabNumber = fc.nat({ max: 1 });

const offeredFee = fc.constantFrom<Offered>(
  null,
  { startsTicked: true, rateBps: 290 },
  { startsTicked: false, rateBps: 290 },
  { startsTicked: true, rateBps: 220 },
  { startsTicked: false, rateBps: 500 },
);

const press = fc.record({ what: fc.constant("give"), tab: tabNumber });

const pause = fc.record({
  what: fc.constant("time passes"),
  ms: fc.constantFrom(120, 55, 25, 5),
});

const server = fc.record({
  what: fc.constant("server"),
  which: fc.nat({ max: 2 }),
  does: fc.constantFrom("answers", "answers", "answers", "saves", "fails"),
});

const bank = fc.record({
  what: fc.constant("bank"),
  which: fc.nat({ max: 2 }),
  does: fc.constantFrom("takes", "declines", "loses"),
  heard: fc.boolean(),
});

const event = fc.oneof(
  { weight: 4, arbitrary: press },
  { weight: 5, arbitrary: pause },
  { weight: 4, arbitrary: server },
  { weight: 3, arbitrary: bank },
  {
    weight: 4,
    arbitrary: fc.record({ what: fc.constant("open"), tab: tabNumber }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ what: fc.constant("close"), tab: tabNumber }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ what: fc.constant("tick"), tab: tabNumber }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      what: fc.constant("organization"),
      offered: offeredFee,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      what: fc.constant("release"),
      earlierServer: fc.boolean(),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      what: fc.constant("damage"),
      record: fc.nat({ max: 1 }),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      what: fc.constant("refused read"),
      tab: tabNumber,
      after: fc.nat({ max: 8 }),
    }),
  },
);

const wait = { what: "time passes", ms: 120 } as const;

const journey = fc
  .array(
    fc.oneof(
      { weight: 3, arbitrary: event.map((one) => [one]) },
      {
        weight: 2,
        arbitrary: fc
          .tuple(press, server, bank)
          .map(([give, answer, paid]) => [give, wait, answer, paid]),
      },
      {
        weight: 1,
        arbitrary: fc
          .tuple(press, server)
          .map(([give, answer]) => [give, wait, answer]),
      },
    ),
    { maxLength: 24, size: "max" },
  )
  .map((parts) => parts.flat());

type GiftEvent = typeof event extends fc.Arbitrary<infer Value> ? Value : never;

const TICKED = { startsTicked: true, rateBps: 290 };
const TICKED_AT_220 = { startsTicked: true, rateBps: 220 };
const gives = (tab: number): GiftEvent => ({ what: "give", tab });
const ticks = (tab: number): GiftEvent => ({ what: "tick", tab });
const opens = (tab: number): GiftEvent => ({ what: "open", tab });
const answers: GiftEvent = { what: "server", which: 0, does: "answers" };

const takes = (heard: boolean): GiftEvent => ({
  what: "bank",
  which: 0,
  does: "takes",
  heard,
});

const FOUND: [string, Offered, GiftEvent[]][] = [
  [
    "two tabs give at once, one with the fee and one without",
    TICKED,
    [
      ticks(0),
      gives(0),
      gives(1),
      wait,
      answers,
      takes(false),
      gives(0),
      wait,
      answers,
      takes(false),
    ],
  ],
  [
    "the first payment is received while the other tab's press waits",
    TICKED,
    [
      ticks(0),
      gives(0),
      gives(1),
      wait,
      answers,
      takes(false),
      opens(0),
      gives(1),
      wait,
      answers,
      takes(false),
    ],
  ],
  [
    "the record of the gift with the fee is damaged",
    TICKED_AT_220,
    [
      gives(0),
      wait,
      answers,
      { what: "damage", record: 0 },
      { what: "organization", offered: null },
      opens(1),
      gives(1),
      wait,
      answers,
    ],
  ],
  [
    "the server knows the key with another total",
    TICKED_AT_220,
    [
      gives(0),
      wait,
      answers,
      takes(false),
      { what: "release", earlierServer: true },
      { what: "close", tab: 0 },
      gives(1),
      wait,
      answers,
      gives(1),
      wait,
      answers,
      gives(1),
      wait,
      answers,
      takes(true),
    ],
  ],
  [
    "the page is loaded again while a confirmation is on its way, and asks about another total",
    TICKED,
    [
      gives(0),
      wait,
      answers,
      { what: "organization", offered: TICKED_AT_220 },
      opens(0),
      gives(0),
      wait,
      answers,
      ticks(0),
      gives(0),
      wait,
      answers,
      takes(true),
    ],
  ],
];

const quiet = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

const pick = <Item>(items: readonly Item[], which: number) =>
  items[which % Math.max(1, items.length)];

async function play(first: Offered, events: readonly GiftEvent[]) {
  const at = newWorld(first);
  const pages = [openPage(at, 0), openPage(at, 1)];
  const unanswered = new Set<Sent>();
  const unheard = new Set<Attempt>();
  const seen = { requests: 0, attempts: 0 };

  const collect = async () => {
    await quiet();

    for (const sent of at.requests.slice(seen.requests)) {
      unanswered.add(sent);
    }

    for (const attempt of at.attempts.slice(seen.attempts)) {
      unheard.add(attempt);
    }

    seen.requests = at.requests.length;
    seen.attempts = at.attempts.length;
  };

  for (const now of events) {
    switch (now.what) {
      case "give": {
        pages[now.tab]?.press().catch(() => undefined);
        break;
      }

      case "tick": {
        pages[now.tab]?.tick();
        break;
      }

      case "open": {
        pages[now.tab]?.close();
        await quiet();
        pages[now.tab] = openPage(at, now.tab);
        break;
      }

      case "close": {
        pages[now.tab]?.close();
        break;
      }

      case "time passes": {
        for (let ms = 0; ms < now.ms; ms += 5) {
          vi.advanceTimersByTime(5);
          await quiet();
        }

        break;
      }

      case "organization": {
        at.world.offered = now.offered;
        break;
      }

      case "release": {
        at.world.earlierServer = now.earlierServer;
        break;
      }

      case "server": {
        const sent = pick([...unanswered], now.which);

        if (!sent) {
          break;
        }

        if (now.does !== "fails") {
          at.arrive(sent);
        }

        if (now.does !== "saves") {
          unanswered.delete(sent);
          sent.answer(
            now.does === "answers" && sent.answered
              ? sent.answered
              : { status: 502 },
          );
        }

        break;
      }

      case "bank": {
        const attempt = pick([...unheard], now.which);

        if (!attempt) {
          break;
        }

        if (now.does !== "loses") {
          at.land(attempt, now.does === "takes" ? "paid" : "declined");
        }

        if (now.heard) {
          unheard.delete(attempt);
          attempt.answer(
            attempt.state === "paid" || attempt.state === "declined"
              ? attempt.state
              : "lost",
          );
        }

        break;
      }

      case "damage": {
        at.storage.damage(now.record);
        break;
      }

      case "refused read": {
        const page = pages[now.tab];

        if (page) {
          at.storage.refuseRead(page.tab, now.after);
        }

        break;
      }

      default: {
        assert.fail("unknown event");
      }
    }

    await collect();
  }

  for (const attempt of at.attempts) {
    at.land(attempt, "paid");
  }

  for (const page of pages) {
    page.close();
  }

  await quiet();

  const paid = at.attempts
    .filter(({ state }) => state === "paid")
    .sort((a, b) => a.press - b.press);

  const unannounced = paid.flatMap((later, index) =>
    paid
      .slice(0, index)
      .filter(({ payment }) => !later.told.has(payment.secret))
      .map(({ payment }) => [payment.secret, later.payment.secret]),
  );

  return { paid: paid.length, unannounced, failures: at.failures };
}

describe("AL-705: one payment for one gift of a guest", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(crypto.subtle, "digest").mockImplementation(
      async (_name, data) => {
        const bytes = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : new Uint8Array(data);

        return new Uint8Array(createHash("sha256").update(bytes).digest())
          .buffer;
      },
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(FOUND)("pays once when %s", async (_what, first, events) => {
    await expect(play(first, events)).resolves.toEqual({
      paid: 1,
      unannounced: [],
      failures: [],
    });
  });

  it("never pays twice in two tabs, unless the page said that the earlier payment was received", async () => {
    const paid = { once: 0, again: 0 };

    await fc.assert(
      fc.asyncProperty(offeredFee, journey, async (first, events) => {
        const played = await play(first, events);
        paid.once += Number(played.paid === 1);
        paid.again += Number(played.paid > 1);
        expect(played).toMatchObject({ unannounced: [], failures: [] });
      }),
      { seed: 705, numRuns: RUNS },
    );
    expect(paid.once).toBeGreaterThan(RUNS / 4);
    expect(paid.again).toBeGreaterThan(RUNS / 20);
  }, 60_000);
});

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

import { openPage } from "./checkout-one-payment-page";
import { newWorld } from "./checkout-one-payment-world";
import type { Offered, Attempt, Sent } from "./checkout-one-payment-world";

const RUNS = 5000;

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

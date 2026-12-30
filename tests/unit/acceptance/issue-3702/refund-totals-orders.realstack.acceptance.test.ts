import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  asCaller,
  blockedBy,
  endClean,
  giftOf,
  IN_MIGRATE_JOB,
  inTx,
  outcomeOf,
  pidOf,
} from "../issue-2681/wp8a-rest2a-harness";
import { readRow, readStagedGift } from "../issue-2681/postgres-result";
import { answerOf, reference, settleKit } from "./settle-message-harness";

const AT = 1_700_000_000;
const SEED = 3702;
const SAMPLED_WORLDS = 24;
const SAMPLED_ORDERS = 4;

type Refund = {
  amount: number;
  made: number;
  paid?: number;
  failed?: number;
  failedAgain?: number;
};

type Reading = { falls: boolean; onFailure: boolean; fromMade: boolean };

type Step =
  | { kind: "refund"; index: number; status: string; second: number }
  | { kind: "total"; cents: number; second: number };

function totalsOf(refunds: Refund[], reading: Reading): Step[] {
  const changes = refunds
    .flatMap(({ amount, made, paid, failed }) => {
      const up = reading.fromMade ? made : paid;

      return up === undefined
        ? []
        : [
            { second: up, change: amount, sent: true },
            ...(failed === undefined
              ? []
              : [
                  {
                    second: failed,
                    change: reading.falls ? -amount : 0,
                    sent: reading.onFailure,
                  },
                ]),
          ];
    })
    .toSorted((left, right) => left.second - right.second);

  let cents = 0;

  return changes.flatMap(({ second, change, sent }): Step[] => {
    cents += change;

    return sent ? [{ kind: "total", cents, second }] : [];
  });
}

const refundsOf = (refunds: Refund[]): Step[] =>
  refunds.flatMap(({ made, paid, failed, failedAgain }, index) => {
    const told: [string, number | undefined][] = [
      ["pending", paid === made ? undefined : made],
      ["succeeded", paid],
      ["failed", failed],
      ["failed", failedAgain],
    ];

    return told.flatMap(([status, second]): Step[] =>
      second === undefined ? [] : [{ kind: "refund", index, status, second }],
    );
  });

function permutations<T>(all: readonly T[]): T[][] {
  return all.length === 0
    ? [[]]
    : all.flatMap((one, index) =>
        permutations(all.toSpliced(index, 1)).map((rest) => [one, ...rest]),
      );
}

function picker(seed: number) {
  let state = seed;

  return (below: number) => {
    state = (state * 48_271) % 2_147_483_647;

    return state % below;
  };
}

const paidAt = (amount: number, second: number): Refund => ({
  amount,
  made: second,
  paid: second,
});

const readings = [true, false].flatMap((falls) =>
  [true, false].flatMap((onFailure) =>
    [true, false].map((fromMade) => ({ falls, onFailure, fromMade })),
  ),
);

function sampled() {
  const pick = picker(SEED);

  const pickRefund = (): Refund => {
    const made = 1 + pick(2);
    const paid = made + pick(2);
    const amount = pick(2) === 0 ? 4000 : 3000;
    const later = pick(3);

    if (later === 0) {
      return { amount, made, paid };
    }

    const failed = paid + later - 1;

    return {
      amount,
      made,
      paid,
      failed,
      failedAgain: pick(2) === 0 ? undefined : failed + 1,
    };
  };

  return Array.from({ length: SAMPLED_WORLDS }, (_, place) => {
    const refunds = [pickRefund(), pickRefund()];
    const reading = readings[pick(readings.length)] ?? readings[0];

    if (!reading) {
      throw new Error("There is always a reading");
    }

    const steps = [...refundsOf(refunds), ...totalsOf(refunds, reading)];

    const lost = steps.filter(
      (step) =>
        step.kind === "refund" &&
        step.status === "succeeded" &&
        refunds[step.index]?.failed === undefined,
    );

    const missing = place % 2 === 0 ? undefined : lost[pick(lost.length || 1)];

    const orders = Array.from({ length: SAMPLED_ORDERS }, () => {
      const left = steps.filter((step) => step !== missing);

      return Array.from({ length: left.length }, () =>
        left.splice(pick(left.length), 1),
      ).flat();
    });

    return { refunds, reading, missing: missing !== undefined, orders };
  });
}

const offers = z.array(
  z.object({
    id: z.string(),
    message: z.object({ settle: z.string().optional() }).optional(),
  }),
);

function ambiguousTotal(step: Step, refunds: Refund[]) {
  const [one, two] = refunds;

  if (step.kind !== "total" || !one || !two || one.amount !== two.amount) {
    return false;
  }

  const sameState = (one.failed === undefined) === (two.failed === undefined);

  const eitherFits =
    step.cents === one.amount &&
    one.made <= step.second &&
    two.made <= step.second;

  return sameState || eitherFits;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("refunds and their totals in any order", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const second = new Client({ connectionString: ADMIN_URL });
  const kit = settleKit(db);
  const beside = settleKit(second);

  beforeAll(async () => {
    await db.connect();
    await second.connect();
    await db.query("set jit=off");
  });

  afterAll(async () => {
    await second.end();
    await endClean(db);
  });

  async function charged() {
    const f = await kit.gift();

    return { ...f, charge: reference("ch") };
  }

  type Gift = Awaited<ReturnType<typeof charged>>;

  const send = (f: Gift, step: Step, ids: string[], refunds: Refund[]) =>
    step.kind === "total"
      ? kit.send(
          f,
          "charge.refunded",
          {
            object: "charge",
            id: f.charge,
            amount: 10_000,
            amount_refunded: step.cents,
          },
          { created: AT + step.second },
        )
      : kit.send(
          f,
          step.status === "failed" ? "refund.failed" : "refund.updated",
          {
            object: "refund",
            id: ids[step.index] ?? "",
            charge: f.charge,
            status: step.status,
            amount: refunds[step.index]?.amount ?? 0,
            created: AT + (refunds[step.index]?.made ?? 0),
          },
          { created: AT + step.second },
        );

  async function take(f: Gift, step: Step, ids: string[], refunds: Refund[]) {
    const id = await send(f, step, ids, refunds);
    await kit.lastAttempt(id);
    await kit.run(id);

    return id;
  }

  async function settle(f: Gift, kinds: string[]) {
    if (kinds.length === 0) {
      return;
    }

    for (;;) {
      const listed = offers.parse(await kit.items(f.finance));

      const next = listed.find(
        ({ message }) =>
          message?.settle !== undefined && kinds.includes(message.settle),
      );

      if (!next) {
        return;
      }

      answerOf(
        await kit.settle(f.finance, await kit.stopped(f.finance, next.id)),
      );
    }
  }

  const left = async (f: Gift) =>
    z
      .number()
      .parse(
        readRow(
          (
            await db.query(
              "select count(*)::int n from public.stripe_connect_events where tenant_id=$1 and event_type not like 'payment_intent.%' and processing_status not in ('processed','ignored')",
              [f.A.tenant],
            )
          ).rows[0],
        ).n,
      );

  async function branch<T>(act: () => Promise<T>) {
    await db.query("savepoint branch");
    const result = await act();
    await db.query("rollback to savepoint branch; release savepoint branch");

    return result;
  }

  const straddling: Refund = { amount: 4000, made: 1, paid: 2 };

  const ordinary: [string, Refund[]][] = [
    ["one refund", [paidAt(4000, 1)]],
    ["two refunds", [paidAt(4000, 1), paidAt(3000, 2)]],
    ["two equal refunds", [paidAt(4000, 1), paidAt(4000, 2)]],
    ["two refunds of one second", [paidAt(4000, 1), paidAt(3000, 1)]],
    ["two equal refunds of one second", [paidAt(4000, 1), paidAt(4000, 1)]],
    ["a refund told one second after its total", [straddling]],
    [
      "two refunds, one told one second after its total",
      [straddling, paidAt(3000, 1)],
    ],
  ];

  it.each(ordinary)(
    "%s: whatever comes first, nothing is left and nobody is asked",
    (_, refunds) =>
      inTx(db, async () => {
        const f = await charged();
        const stage = readStagedGift(await giftOf(db, f.id)).id;
        const ids = refunds.map(() => reference("re"));
        const reading = { falls: true, onFailure: true, fromMade: true };
        const steps = [...refundsOf(refunds), ...totalsOf(refunds, reading)];
        const wrong: unknown[] = [];

        for (const order of permutations(steps)) {
          await branch(async () => {
            for (const step of order) {
              await take(f, step, ids, refunds);
            }

            const open = await left(f);
            const listed = await kit.items(f.finance);
            outcomeOf(
              await asCaller(
                db,
                f.admin,
                "select public.set_auto_posting_enabled($1,true,'Post eligible gifts') r",
                [f.A.tenant],
              ),
            );
            const { outcome } = await kit.post(stage);

            if (open > 0 || listed.length > 0 || outcome !== "posted") {
              wrong.push({ order, open, outcome });
            }
          });
        }

        expect(wrong, JSON.stringify(wrong.slice(0, 2))).toHaveLength(0);
      }),
    120_000,
  );

  it(`hides no missing money and leaves only ambiguous totals open with complete evidence, in ${SAMPLED_WORLDS * SAMPLED_ORDERS} orders from seed ${SEED}`, async () => {
    const wrong: unknown[] = [];
    const seen = { missing: 0, complete: 0, settled: 0, ambiguous: 0 };

    for (const { refunds, reading, missing, orders } of sampled()) {
      await inTx(db, async () => {
        const f = await charged();
        const ids = refunds.map(() => reference("re"));

        for (const [place, order] of orders.entries()) {
          await branch(async () => {
            const kinds = place % 2 === 0 ? [] : ["already_recorded"];
            const ambiguous = new Set<string>();

            for (const step of order) {
              const id = await take(f, step, ids, refunds);

              if (ambiguousTotal(step, refunds)) {
                ambiguous.add(id);
              }

              await settle(f, kinds);
            }

            await settle(f, ["already_recorded"]);
            const open = await left(f);

            if (missing) {
              seen.missing += 1;

              if (open === 0) {
                wrong.push({ refunds, reading, missing, order });
              }

              return;
            }

            seen.complete += 1;
            const before = offers.parse(await kit.items(f.finance));
            const expected = before.filter(({ id }) => ambiguous.has(id));

            for (const { message } of expected) {
              expect(message).toBeDefined();
              expect(message?.settle).toBeUndefined();
            }

            await settle(f, ["refunds_fit"]);
            const after = await left(f);
            const remaining = offers.parse(await kit.items(f.finance));
            seen.settled += open > after ? 1 : 0;
            seen.ambiguous += after > 0 ? 1 : 0;

            if (
              after !== expected.length ||
              remaining.length !== after ||
              remaining.some(
                ({ id, message }) =>
                  !ambiguous.has(id) ||
                  !message ||
                  message.settle !== undefined,
              )
            ) {
              wrong.push({ refunds, reading, missing, order, after, expected });
            }
          });
        }
      });
    }

    expect(wrong, JSON.stringify(wrong.slice(0, 2))).toHaveLength(0);
    expect(seen.missing).toBeGreaterThan(10);
    expect(seen.complete).toBeGreaterThan(20);
    expect(seen.settled).toBeGreaterThan(5);
    expect(seen.ambiguous).toBeGreaterThan(0);
  }, 180_000);

  describe("on two connections", () => {
    async function committed<T>(client: Client, act: () => Promise<T>) {
      await client.query("begin");

      try {
        const result = await act();
        await client.query("commit");

        return result;
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    }

    async function race<L, R>(
      first: () => Promise<L>,
      right: () => Promise<R>,
      whileBlocked?: () => Promise<void>,
    ) {
      await db.query("begin");
      const pid = await pidOf(second);
      const pending: Promise<R>[] = [];

      try {
        await first();
        const waiting = committed(second, right);
        waiting.catch(() => undefined);
        pending.push(waiting);
        const blocked = await blockedBy(db, pid);
        await whileBlocked?.();
        await db.query("commit");

        return { blocked, second: await waiting };
      } finally {
        await db.query("rollback");
        await Promise.allSettled(pending);
      }
    }

    const paid = {
      kind: "refund",
      index: 0,
      status: "succeeded",
      second: 1,
    } satisfies Step;

    const total: Step = { kind: "total", cents: 4000, second: 1 };

    it.each([
      ["the refund", paid, total],
      ["the total", total, paid],
    ] as const)(
      "ends the total when both come at once and %s is first",
      async (_, first, later) => {
        const { f, one, two } = await committed(db, async () => {
          const made = await charged();
          const ids = [reference("re")];

          return {
            f: made,
            one: await send(made, first, ids, [paidAt(4000, 1)]),
            two: await send(made, later, ids, [paidAt(4000, 1)]),
          };
        });

        const result = await race(
          () => kit.run(one),
          () => beside.run(two),
        );

        expect(result.blocked).toBe(true);
        await expect(left(f)).resolves.toBe(0);
      },
    );

    async function offeredTotal(state: "processed" | "stopped") {
      const f = await charged();
      const ids = [reference("re")];
      const refunds = [paidAt(4000, 1)];
      await take(f, { ...paid, status: "pending" }, ids, refunds);
      const sent = await send(f, { ...total, second: 3 }, ids, refunds);
      await kit.lastAttempt(sent);
      await kit.run(sent);
      await take(f, { ...paid, second: 5 }, ids, refunds);
      const seen = await kit.stopped(f.finance, sent);
      expect(seen.message.settle).toBe("already_recorded");

      if (state === "processed") {
        await take(f, paid, ids, refunds);
      }

      const failure = await send(
        f,
        { ...paid, status: "failed", second: 2 },
        ids,
        refunds,
      );

      return { f, seen, failure };
    }

    it.each(["settle", "retry"] as const)(
      "reopens an automatically ended total during a stale %s command",
      async (action) => {
        const { f, seen, failure } = await committed(db, () =>
          offeredTotal("processed"),
        );

        await expect(kit.event(seen.id)).resolves.toMatchObject({
          status: "processed",
          outcome: { outcome: "total_explained" },
        });

        const result = await race(
          () =>
            db.query(
              "select id from public.stripe_connect_events where tenant_id=$1 and id=$2 for no key update",
              [f.A.tenant, seen.id],
            ),
          () => beside.run(failure),
          async () => {
            await expect(kit[action](f.finance, seen)).resolves.toMatchObject({
              ok: false,
              code: "55000",
              hint: "PARKED_GENERATION_CHANGED",
            });
          },
        );

        expect(result.blocked).toBe(true);
        expect(result.second.outcome).toBe("applied");
        const back = await committed(db, () => kit.stopped(f.finance, seen.id));
        expect(back.generation).toBeGreaterThan(seen.generation);
        expect(back.message.returnedBy?.amount).toBe(4000);
        await expect(kit.decisions(seen.id)).resolves.toHaveLength(0);
        await expect(kit.refundRows(f)).resolves.toMatchObject([
          { state: "failed" },
        ]);
      },
    );

    it.each([
      ["a person settles", true],
      ["the failure is recorded", false],
    ])(
      "keeps the total on the list when its refund fails while %s first",
      async (_, personFirst) => {
        const { f, seen, failure } = await committed(db, () =>
          offeredTotal("stopped"),
        );

        const settling = (client: Client) => () =>
          kit.settle(f.finance, seen, undefined, client);

        const result = personFirst
          ? await race(settling(db), () => beside.run(failure))
          : await race(() => kit.run(failure), settling(second));

        expect(result.blocked).toBe(true);
        await expect(left(f)).resolves.toBe(1);
        const now = await committed(db, () => kit.stopped(f.finance, seen.id));

        expect(now.message.settle).toBe("refunds_fit");
        expect(
          readRow(
            (
              await db.query(
                "select count(*)::int n from public.parked_provider_resolutions where item_id=$1",
                [seen.id],
              )
            ).rows[0],
          ).n,
        ).toBe(personFirst ? 1 : 0);
      },
    );
  });
});

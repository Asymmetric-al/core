import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  answer,
  createStripeProviderFake,
  refundPage,
} from "../../../fixtures/stripe-provider-fake";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { readText } from "../issue-2681/postgres-result";
import { runWorker } from "../issue-2681/wp8a-p2r2a-worker";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  claim,
  inTx,
  makeDue,
  report,
  role,
  storeEvent,
  windowEndsIn,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  APPLIED,
  CHANGED,
  EARLY,
  FIRST_MOMENT,
  GIVEN,
  INCOMPLETE,
  LAST_MOMENT_BEFORE,
  LATER,
  UNFINISHED,
  disputed,
  disputesKit,
} from "./openings-disputes-harness";
import {
  findingsOf,
  packageAt,
  rowsIn,
  saved,
  secondsAt,
  simple,
} from "./openings-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const SOON_AFTER = "2025-10-04T12:00:00Z";

const newId = (kind: "re" | "dp" | "pi") =>
  `${kind}_${randomUUID().replaceAll("-", "")}`;

describe.skipIf(!ADMIN_URL)(
  "AL-3702: an opening reads all the provider said of a refund or a dispute",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const {
      giving,
      ready,
      opening,
      withoutGift,
      givenUp,
      abandoned,
      holding,
      disputesOf,
    } = disputesKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function started() {
      const org = await ready();

      const preparation = await saved(db, org, simple(org.fund), {
        attested: true,
      });

      const giftsBefore = async () =>
        rowsIn((await packageAt(db, org, preparation)).gifts_before).map(
          ({ amount }) => amount,
        );

      return { org, giftsBefore };
    }

    async function withGift() {
      const books = await started();

      return { ...books, ...(await giving.posted(books.org, GIVEN)) };
    }

    type Given = Awaited<ReturnType<typeof withGift>>;

    async function told(
      org: Books,
      kind: "refund" | "dispute",
      type: string,
      at: string,
      object: JsonObject,
      before?: JsonObject,
    ) {
      const event = await storeEvent(db, org, {
        type,
        created: secondsAt(at),
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: kind,
              currency: "usd",
              livemode: false,
              ...object,
            },
            ...(before && { previous_attributes: before }),
          },
        }),
      });

      const outcome = await giving.workedOff(kind, event.id);

      return { event: event.id, outcome };
    }

    describe("a refund by staff", () => {
      const asked = async ({ org, gift }: Given) => {
        const { id } = await giving.refundByStaff(org, gift, 3000);
        await role(db, null);

        return readText(id);
      };

      const refundOf = (
        { stage }: Given,
        operation: string,
        status: string,
        rest: JsonObject = {},
      ) => ({
        id: newId("re"),
        object: "refund",
        amount: 3000,
        currency: "usd",
        status,
        payment_intent: stage.pi,
        metadata: { asym_operation: operation, asym_intake: stage.donation },
        created: secondsAt(LAST_MOMENT_BEFORE),
        ...rest,
      });

      it.each([
        ["since the opening", LATER, CHANGED],
        ["before it", LAST_MOMENT_BEFORE, APPLIED],
      ] as const)(
        "that came back %s counts though the message that it had left never came",
        async (_name, at, answered) => {
          await inTx(db, async () => {
            const given = await withGift();
            const operation = await asked(given);

            const refund = refundOf(given, operation, "succeeded", {
              balance_transaction: "txn_out",
              created: secondsAt(EARLY),
            });

            const provider = createStripeProviderFake();
            provider.script(answer({ status: 200, body: refund }));
            await runWorker(db, operation, provider);
            await role(db, null);
            await db.query("SAVEPOINT unheard");
            await expect(opening(given.org)).resolves.toEqual(UNFINISHED);
            await db.query("ROLLBACK TO SAVEPOINT unheard");
            await told(given.org, "refund", "refund.failed", at, {
              ...refund,
              status: "failed",
              failure_balance_transaction: "txn_back",
            });
            await expect(opening(given.org)).resolves.toMatchObject(answered);
          });
        },
      );

      const found = async (given: Given, status: string, rest: JsonObject) => {
        const operation = await asked(given);
        const sent = await claim(db, operation, 900);
        await report(db, operation, Number(sent.attempt), {
          result: "unknown",
          retry_delay_seconds: 30,
        });
        await makeDue(db, operation);
        await windowEndsIn(db, operation, -1);
        await expect(claim(db, operation, 900)).resolves.toMatchObject({
          outcome: "parked",
        });
        const provider = createStripeProviderFake();
        provider.script(refundPage([refundOf(given, operation, status, rest)]));
        await runWorker(db, operation, provider);
        await role(db, null);
      };

      it.each([
        ["before the opening", LAST_MOMENT_BEFORE, [7000], APPLIED],
        ["since the opening", FIRST_MOMENT, [10_000], CHANGED],
      ] as const)(
        "that Asym found by asking counts from the day the provider made it: %s",
        async (_name, created, left, answered) => {
          await inTx(db, async () => {
            const given = await withGift();
            await found(given, "succeeded", {
              created: secondsAt(created),
              balance_transaction: "txn_out",
            });
            await expect(given.giftsBefore()).resolves.toEqual(left);
            await expect(opening(given.org)).resolves.toMatchObject(answered);
          });
        },
      );

      it.each([
        ["since the opening", FIRST_MOMENT, [10_000], CHANGED],
        ["before it", LAST_MOMENT_BEFORE, [7000], APPLIED],
      ] as const)(
        "that Asym found by asking counts from the day its money left, also when it had waited: %s",
        async (_name, leftAt, left, answered) => {
          await inTx(db, async () => {
            const given = await withGift();
            await found(given, "succeeded", {
              created: secondsAt(EARLY),
              balance_transaction: {
                id: "txn_out",
                object: "balance_transaction",
                created: secondsAt(leftAt),
              },
            });
            await expect(given.giftsBefore()).resolves.toEqual(left);
            await expect(opening(given.org)).resolves.toMatchObject(answered);
          });
        },
      );

      it.each([
        [
          "had left and came back",
          {
            balance_transaction: "txn_out",
            failure_balance_transaction: "txn_back",
          },
          CHANGED,
        ],
        ["never left", { balance_transaction: null }, APPLIED],
      ] as const)(
        "that Asym found failed by asking counts when its money %s",
        async (_name, changes, answered) => {
          await inTx(db, async () => {
            const given = await withGift();
            await found(given, "failed", changes);
            await expect(opening(given.org)).resolves.toMatchObject(answered);
          });
        },
      );
    });

    it("counts the money of a refund that waited and is named only when it came back", async () => {
      await inTx(db, async () => {
        const { org, stage } = await withGift();
        const refund = { cents: 3000, created: LAST_MOMENT_BEFORE };

        const { id } = await giving.refund(org, stage, {
          ...refund,
          status: "pending",
          at: LAST_MOMENT_BEFORE,
        });

        await giving.refund(org, stage, {
          ...refund,
          id,
          status: "failed",
          taken: true,
          at: FIRST_MOMENT,
        });
        await expect(opening(org)).resolves.toMatchObject(CHANGED);
      });
    });

    it("includes a reinstatement before the opening when a charge list dates the failure earlier", async () => {
      await inTx(db, async () => {
        const { org, stage, gift, giftsBefore } = await withGift();

        const day = (n: number) =>
          new Date(
            Date.parse(FIRST_MOMENT) + (n - 3) * 86_400_000,
          ).toISOString();

        const refund = {
          object: "refund",
          id: newId("re"),
          charge: `ch_${randomUUID().replaceAll("-", "")}`,
          payment_intent: stage.pi,
          created: secondsAt(day(1)),
          currency: "usd",
          amount: 3123,
        };

        await told(org, "refund", "refund.updated", day(1), {
          ...refund,
          status: "succeeded",
        });
        const failed = { ...refund, status: "failed" };
        await told(org, "refund", "refund.failed", day(5), failed);
        await expect(giftsBefore()).resolves.toEqual([6877]);
        await db.query("SAVEPOINT before_list");
        await expect(opening(org)).resolves.toMatchObject(CHANGED);
        await db.query("ROLLBACK TO SAVEPOINT before_list");

        const list = await told(org, "refund", "charge.refunded", day(2), {
          object: "charge",
          id: refund.charge,
          payment_intent: stage.pi,
          amount_refunded: 0,
          refunds: { has_more: false, data: [failed] },
        });

        expect(list.outcome).toBe("applied");
        await role(db, null);

        const { rows } = await db.query(
          `SELECT e.entry_kind, e.amount_delta_cents::int AS cents,
                  private.gift_change_happened_at(e) AS happened
             FROM public.posted_gift_entries AS e
            WHERE e.tenant_id = $1 AND e.posted_gift_id = $2
            ORDER BY e.amount_delta_cents`,
          [org.tenant, gift],
        );

        expect.soft(rows).toEqual([
          {
            entry_kind: "refund_reversal",
            cents: -3123,
            happened: new Date(day(1)),
          },
          {
            entry_kind: "refund_reinstatement",
            cents: 3123,
            happened: new Date(day(2)),
          },
        ]);
        await expect.soft(giftsBefore()).resolves.toEqual([10_000]);
        await expect(opening(org)).resolves.toMatchObject(APPLIED);
      });
    });

    describe("a refund whose only message says that it succeeded", () => {
      it.each([
        [
          "it was pending",
          { status: "pending", balance_transaction: null },
          "txn_out",
          CHANGED,
        ],
        ["it needed an action", { status: "requires_action" }, null, CHANGED],
        [
          "no money had left",
          { balance_transaction: null },
          "txn_out",
          CHANGED,
        ],
        [
          "it was pending and its money had left at once",
          { status: "pending" },
          "txn_out",
          APPLIED,
        ],
        ["only a reference changed", { reference: null }, "txn_out", APPLIED],
        ["nothing changed", undefined, "txn_out", APPLIED],
      ] as const)(
        "counts from that message only when it had waited until then: %s",
        async (_name, before, taken, answered) => {
          await inTx(db, async () => {
            const { org, stage, giftsBefore } = await withGift();
            await told(
              org,
              "refund",
              "refund.updated",
              FIRST_MOMENT,
              {
                id: newId("re"),
                status: "succeeded",
                amount: 3000,
                payment_intent: stage.pi,
                created: secondsAt(LAST_MOMENT_BEFORE),
                balance_transaction: taken,
              },
              before,
            );
            await expect(giftsBefore()).resolves.toEqual([
              answered === CHANGED ? 10_000 : 7000,
            ]);
            await expect(opening(org)).resolves.toMatchObject(answered);
          });
        },
      );
    });

    describe("a message about a payment without a PaymentIntent, which no gift of Core can have", () => {
      it.each([
        ["refund", "refund.created", UNFINISHED, "attempts_exhausted"],
        ["refund", "charge.refunded", UNFINISHED, "attempts_exhausted"],
        ["dispute", "charge.dispute.created", APPLIED, null],
      ] as const)(
        "stops the opening only until Giving gives up, at once for a dispute: a %s, %s",
        async (kind, type, first, reason) => {
          await inTx(db, async () => {
            const { org } = await started();

            const isCharge = type === "charge.refunded";

            const { event } = await told(org, kind, type, FIRST_MOMENT, {
              id: isCharge
                ? newId("pi").replace("pi", "ch")
                : newId(kind === "refund" ? "re" : "dp"),
              object: isCharge ? "charge" : kind,
              status: kind === "refund" ? "succeeded" : "needs_response",
              amount: 2500,
              amount_refunded: 2500,
              payment_intent: null,
              created: secondsAt(FIRST_MOMENT),
            });

            await role(db, null);
            await db.query("SAVEPOINT looks");
            await expect(opening(org)).resolves.toMatchObject(first);
            await db.query("ROLLBACK TO SAVEPOINT looks");

            await givenUp(kind, event, reason);
            await expect(opening(org)).resolves.toMatchObject(APPLIED);
          });
        },
      );

      it.each(["refund", "dispute"] as const)(
        "that names one still stops it when a %s only ran out of attempts",
        async (kind) => {
          await inTx(db, async () => {
            const { org } = await started();

            const { event } = await giving[kind](
              org,
              { pi: newId("pi") },
              {
                status: kind === "refund" ? "succeeded" : "needs_response",
                cents: 2500,
                at: FIRST_MOMENT,
              },
            );

            await role(db, null);
            await db.query(
              `UPDATE public.stripe_connect_events
                  SET processing_outcome = processing_outcome
                      || '{"outcome":"needs_review","reason":"attempts_exhausted"}'
                WHERE id = $1`,
              [event],
            );
            await expect(opening(org)).resolves.toEqual(UNFINISHED);
          });
        },
      );
    });

    describe("a refund of a payment that Core has no gift for", () => {
      const refund = { cents: 2500, created: EARLY, at: EARLY };

      it.each(["succeeded", "failed"])(
        "that waited stops the opening only until the provider says how it ended: %s",
        async (status) => {
          await inTx(db, async () => {
            const { org } = await started();
            const payment = { pi: newId("pi") };

            const { id } = await giving.refund(org, payment, {
              ...refund,
              status: "pending",
              worked: false,
            });

            await db.query("SAVEPOINT waits");
            await expect(opening(org)).resolves.toEqual(UNFINISHED);
            await db.query("ROLLBACK TO SAVEPOINT waits");
            await giving.refund(org, payment, {
              ...refund,
              id,
              status,
              at: SOON_AFTER,
              worked: false,
            });
            await expect(opening(org)).resolves.toMatchObject(APPLIED);
          });
        },
      );

      it("stops the opening only until Giving gives up looking for the gift", async () => {
        await inTx(db, async () => {
          const { org } = await started();

          const { event } = await giving.refund(
            org,
            { pi: newId("pi") },
            { ...refund, status: "succeeded", at: FIRST_MOMENT },
          );

          await db.query("SAVEPOINT looks");
          await expect(opening(org)).resolves.toEqual(UNFINISHED);
          await db.query("ROLLBACK TO SAVEPOINT looks");
          await givenUp("refund", event);
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });
    });

    describe("a message with only the total of a payment", () => {
      const refund = { status: "succeeded", cents: 3000, at: EARLY };

      it.each([
        ["failed since", "succeeded", "failed"],
        ["still waited then", "pending", "succeeded"],
      ])(
        "is finished by a refund that %s",
        async (_name, first, afterwards) => {
          await inTx(db, async () => {
            const { org, stage, gift } = await withGift();

            const { id } = await giving.refund(org, stage, {
              ...refund,
              status: first,
            });

            await giving.chargeRefunded(org, stage, 3000, EARLY);
            await giving.refund(org, stage, {
              ...refund,
              id,
              status: afterwards,
              at: SOON_AFTER,
            });
            await giving.dispute(org, stage, {
              ...disputed(1000),
              at: LAST_MOMENT_BEFORE,
            });

            const lines = [
              ...simple(org.fund),
              ...holding(org.fund, 1000, { gift_id: gift }),
            ];

            await expect(disputesOf(org, lines)).resolves.toEqual([]);
            await expect(findingsOf(db, org, lines)).resolves.toEqual([]);
            await saved(db, org, lines, { attested: true });
            await expect(opening(org)).resolves.toMatchObject(APPLIED);
          });
        },
      );

      it("is finished too when it leaves out a refund that still waited", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift();
          const at = FIRST_MOMENT;

          const { id } = await giving.refund(org, stage, {
            ...refund,
            status: "pending",
            at,
          });

          await giving.refund(org, stage, { ...refund, cents: 2000 });
          await giving.chargeRefunded(org, stage, 2000, at);
          await giving.refund(org, stage, {
            ...refund,
            id,
            status: "failed",
            at: LATER,
          });
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });

      it("doesn't stop the opening for a refund whose money never left", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift();
          const waiting = { ...refund, status: "pending", at: FIRST_MOMENT };
          const { id } = await giving.refund(org, stage, waiting);
          await giving.chargeRefunded(org, stage, 3000, FIRST_MOMENT);
          await giving.refund(org, stage, {
            ...waiting,
            id,
            status: "failed",
            at: LATER,
          });
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });

      it("isn't finished by a refund that had failed before it", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift();
          const { id } = await giving.refund(org, stage, refund);
          await giving.refund(org, stage, {
            ...refund,
            id,
            status: "failed",
            at: SOON_AFTER,
          });
          await giving.chargeRefunded(org, stage, 3000, FIRST_MOMENT);
          await expect(opening(org)).resolves.toEqual(UNFINISHED);
        });
      });
    });

    describe("a dispute of a payment that Core has no gift for", () => {
      it.each([
        ["that began since the opening", FIRST_MOMENT, APPLIED],
        ["that began before it", LAST_MOMENT_BEFORE, INCOMPLETE],
      ] as const)(
        "%s, and that Core heard of since then, waits for Giving first",
        async (_name, created, answered) => {
          await inTx(db, async () => {
            const { org } = await started();

            const { event } = await withoutGift(org, {
              ...disputed(1000),
              created,
              at: LATER,
            });

            await db.query("SAVEPOINT looks");
            await expect(opening(org)).resolves.toMatchObject(UNFINISHED);
            await db.query("ROLLBACK TO SAVEPOINT looks");
            await givenUp("dispute", event);
            await expect(opening(org)).resolves.toMatchObject(answered);
          });
        },
      );

      it("holds no money while it is an inquiry", async () => {
        await inTx(db, async () => {
          const { org } = await started();

          const { id } = await abandoned(
            org,
            disputed(1000, "warning_needs_response"),
          );

          await abandoned(org, {
            ...disputed(1000),
            id,
            created: EARLY,
            at: FIRST_MOMENT,
          });
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });

      it("stays over when the provider speaks of it again since the opening", async () => {
        await inTx(db, async () => {
          const { org } = await started();
          const { id } = await abandoned(org, disputed(1000));

          for (const at of [LAST_MOMENT_BEFORE, FIRST_MOMENT]) {
            await abandoned(org, { ...disputed(1000, "won"), id, at });
          }

          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });
    });

    it("counts a dispute from the day the provider took the money, when the messages of its inquiry never came", async () => {
      await inTx(db, async () => {
        const { org, stage } = await withGift();
        await told(org, "dispute", "charge.dispute.funds_withdrawn", LATER, {
          id: newId("dp"),
          status: "needs_response",
          amount: 10_000,
          payment_intent: stage.pi,
          created: secondsAt(EARLY),
          balance_transactions: [
            { amount: 500, created: secondsAt(EARLY) },
            { amount: -10_000, created: secondsAt(FIRST_MOMENT) },
          ],
        });
        await expect(findingsOf(db, org, simple(org.fund))).resolves.toEqual(
          [],
        );
        await saved(db, org, simple(org.fund), { attested: true });
        await expect(opening(org)).resolves.toMatchObject(CHANGED);
      });
    });
  },
);

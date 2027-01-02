import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { storedRows } from "../issue-1133/field-accounts-harness";
import {
  OWN_LOGINS,
  ZONE,
  claimOrg,
  claimantFor,
  ownExpense,
} from "../issue-1184/expense-claim-harness";
import { dayIn, reviewerFor } from "../issue-1184/expense-program-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  approvedExpense,
  correcting,
  handedOver,
  longOpenOrg,
  packages,
  paying,
  paymentRows,
  prepared,
  record,
  recorded,
  reimbursementOf,
  release,
  releasing,
  returning,
  togetherWith,
} from "./claim-payment-harness";

const STALE = { outcome: "stale" };

const blocked = (reason: string) => ({ outcome: "blocked", reason });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1214: one payment for several expenses, money that came back and corrections, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("AL-1214: one payment to one person can cover several expenses, and part of it can come back", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const first = await approvedExpense(db, org);
        const second = await approvedExpense(db, org, { amountMinor: 2500 });
        await handedOver(db, org, [first.amountId, second.amountId]);

        const paidId = await recorded(
          db,
          org.finance,
          paying(org, { [first.amountId]: 13_742, [second.amountId]: 2500 }),
        );

        await recorded(
          db,
          org.finance,
          returning(org, paidId, { [second.amountId]: 500 }),
        );
        await expect(
          reimbursementOf(db, org.finance, first.amountId),
        ).resolves.toMatchObject({ stage: "recorded", coveredMinor: 13_742 });

        const shown = await reimbursementOf(db, org.finance, second.amountId);
        expect(shown).toMatchObject({
          section: "attention",
          stage: "returned",
          coveredMinor: 2000,
        });
        expect(shown.records[0]?.kept).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              amountId: first.amountId,
              keptMinor: 13_742,
            }),
            expect.objectContaining({
              amountId: second.amountId,
              keptMinor: 2000,
            }),
          ]),
        );
      });
    });

    it("AL-1214: names the record that has the reference when one payment covered another expense too", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const first = await approvedExpense(db, org);

        const second = await approvedExpense(db, org, {
          merchant: "Night Bus",
        });

        await handedOver(db, org, [first.amountId, second.amountId]);
        const reference = "Transfer 9";
        const both = { [first.amountId]: 13_742, [second.amountId]: 13_742 };

        const firstId = await recorded(
          db,
          org.finance,
          paying(org, { [first.amountId]: 13_742 }, { reference }),
        );

        for (const amounts of [{ [second.amountId]: 13_742 }, both]) {
          await expect(
            record(
              db,
              org.finance,
              paying(org, amounts, { reference: "transfer 9 " }),
            ),
          ).resolves.toEqual({
            ...blocked("recorded_for_another"),
            merchant: "Corner Hardware",
            incurredOn: org.today,
          });
        }

        await expect(
          record(
            db,
            org.finance,
            paying(org, { [first.amountId]: 13_742 }, { reference }),
          ),
        ).resolves.toEqual(blocked("already_recorded"));

        await recorded(db, org.finance, correcting(firstId));
        await recorded(db, org.finance, paying(org, both, { reference }));
        await expect(
          record(
            db,
            org.finance,
            paying(org, { [second.amountId]: 13_742 }, { reference }),
          ),
        ).resolves.toEqual(blocked("already_recorded"));
      });
    });

    it("AL-1214: finds every other expense of the person that one payment can have covered", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const other = await claimantFor(db, org);

        const amounts = {
          asked: await approvedExpense(db, org),
          waiting: await approvedExpense(db, org),
          partly: await approvedExpense(db, org),
          returned: await approvedExpense(db, org),
          paidAlong: await approvedExpense(db, org),
          paidAlone: await approvedExpense(db, org),
          theirs: await approvedExpense(db, org, {}, other),
        };

        const idOf = (name: keyof typeof amounts) => amounts[name].amountId;
        await approvedExpense(db, org);
        await handedOver(
          db,
          org,
          Object.values(amounts).map(({ amountId }) => amountId),
        );

        const pay = async (paid: Readonly<Record<string, number>>) =>
          await recorded(db, org.finance, paying(org, paid));

        const names = async (name: keyof typeof amounts) => {
          const read = await togetherWith(db, org.finance, idOf(name));
          expect(read.hasMore).toBe(false);

          const found = new Set(read.amounts.map(({ amountId }) => amountId));

          return Object.entries(amounts)
            .filter(([, { amountId }]) => found.has(amountId))
            .map(([one]) => one);
        };

        const mistakenId = await pay({
          [idOf("asked")]: 100,
          [idOf("paidAlone")]: 100,
        });

        await recorded(db, org.finance, correcting(mistakenId));
        await pay({ [idOf("partly")]: 100 });
        await pay({ [idOf("paidAlone")]: 13_742 });
        const returnedId = await pay({ [idOf("returned")]: 13_742 });
        await recorded(
          db,
          org.finance,
          returning(org, returnedId, { [idOf("returned")]: 13_742 }),
        );
        await pay({ [idOf("asked")]: 13_742, [idOf("paidAlong")]: 13_742 });

        await expect(names("asked")).resolves.toEqual([
          "waiting",
          "partly",
          "returned",
          "paidAlong",
        ]);
        await expect(names("waiting")).resolves.toEqual(["partly", "returned"]);
        await expect(names("theirs")).resolves.toEqual([]);
      });
    });

    it("AL-1214: takes a record made by mistake back whole, once, and never deletes it", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { claimId, amountId } = await approvedExpense(db, org);
        await handedOver(db, org, [amountId]);
        const whole = { [amountId]: 13_742 };

        const wrongId = await recorded(
          db,
          org.finance,
          paying(org, whole, { reference: "Check 1042" }),
        );

        const backId = await recorded(
          db,
          org.finance,
          returning(org, wrongId, { [amountId]: 742 }),
        );

        await expect(
          record(db, org.finance, correcting(wrongId)),
        ).resolves.toEqual(blocked("returned_already"));
        await recorded(db, org.finance, correcting(backId));
        await expect(
          reimbursementOf(db, org.finance, amountId),
        ).resolves.toMatchObject({ stage: "recorded", coveredMinor: 13_742 });

        const fix = correcting(wrongId);

        for (const outcome of ["applied", "exact_replay"]) {
          await expect(record(db, org.finance, fix)).resolves.toMatchObject({
            outcome,
          });
        }

        for (const body of [
          correcting(wrongId),
          correcting(backId),
          returning(org, wrongId, whole),
        ]) {
          await expect(record(db, org.finance, body)).resolves.toEqual(STALE);
        }

        const shown = await reimbursementOf(db, org.finance, amountId);
        expect(shown).toMatchObject({
          section: "waiting",
          stage: "waiting",
          coveredMinor: 0,
        });
        expect(
          shown.records.map(({ kind, amountMinor, corrected }) => [
            kind,
            amountMinor,
            corrected,
          ]),
        ).toEqual([
          ["payment", 13_742, true],
          ["return", -742, true],
          ["return_correction", 742, false],
          ["payment_correction", -13_742, false],
        ]);
        await expect(
          ownExpense(db, org.claimant, claimId),
        ).resolves.toMatchObject({
          sent: {
            decision: {
              reimbursement: {
                stage: "waiting",
                coveredMinor: 0,
                paidOn: null,
              },
            },
          },
        });

        await recorded(
          db,
          org.finance,
          paying(org, whole, { reference: "Check 1042" }),
        );
        await expect(
          reimbursementOf(db, org.finance, amountId),
        ).resolves.toMatchObject({ stage: "recorded" });
      });
    });

    it("AL-1214: money of one payment that came back is recorded once, and again only after its correction", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const first = await approvedExpense(db, org);
        const second = await approvedExpense(db, org);
        await handedOver(db, org, [first.amountId, second.amountId]);

        const paidId = await recorded(
          db,
          org.finance,
          paying(org, { [first.amountId]: 13_742 }, { reference: "Return 77" }),
        );

        const back = (reference: string, minor = 5000) =>
          returning(org, paidId, { [first.amountId]: minor }, { reference });

        const backId = await recorded(db, org.finance, back("Return 77"));

        for (const again of [
          back(" return 77 "),
          back("Return 77", 1),
          back("Return 77", 13_742),
        ]) {
          await expect(record(db, org.finance, again)).resolves.toEqual(
            blocked("already_recorded"),
          );
        }

        await expect(
          reimbursementOf(db, org.finance, first.amountId),
        ).resolves.toMatchObject({
          stage: "returned",
          coveredMinor: 8742,
          records: [{ kind: "payment" }, { kind: "return" }],
        });
        await expect(
          record(db, org.finance, paying(org, { [first.amountId]: 10_000 })),
        ).resolves.toEqual({
          ...blocked("more_than_owed"),
          overpaidMinor: 5000,
        });

        const otherId = await recorded(
          db,
          org.finance,
          paying(org, { [second.amountId]: 13_742 }),
        );

        await recorded(
          db,
          org.finance,
          returning(
            org,
            otherId,
            { [second.amountId]: 5000 },
            { reference: "Return 77" },
          ),
        );
        await recorded(db, org.finance, back("Return 78", 742));
        await recorded(db, org.finance, correcting(backId));
        await recorded(db, org.finance, back("Return 77", 4000));
        await expect(
          record(db, org.finance, back("Return 77", 4000)),
        ).resolves.toEqual(blocked("already_recorded"));
        await expect(
          reimbursementOf(db, org.finance, first.amountId),
        ).resolves.toMatchObject({ stage: "returned", coveredMinor: 9000 });
      });
    });

    it("AL-1214: names the day of the latest payment that still stands, in part or whole", async () => {
      await inTx(db, async () => {
        const org = await longOpenOrg(db);
        const earlier = await dayIn(db, ZONE, -9);

        const { claimId, amountId } = await approvedExpense(db, org, {
          incurredOn: earlier,
        });

        const other = await approvedExpense(db, org);
        await handedOver(db, org, [amountId, other.amountId]);

        const paidOn = async (claim = claimId) =>
          (await ownExpense(db, org.claimant, claim))?.sent?.decision
            ?.reimbursement?.paidOn;

        const firstId = await recorded(
          db,
          org.finance,
          paying(org, { [amountId]: 13_742 }, { happenedOn: earlier }),
        );

        await expect(paidOn()).resolves.toBe(earlier);

        const secondId = await recorded(
          db,
          org.finance,
          paying(
            org,
            { [amountId]: 13_742, [other.amountId]: 100 },
            { overpaidMinor: 13_742 },
          ),
        );

        await expect(paidOn()).resolves.toBe(org.today);
        await recorded(
          db,
          org.finance,
          returning(org, secondId, { [amountId]: 13_741 }),
        );
        await expect(paidOn()).resolves.toBe(org.today);
        await recorded(
          db,
          org.finance,
          returning(org, secondId, { [amountId]: 1 }),
        );
        await expect(paidOn()).resolves.toBe(earlier);
        await expect(paidOn(other.claimId)).resolves.toBe(org.today);

        await recorded(
          db,
          org.finance,
          returning(org, firstId, { [amountId]: 13_742 }),
        );
        await expect(paidOn()).resolves.toBeNull();
      });
    });

    it("AL-1214: says that money came back while a return counts and the amount isn’t covered", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { claimId, amountId } = await approvedExpense(db, org);
        const other = await approvedExpense(db, org);
        await handedOver(db, org, [amountId, other.amountId]);

        const paidTwice = async (id: string) => {
          const whole = { [id]: 13_742 };

          return [
            await recorded(db, org.finance, paying(org, whole)),
            await recorded(
              db,
              org.finance,
              paying(org, whole, { overpaidMinor: 13_742 }),
            ),
          ] as const;
        };

        const [wrongId, extraId] = await paidTwice(amountId);

        const backId = await recorded(
          db,
          org.finance,
          returning(org, extraId, { [amountId]: 13_742 }),
        );

        await recorded(db, org.finance, correcting(wrongId));
        await expect(
          reimbursementOf(db, org.finance, amountId),
        ).resolves.toMatchObject({
          section: "attention",
          stage: "returned",
          coveredMinor: 0,
          overpaidMinor: 0,
        });
        await expect(
          ownExpense(db, org.claimant, claimId),
        ).resolves.toMatchObject({
          sent: {
            decision: { reimbursement: { stage: "returned", paidOn: null } },
          },
        });

        await recorded(db, org.finance, correcting(backId));
        await expect(
          reimbursementOf(db, org.finance, amountId),
        ).resolves.toMatchObject({ stage: "recorded" });
        await recorded(
          db,
          org.finance,
          returning(org, extraId, { [amountId]: 13_742 }),
        );
        await expect(
          reimbursementOf(db, org.finance, amountId),
        ).resolves.toMatchObject({ section: "attention", stage: "returned" });

        const [firstId, secondId] = await paidTwice(other.amountId);
        const whole = { [other.amountId]: 13_742 };
        await recorded(db, org.finance, correcting(secondId));

        const mistakenId = await recorded(
          db,
          org.finance,
          returning(org, firstId, whole),
        );

        const thirdId = await recorded(db, org.finance, paying(org, whole));
        await recorded(db, org.finance, correcting(mistakenId));
        await recorded(db, org.finance, correcting(thirdId));
        await recorded(db, org.finance, correcting(firstId));
        await expect(
          reimbursementOf(db, org.finance, other.amountId),
        ).resolves.toMatchObject({ section: "waiting", stage: "waiting" });
      });
    });

    it.each([
      ["paid, repeated, returned, corrected"],
      ["paid, repeated, corrected, returned"],
      ["paid, returned, repeated, corrected"],
      ["repeated, paid, returned, corrected"],
      ["repeated, paid, corrected, returned"],
      ["repeated, corrected, paid, returned"],
    ])(
      "AL-1214: says that money came back in whatever order it was recorded: %s",
      async (order) => {
        await inTx(db, async () => {
          const org = await claimOrg(db);
          const { claimId, amountId } = await approvedExpense(db, org);
          await handedOver(db, org, [amountId]);
          const whole = { [amountId]: 13_742 };
          let paidId = "";
          let repeatedId = "";

          const pay = async () => {
            const { coveredMinor } = await reimbursementOf(
              db,
              org.finance,
              amountId,
            );

            return await recorded(
              db,
              org.finance,
              paying(org, whole, { overpaidMinor: coveredMinor }),
            );
          };

          for (const step of order.split(", ")) {
            if (step === "paid") {
              paidId = await pay();
            } else if (step === "repeated") {
              repeatedId = await pay();
            } else if (step === "returned") {
              await recorded(db, org.finance, returning(org, paidId, whole));
            } else {
              await recorded(db, org.finance, correcting(repeatedId));
            }
          }

          await expect(
            reimbursementOf(db, org.finance, amountId),
          ).resolves.toMatchObject({
            section: "attention",
            stage: "returned",
            coveredMinor: 0,
            overpaidMinor: 0,
          });
          await expect(
            ownExpense(db, org.claimant, claimId),
          ).resolves.toMatchObject({
            sent: {
              decision: { reimbursement: { stage: "returned", paidOn: null } },
            },
          });
        });
      },
    );

    it("refuses what no payment outside Asym can be, and writes nothing", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const other = await claimantFor(db, org);
        const mine = await approvedExpense(db, org);
        const theirs = await approvedExpense(db, org, {}, other);
        const still = await approvedExpense(db, org);
        const tomorrow = await dayIn(db, ZONE, 1);
        const yesterday = await dayIn(db, ZONE, -1);

        const packageId = await prepared(db, org, [
          mine.amountId,
          theirs.amountId,
        ]);

        await expect(
          release(
            db,
            org.finance,
            releasing(org, packageId, { handedOn: tomorrow }),
          ),
        ).resolves.toEqual(blocked("day_is_ahead"));
        await expect(
          record(db, org.finance, paying(org, { [mine.amountId]: 13_742 })),
        ).resolves.toEqual(blocked("not_handed_over"));
        await release(db, org.finance, releasing(org, packageId));

        const paidId = await recorded(
          db,
          org.finance,
          paying(org, { [mine.amountId]: 100 }),
        );

        const before = await storedRows(db, [org.tenant]);

        for (const [body, reason] of [
          [
            paying(org, { [mine.amountId]: 100, [theirs.amountId]: 100 }),
            "not_together",
          ],
          [
            paying(org, { [mine.amountId]: 100, [still.amountId]: 100 }),
            "not_handed_over",
          ],
          [
            paying(org, { [mine.amountId]: 100 }, { happenedOn: tomorrow }),
            "day_is_ahead",
          ],
          [
            returning(
              org,
              paidId,
              { [mine.amountId]: 100 },
              { happenedOn: tomorrow },
            ),
            "day_is_ahead",
          ],
          [
            returning(
              org,
              paidId,
              { [mine.amountId]: 100 },
              { happenedOn: yesterday },
            ),
            "day_before_payment",
          ],
          [returning(org, paidId, { [mine.amountId]: 101 }), "more_than_paid"],
        ] as const) {
          await expect(record(db, org.finance, body), reason).resolves.toEqual(
            blocked(reason),
          );
        }

        await expect(storedRows(db, [org.tenant])).resolves.toEqual(before);
      });
    });

    it("takes no handoff and no payment of a day before the money was spent", async () => {
      await inTx(db, async () => {
        const org = await longOpenOrg(db);
        const day = async (before: number) => await dayIn(db, ZONE, -before);

        const early = await approvedExpense(db, org, {
          incurredOn: await day(9),
        });

        const late = await approvedExpense(db, org, {
          incurredOn: await day(3),
        });

        const packageId = await prepared(db, org, [
          late.amountId,
          early.amountId,
        ]);

        const mistyped = `0${org.today.slice(1)}`;

        for (const handedOn of [await day(10), mistyped]) {
          await expect(
            release(db, org.finance, releasing(org, packageId, { handedOn })),
            handedOn,
          ).resolves.toEqual(blocked("day_before_expense"));
        }

        await expect(paymentRows(db, org.tenant)).resolves.toEqual([
          1, 2, 0, 0, 0, 0,
        ]);
        await expect(
          release(
            db,
            org.finance,
            releasing(org, packageId, { handedOn: await day(9) }),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });

        const both = { [late.amountId]: 100, [early.amountId]: 100 };

        for (const [amounts, happenedOn] of [
          [both, await day(10)],
          [both, mistyped],
          [{ [late.amountId]: 100 }, await day(4)],
        ] as const) {
          await expect(
            record(db, org.finance, paying(org, amounts, { happenedOn })),
            happenedOn,
          ).resolves.toEqual(blocked("day_before_expense"));
        }

        await expect(paymentRows(db, org.tenant)).resolves.toEqual([
          1, 2, 1, 2, 0, 0,
        ]);
        await recorded(
          db,
          org.finance,
          paying(org, both, { happenedOn: await day(9) }),
        );
        await recorded(
          db,
          org.finance,
          paying(org, { [late.amountId]: 100 }, { happenedOn: await day(3) }),
        );
      });
    });

    it.each(OWN_LOGINS)(
      "nobody hands over or records a payment of their own expense, linked through %s",
      async (_through, link) => {
        await inTx(db, async () => {
          const org = await claimOrg(db);
          const { amountId } = await approvedExpense(db, org);
          const packageId = await prepared(db, org, [amountId]);
          const themselves = await reviewerFor(db, org);
          await link(db, org.tenant, themselves.user, org.claimant.party);

          await expect(
            reimbursementOf(db, themselves, amountId),
          ).resolves.toMatchObject({ isYou: true });
          await expect(
            packages(db, themselves, { packageId }),
          ).resolves.toMatchObject({
            packages: [{ items: [{ amountId, isYou: true }] }],
          });
          await expect(
            release(db, themselves, releasing(org, packageId)),
          ).resolves.toEqual(blocked("own_expense"));
          await release(db, org.finance, releasing(org, packageId));
          await expect(
            record(db, themselves, paying(org, { [amountId]: 13_742 })),
          ).resolves.toEqual(blocked("own_expense"));

          const paidId = await recorded(
            db,
            org.finance,
            paying(org, { [amountId]: 13_742 }),
          );

          for (const body of [
            returning(org, paidId, { [amountId]: 13_742 }),
            correcting(paidId),
          ]) {
            await expect(record(db, themselves, body)).resolves.toEqual(
              blocked("own_expense"),
            );
          }
        });
      },
    );
  },
);

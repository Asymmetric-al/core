import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { accountId, readAll } from "../issue-1080/settlement-kit";
import { dayIn } from "../issue-1091/refunds-harness";
import { chargeOn } from "../issue-1099/fees-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import { lastDay } from "./bank-reconciliation-harness";
import {
  atTheEndOf,
  bookedSteps,
  booksOpenedWith,
  linkedChecking,
  money,
  paidOn,
  payoutReview,
  processorFor,
  releaseAll,
  stepsIn,
} from "./payouts-harness";
import { inBooks, moneyOf } from "./processor-money-harness";
import { behindTheGuards, faultsIn } from "./restore-check-harness";

const OPENS = dayIn(-3, 1);
const LEFT = dayIn(-4, 24);
const DUE = dayIn(-4, 26);
const WATER = { "Clean water": 5000 };

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: the expected arrival of a payout is not a bank deposit",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    async function figures(org: Books) {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT private.native_opening_at_processor($1,$2,$3) AS opening,
 private.accounting_opening_zone($1,$2,$3) AS zone,
 d.arrived_before, p.revision
 FROM private.processor_payouts p
 CROSS JOIN LATERAL private.accounting_payout_days(
 p, 'UTC', private.accounting_opening_zone($1,$2,$3), $3) d
 WHERE p.tenant_id=$1 ORDER BY p.revision DESC LIMIT 1`,
        [org.tenant, org.entity, OPENS],
      );

      return readRow(rows[0]);
    }

    async function sent(
      zone: string,
      due = DUE,
      status = "in_transit",
      transit = true,
    ) {
      const { org } = await booksOpenedWith(db, {
        transit: transit ? { water: 5000 } : {},
        bank: transit ? {} : { water: 5000 },
        async meanwhile({ org: entity }) {
          await role(db, null);
          await db.query(
            "UPDATE public.legal_entities SET tax_time_zone=$2 WHERE id=$1",
            [entity.entity, zone],
          );
        },
      });

      const processor = processorFor(db, org);
      const payout = paidOn(LEFT, due, 5000, { status });
      const charge = chargeOn(dayIn(-4, 19), 5000, 0);
      const debit = await processor.pays(payout, [charge]);

      return { org, payout, processor, charge, debit };
    }

    async function observed(org: Books, revision: number, minutes: number) {
      await behindTheGuards(
        db,
        ["private.processor_payouts"],
        `UPDATE private.processor_payouts SET recorded_at =
 ($2::date::timestamp AT TIME ZONE private.accounting_opening_zone($1,$3,$2)) + $4::int * interval '1 minute'
 WHERE tenant_id=$1 AND revision=$5`,
        [org.tenant, OPENS, org.entity, minutes, revision],
      );
    }

    async function readThrough(org: Books, minutes: number) {
      await role(db, null);
      await db.query(
        `UPDATE private.settlement_accounts SET payouts_complete_until =
 ($2::date::timestamp AT TIME ZONE private.accounting_opening_zone($1,$3,$2)) + $4::int * interval '1 minute'
 WHERE tenant_id=$1`,
        [org.tenant, OPENS, org.entity, minutes],
      );
    }

    const onItsWay = {
      opening: { read: true, amount: 0, on_its_way: 5000, payouts: 1 },
      arrived_before: false,
    };

    const arrived = {
      opening: { read: true, amount: 0, on_its_way: 0, payouts: 0 },
      arrived_before: true,
    };

    describe.each(["America/New_York", "Pacific/Auckland"])(
      "opening in %s",
      (zone) => {
        it.each(["paid", "failed", "canceled"])(
          "keeps the same opening when the overdue payout is %s",
          (status) =>
            inTx(db, async () => {
              const { org, payout, processor } = await sent(zone);
              await observed(org, 1, 0);
              await expect(figures(org)).resolves.toMatchObject({
                ...onItsWay,
                zone,
              });
              await expect(money(db, org)).resolves.toStrictEqual([
                {},
                WATER,
                {},
              ]);
              await expect(inBooks(db, org, payout.id)).resolves.toMatchObject({
                opening: "payout_in_transit",
                steps: [],
              });
              await expect(moneyOf(db, org)).resolves.toMatchObject({
                onItsWay: { books: 5000, processor: 5000, unexplained: 0 },
              });
              await linkedChecking(db, org);

              await (status === "paid"
                ? processor.says(payout, { status })
                : processor.takesBack(payout, dayIn(-3, 3), { status }));
              await observed(org, 2, 2880);
              await expect(figures(org)).resolves.toMatchObject(onItsWay);
              await releaseAll(db, org);

              await role(db, null);

              const { rows } = await db.query(
                `SELECT intent_content::jsonb #>> '{dates,source_effective_date}' AS told
                 FROM private.accounting_posting_intents
                WHERE tenant_id=$1 AND source_event='payout_arrived'`,
                [org.tenant],
              );

              expect(rows).toStrictEqual(
                status === "paid" ? [{ told: DUE }] : [],
              );
              const paid = status === "paid";
              await expect(bookedSteps(db, org)).resolves.toMatchObject([
                {
                  payout: payout.id,
                  event: paid ? "payout_arrived" : "payout_returned",
                  date: paid
                    ? OPENS
                    : dayIn(-3, zone === "Pacific/Auckland" ? 4 : 3),
                },
              ]);
              await expect(money(db, org)).resolves.toStrictEqual(
                paid ? [{}, {}, WATER] : [WATER, {}, {}],
              );
              await expect(inBooks(db, org, payout.id)).resolves.toMatchObject({
                opening: "payout_in_transit",
                steps: [
                  [
                    paid ? "payout_arrived" : "payout_returned",
                    expect.any(String),
                    false,
                  ],
                ],
              });
              await expect(moneyOf(db, org)).resolves.toMatchObject({
                onItsWay: { books: 0, processor: 0, unexplained: 0 },
                there: {
                  books: paid ? 0 : 5000,
                  processor: paid ? 0 : 5000,
                  unexplained: 0,
                },
              });
              await expect(faultsIn(db, org, 2)).resolves.toStrictEqual([]);
              await expect(
                atTheEndOf(db, org, month(-3)),
              ).resolves.toMatchObject({ state: "clear" });
            }),
        );

        it.each([lastDay(-4), OPENS])(
          "reads a paid history late with arrival on %s",
          (due) =>
            inTx(db, async () => {
              const early = due !== OPENS;
              const { org } = await sent(zone, due, "paid", !early);
              await expect(figures(org)).resolves.toMatchObject(
                early ? arrived : onItsWay,
              );
              await linkedChecking(db, org);
              await releaseAll(db, org);
              await expect(bookedSteps(db, org)).resolves.toHaveLength(
                early ? 0 : 1,
              );
              await expect(money(db, org)).resolves.toStrictEqual([
                {},
                {},
                WATER,
              ]);
            }),
        );
      },
    );

    it.each(["failed", "canceled"])(
      "returns a deposit from the bank after a late paid revision becomes %s",
      (status) =>
        inTx(db, async () => {
          const { org, payout, processor } = await sent("America/New_York");
          await linkedChecking(db, org);
          const paid = await processor.says(payout, { status: "paid" });
          await releaseAll(db, org);
          await expect(money(db, org)).resolves.toStrictEqual([{}, {}, WATER]);
          await processor.takesBack(paid, dayIn(-3, 4), { status });
          await expect(figures(org)).resolves.toMatchObject(onItsWay);
          await releaseAll(db, org);
          await expect(money(db, org)).resolves.toStrictEqual([WATER, {}, {}]);
          await expect(faultsIn(db, org, 2)).resolves.toStrictEqual([]);
        }),
    );

    it.each(["failed", "canceled"])(
      "keeps an earlier paid revision in the opening when later %s",
      (status) =>
        inTx(db, async () => {
          const { org, processor, payout } = await sent(
            "Pacific/Auckland",
            DUE,
            "paid",
            false,
          );

          await processor.takesBack(payout, dayIn(-3, 3), { status });
          await expect(figures(org)).resolves.toMatchObject(arrived);
          expect(stepsIn(await payoutReview(db, org))[0]?.[3]).toBe(
            "payout_crosses_the_opening",
          );
        }),
    );

    it("does not infer arrival from an elapsed day or an old pending revision without a read", () =>
      inTx(db, async () => {
        const { org } = await sent("America/New_York", DUE, "pending");
        await observed(org, 1, -4320);
        await readThrough(org, -1);
        await expect(figures(org)).resolves.toMatchObject({
          arrived_before: null,
          opening: { read: false, on_its_way: null },
        });
        await readThrough(org, 0);
        await expect(figures(org)).resolves.toMatchObject(onItsWay);
      }));

    it("preserves the last complete reread of an unchanged payout across a change of status", () =>
      inTx(db, async () => {
        const { org, payout, charge, debit } = await sent("Pacific/Auckland");
        await observed(org, 1, -4320);
        await readThrough(org, 0);
        await expect(figures(org)).resolves.toMatchObject({
          ...onItsWay,
          revision: 1,
        });

        const { answer } = await readAll(
          db,
          await accountId(db, org.account),
          org.account,
          {
            components: [charge, debit],
            payouts: [{ ...payout, status: "paid" }],
            members: { [payout.id]: [debit, charge] },
          },
        );

        expect(answer.outcome).toBe("kept");
        await expect(figures(org)).resolves.toMatchObject({
          ...onItsWay,
          revision: 2,
        });
        await linkedChecking(db, org);
        await releaseAll(db, org);
        await expect(money(db, org)).resolves.toStrictEqual([{}, {}, WATER]);
      }));

    it.each([65, 66])(
      "allows one settlement pass at midnight with a delay of %i minutes",
      (minutes) =>
        inTx(db, async () => {
          const { org, payout, processor } = await sent(
            "America/New_York",
            lastDay(-4),
            "in_transit",
            false,
          );

          await observed(org, 1, -120);
          await readThrough(org, -60);
          await processor.says(payout, { status: "paid" });
          await observed(org, 2, minutes);

          const accepted = minutes === 65;
          await expect(inBooks(db, org, payout.id)).resolves.toMatchObject({
            opening: accepted ? "bank" : null,
            steps: [],
          });
          await expect(moneyOf(db, org)).resolves.toMatchObject({
            onItsWay: { processor: accepted ? 0 : null },
          });

          await expect(figures(org)).resolves.toMatchObject(
            accepted
              ? arrived
              : {
                  arrived_before: null,
                  opening: { read: false, on_its_way: null },
                },
          );
          expect(
            stepsIn(await payoutReview(db, org)).map((step) => step[3]),
          ).toStrictEqual(accepted ? [] : ["payout_arrival_unclear"]);
          await expect(bookedSteps(db, org)).resolves.toStrictEqual([]);
        }),
    );
  },
);

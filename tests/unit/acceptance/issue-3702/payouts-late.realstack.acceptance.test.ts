import { Client } from "pg";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { itemWords } from "../../../../apps/admin/app/(app)/accounting/close-words";
import { accountingCloseRow } from "../../../../packages/api/src/admin/accounting/close-rows";
import { openingReviewRow } from "../../../../packages/api/src/admin/accounting/opening-rows";
import { picker, readClose } from "./hard-close-harness";
import { packageAt } from "./openings-harness";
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
      over: Parameters<typeof paidOn>[3] = {},
      atProcessor = 0,
    ) {
      const { org } = await booksOpenedWith(db, {
        processor: { water: atProcessor },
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
      const payout = paidOn(LEFT, due, 5000, { status, ...over });
      const charge = chargeOn(dayIn(-4, 19), 5000, 0);
      const debit = await processor.pays(payout, [charge]);

      return { org, payout, processor, charge, debit };
    }

    async function observed(
      org: Books,
      revision: number,
      minutes: number,
      fromZone: string | null = null,
    ) {
      await behindTheGuards(
        db,
        ["private.processor_payouts"],
        `UPDATE private.processor_payouts SET recorded_at =
 ($2::date::timestamp AT TIME ZONE COALESCE($6::text,private.accounting_opening_zone($1,$3,$2))) + $4::int * interval '1 minute'
 WHERE tenant_id=$1 AND revision=$5`,
        [org.tenant, OPENS, org.entity, minutes, revision, fromZone],
      );
    }

    async function openReadAt(org: Books, minutes: number) {
      await role(db, null);
      await db.query(
        `UPDATE private.settlement_accounts SET open_payout_reads = COALESCE((
           SELECT jsonb_object_agg(id, ($2::date::timestamp AT TIME ZONE private.accounting_opening_zone($1,$3,$2)) + $4::int * interval '1 minute')
             FROM jsonb_object_keys(open_payout_reads) AS open(id)
         ), '{}'::jsonb) WHERE tenant_id=$1`,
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
        await openReadAt(org, -1);
        await expect(figures(org)).resolves.toMatchObject({
          arrived_before: null,
          opening: { read: false, on_its_way: null },
        });
        await openReadAt(org, 0);
        await expect(figures(org)).resolves.toMatchObject(onItsWay);
      }));

    it("preserves the last complete reread of an unchanged payout across a change of status", () =>
      inTx(db, async () => {
        const { org, payout, charge, debit } = await sent("Pacific/Auckland");
        await observed(org, 1, -4320);
        await openReadAt(org, 0);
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

    async function pass(
      { org, payout, debit, charge }: Awaited<ReturnType<typeof sent>>,
      action: "read_failed" | "missing" | "paid" | "in_transit",
    ) {
      const { answer } = await readAll(
        db,
        await accountId(db, org.account),
        org.account,
        {
          components: [charge, debit],
          payouts:
            action === "missing"
              ? []
              : [
                  {
                    ...payout,
                    status: action === "paid" ? "paid" : "in_transit",
                  },
                ],
          members: { [payout.id]: [debit, charge] },
          unread: action === "read_failed" ? [payout.id] : [],
        },
      );

      await role(db, null);
      expect(answer.outcome).toBe("kept");
    }

    it.each([1, 3])(
      "keeps the last good read through %i failed reads and payment",
      (failures) =>
        inTx(db, async () => {
          const story = await sent("America/New_York");
          const { org } = story;
          await observed(org, 1, -4320);
          await pass(story, "in_transit");
          await expect(figures(org)).resolves.toMatchObject(onItsWay);

          for (let i = 0; i < failures; ++i) {
            await pass(story, "read_failed");
            await expect(figures(org)).resolves.toMatchObject(onItsWay);
          }

          await pass(story, "paid");
          await expect(figures(org)).resolves.toMatchObject(onItsWay);
          await linkedChecking(db, org);
          await releaseAll(db, org);
          await expect(bookedSteps(db, org)).resolves.toMatchObject([
            { date: OPENS, event: "payout_arrived" },
          ]);
          await expect(money(db, org)).resolves.toStrictEqual([{}, {}, WATER]);
          await expect(atTheEndOf(db, org, month(-3))).resolves.toMatchObject({
            state: "clear",
          });
        }),
    );

    async function gap(
      story: Awaited<ReturnType<typeof sent>>,
      kind: "read_failed" | "missing",
      minutes: number,
    ) {
      const { org, payout } = story;
      await role(db, null);
      await db.query(
        `UPDATE private.settlement_accounts AS a
           SET unread_payouts=private.settlement_unread_payouts(a.id, a.unread_payouts,
             CASE WHEN $4='read_failed' THEN jsonb_build_array(jsonb_build_object('id',$5::text,'unread',$4::text)) ELSE '[]'::jsonb END,
             CASE WHEN $4='missing' THEN jsonb_build_array($5::text) ELSE '[]'::jsonb END,
             ($2::date::timestamp AT TIME ZONE private.accounting_opening_zone($1,$3,$2)) + $6::int * interval '1 minute')
         WHERE a.tenant_id=$1`,
        [org.tenant, OPENS, org.entity, kind, payout.id, minutes],
      );
    }

    it.each(["read_failed", "missing"] as const)(
      "stops coverage where %s begins before the opening, even if a later pass completes",
      (kind) =>
        inTx(db, async () => {
          const story = await sent("Pacific/Auckland");
          const { org } = story;
          await observed(org, 1, -4320);
          await openReadAt(org, -70);
          await gap(story, kind, -59);
          await gap(story, "missing", 60);
          await expect(figures(org)).resolves.toMatchObject({
            arrived_before: null,
            opening: { read: false, on_its_way: null },
          });
          await gap(story, "read_failed", 120);
          await pass(story, "paid");
          await expect(figures(org)).resolves.toMatchObject({
            arrived_before: null,
          });
          expect(stepsIn(await payoutReview(db, org))[0]?.[3]).toBe(
            "payout_arrival_unclear",
          );
        }),
    );

    it("never estimates an older payout from a completed pass or the start of a gap", () =>
      inTx(db, async () => {
        const story = await sent("America/New_York");
        const { org } = story;
        await observed(org, 1, -4320);
        await gap(story, "missing", -59);
        await db.query(
          "UPDATE private.settlement_accounts SET open_payout_reads = '{}', payouts_complete_until = now() WHERE tenant_id = $1",
          [org.tenant],
        );
        await expect(figures(org)).resolves.toMatchObject({
          arrived_before: null,
        });
        await pass(story, "paid");
        await expect(figures(org)).resolves.toMatchObject({
          arrived_before: null,
        });
      }));

    it("uses the first paid report when a later revision gives another expected day", () =>
      inTx(db, async () => {
        const { org, payout, processor } = await sent(
          "Pacific/Auckland",
          DUE,
          "paid",
          false,
        );

        await expect(figures(org)).resolves.toMatchObject(arrived);
        await processor.says(payout, {
          arrival_date: paidOn(LEFT, OPENS, 5000).arrival_date,
        });
        await expect(figures(org)).resolves.toMatchObject({
          ...arrived,
          revision: 2,
        });
      }));

    it.each([
      {
        zone: "America/New_York",
        due: OPENS,
        minutes: -137,
        fromZone: null,
        before: false,
      },
      {
        zone: "America/New_York",
        due: dayIn(-3, 3),
        minutes: -2160,
        fromZone: null,
        before: true,
      },
      {
        zone: "America/New_York",
        due: OPENS,
        minutes: 0,
        fromZone: "UTC",
        before: false,
      },
      {
        zone: "Pacific/Auckland",
        due: OPENS,
        minutes: -30,
        fromZone: "UTC",
        before: false,
      },
    ])(
      "books a standard payout due $due by its bank day in $zone at minute $minutes unless paid early",
      ({ zone, due, minutes, fromZone, before }) =>
        inTx(db, async () => {
          const { org, processor, payout } = await sent(
            zone,
            due,
            "in_transit",
            !before,
          );

          await observed(org, 1, -4320);
          await openReadAt(org, -4320);
          await processor.says(payout, { status: "paid" });

          await observed(org, 2, minutes, fromZone);

          await expect(figures(org)).resolves.toMatchObject(
            before ? arrived : onItsWay,
          );
          await expect(inBooks(db, org, payout.id)).resolves.toMatchObject({
            opening: before ? "bank" : "payout_in_transit",
            steps: [],
          });
          await linkedChecking(db, org);
          await releaseAll(db, org);
          await expect(bookedSteps(db, org)).resolves.toMatchObject(
            before ? [] : [{ date: OPENS, event: "payout_arrived" }],
          );
          await expect(money(db, org)).resolves.toStrictEqual([{}, {}, WATER]);
          await expect(atTheEndOf(db, org, month(-3))).resolves.toMatchObject({
            state: "clear",
          });
        }),
    );

    it.each(["standard", "instant"])(
      "a payout by %s reported paid before midnight is in the bank at the opening even if expected later",
      (method) =>
        inTx(db, async () => {
          const { org } = await sent(
            "America/New_York",
            dayIn(-3, 2),
            "paid",
            false,
            { method },
          );

          await observed(org, 1, -1);
          await expect(figures(org)).resolves.toMatchObject(arrived);
          await expect(bookedSteps(db, org)).resolves.toStrictEqual([]);
        }),
    );

    it.each([
      {
        zone: "America/New_York",
        start: -180,
        due: -160,
        seen: 43,
        before: true,
      },
      {
        zone: "America/New_York",
        start: -180,
        due: 20,
        seen: -137,
        before: true,
      },
      {
        zone: "Pacific/Auckland",
        start: -15,
        due: 20,
        seen: 43,
        before: false,
      },
    ])(
      "uses the local instant payout time in $zone when first read $seen minutes from midnight",
      ({ zone, start, due, seen, before }) =>
        inTx(db, async () => {
          const { rows } = await db.query(
            "SELECT EXTRACT(EPOCH FROM $1::date::timestamp AT TIME ZONE $2)::bigint AS opens",
            [OPENS, zone],
          );

          const opens = Number(readRow(rows[0]).opens);

          const { org, payout } = await sent(zone, OPENS, "paid", !before, {
            created: opens + start * 60,
            arrival_date: opens + due * 60,
            method: "instant",
            automatic: false,
            reconciliation_status: "not_applicable",
          });

          await observed(org, 1, seen);
          await expect(figures(org)).resolves.toMatchObject(
            before ? arrived : onItsWay,
          );
          await expect(inBooks(db, org, payout.id)).resolves.toMatchObject({
            opening: before ? "bank" : "payout_in_transit",
            steps: [],
          });
          await linkedChecking(db, org);
          await releaseAll(db, org);
          await expect(bookedSteps(db, org)).resolves.toMatchObject(
            before ? [] : [{ date: OPENS, event: "payout_arrived" }],
          );
          await expect(money(db, org)).resolves.toStrictEqual([{}, {}, WATER]);
          await expect(faultsIn(db, org, 2)).resolves.toStrictEqual([]);
          await expect(atTheEndOf(db, org, month(-3))).resolves.toMatchObject({
            state: "clear",
          });
        }),
    );

    it.each(Array.from({ length: 12 }, (_, i) => 3061 + i))(
      "never changes a known side of the opening through a random order of reads, seed %i",
      (seed) =>
        inTx(db, async () => {
          const pick = picker(seed);

          const story = await sent(
            pick(2) ? "America/New_York" : "Pacific/Auckland",
          );

          const { org } = story;
          await observed(org, 1, -4320);
          await openReadAt(org, -240);
          let known: boolean | null = null;

          const check = async () => {
            const side = z
              .boolean()
              .nullable()
              .parse((await figures(org)).arrived_before);

            expect(side).toBe(known ?? side);
            known ??= side;
          };

          const paidEarly = seed % 3 === 0;

          if (paidEarly) {
            await pass(story, "paid");
            await observed(org, 2, -210);
            known = true;
            await check();
          }

          for (let minute = -180; minute <= 180; minute += 60) {
            const action = pick(3);

            if (action === 0) {
              await pass(story, paidEarly ? "paid" : "in_transit");
              await openReadAt(org, minute - 5);
            } else {
              await gap(
                story,
                action === 1 ? "missing" : "read_failed",
                minute,
              );
            }

            await check();
          }

          await pass(story, "paid");
          await check();
          await story.processor.takesBack(
            { ...story.payout, status: "paid" },
            dayIn(-3, 4),
          );
          await check();
        }),
    );

    it("carries an uncertain arrival and the known processor amount into the opening and the words at month end", () =>
      inTx(db, async () => {
        const { org, payout, processor } = await sent(
          "America/New_York",
          DUE,
          "in_transit",
          true,
          {},
          4700,
        );

        await processor.counts(chargeOn(dayIn(-4, 25), 4700, 0));
        await observed(org, 1, -120);
        await openReadAt(org, -59);
        await processor.says(payout, { status: "paid" });
        await observed(org, 2, 1);
        expect(stepsIn(await payoutReview(db, org))[0]?.[3]).toBe(
          "payout_arrival_unclear",
        );
        const shown = openingReviewRow.parse(await packageAt(db, org, 2));
        expect(shown.atTheProcessor).toStrictEqual({
          state: "payout_arrival_unclear",
          amount: 4700,
          undecided: 0,
          unclearPayouts: 1,
        });

        const close = accountingCloseRow.parse(
          await readClose(db, org, month(-3)),
        );

        const payments = close.findings.find(({ code }) => code === "payouts");
        expect(payments?.state).toBe("open");
        expect(payments?.items).toContainEqual(
          expect.objectContaining({ state: "payout_arrival_unclear" }),
        );
        expect(payments?.items).not.toContainEqual(
          expect.objectContaining({ state: "opening_not_read" }),
        );

        const words = payments?.items.map((item) =>
          itemWords("payouts", item).rest.join(" · "),
        );

        expect(words).toContain(
          "$47.00 · At your payment processor when your books opened · Asym can’t tell whether 1 payout reached your bank before your books opened. Check the deposit date on your bank statement against your opening balances. Contact support to reconcile the payout.",
        );
        expect(words?.join(" ")).not.toContain("hasn’t read what");
        await expect(bookedSteps(db, org)).resolves.toStrictEqual([]);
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
          await openReadAt(org, -60);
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

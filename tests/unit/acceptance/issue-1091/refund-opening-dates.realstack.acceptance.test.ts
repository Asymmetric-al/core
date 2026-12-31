import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import { listOf, release } from "../issue-1041/accounting-release-harness";
import {
  addFund,
  addMissionary,
  mappingOf,
} from "../issue-1055/fund-mapping-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "../issue-3702/accounting-periods-harness";
import { filesFrom, undoing } from "../issue-3702/books-files";
import {
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  decided,
} from "../issue-3702/missionary-gifts-harness";
import {
  confirmNativePolicy,
  setTaxTimeZone,
} from "../issue-3702/native-books-harness";
import {
  BANK,
  carried,
  changeOfGift,
  givingKit,
  packageAt,
} from "../issue-3702/openings-harness";
import { AGENT, CONDITIONAL, given } from "../issue-3702/posted-gifts-harness";
import { PLAIN, sqlOf } from "./refund-dates-harness";
import {
  REFUNDS_MIGRATION,
  UNNAMED,
  approvedAt,
  booked,
  bookedFor,
  booksWithAnOpening,
  dayIn,
  factOfTheRefund,
  pageOf,
  recordedAt,
  refundBooks,
  refundFailed,
  refundReview,
  refunded,
  releaseRefunds,
  releasingRefunds,
  stateOf,
  waitsFor,
} from "./refunds-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1091: refunds of gifts from before the opening, and what the opening holds",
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

    const openedWithoutTheGift = async () => await booksWithAnOpening(db);

    it("takes a refund of a gift from before the opening from income (row 16)", () =>
      inTx(db, async () => {
        const { org, gift } = await openedWithoutTheGift();
        await refunded(db, org, gift, 5000, dayIn(-1, 20));
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          {
            lines: [
              ["contribution_income", org.fund, -5000, PLAIN],
              ["processor_clearing", org.fund, 5000, "not_applicable"],
            ],
          },
        ]);
      }));

    it.each([
      ["its own number", async (gift: string) => gift],
      ["the page of the gift", async (gift: string) => await pageOf(db, gift)],
    ])(
      "takes it first from what the opening holds for the gift, named by %s (row 17), and gives it back there",
      (_, named) =>
        inTx(db, async () => {
          await given(db, { 1: CONDITIONAL });

          const { org, gift } = await booksWithAnOpening(
            db,
            async (books, id) => [
              carried(BANK, books.fund, 3000),
              carried("2300", books.fund, -3000, { gift_id: await named(id) }),
            ],
          );

          const refund = await refunded(db, org, gift, 5000, dayIn(-1, 12));
          await releaseRefunds(db, org);
          await refundFailed(db, org, gift, 5000, dayIn(-1, 20), refund);
          await releaseRefunds(db, org);
          await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
            {
              lines: [
                [
                  "conditional_gift_liability",
                  org.fund,
                  -3000,
                  "not_applicable",
                ],
                ["contribution_income", org.fund, -2000, PLAIN],
                ["processor_clearing", org.fund, 5000, "not_applicable"],
              ],
            },
            {
              lines: [
                [
                  "conditional_gift_liability",
                  org.fund,
                  3000,
                  "not_applicable",
                ],
                ["contribution_income", org.fund, 2000, PLAIN],
                ["processor_clearing", org.fund, -5000, "not_applicable"],
              ],
            },
          ]);
        }),
    );

    it("leaves what the opening holds for one line to that line (row 42)", () =>
      inTx(db, async () => {
        await given(db, { 2: AGENT });

        const { org, gift } = await booksWithAnOpening(
          db,
          (books, id) => [
            carried(BANK, books.fund, 3000),
            carried("2400", books.fund, -3000, { gift_id: id }),
          ],
          () => [{ amount: 5000 }, { amount: 3000 }],
        );

        await confirmNativePolicy(db, org, {
          gifts_held_as_agent: "accepted_terms_decide",
          opening_restriction_evidence: "accountant_schedule",
        });
        await refunded(db, org, gift, 8000, dayIn(-1, 12));
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          {
            lines: [
              ["contribution_income", org.fund, -5000, PLAIN],
              ["agent_gift_liability", org.fund, -3000, "not_applicable"],
              ["processor_clearing", org.fund, 8000, "not_applicable"],
            ],
          },
        ]);
      }));

    it("takes nothing for a missionary's line from the Fund of another line (row 43)", () =>
      inTx(db, async () => {
        await given(db, { 2: CONDITIONAL });

        const { org, gift } = await booksWithAnOpening(db, (books, id) => [
          carried(BANK, books.fund, 3000),
          carried("2300", books.fund, -3000, { gift_id: id }),
        ]);

        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);

        const program = randomUUID();
        const first = randomUUID();
        const second = randomUUID();

        const line = (id: string, extra: JsonObject) => ({
          posted_gift_line_id: id,
          is_fee_cover: false,
          donor_restriction: PLAIN,
          held_as: "own",
          missionary_id: null,
          ...extra,
        });

        const { rows } = await db.query(
          "SELECT private.accounting_refund_parts($1, $2, $3, 'refund', $4, '[]') AS parts",
          [
            org.tenant,
            gift.gift,
            JSON.stringify([
              { posted_gift_line_id: first, is_fee_cover: false, amount: 2000 },
              {
                posted_gift_line_id: second,
                is_fee_cover: false,
                amount: 1000,
              },
            ]),
            JSON.stringify([
              line(first, {
                fund_id: program,
                missionary_id: randomUUID(),
                support_condition: "unconditional",
              }),
              line(second, {
                fund_id: org.fund,
                support_condition: "conditional",
              }),
            ]),
          ],
        );

        expect(readRow(rows[0]).parts).toMatchObject([
          {
            posted_gift_line_id: first,
            account_role: "refund",
            fund_id: program,
            amount: 2000,
          },
          {
            posted_gift_line_id: second,
            account_role: "conditional_gift_liability",
            fund_id: org.fund,
            amount: 1000,
          },
        ]);
      }));

    it("still takes a missionary's line from another program Fund that no line names", () =>
      inTx(db, async () => {
        await given(db, { 1: CONDITIONAL });

        const { org, gift } = await booksWithAnOpening(db, (books, id) => [
          carried(BANK, books.fund, 3000),
          carried("2300", books.fund, -3000, { gift_id: id }),
        ]);

        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);
        const first = randomUUID();

        const { rows } = await db.query(
          "SELECT private.accounting_refund_parts($1, $2, $3, 'refund', $4, '[]') AS parts",
          [
            org.tenant,
            gift.gift,
            JSON.stringify([
              { posted_gift_line_id: first, is_fee_cover: false, amount: 2000 },
            ]),
            JSON.stringify([
              {
                posted_gift_line_id: first,
                is_fee_cover: false,
                donor_restriction: PLAIN,
                held_as: "own",
                support_condition: "unconditional",
                fund_id: randomUUID(),
                missionary_id: randomUUID(),
              },
            ]),
          ],
        );

        expect(readRow(rows[0]).parts).toMatchObject([
          {
            account_role: "conditional_gift_liability",
            fund_id: org.fund,
            amount: 2000,
          },
        ]);
      }));

    it("asks a report's reader about no refund of a test payment", () =>
      inTx(db, async () => {
        const { org, gift } = await openedWithoutTheGift();
        await refunded(db, org, gift, 5000, dayIn(-1, 20));

        const changed = async () => {
          await role(db, null);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );

          const { rows } = await db.query(
            `SELECT private.accounting_posted_gifts_changed($1, $2, p.preparation, $3)::int AS n
               FROM private.accounting_native_preparations AS p
              WHERE p.tenant_id = $1 AND p.legal_entity_id = $2
              ORDER BY p.preparation DESC LIMIT 1`,
            [org.tenant, org.entity, month(1)],
          );

          return readRow(rows[0]).n;
        };

        await expect(changed()).resolves.toBe(1);
        await db.query("UPDATE platform.environment SET kind = 'production'");
        await expect(changed()).resolves.toBe(0);
      }));

    const recordedBeforeApproval = async (
      org: { tenant: string },
      gift: string,
    ) => {
      const at = await approvedAt(db, org.tenant);
      await recordedAt(
        db,
        gift,
        "refund_reversal",
        `'${at}'::timestamptz - interval '1 millisecond'`,
      );
    };

    it("gives no release to a refund the opening holds, and says how many there are (row 19)", () =>
      inTx(db, async () => {
        const { org, gift } = await openedWithoutTheGift();
        await refunded(db, org, gift, 5000, dayIn(-4, 20));
        await recordedBeforeApproval(org, gift.gift);
        await expect(refundReview(db, org)).resolves.toMatchObject({
          refunds: [],
          in_the_opening: 1,
          opening_date: month(-3),
        });
      }));

    it.each([
      ["afterwards", "+ interval '1 millisecond'"],
      ["at that very moment", ""],
    ])(
      "books a refund from before the opening that Giving heard of %s (rows 20 and 21)",
      (_, later) =>
        inTx(db, async () => {
          const { org, gift } = await openedWithoutTheGift();
          await refunded(db, org, gift, 5000, dayIn(-4, 20));
          const at = await approvedAt(db, org.tenant);
          await recordedAt(
            db,
            gift.gift,
            "refund_reversal",
            `'${at}'::timestamptz ${later}`,
          );
          await expect(refundReview(db, org)).resolves.toMatchObject({
            in_the_opening: 0,
          });
          const [asked] = listOf((await refundReview(db, org)).refunds);
          expect(asked).toMatchObject({
            state: "choose",
            reason: "later_fiscal_year",
          });
          await releaseRefunds(db, org, {
            p_refunds: [
              {
                refund_id: readText(asked?.refund_id),
                treatment: "first_open_month",
              },
            ],
          });
          await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
            { date: month(-3) },
          ]);
        }),
    );

    const NEW_YORK = "America/New_York";

    const LOS_ANGELES = "America/Los_Angeles";

    const EDGE = `${month(-3)}T05:30:00Z`;

    async function refundAtTheEdge(zone: string) {
      const { org, gift } = await booksWithAnOpening(db, async (books) => {
        await setTaxTimeZone(db, books.entity, zone);

        return UNNAMED(books);
      });

      const refund = await givingKit(db).refund(org, gift.stage, {
        status: "succeeded",
        cents: 5000,
        at: EDGE,
        created: EDGE,
      });

      await recordedBeforeApproval(org, gift.gift);
      await role(db, null);

      const { rows } = await db.query(
        `SELECT preparation::int AS number, tax_time_zone AS zone
           FROM private.accounting_native_decisions
          WHERE tenant_id = $1 AND outcome = 'approved'`,
        [org.tenant],
      );

      const approved = readRow(rows[0]);
      expect(approved.zone).toBe(zone);

      const seen = async () => {
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);

        const gaps = await db.query(
          "SELECT private.accounting_posted_gifts_changed($1, $2, $3, $4)::int AS n",
          [org.tenant, org.entity, approved.number, month(1)],
        );

        const { gifts_before } = await packageAt(
          db,
          org,
          readInteger(approved.number),
        );

        return {
          states: await stateOf(db, org),
          held: (await refundReview(db, org)).in_the_opening,
          waiting: readRow(gaps.rows[0]).n,
          before: listOf(gifts_before).map(({ amount }) => amount),
        };
      };

      return { org, gift, refund, seen };
    }

    it("still books a refund of the opening day, once, when a later time zone puts it on the day before (row 44)", () =>
      inTx(db, async () => {
        const { org, gift, seen } = await refundAtTheEdge(NEW_YORK);
        const atFirst = await seen();
        expect(atFirst).toMatchObject({
          states: [["refund", "in", null, month(-3)]],
          held: 0,
          waiting: 1,
          before: [10_000],
        });

        await setTaxTimeZone(db, org.entity, LOS_ANGELES);
        await expect(seen()).resolves.toStrictEqual(atFirst);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          { date: month(-3), event: "refund" },
        ]);
        await expect(seen()).resolves.toMatchObject({
          states: [],
          held: 0,
          waiting: 0,
        });
      }));

    it("never books a refund that the opening holds when a later time zone puts it on the opening day (row 45)", () =>
      inTx(db, async () => {
        const { org, seen } = await refundAtTheEdge(LOS_ANGELES);
        const atFirst = await seen();
        expect(atFirst).toMatchObject({
          states: [],
          held: 1,
          waiting: 0,
          before: [5000],
        });
        await setTaxTimeZone(db, org.entity, NEW_YORK);
        await expect(seen()).resolves.toStrictEqual(atFirst);
      }));

    it("gives an opening from before the time zone was kept the zone of that moment", () =>
      inTx(db, async () => {
        await role(db, null);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        const b5 = filesFrom(REFUNDS_MIGRATION);
        await db.query(undoing(b5).map(sqlOf).join("\n"));
        const org = await refundBooks(db);
        await setTaxTimeZone(db, org.entity, LOS_ANGELES);
        await role(db, null);
        await db.query(b5.map(sqlOf).join("\n"));
        await setTaxTimeZone(db, org.entity, NEW_YORK);

        const { rows } = await db.query(
          `SELECT DISTINCT outcome, tax_time_zone AS zone
             FROM private.accounting_native_decisions
            WHERE tenant_id = $1 ORDER BY outcome`,
          [org.tenant],
        );

        expect(rows).toStrictEqual([
          { outcome: "approved", zone: LOS_ANGELES },
        ]);
      }));

    it("lists a removed missionary while a refund of a gift from before the opening waits for their Fund", () =>
      inTx(db, async () => {
        const people: string[] = [];

        const { org, gift } = await booksWithAnOpening(
          db,
          UNNAMED,
          async (books) => {
            const missionary = await addMissionary(db, books, "Ada Field");
            people.push(missionary);

            return [{ amount: 10_000, missionary }];
          },
        );

        const [ada = ""] = people;
        await role(db, null);
        await db.query(
          `UPDATE public.parties AS p SET import_archived_at = now()
             FROM public.missionaries AS m
            WHERE m.party_id = p.id AND m.id = $1`,
          [ada],
        );

        const listed = async () =>
          listOf((await mappingOf(db, org)).missionaries).map(
            ({ id, waiting }) => [id, waiting],
          );

        await expect(listed()).resolves.toStrictEqual([]);
        await refunded(db, org, gift, 5000, dayIn(-1, 20));
        await expect(stateOf(db, org)).resolves.toStrictEqual(
          waitsFor("fund_not_settled"),
        );
        await expect(listed()).resolves.toStrictEqual([
          [ada, [{ currency: "usd", gifts: 1, amount: 10_000 }]],
        ]);

        const program = await addFund(db, org, "Field work in Asia");
        await assigned(db, org, { [ada]: program });
        await decided(db, org, program, NO_WORDS_TO_MISSIONARIES);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          {
            lines: [
              ["contribution_income", program, -5000, PLAIN],
              ["processor_clearing", program, 5000, "not_applicable"],
            ],
          },
        ]);
      }));

    it("holds the return of a refund that the opening holds", () =>
      inTx(db, async () => {
        const { org, gift } = await openedWithoutTheGift();
        const refund = await refunded(db, org, gift, 5000, dayIn(-4, 20));
        await recordedBeforeApproval(org, gift.gift);
        await refundFailed(db, org, gift, 5000, dayIn(-1, 20), refund);
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund_returned", "waits", "returned_after_the_opening", null],
        ]);
      }));

    it("gives no release to a refund of a gift recorded outside Asym", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const { id } = await givingKit(db).importedGift(org, [5000]);
        await changeOfGift(
          db,
          id,
          "refund_reversal",
          -5000,
          `${dayIn(-1, 20)}T12:00:00Z`,
        );
        await expect(stateOf(db, org)).resolves.toStrictEqual([]);
        const fact = await factOfTheRefund(db, id);
        const other = await booked(db, org, dayIn(-2, 10));
        await refunded(db, org, other, 1000, dayIn(-1, 20));
        const review = await refundReview(db, org);
        const args = releasingRefunds(org, review);
        await expect(
          release(db, org, {
            ...args,
            p_refunds: [
              ...(Array.isArray(args.p_refunds) ? args.p_refunds : []),
              { refund_id: fact, treatment: null },
            ],
          }),
        ).resolves.toMatchObject({ outcome: "stale" });
        await expect(release(db, org, args)).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(bookedFor(db, id)).resolves.toStrictEqual([]);
      }));

    it("doesn't count a refund from before the opening of a gift recorded outside Asym", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const { id } = await givingKit(db).importedGift(org, [5000]);
        await changeOfGift(
          db,
          id,
          "refund_reversal",
          -5000,
          `${dayIn(-14, 20)}T12:00:00Z`,
        );
        await expect(refundReview(db, org)).resolves.toMatchObject({
          in_the_opening: 0,
          refunds: [],
        });
      }));

    it("keeps the opening's net assets out of it", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(db);

        await refunded(db, org, gift, 5000, dayIn(-1, 20));
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          {
            lines: [
              ["contribution_income", org.fund, -5000, PLAIN],
              ["processor_clearing", org.fund, 5000, "not_applicable"],
            ],
          },
        ]);
      }));
  },
);

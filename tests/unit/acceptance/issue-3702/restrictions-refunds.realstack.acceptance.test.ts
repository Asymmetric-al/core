import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  callReleases,
  release,
} from "../issue-1041/accounting-release-harness";
import {
  bookedFor,
  booksWithAnOpening,
  dayIn,
  giftOn,
  refundBooks,
  refundFailed,
  refundGraph,
  refundReview,
  refunded,
  releaseRefunds,
  releasingRefunds,
  stateOf,
  waitsFor,
  withItsDigests,
} from "../issue-1091/refunds-harness";
import {
  FIRST_OPEN,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { posted, spending } from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { RESTRICTED } from "./donor-terms-harness";
import {
  NO_WORDS_TO_A_FUND,
  NO_WORDS_TO_MISSIONARIES,
  commitOf,
  decided,
  graphFrom,
  missionBooks,
} from "./missionary-gifts-harness";
import { BANK, RESTRICTED_NET_ASSETS, carried, kept } from "./openings-harness";
import { released } from "./posted-gifts-harness";
import {
  heldIn,
  releaseOf,
  releasedFrom,
  releasing,
  sendRelease,
  settleAll,
} from "./restrictions-harness";

const ENDS_WITH_ITS_PURPOSE = {
  p_donor_restriction: RESTRICTED.donor_restriction,
  p_support_condition: RESTRICTED.support_condition,
  p_held_as: RESTRICTED.held_as,
  p_ends_by: "purpose",
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what a refund does to the donor restriction of its gift",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const restrictedGift = async () => {
      const org = await refundBooks(db);
      const gift = await giftOn(db, org, dayIn(-1, 5));
      await decided(
        db,
        org,
        org.fund,
        NO_WORDS_TO_A_FUND,
        ENDS_WITH_ITS_PURPOSE,
      );
      await released(db, org, {}, month(-1));

      return { org, gift, wells: { fund: org.fund, key: NO_WORDS_TO_A_FUND } };
    };

    const aWell = async (org: Books, fund = org.fund, cents = 8000) =>
      await posted(db, org, {
        entry_date: month(0),
        entry_kind: "ordinary",
        reason: "A well.",
        reference: null,
        correction: null,
        corrects_entry_id: null,
        lines: spending(
          {
            bank: await accountFor(db, org, "bank"),
            expense: await accountFor(db, org, "expense"),
          },
          fund,
          cents,
        ),
      });

    const storedShortfalls = async (releaseId: string) => {
      await role(db, null);

      const { rows } = await db.query(
        "SELECT review_content::jsonb -> 'shortfalls' AS shortfalls FROM private.accounting_releases WHERE id = $1",
        [releaseId],
      );

      return readRow(rows[0]).shortfalls;
    };

    const pageShortfalls = async (org: Books, releaseId: string) => {
      const { data, error } = await callReleases(
        db,
        org.finance,
        "read_accounting_release",
        {
          p_tenant_id: org.tenant,
          p_legal_entity_id: org.entity,
          p_release_id: releaseId,
        },
      );

      expect(error).toBeNull();

      return readRow(data).shortfalls;
    };

    const twoRestrictionsInOneFund = async () => {
      const { org, program, ada } = await missionBooks(db);
      await confirmCorrections(db, org, FIRST_OPEN);

      const missionaryGift = await giftOn(db, org, dayIn(-1, 5), [
        { amount: 5000, missionary: ada },
      ]);

      const fundGift = await giftOn(db, org, dayIn(-1, 6), [
        { amount: 7000, fund: program },
      ]);

      for (const key of [NO_WORDS_TO_MISSIONARIES, NO_WORDS_TO_A_FUND]) {
        await decided(db, org, program, key, ENDS_WITH_ITS_PURPOSE);
      }

      await released(db, org, {}, month(-1));

      return {
        org,
        program,
        missionaryGift,
        fundGift,
        towardMissionaries: { fund: program, key: NO_WORDS_TO_MISSIONARIES },
        toFund: { fund: program, key: NO_WORDS_TO_A_FUND },
      };
    };

    const keysOf = async (gift: string) => {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT i.source_event AS event, l.restriction_key AS key,
                  COALESCE(l.credit_amount, -l.debit_amount)::int AS cents
             FROM private.accounting_entries AS e
             JOIN private.accounting_posting_intents AS i
               ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
             JOIN private.accounting_entry_lines AS l
               ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
            WHERE i.posted_gift_id = $1
              AND l.donor_restriction = 'with_donor_restrictions'
            ORDER BY e.posted_at, l.ordinal`,
            [gift],
          )
        ).rows,
      ).map(({ event, key, cents }) => [event, key, cents]);
    };

    it("lowers the gift's own restriction by the refund, and fills it again when the refund fails", () =>
      inTx(db, async () => {
        const { org, gift, wells } = await restrictedGift();
        await expect(heldIn(db, org, wells)).resolves.toMatchObject({
          held: 10_000,
        });
        const id = await refunded(db, org, gift, 4000, dayIn(-1, 10));
        await releaseRefunds(db, org);
        await expect(heldIn(db, org, wells)).resolves.toMatchObject({
          held: 6000,
          lowest: 6000,
        });
        await refundFailed(db, org, gift, 4000, dayIn(-1, 15), id);
        await releaseRefunds(db, org);
        await expect(heldIn(db, org, wells)).resolves.toMatchObject({
          held: 10_000,
        });
        await expect(keysOf(gift.gift)).resolves.toStrictEqual([
          ["gift_posted", wells.key, 10_000],
          ["refund", wells.key, -4000],
          ["refund_returned", wells.key, 4000],
        ]);
      }));

    it("books a refund of money that was already released, and shows the shortfall", () =>
      inTx(db, async () => {
        const { org, gift, wells } = await restrictedGift();

        const cost = await aWell(org);
        await releasedFrom(db, org, wells, [{ entry: cost, cents: 8000 }]);
        await refunded(db, org, gift, 4000, dayIn(-1, 10));
        await expect(refundReview(db, org)).resolves.toMatchObject({
          shortfalls: [{ fund_id: org.fund, amount: 2000 }],
        });
        await releaseRefunds(db, org);
        await expect(heldIn(db, org, wells)).resolves.toMatchObject({
          held: -2000,
          lowest: -2000,
          due: [],
        });
      }));

    describe("a release and a refund of the same money at once", () => {
      async function race<First, Second>(
        first: (session: Client) => Promise<First>,
        second: (session: Client) => Promise<Second>,
      ) {
        const s1 = new Client({ connectionString: copy.url });
        const s2 = new Client({ connectionString: copy.url });
        await Promise.all([s1.connect(), s2.connect()]);

        try {
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          const pid = await pidOf(s2);
          const one = await first(s1);
          const waiting = second(s2);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          const two = await waiting;
          await launch(s2, "COMMIT");

          return [one, two];
        } finally {
          await Promise.all([s1.end(), s2.end()]);
        }
      }

      async function bothAsked() {
        await db.query("BEGIN");
        const { org, gift, wells } = await restrictedGift();
        const cost = await aWell(org);
        await refunded(db, org, gift, 4000, dayIn(-1, 10));
        const refund = releasingRefunds(org, await refundReview(db, org));

        const planned = await releasing(
          db,
          org,
          releaseOf(wells, [{ entry: cost, cents: 8000 }]),
        );

        await settleAll(db);
        await db.query("COMMIT");

        return {
          org,
          wells,
          refund: async (session: Client) =>
            await release(session, org, refund),
          spend: async (session: Client) =>
            await sendRelease(session, org, planned),
        };
      }

      it("refuses the release when the refund came first and too little is left", async () => {
        const { org, wells, refund, spend } = await bothAsked();
        await expect(race(refund, spend)).resolves.toMatchObject([
          { outcome: "applied" },
          { outcome: "refused", reason: "restriction_short" },
        ]);
        await expect(
          inTx(db, async () => await heldIn(db, org, wells)),
        ).resolves.toMatchObject({ held: 6000 });
      }, 60_000);

      it("asks for a new look at the refund when the release came first, because it now leaves too little", async () => {
        const { org, wells, refund, spend } = await bothAsked();
        await expect(race(spend, refund)).resolves.toMatchObject([
          { outcome: "applied" },
          { outcome: "stale" },
        ]);
        await expect(
          inTx(db, async () => await refundReview(db, org)),
        ).resolves.toMatchObject({
          shortfalls: [{ fund_id: org.fund, amount: 2000 }],
        });
        await expect(
          inTx(db, async () => await heldIn(db, org, wells)),
        ).resolves.toMatchObject({ held: 2000 });
      }, 60_000);
    });

    it("moves only the restriction of the refunded gift when two share a Fund", () =>
      inTx(db, async () => {
        const { org, program, ada } = await missionBooks(db);
        await confirmCorrections(db, org, FIRST_OPEN);

        await giftOn(db, org, dayIn(-1, 5), [
          { amount: 5000, missionary: ada },
        ]);

        const other = await giftOn(db, org, dayIn(-1, 6), [
          { amount: 7000, fund: program },
        ]);

        for (const key of [NO_WORDS_TO_MISSIONARIES, NO_WORDS_TO_A_FUND]) {
          await decided(db, org, program, key, ENDS_WITH_ITS_PURPOSE);
        }

        await released(db, org, {}, month(-1));
        await refunded(db, org, other, 7000, dayIn(-1, 10));
        await releaseRefunds(db, org);

        const held = await Promise.all(
          [NO_WORDS_TO_MISSIONARIES, NO_WORDS_TO_A_FUND].map(
            async (key) => (await heldIn(db, org, { fund: program, key })).held,
          ),
        );

        expect(held).toStrictEqual([5000, 0]);
      }));

    describe("shortfalls per restriction in a shared Fund", () => {
      it("flags a 40.00 shortfall on one restriction even while another in the same Fund holds 50.00", () =>
        inTx(db, async () => {
          const { org, program, fundGift, towardMissionaries, toFund } =
            await twoRestrictionsInOneFund();

          const cost = await aWell(org, program, 7000);
          await releasedFrom(db, org, toFund, [{ entry: cost, cents: 7000 }]);
          await refunded(db, org, fundGift, 4000, dayIn(-1, 10));

          const review = await refundReview(db, org);
          expect(review.shortfalls).toHaveLength(1);
          expect(review.shortfalls).toMatchObject([
            { fund_id: program, amount: 4000 },
          ]);

          const releaseId = await releaseRefunds(db, org);
          await expect(storedShortfalls(releaseId)).resolves.toStrictEqual([
            { fund_id: program, amount: 4000 },
          ]);

          const read = await pageShortfalls(org, releaseId);
          expect(read).toHaveLength(1);
          expect(read).toMatchObject([{ fund_id: program, amount: 4000 }]);

          await expect(
            heldIn(db, org, towardMissionaries),
          ).resolves.toMatchObject({ held: 5000 });
          await expect(heldIn(db, org, toFund)).resolves.toMatchObject({
            held: -4000,
          });
        }));

      it("sums two restrictions of one Fund that both go below zero in one release into one row", () =>
        inTx(db, async () => {
          const {
            org,
            program,
            missionaryGift,
            fundGift,
            towardMissionaries,
            toFund,
          } = await twoRestrictionsInOneFund();

          const cost = await aWell(org, program, 12_000);
          await releasedFrom(db, org, towardMissionaries, [
            { entry: cost, cents: 5000 },
          ]);
          await releasedFrom(db, org, toFund, [{ entry: cost, cents: 7000 }]);
          await refunded(db, org, missionaryGift, 2500, dayIn(-1, 10));
          await refunded(db, org, fundGift, 4000, dayIn(-1, 11));

          const review = await refundReview(db, org);
          expect(review.shortfalls).toHaveLength(1);
          expect(review.shortfalls).toMatchObject([
            { fund_id: program, amount: 6500 },
          ]);

          const releaseId = await releaseRefunds(db, org);
          await expect(storedShortfalls(releaseId)).resolves.toStrictEqual([
            { fund_id: program, amount: 6500 },
          ]);

          const read = await pageShortfalls(org, releaseId);
          expect(read).toHaveLength(1);
          expect(read).toMatchObject([{ fund_id: program, amount: 6500 }]);

          await expect(
            heldIn(db, org, towardMissionaries),
          ).resolves.toMatchObject({ held: -2500 });
          await expect(heldIn(db, org, toFund)).resolves.toMatchObject({
            held: -4000,
          });
        }));

      it("leaves out a restriction that was already short when a later release does not touch it", () =>
        inTx(db, async () => {
          const {
            org,
            program,
            missionaryGift,
            fundGift,
            towardMissionaries,
            toFund,
          } = await twoRestrictionsInOneFund();

          const firstCost = await aWell(org, program, 7000);
          await releasedFrom(db, org, toFund, [
            { entry: firstCost, cents: 7000 },
          ]);
          await refunded(db, org, fundGift, 4000, dayIn(-1, 10));
          await releaseRefunds(db, org);

          await refunded(db, org, missionaryGift, 2000, dayIn(-1, 12));
          await expect(refundReview(db, org)).resolves.toMatchObject({
            shortfalls: [],
          });
          const secondRelease = await releaseRefunds(db, org);
          await expect(storedShortfalls(secondRelease)).resolves.toStrictEqual(
            [],
          );
          await expect(
            pageShortfalls(org, secondRelease),
          ).resolves.toStrictEqual([]);

          const secondCost = await aWell(org, program, 3000);
          await releasedFrom(db, org, towardMissionaries, [
            { entry: secondCost, cents: 3000 },
          ]);
          await refunded(db, org, missionaryGift, 1500, dayIn(-1, 14));

          const thirdReview = await refundReview(db, org);
          expect(thirdReview.shortfalls).toHaveLength(1);
          expect(thirdReview.shortfalls).toMatchObject([
            { fund_id: program, amount: 1500 },
          ]);

          const thirdRelease = await releaseRefunds(db, org);
          await expect(storedShortfalls(thirdRelease)).resolves.toStrictEqual([
            { fund_id: program, amount: 1500 },
          ]);
          await expect(
            pageShortfalls(org, thirdRelease),
          ).resolves.toMatchObject([{ fund_id: program, amount: 1500 }]);

          await expect(
            heldIn(db, org, towardMissionaries),
          ).resolves.toMatchObject({ held: -1500 });
          await expect(heldIn(db, org, toFund)).resolves.toMatchObject({
            held: -4000,
          });
        }));

      it("clears the shortfall when a later release returns the refund, and nets a refund with its return in one release", () =>
        inTx(db, async () => {
          const { org, program, fundGift, towardMissionaries, toFund } =
            await twoRestrictionsInOneFund();

          const cost = await aWell(org, program, 7000);
          await releasedFrom(db, org, toFund, [{ entry: cost, cents: 7000 }]);

          const firstId = await refunded(
            db,
            org,
            fundGift,
            4000,
            dayIn(-1, 10),
          );

          const outRelease = await releaseRefunds(db, org);
          await expect(storedShortfalls(outRelease)).resolves.toStrictEqual([
            { fund_id: program, amount: 4000 },
          ]);

          await refundFailed(db, org, fundGift, 4000, dayIn(-1, 15), firstId);
          await expect(refundReview(db, org)).resolves.toMatchObject({
            shortfalls: [],
          });
          const returnRelease = await releaseRefunds(db, org);
          await expect(storedShortfalls(returnRelease)).resolves.toStrictEqual(
            [],
          );
          await expect(
            pageShortfalls(org, returnRelease),
          ).resolves.toStrictEqual([]);
          await expect(
            heldIn(db, org, towardMissionaries),
          ).resolves.toMatchObject({ held: 5000 });
          await expect(heldIn(db, org, toFund)).resolves.toMatchObject({
            held: 0,
          });

          const topUp = await giftOn(db, org, dayIn(-1, 16), [
            { amount: 2000, fund: program },
          ]);

          await released(db, org, {}, month(-1));
          const secondId = await refunded(db, org, topUp, 2000, dayIn(-1, 17));
          await releaseRefunds(db, org);
          await expect(heldIn(db, org, toFund)).resolves.toMatchObject({
            held: 0,
          });

          await refundFailed(db, org, topUp, 2000, dayIn(-1, 18), secondId);
          await refunded(db, org, fundGift, 2000, dayIn(-1, 19));
          await expect(refundReview(db, org)).resolves.toMatchObject({
            shortfalls: [],
          });
          const sameRelease = await releaseRefunds(db, org);
          await expect(storedShortfalls(sameRelease)).resolves.toStrictEqual(
            [],
          );
          await expect(heldIn(db, org, toFund)).resolves.toMatchObject({
            held: 0,
          });
        }));

      it("reports no shortfall when one release makes an already-short restriction less short", () =>
        inTx(db, async () => {
          const { org, program, fundGift, toFund } =
            await twoRestrictionsInOneFund();

          const cost = await aWell(org, program, 7000);
          await releasedFrom(db, org, toFund, [{ entry: cost, cents: 7000 }]);

          const firstId = await refunded(
            db,
            org,
            fundGift,
            4000,
            dayIn(-1, 10),
          );

          const outRelease = await releaseRefunds(db, org);
          await expect(storedShortfalls(outRelease)).resolves.toStrictEqual([
            { fund_id: program, amount: 4000 },
          ]);
          await expect(heldIn(db, org, toFund)).resolves.toMatchObject({
            held: -4000,
          });

          await refundFailed(db, org, fundGift, 4000, dayIn(-1, 15), firstId);
          await refunded(db, org, fundGift, 1000, dayIn(-1, 16));
          await expect(refundReview(db, org)).resolves.toMatchObject({
            shortfalls: [],
          });

          const recovery = await releaseRefunds(db, org);
          await expect(storedShortfalls(recovery)).resolves.toStrictEqual([]);
          await expect(pageShortfalls(org, recovery)).resolves.toStrictEqual(
            [],
          );
          await expect(heldIn(db, org, toFund)).resolves.toMatchObject({
            held: -1000,
          });
        }));

      it("counts only posted entries from the current preparation", () =>
        inTx(db, async () => {
          const { org, program, toFund } = await twoRestrictionsInOneFund();

          await role(db, null);

          const { rows: preps } = await db.query(
            `SELECT DISTINCT native_preparation::int AS prep
               FROM private.accounting_entries
              WHERE tenant_id = $1 AND legal_entity_id = $2
              ORDER BY prep`,
            [org.tenant, org.entity],
          );

          expect(readRows(preps)).toStrictEqual([{ prep: 1 }]);

          const changes = JSON.stringify([
            { fund_id: program, restriction_key: toFund.key, net: -4000 },
          ]);

          const shortfallsFor = async (preparation: number) => {
            const { rows } = await db.query(
              `SELECT private.accounting_restriction_shortfalls(
                        $1::uuid, $2::uuid, $3::bigint, $4::jsonb, FALSE
                      ) AS shortfalls`,
              [org.tenant, org.entity, preparation, changes],
            );

            return readRow(rows[0]).shortfalls;
          };

          await expect(shortfallsFor(1)).resolves.toStrictEqual([]);
          await expect(shortfallsFor(2)).resolves.toStrictEqual([
            { fund_id: program, amount: 4000 },
          ]);
        }));

      it("refuses a stored release whose recorded shortfall was altered at commit", () =>
        inTx(db, async () => {
          const { org, program, fundGift, toFund } =
            await twoRestrictionsInOneFund();

          const cost = await aWell(org, program, 7000);
          await releasedFrom(db, org, toFund, [{ entry: cost, cents: 7000 }]);
          await refunded(db, org, fundGift, 4000, dayIn(-1, 10));

          const graph = await refundGraph(db, org);
          const [planned] = graph["private.accounting_releases"];
          const text = readText(planned?.review_content);
          expect(text).toContain(
            `"shortfalls": [{"amount": 4000, "fund_id": "${program}"}]`,
          );

          const cleared = graphFrom(
            JSON.stringify(graph).replaceAll(
              String.raw`\"shortfalls\": [{\"amount\": 4000, \"fund_id\": \"${program}\"}]`,
              String.raw`\"shortfalls\": []`,
            ),
          );

          await db.query("SAVEPOINT cleared");
          await expect(commitOf(db, withItsDigests(cleared))).resolves.toBe(
            "accounting_release_incomplete",
          );
          await db.query("ROLLBACK TO SAVEPOINT cleared");

          const lower = graphFrom(
            JSON.stringify(graph).replaceAll(
              String.raw`\"shortfalls\": [{\"amount\": 4000, \"fund_id\": \"${program}\"}]`,
              String.raw`\"shortfalls\": [{\"amount\": 3999, \"fund_id\": \"${program}\"}]`,
            ),
          );

          await db.query("SAVEPOINT lower");
          await expect(commitOf(db, withItsDigests(lower))).resolves.toBe(
            "accounting_release_incomplete",
          );
          await db.query("ROLLBACK TO SAVEPOINT lower");
        }));
    });

    it("lets a refund wait when its gift is in the opening under a restriction nobody named, and books the others", () =>
      inTx(db, async () => {
        const inOneRestriction = async (org: Books) => [
          carried(BANK, org.fund, 10_000),
          carried(RESTRICTED_NET_ASSETS, org.fund, -10_000, {
            purpose: "Wells in the northern region",
            perpetual: false,
            file_id: await kept(db, org),
          }),
        ];

        const { org, gift: before } = await booksWithAnOpening(
          db,
          inOneRestriction,
        );

        const after = await giftOn(db, org, dayIn(-1, 5), [{ amount: 6000 }]);

        await decided(
          db,
          org,
          org.fund,
          NO_WORDS_TO_A_FUND,
          ENDS_WITH_ITS_PURPOSE,
        );
        await released(db, org, {}, month(-1));
        await refunded(db, org, before, 5000, dayIn(-1, 10));
        await refunded(db, org, before, 1000, dayIn(-1, 11));
        await refunded(db, org, after, 2000, dayIn(-1, 12));

        const states = await stateOf(db, org);
        const waits = states.filter(([, state]) => state === "waits");
        const goesIn = states.filter(([, state]) => state === "in");
        expect(states).toHaveLength(3);
        expect(waits).toStrictEqual([
          ...waitsFor("opening_restriction_unknown"),
          ...waitsFor("opening_restriction_unknown"),
        ]);
        expect(goesIn).toStrictEqual([["refund", "in", null, dayIn(-1, 12)]]);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, before.gift)).resolves.toStrictEqual([]);
        await expect(keysOf(after.gift)).resolves.toStrictEqual([
          ["gift_posted", NO_WORDS_TO_A_FUND, 6000],
          ["refund", NO_WORDS_TO_A_FUND, -2000],
        ]);
        await expect(
          heldIn(db, org, { fund: org.fund, key: "opening:2" }),
        ).resolves.toMatchObject({ held: 10_000 });
      }));
  },
);

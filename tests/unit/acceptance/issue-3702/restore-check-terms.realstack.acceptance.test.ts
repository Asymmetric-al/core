import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type { Books } from "../issue-1041/accounting-effects-harness";
import { giftIn, listOf } from "../issue-1041/accounting-release-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  dayIn,
  giftOn,
  refunded,
  releaseRefunds,
  stateOf,
  waitsFor,
} from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { disputeTold } from "./dispute-books-harness";
import {
  AFTER,
  BEFORE,
  GIVEN_ON,
  booksOpenedWith,
  disputeId,
  holding,
} from "./disputes-at-the-opening-harness";
import { PLAIN, RESTRICTED, termsKit } from "./donor-terms-harness";
import {
  NO_WORDS_TO_A_FUND,
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  decided,
  missionBooks,
} from "./missionary-gifts-harness";
import {
  FOR_A_PURPOSE,
  GIFTS_MIGRATION,
  answered,
  lineKey,
  onlyLine,
  placed,
  placedBooks,
} from "./placed-gifts-harness";
import type { Choices } from "./placed-gifts-harness";
import { linesFor, released, sqlOf } from "./posted-gifts-harness";
import {
  behindTheGuards,
  checkAll,
  entryFor,
  faultsIn,
  holdBooks,
} from "./restore-check-harness";
import {
  AGENT,
  ANSWERS,
  CONDITIONAL,
  OPENINGS,
  TERMS,
  TERMS_FAULT,
  changedDecision,
  decisionsOf,
  faultsOf,
  lostDecision,
  onlyDecision,
  placedBefore,
  unproven,
} from "./restore-check-terms-harness";
import type { Opening } from "./restore-check-terms-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const AUDIT = "public.audit_logs";

const DECIDED = "accounting_donor_terms_decided";

const COPIES = 10_000;

const COPIED = `
  WITH copied AS (
    SELECT gen_random_uuid() AS command_id, n + 1 AS version, n AS replaces_version
      FROM generate_series(1, $2::int) AS n
  ), decided AS (
    INSERT INTO ${TERMS}
    SELECT made.*
      FROM ${TERMS} AS d
     CROSS JOIN copied AS c
     CROSS JOIN LATERAL jsonb_populate_record(d, to_jsonb(c)) AS made
     WHERE d.command_id = $1
  )
  INSERT INTO ${AUDIT}
  SELECT made.*
    FROM ${AUDIT} AS a
   CROSS JOIN copied AS c
   CROSS JOIN LATERAL jsonb_populate_record(a, jsonb_build_object(
           'id', gen_random_uuid(), 'details', a.details || to_jsonb(c))) AS made
   WHERE a.action = '${DECIDED}' AND a.details ->> 'command_id' = $1::text`;

const DAY = dayIn(-1, 12);

const UNTIL_A_DAY = {
  ...RESTRICTED,
  ends_by: "purpose_and_date",
  ends_on: "2031-06-30",
};

describe.skipIf(!ADMIN_URL)(
  "the restore check of what finance decided about the donor’s terms",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const kit = termsKit(db);

    const wordsChanged = async (fund: string, words: string | null) => {
      await kit.rows("UPDATE public.funds SET public_note = $2 WHERE id = $1", [
        fund,
        words,
      ]);
    };

    const readFrom = async (id: string, line: string) => {
      await changedDecision(db, id, `read_from_line_id = '${line}'`);
    };

    const decidedByWords = async () => {
      const { org } = await placedBooks(db);
      const fund = await kit.fund(org);
      const { key } = await kit.shownTerms(org, fund);

      const line = await onlyLine(
        db,
        await kit.gift(org, [{ fund, amount: 3200 }]),
      );

      await wordsChanged(fund, "Schools in the south");

      const other = await onlyLine(
        db,
        await kit.gift(org, [{ fund, amount: 4100 }]),
      );

      await decided(db, org, fund, key);

      return { org, fund, key, line, other };
    };

    const towardAWorker = async (org: Books, fund: string) => {
      const gift = await kit.gift(org, [{ fund, amount: 4100 }]);
      await kit.changeLines(
        gift,
        `jsonb_set(purpose_snapshot, '{identity,fund_kind}', '"missionary"')`,
      );

      return gift;
    };

    const recordOf = (id: string, sql: string) =>
      behindTheGuards(
        db,
        [AUDIT],
        `${sql} WHERE action = '${DECIDED}' AND details ->> 'command_id' = $1`,
        [id],
      );

    const lostRecord = (id: string) => recordOf(id, `DELETE FROM ${AUDIT}`);

    const decidedOnce = async (choices: Choices = PLAIN) => {
      const { org, relief } = await placedBooks(db);

      const { gift, stage } = await placed(
        db,
        org,
        DAY,
        [{ amount: 10_000 }],
        [{ amount: 10_000, fund: relief }],
      );

      const key = lineKey(await onlyLine(db, gift));
      await answered(db, org, relief, [key], choices);

      return { org, relief, gift, stage, key };
    };

    const refundedAfter = async (
      opening: Opening,
      options?: { toMissionary: boolean },
    ) => {
      const books = await placedBefore(db, opening, options);
      const { org, stage } = books;
      await refunded(db, org, { stage }, 4000, dayIn(-1, 20));

      return books;
    };

    describe("a refund of a gift from before the opening", () => {
      const WAITING = [
        ["nothing owed", "held for others", AGENT, "nothing_left"],
        [
          "nothing owed",
          "restricted",
          RESTRICTED,
          "opening_restriction_unknown",
        ],
        ["a part under a condition", "held for others", AGENT, "nothing_left"],
        [
          "a part under a condition",
          "restricted",
          RESTRICTED,
          "opening_restriction_unknown",
        ],
      ] as const;

      const BOOKED = OPENINGS.flatMap((opening) =>
        ANSWERS.map(([answer, choices]) => [opening, answer, choices] as const),
      ).filter(
        ([opening, answer]) =>
          !WAITING.some(([had, said]) => had === opening && said === answer),
      );

      it("is tried with every opening and every answer", () => {
        expect(BOOKED).toHaveLength(12);
      });

      it.each(BOOKED)(
        "finds nothing wrong when the opening has %s and finance says %s",
        (opening, _answer, choices) =>
          inTx(db, async () => {
            const { org, gift, fund, key } = await refundedAfter(opening);
            await answered(db, org, fund, [key], choices);
            await releaseRefunds(db, org);
            await expect(entryFor(db, gift, "refund")).resolves.toBeTruthy();
            await expect(faultsIn(db, org, 2)).resolves.toStrictEqual([]);
          }),
      );

      it.each(WAITING)(
        "finds nothing wrong while the refund waits, when the opening has %s and finance says %s",
        (opening, _answer, choices, reason) =>
          inTx(db, async () => {
            const { org, fund, key } = await refundedAfter(opening);
            await answered(db, org, fund, [key], choices);
            await expect(stateOf(db, org)).resolves.toStrictEqual(
              waitsFor(reason),
            );
            await expect(faultsIn(db, org, 2)).resolves.toStrictEqual([]);
          }),
      );

      it.each([
        [
          "own money held for others",
          "nothing owed",
          PLAIN,
          "held_as = 'agent'",
          true,
        ],
        [
          "own money restricted",
          "nothing owed",
          PLAIN,
          "donor_restriction = 'with_donor_restrictions'",
          true,
        ],
        [
          "money held for others the organization’s own",
          "held for others",
          AGENT,
          "held_as = 'own'",
          false,
        ],
        [
          "money under a condition free",
          "held under a condition",
          CONDITIONAL,
          "support_condition = 'unconditional'",
          false,
        ],
      ] as const)(
        "finds a saved decision that calls %s",
        (_what, opening, choices, change, inTheEntry) =>
          inTx(db, async () => {
            const { org, gift, fund, key } = await refundedAfter(opening);
            await answered(db, org, fund, [key], choices);
            await releaseRefunds(db, org);
            const decision = await onlyDecision(db, org);
            const entry = await entryFor(db, gift, "refund");
            await changedDecision(db, decision.id, change);
            await expect(faultsOf(db, org, 2)).resolves.toStrictEqual({
              entries: inTheEntry ? [[TERMS_FAULT, entry]] : [],
              decisions: [unproven(decision)],
            });
          }),
      );

      it("finds a saved decision about a gift to a missionary that names another Fund", () =>
        inTx(db, async () => {
          const { org, gift, fund, key } = await refundedAfter("nothing owed", {
            toMissionary: true,
          });

          await answered(db, org, fund, [key]);
          await releaseRefunds(db, org);
          await expect(faultsIn(db, org, 2)).resolves.toStrictEqual([]);
          const { id } = await onlyDecision(db, org);
          const other = await addFund(db, org, "Another program");
          await changedDecision(db, id, `fund_id = '${other}'`);
          const entries = [[TERMS_FAULT, await entryFor(db, gift, "refund")]];

          await expect(faultsOf(db, org, 2)).resolves.toStrictEqual({
            entries,
            decisions: [unproven({ fund: other, id })],
          });
          await lostRecord(id);
          await expect(faultsOf(db, org, 2)).resolves.toStrictEqual({
            entries,
            decisions: [],
          });
        }));

      it("finds nothing wrong when the missionary has another program since", () =>
        inTx(db, async () => {
          const { org, fund, key, ada, stage } = await refundedAfter(
            "nothing owed",
            { toMissionary: true },
          );

          await answered(db, org, fund, [key]);
          await releaseRefunds(db, org);
          const other = await addFund(db, org, "Another program");
          await assigned(db, org, { [ada]: other });
          await refunded(db, org, { stage }, 2000, dayIn(-1, 22));
          await answered(db, org, other, [key]);
          await releaseRefunds(db, org);
          await expect(decisionsOf(db, org)).resolves.toHaveLength(2);
          await expect(faultsIn(db, org, 2)).resolves.toStrictEqual([]);
        }));

      it("finds nothing wrong when a dispute is lost in the Fund that a missionary had when the books began", () =>
        inTx(db, async () => {
          const id = disputeId();

          const { org, ada, gift, before } = await booksOpenedWith(
            db,
            async (books) => {
              const missionary = await addMissionary(db, books, "Ada Field");
              const chosen = await addFund(db, books, "Field work");
              await assigned(db, books, { [missionary]: chosen });

              const posted = await giftOn(db, books, GIVEN_ON, [
                { amount: 10_000, missionary },
              ]);

              await disputeTold(db, books, posted, {
                status: "needs_response",
                cents: 10_000,
                on: BEFORE,
                id,
              });

              return {
                ada: missionary,
                gift: posted,
                before: chosen,
                lines: holding(
                  chosen,
                  { gift_id: posted.gift },
                  { owed: 10_000 },
                ),
              };
            },
            { mapped: true },
          );

          const program = await addFund(db, org, "Another program");
          await assigned(db, org, { [ada]: program });
          await disputeTold(db, org, gift, {
            status: "lost",
            cents: 10_000,
            on: AFTER,
            id,
          });
          await decided(db, org, program, NO_WORDS_TO_MISSIONARIES);
          await releaseRefunds(db, org);
          await expect(linesFor(db, gift.gift)).resolves.toContainEqual([
            "contribution_income",
            before,
            "debit",
            10_000,
            "without_donor_restrictions",
          ]);
          await expect(faultsIn(db, org, 2)).resolves.toStrictEqual([]);
        }));
    });

    describe("a saved decision beside its audit record", () => {
      it.each([
        ["restriction", PLAIN, "donor_restriction = 'with_donor_restrictions'"],
        ["condition", PLAIN, "support_condition = 'conditional'"],
        ["holder", PLAIN, "held_as = 'agent'"],
        ["end", UNTIL_A_DAY, "ends_by = 'date'"],
        ["last day", UNTIL_A_DAY, "ends_on = '2032-06-30'"],
        ["missing end", RESTRICTED, "ends_by = 'purpose'"],
        ["version", PLAIN, "version = 2, replaces_version = 1"],
        ["words", PLAIN, "terms_key = 'no_words_saved'"],
        ["organization", PLAIN, "legal_entity_id = gen_random_uuid()"],
        ["person", PLAIN, "decided_by = gen_random_uuid()"],
        ["role", PLAIN, "decided_by_assignment_id = gen_random_uuid()"],
      ] as const)(
        "is found when it has another %s, before anything is booked by it",
        (_what, choices, change) =>
          inTx(db, async () => {
            const { org } = await decidedOnce(choices);
            await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
            const decision = await onlyDecision(db, org);
            await changedDecision(db, decision.id, change);
            await expect(faultsIn(db, org)).resolves.toStrictEqual([
              unproven(decision),
            ]);
          }),
      );

      it("compares every version with its own record", () =>
        inTx(db, async () => {
          const { org, relief, key } = await decidedOnce(FOR_A_PURPOSE);
          await released(db, org);
          await answered(db, org, relief, { keys: [key], version: 1 }, PLAIN);
          await answered(db, org, relief, { keys: [key], version: 2 }, AGENT);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);

          for (const decision of await decisionsOf(db, org)) {
            await db.query("SAVEPOINT whole");
            await changedDecision(
              db,
              decision.id,
              "support_condition = 'conditional'",
            );
            await expect(faultsOf(db, org)).resolves.toMatchObject({
              decisions: [unproven(decision)],
            });
            await db.query("ROLLBACK TO SAVEPOINT whole");
          }
        }));

      it("is no fault without a record, and none for what an older record doesn’t say", () =>
        inTx(db, async () => {
          const { org } = await decidedOnce(UNTIL_A_DAY);
          const decision = await onlyDecision(db, org);
          await recordOf(
            decision.id,
            `UPDATE ${AUDIT} SET user_id = NULL, details = details - '{ends_by,ends_on,assignment_id}'::text[]`,
          );
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await db.query("SAVEPOINT older");
          await changedDecision(
            db,
            decision.id,
            "support_condition = 'conditional'",
          );
          await expect(faultsIn(db, org)).resolves.toStrictEqual([
            unproven(decision),
          ]);
          await lostRecord(decision.id);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await db.query("ROLLBACK TO SAVEPOINT older");
        }));

      it("is no fault when both are back from an earlier day, also after finance decided again", () =>
        inTx(db, async () => {
          const { org, relief, key } = await decidedOnce(FOR_A_PURPOSE);
          const first = await onlyDecision(db, org);
          await released(db, org);
          await answered(db, org, relief, { keys: [key], version: 1 }, PLAIN);

          const second = (await decisionsOf(db, org)).find(
            ({ id }) => id !== first.id,
          );

          expect(first).not.toStrictEqual(second);
          const id = second?.id ?? "";
          await lostDecision(db, id);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await db.query("SAVEPOINT record_kept");
          await answered(db, org, relief, { keys: [key], version: 1 }, AGENT);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await db.query("ROLLBACK TO SAVEPOINT record_kept");
          await lostRecord(id);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await answered(db, org, relief, { keys: [key], version: 1 }, AGENT);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        }));

      it("says nothing of another organization’s decisions", () =>
        inTx(db, async () => {
          const { org } = await decidedOnce();
          const other = await decidedOnce();
          const { id } = await onlyDecision(db, other.org);
          await changedDecision(db, id, "support_condition = 'conditional'");
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        }));

      it("is compared within seconds for 10,000 decisions, also with statistics from a day with few", () =>
        inTx(db, async () => {
          const { org } = await decidedByWords();
          const decision = await onlyDecision(db, org);
          await db.query(`ANALYZE ${TERMS}`);
          await db.query(`ANALYZE ${AUDIT}`);
          await behindTheGuards(db, [TERMS, AUDIT], COPIED, [
            decision.id,
            COPIES,
          ]);
          await changedDecision(
            db,
            decision.id,
            "support_condition = 'conditional'",
          );
          await db.query("SET LOCAL statement_timeout = '15s'");
          await expect(faultsIn(db, org)).resolves.toStrictEqual([
            unproven(decision),
          ]);
        }));

      it("is named by its Fund and its own ID alone", () =>
        inTx(db, async () => {
          const { org } = await decidedOnce();
          await released(db, org);
          const decision = await onlyDecision(db, org);
          await changedDecision(
            db,
            decision.id,
            "support_condition = 'conditional'",
          );
          await holdBooks(db, org);
          const { findings, can_pass: canPass } = await checkAll(db, org);
          expect(canPass).toBe(false);
          expect(
            listOf(findings).filter(
              ({ entry_id: entry }) => entry === undefined,
            ),
          ).toStrictEqual([{ ...unproven(decision), can_settle: false }]);
        }));
    });

    describe("a decision beside the words that it was read from", () => {
      it("is found when it points to a gift with other words, also without an audit record", () =>
        inTx(db, async () => {
          const { org, other } = await decidedByWords();
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          const decision = await onlyDecision(db, org);
          await readFrom(decision.id, other);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([
            unproven(decision),
          ]);
          await lostRecord(decision.id);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([
            unproven(decision),
          ]);
          await holdBooks(db, org);
          await expect(checkAll(db, org)).resolves.toMatchObject({
            can_pass: false,
          });
        }));

      it("is found when it points to a gift that staff placed, or to none", () =>
        inTx(db, async () => {
          const { org, fund } = await decidedByWords();
          const decision = await onlyDecision(db, org);

          const { gift } = await placed(
            db,
            org,
            DAY,
            [{ amount: 10_000 }],
            [{ amount: 10_000, fund }],
          );

          for (const line of [await onlyLine(db, gift), randomUUID()]) {
            await readFrom(decision.id, line);
            await expect(faultsIn(db, org)).resolves.toStrictEqual([
              unproven(decision),
            ]);
          }
        }));

      it("is no fault when another gift has the same words, or the words were taken off its line", () =>
        inTx(db, async () => {
          const { org, fund, key, line } = await decidedByWords();
          const { id } = await onlyDecision(db, org);
          await wordsChanged(fund, "Wells in the north");
          const again = await kit.gift(org, [{ fund, amount: 5300 }]);
          await expect(kit.shownTerms(org, fund)).resolves.toStrictEqual({
            fund,
            key,
          });
          await readFrom(id, await onlyLine(db, again));
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await kit.changeLines(
            again,
            "jsonb_set(purpose_snapshot, '{donor_terms,text}', 'null')",
          );
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await readFrom(id, line);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        }));

      it("is no fault when no words were saved, whatever gift it points to", () =>
        inTx(db, async () => {
          const { org, other } = await decidedByWords();
          await giftIn(db, org, -1);
          await decided(db, org, org.fund, NO_WORDS_TO_A_FUND);

          const plain = (await decisionsOf(db, org)).find(
            ({ fund }) => fund === org.fund,
          );

          await readFrom(plain?.id ?? "", other);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        }));

      it("is compared with the words of a gift toward a missionary as well", () =>
        inTx(db, async () => {
          const { org, program, ada } = await missionBooks(db);
          const fund = await kit.fund(org);
          const { key } = await kit.shownTerms(org, fund);
          await towardAWorker(org, fund);
          await wordsChanged(fund, "Schools in the south");
          const other = await towardAWorker(org, fund);
          await kit.giveToWorker(fund, ada);
          await decided(db, org, program, `missionary:${key}`);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          const decision = await onlyDecision(db, org);
          await readFrom(decision.id, await onlyLine(db, other));
          await expect(faultsIn(db, org)).resolves.toStrictEqual([
            unproven(decision),
          ]);
        }));

      it("is found in the books of its own entity alone", () =>
        inTx(db, async () => {
          const { org, other } = await decidedByWords();
          const { id } = await onlyDecision(db, org);
          await readFrom(id, other);

          const { rows } = await db.query(
            `SELECT count(*)::int AS found
               FROM private.accounting_decisions_unproven($1, gen_random_uuid())`,
            [org.tenant],
          );

          expect(rows).toStrictEqual([{ found: 0 }]);
        }));

      it("is no fault when finance decided before this check was there", () =>
        inTx(db, async () => {
          await db.query(sqlOf(`rollback_${GIFTS_MIGRATION}`));
          const { org, program, ada } = await missionBooks(db);
          const fund = await kit.fund(org);
          const theirs = await kit.fund(org, { note: "Schools in the south" });
          const { key } = await kit.shownTerms(org, fund);
          const { key: worker } = await kit.shownTerms(org, theirs);
          await kit.gift(org, [{ fund, amount: 3200 }]);
          await towardAWorker(org, theirs);
          await giftIn(db, org, -1);
          await kit.giveToWorker(theirs, ada);
          await decided(db, org, fund, key);
          await decided(db, org, program, `missionary:${worker}`);
          await decided(db, org, org.fund, NO_WORDS_TO_A_FUND);
          await role(db, null);
          await db.query("SET CONSTRAINTS ALL IMMEDIATE");
          await db.query(sqlOf(GIFTS_MIGRATION));
          await db.query("SET CONSTRAINTS ALL DEFERRED");
          await expect(decisionsOf(db, org)).resolves.toHaveLength(3);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        }));
    });

    describe("a decision that changes after a gift is booked", () => {
      it("is no fault, also for a refund that comes later", () =>
        inTx(db, async () => {
          const { org, relief, gift, stage, key } =
            await decidedOnce(FOR_A_PURPOSE);

          const first = await onlyDecision(db, org);
          await released(db, org);
          await answered(db, org, relief, { keys: [key], version: 1 }, PLAIN);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await refunded(db, org, { stage }, 4000, dayIn(-1, 20));
          await releaseRefunds(db, org);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await lostDecision(db, first.id);
          await expect(faultsOf(db, org)).resolves.toStrictEqual({
            entries: [[TERMS_FAULT, await entryFor(db, gift)]],
            decisions: [],
          });
        }));
    });
  },
);

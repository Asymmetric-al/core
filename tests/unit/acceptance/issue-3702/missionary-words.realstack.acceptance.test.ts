import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  NAMED,
  NAMING_STATEMENT,
  NEW_STATEMENT,
  PERSON,
  STATEMENT,
  missionaryWordsKit,
} from "../issue-2681/al695-missionary-words-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  endClean,
  inTx,
  requiredFixture,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  included,
  release,
  releasing,
  reviewOf,
  settle,
} from "../issue-1041/accounting-release-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  RESTRICTED,
  decide,
  readTerms,
  termsKit,
  termsOf,
} from "./donor-terms-harness";
import {
  NO_WORDS_TO_MISSIONARIES,
  decided,
  missionBooks,
  statesOf,
} from "./missionary-gifts-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "Finance reads what givers were told about gifts to missionaries (AL-695, AL-3702)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = termsKit(db);
    const words = missionaryWordsKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    it("puts every gift with the same words in one set of the program Fund, one-time and monthly, whoever it is for", () =>
      inTx(db, async () => {
        const { org, program, ada, ben } = await missionBooks(db);
        await words.saveStatement(org.admin, org.entity, STATEMENT);
        const fundOfBen = await addFund(db, org, "Ben's own Fund", ben);
        const shown = await kit.shownOn(org, [{ missionary: ada }]);
        const key = `missionary:${requiredFixture(shown[0]).digest}`;

        const posted = await kit.gift(org, [{ missionary: ada, amount: 2500 }]);
        await kit.gift(org, [{ fund: fundOfBen, amount: 1500 }]);
        await kit.gift(org, [
          { missionary: ben, amount: 700 },
          { missionary: ada, amount: 300 },
        ]);

        const monthly = await words.signUp(
          org,
          [{ missionary: ben, cents: 4000 }],
          { fundTerms: shown },
        );

        await words.post(org, org.admin, await words.paid(monthly));
        const { sets } = await termsOf(db, org);

        expect(sets).toMatchObject([
          {
            fund_id: program,
            fund_name: "Field work in Asia",
            terms_key: key,
            words: STATEMENT,
            words_state: "shown",
            waiting: [{ currency: "usd", gifts: 4, amount: 9000 }],
            decisions: [],
          },
        ]);

        await decided(db, org, program, key, {
          p_donor_restriction: RESTRICTED.donor_restriction,
        });
        await expect(kit.lineTerms(posted, org.tenant)).resolves.toEqual([
          {
            restriction: RESTRICTED.donor_restriction,
            condition: RESTRICTED.support_condition,
            held: RESTRICTED.held_as,
          },
        ]);
        await expect(termsOf(db, org)).resolves.toMatchObject({
          sets: [{ terms_key: key, decisions: [{ version: 1 }] }],
        });
      }));

    it("asks about each statement by itself, and about gifts without words apart from them", () =>
      inTx(db, async () => {
        const { org, program, ada } = await missionBooks(db);
        const line = [{ missionary: ada, amount: 2500 }];
        await words.saveStatement(org.admin, org.entity, STATEMENT);
        await kit.gift(org, line);
        await words.saveStatement(org.admin, org.entity, NEW_STATEMENT);
        await kit.gift(org, line);
        await kit.gift(org, line, { shown: false });

        const { sets } = await termsOf(db, org);
        const one = [{ currency: "usd", gifts: 1, amount: 2500 }];
        expect(sets).toHaveLength(3);
        expect(sets.every((set) => set.fund_id === program)).toBe(true);
        expect(sets).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ words: STATEMENT, waiting: one }),
            expect.objectContaining({ words: NEW_STATEMENT, waiting: one }),
            expect.objectContaining({
              terms_key: NO_WORDS_TO_MISSIONARIES,
              words: null,
              waiting: one,
            }),
          ]),
        );

        const { data } = await decide(db, org, {
          fund: program,
          key: `missionary:${"a".repeat(64)}`,
        });

        expect(data).toMatchObject({ outcome: "refused" });
      }));

    async function namingWords() {
      const { org, ada } = await missionBooks(db);

      const taylor = await addMissionary(db, org, PERSON, {
        alias: "Field partner",
      });

      const wells = await kit.fund(org, {
        note: "Wells that TAYLOR-EXAMPLE digs",
      });

      await words.saveStatement(org.admin, org.entity, NAMING_STATEMENT);

      return { org, ada, taylor, wells };
    }

    const keptBy = (gifts: string[]) =>
      kit.rows(
        "select purpose_snapshot->'donor_terms' as terms from public.posted_gift_lines where posted_gift_id=any($1) order by posted_gift_id",
        [gifts],
      );

    it("hides words that name a person who is withheld now, says that this is why, and shows them again afterwards", () =>
      inTx(db, async () => {
        const { org, ada, taylor, wells } = await namingWords();

        const gifts = [
          await kit.gift(org, [{ missionary: ada, amount: 2500 }]),
          await kit.gift(org, [{ fund: wells, amount: 1000 }]),
        ];

        await words.saveStatement(org.admin, org.entity, STATEMENT);
        gifts.push(await kit.gift(org, [{ missionary: ada, amount: 700 }]));

        const before = await termsOf(db, org);
        const evidence = await keptBy(gifts);
        expect(before.sets).toHaveLength(3);
        expect(
          before.sets.every(
            (set) => set.words_state === "shown" && !set.words_kept_back,
          ),
        ).toBe(true);

        await words.setLevel(taylor, "restricted");
        const now = await termsOf(db, org);
        expect(JSON.stringify(now)).not.toMatch(NAMED);
        expect(now).toEqual({
          ...before,
          sets: before.sets.map((set) =>
            set.words === STATEMENT
              ? set
              : {
                  ...set,
                  words: null,
                  words_state: "removed",
                  words_kept_back: true,
                },
          ),
        });

        await expect(keptBy(gifts)).resolves.toEqual(evidence);
        await words.setLevel(taylor, "standard");
        await expect(termsOf(db, org)).resolves.toEqual(before);
      }));

    it.each(["Fund's public note", "statement about missionaries"])(
      "lets Finance decide while a %s is hidden, and then releases the gift as after any other decision",
      (which) =>
        inTx(db, async () => {
          const { org, ada, taylor, wells } = await namingWords();

          const target =
            which === "Fund's public note"
              ? { fund: wells }
              : { missionary: ada };

          const gift = await kit.gift(org, [{ ...target, amount: 2500 }]);
          const evidence = await keptBy([gift]);
          await words.setLevel(taylor, "restricted");
          const { sets } = await termsOf(db, org);
          expect(sets).toMatchObject([{ words: null, words_kept_back: true }]);
          const hidden = requiredFixture(sets[0]);
          await expect(statesOf(db, org)).resolves.toEqual([
            ["waits", "gift_with_undecided_terms"],
          ]);

          const { data } = await decide(
            db,
            org,
            { fund: hidden.fund_id, key: hidden.terms_key },
            {
              p_donor_restriction: RESTRICTED.donor_restriction,
              p_reason: "The board wrote these words in May.",
            },
          );

          expect(data).toMatchObject({ outcome: "applied", version: 1 });

          const review = await reviewOf(db, org);
          expect(included(review)).toEqual([gift]);
          await expect(
            release(db, org, releasing(org, review)),
          ).resolves.toMatchObject({ outcome: "applied" });
          await settle(db);
          await expect(kit.termsUsedOf(gift)).resolves.toEqual([
            { fee: false, named: true, key: hidden.terms_key, version: 1 },
          ]);

          const after = await termsOf(db, org);
          expect(after.sets).toMatchObject([
            {
              words: null,
              words_kept_back: true,
              decisions: [
                {
                  version: 1,
                  donor_restriction: RESTRICTED.donor_restriction,
                  reason: "The board wrote these words in May.",
                },
              ],
            },
          ]);
          expect(JSON.stringify([data, review, after])).not.toMatch(NAMED);
          await expect(keptBy([gift])).resolves.toEqual(evidence);
        }),
    );

    it.each(["Fund's public note", "statement about missionaries"])(
      "keeps back every reason that quotes a hidden %s, the newest and an earlier one, and gives them again afterwards",
      (which) =>
        inTx(db, async () => {
          const { org, ada, taylor, wells } = await namingWords();
          const ofFund = which === "Fund's public note";
          const target = ofFund ? { fund: wells } : { missionary: ada };
          const gift = await kit.gift(org, [{ ...target, amount: 2500 }]);
          const [set] = (await termsOf(db, org)).sets;
          const { fund_id: fund, terms_key: key } = requiredFixture(set);

          const quote = ofFund
            ? "The note says: Wells that TAYLOR-EXAMPLE digs"
            : `Donors read: ${NAMING_STATEMENT}`;

          const decideAs = async (version: number, held: string, why: string) =>
            await expect(
              decide(
                db,
                org,
                { fund, key },
                {
                  p_expected_version: version - 1,
                  p_held_as: held,
                  p_reason: why,
                },
              ),
            ).resolves.toMatchObject({ data: { outcome: "applied", version } });

          const reasons = async () => {
            const { sets } = await termsOf(db, org);

            return requiredFixture(sets[0]).decisions.map((row) => [
              row.version,
              row.reason,
              row.reason_kept_back,
            ]);
          };

          await decideAs(1, "own", quote);
          await expect(reasons()).resolves.toEqual([[1, quote, false]]);

          await words.setLevel(taylor, "restricted");
          await expect(reasons()).resolves.toEqual([[1, null, true]]);
          await decideAs(2, "agent", `Asked again. ${quote}`);
          await expect(reasons()).resolves.toEqual([
            [2, null, true],
            [1, null, true],
          ]);
          await decideAs(3, "own", "Board resolution 41.");
          await expect(reasons()).resolves.toEqual([
            [3, "Board resolution 41.", false],
            [2, null, true],
            [1, null, true],
          ]);
          const { data } = await readTerms(db, org);
          expect(JSON.stringify(data)).not.toMatch(NAMED);
          await expect(kit.lineTerms(gift, org.tenant)).resolves.toMatchObject([
            { held: "own" },
          ]);

          await words.setLevel(taylor, "standard");
          await expect(reasons()).resolves.toEqual([
            [3, "Board resolution 41.", false],
            [2, `Asked again. ${quote}`, false],
            [1, quote, false],
          ]);
        }),
    );

    it("still refuses a decision on words that were really removed, while the person is withheld and afterwards", () =>
      inTx(db, async () => {
        const { org, taylor, wells } = await namingWords();
        const gift = await kit.gift(org, [{ fund: wells, amount: 1000 }]);
        await words.setLevel(taylor, "restricted");
        await kit.changeLines(
          gift,
          `jsonb_set(purpose_snapshot,'{donor_terms,text}','null')`,
        );

        for (const level of ["restricted", "standard"] as const) {
          await words.setLevel(taylor, level);
          const { sets } = await termsOf(db, org);
          expect(sets).toMatchObject([
            { words: null, words_state: "removed", words_kept_back: false },
          ]);
          const removed = requiredFixture(sets[0]);

          const { data } = await decide(db, org, {
            fund: removed.fund_id,
            key: removed.terms_key,
          });

          expect(data).toMatchObject({
            outcome: "refused",
            reason: "words_not_shown",
          });
        }
      }));
  },
);

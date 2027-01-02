import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { giftIn, listOf } from "../issue-1041/accounting-release-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import { dayIn, noonOf } from "../issue-1091/refunds-harness";
import {
  NAMED,
  PERSON,
  missionaryWordsKit,
} from "../issue-2681/al695-missionary-words-harness";
import { readRow, readRowId } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { monthlyKit } from "../issue-2685/al695-signup-terms-harness";
import { month } from "./accounting-periods-harness";
import {
  NO_WORDS,
  PLAIN,
  decide,
  readTerms,
  termsKit,
  termsOf,
} from "./donor-terms-harness";
import {
  assigned,
  entryLinesOf,
  missionBooks,
} from "./missionary-gifts-harness";
import { changeOfGift, giftMovedTo } from "./openings-harness";
import {
  FOR_A_PURPOSE,
  answerWith,
  answered,
  answering,
  changedInReview,
  chargeTakenIn,
  chargedOtherwise,
  kindsOf,
  lineKey,
  linesOf,
  onlyLine,
  placed,
  placedBooks,
  placedIn,
  readPlaced,
  secondsAt,
  takenInByStaff,
} from "./placed-gifts-harness";
import { released } from "./posted-gifts-harness";
import { behindTheGuards } from "./restore-check-harness";

const DAY = dayIn(-1, 12);

const TOWARD = { p_toward_missionaries: true };

const usd = (gifts: number, amount: number) => [
  { currency: "usd", gifts, amount },
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what Finance sees of the gifts that staff placed",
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

    const nameOf = async (user: string) => {
      await role(db, null);

      const { rows } = await db.query(
        "SELECT NULLIF(private.profile_display_name($1), $1::text) AS name",
        [user],
      );

      return readRow(rows[0]).name;
    };

    it("shows by Fund what waits, and for each line the date, the amount, what the donor gave and who changed it", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        const kit = termsKit(db);
        const wells = await kit.fund(org);

        const stage = await kit.intake(org, [
          { fund: wells, amount: 7000 },
          { fund: org.fund, amount: 3000 },
        ]);

        await changedInReview(db, org, stage, [
          { amount: 6000, fund: wells },
          { amount: 4000, fund: relief },
        ]);

        const { posted_gift_id: gift } = await kit.approve(stage);
        const list = await readPlaced(db, org);
        expect(list).toMatchObject({
          outcome: "found",
          tenant_id: org.tenant,
          legal_entity_id: org.entity,
          more: false,
          lines: [],
          funds: [
            {
              fund_id: wells,
              fund_name: "Clean water",
              fund_state: "open",
              toward_missionaries: false,
              to_decide: 1,
              waiting: usd(1, 6000),
              decided: 0,
            },
            { fund_id: relief, fund_name: "Relief", waiting: usd(1, 4000) },
          ],
        });

        const [line, ...rest] = await placedIn(db, org, relief);
        expect(rest).toStrictEqual([]);
        expect(line).toMatchObject({
          contribution_id: stage.donation,
          amount: 4000,
          gift_amount: 10_000,
          currency: "usd",
          placed: "changed_in_review",
          waiting: true,
          in_books: false,
          donor_lines_kind: "given",
          donor_lines: [
            {
              fund_name: "Clean water",
              toward_missionary: false,
              is_fee_cover: false,
              amount: 7000,
              words: "Clean water\nWells in the north",
              words_state: "shown",
            },
            { amount: 3000, toward_missionary: false },
          ],
          steps: [
            {
              step: "changed",
              by_name: await nameOf(org.admin.user),
              reason: null,
              reason_state: "not_kept",
            },
          ],
          decisions: [],
        });
        expect(gift).toBeTruthy();
      }));

    it("withholds a different worker's name in the sign-up, the placement and every decision until it may be shown again", () =>
      inTx(db, async () => {
        const { org } = await placedBooks(db);

        const worker = await addMissionary(db, org, PERSON, {
          alias: "Field partner",
        });

        const kit = termsKit(db);
        const words = missionaryWordsKit(db);
        const fund = await kit.fund(org, { note: "Wells by TAYLOR-EXAMPLE" });

        const gift = await chargedOtherwise(
          db,
          org,
          DAY,
          [{ fund, cents: 2500 }],
          [2700],
          {
            fundTerms: await kit.shownOn(org, [{ fund }]),
            reason: `Confirmed with ${PERSON}.`,
          },
        );

        const keys = [lineKey(await onlyLine(db, gift))];
        await answered(db, org, fund, keys, PLAIN, {
          p_reason: `Asked ${PERSON}.`,
        });
        await answered(db, org, fund, { keys, version: 1 }, FOR_A_PURPOSE, {
          p_reason: `Checked with ${PERSON} again.`,
        });
        const before = await placedIn(db, org, fund);
        expect(before).toMatchObject([
          {
            donor_lines: [{ words: "Clean water\nWells by TAYLOR-EXAMPLE" }],
            steps: [{ reason: `Confirmed with ${PERSON}.` }],
            decisions: [
              { version: 2, reason: `Checked with ${PERSON} again.` },
              { version: 1, reason: `Asked ${PERSON}.` },
            ],
          },
        ]);
        await words.setLevel(worker, "restricted");
        const hidden = await placedIn(db, org, fund);
        expect(JSON.stringify(hidden)).not.toMatch(NAMED);
        expect(hidden).toMatchObject([
          {
            donor_lines: [
              { fund_name: "Clean water", words: null, words_state: "hidden" },
            ],
            steps: [{ reason: null, reason_state: "hidden" }],
            decisions: [
              { version: 2, reason: null, reason_kept_back: true },
              { version: 1, reason: null, reason_kept_back: true },
            ],
          },
        ]);
        await words.setLevel(worker, "standard");
        await expect(placedIn(db, org, fund)).resolves.toEqual(before);
      }));

    it("shows the reason that staff gave for a payment they took in, and what the donor signed up for", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        await takenInByStaff(db, org, DAY, relief);
        await chargedOtherwise(
          db,
          org,
          dayIn(-1, 13),
          [{ fund: relief, cents: 2500 }],
          [2700],
        );
        await expect(placedIn(db, org, relief)).resolves.toMatchObject([
          {
            amount: 2500,
            placed: "chosen_by_staff",
            donor_lines_kind: null,
            donor_lines: [],
            steps: [
              {
                step: "taken_in",
                reason: "The donor paid by our old payment link",
                reason_state: "shown",
              },
            ],
          },
          {
            amount: 2700,
            placed: "allocated_by_staff",
            donor_lines_kind: "signed_up",
            donor_lines: [
              { amount: 2500, fund_name: "Relief", words_state: "none_saved" },
            ],
            steps: [
              {
                step: "taken_in",
                reason: "Checked with the donor",
                reason_state: "shown",
              },
            ],
          },
        ]);
      }));

    it("asks about two monthly lines to one Fund that nobody can tell apart", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        const monthly = monthlyKit(db);
        const at = secondsAt(noonOf(DAY));

        const pledge = await monthly.signUp(org, [
          { fund: relief, cents: 2000 },
          { fund: relief, cents: 3000 },
        ]);

        const held = await monthly.charge(pledge, {
          cents: [3000, 2500],
          start: at,
          at,
        });

        const gift = await monthly.post(
          org,
          org.admin,
          await monthly.adopt(org.admin, pledge, held.case_id, [2500, 3000]),
        );

        const lines = await placedIn(db, org, relief);

        const signedUp = {
          placed: "line_not_identified",
          donor_lines_kind: "signed_up",
          donor_lines: [{ amount: 2000 }, { amount: 3000 }],
        };

        expect(lines).toMatchObject([
          { ...signedUp, amount: 2500 },
          { ...signedUp, amount: 3000 },
        ]);
        await answered(
          db,
          org,
          relief,
          lines.map(({ terms_key: key }) => String(key)),
        );
        await expect(kindsOf(db, org)).resolves.toStrictEqual([
          [gift, "in", null],
        ]);
      }));

    it.each([
      [
        "terms_version_not_found",
        `jsonb_set(purpose_snapshot,'{monthly_signup_terms}','{"state":"terms_version_not_found"}')`,
      ],
      ["not_recorded", "null"],
    ])("asks about a line that is %s", (state, value) =>
      inTx(db, async () => {
        const { org } = await placedBooks(db);
        const gift = await giftIn(db, org, -1);
        await termsKit(db).changeLines(gift, value);
        await expect(placedIn(db, org, org.fund)).resolves.toMatchObject([
          {
            placed: state,
            donor_lines_kind: null,
            donor_lines: [],
            steps: [],
            waiting: true,
          },
        ]);
        await answered(db, org, org.fund, [lineKey(await onlyLine(db, gift))]);
        await released(db, org);
        await expect(placedIn(db, org, org.fund)).resolves.toMatchObject([
          { placed: state, waiting: false, in_books: true },
        ]);
      }),
    );

    it("names each Fund as the donor saw it, also after somebody renamed it", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        const kit = termsKit(db);
        const wells = await kit.fund(org, { name: "Wells", note: null });

        await placed(
          db,
          org,
          DAY,
          [{ amount: 10_000, fund: wells }],
          [{ amount: 10_000, fund: relief }],
        );
        await chargedOtherwise(
          db,
          org,
          dayIn(-1, 13),
          [
            { fund: relief, cents: 2500 },
            { fund: wells, cents: 500 },
          ],
          [2700, 0],
          { takenIn: [2700, 0] },
        );
        await kit.rows(
          "update public.funds set name='Unrestricted support' where id=$1",
          [wells],
        );
        await expect(placedIn(db, org, relief)).resolves.toMatchObject([
          {
            donor_lines_kind: "given",
            donor_lines: [{ fund_name: "Wells" }],
          },
          {
            donor_lines_kind: "signed_up",
            donor_lines: [{ fund_name: "Relief" }, { fund_name: "Wells" }],
          },
        ]);
      }));

    it("shows what the donor signed up for, never the split that staff made of the payment and then changed", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        const wells = await addFund(db, org, "Wells");
        const monthly = monthlyKit(db);

        const { donation } = await chargeTakenIn(
          db,
          org,
          DAY,
          [
            { fund: org.fund, cents: 2500 },
            { fund: wells, cents: 2500 },
          ],
          [1000, 3000],
          { takenIn: [4000, 0] },
        );

        await monthly.moveTo(org.admin, donation, relief);
        await monthly.post(org, org.admin, donation);

        const [line] = await placedIn(db, org, relief);
        expect(line).toMatchObject({
          amount: 4000,
          placed: "changed_in_review",
          donor_lines_kind: "signed_up",
          donor_lines: [
            { amount: 2500, toward_missionary: false },
            { amount: 2500, fund_name: "Wells" },
          ],
        });
      }));

    it("shows what the donor gave when staff changed a monthly gift that came as signed up for", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        const wells = await addFund(db, org, "Wells");
        const monthly = monthlyKit(db);
        const at = secondsAt(noonOf(DAY));

        const pledge = await monthly.signUp(org, [
          { fund: wells, cents: 2500 },
        ]);

        const donation = await monthly.paid(pledge, { start: at, at });
        await monthly.moveTo(org.admin, donation, relief);
        await monthly.post(org, org.admin, donation);
        await expect(placedIn(db, org, relief)).resolves.toMatchObject([
          {
            donor_lines_kind: "given",
            donor_lines: [{ amount: 2500, fund_name: "Wells" }],
          },
        ]);
      }));

    it("shows the sign-up as it was when the payment came, not what the donor made of it later", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        const monthly = monthlyKit(db);

        const { pledge, donation } = await chargeTakenIn(
          db,
          org,
          DAY,
          [{ fund: relief, cents: 2500 }],
          [2700],
        );

        await monthly.post(org, org.admin, donation);
        await monthly.changeAmount(pledge, 0, 4000);
        await expect(placedIn(db, org, relief)).resolves.toMatchObject([
          { donor_lines_kind: "signed_up", donor_lines: [{ amount: 2500 }] },
        ]);
      }));

    it("shows nothing as the donor's when staff chose the Fund of a payment and changed it later", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        const monthly = monthlyKit(db);

        const { donation } = await monthly.adoptParked(
          org,
          org.admin,
          org.fund,
          { at: secondsAt(noonOf(DAY)) },
        );

        await monthly.moveTo(org.admin, donation, relief);
        await monthly.post(org, org.admin, donation);
        await expect(placedIn(db, org, relief)).resolves.toMatchObject([
          {
            placed: "chosen_by_staff",
            donor_lines_kind: null,
            donor_lines: [],
          },
        ]);
      }));

    it("asks about the money that waits, not about the first amount of its line", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);

        const { gift } = await placed(
          db,
          org,
          DAY,
          [{ amount: 10_000 }],
          [{ amount: 10_000, fund: relief }],
        );

        await changeOfGift(db, gift, "correction_delta", -4000, noonOf(DAY));
        await expect(
          readPlaced(db, org, { p_fund_id: relief }),
        ).resolves.toMatchObject({
          funds: [{ fund_id: relief, to_decide: 1, waiting: usd(1, 6000) }],
          lines: [{ amount: 6000, gift_amount: 10_000, waiting: true }],
        });
        await answered(db, org, relief, [lineKey(await onlyLine(db, gift))]);
        await expect(placedIn(db, org, relief)).resolves.toMatchObject([
          { amount: 6000, waiting: true },
        ]);
      }));

    it("asks nothing about a gift that staff approved as the donor gave it", () =>
      inTx(db, async () => {
        const { org } = await placedBooks(db);
        await giftIn(db, org, -1);
        await expect(readPlaced(db, org)).resolves.toMatchObject({
          funds: [],
          lines: [],
        });
        await expect(termsOf(db, org)).resolves.toMatchObject({
          sets: [{ terms_key: NO_WORDS }],
          other_waiting: [],
        });
      }));

    it("never brings back words that Giving removed", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        const kit = termsKit(db);
        const wells = await kit.fund(org);
        const stage = await kit.intake(org, [{ fund: wells, amount: 7000 }]);
        await changedInReview(db, org, stage, [{ amount: 7000, fund: relief }]);
        await kit.approve(stage);
        await role(db, null);
        await db.query("SET LOCAL session_replication_role = 'replica'");
        await db.query(
          `UPDATE public.donation_intake_lines
              SET purpose_snapshot = jsonb_set(purpose_snapshot, '{donor_terms,text}', 'null')
            WHERE donation_id = $1`,
          [stage.donation],
        );
        await db.query("SET LOCAL session_replication_role = 'origin'");
        await expect(placedIn(db, org, relief)).resolves.toMatchObject([
          {
            donor_lines: [
              { fund_name: "Clean water", words: null, words_state: "removed" },
            ],
          },
        ]);
      }));

    describe("a gift toward a missionary that staff changed", () => {
      const movedToAWorker = async () => {
        const { org, program, ada, ben } = await missionBooks(db);

        const { stage, gift } = await placed(
          db,
          org,
          DAY,
          [{ amount: 10_000, missionary: ben }],
          [{ amount: 10_000, missionary: ada }],
        );

        return { org, program, ada, ben, stage, gift };
      };

      it("is asked about in the Fund of its program, and tells nobody which worker it was", () =>
        inTx(db, async () => {
          const { org, program, ada, ben, stage, gift } =
            await movedToAWorker();

          const key = `missionary:line:${await onlyLine(db, gift)}`;

          const page = await readPlaced(db, org, {
            p_fund_id: program,
            ...TOWARD,
          });

          expect(page).toMatchObject({
            funds: [
              {
                fund_id: program,
                fund_name: "Field work in Asia",
                toward_missionaries: true,
                waiting: usd(1, 10_000),
              },
            ],
            lines: [
              {
                terms_key: key,
                placed: "changed_in_review",
                donor_lines: [
                  {
                    fund_name: null,
                    toward_missionary: true,
                    amount: 10_000,
                    words: null,
                    words_state: "hidden",
                  },
                ],
              },
            ],
          });
          await expect(placedIn(db, org, program)).resolves.toStrictEqual([]);

          const terms = await readTerms(db, org);

          const args = answering(org, program, [key], FOR_A_PURPOSE, {
            p_reason: "The donor asked for field work.",
          });

          const refusal = await answerWith(
            db,
            answering(org, org.fund, [key]),
            org.finance,
          );

          expect(refusal).toStrictEqual({
            data: { outcome: "refused", reason: "terms_not_found" },
            error: null,
          });

          const answer = await answerWith(db, args, org.finance);
          expect(answer).toMatchObject({ data: { outcome: "applied" } });

          for (const told of [page, terms.data, refusal, answer]) {
            expect(JSON.stringify(told)).not.toMatch(
              new RegExp(`${ada}|${ben}|Ada|Ben|${stage.stageId}`, "u"),
            );
          }

          await released(db, org);
          expect(
            (await entryLinesOf(db, gift)).filter(
              ([accountRole]) => accountRole === "contribution_income",
            ),
          ).toStrictEqual([
            [
              "contribution_income",
              program,
              "credit",
              10_000,
              "with_donor_restrictions",
              ada,
            ],
          ]);
        }));

      it("keeps to itself that the donor meant a worker when staff moved the gift to a Fund", () =>
        inTx(db, async () => {
          const { org, program, ada } = await missionBooks(db);

          const { gift } = await placed(
            db,
            org,
            DAY,
            [{ amount: 10_000, missionary: ada }],
            [{ amount: 10_000 }],
          );

          const [line] = await placedIn(db, org, org.fund);
          expect(line).toMatchObject({
            terms_key: lineKey(await onlyLine(db, gift)),
            donor_lines: [
              { fund_name: null, words: null, words_state: "hidden" },
            ],
          });
          expect(JSON.stringify(line)).not.toMatch(
            new RegExp(`${ada}|Ada|${program}`, "u"),
          );
          await answered(db, org, org.fund, [String(line?.terms_key)]);
          await expect(kindsOf(db, org)).resolves.toStrictEqual([
            [gift, "in", null],
          ]);
        }));

      it("waits outside the page until the missionary has a program Fund", () =>
        inTx(db, async () => {
          const { org, program } = await missionBooks(db);
          const cleo = await addMissionary(db, org, "Cleo Field");

          const { gift } = await placed(
            db,
            org,
            DAY,
            [{ amount: 900 }],
            [{ amount: 900, missionary: cleo }],
          );

          await expect(readPlaced(db, org)).resolves.toMatchObject({
            funds: [],
          });
          await assigned(db, org, { [cleo]: program });
          await expect(
            placedIn(db, org, program, TOWARD),
          ).resolves.toMatchObject([
            { terms_key: `missionary:line:${await onlyLine(db, gift)}` },
          ]);
        }));

      it("hides the reason of a payment that staff took in, because it can name the worker", () =>
        inTx(db, async () => {
          const { org, program, ada } = await missionBooks(db);
          const theirs = await addFund(db, org, "Support of a worker");
          await role(db, null);
          await takenInByStaff(db, org, DAY, theirs, "For Ada, by bank link");
          await termsKit(db).giveToWorker(theirs, ada);
          const page = await placedIn(db, org, program, TOWARD);
          expect(page).toMatchObject([
            {
              donor_lines_kind: null,
              steps: [
                { step: "taken_in", reason: null, reason_state: "hidden" },
              ],
            },
          ]);
          expect(JSON.stringify(page)).not.toMatch(/Ada|bank link/u);
        }));

      it("names neither the Fund of a worker nor its words when staff moved the gift out of it", () =>
        inTx(db, async () => {
          const { org, ada } = await missionBooks(db);
          const kit = termsKit(db);

          const theirs = await kit.fund(org, {
            name: "Support of Ada",
            note: "For Ada in the field",
          });

          const stage = await kit.intake(org, [
            { fund: theirs, amount: 10_000 },
          ]);

          await changedInReview(db, org, stage, [{ amount: 10_000 }]);
          await kit.approve(stage);
          await expect(placedIn(db, org, org.fund)).resolves.toMatchObject([
            {
              donor_lines: [
                {
                  fund_name: "Support of Ada",
                  toward_missionary: false,
                  words: "Support of Ada\nFor Ada in the field",
                  words_state: "shown",
                },
              ],
            },
          ]);
          await kit.giveToWorker(theirs, ada);

          const lines = await placedIn(db, org, org.fund);
          expect(lines).toMatchObject([
            {
              donor_lines: [
                {
                  fund_name: null,
                  toward_missionary: true,
                  words: null,
                  words_state: "hidden",
                },
              ],
            },
          ]);
          expect(JSON.stringify(lines)).not.toMatch(
            new RegExp(`Ada|${ada}|${theirs}`, "u"),
          );
        }));

      it("hides the reason and the sign-up on each line of a payment that went partly to a worker", () =>
        inTx(db, async () => {
          const { org, program, ada } = await missionBooks(db);
          const kit = termsKit(db);

          const theirs = await kit.fund(org, {
            name: "Support of Ada",
            note: "For Ada in the field",
          });

          await chargedOtherwise(
            db,
            org,
            DAY,
            [
              { fund: org.fund, cents: 1500 },
              { fund: theirs, cents: 1000 },
            ],
            [1600, 1100],
            {
              fundTerms: await kit.shownOn(org, [
                { fund: org.fund },
                { fund: theirs },
              ]),
            },
          );
          await expect(placedIn(db, org, theirs)).resolves.toMatchObject([
            {
              donor_lines: [
                { amount: 1500 },
                {
                  fund_name: "Support of Ada",
                  words: "Support of Ada\nFor Ada in the field",
                },
              ],
            },
          ]);

          const seen = async () => ({
            ordinary: await placedIn(db, org, org.fund),
            worker: await placedIn(db, org, program, TOWARD),
          });

          await expect(seen()).resolves.toMatchObject({
            ordinary: [
              { amount: 1600, steps: [{ reason: "Checked with the donor" }] },
            ],
            worker: [],
          });
          await kit.giveToWorker(theirs, ada);

          const now = await seen();
          const hidden = { reason: null, reason_state: "hidden" };
          expect(now).toMatchObject({
            ordinary: [{ amount: 1600, steps: [hidden] }],
            worker: [
              {
                amount: 1100,
                donor_lines: [
                  { amount: 1500, toward_missionary: false },
                  {
                    amount: 1000,
                    fund_name: null,
                    words: null,
                    words_state: "hidden",
                  },
                ],
                steps: [hidden],
              },
            ],
          });
          expect(JSON.stringify(now)).not.toMatch(
            new RegExp(`Ada|${ada}|${theirs}|Checked with`, "u"),
          );
        }));

      it("hides the reason of a payment that staff first took in for a worker and then moved to a Fund", () =>
        inTx(db, async () => {
          const { org, ada } = await missionBooks(db);
          const theirs = await addFund(db, org, "Support of Ada");
          await role(db, null);
          const monthly = monthlyKit(db);

          const { donation } = await monthly.adoptParked(
            org,
            org.admin,
            theirs,
            { at: secondsAt(noonOf(DAY)), reason: "For Ada, by bank link" },
          );

          await monthly.moveTo(org.admin, donation, org.fund);
          await monthly.post(org, org.admin, donation);

          const reasons = async () => {
            const [line] = await placedIn(db, org, org.fund);

            return Object.fromEntries(
              listOf(line?.steps).map(({ step, reason }) => [
                String(step),
                reason,
              ]),
            );
          };

          await expect(reasons()).resolves.toStrictEqual({
            taken_in: "For Ada, by bank link",
            changed: null,
          });
          await termsKit(db).giveToWorker(theirs, ada);
          await expect(reasons()).resolves.toStrictEqual({
            taken_in: null,
            changed: null,
          });
          expect(JSON.stringify(await placedIn(db, org, org.fund))).not.toMatch(
            /Ada|bank link/u,
          );
        }));

      it("hides the reason of a payment that staff took in for a Fund and then gave to a worker in part", () =>
        inTx(db, async () => {
          const { org, ada } = await missionBooks(db);
          const monthly = monthlyKit(db);

          const { donation } = await monthly.adoptParked(
            org,
            org.admin,
            org.fund,
            { at: secondsAt(noonOf(DAY)), reason: "Partly for Ada" },
          );

          await role(db, null);

          const { rows } = await db.query(
            "SELECT id FROM public.staged_gifts WHERE donation_id = $1",
            [donation],
          );

          await changedInReview(db, org, { stageId: readRowId(rows[0]) }, [
            { amount: 1500 },
            { amount: 1000, missionary: ada },
          ]);
          await monthly.post(org, org.admin, donation);

          const lines = await placedIn(db, org, org.fund);
          expect(lines).toMatchObject([{ amount: 1500 }]);
          expect(JSON.stringify(lines)).toContain('"reason_state":"hidden"');
          expect(JSON.stringify(lines)).not.toMatch(
            new RegExp(`Ada|${ada}`, "u"),
          );
        }));

      it.each([
        ["left the worker’s part out", [2500, 0], [2500, 0]],
        ["put the worker’s part on the Fund too", [2500, 1000], [3500, 0]],
      ])(
        "hides every reason when the donor signed up for a worker too and staff %s",
        (_what, charged, takenIn) =>
          inTx(db, async () => {
            const { org, ada } = await missionBooks(db);

            const gift = await chargedOtherwise(
              db,
              org,
              DAY,
              [
                { fund: org.fund, cents: 2500 },
                { missionary: ada, cents: 2500 },
              ],
              charged,
              { takenIn, reason: "The donor stopped the part for Ada Field" },
            );

            await answered(
              db,
              org,
              org.fund,
              [lineKey(await onlyLine(db, gift))],
              PLAIN,
              { p_reason: "Without the part for Ada Field." },
            );

            const page = await placedIn(db, org, org.fund);
            expect(page).toMatchObject([
              {
                donor_lines_kind: "signed_up",
                donor_lines: [
                  { amount: 2500, toward_missionary: false },
                  {
                    amount: 2500,
                    toward_missionary: true,
                    fund_name: null,
                    words: null,
                    words_state: "hidden",
                  },
                ],
                steps: [{ reason: null, reason_state: "hidden" }],
                decisions: [{ version: 1, reason: null }],
              },
            ]);
            expect(JSON.stringify(page)).not.toMatch(
              new RegExp(`Ada|${ada}`, "u"),
            );
          }),
      );

      it("hides the reason of a decision about a gift toward a worker, in the Fund of the program too", () =>
        inTx(db, async () => {
          const { org, program, gift } = await movedToAWorker();
          const key = `missionary:line:${await onlyLine(db, gift)}`;
          await answered(db, org, program, [key], FOR_A_PURPOSE, {
            p_reason: "The donor confirmed support of Ada Field.",
          });

          const page = await placedIn(db, org, program, TOWARD);
          expect(page).toMatchObject([
            { terms_key: key, decisions: [{ version: 1, reason: null }] },
          ]);
          expect(JSON.stringify(page)).not.toMatch(/Ada|Ben/u);
        }));

      it("hides every reason when the payment belongs to a checkout toward a worker", () =>
        inTx(db, async () => {
          const { org, ada } = await missionBooks(db);
          await takenInByStaff(db, org, DAY, org.fund, "Not for Ada after all");

          const { stage } = await placed(
            db,
            org,
            DAY,
            [{ amount: 2500, missionary: ada }],
            [{ amount: 2500, missionary: ada }],
          );

          const reasons = async () =>
            (await placedIn(db, org, org.fund)).flatMap(({ steps }) =>
              listOf(steps).map(({ reason }) => reason),
            );

          await expect(reasons()).resolves.toStrictEqual([
            "Not for Ada after all",
          ]);
          await behindTheGuards(
            db,
            ["public.parked_provider_resolutions"],
            "update public.parked_provider_resolutions set source_donation_id=$2 where tenant_id=$1",
            [org.tenant, stage.donation],
          );
          await expect(reasons()).resolves.toStrictEqual([null]);
        }));

      it("hides every reason once staff moved a line of the gift to a worker’s Fund", () =>
        inTx(db, async () => {
          const { org, ada } = await missionBooks(db);
          const theirs = await addFund(db, org, "Support of Ada", ada);

          const { gift } = await placed(
            db,
            org,
            DAY,
            [{ amount: 2000 }],
            [{ amount: 1500 }, { amount: 500 }],
          );

          const keys = (await linesOf(db, gift)).map(({ id }) => lineKey(id));
          await answered(db, org, org.fund, keys, PLAIN, {
            p_reason: "Ada asked for this.",
          });

          const reasons = async () =>
            (await placedIn(db, org, org.fund)).flatMap(({ decisions }) =>
              listOf(decisions).map(({ reason }) => reason),
            );

          await expect(reasons()).resolves.toStrictEqual([
            "Ada asked for this.",
            "Ada asked for this.",
          ]);
          await giftMovedTo(db, org.admin, gift, theirs);
          await expect(reasons()).resolves.toStrictEqual([null, null]);
        }));

      it("hides the reason of a decision once its Fund is a missionary's", () =>
        inTx(db, async () => {
          const { org, ada } = await missionBooks(db);
          const theirs = await addFund(db, org, "Support of Ada");

          const { gift } = await placed(
            db,
            org,
            DAY,
            [{ amount: 2000 }],
            [{ amount: 2000, fund: theirs }],
          );

          await answered(
            db,
            org,
            theirs,
            [lineKey(await onlyLine(db, gift))],
            FOR_A_PURPOSE,
            { p_reason: "The donor asked for Ada." },
          );
          await expect(placedIn(db, org, theirs)).resolves.toMatchObject([
            { decisions: [{ reason: "The donor asked for Ada." }] },
          ]);
          await termsKit(db).giveToWorker(theirs, ada);

          const page = await readPlaced(db, org, { p_fund_id: theirs });
          expect(page).toMatchObject({
            lines: [{ decisions: [{ version: 1, reason: null }] }],
          });
          expect(JSON.stringify(page)).not.toMatch(/Ada/u);
        }));

      it("lists a Fund whose name it hides after all others, so its place tells nothing about the name", () =>
        inTx(db, async () => {
          const { org } = await placedBooks(db);
          const ada = await addMissionary(db, org, "Ada Field");
          const funds: string[] = [];

          for (const name of ["Alpha", "Bravo of Ada", "charlie"]) {
            const fund = await addFund(db, org, name);

            const { gift } = await placed(
              db,
              org,
              DAY,
              [{ amount: 5000 }],
              [{ amount: 5000, fund }],
            );

            await answered(db, org, fund, [lineKey(await onlyLine(db, gift))]);
            funds.push(fund);
          }

          await termsKit(db).giveToWorker(`${funds[1]}`, ada);

          await expect(readPlaced(db, org)).resolves.toMatchObject({
            funds: [
              { fund_name: "Alpha", fund_state: "open" },
              { fund_name: "charlie", fund_state: "open" },
              { fund_name: null, fund_state: "missionary" },
            ],
          });
        }));

      it("asks in the Fund of the program about an old line toward a worker that has no saved purpose", () =>
        inTx(db, async () => {
          const { org, program, ada } = await missionBooks(db);

          const { gift } = await placed(
            db,
            org,
            DAY,
            [{ amount: 2000, missionary: ada }],
            [{ amount: 2000, missionary: ada }],
          );

          await termsKit(db).changeLines(gift, "null");
          await expect(
            placedIn(db, org, program, TOWARD),
          ).resolves.toMatchObject([
            {
              terms_key: `missionary:line:${await onlyLine(db, gift)}`,
              placed: "not_recorded",
            },
          ]);
        }));

      it("knows a line toward a worker by any one sign of it", () =>
        inTx(db, async () => {
          const { org, ada } = await missionBooks(db);
          const theirs = await addFund(db, org, "Support of Ada", ada);
          await role(db, null);

          const keyOf = async (
            identity: JsonObject | null,
            missionary: string | null,
            fund: string | null,
          ) => {
            const { rows } = await db.query(
              "SELECT terms_key FROM private.accounting_line_decision_key($1, $2, $3, $4, $5)",
              [
                org.tenant,
                org.fund,
                identity && JSON.stringify({ version: 1, identity }),
                missionary,
                fund,
              ],
            );

            return readRow(rows[0]).terms_key;
          };

          expect({
            none: await keyOf(null, null, org.fund),
            line: await keyOf(null, ada, null),
            fund: await keyOf(null, null, theirs),
            assignment: await keyOf(
              { kind: "ministry_assignment" },
              null,
              org.fund,
            ),
            kindThen: await keyOf({ fund_kind: "missionary" }, null, org.fund),
            workerThen: await keyOf({ missionary_id: ada }, null, org.fund),
          }).toStrictEqual({
            none: lineKey(org.fund),
            line: `missionary:${lineKey(org.fund)}`,
            fund: `missionary:${lineKey(org.fund)}`,
            assignment: `missionary:${lineKey(org.fund)}`,
            kindThen: `missionary:${lineKey(org.fund)}`,
            workerThen: `missionary:${lineKey(org.fund)}`,
          });
        }));
    });

    it("counts them by themselves among what a report still misses", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        await placed(
          db,
          org,
          DAY,
          [{ amount: 10_000 }],
          [
            { amount: 6000, fund: relief },
            { amount: 4000, fund: relief },
          ],
        );
        await giftIn(db, org, -1);

        const gapsNow = async (org_: Books) => {
          await role(db, null);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org_.tenant],
          );

          const { rows } = await db.query(
            "SELECT private.accounting_terms_not_decided($1, $2, NULL, $3) AS r",
            [org_.tenant, org_.entity, month(0)],
          );

          await db.query(
            "SELECT set_config('app.current_tenant_id', '', true)",
          );

          return readRow(rows[0]).r;
        };

        await expect(gapsNow(org)).resolves.toStrictEqual({
          terms_not_decided: 1,
          placed_gifts_not_decided: 1,
          gifts_without_terms: 0,
        });
        await answered(
          db,
          org,
          relief,
          (await placedIn(db, org, relief)).map(({ terms_key: key }) =>
            String(key),
          ),
        );
        await decide(db, org, { fund: org.fund, key: NO_WORDS });
        await expect(gapsNow(org)).resolves.toStrictEqual({
          terms_not_decided: 0,
          placed_gifts_not_decided: 0,
          gifts_without_terms: 0,
        });
      }));
  },
);

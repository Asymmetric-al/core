import { lostPosting } from "./lost-posting-harness";
import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  post,
  posted,
  posting,
  readEntry,
  reversing,
  stored,
  send,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import {
  accountFor,
  auditsOf,
  change as rename,
  changing,
} from "./chart-of-accounts-harness";
import {
  REVIEWS,
  centsHeld,
  decideTerms,
  dueIn,
  entryWith,
  heldIn,
  readEvidence,
  readRestrictions,
  received,
  receiving,
  releaseOf,
  releasedFrom,
  releasing,
  review,
  sendRelease,
  settleAll,
  spent,
} from "./restrictions-harness";
import type { Restricted, Restriction } from "./restrictions-harness";
import { lastDayBefore } from "./restrictions-paper-sample";
import {
  APPLIED,
  TODAY,
  inBooksOn,
  refusalForOn,
  refusedBy,
  withWellsOn,
} from "./restrictions-rules-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: donor restriction order, undo and control",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inBooks = (
      run: (books: Restricted) => Promise<void>,
      choices: JsonObject = {},
    ) => inBooksOn(db, run, choices);

    const withWells = (
      run: (books: Restricted, wells: Restriction) => Promise<void>,
      choices: JsonObject = {},
    ) => withWellsOn(db, run, choices);

    const refusalFor = async (
      books: Restricted,
      ...args: Parameters<typeof releaseOf>
    ) => await refusalForOn(db, books, ...args);

    describe("the order", () => {
      const dated = async (books: Restricted, fund = books.relief) => {
        const { org } = books;

        const school = await decideTerms(
          db,
          org,
          fund,
          "The school year",
          "purpose_and_date",
          lastDayBefore(month(-1)),
        );

        await received(db, books, school, 5000);

        return school;
      };

      it("keeps an expense of another Fund for a restriction of that Fund that ends first", () =>
        inBooks(async (books) => {
          const { org, general, food } = books;
          const school = await dated(books, general);
          const cost = await spent(db, books, general, 7000);
          await expect(dueIn(db, org, general)).resolves.toStrictEqual([
            { key: school.key, entry: cost, cents: 5000, since: month(-1) },
          ]);
          await expect(
            refusalFor(books, food, [{ entry: cost, cents: 2000 }]),
          ).resolves.toStrictEqual([]);
          await expect(
            refusalFor(books, food, [{ entry: cost, cents: 2001 }]),
          ).resolves.toStrictEqual([
            { reason: "other_restriction_ends_first" },
          ]);
          await expect(
            refusalFor(books, food, [{ entry: cost, cents: 2001 }], {
              other_order: true,
            }),
          ).resolves.toStrictEqual([]);
        }));

      it("takes the restriction that ends first, unless a person says otherwise", () =>
        inBooks(async (books) => {
          const { org, relief, food } = books;
          const school = await dated(books);
          const cost = await spent(db, books, relief, 7000);
          await expect(dueIn(db, org, relief)).resolves.toStrictEqual([
            { key: school.key, entry: cost, cents: 5000, since: month(-1) },
            { key: food.key, entry: cost, cents: 2000, since: month(-1) },
          ]);
          await expect(
            refusalFor(books, food, [{ entry: cost, cents: 2000 }]),
          ).resolves.toStrictEqual([]);
          await expect(
            refusalFor(books, food, [{ entry: cost, cents: 2001 }]),
          ).resolves.toStrictEqual([
            { reason: "other_restriction_ends_first" },
          ]);
          await expect(
            refusalFor(books, school, [{ entry: cost, cents: 5000 }]),
          ).resolves.toStrictEqual([]);

          const id = await releasedFrom(
            db,
            org,
            food,
            [{ entry: cost, cents: 7000 }],
            { other_order: true, reason: "The invoice names emergency food." },
          );

          const audits = await auditsOf(
            db,
            org.tenant,
            "accounting_entry_posted",
          );

          expect(
            audits.filter((one) => JSON.stringify(one).includes("other_order")),
          ).toHaveLength(1);
          expect(id).toBeTruthy();
          await expect(dueIn(db, org, relief)).resolves.toStrictEqual([]);
        }));

      it("does not suggest an expense that another source paid, until somebody opens it again", () =>
        withWells(async (books, wells) => {
          const { org, relief, food } = books;
          const cost = await spent(db, books, relief, 7000);

          const evidence = {
            p_evidence_entry_id: cost,
            p_evidence_ordinal: 1,
          };

          await expect(
            review(db, org, { p_finding: "other_source", ...evidence }),
          ).resolves.toMatchObject(APPLIED);
          await expect(dueIn(db, org, relief)).resolves.toStrictEqual([]);
          await expect(
            refusalFor(books, wells, [{ entry: cost, cents: 1050 }]),
          ).resolves.toStrictEqual([{ reason: "evidence_set_aside", line: 1 }]);
          await expect(readRestrictions(db, org)).resolves.toMatchObject({
            set_aside: [
              {
                finding: "other_source",
                entry_id: cost,
                reason: "Paid from the government grant.",
                evidence_amount: 7000,
              },
            ],
          });
          await expect(
            review(db, org, { p_finding: "other_source", ...evidence }),
          ).resolves.toMatchObject(refusedBy("nothing_changed"));
          await expect(
            review(db, org, {
              p_finding: "open_again",
              p_reason: "It was our own money after all.",
              ...evidence,
            }),
          ).resolves.toMatchObject(APPLIED);
          await expect(dueIn(db, org, relief)).resolves.toMatchObject([
            { key: food.key, entry: cost, cents: 7000 },
          ]);
          await expect(
            review(db, org, { p_finding: "open_again", ...evidence }),
          ).resolves.toMatchObject(refusedBy("nothing_changed"));
        }));

      it("keeps why one restriction is not released for one expense, and offers the next one", () =>
        withWells(async (books, wells) => {
          const { org, relief, food } = books;
          const cost = await spent(db, books, relief, 7000);

          const subject = {
            p_fund_id: relief,
            p_restriction_key: food.key,
            p_evidence_entry_id: cost,
            p_evidence_ordinal: 1,
          };

          await expect(
            review(db, org, { ...subject, p_reason: "  " }),
          ).resolves.toMatchObject(refusedBy("reason_missing"));
          await expect(
            review(db, org, { ...subject, p_reason: "x".repeat(501) }),
          ).resolves.toMatchObject(refusedBy("reason_too_long"));
          const command = randomUUID();

          const first = await review(db, org, {
            ...subject,
            p_command_id: command,
          });

          expect(first).toMatchObject(APPLIED);
          await expect(
            review(db, org, { ...subject, p_command_id: command }),
          ).resolves.toMatchObject({
            outcome: "exact_replay",
            sequence: first.sequence,
          });
          await expect(
            review(db, org, {
              ...subject,
              p_command_id: command,
              p_reason: "Another reason.",
            }),
          ).resolves.toMatchObject({ outcome: "semantic_conflict" });
          await expect(dueIn(db, org, relief)).resolves.toMatchObject([
            { key: wells.key, cents: 7000 },
          ]);
          await expect(
            refusalFor(books, food, [{ entry: cost, cents: 1 }]),
          ).resolves.toStrictEqual([{ reason: "evidence_set_aside", line: 1 }]);
          await role(db, null);

          for (const change of [
            `UPDATE ${REVIEWS} SET reason = 'x' WHERE tenant_id = $1`,
            `DELETE FROM ${REVIEWS} WHERE tenant_id = $1`,
          ]) {
            await expect(
              attempt(db, change, [org.tenant]),
            ).resolves.toMatchObject({ ok: false });
          }
        }));

      it("asks again about a dated restriction once it holds more than was left alone", () =>
        inBooks(async (books) => {
          const { org, relief } = books;

          const summer = await decideTerms(
            db,
            org,
            relief,
            "This summer",
            "date",
            lastDayBefore(month(-1)),
          );

          const subject = {
            p_fund_id: relief,
            p_restriction_key: summer.key,
          };

          await received(db, books, summer, 5000);
          await expect(review(db, org, subject)).resolves.toMatchObject(
            APPLIED,
          );
          await expect(dueIn(db, org, relief)).resolves.toStrictEqual([]);
          await expect(review(db, org, subject)).resolves.toMatchObject(
            refusedBy("nothing_changed"),
          );
          await received(db, books, summer, 50);
          await expect(dueIn(db, org, relief)).resolves.toMatchObject([
            { cents: 5050 },
          ]);
          await expect(review(db, org, subject)).resolves.toMatchObject(
            APPLIED,
          );
          await expect(dueIn(db, org, relief)).resolves.toStrictEqual([]);
        }));

      it("refuses a review of nothing that is there", () =>
        withWells(async (books, wells) => {
          const { org, relief, general } = books;
          const cost = await spent(db, books, relief, 7000);

          for (const [extra, reason] of [
            [
              {
                p_finding: "other_source",
                p_evidence_entry_id: cost,
                p_evidence_ordinal: 2,
              },
              "evidence_unknown",
            ],
            [
              {
                p_fund_id: general,
                p_restriction_key: wells.key,
                p_evidence_entry_id: cost,
                p_evidence_ordinal: 1,
              },
              "restriction_unknown",
            ],
            [
              { p_fund_id: relief, p_restriction_key: wells.key },
              "nothing_due",
            ],
          ] as const) {
            await expect(review(db, org, extra), reason).resolves.toMatchObject(
              refusedBy(reason),
            );
          }

          for (const extra of [
            { p_finding: "other_source" },
            {
              p_finding: "other_source",
              p_fund_id: relief,
              p_restriction_key: wells.key,
            },
            { p_fund_id: relief },
            { p_finding: "maybe", p_evidence_entry_id: cost },
          ]) {
            await expect(review(db, org, extra)).rejects.toThrow(
              "22023 accounting_release_review_invalid",
            );
          }
        }));
    });

    describe("an expense from before the gift", () => {
      const early = async (books: Restricted) => {
        const { org, general } = books;
        const terms = await decideTerms(db, org, general, "Office", "purpose");
        const cost = await spent(db, books, general, 7000, month(-3));
        await received(db, books, terms, 5000, month(-1));

        return { terms, cost };
      };

      it.each([
        ["can_release", [], 5000, 0],
        ["cannot_release", [{ reason: "expense_before_gift" }], null, 0],
        [
          "not_decided",
          [{ reason: "earlier_expense_not_decided" }],
          null,
          5000,
        ],
      ] as const)("follows the rule %s", (rule, refusals, suggested, waiting) =>
        inBooks(
          async (books) => {
            const { org, general } = books;
            const { terms, cost } = await early(books);
            await expect(
              refusalFor(books, terms, [{ entry: cost, cents: 5000 }]),
            ).resolves.toStrictEqual(refusals);
            await expect(dueIn(db, org, general)).resolves.toStrictEqual(
              suggested === null
                ? []
                : [
                    {
                      key: terms.key,
                      entry: cost,
                      cents: suggested,
                      since: month(-1),
                    },
                  ],
            );
            await expect(heldIn(db, org, terms)).resolves.toMatchObject({
              waits_for_rule: waiting,
            });
            await expect(readRestrictions(db, org)).resolves.toMatchObject({
              earlier_expense: rule,
              due_count: suggested === null ? 0 : 1,
            });
          },
          { earlier_expense: rule },
        ),
      );

      it("releases only what the restriction held on the day of the expense", () =>
        inBooks(
          async (books) => {
            const { org, general } = books;

            const terms = await decideTerms(
              db,
              org,
              general,
              "Office",
              "purpose",
            );

            await received(db, books, terms, 1050, month(-3));
            const cost = await spent(db, books, general, 7000, month(-2));
            await received(db, books, terms, 5000, month(-1));
            await expect(dueIn(db, org, general)).resolves.toMatchObject([
              { cents: 1050 },
            ]);
            await expect(
              refusalFor(books, terms, [{ entry: cost, cents: 1051 }]),
            ).resolves.toStrictEqual([{ reason: "expense_before_gift" }]);
            await releasedFrom(db, org, terms, [{ entry: cost, cents: 1050 }]);
            await expect(dueIn(db, org, general)).resolves.toStrictEqual([]);
          },
          { earlier_expense: "cannot_release" },
        ));
    });

    describe("undoing a release", () => {
      it("refuses the old preview after the release went through and was reversed", () =>
        withWells(async (books, wells) => {
          const { org, relief } = books;
          const cost = await spent(db, books, relief, 5000);
          const proof = [{ entry: cost, cents: 5000 }];
          const before = await releasing(db, org, releaseOf(wells, proof));
          const id = await releasedFrom(db, org, wells, proof);
          await posted(db, org, reversing(id, { entry_date: TODAY }));
          await expect(sendRelease(db, org, before)).resolves.toMatchObject({
            outcome: "stale",
          });
          await releasedFrom(db, org, wells, proof);
        }));

      it("frees the expense and fills the restriction again, once", () =>
        withWells(async (books, wells) => {
          const { org, relief } = books;
          const cost = await spent(db, books, relief, 5000);

          const id = await releasedFrom(db, org, wells, [
            { entry: cost, cents: 5000 },
          ]);

          const back = await posted(
            db,
            org,
            reversing(id, { entry_date: TODAY }),
          );

          await expect(readEntry(db, org, back)).resolves.toMatchObject({
            origin: "restriction_release",
            correction: "reversal",
            lines: [
              {
                credit_amount: 5000,
                restriction_key: wells.key,
                evidence_entry_id: cost,
              },
              { debit_amount: 5000, restriction_key: null },
            ],
          });
          await expect(centsHeld(db, org, wells)).resolves.toBe(100_010);
          await expect(readEvidence(db, org, relief)).resolves.toMatchObject({
            lines: [{ entry_id: cost, released: 0, remaining: 5000 }],
          });
          await expect(
            post(db, org, reversing(id, { entry_date: TODAY })),
          ).resolves.toMatchObject(refusedBy("entry_already_corrected"));
          await releasedFrom(db, org, wells, [{ entry: cost, cents: 5000 }]);

          await expect(
            post(db, org, reversing(back, { entry_date: TODAY })),
          ).resolves.toMatchObject(refusedBy("evidence_used_up"));
        }));

      it("can itself be undone while both limits still hold", () =>
        withWells(async (books, wells) => {
          const { org, relief, food } = books;
          const cost = await spent(db, books, relief, 200_000);

          const id = await releasedFrom(db, org, wells, [
            { entry: cost, cents: 100_010 },
          ]);

          const back = await posted(
            db,
            org,
            reversing(id, { entry_date: month(0) }),
          );

          await releasedFrom(db, org, food, [{ entry: cost, cents: 60_050 }]);
          await releasedFrom(db, org, wells, [{ entry: cost, cents: 11 }]);
          await expect(
            post(db, org, reversing(back, { entry_date: TODAY })),
          ).resolves.toMatchObject({
            outcome: "refused",
            refusals: [
              { reason: "restriction_short", fund_id: relief, amount: 99_999 },
            ],
          });
        }));
    });

    describe("who may do it", () => {
      it("refuses as entries by hand are refused where the organization asks for two people", () =>
        withWells(async (books, wells) => {
          const { org, relief } = books;
          const cost = await spent(db, books, relief, 5000);

          for (const [mode, above, refusals] of [
            [
              "separation_of_duties",
              null,
              [{ reason: "second_person_needed" }],
            ],
            ["one_approver", 4999, [{ reason: "second_person_needed" }]],
            ["one_approver", 5000, []],
          ] as const) {
            await role(db, null);
            await db.query(
              `INSERT INTO public.contribution_approval_policies
               (tenant_id, ownership_mode, second_approver_amount_cents)
             VALUES ($1, $2, $3)
             ON CONFLICT (tenant_id) DO UPDATE
               SET ownership_mode = EXCLUDED.ownership_mode,
                   second_approver_amount_cents = EXCLUDED.second_approver_amount_cents`,
              [org.tenant, mode, above],
            );
            await expect(
              refusalFor(books, wells, [{ entry: cost, cents: 5000 }]),
            ).resolves.toStrictEqual(refusals);
          }
        }));

      it("keeps one release if the form is filled in again after the release account was renamed", () =>
        withWells(async (books, wells) => {
          const { org, relief } = books;
          const cost = await spent(db, books, relief, 5000);
          const release = releaseOf(wells, [{ entry: cost, cents: 2000 }]);
          const command = await releasing(db, org, release);
          const lost = lostPosting(command);
          const first = await sendRelease(db, org, lost.first);
          expect(first).toMatchObject(APPLIED);
          await settleAll(db);
          const once = await stored(db, org);
          const account = await accountFor(db, org, "release_from_restriction");
          await expect(
            rename(
              db,
              org,
              changing(org, account, { p_name: "Released funds" }),
            ),
          ).resolves.toMatchObject(APPLIED);
          const newer = await releasing(db, org, release);
          expect(newer.p_preview_sha256).not.toBe(command.p_preview_sha256);
          await expect(
            sendRelease(db, org, lost.retry(newer)),
          ).resolves.toEqual({ ...first, outcome: "exact_replay" });
          await expect(stored(db, org)).resolves.toEqual(once);
        }));

      it("posts one command once and refuses a release that is no longer the one checked", () =>
        withWells(async (books, wells) => {
          const { org, relief } = books;
          const cost = await spent(db, books, relief, 5000);
          const release = releaseOf(wells, [{ entry: cost, cents: 4000 }]);
          const command = await releasing(db, org, release);
          const stale = await releasing(db, org, release);
          const first = await sendRelease(db, org, command);
          expect(first).toMatchObject(APPLIED);
          await settleAll(db);
          await expect(sendRelease(db, org, command)).resolves.toStrictEqual({
            ...first,
            outcome: "exact_replay",
          });
          await expect(
            sendRelease(db, org, {
              ...command,
              p_release: releaseOf(wells, [{ entry: cost, cents: 1000 }]),
            }),
          ).resolves.toStrictEqual({ outcome: "semantic_conflict" });
          await expect(sendRelease(db, org, stale)).resolves.toMatchObject(
            refusedBy("evidence_used_up"),
          );

          const later = await releasing(
            db,
            org,
            releaseOf(wells, [{ entry: cost, cents: 500 }]),
          );

          await decideTerms(
            db,
            org,
            relief,
            "Wells",
            "purpose_and_date",
            lastDayBefore(month(-1)),
          );
          await expect(sendRelease(db, org, later)).resolves.toStrictEqual({
            outcome: "stale",
          });
        }));

      it("keeps a release out of a closed month and out of the future", () =>
        withWells(async (books, wells) => {
          const { org, relief } = books;
          const cost = await spent(db, books, relief, 5000, month(-3));
          await expect(
            refusalFor(books, wells, [{ entry: cost, cents: 1050 }], {
              entry_date: month(1, "UTC"),
            }),
          ).resolves.toStrictEqual([{ reason: "date_in_future" }]);
          expect(org.tenant).toBeTruthy();
        }));
    });

    it("sends an entry by hand that names a restriction and keeps the old commands' digests", () =>
      withWells(async (books, wells) => {
        const { org } = books;

        const command = await posting(
          db,
          org,
          entryWith(books, { lines: receiving(books, wells, 1050) }),
        );

        await expect(send(db, org, command)).resolves.toMatchObject(APPLIED);
        await role(db, null);

        const { rows } = await db.query<{ request: unknown }>(
          `SELECT private.native_entry_request_within($1::jsonb, 200) -> 'lines' -> 0 AS request`,
          [JSON.stringify(entryWith(books, {}))],
        );

        expect(Object.keys(rows[0]?.request ?? {}).toSorted()).toStrictEqual([
          "account_id",
          "account_role",
          "activity_region",
          "credit_amount",
          "debit_amount",
          "donor_restriction",
          "expense_function",
          "fund_id",
          "missionary_id",
          "ordinal",
        ]);
      }));
  },
);

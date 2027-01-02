import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type { JsonObject } from "@asym/database/types";

import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  SETTLE_RESTRICTIONS,
  line,
  listEntries,
  plant,
  posted,
  posting,
  send,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import {
  START,
  begun,
  desk,
  lastDay,
  match,
  settle,
  sharesOf,
  together,
  listed as linesIn,
  shown as reconciliationOf,
} from "./bank-reconciliation-harness";
import { accountFor, addFund, auditsOf } from "./chart-of-accounts-harness";
import {
  askTransfers,
  free,
  moved,
  movedKey,
  previewTransfer,
  sendTransfer,
  transferOf,
  transferring,
} from "./fund-transfers-harness";
import { transferScene } from "./fund-transfers-scene";
import { sha256 } from "./native-books-harness";
import { rowsIn } from "./openings-harness";
import {
  FOOD_CENTS,
  WITH,
  centsHeld,
  decideTerms,
  dueIn,
  entryWith,
  heldIn,
  linesOf,
  received,
  receiving,
  refusalsOf,
  releaseOf,
  releasedFrom,
  restrictionBooks,
  settleAll,
  spent,
} from "./restrictions-harness";
import type { Restriction } from "./restrictions-harness";

const TODAY = month(0);

const APPLIED = { outcome: "applied" };

const WITHOUT = "without_donor_restrictions";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-3702: money moves between Funds", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const { withWells, refusals, interest, sums } = transferScene(db);

  describe("a move", () => {
    it("takes the restriction along and changes nothing for the entity", () =>
      withWells(async ({ books, wells, other, there }) => {
        const { org, relief, bank, food } = books;
        const before = await sums(books);
        const transfer = transferOf(books, wells, other, 40_000);
        const shown = await previewTransfer(db, org, transfer);
        expect(shown).toMatchObject({
          outcome: "found",
          amount: 40_000,
          refusals: [],
          funds: [
            { fund_id: relief, debit_amount: 40_000, credit_amount: 40_000 },
            { fund_id: other, debit_amount: 40_000, credit_amount: 40_000 },
          ],
        });
        const id = await moved(db, org, transfer);
        await expect(linesOf(db, id)).resolves.toMatchObject([
          {
            account_role: "fund_transfer",
            debit: 40_000,
            fund_id: relief,
            donor_restriction: WITH,
            restriction_key: wells.key,
          },
          {
            account_role: "bank",
            credit: 40_000,
            fund_id: relief,
            donor_restriction: "not_applicable",
          },
          {
            account_role: "bank",
            debit: 40_000,
            fund_id: other,
            donor_restriction: "not_applicable",
          },
          {
            account_role: "fund_transfer",
            credit: 40_000,
            fund_id: other,
            donor_restriction: WITH,
            restriction_key: `fund:${relief}:${wells.key}`,
          },
        ]);
        await expect(sums(books)).resolves.toStrictEqual(before);
        await expect(sums(books, other)).resolves.toStrictEqual([
          {
            account_role: "bank",
            donor_restriction: "not_applicable",
            net: 40_000,
          },
          {
            account_role: "fund_transfer",
            donor_restriction: WITH,
            net: -40_000,
          },
        ]);
        await expect(centsHeld(db, org, wells)).resolves.toBe(60_010);
        await expect(centsHeld(db, org, food)).resolves.toBe(FOOD_CENTS);
        await expect(heldIn(db, org, there)).resolves.toMatchObject({
          held: 40_000,
          restricted: true,
          ends_by: "purpose",
          ends_on: null,
        });

        const audits = await auditsOf(
          db,
          org.tenant,
          "accounting_entry_posted",
        );

        expect(audits.at(-1)).toMatchObject({
          resource_id: id,
          details: {
            origin: "fund_transfer",
            amount: 40_000,
            same_terms: true,
          },
        });
        expect(bank.id).toBeTruthy();
      }));

    it("shows its own amount once in the list and can be found by where it came from", () =>
      withWells(async ({ books, wells, other }) => {
        const { org } = books;

        const id = await moved(
          db,
          org,
          transferOf(books, wells, other, 40_000),
        );

        const listed = await listEntries(db, org, {
          p_origin: "fund_transfer",
        });

        expect(rowsIn(listed.entries)).toMatchObject([
          { entry_id: id, origin: "fund_transfer", amount: 40_000 },
        ]);
      }));

    it("of money without a restriction asks nothing about terms", () =>
      withWells(async ({ books }) => {
        const { org, general } = books;
        const bare = await addFund(db, org);

        const transfer = transferOf(books, free(general), bare, 25_001, {
          same_terms: true,
        });

        await expect(refusals(books, transfer)).resolves.toStrictEqual([]);
        const id = await moved(db, org, transfer);
        await expect(linesOf(db, id)).resolves.toMatchObject([
          { donor_restriction: WITHOUT, restriction_key: null, debit: 25_001 },
          { account_role: "bank" },
          { account_role: "bank" },
          { donor_restriction: WITHOUT, restriction_key: null, credit: 25_001 },
        ]);

        const [audit] = (
          await auditsOf(db, org.tenant, "accounting_entry_posted")
        ).slice(-1);

        expect(readRow(audit?.details)).not.toHaveProperty("same_terms");
      }));

    it("leaves the bank account as it is: its two lines go with each other in the reconciliation", () =>
      inTx(db, async () => {
        const { org, general, relief, ledger, bank } = await desk(db);

        const entry = await moved(
          db,
          org,
          transferOf({ bank: ledger }, free(general), relief, 5000, {
            entry_date: month(START),
          }),
        );

        const id = await begun(db, org, bank, {
          end_date: lastDay(START),
          closing_balance: 1_000_000,
          opening_balance: 1_000_000,
        });

        const { figures } = await reconciliationOf(db, org, id);

        expect(sharesOf(figures)).toStrictEqual({
          [general]: 695_000,
          [relief]: 305_000,
        });

        const lines = (await linesIn(db, org, id, "books")).map((one) => ({
          entry: readText(one.entry_id),
          ordinal: readInteger(one.ordinal),
          cents: readInteger(one.amount),
        }));

        expect(lines).toHaveLength(2);
        expect(
          new Map(lines.map(({ entry: of, cents }) => [cents, of])),
        ).toStrictEqual(
          new Map([
            [-5000, entry],
            [5000, entry],
          ]),
        );

        await expect(
          match(db, org, id, [together([], lines)]),
        ).resolves.toMatchObject(APPLIED);
        await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
          APPLIED,
        );
      }));

    it("goes on to a third Fund under the first donors' terms, and home to its first key", () =>
      withWells(async ({ books, wells, other, there }) => {
        const { org, relief } = books;
        const third = await addFund(db, org);
        await decideTerms(db, org, third, "Water for all", "purpose");
        await moved(db, org, transferOf(books, wells, other, 40_000));
        await moved(db, org, transferOf(books, there, third, 30_000));
        await expect(
          centsHeld(db, org, { fund: third, key: there.key }),
        ).resolves.toBe(30_000);
        await expect(centsHeld(db, org, there)).resolves.toBe(10_000);

        const home = transferOf(
          books,
          { fund: third, key: there.key },
          relief,
          30_000,
          { same_terms: false },
        );

        await expect(refusals(books, home)).resolves.toStrictEqual([]);
        await moved(db, org, home);
        await expect(centsHeld(db, org, wells)).resolves.toBe(90_010);
        await expect(
          centsHeld(db, org, { fund: third, key: there.key }),
        ).resolves.toBe(0);
      }));

    it("keeps the key of a line of the opening, away and back", () =>
      withWells(async ({ books, other }) => {
        const { org, relief, food } = books;
        const asked = transferOf(books, food, other, 20_000);
        await expect(
          refusals(books, { ...asked, same_terms: false }),
        ).resolves.toStrictEqual([{ reason: "terms_not_compared" }]);
        await moved(db, org, asked);
        const away = { fund: other, key: food.key };
        await expect(heldIn(db, org, away)).resolves.toMatchObject({
          held: 20_000,
          ends_by: "purpose",
        });
        await moved(db, org, transferOf(books, away, relief, 20_000));
        await expect(centsHeld(db, org, food)).resolves.toBe(FOOD_CENTS);

        const audits = await auditsOf(
          db,
          org.tenant,
          "accounting_entry_posted",
        );

        expect(
          audits
            .slice(-2)
            .map(({ details }) => readRow(details).same_terms ?? null),
        ).toStrictEqual([true, null]);
      }));
  });

  describe("the terms", () => {
    it("have to end in the same way and on the same day in the other Fund", () =>
      withWells(async ({ books, wells }) => {
        const { org, relief } = books;
        const differ = [{ reason: "fund_terms_differ" }];
        const target = await addFund(db, org);

        const asking = async (from: Restriction) =>
          await refusals(books, transferOf(books, from, target, 1050));

        await expect(asking(wells)).resolves.toStrictEqual(differ);
        await decideTerms(db, org, target, "Kept for good", "never");
        await expect(asking(wells)).resolves.toStrictEqual(differ);
        await decideTerms(db, org, target, "By May", "date", "2030-05-31");
        await expect(asking(wells)).resolves.toStrictEqual(differ);
        await role(db, null);
        await db.query(
          `INSERT INTO private.accounting_terms_decisions
             (tenant_id, legal_entity_id, fund_id, terms_key, version, replaces_version,
              read_from_line_id, donor_restriction, support_condition, held_as, reason,
              decided_at, decided_by, decided_by_assignment_id, command_id, ends_by)
           SELECT tenant_id, legal_entity_id, fund_id, 'missionary:' || terms_key, 1, 0,
                  read_from_line_id, donor_restriction, support_condition, held_as, reason,
                  clock_timestamp(), decided_by, decided_by_assignment_id, gen_random_uuid(),
                  'purpose'
             FROM private.accounting_terms_decisions
            WHERE tenant_id = $1 AND fund_id = $2 AND ends_by = 'never'`,
          [org.tenant, target],
        );
        await expect(asking(wells)).resolves.toStrictEqual(differ);

        const dated = await decideTerms(
          db,
          org,
          relief,
          "Until May",
          "date",
          "2030-05-31",
        );

        const later = await decideTerms(
          db,
          org,
          relief,
          "Until June",
          "date",
          "2030-06-30",
        );

        const may = await received(db, books, dated, 5000);
        await posted(
          db,
          org,
          entryWith(books, {
            entry_date: month(-3),
            reason: "Second gift, restricted until June.",
            lines: receiving(books, later, 5000),
            separate: [may],
          }),
        );
        await expect(asking(dated)).resolves.toStrictEqual([]);
        await expect(asking(later)).resolves.toStrictEqual(differ);
        await decideTerms(db, org, target, "Wells of the south", "purpose");
        await expect(asking(wells)).resolves.toStrictEqual([]);
      }));

    it("may be those of a line of the opening in the other Fund", () =>
      inTx(db, async () => {
        const books = await restrictionBooks(db);
        const { org, relief } = books;
        const from = await addFund(db, org);
        const meals = await decideTerms(db, org, from, "Meals", "purpose");
        const mealGift = await received(db, books, meals, 5000);
        await expect(
          refusals(books, transferOf(books, meals, relief, 5000)),
        ).resolves.toStrictEqual([]);

        const kept = await decideTerms(db, org, from, "Kept", "never");
        await posted(
          db,
          org,
          entryWith(books, {
            entry_date: month(-3),
            reason: "A second donor gave for the endowment.",
            lines: receiving(books, kept, 5000),
            separate: [mealGift],
          }),
        );
        await expect(
          refusals(books, transferOf(books, kept, relief, 5000)),
        ).resolves.toStrictEqual([{ reason: "fund_terms_differ" }]);
      }));

    it("do not count in the other Fund when they came with somebody else's money", () =>
      withWells(async ({ books, wells, other }) => {
        const { org, relief } = books;
        const target = await addFund(db, org);
        await moved(db, org, transferOf(books, wells, other, 5000));
        const kept = await decideTerms(db, org, relief, "Kept", "never");
        await received(db, books, kept, 5000);
        await decideTerms(db, org, other, "Kept there", "never");
        await moved(db, org, transferOf(books, kept, other, 5000));
        await decideTerms(db, org, target, "Kept as well", "never");
        await moved(
          db,
          org,
          transferOf(books, { fund: other, key: movedKey(kept) }, target, 5000),
        );
        await expect(
          refusals(books, transferOf(books, wells, target, 1050)),
        ).resolves.toStrictEqual([{ reason: "fund_terms_differ" }]);
      }));

    it("need a decision, and a person who compared them", () =>
      withWells(async ({ books, wells, other }) => {
        const { org, relief } = books;
        const unclear = await decideTerms(db, org, relief, "Unclear", null);
        await received(db, books, unclear, 5000);
        await expect(
          refusals(books, transferOf(books, unclear, other, 1050)),
        ).resolves.toStrictEqual([{ reason: "end_not_decided" }]);

        const asked = transferOf(books, wells, other, 1050, {
          same_terms: false,
        });

        await expect(refusals(books, asked)).resolves.toStrictEqual([
          { reason: "terms_not_compared" },
        ]);
        await expect(
          sendTransfer(db, org, await transferring(db, org, asked)),
        ).resolves.toMatchObject({
          outcome: "refused",
          reason: "terms_not_compared",
        });
        await role(db, null);
        await db.query(
          `INSERT INTO private.accounting_terms_decisions
             (tenant_id, legal_entity_id, fund_id, terms_key, version, replaces_version,
              read_from_line_id, donor_restriction, support_condition, held_as, reason,
              decided_at, decided_by, decided_by_assignment_id, command_id)
           SELECT tenant_id, legal_entity_id, fund_id, terms_key, version + 1, version,
                  read_from_line_id, $3, support_condition, held_as, reason,
                  clock_timestamp(), decided_by, decided_by_assignment_id, gen_random_uuid()
             FROM private.accounting_terms_decisions WHERE tenant_id = $1 AND terms_key = $2`,
          [org.tenant, wells.key, WITHOUT],
        );
        await expect(
          refusals(books, transferOf(books, wells, other, 1050)),
        ).resolves.toStrictEqual([{ reason: "terms_do_not_restrict" }]);
      }));

    it("are compared by somebody who may decide donor terms", () =>
      withWells(async ({ books, wells, other }) => {
        const { general } = books;
        await role(db, null);

        const { rows } = await db.query<{ text: string }>(
          "SELECT pg_get_functiondef('authz.assignment_capabilities(uuid)'::regprocedure) AS text",
        );

        const text = readText(rows[0]?.text);
        const right = "('staff_finance', 'accounting.confirm_policy'),";
        expect(text).toContain(right);
        await db.query(text.replace(right, ""));
        await expect(
          refusals(books, transferOf(books, wells, other, 1050)),
        ).resolves.toStrictEqual([{ reason: "terms_need_decider" }]);
        await expect(
          refusals(books, transferOf(books, free(general), other, 1050)),
        ).resolves.toStrictEqual([]);
      }));

    it("are compared by somebody who signed in again just now, and nothing else asks for that", () =>
      withWells(async ({ books, wells, other, there }) => {
        const { org, general } = books;
        await interest(books, general, 1050);

        const sent = async (transfer: JsonObject, proof: "missing" | "old") =>
          await askTransfers(
            db,
            org.finance,
            "post_fund_transfer",
            await transferring(db, org, transfer),
            proof,
          );

        const compared = transferOf(books, wells, other, 1050);

        for (const proof of ["missing", "old"] as const) {
          await expect(sent(compared, proof), proof).resolves.toMatchObject({
            data: null,
            error: { code: "42501", hint: "FRESH_PROOF_REQUIRED" },
          });
        }

        await expect(heldIn(db, org, there)).rejects.toThrow(
          "Expected the restriction",
        );
        await moved(db, org, compared);

        for (const transfer of [
          transferOf(books, free(general), other, 1050),
          transferOf(books, there, wells.fund, 1050, { same_terms: false }),
        ]) {
          await expect(sent(transfer, "old")).resolves.toMatchObject({
            data: APPLIED,
            error: null,
          });
          await settleAll(db);
        }
      }));

    it("of money toward missionaries don't say whose it is, so it stays", () =>
      withWells(async ({ books, other }) => {
        const { org, relief } = books;
        await role(db, null);

        await db.query(
          `INSERT INTO private.accounting_terms_decisions
             (tenant_id, legal_entity_id, fund_id, terms_key, version, replaces_version,
              read_from_line_id, donor_restriction, support_condition, held_as, reason,
              decided_at, decided_by, decided_by_assignment_id, command_id, ends_by)
           SELECT tenant_id, legal_entity_id, fund_id, 'missionary:' || terms_key, 1, 0,
                  read_from_line_id, donor_restriction, support_condition, held_as, reason,
                  clock_timestamp(), decided_by, decided_by_assignment_id, gen_random_uuid(), ends_by
             FROM private.accounting_terms_decisions WHERE tenant_id = $1 AND fund_id = $2`,
          [org.tenant, relief],
        );
        const toward = { fund: relief, key: `missionary:${sha256("Wells")}` };
        await received(db, books, toward, 5000);
        await expect(
          refusals(books, transferOf(books, toward, other, 1050)),
        ).resolves.toStrictEqual([{ reason: "missionary_money_stays" }]);
      }));

    it("go with the money: the other Fund releases it for its own expense, and a new decision counts there", () =>
      withWells(async ({ books, wells, other, there }) => {
        const { org, relief } = books;
        await moved(db, org, transferOf(books, wells, other, 40_000));
        const cost = await spent(db, books, other, 15_000, TODAY);
        await expect(dueIn(db, org, other)).resolves.toMatchObject([
          { key: there.key, entry: cost, cents: 15_000 },
        ]);
        await releasedFrom(db, org, there, [{ entry: cost, cents: 15_000 }]);
        await expect(centsHeld(db, org, there)).resolves.toBe(25_000);
        await decideTerms(db, org, relief, "Wells", "never");
        await expect(
          refusalsOf(db, org, releaseOf(there, [{ entry: cost, cents: 1000 }])),
        ).resolves.toStrictEqual([{ reason: "restriction_never_ends" }]);
      }));
  });

  it("is refused by the database itself when it loses its shape or its restriction, from its owner too", () =>
    withWells(async ({ books, wells, other, there }) => {
      const { org, relief, bank, general } = books;
      const account = await accountFor(db, org, "fund_transfer");

      const second = readText(
        readRow(
          (
            await db.query(
              `INSERT INTO private.accounting_accounts (tenant_id, legal_entity_id,
                 native_preparation, account_id, account_role, number, name, revision, changed_at,
                 changed_by)
               SELECT tenant_id, legal_entity_id, native_preparation, gen_random_uuid(),
                      account_role, '1001', 'Savings', 1, changed_at, changed_by
                 FROM private.accounting_accounts WHERE account_id = $1
               RETURNING account_id`,
              [bank.id],
            )
          ).rows[0],
        ).account_id,
      );

      type Changed = {
        out?: JsonObject;
        paid?: JsonObject;
        got?: JsonObject;
        in?: JsonObject;
        origin?: string;
      };

      const planted = async (changed: Changed = {}, cents = 5000) => {
        await db.query("SAVEPOINT one");

        const answer = await plant(db, org, {
          preparation: 2,
          origin: changed.origin ?? "fund_transfer",
          date: TODAY,
          lines: [
            {
              account,
              fund: relief,
              debit: cents,
              restriction: WITH,
              key: wells.key,
              ...changed.out,
            },
            { account: bank, fund: relief, credit: cents, ...changed.paid },
            { account: bank, fund: other, debit: cents, ...changed.got },
            {
              account,
              fund: other,
              credit: cents,
              restriction: WITH,
              key: there.key,
              ...changed.in,
            },
          ],
        });

        const settled = answer.ok
          ? await attempt(db, SETTLE_RESTRICTIONS)
          : answer;

        await db.query("ROLLBACK TO SAVEPOINT one");
        await db.query("SET CONSTRAINTS ALL DEFERRED");

        return settled.ok ? "kept" : settled.message;
      };

      const unmarked = { restriction: WITHOUT, key: null };

      for (const mode of ["origin", "replica"]) {
        await db.query(
          "SELECT set_config('session_replication_role', $1, true)",
          [mode],
        );
        await expect(planted()).resolves.toBe("kept");
        await expect(planted({ out: unmarked, in: unmarked })).resolves.toBe(
          "kept",
        );

        for (const changed of [
          { in: unmarked },
          { out: unmarked },
          { in: { key: wells.key } },
          { in: { key: `fund:${general}:${wells.key}` } },
          {
            out: { key: `missionary:${wells.key}` },
            in: { key: `fund:${relief}:missionary:${wells.key}` },
          },
          { got: { account: { id: second, accountRole: "bank" } } },
          { got: { fund: relief }, in: { fund: relief } },
        ]) {
          await expect(planted(changed), JSON.stringify(changed)).resolves.toBe(
            "accounting_transfer_malformed",
          );
        }

        await expect(planted({ origin: "by_hand" })).resolves.toBe(
          "accounting_entry_role_refused",
        );
        await expect(planted({}, 100_011)).resolves.toBe(
          "accounting_restriction_overdrawn",
        );
        await expect(
          planted({
            out: { key: sha256("nobody gave under this") },
            in: { key: `fund:${relief}:${sha256("nobody gave under this")}` },
          }),
        ).resolves.toBe("accounting_entry_restriction_unknown");
      }
    }));

  it("keeps one command of an entry by hand as it was", () =>
    withWells(async ({ books, wells }) => {
      const { org } = books;

      const command = await posting(
        db,
        org,
        entryWith(books, {
          lines: [
            line(books.bank, wells.fund, "debit", 1050),
            line(books.income, wells.fund, "credit", 1050, {
              donor_restriction: WITH,
              restriction_key: wells.key,
            }),
          ],
        }),
      );

      await expect(send(db, org, command)).resolves.toMatchObject(APPLIED);
      await role(db, null);

      const { rows } = await db.query<{ request: unknown }>(
        "SELECT private.native_entry_request_within($1::jsonb, 200) AS request",
        [JSON.stringify(command.p_entry)],
      );

      expect(rows[0]?.request).not.toHaveProperty("same_terms");
    }));
});

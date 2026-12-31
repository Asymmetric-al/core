import { randomUUID } from "node:crypto";
import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import {
  addAccount,
  bankRow,
  listOf,
  read,
} from "../issue-1086/bank-evidence-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import {
  applied,
  bankId,
  begun,
  callReconciliation,
  day,
  imported,
  kept,
  lastDay,
  linking,
  listed,
  listing,
  match,
  matching,
  moved,
  overview,
  sample,
  saving,
  send,
  settle,
  settling,
  shown,
  together,
  workOf,
} from "./bank-reconciliation-harness";
import type { Desk, Statement } from "./bank-reconciliation-harness";
import {
  accountFor,
  accountsOf,
  adding,
  asGuard,
  auditsOf,
  change,
  changing,
  retiring,
} from "./chart-of-accounts-harness";
import { rowsIn } from "./openings-harness";
import {
  APPLIED,
  INVALID,
  NOT_FOUND,
  STALE,
  atDeskOn,
  finishedOn,
  oneMonthOn,
  refused,
  saveOn,
} from "./bank-reconciliation-rules-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-3702: the rules of a reconciliation", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const atDesk = (run: (books: Desk) => Promise<void>) => atDeskOn(db, run);

  const save = (
    books: Desk,
    statement: Statement,
    work: { id: string; revision: number } | null = null,
  ) => saveOn(db, books, statement, work);

  const oneMonth = (books: Desk, offset = -4) => oneMonthOn(db, books, offset);

  const finished = (books: Desk, offset = -4) => finishedOn(db, books, offset);

  describe("the account of the books", () => {
    it("is one bank account's own, of the role bank and of these books", async () => {
      await atDesk(async ({ org, ledger, other, bank }) => {
        const second = await addAccount(db, org, { p_label: "Savings" });

        const euro = await addAccount(db, org, {
          p_label: "Euro",
          p_currency: "eur",
        });

        const link = async (from: string, to: string | null, revision = 0) =>
          await send(
            db,
            org,
            "link_bank_ledger",
            linking(org, from, to, revision),
          );

        await expect(link(second, ledger.id)).resolves.toEqual(
          refused("account_taken"),
        );
        await expect(link(second, other.id)).resolves.toEqual(
          refused("account_not_bank"),
        );
        await expect(link(euro, ledger.id)).resolves.toEqual(
          refused("currency_not_supported"),
        );
        await expect(link(second, randomUUID())).resolves.toEqual(NOT_FOUND);
        await expect(link(bank, null)).resolves.toEqual(STALE);

        for (const [reason, code] of [
          ["  ", "reason_missing"],
          ["x".repeat(501), "reason_too_long"],
        ] as const) {
          await expect(
            send(
              db,
              org,
              "link_bank_ledger",
              linking(org, bank, null, 1, { p_reason: reason }),
            ),
          ).resolves.toEqual(refused(code));
        }

        await expect(link(bank, null, 1)).resolves.toMatchObject(APPLIED);
        await expect(link(second, ledger.id)).resolves.toMatchObject(APPLIED);
        await role(db, null);

        const byTheOwner = async (revision: number, account: string | null) =>
          await attempt(
            db,
            `INSERT INTO private.bank_ledger_links
             SELECT tenant_id, legal_entity_id, bank_account_id, currency, $3,
                    native_preparation, $4, reason, changed_at, changed_by,
                    changed_by_assignment_id, gen_random_uuid()
               FROM private.bank_ledger_links
              WHERE tenant_id = $1 AND bank_account_id = $2 AND revision = 1`,
            [org.tenant, bank, revision, account],
          );

        await expect(byTheOwner(3, ledger.id)).resolves.toMatchObject({
          ok: false,
          message:
            "bank_ledger_links: the account belongs to another bank account",
        });
        await expect(byTheOwner(3, other.id)).resolves.toMatchObject({
          ok: false,
          message:
            "bank_ledger_links: the account is no bank account of these books",
        });
        await expect(byTheOwner(4, null)).resolves.toMatchObject({
          ok: false,
          message: "bank_ledger_links: a link counts its changes",
        });
        await expect(byTheOwner(3, null)).resolves.toMatchObject({ ok: true });
      });
    });

    it("keeps why it was chosen, and takes a repeat only with the same reason", async () => {
      await atDesk(async ({ org, bank }) => {
        const command = linking(org, bank, null, 1, {
          p_reason: "The wrong account.",
        });

        await expect(
          send(db, org, "link_bank_ledger", command),
        ).resolves.toMatchObject(APPLIED);
        await expect(
          send(db, org, "link_bank_ledger", {
            ...command,
            p_reason: "Something else.",
          }),
        ).resolves.toEqual({ outcome: "semantic_conflict" });

        const reasons = (
          await auditsOf(db, org.tenant, "bank_ledger_linked")
        ).map((one) => readRow(one.details).reason);

        expect(reasons).toHaveLength(2);
        expect(reasons).toContain("The wrong account.");
      });
    });

    it("can be corrected until something is finished, and drops the unfinished work", async () => {
      await atDesk(async (books) => {
        const { org, bank, ledger } = books;
        await change(
          db,
          org,
          adding(org, {
            p_chart_role: "bank",
            p_number: "1010",
            p_name: "Second bank",
          }),
        );
        const { id } = await oneMonth(books);

        const command = linking(org, bank, null, 1);
        await expect(
          send(db, org, "link_bank_ledger", command),
        ).resolves.toMatchObject(APPLIED);
        await expect(
          send(db, org, "link_bank_ledger", command),
        ).resolves.toMatchObject({ outcome: "exact_replay", revision: 2 });
        await expect(shown(db, org, id)).resolves.toEqual(NOT_FOUND);
        expect((await kept(db, org.tenant))[3]).toBe(0);

        await applied(
          db,
          org,
          "link_bank_ledger",
          linking(org, bank, ledger.id, 2),
        );

        const again = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 10_000,
        });

        const entry = rowsIn(
          (
            await send(
              db,
              org,
              "read_bank_reconciliation_list",
              listing(org, again, "books"),
            )
          ).items,
        )[0];

        await match(db, org, again, [
          together(
            [await bankId(db, org, again, "Gift A")],
            [{ entry: readText(entry?.entry_id) }],
          ),
        ]);
        await expect(settle(db, org, again, "finish")).resolves.toMatchObject(
          APPLIED,
        );
        await expect(
          send(db, org, "link_bank_ledger", linking(org, bank, null, 3)),
        ).resolves.toEqual(refused("link_is_used"));
      });
    });
  });

  describe("the account in the chart, while a bank account is linked to it", () => {
    const withoutEntries = async ({ org, bank }: Desk) => {
      await change(db, org, adding(org));

      const id = await begun(db, org, bank, {
        end_date: lastDay(-4),
        closing_balance: 0,
      });

      await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
        APPLIED,
      );

      return id;
    };

    const inTheChart = async ({ org, ledger }: Desk) =>
      (await accountsOf(db, org)).find((one) => one.account_id === ledger.id);

    const labelOf = async ({ org, bank }: Desk) =>
      rowsIn((await overview(db, org)).bank_accounts).find(
        (one) => one.bank_account_id === bank,
      )?.label;

    it("keeps its role without a single entry, until the link is changed", async () => {
      await atDesk(async (books) => {
        const { org, bank } = books;
        const id = await withoutEntries(books);
        const account = await accountFor(db, org, "bank");
        expect(account.id).toBe(books.ledger.id);

        const move = async (extra: JsonObject = {}) =>
          await change(
            db,
            org,
            changing(org, account, { p_chart_role: "other_asset", ...extra }),
          );

        await expect(move()).resolves.toEqual(refused("role_is_fixed"));
        await expect(inTheChart(books)).resolves.toMatchObject({
          role_is_fixed: true,
          fixed_by_bank_account: await labelOf(books),
        });
        await role(db, null);
        await expect(
          attempt(
            db,
            `UPDATE private.accounting_accounts
                SET account_role = 'other_asset', revision = revision + 1
              WHERE account_id = $1`,
            [account.id],
          ),
        ).resolves.toMatchObject({
          code: "23514",
          message:
            "accounting_accounts: the role of a used or retired account never changes",
        });
        await expect(
          move({ p_chart_role: "bank", p_name: "Operating account" }),
        ).resolves.toMatchObject(APPLIED);

        await settle(db, org, id, "reopen");
        await expect(move({ p_expected_revision: 2 })).resolves.toEqual(
          refused("role_is_fixed"),
        );
        await applied(db, org, "link_bank_ledger", linking(org, bank, null, 1));
        await expect(inTheChart(books)).resolves.toMatchObject({
          role_is_fixed: false,
          fixed_by_bank_account: null,
        });
        await expect(move({ p_expected_revision: 2 })).resolves.toMatchObject(
          APPLIED,
        );
      });
    });

    it("names no bank account where an entry or its retirement fixes the role too", async () => {
      await atDesk(async (books) => {
        const { org, general } = books;
        await change(db, org, adding(org));
        await moved(db, books, general, day(-4, 5), 10_000);
        await expect(inTheChart(books)).resolves.toMatchObject({
          role_is_fixed: true,
          fixed_by_bank_account: null,
        });
      });
      await atDesk(async (books) => {
        const { org } = books;
        await change(db, org, adding(org));
        await change(db, org, retiring(org, await accountFor(db, org, "bank")));
        await expect(inTheChart(books)).resolves.toMatchObject({
          role_is_fixed: true,
          fixed_by_bank_account: null,
        });
      });
    });

    it("can be retired, and its reconciliations still count and go on", async () => {
      await atDesk(async (books) => {
        const { org, bank, ledger } = books;
        const id = await withoutEntries(books);
        await expect(
          change(db, org, retiring(org, await accountFor(db, org, "bank"))),
        ).resolves.toMatchObject(APPLIED);

        const through = async (offset: number) =>
          await asGuard(db, org.tenant, async () =>
            readText(
              (
                await db.query<{ status: string }>(
                  `SELECT status FROM private.account_reconciled_through_month($1, $2, $3, $4)`,
                  [org.tenant, org.entity, ledger.id, month(offset)],
                )
              ).rows[0]?.status,
            ),
          );

        await expect(through(-4)).resolves.toBe("reconciled");
        await settle(db, org, id, "reopen");
        await expect(through(-4)).resolves.toBe("not_reconciled");
        await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
          APPLIED,
        );

        const next = await begun(db, org, bank, {
          end_date: lastDay(-3),
          closing_balance: 0,
        });

        await expect(settle(db, org, next, "finish")).resolves.toMatchObject(
          APPLIED,
        );
        await expect(through(-3)).resolves.toBe("reconciled");
      });
    });
  });

  describe("the statement", () => {
    it("ends after the one before it, not in the future, and leaves no gap", async () => {
      await atDesk(async (books) => {
        const { org } = books;

        const today = new Date(
          `${readText((await overview(db, org)).today)}T00:00:00Z`,
        );

        today.setUTCDate(today.getUTCDate() + 1);
        const tomorrow = today.toISOString().slice(0, 10);

        for (const [date, reason] of [
          [day(-5, 28), "end_date_too_early"],
          [tomorrow, "end_date_in_future"],
        ] as const) {
          await expect(
            save(books, { end_date: date, closing_balance: 0 }),
          ).resolves.toEqual(refused(reason));
        }

        const first = await finished(books);
        await expect(
          save(books, { end_date: lastDay(-4), closing_balance: 0 }),
        ).resolves.toEqual(refused("end_date_too_early"));

        const next = await begun(db, org, books.bank, {
          end_date: lastDay(-3),
          closing_balance: 10_000,
        });

        expect((await shown(db, org, next)).figures).toMatchObject({
          starts_on: day(-3, 1),
          balance_before: 10_000,
          refusals: [],
        });
        await expect(
          save(books, { end_date: lastDay(-2), closing_balance: 0 }),
        ).resolves.toEqual(refused("earlier_not_finished"));
        await expect(
          settle(db, org, first.id, "reopen"),
        ).resolves.toMatchObject(APPLIED);
        await expect(settle(db, org, next, "finish")).resolves.toMatchObject(
          refused("earlier_not_finished"),
        );
        await expect(
          save(
            books,
            { end_date: lastDay(-3), closing_balance: 10_000 },
            await workOf(db, org, first.id),
          ),
        ).resolves.toEqual(refused("end_date_after_next"));
      });
    });

    it("asks books that started from nothing for no opening, and books with one for it", async () => {
      await atDesk(async (books) => {
        await expect(
          save(books, {
            end_date: lastDay(-4),
            closing_balance: 0,
            opening_balance: 0,
          }),
        ).resolves.toEqual(refused("opening_not_asked"));
      });
      await inTx(db, async () => {
        const { books } = await sample(db);
        const { org, bank } = books;
        const statement = { end_date: lastDay(-3), closing_balance: 925_975 };
        await expect(save(books, statement)).resolves.toEqual(
          refused("opening_balance_missing"),
        );
        await expect(
          save(books, {
            ...statement,
            opening_balance: 1,
            opening_list: [
              { date: day(-3, 1), reference: "Check", amount: -1 },
            ],
          }),
        ).resolves.toEqual(refused("open_item_too_late"));

        const id = await begun(db, org, bank, {
          ...statement,
          opening_balance: 1_050_000,
          opening_list: [
            { date: day(-4, 25), reference: "Check 501", amount: -30_000 },
          ],
        });

        const { figures, opening_list: items } = await shown(db, org, id);
        expect(figures).toMatchObject({ opening_off: 20_000 });
        expect(readRow(figures).refusals).toContain("opening_unexplained");

        const item = readText(rowsIn(items)[0]?.open_item_id);
        await match(db, org, id, [
          together([await bankId(db, org, id, "Check 501")], [{ item }]),
        ]);
        await expect(
          save(
            books,
            { ...statement, opening_balance: 1_000_000 },
            await workOf(db, org, id),
          ),
        ).resolves.toEqual(refused("open_item_is_matched"));
        await expect(
          save(
            books,
            {
              ...statement,
              opening_balance: 1_030_000,
              opening_list: [
                {
                  open_item_id: item,
                  date: day(-4, 26),
                  reference: "Check 501, corrected",
                  amount: -30_000,
                },
              ],
            },
            await workOf(db, org, id),
          ),
        ).resolves.toMatchObject(APPLIED);
        expect((await shown(db, org, id)).figures).toMatchObject({
          opening_off: 0,
        });
      });
    });

    it("takes matches apart that no longer lie within its days, and says how many", async () => {
      await atDesk(async (books) => {
        const { id } = await oneMonth(books);
        await expect(
          save(
            books,
            { end_date: day(-4, 5), closing_balance: 0 },
            await workOf(db, books.org, id),
          ),
        ).resolves.toMatchObject({ ...APPLIED, matches_undone: 1 });
        await expect(
          listed(db, books.org, id, "matches"),
        ).resolves.toHaveLength(0);
      });
    });

    it("takes a match apart for its entry too, where only the entry is later than the new end date", async () => {
      await atDesk(async (books) => {
        const { org, bank, general } = books;
        const early = await moved(db, books, general, day(-4, 5), 500);
        const late = await moved(db, books, general, day(-4, 9), 10_000);
        await imported(db, books, [
          bankRow(day(-4, 6), 500, "Stays"),
          bankRow(day(-4, 6), 10_000, "Goes"),
        ]);

        const id = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 10_500,
        });

        await match(db, org, id, [
          together([await bankId(db, org, id, "Stays")], [{ entry: early }]),
          together([await bankId(db, org, id, "Goes")], [{ entry: late }]),
        ]);
        await expect(
          save(
            books,
            { end_date: day(-4, 7), closing_balance: 10_500 },
            await workOf(db, org, id),
          ),
        ).resolves.toMatchObject({ ...APPLIED, matches_undone: 1 });
        await expect(listed(db, org, id, "matches")).resolves.toHaveLength(1);
        await expect(shown(db, org, id)).resolves.toMatchObject({
          figures: { rows_open: 1, lines_open: 0 },
        });
      });
    });

    it("refuses what is no statement", async () => {
      await atDesk(async ({ org, bank }) => {
        const good = { end_date: lastDay(-4), closing_balance: 0 };

        const wrong: [Statement, number][] = [
          [{ ...good, closing_balance: 100_000_000_000_000 }, 0],
          [
            {
              ...good,
              opening_list: [{ date: day(-5, 1), reference: " ", amount: 5 }],
            },
            0,
          ],
          [
            {
              ...good,
              opening_list: [{ date: day(-5, 1), reference: "A", amount: 0 }],
            },
            0,
          ],
          [good, 1],
        ];

        for (const [statement, revision] of wrong) {
          expect(
            (
              await callReconciliation(
                db,
                org.finance,
                "save_bank_reconciliation",
                saving(org, bank, statement, null, {
                  p_expected_revision: revision,
                }),
              )
            ).error,
          ).toMatchObject(INVALID);
        }
      });
    });
  });

  describe("matches", () => {
    it("takes lines that cancel out, and bank rows that do, without the other side", async () => {
      await atDesk(async (books) => {
        const { org, bank, general } = books;
        const out = await moved(db, books, general, day(-4, 5), -700);
        const back = await moved(db, books, general, day(-4, 9), 700);
        await imported(db, books, [
          bankRow(day(-4, 6), -900, "Taken in error"),
          bankRow(day(-4, 7), 900, "Given back"),
        ]);

        const id = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 0,
        });

        const rows = [
          await bankId(db, org, id, "Taken in error"),
          await bankId(db, org, id, "Given back"),
        ];

        await expect(
          match(db, org, id, [together([rows[0] ?? ""], [])]),
        ).resolves.toMatchObject(refused("match_unequal"));
        await expect(
          match(db, org, id, [
            together([], [{ entry: out }, { entry: back }]),
            together(rows, []),
          ]),
        ).resolves.toMatchObject(APPLIED);
        await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
          APPLIED,
        );
      });
    });

    it("uses a row and a line once, and none that isn't on this statement", async () => {
      await atDesk(async (books) => {
        const { org, general } = books;
        await imported(db, books, [
          bankRow(day(-4, 20), 500, "Waiting", { status: "pending" }),
          bankRow(day(-3, 2), 500, "Next month"),
        ]);
        const { id, entry } = await oneMonth(books);
        const same = await moved(db, books, general, day(-4, 8), 10_000);
        const small = await moved(db, books, general, day(-4, 8), 500);
        const later = await moved(db, books, general, day(-3, 2), 500);
        const taken = await bankId(db, org, id, "Gift A");
        const waiting = await bankId(db, org, id, "Waiting");

        const next = readText(
          listOf((await read(db, org)).observations).find(
            (one) => one.description === "Next month",
          )?.observation_id,
        );

        for (const [asked, reason] of [
          [together([taken], [{ entry: same }]), "match_member_taken"],
          [together([waiting], [{ entry: small }]), "match_member_unknown"],
          [together([next], [{ entry: small }]), "match_member_unknown"],
          [together([next], [{ entry: later }]), "match_member_unknown"],
          [together([randomUUID()], [{ entry }]), "match_member_taken"],
          [
            together([randomUUID()], [{ entry: small }]),
            "match_member_unknown",
          ],
          [
            together([], [{ entry: small, ordinal: 2 }]),
            "match_member_unknown",
          ],
          [together([], [{ item: randomUUID() }]), "match_member_unknown"],
        ] as const) {
          await expect(
            match(db, org, id, [asked]),
            reason,
          ).resolves.toMatchObject(refused(reason));
        }

        const work = await workOf(db, org, id);
        expect(
          (
            await callReconciliation(
              db,
              org.finance,
              "change_bank_matches",
              matching(org, work, [
                together([], [{ entry: small }, { entry: small }]),
              ]),
            )
          ).error,
        ).toMatchObject(INVALID);
        expect((await shown(db, org, id)).figures).toMatchObject({
          rows: 1,
          rows_pending: 1,
        });
      });
    });

    it("is taken apart and made again in one step, by its id only", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        const { id, entry } = await oneMonth(books);
        const row = await bankId(db, org, id, "Gift A");
        const [one] = await listed(db, org, id, "matches");

        await expect(match(db, org, id, [], [randomUUID()])).resolves.toEqual(
          refused("match_unknown"),
        );
        await expect(
          match(
            db,
            org,
            id,
            [together([row], [{ entry }])],
            [readText(one?.match_id)],
          ),
        ).resolves.toMatchObject(APPLIED);
        await expect(listed(db, org, id, "matches")).resolves.toHaveLength(1);
      });
    });

    it("refuses a second person's save on an older state, and answers a repeated one", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        const { id } = await oneMonth(books);
        const [one] = await listed(db, org, id, "matches");
        const work = await workOf(db, org, id);

        const command = matching(org, work, [], [readText(one?.match_id)]);
        await expect(
          send(db, org, "change_bank_matches", command),
        ).resolves.toMatchObject(APPLIED);
        await expect(
          send(db, org, "change_bank_matches", command),
        ).resolves.toMatchObject({ outcome: "exact_replay" });
        await expect(
          send(db, org, "change_bank_matches", {
            ...command,
            p_undo: [randomUUID()],
          }),
        ).resolves.toMatchObject({ outcome: "semantic_conflict" });
        await expect(
          send(
            db,
            org,
            "change_bank_matches",
            matching(org, work, [], [randomUUID()]),
          ),
        ).resolves.toEqual(STALE);
        await expect(
          send(
            db,
            org,
            "settle_bank_reconciliation",
            settling(org, work, "finish"),
          ),
        ).resolves.toEqual(STALE);
        await expect(
          save(books, { end_date: lastDay(-4), closing_balance: 1 }, work),
        ).resolves.toEqual(STALE);
      });
    });
  });
});

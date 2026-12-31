import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import type { BankRow } from "../issue-1086/bank-evidence-harness";
import {
  addAccount,
  admitted,
  bankRow,
  callBank,
  listOf,
  neighbourOf,
  read,
  withdrawing,
} from "../issue-1086/bank-evidence-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  inTx,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  line,
  neighbourBooks,
  entryBooks,
  plant,
  plantLines,
  post,
  postFromSource,
  posted,
  readEntry,
  reversing,
} from "./accounting-entries-harness";
import { hardClose, month, softClose } from "./accounting-periods-harness";
import {
  FIRST,
  RECONCILIATION_CALLS,
  RECONCILIATION_TABLES,
  applied,
  bankId,
  begun,
  callReconciliation,
  day,
  desk,
  deskOn,
  held,
  imported,
  itemId,
  kept,
  lastDay,
  linking,
  listed,
  listing,
  match,
  matching,
  moved,
  moving,
  overview,
  plainDesk,
  sample,
  saving,
  send,
  settle,
  sharesOf,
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
import type { Org } from "./chart-of-accounts-harness";
import { rowsIn } from "./openings-harness";
import { RECONCILIATION_MIGRATION } from "./books-files";
import { sqlOf } from "./posted-gifts-harness";

const APPLIED = { outcome: "applied" };

const NOT_FOUND = { outcome: "not_found" };

const STALE = { outcome: "stale" };

const DENIED = { code: "42501" };

const INVALID = { code: "22023" };

const PROTECTED = "accounting_entry_changes_reconciled_balance";

const CHECKED = "Checked against the paper statement.";

const KEEPS_THE_BALANCE =
  "SET CONSTRAINTS private.accounting_entry_lines_reconciled IMMEDIATE";

const refused = (reason: string) => ({ outcome: "refused", reason });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const dayAfter = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

describe.skipIf(!ADMIN_URL)("AL-3702: the rules of a reconciliation", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const atDesk = async (run: (books: Desk) => Promise<void>) => {
    await inTx(db, async () => {
      await run(await plainDesk(db));
    });
  };

  const save = async (
    { org, bank }: Desk,
    statement: Statement,
    work: { id: string; revision: number } | null = null,
  ) =>
    await send(
      db,
      org,
      "save_bank_reconciliation",
      saving(org, bank, statement, work),
    );

  const settled = async () => {
    await role(db, null);
    const answer = await attempt(db, KEEPS_THE_BALANCE);

    if (answer.ok) {
      await db.query("SET CONSTRAINTS ALL DEFERRED");
    }

    return answer;
  };

  const undone = async () => {
    await db.query("ROLLBACK TO SAVEPOINT entry");
    await db.query("SET CONSTRAINTS ALL DEFERRED");
  };

  const oneMonth = async (books: Desk, offset = -4) => {
    const { org, bank, general } = books;
    const entry = await moved(db, books, general, day(offset, 5), 10_000);

    const statement = await imported(db, books, [
      bankRow(day(offset, 6), 10_000, `Gift ${offset === -4 ? "A" : "B"}`),
    ]);

    const before = rowsIn(
      rowsIn((await overview(db, org)).bank_accounts).find(
        (one) => one.bank_account_id === bank,
      )?.reconciliations,
    )[0]?.closing_balance;

    const id = await begun(db, org, bank, {
      end_date: lastDay(offset),
      closing_balance: Number(before ?? 0) + 10_000,
    });

    await match(db, org, id, [
      together(
        [await bankId(db, org, id, `Gift ${offset === -4 ? "A" : "B"}`)],
        [{ entry }],
      ),
    ]);

    return { id, entry, statement };
  };

  const finished = async (books: Desk, offset = -4) => {
    const one = await oneMonth(books, offset);
    await expect(settled()).resolves.toMatchObject({ ok: true });
    await expect(
      settle(db, books.org, one.id, "finish"),
    ).resolves.toMatchObject(APPLIED);

    return one;
  };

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

  describe("finishing", () => {
    it("says which sum is off and by how much, and takes nothing that is nearly right", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        const { id } = await oneMonth(books);

        for (const off of [1, -1]) {
          await save(
            books,
            { end_date: lastDay(-4), closing_balance: 10_000 + off },
            await workOf(db, org, id),
          );
          await expect(settle(db, org, id, "finish")).resolves.toEqual({
            ...refused("bank_off"),
            refusals: ["bank_off", "books_off"],
          });
          expect((await shown(db, org, id)).figures).toMatchObject({
            bank_off: -off,
            books_off: -off,
          });
        }

        await imported(db, books, [
          bankRow(day(-4, 9), 300, "Unexplained in"),
          bankRow(day(-4, 9), -300, "Unexplained out"),
        ]);
        await save(
          books,
          { end_date: lastDay(-4), closing_balance: 10_000 },
          await workOf(db, org, id),
        );
        await expect(settle(db, org, id, "finish")).resolves.toEqual({
          ...refused("rows_open"),
          refusals: ["rows_open"],
        });
        expect((await shown(db, org, id)).figures).toMatchObject({
          bank_off: 0,
          books_off: 0,
          rows_open: 2,
        });
      });
    });

    const asksForTwo = async (
      { org }: Desk,
      mode: "separation_of_duties" | "one_approver",
      over: number | null = null,
    ) => {
      await role(db, null);
      await db.query(
        `INSERT INTO public.contribution_approval_policies
           (tenant_id, ownership_mode, second_approver_amount_cents)
         VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id) DO UPDATE
           SET ownership_mode = $2, second_approver_amount_cents = $3`,
        [org.tenant, mode, over],
      );
    };

    it("waits where the organization asks for two people", async () => {
      await atDesk(async (books) => {
        const { id } = await oneMonth(books);
        await asksForTwo(books, "separation_of_duties");
        await expect(settle(db, books.org, id, "finish")).resolves.toEqual({
          ...refused("second_person_needed"),
          refusals: ["second_person_needed"],
        });
        await expect(shown(db, books.org, id)).resolves.toMatchObject({
          state: "working",
          figures: { refusals: ["second_person_needed"] },
        });
        await expect(overview(db, books.org)).resolves.toMatchObject({
          two_people: true,
          two_people_over: null,
        });
      });
    });

    it.each([
      ["the closing balance", [1000, -1000], -7000, 7000],
      ["the money in", [6000, 2500, -8000], 500, 8500],
      ["the money out", [6000, -4500, -4000], -2500, 8500],
    ])(
      "asks for two people above an amount of %s",
      async (_name, rows, closing, amount) => {
        await atDesk(async (books) => {
          const { org, bank } = books;
          await imported(
            db,
            books,
            rows.map((cents, index) =>
              bankRow(day(-4, 6 + index), cents, `Row ${index}`),
            ),
          );

          const id = await begun(db, org, bank, {
            end_date: lastDay(-4),
            closing_balance: closing,
          });

          const why = async () =>
            readRow((await shown(db, org, id)).figures).refusals;

          await asksForTwo(books, "one_approver", amount);
          await expect(why()).resolves.not.toContain("second_person_needed");
          await asksForTwo(books, "one_approver", amount - 1);
          await expect(why()).resolves.toContain("second_person_needed");
          await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
            refused("second_person_needed"),
          );
          await expect(overview(db, org)).resolves.toMatchObject({
            two_people: false,
            two_people_over: amount - 1,
          });
        });
      },
    );

    it("is one person's work up to that amount", async () => {
      await atDesk(async (books) => {
        const { id } = await oneMonth(books);
        await asksForTwo(books, "one_approver", 10_000);
        await expect(
          settle(db, books.org, id, "finish"),
        ).resolves.toMatchObject(APPLIED);
      });
    });

    it("keeps what was checked, in the event and in the audit log", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        const { id } = await oneMonth(books);

        for (const [reason, code] of [
          [null, "reason_missing"],
          [" \n", "reason_missing"],
          ["x".repeat(501), "reason_too_long"],
        ] as const) {
          await expect(
            settle(db, org, id, "finish", { p_reason: reason }),
          ).resolves.toMatchObject(refused(code));
        }

        await expect(
          settle(db, org, id, "finish", { p_reason: ` ${CHECKED}\n` }),
        ).resolves.toMatchObject(APPLIED);
        await expect(shown(db, org, id)).resolves.toMatchObject({
          events: [{ event: "finished", reason: CHECKED }],
        });
        await expect(
          auditsOf(db, org.tenant, "bank_reconciliation_finished"),
        ).resolves.toMatchObject([{ details: { reason: CHECKED } }]);
        await role(db, null);
        await expect(
          attempt(
            db,
            `INSERT INTO private.bank_reconciliation_events
             SELECT (jsonb_populate_record(v, jsonb_build_object(
                      'sequence', 2, 'reason', NULL, 'command_id', gen_random_uuid()))).*
               FROM private.bank_reconciliation_events AS v WHERE v.tenant_id = $1`,
            [org.tenant],
          ),
        ).resolves.toMatchObject({ ok: false, code: "23502" });
      });
    });

    it("keeps its work as it was, for the owner of the database too", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        const { id } = await finished(books);
        const work = await workOf(db, org, id);
        const [one] = await listed(db, org, id, "matches");
        await expect(
          send(
            db,
            org,
            "change_bank_matches",
            matching(org, work, [], [readText(one?.match_id)]),
          ),
        ).resolves.toEqual(refused("is_finished"));
        await expect(
          save(books, { end_date: lastDay(-4), closing_balance: 1 }, work),
        ).resolves.toEqual(refused("is_finished"));
        await expect(settle(db, org, id, "finish")).resolves.toEqual(
          refused("is_finished"),
        );
        await role(db, null);

        for (const sql of [
          "DELETE FROM private.bank_reconciliation_members WHERE tenant_id = $1",
          "DELETE FROM private.bank_reconciliations WHERE tenant_id = $1",
          "UPDATE private.bank_reconciliations SET closing_balance = 1, revision = revision + 1 WHERE tenant_id = $1",
          "UPDATE private.bank_reconciliations SET state = 'dropped', revision = revision + 1 WHERE tenant_id = $1",
          "UPDATE private.bank_reconciliation_events SET revision = 9 WHERE tenant_id = $1",
          "DELETE FROM private.bank_reconciliation_events WHERE tenant_id = $1",
          "DELETE FROM private.bank_ledger_links WHERE tenant_id = $1",
        ]) {
          expect((await attempt(db, sql, [org.tenant])).ok, sql).toBe(false);
        }
      });
    });
  });

  describe("the protected balance", () => {
    it("refuses an entry on or before the end date at commit, whoever posts it", async () => {
      await atDesk(async (books) => {
        const { org, general, ledger } = books;
        await finished(books);

        for (const date of [day(-4, 2), lastDay(-4)]) {
          await db.query("SAVEPOINT entry");
          await expect(
            post(db, org, moving(books, general, date, -100)),
          ).resolves.toMatchObject(APPLIED);
          await expect(settled(), date).resolves.toMatchObject({
            ok: false,
            code: "23R01",
            message: PROTECTED,
          });
          await undone();
        }

        await db.query("SAVEPOINT entry");
        await expect(
          postFromSource(
            db,
            org,
            "source_fact",
            moving(books, general, lastDay(-4), 100, { reason: null }),
            null,
          ),
        ).resolves.toMatchObject(APPLIED);
        await expect(settled()).resolves.toMatchObject({ message: PROTECTED });
        await undone();

        for (const mode of ["origin", "replica"]) {
          await db.query("SAVEPOINT entry");
          await db.query(`SET LOCAL session_replication_role = '${mode}'`);
          await expect(
            plant(db, org, {
              date: lastDay(-4),
              lines: [
                {
                  account: books.other,
                  fund: general,
                  debit: 5,
                  restriction: "without_donor_restrictions",
                },
                { account: ledger, fund: general, credit: 5 },
              ],
            }),
            mode,
          ).resolves.toMatchObject({ ok: true });
          await expect(settled(), mode).resolves.toMatchObject({
            message: PROTECTED,
          });
          await undone();
        }

        const after = await moved(db, books, general, day(-3, 1), -100);
        await expect(settled()).resolves.toMatchObject({ ok: true });
        await expect(readEntry(db, org, after)).resolves.toMatchObject({
          outcome: "found",
        });
      });
    });

    it.each([
      ["after", 1, 2],
      ["before", 2, 1],
    ])(
      "looks at a line that comes last and is checked at once, numbered %s the others",
      async (_name, otherAt, bankAt) => {
        await atDesk(async (books) => {
          const { org, general, ledger, other } = books;
          const { entry } = await finished(books);
          await role(db, null);

          const { rows } = await db.query(
            `INSERT INTO private.accounting_entries
             SELECT (jsonb_populate_record(e, jsonb_build_object(
                      'id', gen_random_uuid(), 'command_id', gen_random_uuid()))).*
               FROM private.accounting_entries AS e
              WHERE e.tenant_id = $1 AND e.id = $2
             RETURNING id`,
            [org.tenant, entry],
          );

          const copy = readText(readRow(rows[0]).id);
          await db.query(KEEPS_THE_BALANCE);

          const spent = {
            account: other,
            fund: general,
            debit: 100,
            restriction: "without_donor_restrictions",
          };

          await expect(
            plantLines(db, org.tenant, copy, [spent], otherAt - 1),
          ).resolves.toMatchObject({ ok: true });
          await expect(
            plantLines(
              db,
              org.tenant,
              copy,
              [{ account: ledger, fund: general, credit: 100 }],
              bankAt - 1,
            ),
          ).resolves.toMatchObject({
            ok: false,
            code: "23R01",
            message: PROTECTED,
          });
        });
      },
    );

    it("lets a share move between Funds, and money of other accounts", async () => {
      await atDesk(async (books) => {
        const { org, general, relief, ledger, other } = books;
        const { id } = await finished(books);
        const date = day(-4, 9);
        await posted(
          db,
          org,
          moving(books, general, date, 1, {
            lines: [
              line(ledger, general, "credit", 400),
              line(other, general, "debit", 400),
              line(ledger, relief, "debit", 400),
              line(other, relief, "credit", 400),
            ],
          }),
        );
        await posted(
          db,
          org,
          moving(books, general, date, 1, {
            lines: [
              line(other, general, "credit", 100),
              line(other, general, "debit", 100),
            ],
          }),
        );
        await expect(settled()).resolves.toMatchObject({ ok: true });
        await expect(shown(db, org, id)).resolves.toMatchObject({
          state: "finished",
          figures: { lines_open: 2, lines_open_in: 400, lines_open_out: -400 },
        });
        expect(readRow((await held(db, org, id, 1)).figures)).toMatchObject({
          lines_open: 0,
        });
      });
    });

    it("names the account and the date in one function, for the check that will ask it", async () => {
      await atDesk(async (books) => {
        const { org, ledger, other, bank } = books;
        await finished(books);

        const label = rowsIn((await overview(db, org)).bank_accounts).find(
          (one) => one.bank_account_id === bank,
        )?.label;

        const asked = async (date: string, credit: number) =>
          await asGuard(db, org.tenant, async () =>
            readRow(
              (
                await db.query(
                  `SELECT coalesce(jsonb_agg(jsonb_build_array(p.account_id, p.end_date, p.bank_account)), '[]') AS r
                     FROM private.reconciled_balance_problem($1, $2, $3) AS p`,
                  [
                    org.tenant,
                    date,
                    JSON.stringify([
                      { account_id: ledger.id, debit_amount: 5 },
                      { account_id: ledger.id, credit_amount: credit },
                      { account_id: other.id, credit_amount: 5 },
                    ]),
                  ],
                )
              ).rows[0],
            ),
          );

        await expect(asked(lastDay(-4), 4)).resolves.toEqual({
          r: [[ledger.id, lastDay(-4), label]],
        });
        await expect(asked(lastDay(-4), 5)).resolves.toEqual({ r: [] });
        await expect(asked(day(-3, 1), 4)).resolves.toEqual({ r: [] });
      });
    });
  });

  describe("reopening", () => {
    it("opens only the last finished one, with a reason, and keeps what each finish held", async () => {
      await atDesk(async (books) => {
        const { org, general } = books;
        const first = await finished(books, -4);
        const second = await finished(books, -3);

        await expect(settle(db, org, first.id, "reopen")).resolves.toEqual(
          refused("later_is_finished"),
        );
        await expect(
          settle(db, org, second.id, "reopen", { p_reason: "  " }),
        ).resolves.toEqual(refused("reason_missing"));
        await expect(
          settle(db, org, second.id, "reopen", { p_reason: "x".repeat(501) }),
        ).resolves.toEqual(refused("reason_too_long"));

        const command = settling(
          org,
          await workOf(db, org, second.id),
          "reopen",
        );

        await expect(
          send(db, org, "settle_bank_reconciliation", command),
        ).resolves.toMatchObject(APPLIED);
        await expect(
          send(db, org, "settle_bank_reconciliation", command),
        ).resolves.toMatchObject({ outcome: "exact_replay" });
        await expect(settle(db, org, second.id, "reopen")).resolves.toEqual(
          refused("is_not_finished"),
        );

        const fee = await moved(db, books, general, lastDay(-3), -25);
        await imported(db, books, [bankRow(lastDay(-3), -25, "Fee")]);
        await save(
          books,
          { end_date: lastDay(-3), closing_balance: 19_975 },
          await workOf(db, org, second.id),
        );
        await match(db, org, second.id, [
          together([await bankId(db, org, second.id, "Fee")], [{ entry: fee }]),
        ]);
        await expect(
          settle(db, org, second.id, "finish"),
        ).resolves.toMatchObject(APPLIED);
        await expect(held(db, org, second.id, 1)).resolves.toMatchObject({
          figures: { closing_balance: 20_000 },
          matches_total: 1,
          matches: [
            [
              { is_bank: true, amount: 10_000, text: "Gift B" },
              { is_bank: false, amount: 10_000, text: "Moved money." },
            ],
          ],
        });
        await expect(held(db, org, second.id, 2)).resolves.toEqual(NOT_FOUND);
        await expect(held(db, org, second.id, 3)).resolves.toMatchObject({
          figures: { closing_balance: 19_975 },
          matches_total: 2,
        });
        expect((await shown(db, org, second.id)).events).toMatchObject([
          { sequence: 3, event: "finished", reason: CHECKED },
          {
            sequence: 2,
            event: "reopened",
            reason: "A payment was matched twice.",
          },
          { sequence: 1, event: "finished", reason: CHECKED },
        ]);
      });
    });

    it("shows each finish as it was, whatever happens to its open items and its link", async () => {
      await inTx(db, async () => {
        const books = await desk(db);
        const { org, bank } = books;

        const items = [
          { date: day(-4, 25), reference: "Check 501", amount: -30_000 },
          { date: day(-4, 27), reference: "Check 502", amount: -20_000 },
        ];

        await imported(db, books, [
          bankRow(day(-3, 7), -30_000, "Check 501"),
          bankRow(day(-2, 7), -20_000, "Check 502"),
        ]);

        const reconciled = async (
          offset: number,
          reference: string,
          statement: Omit<Statement, "end_date">,
        ) => {
          const id = await begun(db, org, bank, {
            end_date: lastDay(offset),
            ...statement,
          });

          await match(db, org, id, [
            together(
              [await bankId(db, org, id, reference)],
              [{ item: await itemId(db, org, first ?? id, reference) }],
            ),
          ]);
          await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
            APPLIED,
          );

          return id;
        };

        let first: string | null = null;
        first = await reconciled(-3, "Check 501", {
          closing_balance: 1_020_000,
          opening_balance: 1_050_000,
          opening_list: items,
        });

        const second = await reconciled(-2, "Check 502", {
          closing_balance: 1_000_000,
        });

        const now = async () => {
          await role(db, null);

          const { rows } = await db.query(
            `SELECT v.reconciliation_id, v.content_sha256
               FROM private.bank_reconciliation_events AS v
              WHERE v.tenant_id = $1 AND v.outcome = 'finished'
              ORDER BY v.reconciliation_id`,
            [org.tenant],
          );

          return [
            await held(db, org, first ?? "", 1),
            await held(db, org, second, 1),
            rows,
          ];
        };

        const before = await now();
        expect(before[1]).toMatchObject({
          matches: [
            [
              { is_bank: true },
              { date: day(-4, 27), amount: -20_000, text: "Check 502" },
            ],
          ],
        });

        for (const id of [second, first]) {
          await expect(settle(db, org, id, "reopen")).resolves.toMatchObject(
            APPLIED,
          );
          const [one] = await listed(db, org, id, "matches");
          await match(db, org, id, [], [readText(one?.match_id)]);
        }

        await expect(now()).resolves.toEqual(before);
        await expect(
          save(
            books,
            {
              end_date: lastDay(-3),
              closing_balance: 1_020_000,
              opening_balance: 1_031_000,
              opening_list: [
                {
                  open_item_id: await itemId(db, org, first, "Check 501"),
                  date: day(-4, 1),
                  reference: "Another check",
                  amount: -31_000,
                },
              ],
            },
            await workOf(db, org, first),
          ),
        ).resolves.toMatchObject(APPLIED);
        await expect(now()).resolves.toEqual(before);
        await applied(db, org, "link_bank_ledger", linking(org, bank, null, 1));
        await expect(now()).resolves.toEqual(before);
      });
    });

    it("keeps a given-up one with its history in the list, after those that count", async () => {
      await atDesk(async (books) => {
        const { org, bank, ledger } = books;
        const first = await finished(books, -4);
        const second = await finished(books, -3);
        const third = await oneMonth(books, -2);
        await settle(db, org, second.id, "reopen");
        await settle(db, org, first.id, "reopen");
        await applied(db, org, "link_bank_ledger", linking(org, bank, null, 1));
        await applied(
          db,
          org,
          "link_bank_ledger",
          linking(org, bank, ledger.id, 2),
        );

        const fresh = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 5,
        });

        expect((await overview(db, org)).bank_accounts).toMatchObject([
          {
            reconciliations: [
              { reconciliation_id: fresh, state: "working" },
              { reconciliation_id: second.id, state: "dropped" },
              {
                reconciliation_id: first.id,
                state: "dropped",
                closing_balance: 10_000,
              },
            ],
          },
        ]);
        await expect(shown(db, org, first.id)).resolves.toMatchObject({
          state: "dropped",
          can_reopen: false,
          figures: { closing_balance: 10_000, rows: 1, books_off: 0 },
          events: [{ event: "reopened" }, { event: "finished" }],
        });
        await expect(held(db, org, first.id, 1)).resolves.toMatchObject({
          matches_total: 1,
        });
        await expect(shown(db, org, third.id)).resolves.toEqual(NOT_FOUND);
        const work = await workOf(db, org, first.id);

        for (const [call, command] of [
          [
            "save_bank_reconciliation",
            saving(
              org,
              bank,
              { end_date: lastDay(-4), closing_balance: 1 },
              work,
            ),
          ],
          ["change_bank_matches", matching(org, work, [], [randomUUID()])],
          ["settle_bank_reconciliation", settling(org, work, "finish")],
          ["settle_bank_reconciliation", settling(org, work, "reopen")],
        ] as const) {
          await expect(send(db, org, call, command), call).resolves.toEqual(
            NOT_FOUND,
          );
        }
      });
    });

    it("refuses while a month it covers is hard closed, and only then", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        await finished(books, -4);
        const second = await finished(books, -3);
        await db.query("SAVEPOINT closed");
        await softClose(db, org, month(-4));
        await hardClose(db, org, month(-4));
        await expect(
          settle(db, org, second.id, "reopen"),
        ).resolves.toMatchObject(APPLIED);
        await db.query("ROLLBACK TO SAVEPOINT closed");
        await softClose(db, org, month(-4), month(-3));
        await hardClose(db, org, month(-4), month(-3));
        await expect(settle(db, org, second.id, "reopen")).resolves.toEqual({
          ...refused("period_hard_closed"),
          period_start: month(-3),
        });
      });
    });

    it("leaves the work on the next statement in place", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        const first = await finished(books, -4);
        const next = await oneMonth(books, -3);
        await expect(
          settle(db, org, first.id, "reopen"),
        ).resolves.toMatchObject(APPLIED);
        await expect(listed(db, org, next.id, "matches")).resolves.toHaveLength(
          1,
        );
        await expect(
          settle(db, org, first.id, "finish"),
        ).resolves.toMatchObject(APPLIED);
        await expect(settle(db, org, next.id, "finish")).resolves.toMatchObject(
          APPLIED,
        );
      });
    });

    it("keeps a line for the later statement that already matched it", async () => {
      await atDesk(async (books) => {
        const { org, general } = books;

        const both = together(
          [],
          [
            { entry: await moved(db, books, general, day(-4, 7), 5000) },
            { entry: await moved(db, books, general, day(-4, 8), -5000) },
          ],
        );

        const first = await finished(books, -4);
        const next = await oneMonth(books, -3);
        await expect(match(db, org, next.id, [both])).resolves.toMatchObject(
          APPLIED,
        );
        await expect(
          settle(db, org, first.id, "reopen"),
        ).resolves.toMatchObject(APPLIED);
        await expect(match(db, org, first.id, [both])).resolves.toEqual(
          refused("match_member_taken"),
        );
      });
    });
  });

  describe("when the bank evidence changes afterwards", () => {
    const answerFor = async ({ org, ledger }: Desk, offset: number) =>
      await asGuard(db, org.tenant, async () =>
        readRow(
          (
            await db.query(
              `SELECT r.status, r.end_date::text AS end_date, r.reconciliation_id AS id
                 FROM private.account_reconciled_through_month($1, $2, $3, $4) AS r`,
              [org.tenant, org.entity, ledger.id, month(offset)],
            )
          ).rows[0],
        ),
      );

    it("answers for each month whether the account is reconciled through it, or why not", async () => {
      await atDesk(async (books) => {
        const { org, other, bank, ledger } = books;
        const { id } = await finished(books);
        await expect(answerFor(books, -4)).resolves.toEqual({
          status: "reconciled",
          end_date: lastDay(-4),
          id,
        });
        await expect(answerFor(books, -3)).resolves.toEqual({
          status: "not_reconciled",
          end_date: lastDay(-4),
          id,
        });
        await expect(
          answerFor({ ...books, ledger: other }, -4),
        ).resolves.toMatchObject({ status: "account_not_bank" });
        await settle(db, org, id, "reopen");
        await expect(answerFor(books, -4)).resolves.toEqual({
          status: "not_reconciled",
          end_date: null,
          id: null,
        });
        await applied(db, org, "link_bank_ledger", linking(org, bank, null, 1));
        await expect(
          answerFor({ ...books, ledger }, -4),
        ).resolves.toMatchObject({ status: "account_not_linked" });
      });
    });

    it("doesn't count a month as reconciled when the statement ends within it", async () => {
      await atDesk(async (books) => {
        const { org, bank } = books;
        await finished(books);

        const id = await begun(db, org, bank, {
          end_date: day(-3, 15),
          closing_balance: 10_000,
        });

        await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
          APPLIED,
        );
        await expect(answerFor(books, -4)).resolves.toMatchObject({
          status: "reconciled",
        });
        await expect(answerFor(books, -3)).resolves.toEqual({
          status: "not_reconciled",
          end_date: day(-3, 15),
          id,
        });
      });
    });

    it("says that a withdrawn row changed it, still protects the balance, and is put right by reopening", async () => {
      await atDesk(async (books) => {
        const { org, general } = books;
        const { id, statement, entry } = await finished(books);
        expect(
          (
            await callBank(
              db,
              org.finance,
              "withdraw_bank_statement",
              withdrawing(org, statement),
            )
          ).data,
        ).toMatchObject(APPLIED);
        await expect(shown(db, org, id)).resolves.toMatchObject({
          state: "finished",
          evidence_changes: [
            { change: "gone", amount: 10_000, description: "Gift A" },
          ],
          figures: {
            matches_broken: 1,
            refusals: ["evidence_changed", "bank_off"],
          },
          broken_matches: [],
        });
        expect((await overview(db, org)).bank_accounts).toMatchObject([
          {
            reconciliations: [
              { evidence_changed: true, earlier_changed_to: null },
            ],
          },
        ]);
        await expect(answerFor(books, -4)).resolves.toMatchObject({
          status: "evidence_changed",
          end_date: lastDay(-4),
        });
        await db.query("SAVEPOINT entry");
        await post(db, org, moving(books, general, lastDay(-4), -1));
        await expect(settled()).resolves.toMatchObject({ message: PROTECTED });
        await undone();

        await settle(db, org, id, "reopen");
        await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
          refused("evidence_changed"),
        );
        await imported(db, books, [
          bankRow(day(-4, 7), 10_000, "Gift A, as the bank corrected it"),
        ]);
        const [broken] = await listed(db, org, id, "matches");
        expect(broken).toMatchObject({ is_broken: true });
        await expect(
          match(
            db,
            org,
            id,
            [
              together(
                [await bankId(db, org, id, "Gift A, as the bank corrected it")],
                [{ entry }],
              ),
            ],
            [readText(broken?.match_id)],
          ),
        ).resolves.toMatchObject(APPLIED);
        await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
          APPLIED,
        );
        await expect(answerFor(books, -4)).resolves.toMatchObject({
          status: "reconciled",
        });
      });
    });

    it("names the matches that no longer count, 200 at a time, to take them apart in one act", async () => {
      await atDesk(async (books) => {
        const { org, bank } = books;

        const statement = await imported(
          db,
          books,
          Array.from({ length: 201 }, (_, index) => [
            bankRow(day(-4, 6), 100 + index, `In ${index}`),
            bankRow(day(-4, 7), -100 - index, `Out ${index}`),
          ]).flat(),
        );

        const id = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 0,
        });

        const rows = new Map(
          (
            await Promise.all(
              [0, 200, 400].map((offset) =>
                listed(db, org, id, "bank", { p_offset: offset }),
              ),
            )
          )
            .flat()
            .map((one) => [
              readText(one.description),
              readText(one.observation_id),
            ]),
        );

        await expect(
          match(
            db,
            org,
            id,
            Array.from({ length: 201 }, (_, index) =>
              together(
                [`In ${index}`, `Out ${index}`].map((text) =>
                  readText(rows.get(text)),
                ),
                [],
              ),
            ),
          ),
        ).resolves.toMatchObject(APPLIED);

        const broken = async () => {
          const { broken_matches: matches, figures } = await shown(db, org, id);

          return {
            total: readRow(figures).matches_broken,
            ids: z.array(z.string()).parse(matches),
          };
        };

        await expect(broken()).resolves.toEqual({ total: 0, ids: [] });
        await callBank(
          db,
          org.finance,
          "withdraw_bank_statement",
          withdrawing(org, statement),
        );

        const many = await broken();
        expect(many).toMatchObject({ total: 201 });
        expect(new Set(many.ids).size).toBe(200);
        await expect(match(db, org, id, [], many.ids)).resolves.toMatchObject(
          APPLIED,
        );

        const one = await broken();
        expect(one).toMatchObject({ total: 1 });
        await match(db, org, id, [], one.ids);
        await expect(broken()).resolves.toEqual({ total: 0, ids: [] });
      });
    });

    it("says the same of a row that came in late, for every later month too", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        const { id } = await finished(books);
        const later = await finished(books, -3);
        await imported(db, books, [bankRow(day(-4, 28), -40, "Late fee")]);
        await expect(shown(db, org, id)).resolves.toMatchObject({
          evidence_changes: [{ change: "added", amount: -40 }],
        });
        await expect(shown(db, org, id)).resolves.toMatchObject({
          earlier_changed_to: null,
        });
        await expect(shown(db, org, later.id)).resolves.toMatchObject({
          evidence_changes: [],
          earlier_changed_to: lastDay(-4),
        });
        expect((await overview(db, org)).bank_accounts).toMatchObject([
          {
            reconciliations: [
              { evidence_changed: false, earlier_changed_to: lastDay(-4) },
              { evidence_changed: true, earlier_changed_to: null },
            ],
          },
        ]);

        await imported(db, books, [bankRow(day(-3, 28), -50, "Another")]);
        await expect(shown(db, org, later.id)).resolves.toMatchObject({
          evidence_changes: [{ change: "added", amount: -50 }],
          earlier_changed_to: lastDay(-4),
        });

        for (const offset of [-4, -3]) {
          await expect(answerFor(books, offset)).resolves.toMatchObject({
            status: "evidence_changed",
            id,
          });
        }
      });
    });

    it("says on the one being worked on that an earlier one changed, and lets nobody finish it until that one is right", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        const first = await finished(books);
        const next = await oneMonth(books, -3);
        await expect(shown(db, org, next.id)).resolves.toMatchObject({
          earlier_changed_to: null,
          figures: { refusals: [] },
        });
        await imported(db, books, [
          bankRow(day(-4, 27), -40, "Late fee"),
          bankRow(day(-4, 28), 40, "Late fee, given back"),
        ]);
        await expect(shown(db, org, next.id)).resolves.toMatchObject({
          evidence_changes: [],
          earlier_changed_to: lastDay(-4),
          match_to_take_apart: null,
          figures: { refusals: ["earlier_changed"] },
        });
        expect((await overview(db, org)).bank_accounts).toMatchObject([
          {
            reconciliations: [
              {
                state: "working",
                evidence_changed: false,
                earlier_changed_to: lastDay(-4),
              },
              {
                state: "finished",
                evidence_changed: true,
                earlier_changed_to: null,
              },
            ],
          },
        ]);
        await expect(answerFor(books, -3)).resolves.toMatchObject({
          status: "not_reconciled",
        });
        await expect(settle(db, org, next.id, "finish")).resolves.toMatchObject(
          refused("earlier_changed"),
        );

        await expect(
          settle(db, org, first.id, "reopen"),
        ).resolves.toMatchObject(APPLIED);
        await expect(shown(db, org, next.id)).resolves.toMatchObject({
          earlier_changed_to: null,
          figures: { refusals: ["earlier_not_finished"] },
        });

        const late: string[] = [];

        for (const text of ["Late fee", "Late fee, given back"]) {
          late.push(await bankId(db, org, first.id, text));
        }

        await match(db, org, first.id, [together(late, [])]);

        for (const { id } of [first, next]) {
          await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
            APPLIED,
          );
        }

        await expect(answerFor(books, -3)).resolves.toMatchObject({
          status: "reconciled",
        });
      });
    });

    it("says it until the match that lost its bank row is taken apart, also when the earlier one is reopened", async () => {
      await atDesk(async (books) => {
        const { org, bank, general } = books;
        const entry = await moved(db, books, general, day(-4, 28), 10_000);

        const row = (date: string) =>
          bankRow(date, 10_000, "Gift", { reference: "G1" });

        await imported(db, books, [row(day(-4, 28))]);

        const first = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 10_000,
        });

        await match(db, org, first, [
          together([await bankId(db, org, first, "Gift")], [{ entry }]),
        ]);
        await expect(settle(db, org, first, "finish")).resolves.toMatchObject(
          APPLIED,
        );

        const next = await begun(db, org, bank, {
          end_date: lastDay(-3),
          closing_balance: 20_000,
        });

        await admitted(
          db,
          org,
          { account: bank, rows: [row(day(-3, 1))] },
          { p_accepts_changes: true },
        );

        const later = async () => {
          const {
            earlier_changed_to: to,
            earlier_changed_state: state,
            match_to_take_apart: apart,
            figures,
            proposals,
          } = await shown(db, org, next);

          return {
            to,
            state,
            apart,
            refusals: z.array(z.string()).parse(readRow(figures).refusals),
            offered: rowsIn(readRow(proposals).shown).map(
              ({ entry_id: id }) => id,
            ),
            lines: (await listed(db, org, next, "books")).map(
              ({ entry_id: id }) => id,
            ),
          };
        };

        await expect(later()).resolves.toEqual({
          to: lastDay(-4),
          state: "finished",
          apart: {
            reconciliation_id: first,
            end_date: lastDay(-4),
            state: "finished",
          },
          refusals: ["earlier_changed", "rows_open", "books_off"],
          offered: [],
          lines: [],
        });

        await expect(settle(db, org, first, "reopen")).resolves.toMatchObject(
          APPLIED,
        );
        await expect(later()).resolves.toEqual({
          to: lastDay(-4),
          state: "working",
          apart: {
            reconciliation_id: first,
            end_date: lastDay(-4),
            state: "working",
          },
          refusals: [
            "earlier_changed",
            "earlier_not_finished",
            "rows_open",
            "books_off",
          ],
          offered: [],
          lines: [],
        });
        await expect(settle(db, org, next, "finish")).resolves.toMatchObject(
          refused("earlier_changed"),
        );
        expect((await overview(db, org)).bank_accounts).toMatchObject([
          {
            reconciliations: [
              { evidence_changed: false, earlier_changed_to: lastDay(-4) },
              { evidence_changed: false, earlier_changed_to: null },
            ],
          },
        ]);

        const reopened = await shown(db, org, first);
        expect(reopened).toMatchObject({
          evidence_changes: [],
          earlier_changed_to: null,
          earlier_changed_state: null,
          figures: { matches_broken: 1 },
        });
        await expect(
          match(
            db,
            org,
            first,
            [],
            z.array(z.string()).parse(reopened.broken_matches),
          ),
        ).resolves.toMatchObject(APPLIED);
        await expect(later()).resolves.toEqual({
          to: null,
          state: null,
          apart: null,
          refusals: ["earlier_not_finished", "rows_open", "books_off"],
          offered: [entry],
          lines: [entry],
        });
      });
    });

    describe("a match that lost its bank row", () => {
      const hall = (date: string, text = "Hall hire") =>
        bankRow(date, -5000, text, { reference: "H1" });

      const replaced = async ({ org, bank }: Desk, rows: BankRow[]) => {
        await admitted(
          db,
          org,
          { account: bank, rows },
          { p_accepts_changes: true },
        );
      };

      const statements = async (books: Desk, matches: JsonObject[] = []) => {
        const { org, bank } = books;

        const first = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: matches.length === 0 ? 0 : -5000,
        });

        if (matches.length > 0) {
          await match(db, org, first, matches);
        }

        await expect(settle(db, org, first, "finish")).resolves.toMatchObject(
          APPLIED,
        );

        return {
          first,
          second: await begun(db, org, bank, {
            end_date: lastDay(-3),
            closing_balance: -5000,
          }),
        };
      };

      const apartOf = async (org: Org, id: string) =>
        (await shown(db, org, id)).match_to_take_apart;

      const rowId = async ({ org }: Desk, text: string) => {
        await role(db, null);

        const { rows } = await db.query<{ id: string }>(
          `SELECT observation_id AS id FROM private.bank_evidence_observations
            WHERE tenant_id = $1 AND description = $2`,
          [org.tenant, text],
        );

        return readText(rows[0]?.id);
      };

      const pairsOf = async (org: Org, id: string) =>
        rowsIn(readRow((await shown(db, org, id)).proposals).shown).map(
          ({ entry_id: entry, bank_date: date }) => [entry, date],
        );

      const takenApart = async (org: Org, id: string) => {
        const { broken_matches: broken } = await shown(db, org, id);
        expect(broken).toHaveLength(1);
        await expect(
          match(db, org, id, [], z.array(z.string()).parse(broken)),
        ).resolves.toMatchObject(APPLIED);
      };

      it.each<[string, string, string, boolean]>([
        [
          "with a line of this one, which it shows as matched later",
          day(-4, 28),
          day(-3, 2),
          true,
        ],
        ["with a line of its own", day(-3, 1), day(-3, 1), false],
      ])(
        "is named on the statement before, where the bank moved the row to: %s",
        async (_name, booked, seen, isShown) => {
          await atDesk(async (books) => {
            const { org, general } = books;
            const entry = await moved(db, books, general, booked, -5000);
            await imported(db, books, [hall(seen)]);
            const { first, second } = await statements(books);
            await expect(
              match(db, org, second, [
                together(
                  [await bankId(db, org, second, "Hall hire")],
                  [{ entry }],
                ),
              ]),
            ).resolves.toMatchObject(APPLIED);
            await expect(apartOf(org, first)).resolves.toBeNull();
            await replaced(books, [hall(lastDay(-4))]);
            await expect(
              settle(db, org, first, "reopen"),
            ).resolves.toMatchObject(APPLIED);

            for (const id of [first, second]) {
              await expect(apartOf(org, id)).resolves.toEqual({
                reconciliation_id: second,
                end_date: lastDay(-3),
                state: "working",
              });
            }

            await expect(shown(db, org, first)).resolves.toMatchObject({
              earlier_changed_to: null,
              broken_matches: [],
              figures: { rows_open: 1, matches_broken: 0 },
            });
            await expect(
              listed(db, org, first, "books"),
            ).resolves.toMatchObject(
              isShown ? [{ entry_id: entry, is_matched_later: true }] : [],
            );
            await expect(pairsOf(org, first)).resolves.toEqual([]);
            await takenApart(org, second);

            for (const id of [first, second]) {
              await expect(apartOf(org, id)).resolves.toBeNull();
            }

            await expect(
              listed(db, org, first, "books"),
            ).resolves.toMatchObject(
              isShown ? [{ entry_id: entry, is_matched_later: false }] : [],
            );
            await expect(pairsOf(org, first)).resolves.toEqual(
              isShown ? [[entry, lastDay(-4)]] : [],
            );
          });
        },
      );

      const matchedHall = async (books: Desk) => {
        const { org, bank, general } = books;
        const entry = await moved(db, books, general, day(-4, 27), -5000);
        await imported(db, books, [hall(day(-4, 28))]);

        const id = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: -5000,
        });

        await expect(
          match(db, org, id, [
            together([await bankId(db, org, id, "Hall hire")], [{ entry }]),
          ]),
        ).resolves.toMatchObject(APPLIED);

        return {
          id,
          entry,
          own: (state: string) => ({
            reconciliation_id: id,
            end_date: lastDay(-4),
            state,
          }),
        };
      };

      const isBackAgain = async (org: Org, id: string, entry: string) => {
        await takenApart(org, id);
        await expect(apartOf(org, id)).resolves.toBeNull();
        await expect(pairsOf(org, id)).resolves.toEqual([[entry, day(-4, 28)]]);
      };

      it("is named on its own statement that was never finished", async () => {
        await atDesk(async (books) => {
          const { org } = books;
          const { id, entry, own } = await matchedHall(books);
          await expect(apartOf(org, id)).resolves.toBeNull();
          await replaced(books, [hall(day(-4, 28), "Hall hire, June")]);
          await expect(shown(db, org, id)).resolves.toMatchObject({
            earlier_changed_to: null,
            match_to_take_apart: own("working"),
          });
          await isBackAgain(org, id, entry);
        });
      });

      it("is named on its own statement that was finished, before and after it is reopened", async () => {
        await atDesk(async (books) => {
          const { org } = books;
          const { id, entry, own } = await matchedHall(books);
          await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
            APPLIED,
          );
          await expect(apartOf(org, id)).resolves.toBeNull();
          await replaced(books, [hall(day(-4, 28), "Hall hire, June")]);
          await expect(apartOf(org, id)).resolves.toEqual(own("finished"));
          await expect(settle(db, org, id, "reopen")).resolves.toMatchObject(
            APPLIED,
          );
          await expect(apartOf(org, id)).resolves.toEqual(own("working"));
          await isBackAgain(org, id, entry);
        });
      });

      it("is named one at a time, the first statement first", async () => {
        await atDesk(async (books) => {
          const { org, general } = books;
          const mine = await moved(db, books, general, day(-4, 27), -5000);
          const later = await moved(db, books, general, day(-3, 27), -6000);

          const row = (cents: number) =>
            bankRow(day(-3, 28), cents, "Later", { reference: "L1" });

          await imported(db, books, [hall(day(-4, 28)), row(-6000)]);

          const { first, second } = await statements(books, [
            together([await rowId(books, "Hall hire")], [{ entry: mine }]),
          ]);

          await match(db, org, second, [
            together(
              [await bankId(db, org, second, "Later")],
              [{ entry: later }],
            ),
          ]);
          await replaced(books, [
            hall(day(-4, 28), "Hall hire, June"),
            row(-7000),
          ]);
          await expect(settle(db, org, first, "reopen")).resolves.toMatchObject(
            APPLIED,
          );

          await expect(shown(db, org, second)).resolves.toMatchObject({
            figures: {
              refusals: [
                "earlier_changed",
                "earlier_not_finished",
                "evidence_changed",
                "bank_off",
                "rows_open",
                "books_off",
              ],
            },
          });
          await expect(
            settle(db, org, second, "finish"),
          ).resolves.toMatchObject(refused("earlier_changed"));

          for (const id of [first, second]) {
            for (const seen of [first, second]) {
              await expect(apartOf(org, seen)).resolves.toMatchObject({
                reconciliation_id: id,
              });
            }

            await takenApart(org, id);
          }

          await expect(apartOf(org, first)).resolves.toBeNull();
        });
      });
    });

    it("leaves the months of a finished one before it as they are", async () => {
      await atDesk(async (books) => {
        const { org, bank } = books;
        const first = await finished(books);
        const second = await finished(books, -3);

        const third = await begun(db, org, bank, {
          end_date: lastDay(-2),
          closing_balance: 20_000,
        });

        await callBank(
          db,
          org.finance,
          "withdraw_bank_statement",
          withdrawing(org, second.statement),
        );
        await expect(answerFor(books, -4)).resolves.toEqual({
          status: "reconciled",
          end_date: lastDay(-4),
          id: first.id,
        });
        await expect(
          settle(db, org, second.id, "reopen"),
        ).resolves.toMatchObject(APPLIED);
        await expect(shown(db, org, third)).resolves.toMatchObject({
          earlier_changed_to: lastDay(-3),
          earlier_changed_state: "working",
        });
        await expect(shown(db, org, first.id)).resolves.toMatchObject({
          evidence_changes: [],
          earlier_changed_to: null,
        });
        await expect(answerFor(books, -4)).resolves.toEqual({
          status: "reconciled",
          end_date: lastDay(-4),
          id: first.id,
        });

        for (const offset of [-3, -2]) {
          await expect(answerFor(books, offset)).resolves.toEqual({
            status: "not_reconciled",
            end_date: lastDay(-4),
            id: first.id,
          });
        }
      });
    });

    it("leads back to the first one that changed, past those that are finished", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        const first = await finished(books);
        const second = await finished(books, -3);

        const third = await begun(db, org, books.bank, {
          end_date: lastDay(-2),
          closing_balance: 20_000,
        });

        await imported(db, books, [bankRow(day(-3, 28), -50, "Late")]);
        await expect(shown(db, org, third)).resolves.toMatchObject({
          earlier_changed_to: lastDay(-3),
        });
        await imported(db, books, [bankRow(day(-4, 28), -40, "Later still")]);
        await expect(shown(db, org, third)).resolves.toMatchObject({
          earlier_changed_to: lastDay(-4),
        });

        for (const { id } of [second, first]) {
          await expect(settle(db, org, id, "reopen")).resolves.toMatchObject(
            APPLIED,
          );
        }

        await expect(shown(db, org, third)).resolves.toMatchObject({
          earlier_changed_to: null,
        });
      });
    });

    it("doesn't take a pending row that came in late for a change", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        const { id } = await finished(books);
        await imported(db, books, [
          bankRow(day(-4, 28), -40, "Not booked yet", { status: "pending" }),
        ]);
        await expect(shown(db, org, id)).resolves.toMatchObject({
          state: "finished",
          evidence_changes: [],
        });
        await expect(answerFor(books, -4)).resolves.toMatchObject({
          status: "reconciled",
        });
      });
    });
  });

  describe("reading", () => {
    it("filters both lists by amount, date and what is open, a page at a time", async () => {
      await atDesk(async (books) => {
        const { org, bank, general } = books;

        for (const date of [3, 4, 5]) {
          await moved(db, books, general, day(-4, date), date * -100);
        }

        await imported(
          db,
          books,
          [3, 4, 5].map((date) =>
            bankRow(day(-4, date), date * -100, `Payment of the ${date}`),
          ),
        );

        const id = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: -1200,
        });

        const page = async (list: "bank" | "books", extra: JsonObject) =>
          await send(
            db,
            org,
            "read_bank_reconciliation_list",
            listing(org, id, list, { ...extra }),
          );

        for (const list of ["bank", "books"] as const) {
          const amounts = async (extra: JsonObject) =>
            rowsIn((await page(list, extra)).items).map(({ amount }) => amount);

          await expect(amounts({})).resolves.toEqual([-300, -400, -500]);
          await expect(amounts({ p_amount: 400 })).resolves.toEqual([-400]);
          await expect(
            amounts({ p_from: day(-4, 4), p_to: day(-4, 4) }),
          ).resolves.toEqual([-400]);
          await expect(
            page(list, { p_offset: 1, p_limit: 1 }),
          ).resolves.toMatchObject({ total: 3, items: [{ amount: -400 }] });
        }

        const [row] = await listed(db, org, id, "bank");
        const [first] = await listed(db, org, id, "books");
        await match(db, org, id, [
          together(
            [readText(row?.observation_id)],
            [{ entry: readText(first?.entry_id), ordinal: 1 }],
          ),
        ]);

        for (const list of ["bank", "books"] as const) {
          await expect(
            page(list, { p_only_open: true }),
          ).resolves.toMatchObject({ total: 2 });
        }
      });
    });

    it("counts the lines of an entry on this account that are still open", async () => {
      await atDesk(async (books) => {
        const { org, bank, general, relief, ledger, other } = books;
        await moved(db, books, general, day(-4, 3), 500);

        const split = await posted(db, org, {
          ...moving(books, general, day(-4, 10), 1),
          lines: [
            line(ledger, general, "debit", 60),
            line(ledger, relief, "debit", 37),
            line(ledger, relief, "debit", 5),
            line(other, general, "credit", 60),
            line(other, relief, "credit", 42),
          ],
        });

        await imported(db, books, [
          bankRow(day(-4, 4), 500, "Alone"),
          bankRow(day(-4, 11), 97, "Two of them"),
        ]);

        const id = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 597,
        });

        const counted = async (extra: JsonObject = {}) =>
          (await listed(db, org, id, "books", extra)).map(
            ({ amount, open_in_entry: open }) => [amount, open],
          );

        await expect(counted()).resolves.toEqual([
          [500, 1],
          [60, 3],
          [37, 3],
          [5, 3],
        ]);
        await expect(
          counted({ p_amount: 37, p_only_open: true }),
        ).resolves.toEqual([[37, 3]]);
        await expect(
          match(db, org, id, [
            together(
              [await bankId(db, org, id, "Two of them")],
              [
                { entry: split, ordinal: 1 },
                { entry: split, ordinal: 2 },
              ],
            ),
          ]),
        ).resolves.toMatchObject(APPLIED);
        await expect(counted()).resolves.toEqual([
          [500, 1],
          [60, 1],
          [37, 1],
          [5, 1],
        ]);

        const [alone] = await listed(db, org, id, "books");
        await match(db, org, id, [
          together(
            [await bankId(db, org, id, "Alone")],
            [{ entry: readText(alone?.entry_id) }],
          ),
        ]);
        await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
          APPLIED,
        );

        const next = await begun(db, org, bank, {
          end_date: lastDay(-3),
          closing_balance: 0,
        });

        await expect(listed(db, org, next, "books")).resolves.toMatchObject([
          { amount: 5, open_in_entry: 1 },
        ]);
      });
    });

    it("finds the open lines of an entry by what they add up to, as well as by their own amount", async () => {
      await atDesk(async (books) => {
        const { org, bank, general, relief, ledger, other } = books;
        await moved(db, books, general, day(-4, 3), 9700);
        await moved(db, books, general, day(-4, 3), 11_700);

        const split = await posted(db, org, {
          ...moving(books, general, day(-4, 10), 1),
          lines: [
            line(ledger, general, "debit", 6000),
            line(ledger, relief, "debit", 3700),
            line(ledger, relief, "debit", 2000),
            line(other, general, "credit", 6000),
            line(other, relief, "credit", 5700),
          ],
        });

        await posted(db, org, {
          ...moving(books, general, day(-4, 12), 1),
          lines: [
            line(other, general, "debit", 800),
            line(other, relief, "debit", 300),
            line(ledger, general, "credit", 800),
            line(ledger, relief, "credit", 300),
          ],
        });

        await imported(db, books, [bankRow(day(-4, 11), 2000, "Twenty")]);

        const id = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 0,
        });

        const found = async (amount: number, onlyOpen = true) =>
          (
            await listed(db, org, id, "books", {
              p_amount: amount,
              p_only_open: onlyOpen,
            })
          ).map((one) => one.amount);

        await expect(found(11_700)).resolves.toEqual([
          11_700, 6000, 3700, 2000,
        ]);
        await expect(found(-11_700)).resolves.toEqual([
          11_700, 6000, 3700, 2000,
        ]);
        await expect(found(1100)).resolves.toEqual([-800, -300]);
        await expect(found(-1100)).resolves.toEqual([-800, -300]);
        await expect(found(9700)).resolves.toEqual([9700]);
        await expect(found(3700)).resolves.toEqual([3700]);
        await expect(
          match(db, org, id, [
            together(
              [await bankId(db, org, id, "Twenty")],
              [{ entry: split, ordinal: 3 }],
            ),
          ]),
        ).resolves.toMatchObject(APPLIED);

        for (const onlyOpen of [true, false]) {
          await expect(found(9700, onlyOpen)).resolves.toEqual([
            9700, 6000, 3700,
          ]);
          await expect(found(11_700, onlyOpen)).resolves.toEqual([11_700]);
        }
      });
    });

    it("doesn't add the open items of the opening up", async () => {
      await inTx(db, async () => {
        const { org, bank } = await desk(db);
        const id = await begun(db, org, bank, FIRST);

        const found = async (amount: number) =>
          (await listed(db, org, id, "books", { p_amount: amount })).map(
            (one) => one.amount,
          );

        await expect(found(-30_000)).resolves.toEqual([-30_000]);
        await expect(found(-50_000)).resolves.toEqual([]);
      });
    });

    describe("a line of the same amount just after the statement", () => {
      const seenBeside = async (
        booked: [date: string, cents: number, extra?: JsonObject][],
        seen: string,
      ) => {
        let days: unknown[] = [];
        await atDesk(async (books) => {
          const { org, bank, general } = books;

          for (const [date, cents, extra] of booked) {
            await moved(db, books, general, date, cents, extra);
          }

          await imported(db, books, [bankRow(seen, -5000, "Payment")]);

          const id = await begun(db, org, bank, {
            end_date: lastDay(-4),
            closing_balance: -5000,
          });

          days = (await listed(db, org, id, "bank")).map(
            ({ line_after: after }) => after,
          );
        });

        return days;
      };

      const seen = dayAfter(lastDay(-4), -2);

      it.each<[string, [date: string, cents: number][], string, string | null]>(
        [
          ["the day after it", [[day(-3, 1), -5000]], lastDay(-4), day(-3, 1)],
          [
            "seven days from the row",
            [[dayAfter(seen, 7), -5000]],
            seen,
            dayAfter(seen, 7),
          ],
          ["eight days from it", [[dayAfter(seen, 8), -5000]], seen, null],
          ["on its last day", [[lastDay(-4), -5000]], lastDay(-4), null],
          ["the other way round", [[day(-3, 1), 5000]], lastDay(-4), null],
          ["of another amount", [[day(-3, 1), -5001]], lastDay(-4), null],
          [
            "twice, the first one",
            [
              [day(-3, 3), -5000],
              [day(-3, 2), -5000],
            ],
            lastDay(-4),
            day(-3, 2),
          ],
        ],
      )("is named with its day: %s", async (_name, booked, at, after) => {
        await expect(seenBeside(booked, at)).resolves.toEqual([after]);
      });

      it("isn't named once it is matched or reversed, nor on a row that is matched, and an entry and its reversal can be matched on the next statement", async () => {
        await atDesk(async (books) => {
          const { org, bank, general } = books;
          const seenOn = lastDay(-4);

          const wrong = await moved(db, books, general, day(-3, 2), -5000, {
            reason: "Dated too late",
          });

          await imported(db, books, [bankRow(day(-3, 2), -5000, "Another")]);

          const first = await begun(db, org, bank, {
            end_date: lastDay(-4),
            closing_balance: 0,
          });

          await expect(settle(db, org, first, "finish")).resolves.toMatchObject(
            APPLIED,
          );

          const second = await begun(db, org, bank, {
            end_date: lastDay(-3),
            closing_balance: -10_000,
          });

          await imported(db, books, [bankRow(seenOn, -5000, "Payment")]);
          await expect(settle(db, org, first, "reopen")).resolves.toMatchObject(
            APPLIED,
          );
          await expect(
            save(
              books,
              { end_date: lastDay(-4), closing_balance: -5000 },
              await workOf(db, org, first),
            ),
          ).resolves.toMatchObject(APPLIED);

          const named = async () =>
            (await listed(db, org, first, "bank")).map(
              ({ line_after: after }) => after,
            );

          await expect(named()).resolves.toEqual([day(-3, 2)]);

          await match(db, org, second, [
            together(
              [await bankId(db, org, second, "Another")],
              [{ entry: wrong }],
            ),
          ]);
          await expect(named()).resolves.toEqual([null]);

          const [taken] = await listed(db, org, second, "matches");
          await match(db, org, second, [], [readText(taken?.match_id)]);
          await expect(named()).resolves.toEqual([day(-3, 2)]);

          const back = await posted(
            db,
            org,
            reversing(wrong, { entry_date: day(-3, 2) }),
          );

          await expect(named()).resolves.toEqual([null]);

          const right = await moved(db, books, general, seenOn, -5000, {
            reason: "With the day of the bank",
          });

          await moved(db, books, general, day(-3, 3), -5000, {
            reason: "Its own payment",
          });
          await expect(named()).resolves.toEqual([day(-3, 3)]);
          await expect(
            match(db, org, first, [
              together(
                [await bankId(db, org, first, "Payment")],
                [{ entry: right }],
              ),
            ]),
          ).resolves.toMatchObject(APPLIED);
          await expect(named()).resolves.toEqual([null]);
          await expect(settle(db, org, first, "finish")).resolves.toMatchObject(
            APPLIED,
          );
          await expect(
            match(db, org, second, [
              together([], [{ entry: wrong }, { entry: back }]),
            ]),
          ).resolves.toMatchObject(APPLIED);
        });
      });

      it("takes the open lines of an entry as one amount, as well as each by itself", async () => {
        await atDesk(async (books) => {
          const { org, bank, general, relief, ledger, other } = books;
          const at = lastDay(-4);
          const nextDay = day(-3, 1);

          const deposit = await posted(db, org, {
            ...moving(books, general, nextDay, 1),
            lines: [
              line(ledger, general, "debit", 6000),
              line(ledger, relief, "debit", 3700),
              line(ledger, relief, "debit", 200),
              line(other, general, "credit", 6000),
              line(other, relief, "credit", 3900),
            ],
          });

          await imported(db, books, [bankRow(nextDay, 200, "Two")]);

          const first = await begun(db, org, bank, {
            end_date: at,
            closing_balance: 0,
          });

          await expect(settle(db, org, first, "finish")).resolves.toMatchObject(
            APPLIED,
          );

          const second = await begun(db, org, bank, {
            end_date: lastDay(-3),
            closing_balance: 0,
          });

          await imported(db, books, [
            bankRow(at, 9900, "All of it"),
            bankRow(at, 9700, "Two of three"),
            bankRow(at, 3700, "One"),
            bankRow(at, 9800, "None"),
          ]);
          await expect(settle(db, org, first, "reopen")).resolves.toMatchObject(
            APPLIED,
          );

          const named = async () =>
            Object.fromEntries(
              (await listed(db, org, first, "bank")).map(
                ({ description, line_after: after }) => [
                  readText(description),
                  after,
                ],
              ),
            );

          await expect(named()).resolves.toEqual({
            "All of it": nextDay,
            "Two of three": null,
            One: nextDay,
            None: null,
          });
          await expect(
            match(db, org, second, [
              together(
                [await bankId(db, org, second, "Two")],
                [{ entry: deposit, ordinal: 3 }],
              ),
            ]),
          ).resolves.toMatchObject(APPLIED);
          await expect(named()).resolves.toEqual({
            "All of it": null,
            "Two of three": nextDay,
            One: nextDay,
            None: null,
          });
        });
      });

      it("can be corrected back to nothing where it was corrected before, and entered with the day of the bank", async () => {
        await atDesk(async (books) => {
          const { org, bank, general, relief, ledger, other } = books;
          const nextDay = day(-3, 2);

          const printer = await moved(db, books, general, nextDay, -5000, {
            reason: "Printer",
          });

          const moving20 = await posted(
            db,
            org,
            moving(books, general, nextDay, 1, {
              reason: "20.00 was Relief's",
              correction: "adjustment",
              corrects_entry_id: printer,
              lines: [
                line(ledger, general, "debit", 2000),
                line(other, general, "credit", 2000),
                line(ledger, relief, "credit", 2000),
                line(other, relief, "debit", 2000),
              ],
            }),
          );

          await imported(db, books, [bankRow(lastDay(-4), -5000, "PRINTER")]);

          const first = await begun(db, org, bank, {
            end_date: lastDay(-4),
            closing_balance: -5000,
          });

          await expect(listed(db, org, first, "bank")).resolves.toMatchObject([
            { line_after: nextDay },
          ]);

          const back = await posted(
            db,
            org,
            moving(books, general, nextDay, 1, {
              reason: "Back to nothing",
              correction: "adjustment",
              corrects_entry_id: moving20,
              lines: [
                line(ledger, general, "debit", 3000),
                line(other, general, "credit", 3000),
                line(ledger, relief, "debit", 2000),
                line(other, relief, "credit", 2000),
              ],
            }),
          );

          const right = await moved(db, books, general, lastDay(-4), -5000, {
            reason: "Printer, with the day of the bank",
          });

          await expect(
            match(db, org, first, [
              together(
                [await bankId(db, org, first, "PRINTER")],
                [{ entry: right }],
              ),
            ]),
          ).resolves.toMatchObject(APPLIED);
          await expect(settle(db, org, first, "finish")).resolves.toMatchObject(
            APPLIED,
          );

          const second = await begun(db, org, bank, {
            end_date: lastDay(-3),
            closing_balance: -5000,
          });

          await expect(
            match(db, org, second, [
              together(
                [],
                [
                  { entry: printer },
                  { entry: moving20, ordinal: 1 },
                  { entry: moving20, ordinal: 3 },
                  { entry: back, ordinal: 1 },
                  { entry: back, ordinal: 3 },
                ],
              ),
            ]),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            settle(db, org, second, "finish"),
          ).resolves.toMatchObject(APPLIED);
        });
      });

      it("names no reversal", async () => {
        await atDesk(async (books) => {
          const { org, bank, general } = books;
          const gift = await moved(db, books, general, day(-4, 20), 5000);
          await posted(db, org, reversing(gift, { entry_date: day(-3, 2) }));
          await imported(db, books, [bankRow(lastDay(-4), -5000, "Payment")]);

          const id = await begun(db, org, bank, {
            end_date: lastDay(-4),
            closing_balance: -5000,
          });

          await expect(listed(db, org, id, "bank")).resolves.toMatchObject([
            { line_after: null },
          ]);
        });
      });
    });

    it("counts in the balance of the books and the Fund shares what is dated through the last day, and nothing after it", async () => {
      await atDesk(async (books) => {
        const { org, bank, general, relief } = books;
        await moved(db, books, general, day(-4, 3), 5000);
        await moved(db, books, general, lastDay(-4), 700);
        await moved(db, books, general, day(-3, 1), 90);
        await moved(db, books, relief, day(-3, 1), 8);

        const id = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 0,
        });

        const { figures } = await shown(db, org, id);
        expect(figures).toMatchObject({ book_balance: 5700 });
        expect(sharesOf(figures)).toEqual({ [general]: 5700 });
      });
    });

    it("shows the share of a Fund that serves one worker without its name", async () => {
      await atDesk(async (books) => {
        const { org, general } = books;
        const { id } = await finished(books);

        const shares = async () => {
          const now = readRow((await shown(db, org, id)).figures);
          const then = readRow((await held(db, org, id, 1)).figures);

          return [now.funds, then.funds];
        };

        const share = (name: string | null) => [
          { fund_id: general, fund_name: name, amount: 10_000 },
        ];

        await role(db, null);

        const { rows } = await db.query(
          "SELECT name FROM public.funds WHERE id = $1",
          [general],
        );

        const name = readText(readRow(rows[0]).name);
        await expect(shares()).resolves.toEqual([share(name), share(name)]);
        await role(db, null);
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          "UPDATE public.funds SET fund_kind = 'missionary', missionary_id = gen_random_uuid() WHERE id = $1",
          [general],
        );
        await db.query("SET LOCAL session_replication_role = origin");
        await expect(shares()).resolves.toEqual([share(null), share(null)]);
      });
    });
  });

  describe("rights and boundaries", () => {
    const commandsFor = async (books: Desk) => {
      const { org, bank, ledger } = books;
      const { id } = await oneMonth(books);
      const work = await workOf(db, org, id);

      const scope = {
        p_tenant_id: org.tenant,
        p_legal_entity_id: org.entity,
      };

      return {
        id,
        commands: {
          read_bank_reconciliations: scope,
          read_bank_reconciliation: { ...scope, p_reconciliation_id: id },
          read_bank_reconciliation_list: listing(org, id, "bank"),
          read_finished_bank_reconciliation: {
            ...scope,
            p_reconciliation_id: id,
            p_sequence: 1,
            p_offset: 0,
            p_limit: 50,
          },
          link_bank_ledger: linking(org, bank, ledger.id, 1),
          save_bank_reconciliation: saving(
            org,
            bank,
            { end_date: lastDay(-4), closing_balance: 5 },
            work,
          ),
          change_bank_matches: matching(org, work, [], [randomUUID()]),
          settle_bank_reconciliation: settling(org, work, "finish"),
        },
      };
    };

    it("refuses everyone without the right or from another organization, with no effect", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        const { commands } = await commandsFor(books);
        const { B } = await seedTwoTenants(db);
        const before = await kept(db, org.tenant);

        for (const who of [
          await staff(db, org, "development"),
          await staff(db, org, "member_care"),
          await staff(db, B, "finance"),
        ]) {
          for (const call of RECONCILIATION_CALLS) {
            expect(
              (await callReconciliation(db, who, call, commands[call])).error,
              call,
            ).toMatchObject(DENIED);
          }
        }

        await expect(kept(db, org.tenant)).resolves.toEqual(before);
      });
    });

    it("finds nothing of another entity, by any id, for a person of the other one", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        const { id, commands } = await commandsFor(books);
        const neighbour = await neighbourOf(db, org);

        for (const call of RECONCILIATION_CALLS) {
          await expect(
            send(db, org, call, commands[call], neighbour.finance),
            call,
          ).resolves.toEqual(NOT_FOUND);
        }

        await expect(shown(db, org, id)).resolves.toMatchObject({
          state: "working",
        });
      });
      await inTx(db, async () => {
        const started = await entryBooks(db);

        const mine = await deskOn(
          db,
          started.org,
          started.general,
          started.relief,
        );

        const { id, commands } = await commandsFor(mine);
        const theirs = await neighbourBooks(db, started);

        for (const call of RECONCILIATION_CALLS.filter(
          (one) => one !== "read_bank_reconciliations",
        )) {
          await expect(
            send(db, theirs.org, call, {
              ...commands[call],
              p_legal_entity_id: theirs.org.entity,
            }),
            call,
          ).resolves.toEqual(NOT_FOUND);
        }

        const own = await deskOn(db, theirs.org, theirs.general, theirs.relief);

        const other = await begun(db, theirs.org, own.bank, {
          end_date: lastDay(-4),
          closing_balance: 0,
        });

        await expect(
          match(db, theirs.org, other, [
            together(
              [await bankId(db, mine.org, id, "Gift A")],
              [
                {
                  entry: readText(
                    (await listed(db, mine.org, id, "books"))[0]?.entry_id,
                  ),
                },
              ],
            ),
          ]),
        ).resolves.toEqual(refused("match_member_unknown"));
      });
    });

    it("asks for accounting.view to read and accounting.manage_setup to work", async () => {
      await inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT p.proname AS name,
                  (regexp_match(p.prosrc, 'begin_human_command[(]p_tenant_id, ''([a-z_.]+)'''))[1] AS asked
             FROM pg_proc p
            WHERE p.pronamespace = 'tenant_guard'::regnamespace AND p.proname = ANY($1)`,
          [RECONCILIATION_CALLS],
        );

        expect(
          Object.fromEntries(rows.map(({ name, asked }) => [name, asked])),
        ).toEqual(
          Object.fromEntries(
            RECONCILIATION_CALLS.map((call) => [
              call,
              call.startsWith("read_")
                ? "accounting.view"
                : "accounting.manage_setup",
            ]),
          ),
        );
      });
    });

    it("closes the tables and the functions to every other role", async () => {
      await atDesk(async ({ org }) => {
        for (const table of RECONCILIATION_TABLES) {
          for (const sql of [
            `SELECT * FROM ${table}`,
            `DELETE FROM ${table}`,
          ]) {
            for (const name of ["anon", "service_role"]) {
              await role(db, name);
              await expect(
                attempt(db, sql),
                `${name}: ${sql}`,
              ).resolves.toMatchObject(DENIED);
            }

            await expect(
              asCaller(db, org.finance, sql),
              sql,
            ).resolves.toMatchObject(DENIED);
          }
        }

        await role(db, null);

        const { rows } = await db.query(
          `SELECT p.oid::regprocedure::text AS name, r.rolname::text AS who
             FROM pg_proc AS p CROSS JOIN pg_roles AS r
            WHERE (p.proname = ANY($1)
                   OR p.pronamespace = 'private'::regnamespace
                      AND p.proname ~ '(bank_reconcil|bank_ledger|bank_evidence_changes|bank_fund_shares|reconciled|misfit)')
              AND NOT r.rolsuper
              AND r.rolname NOT IN ('tenant_guard', 'postgres')
              AND (p.pronamespace = 'private'::regnamespace
                   OR NOT pg_has_role(r.oid, 'authenticated', 'USAGE'))
              AND has_function_privilege(r.oid, p.oid, 'EXECUTE')`,
          [RECONCILIATION_CALLS],
        );

        expect(rows).toEqual([]);
      });
    });

    it("writes what was done in the audit log, and no text of a bank row or a person", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        const { id } = await finished(books);
        await settle(db, org, id, "reopen");
        const audits: unknown[] = [];

        for (const action of [
          "bank_ledger_linked",
          "bank_reconciliation_saved",
          "bank_reconciliation_matched",
          "bank_reconciliation_finished",
          "bank_reconciliation_reopened",
        ]) {
          const found = await auditsOf(db, org.tenant, action);
          expect(found, action).toHaveLength(1);
          audits.push(...found);
        }

        await role(db, null);

        const { rows } = await db.query(
          `SELECT v.content FROM private.bank_reconciliation_events AS v
            WHERE v.tenant_id = $1 AND v.content IS NOT NULL`,
          [org.tenant],
        );

        expect(rows).toHaveLength(1);
        expect(JSON.stringify([audits, rows])).not.toMatch(
          /Gift A|Moved money/u,
        );
      });
    });

    it("goes back only while no bank account is linked, and leaves nothing behind", async () => {
      const down = sqlOf(`rollback_${RECONCILIATION_MIGRATION}`);
      await atDesk(async () => {
        await role(db, null);
        await db.query("SAVEPOINT linked");
        await expect(db.query(down)).rejects.toMatchObject({ code: "23514" });
        await db.query("ROLLBACK TO SAVEPOINT linked");
        await db.query(
          `ALTER TABLE private.bank_ledger_links DISABLE TRIGGER USER;
           DELETE FROM private.bank_ledger_links;`,
        );
        await db.query(down);

        const { rows } = await db.query(
          `SELECT (SELECT count(*)::int FROM pg_class
                    WHERE relname ~ '^bank_(reconciliation|ledger)') AS tables,
                  (SELECT count(*)::int FROM pg_proc
                    WHERE proname ~ 'bank_(reconcil|ledger|fund|account_of|matches)|reconciled_balance|reconciled_through|evidence_changes') AS functions,
                  (SELECT count(*)::int FROM pg_trigger
                    WHERE tgname ~ 'reconciled') AS triggers`,
        );

        expect(rows).toEqual([{ tables: 0, functions: 0, triggers: 0 }]);

        for (const [name, source] of [
          [
            "read_accounting_chart",
            "20270357312000_al3702_chart_of_accounts.sql",
          ],
          [
            "accounting_account_is_used",
            "20270357352660_al3702_accounting_entries.sql",
          ],
        ] as const) {
          const { rows: texts } = await db.query<{ prosrc: string }>(
            `SELECT prosrc FROM pg_proc
              WHERE proname = $1 AND pronamespace <> 'public'::regnamespace`,
            [name],
          );

          expect(texts).toHaveLength(1);
          expect(sqlOf(source)).toContain(`AS $$${texts[0]?.prosrc}$$;`);
        }
      });
    });
  });
});

import { lostPosting } from "./lost-posting-harness";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  integer,
} from "fast-check";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { startedOrg } from "../issue-1041/accounting-policy-harness";
import {
  rowCounts,
  seedTodaysRecords,
} from "../issue-1041/accounting-source-readiness-harness";
import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import { LIVE_BALANCE_MIGRATION } from "../issue-1140/occurrences-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import {
  ENTRIES,
  ENTRY_CALLS,
  ITSELF,
  LAST,
  LINES,
  SETTLE,
  callEntries,
  entryBooks,
  entryOf,
  idsOf,
  line,
  listEntries,
  neighbourBooks,
  plant,
  plantLines,
  plantedSpending,
  post,
  postFromSource,
  posted,
  posting,
  preview,
  previewed,
  readEntry,
  reversing,
  send,
  spending,
  stored,
} from "./accounting-entries-harness";
import type { Books } from "./accounting-entries-harness";
import {
  act,
  changing as changingPeriod,
  hardClose,
  month,
  send as sendPeriod,
  softClose,
  tenantAdmin,
} from "./accounting-periods-harness";
import {
  accountFor,
  addFund,
  adding,
  auditsOf,
  change,
  changing,
  retiring,
} from "./chart-of-accounts-harness";
import {
  DISPUTE_FUND_MIGRATION,
  LOCKS_MIGRATION,
  MISSIONARY_MIGRATION,
} from "./missionary-gifts-harness";
import {
  addDonor,
  insertOutsideBooks,
  postGift,
  rowsOf,
  setTaxTimeZone,
  sha256,
} from "./native-books-harness";
import {
  filesFrom as fieldFilesFrom,
  newestFirst,
} from "../issue-1133/field-files";
import { filesFrom } from "./books-files";
import { STEPS_MIGRATION } from "./dispute-steps-harness";
import {
  OPENINGS_MIGRATION,
  POSTING_MIGRATION,
  sqlOf,
} from "./posted-gifts-harness";

const committed: CommittedFixtures = { tenants: [], users: [] };

const APPLIED = { outcome: "applied" };

const STALE = { outcome: "stale" };

const CONFLICT = { outcome: "semantic_conflict" };

const DENIED = { code: "42501" };

const NOTHING = { entries: 0, lines: 0 };

const FOURTH = month(-4);

const refusedBy = (reason: string) => ({ outcome: "refused", reason });

const NATIVE_MIGRATION = "20270357352660_al3702_accounting_entries.sql";

const inBooks = async (db: Client, run: (books: Books) => Promise<void>) => {
  await inTx(db, async () => {
    await run(await entryBooks(db));
  });
};

const onDeposit = async (db: Client, books: Books): Promise<Books> => {
  const { org } = books;
  const deposits = await accountFor(db, org, "other_asset");

  await expect(
    change(
      db,
      org,
      adding(org, {
        p_chart_role: "other_asset",
        p_number: "1410",
        p_name: "Other deposits",
      }),
    ),
  ).resolves.toMatchObject(APPLIED);

  return { ...books, bank: deposits };
};

const askForTwo = async (
  db: Client,
  tenant: string,
  mode: string,
  above: number | null = null,
) => {
  await role(db, null);
  await db.query(
    `INSERT INTO public.contribution_approval_policies (tenant_id, ownership_mode, second_approver_amount_cents)
     VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id) DO UPDATE
       SET ownership_mode = EXCLUDED.ownership_mode,
           second_approver_amount_cents = EXCLUDED.second_approver_amount_cents`,
    [tenant, mode, above],
  );
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-3702: the entries of Native books", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterEach(async () => {
    if (committed.tenants.length === 0) {
      return;
    }

    await removeTenantsAndLogins(db, committed);
    assert.deepEqual(await leftovers(db, committed), {});
    committed.tenants.length = 0;
    committed.users.length = 0;
  });

  afterAll(async () => {
    try {
      assert.deepEqual((await foreignKeyOrphans(db)).orphans, []);
    } finally {
      await db.end();
    }
  });

  describe("what the database itself refuses, at commit, from its owner too", () => {
    const planting = async (
      row: (books: Books) => Parameters<typeof plant>[2],
    ) => {
      const refusals = new Set<string>();

      await inBooks(db, async (books) => {
        const { org } = books;

        for (const mode of ["origin", "replica"]) {
          await db.query(
            "SELECT set_config('session_replication_role', $1, true)",
            [mode],
          );
          const answer = await plant(db, org, row(books));

          refusals.add(
            answer.ok ? "taken" : `${answer.code} ${answer.message}`,
          );
        }

        await expect(stored(db, org)).resolves.toEqual(NOTHING);
      });

      return [...refusals];
    };

    it("takes a balanced entry, planted by its owner", async () => {
      await inBooks(db, async (books) => {
        await expect(
          plant(db, books.org, {
            lines: plantedSpending(books, books.general),
          }),
        ).resolves.toMatchObject({ ok: true });
        await expect(stored(db, books.org)).resolves.toEqual({
          entries: 1,
          lines: 2,
        });
      });
    });

    it("refuses an entry whose sides differ, or whose amount is not its total", async () => {
      await expect(
        planting((books) => {
          const [first] = plantedSpending(books, books.general);

          return {
            lines: [
              { ...first },
              { account: books.bank, fund: books.general, credit: 12_400 },
            ],
          };
        }),
      ).resolves.toEqual(["23514 accounting_entry_unbalanced"]);
      await expect(
        planting((books) => ({
          lines: plantedSpending(books, books.general),
          amount: 12_499,
        })),
      ).resolves.toEqual(["23514 accounting_entry_unbalanced"]);
    });

    it("refuses an entry with no lines", async () => {
      await expect(
        planting(() => ({
          lines: [],
        })),
      ).resolves.toEqual(["23514 accounting_entry_unbalanced"]);
    });

    it("refuses two Funds that are wrong by equal amounts", async () => {
      await expect(
        planting((books) => {
          const [first] = plantedSpending(books, books.general);

          return {
            lines: [
              { ...first },
              { account: books.bank, fund: books.relief, credit: 12_500 },
            ],
          };
        }),
      ).resolves.toEqual(["23514 accounting_entry_fund_unbalanced"]);
    });

    it("refuses an entry whose rows are not what its text says", async () => {
      for (const text of [
        (content: string) => content.replace("12500", "12501"),
        (content: string) => content.replace("Planted.", "Changed."),
      ]) {
        await expect(
          planting((books) => ({
            lines: plantedSpending(books, books.general),
            text,
          })),
        ).resolves.toEqual(["23514 accounting_entry_differs_from_its_text"]);
      }
    });

    it("refuses an entry dated before the opening", async () => {
      await expect(
        planting((books) => ({
          lines: plantedSpending(books, books.general),
          date: month(-5),
        })),
      ).resolves.toEqual(["23514 accounting_entry_before_opening"]);
    });

    it("refuses an entry in a hard-closed period, and takes one in the next", async () => {
      await inBooks(db, async (books) => {
        const { org } = books;
        const lines = plantedSpending(books, books.general);
        await softClose(db, org, FOURTH);
        await hardClose(db, org, FOURTH);
        await expect(
          plant(db, org, { lines, date: `${FOURTH.slice(0, 8)}28` }),
        ).resolves.toMatchObject({
          ok: false,
          message: "accounting_entry_period_hard_closed",
        });
        await expect(
          plant(db, org, { lines, date: month(-3) }),
        ).resolves.toMatchObject({ ok: true });
      });
    });

    it("refuses an entry in books the entity has left", async () => {
      await inBooks(db, async (books) => {
        await expect(
          insertOutsideBooks(db, books.org, "xero", 2),
        ).resolves.toMatchObject({ ok: true });
        await expect(
          plant(db, books.org, {
            lines: plantedSpending(books, books.general),
          }),
        ).resolves.toMatchObject({
          ok: false,
          message: "accounting_entry_books_not_open",
        });
      });
    });

    it("refuses an account of other books, or under another role", async () => {
      await inBooks(db, async (books) => {
        const other = await entryBooks(db);
        const [first, second] = plantedSpending(books, books.general);

        await db.query("SET LOCAL session_replication_role = replica");
        await expect(
          plant(db, books.org, {
            lines: [first, { ...second, account: other.bank }],
          }),
        ).resolves.toMatchObject({
          ok: false,
          message: "accounting_entry_account_not_in_books",
        });
        await db.query("SET LOCAL session_replication_role = origin");
        await expect(
          plant(db, books.org, {
            lines: [first, { ...second, accountRole: "other_asset" }],
          }),
        ).resolves.toMatchObject({
          ok: false,
          message: "accounting_entry_account_not_in_books",
        });
      });
    });

    it("refuses a Fund of another organization, and a missionary's own Fund", async () => {
      await inBooks(db, async (books) => {
        const other = await startedOrg(db);
        const theirs = await addFund(db, other);
        await db.query("SET LOCAL session_replication_role = replica");
        const missionarys = randomUUID();
        await db.query(
          `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, currency, fund_kind,
             missionary_id, restriction_class, fund_code)
           VALUES ($1, $2, $3, 'Support', 'usd', 'missionary', gen_random_uuid(), 'unrestricted', 'missionarys-own')`,
          [missionarys, books.org.tenant, books.org.entity],
        );

        for (const fund of [theirs, missionarys]) {
          await expect(
            plant(db, books.org, { lines: plantedSpending(books, fund) }),
          ).resolves.toMatchObject({
            ok: false,
            message: "accounting_entry_fund_not_in_books",
          });
        }

        await db.query("SET LOCAL session_replication_role = origin");
      });
    });

    it("refuses a role that an origin may not use, and a restriction the role never has", async () => {
      await inBooks(db, async (books) => {
        const { org, general, bank } = books;
        const { id } = await accountFor(db, org, "payable");
        const payable = { id, accountRole: "payable" };

        const netAssets = await accountFor(
          db,
          org,
          "net_assets_without_donor_restrictions",
        );

        const [, credit] = plantedSpending(books, general);

        const refusals: Parameters<typeof plant>[2][] = [
          {
            lines: [{ account: payable, fund: general, debit: 12_500 }, credit],
          },
          {
            origin: "source_fact",
            lines: [
              {
                account: netAssets,
                fund: general,
                debit: 12_500,
                restriction: "without_donor_restrictions",
              },
              credit,
            ],
          },
          {
            lines: [
              {
                account: books.expense,
                fund: general,
                debit: 12_500,
                restriction: "with_donor_restrictions",
              },
              credit,
            ],
          },
        ];

        for (const row of refusals) {
          await expect(plant(db, org, row)).resolves.toMatchObject({
            ok: false,
            message: "accounting_entry_role_refused",
          });
        }

        await expect(
          plant(db, org, {
            origin: "opening",
            lines: [
              { account: bank, fund: general, debit: 12_500 },
              {
                account: netAssets,
                fund: general,
                credit: 12_500,
                restriction: "without_donor_restrictions",
              },
            ],
          }),
        ).resolves.toMatchObject({ ok: true });
      });
    });

    it("refuses a reversal that is not exact or is dated before its original", async () => {
      await inBooks(db, async (books) => {
        const { org, general, relief, expense, bank } = books;
        const id = await posted(db, org, entryOf(books));

        const reversed = (fund: string, cents: number) => [
          {
            account: expense,
            fund,
            credit: cents,
            restriction: "without_donor_restrictions",
          },
          { account: bank, fund, debit: cents },
        ];

        const corrects = { correction: "reversal", corrects: id };

        for (const row of [
          { lines: reversed(general, 12_400) },
          { lines: reversed(relief, 12_500) },
          { lines: plantedSpending(books, general) },
          { lines: reversed(general, 12_500), date: month(-2) },
        ]) {
          await expect(
            plant(db, org, { ...corrects, ...row }),
          ).resolves.toMatchObject({
            ok: false,
            message: "accounting_entry_not_an_exact_reversal",
          });
        }

        await expect(
          plant(db, org, { ...corrects, lines: reversed(general, 12_500) }),
        ).resolves.toMatchObject({ ok: true });
        await expect(
          plant(db, org, { ...corrects, lines: reversed(general, 12_500) }),
        ).resolves.toMatchObject({
          ok: false,
          constraint: "accounting_entries_corrects_key",
        });
      });
    });

    it("refuses a correction by hand of an entry from a source fact", async () => {
      await inBooks(db, async (books) => {
        const { org, general } = books;

        const source = await plant(db, org, {
          origin: "source_fact",
          kind: "release",
          lines: plantedSpending(books, general),
        });

        expect(source.ok).toBe(true);
        await expect(
          plant(db, org, {
            correction: "adjustment",
            corrects: source.id,
            lines: plantedSpending(books, general),
          }),
        ).resolves.toMatchObject({
          ok: false,
          message: "accounting_entry_from_source",
        });
      });
    });

    it("refuses a correction of itself, or of an entry that is not in these books", async () => {
      await inBooks(db, async (books) => {
        const { org, general } = books;
        const other = await neighbourBooks(db, books);
        const theirs = await posted(db, other.org, entryOf(other));
        const lines = plantedSpending(books, general);

        for (const [mode, corrects] of [
          ["origin", ITSELF],
          ["replica", ITSELF],
          ["replica", randomUUID()],
          ["replica", theirs],
        ] as const) {
          await db.query(
            "SELECT set_config('session_replication_role', $1, true)",
            [mode],
          );
          await expect(
            plant(db, org, { correction: "adjustment", corrects, lines }),
            `${mode} ${corrects}`,
          ).resolves.toMatchObject({
            ok: false,
            message: "accounting_entry_corrects_unknown",
          });
        }

        await db.query("SET LOCAL session_replication_role = origin");
        await expect(stored(db, org)).resolves.toEqual({
          entries: 1,
          lines: 2,
        });
      });
    });

    it("refuses a line of the entry that comes back later", async () => {
      await inBooks(db, async (books) => {
        const { org, general } = books;
        const lines = plantedSpending(books, general);
        const { id } = await plant(db, org, { lines });
        await role(db, null);
        await db.query("COMMIT");
        committed.tenants.push(org.tenant);
        committed.users.push(org.finance.user);
        await db.query("BEGIN");
        await db.query(
          `ALTER TABLE ${LINES} DISABLE TRIGGER accounting_entry_lines_no_mutate`,
        );
        await db.query(`DELETE FROM ${LINES} WHERE entry_id = $1`, [id]);
        await expect(
          plantLines(db, org.tenant, id, lines),
        ).resolves.toMatchObject({
          ok: false,
          message: "accounting_entry_closed",
        });
      });
    });

    it("refuses a line added later, beyond the text, or to no entry", async () => {
      await inBooks(db, async (books) => {
        const { org, general } = books;
        const lines = plantedSpending(books, general);
        const extra = plantedSpending(books, general);
        await expect(
          plant(db, org, { lines, extraLines: extra }),
        ).resolves.toMatchObject({
          ok: false,
          message: "accounting_entry_closed",
        });
        await expect(
          plantLines(db, org.tenant, randomUUID(), extra),
        ).resolves.toMatchObject({
          ok: false,
          code: "23503",
          constraint: "accounting_entry_lines_entry_fk",
        });

        const { id, ok } = await plant(db, org, { lines });
        expect(ok).toBe(true);
        await role(db, null);
        await db.query("COMMIT");
        committed.tenants.push(org.tenant);
        committed.users.push(org.finance.user);
        await db.query("BEGIN");

        for (const mode of ["origin", "replica"]) {
          await db.query(
            "SELECT set_config('session_replication_role', $1, true)",
            [mode],
          );
          await expect(
            plantLines(db, org.tenant, id, extra, lines.length),
          ).resolves.toMatchObject({
            ok: false,
            message: "accounting_entry_closed",
          });

          for (const { table, truncate } of [
            {
              table: ENTRIES,
              truncate: `ALTER TABLE ${LINES} DISABLE TRIGGER accounting_entry_lines_no_truncate;
               TRUNCATE ${ENTRIES} CASCADE`,
            },
            { table: LINES, truncate: `TRUNCATE ${LINES} CASCADE` },
          ]) {
            for (const sql of [
              `UPDATE ${table} SET tenant_id = tenant_id WHERE tenant_id = '${org.tenant}'`,
              `DELETE FROM ${table} WHERE tenant_id = '${org.tenant}'`,
              truncate,
            ]) {
              await expect(
                attempt(db, sql),
                `${mode}: ${sql}`,
              ).resolves.toMatchObject({
                ok: false,
                message: "posted_fact_immutable",
              });
            }
          }
        }

        await db.query("SET LOCAL session_replication_role = origin");
        await expect(stored(db, org)).resolves.toEqual({
          entries: 1,
          lines: 2,
        });
      });
    });

    it("refuses a line with both sides, none, or no positive amount", async () => {
      await inBooks(db, async (books) => {
        const { org, general, bank } = books;

        for (const sides of [
          { debit: 100, credit: 100 },
          {},
          { debit: 0 },
          { debit: -100 },
        ]) {
          await expect(
            plant(db, org, {
              amount: 100,
              lines: [{ account: bank, fund: general, ...sides }],
            }),
            JSON.stringify(sides),
          ).resolves.toMatchObject({
            ok: false,
            constraint: "accounting_entry_lines_side_check",
          });
        }
      });
    });

    it("refuses a digest that is not that of the text", async () => {
      await inBooks(db, async (books) => {
        await expect(
          plant(db, books.org, {
            lines: plantedSpending(books, books.general),
            digest: "0".repeat(64),
          }),
        ).resolves.toMatchObject({
          ok: false,
          constraint: "accounting_entries_digest_check",
        });
      });
    });
  });

  describe("posting by hand", () => {
    it("previews without storing, then posts the entry with its audit row", async () => {
      await inBooks(db, async (books) => {
        const { org, general, relief, bank, expense } = books;

        const entry = entryOf(books, {
          reason: "  Rent for the office. \n",
          lines: [...spending(books, general), ...spending(books, relief, 50)],
        });

        const seen = await previewed(db, org, entry);
        expect(seen).toMatchObject({
          outcome: "found",
          amount: 12_550,
          refusals: [],
          funds: [
            {
              fund_id: general,
              fund_name: "Clean water",
              debit_amount: 12_500,
              credit_amount: 12_500,
            },
            { fund_id: relief, debit_amount: 50, credit_amount: 50 },
          ],
          lines: [
            {
              ordinal: 1,
              account_id: expense.id,
              account_number: expense.number,
              account_name: expense.name,
              debit_amount: 12_500,
              credit_amount: null,
              donor_restriction: "without_donor_restrictions",
            },
            {
              ordinal: 2,
              account_id: bank.id,
              donor_restriction: "not_applicable",
            },
            { ordinal: 3 },
            { ordinal: 4 },
          ],
        });
        await expect(stored(db, org)).resolves.toEqual(NOTHING);
        await expect(
          auditsOf(db, org.tenant, "accounting_entry_%"),
        ).resolves.toEqual([]);

        const command = await posting(db, org, entry);
        const id = readText(readRow(await send(db, org, command)).entry_id);
        await db.query(SETTLE);
        const [row] = await rowsOf(db, ENTRIES, [org.tenant]);
        assert.ok(row);
        expect(row).toMatchObject({
          id,
          origin: "by_hand",
          amount: 12_550,
          reason: "Rent for the office.",
          reference: "INV-204",
          posted_by: org.finance.user,
          posted_by_assignment_id: org.finance.assignment,
          command_id: command.p_command_id,
          content_sha256: sha256(readText(row.content)),
        });
        expect(JSON.parse(readText(row.content))).toMatchObject({
          format: "native_entry.v4",
          id,
          amount: 12_550,
          reason: "Rent for the office.",
        });

        const audits = await auditsOf(db, org.tenant, "accounting_entry_%");
        expect(audits).toEqual([
          {
            action: "accounting_entry_posted",
            user_id: org.finance.user,
            resource_type: "accounting_entry",
            resource_id: id,
            details: {
              assignment_id: org.finance.assignment,
              legal_entity_id: org.entity,
              native_preparation: 1,
              origin: "by_hand",
              entry_kind: "ordinary",
              entry_date: LAST,
              amount: 12_550,
              correction: null,
              corrects_entry_id: null,
              content_sha256: row.content_sha256,
              command_id: command.p_command_id,
              correlation_id: command.p_correlation_id,
            },
          },
        ]);
        expect(JSON.stringify(audits)).not.toMatch(/Rent|INV-204/u);
      });
    });

    it.each<[string, JsonObject, string]>([
      ["no reason", { reason: null }, "reason_missing"],
      ["an empty reason", { reason: " \n\t" }, "reason_missing"],
      ["a long reason", { reason: "a".repeat(501) }, "reason_too_long"],
      [
        "a reason with a control character",
        { reason: "a\u0007b" },
        "reason_malformed",
      ],
      ["a reason over two lines", { reason: "a\nb" }, "reason_malformed"],
      [
        "a long reference",
        { reference: "a".repeat(101) },
        "reference_too_long",
      ],
      [
        "a reference with a control character",
        { reference: "a\u001Bb" },
        "reference_malformed",
      ],
      [
        "a date before the opening",
        { entry_date: month(-5) },
        "before_opening",
      ],
      [
        "a date far in the future",
        { entry_date: "2126-01-31" },
        "date_in_future",
      ],
      ["no lines", { lines: [] }, "lines_missing"],
      [
        "a correction of an entry that is not there",
        {
          correction: "adjustment",
          corrects_entry_id: "00000000-0000-4000-8000-000000000001",
        },
        "entry_unknown",
      ],
      [
        "a reversal of an entry that is not there",
        {
          correction: "reversal",
          corrects_entry_id: "00000000-0000-4000-8000-000000000001",
          lines: null,
        },
        "entry_unknown",
      ],
    ])(
      "refuses %s, in the preview and when it is sent",
      async (_, extra, reason) => {
        await inBooks(db, async (books) => {
          const { org } = books;
          const entry = entryOf(books, extra);
          await expect(previewed(db, org, entry)).resolves.toMatchObject({
            refusals: [{ reason }],
          });
          await expect(post(db, org, entry)).resolves.toMatchObject(
            refusedBy(reason),
          );
          await expect(stored(db, org)).resolves.toEqual(NOTHING);
          await expect(
            auditsOf(db, org.tenant, "accounting_entry_%"),
          ).resolves.toEqual([]);
        });
      },
    );

    it("refuses an entry that is wrong in two Funds by equal amounts, and names both", async () => {
      await inBooks(db, async (books) => {
        const { org, general, relief, bank, expense } = books;

        const entry = entryOf(books, {
          lines: [
            line(expense, general, "debit", 500),
            line(bank, relief, "credit", 500),
          ],
        });

        await expect(post(db, org, entry)).resolves.toEqual({
          ...refusedBy("fund_unbalanced"),
          refusals: [
            { reason: "fund_unbalanced", fund_id: general },
            { reason: "fund_unbalanced", fund_id: relief },
          ],
        });
        await expect(stored(db, org)).resolves.toEqual(NOTHING);
      });
    });

    it("books an entry by hand only to ordinary accounts, and says why for each other role", async () => {
      await inBooks(db, async (books) => {
        const { org, general, bank } = books;
        await role(db, null);

        const { rows } = await db.query(
          "SELECT account_role, donor_restrictions[1] AS restriction FROM private.accounting_account_roles() ORDER BY place",
        );

        const outcome: Record<string, string> = {};

        for (const { account_role: name, restriction } of readRows(rows)) {
          const account = await accountFor(db, org, readText(name));

          const { refusals } = await previewed(
            db,
            org,
            entryOf(books, {
              lines: [
                line(account, general, "debit", 100, {
                  donor_restriction: readText(restriction),
                }),
                line(bank, general, "credit", 100),
              ],
            }),
          );

          outcome[account.accountRole] = JSON.stringify(refusals);
        }

        const because = (reason: string) =>
          JSON.stringify([{ line: 1, reason }]);

        expect(outcome).toEqual({
          bank: "[]",
          undeposited_funds: because("processor_account"),
          processor_clearing: because("processor_account"),
          payout_in_transit: because("processor_account"),
          processor_dispute_receivable: because("processor_account"),
          promise_receivable: because("gift_account"),
          due_from_other_funds: because("fund_loan_account"),
          other_asset: "[]",
          property_and_equipment: "[]",
          accumulated_depreciation: "[]",
          payable: because("control_account"),
          accrued_expense: "[]",
          organization_card: because("control_account"),
          conditional_gift_liability: because("gift_account"),
          agent_gift_liability: because("gift_account"),
          due_to_other_funds: because("fund_loan_account"),
          other_liability: "[]",
          net_assets_without_donor_restrictions: because("net_assets_account"),
          net_assets_with_donor_restrictions: because("net_assets_account"),
          contribution_income: because("gift_account"),
          refund: because("gift_account"),
          dispute: because("gift_account"),
          gift_in_kind_income: because("gift_account"),
          other_income: because("restriction_not_named"),
          release_from_restriction: because("restriction_release_account"),
          expense: "[]",
          processor_fee: because("processor_account"),
          dispute_fee: because("processor_account"),
          fund_transfer: because("fund_transfer_account"),
        });
      });
    });

    it("asks for the restriction only where a role has two, and refuses one the role never has", async () => {
      await inBooks(db, async (books) => {
        const { org, general, bank, expense } = books;
        const income = await accountFor(db, org, "other_income");

        const receiving = (extra: JsonObject) =>
          entryOf(books, {
            lines: [
              line(bank, general, "debit", 900),
              line(income, general, "credit", 900, extra),
            ],
          });

        await expect(previewed(db, org, receiving({}))).resolves.toMatchObject({
          refusals: [{ reason: "restriction_needed", line: 2 }],
        });
        await expect(
          previewed(
            db,
            org,
            receiving({ donor_restriction: "with_donor_restrictions" }),
          ),
        ).resolves.toMatchObject({
          refusals: [{ reason: "restriction_not_named", line: 2 }],
        });
        await expect(
          post(
            db,
            org,
            receiving({ donor_restriction: "without_donor_restrictions" }),
          ),
        ).resolves.toMatchObject(APPLIED);
        await expect(
          post(
            db,
            org,
            entryOf(books, {
              lines: [
                line(expense, general, "debit", 900, {
                  donor_restriction: "with_donor_restrictions",
                }),
                line(bank, general, "credit", 900),
              ],
            }),
          ),
        ).resolves.toMatchObject(refusedBy("restriction_needed"));
      });
    });

    it("finds an account by its role, and asks which where a role has several", async () => {
      await inBooks(db, async (books) => {
        const { org, general } = books;

        const byRole = (name: string) => ({
          entry_date: LAST,
          entry_kind: "release",
          reason: null,
          lines: [
            {
              account_role: name,
              fund_id: general,
              debit_amount: 700,
              donor_restriction: null,
            },
            {
              account_role: "contribution_income",
              fund_id: general,
              credit_amount: 700,
              donor_restriction: "without_donor_restrictions",
            },
          ],
        });

        await expect(
          postFromSource(db, org, "source_fact", byRole("bank"), null),
        ).resolves.toMatchObject(refusedBy("account_needed"));
        await expect(
          postFromSource(
            db,
            org,
            "source_fact",
            byRole("processor_clearing"),
            null,
          ),
        ).resolves.toMatchObject(APPLIED);
        await db.query(SETTLE);
        const clearing = await accountFor(db, org, "processor_clearing");
        await expect(rowsOf(db, LINES, [org.tenant])).resolves.toEqual(
          expect.arrayContaining([
            expect.objectContaining({ account_id: clearing.id }),
          ]),
        );
      });
    });

    it("refuses accounts and Funds that are not of these books, and a retired account", async () => {
      await inBooks(db, async (books) => {
        const { org, general, bank, expense } = books;
        const other = await entryBooks(db);

        for (const [lines, refusals] of [
          [
            spending({ bank: other.bank, expense }, general),
            [{ reason: "account_unknown", line: 2 }],
          ],
          [
            spending(books, other.general),
            [
              { reason: "fund_unknown", line: 1 },
              { reason: "fund_unknown", line: 2 },
            ],
          ],
        ] as const) {
          await expect(
            previewed(db, org, entryOf(books, { lines: [...lines] })),
          ).resolves.toMatchObject({ refusals });
        }

        await expect(
          change(db, org, retiring(org, bank)),
        ).resolves.toMatchObject(APPLIED);
        await expect(post(db, org, entryOf(books))).resolves.toMatchObject({
          ...refusedBy("account_retired"),
          refusals: [{ reason: "account_retired", line: 2 }],
        });
      });
    });

    it("books a cost by hand in the Fund for the fees that donors add", async () => {
      await inBooks(db, async (books) => {
        const { org } = books;
        await role(db, null);
        const fund = randomUUID();
        await db.query(
          `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, currency, fund_kind,
             system_purpose, public_visibility, restriction_class)
           VALUES ($1, $2, $3, 'Fees', 'usd', 'system', 'fee_cover', 'hidden', 'unrestricted')`,
          [fund, org.tenant, org.entity],
        );
        await expect(
          post(
            db,
            org,
            entryOf(books, {
              lines: spending(books, fund),
            }),
          ),
        ).resolves.toMatchObject(APPLIED);
      });
    });

    it("still takes an entry in a Fund that Giving has retired", async () => {
      await inBooks(db, async (books) => {
        await role(db, null);
        await db.query(
          "UPDATE public.funds SET is_active = false WHERE id = $1",
          [books.general],
        );
        await expect(
          post(db, books.org, entryOf(books)),
        ).resolves.toMatchObject(APPLIED);
      });
    });

    it("counts today in the entity's own time zone", async () => {
      await inBooks(db, async (books) => {
        const { org } = books;

        for (const zone of ["Pacific/Kiritimati", "Etc/GMT+12"]) {
          await setTaxTimeZone(db, org.entity, zone);

          const { rows } = await db.query(
            `SELECT (clock_timestamp() AT TIME ZONE $1)::date::text AS today,
                    ((clock_timestamp() AT TIME ZONE $1)::date + 1)::text AS tomorrow`,
            [zone],
          );

          const { today, tomorrow } = readRow(rows[0]);
          await expect(
            previewed(db, org, entryOf(books, { entry_date: readText(today) })),
          ).resolves.toMatchObject({ refusals: [] });
          await expect(
            previewed(
              db,
              org,
              entryOf(books, { entry_date: readText(tomorrow) }),
            ),
          ).resolves.toMatchObject({
            refusals: [{ reason: "date_in_future" }],
          });
        }
      });
    });

    it("lets into a soft-closed period only reconciling and adjusting entries, from a person who may", async () => {
      await inBooks(db, async (books) => {
        const { org } = books;
        await softClose(db, org, FOURTH);
        const dated = { entry_date: FOURTH };
        await expect(
          post(db, org, entryOf(books, dated)),
        ).resolves.toMatchObject(refusedBy("period_soft_closed"));

        for (const kind of ["adjusting", "reconciling"]) {
          await expect(
            post(
              db,
              org,
              entryOf(books, { ...dated, entry_kind: kind, reason: null }),
            ),
          ).resolves.toMatchObject(refusedBy("reason_missing"));
          await expect(
            post(
              db,
              org,
              entryOf(books, {
                ...dated,
                entry_kind: kind,
                reference: `June ${kind}`,
              }),
            ),
          ).resolves.toMatchObject(APPLIED);
        }

        await expect(
          postFromSource(
            db,
            org,
            "opening",
            entryOf(books, { ...dated, entry_kind: "adjusting" }),
            await staff(db, org, "development"),
          ),
        ).resolves.toMatchObject(refusedBy("permission_needed"));
        await hardClose(db, org, FOURTH);
        await expect(
          post(db, org, entryOf(books, { ...dated, entry_kind: "adjusting" })),
        ).resolves.toMatchObject(refusedBy("period_hard_closed"));
      });
    });

    it("follows a hard-closed period as it is reopened step by step", async () => {
      await inBooks(db, async (books) => {
        const { org } = books;
        const ordinary = entryOf(books, { entry_date: FOURTH });

        const adjusting = {
          ...ordinary,
          entry_kind: "adjusting",
          reference: "June adjustment",
        };

        await softClose(db, org, FOURTH);
        await hardClose(db, org, FOURTH);

        for (const entry of [ordinary, adjusting]) {
          await expect(post(db, org, entry)).resolves.toMatchObject(
            refusedBy("period_hard_closed"),
          );
          await expect(previewed(db, org, entry)).resolves.toMatchObject({
            refusals: [{ reason: "period_hard_closed" }],
          });
        }

        await act(db, org, "reopen_to_soft_closed", FOURTH);
        await expect(post(db, org, ordinary)).resolves.toMatchObject(
          refusedBy("period_soft_closed"),
        );
        await expect(post(db, org, adjusting)).resolves.toMatchObject(APPLIED);
        await expect(
          act(db, org, "reopen_to_open", FOURTH, await tenantAdmin(db, org)),
        ).resolves.toMatchObject(APPLIED);
        await expect(post(db, org, ordinary)).resolves.toMatchObject(APPLIED);
      });
    });

    it("lets one person post by default, and refuses where the organization asks for two", async () => {
      await inBooks(db, async (books) => {
        const { org } = books;
        const entry = entryOf(books);

        for (const [mode, above, reasons] of [
          ["one_approver", null, []],
          ["one_approver", 12_500, []],
          ["one_approver", 12_499, ["second_person_needed"]],
          ["separation_of_duties", null, ["second_person_needed"]],
          ["no_approval_required", null, []],
        ] as const) {
          await askForTwo(db, org.tenant, mode, above);
          await expect(
            previewed(db, org, entry),
            `${mode} ${above}`,
          ).resolves.toMatchObject({
            refusals: reasons.map((reason) => ({ reason })),
          });
        }
      });
    });

    it("asks a person who lets a source's entry in for a reason, and Core for none", async () => {
      await inBooks(db, async (books) => {
        const { org } = books;
        const entry = entryOf(books, { reason: null });
        await expect(
          postFromSource(db, org, "source_fact", entry, org.finance),
        ).resolves.toMatchObject({
          ...refusedBy("reason_missing"),
          refusals: [{ reason: "reason_missing" }],
        });
        await expect(
          postFromSource(db, org, "source_fact", entry, null),
        ).resolves.toMatchObject(APPLIED);
        await db.query(SETTLE);
      });
    });

    it("refuses a line whose account is not the kind the line says", async () => {
      await inBooks(db, async (books) => {
        const { org, general, bank, expense } = books;

        const naming = (accountRole: string) =>
          entryOf(books, {
            lines: [
              line(expense, general, "debit", 100, { account_role: "expense" }),
              line(bank, general, "credit", 100, { account_role: accountRole }),
            ],
          });

        await expect(
          postFromSource(db, org, "source_fact", naming("other_asset"), null),
        ).resolves.toMatchObject({
          ...refusedBy("account_unknown"),
          refusals: [{ reason: "account_unknown", line: 2 }],
        });
        await expect(
          postFromSource(db, org, "source_fact", naming("bank"), null),
        ).resolves.toMatchObject(APPLIED);
        await db.query(SETTLE);
      });
    });

    it("lets only an opening touch net assets", async () => {
      await inBooks(db, async (books) => {
        const { org, general, bank } = books;

        const netAssets = await accountFor(
          db,
          org,
          "net_assets_without_donor_restrictions",
        );

        const entry = entryOf(books, {
          entry_date: FOURTH,
          lines: [
            line(bank, general, "debit", 100),
            line(netAssets, general, "credit", 100),
          ],
        });

        await expect(
          postFromSource(db, org, "source_fact", entry, null),
        ).resolves.toMatchObject(refusedBy("net_assets_account"));
        await expect(
          postFromSource(db, org, "opening", entry, org.finance),
        ).resolves.toMatchObject(APPLIED);
        await expect(
          postFromSource(db, org, "opening", entry, null),
        ).resolves.toMatchObject({ code: "22023" });
        await db.query(SETTLE);
      });
    });

    it("refuses what does not say what it is, and repeats none of it", async () => {
      await inBooks(db, async (books) => {
        const { org, general, bank } = books;
        const good = line(bank, general, "debit", 100);

        for (const extra of [
          { entry_date: "tomorrow" },
          { entry_date: null },
          { entry_kind: "release" },
          { entry_kind: "closing" },
          { reason: 4 },
          { secret: "Secret words" },
          { correction: "removal" },
          { correction: "adjustment" },
          { corrects_entry_id: randomUUID() },
          { correction: "reversal", corrects_entry_id: randomUUID() },
          { correction: "reversal", corrects_entry_id: "1", lines: null },
          { lines: null },
          { lines: ["Secret words"] },
          { lines: Array.from({ length: 201 }, () => good) },
          { lines: [{ ...good, debit_amount: 0 }] },
          { lines: [{ ...good, debit_amount: -1 }] },
          { lines: [{ ...good, debit_amount: 1.5 }] },
          { lines: [{ ...good, debit_amount: 10_000_000_000_000 }] },
          { lines: [{ ...good, credit_amount: 100 }] },
          { lines: [{ ...good, debit_amount: null }] },
          { lines: [{ ...good, fund_id: null }] },
          { lines: [{ ...good, account_id: null }] },
          { lines: [{ ...good, account_id: "1" }] },
          { lines: [{ ...good, donor_restriction: "Secret words" }] },
          { lines: [{ ...good, note: "Secret words" }] },
        ] satisfies JsonObject[]) {
          const { error } = await preview(db, org, entryOf(books, extra));
          expect(error, JSON.stringify(extra)).toMatchObject({
            code: "22023",
            message: "accounting_entry_invalid",
          });
        }

        for (const entry of [null, "Secret words", []]) {
          expect((await preview(db, org, entry)).error).toMatchObject({
            code: "22023",
          });
        }

        for (const extra of [
          { p_command_id: null },
          { p_correlation_id: null },
          { p_preview_sha256: null },
        ]) {
          expect(
            (
              await callEntries(
                db,
                org.finance,
                "post_accounting_entry",
                await posting(db, org, entryOf(books), extra),
              )
            ).error,
          ).toMatchObject({ code: "22023" });
        }

        await expect(stored(db, org)).resolves.toEqual(NOTHING);
      });
    });

    it("refuses books that are not in Core, and an entity the person may not see", async () => {
      await inTx(db, async () => {
        const books = await entryBooks(db);
        const outside = await startedOrg(db);
        const entry = entryOf(books);
        await expect(previewed(db, outside, entry)).resolves.toMatchObject({
          refusals: [{ reason: "books_not_started" }],
        });

        const who = await staff(db, books.org, "finance");
        await db.query(
          "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE assignment_id = $1",
          [who.assignment],
        );

        await expect(previewed(db, books.org, entry, who)).resolves.toEqual({
          outcome: "not_found",
        });
        await expect(
          send(
            db,
            books.org,
            await posting(db, books.org, entry, {
              p_preview_sha256: "0".repeat(64),
            }),
            who,
          ),
        ).resolves.toEqual({ outcome: "not_found" });
        await expect(listEntries(db, books.org, {}, who)).resolves.toEqual({
          outcome: "not_found",
        });
        await expect(
          readEntry(db, books.org, randomUUID(), who),
        ).resolves.toEqual({ outcome: "not_found" });

        await expect(stored(db, books.org)).resolves.toEqual(NOTHING);
      });
    });
  });

  describe("the preview a posting carries", () => {
    const changes: [string, (books: Books) => Promise<void>][] = [
      [
        "an account was renamed",
        async ({ org, bank }) => {
          await change(db, org, changing(org, bank, { p_name: "Main bank" }));
        },
      ],
      [
        "a Fund was renamed",
        async ({ general }) => {
          await db.query(
            "UPDATE public.funds SET name = 'Wells' WHERE id = $1",
            [general],
          );
        },
      ],
      [
        "a Fund was retired",
        async ({ general }) => {
          await db.query(
            "UPDATE public.funds SET is_active = false WHERE id = $1",
            [general],
          );
        },
      ],
      [
        "the period was closed and opened again",
        async ({ org }) => {
          await softClose(db, org, FOURTH);
          await act(db, org, "reopen_to_open", FOURTH);
        },
      ],
    ];

    it.each(changes)("is out of date once %s", async (_, alter) => {
      await inBooks(db, async (books) => {
        const { org } = books;
        const entry = entryOf(books, { entry_date: FOURTH });
        const command = await posting(db, org, entry);
        await role(db, null);
        await alter(books);
        await expect(send(db, org, command)).resolves.toEqual(STALE);
        await expect(stored(db, org)).resolves.toEqual(NOTHING);
        await expect(
          send(db, org, await posting(db, org, entry)),
        ).resolves.toMatchObject(APPLIED);
      });
    });

    it("belongs to one entry, and not to another with the same total", async () => {
      await inBooks(db, async (books) => {
        const { org, relief } = books;
        const command = await posting(db, org, entryOf(books));

        for (const extra of [
          { lines: spending(books, relief) },
          { reason: "Another." },
          { entry_date: month(-2) },
        ]) {
          await expect(
            send(db, org, { ...command, p_entry: entryOf(books, extra) }),
          ).resolves.toEqual(STALE);
        }

        await expect(send(db, org, command)).resolves.toMatchObject(APPLIED);
      });
    });
  });

  describe("post once", () => {
    it("answers the same request with the first entry, and refuses it with other content", async () => {
      await inBooks(db, async (books) => {
        const { org, general } = books;
        const command = await posting(db, org, entryOf(books));
        const first = readRow(await send(db, org, command));
        expect(first).toMatchObject(APPLIED);
        await expect(send(db, org, command)).resolves.toEqual({
          ...first,
          outcome: "exact_replay",
        });
        await expect(
          send(db, org, {
            ...command,
            p_entry: entryOf(books, { reason: " Rent for the office. " }),
          }),
        ).resolves.toMatchObject({ outcome: "exact_replay" });

        for (const extra of [
          { lines: spending(books, general, 12_600) },
          { reason: "Another." },
          { reference: null },
          { entry_date: month(-2) },
          { entry_kind: "adjusting" },
        ]) {
          await expect(
            send(db, org, { ...command, p_entry: entryOf(books, extra) }),
            JSON.stringify(extra),
          ).resolves.toEqual(CONFLICT);
        }

        await expect(stored(db, org)).resolves.toEqual({
          entries: 1,
          lines: 2,
        });
        await expect(
          auditsOf(db, org.tenant, "accounting_entry_%"),
        ).resolves.toHaveLength(1);
      });
    });

    it("keeps one bank charge if the form is filled in again after the bank was renamed", async () => {
      await inBooks(db, async (books) => {
        const { org, bank, general } = books;

        const rent = entryOf(books, {
          lines: spending(books, general, 50_003),
        });

        const command = await posting(db, org, rent);
        const lost = lostPosting(command);
        const first = readRow(await send(db, org, lost.first));
        expect(first).toMatchObject(APPLIED);
        await expect(
          change(db, org, changing(org, bank, { p_name: "Main bank" })),
        ).resolves.toMatchObject(APPLIED);
        const newer = await posting(db, org, rent);
        expect(newer.p_preview_sha256).not.toBe(command.p_preview_sha256);
        await expect(send(db, org, lost.retry(newer))).resolves.toEqual({
          ...first,
          outcome: "exact_replay",
        });
        await expect(stored(db, org)).resolves.toEqual({
          entries: 1,
          lines: 2,
        });
        await role(db, null);

        const { rows } = await db.query(
          `SELECT sum(COALESCE(debit_amount, -credit_amount))::int AS bank
             FROM private.accounting_entry_lines WHERE tenant_id=$1 AND account_id=$2`,
          [org.tenant, bank.id],
        );

        expect(rows).toEqual([{ bank: -50_003 }]);
      });
    });

    it("answers with the first entry when the same command comes with a newer preview", async () => {
      await inBooks(db, async (books) => {
        const { org, bank } = books;
        const command = await posting(db, org, entryOf(books));
        const first = readRow(await send(db, org, command));
        await expect(
          change(db, org, changing(org, bank, { p_name: "Main bank" })),
        ).resolves.toMatchObject(APPLIED);
        const again = await posting(db, org, entryOf(books));
        expect(again.p_preview_sha256).not.toBe(command.p_preview_sha256);
        await expect(
          send(db, org, {
            ...again,
            p_command_id: command.p_command_id ?? null,
          }),
        ).resolves.toEqual({ ...first, outcome: "exact_replay" });
        await expect(stored(db, org)).resolves.toEqual({
          entries: 1,
          lines: 2,
        });
        await expect(send(db, org, again)).resolves.toMatchObject(
          refusedBy("same_by_hand"),
        );

        const separate = entryOf(books, {
          separate: [readText(first.entry_id)],
        });

        await expect(post(db, org, separate)).resolves.toMatchObject(APPLIED);
        await expect(stored(db, org)).resolves.toEqual({
          entries: 2,
          lines: 4,
        });
      });
    });

    it("still answers the first result after its period has closed", async () => {
      await inBooks(db, async (books) => {
        const { org } = books;

        const command = await posting(
          db,
          org,
          entryOf(books, { entry_date: FOURTH }),
        );

        await send(db, org, command);
        await db.query(SETTLE);
        await softClose(db, org, FOURTH);
        await hardClose(db, org, FOURTH);
        await expect(send(db, org, command)).resolves.toMatchObject({
          outcome: "exact_replay",
        });
      });
    });

    it("does not hand one person's request to another", async () => {
      await inBooks(db, async (books) => {
        const { org } = books;
        const command = randomUUID();

        const entry = entryOf(books, {
          lines: [
            line(books.bank, books.general, "debit", 100),
            line(books.bank, books.general, "credit", 100),
          ],
        });

        await expect(
          postFromSource(db, org, "opening", entry, org.finance, command),
        ).resolves.toMatchObject(APPLIED);
        await expect(
          postFromSource(db, org, "source_fact", entry, null, command),
        ).resolves.toEqual(CONFLICT);
        await expect(
          postFromSource(
            db,
            org,
            "opening",
            entry,
            await staff(db, org, "finance"),
            command,
          ),
        ).resolves.toEqual(CONFLICT);
      });
    });

    it("keeps nothing when the audit row can't be written", async () => {
      await inBooks(db, async (books) => {
        const { org } = books;
        const command = await posting(db, org, entryOf(books));
        await role(db, null);
        await db.query(
          "ALTER TABLE public.audit_logs ADD CONSTRAINT no_entries CHECK (action <> 'accounting_entry_posted') NOT VALID",
        );
        expect(
          (await callEntries(db, org.finance, "post_accounting_entry", command))
            .error,
        ).toMatchObject({ code: "23514" });
        await expect(stored(db, org)).resolves.toEqual(NOTHING);
      });
    });
  });

  describe("corrections", () => {
    it("reverses an entry exactly, once, and shows the first reversal to the next person", async () => {
      await inBooks(db, async (books) => {
        const { org, general, bank, expense } = books;
        const id = await posted(db, org, entryOf(books));
        const back = await posted(db, org, reversing(id));
        await expect(readEntry(db, org, back)).resolves.toMatchObject({
          correction: "reversal",
          corrects_entry_id: id,
          lines: [
            { account_id: expense.id, credit_amount: 12_500, fund_id: general },
            { account_id: bank.id, debit_amount: 12_500 },
          ],
        });
        await expect(readEntry(db, org, id)).resolves.toMatchObject({
          corrected_by: { entry_id: back, correction: "reversal" },
        });

        for (const again of [
          reversing(id),
          entryOf(books, {
            correction: "adjustment",
            corrects_entry_id: id,
          }),
        ]) {
          await expect(post(db, org, again)).resolves.toEqual({
            ...refusedBy("entry_already_corrected"),
            refusals: [{ reason: "entry_already_corrected", entry_id: back }],
          });
        }
      });
    });

    it("takes a further entry that names the one it corrects, and goes on from the last of the chain", async () => {
      await inBooks(db, async (books) => {
        const { org, general } = books;
        const id = await posted(db, org, entryOf(books));

        const more = await posted(
          db,
          org,
          entryOf(books, {
            correction: "adjustment",
            corrects_entry_id: id,
            entry_date: month(-2),
            lines: spending(books, general, 100),
          }),
        );

        await expect(
          post(db, org, reversing(more, { entry_date: month(-2) })),
        ).resolves.toMatchObject(APPLIED);
      });
    });

    it("dates a reversal on or after its original", async () => {
      await inBooks(db, async (books) => {
        const { org } = books;
        const id = await posted(db, org, entryOf(books));
        await expect(
          post(db, org, reversing(id, { entry_date: month(-2) })),
        ).resolves.toMatchObject(refusedBy("reversal_before_original"));
        await expect(
          post(db, org, reversing(id, { entry_date: month(0) })),
        ).resolves.toMatchObject(APPLIED);
      });
    });

    it("lets a reversal settle an account that was retired since, and nothing else", async () => {
      await inBooks(db, async (started) => {
        const books = await onDeposit(db, started);
        const { org } = books;
        const id = await posted(db, org, entryOf(books));
        await expect(
          change(db, org, retiring(org, books.bank)),
        ).resolves.toMatchObject(APPLIED);
        await expect(post(db, org, entryOf(books))).resolves.toMatchObject(
          refusedBy("account_retired"),
        );
        await posted(db, org, reversing(id));
      });
    });

    it("never corrects an entry from a source fact by hand", async () => {
      await inBooks(db, async (books) => {
        const { org, general } = books;

        const { id, ok } = await plant(db, org, {
          origin: "source_fact",
          kind: "release",
          lines: plantedSpending(books, general),
        });

        expect(ok).toBe(true);

        for (const entry of [
          reversing(id),
          entryOf(books, { correction: "adjustment", corrects_entry_id: id }),
        ]) {
          await expect(post(db, org, entry)).resolves.toEqual({
            ...refusedBy("entry_from_source"),
            refusals: [{ reason: "entry_from_source" }],
          });
        }
      });
    });

    it("does not say that an entry of another organization exists", async () => {
      await inBooks(db, async (books) => {
        const other = await entryBooks(db);
        const id = await posted(db, other.org, entryOf(other));
        await expect(post(db, books.org, reversing(id))).resolves.toMatchObject(
          refusedBy("entry_unknown"),
        );
        await expect(readEntry(db, books.org, id)).resolves.toEqual(
          refusedBy("entry_unknown"),
        );
        await expect(
          listEntries(db, books.org, { p_after_entry_id: id }),
        ).resolves.toEqual(refusedBy("entry_unknown"));
      });
    });
  });

  describe("a retired account", () => {
    const paying = (
      { bank, expense, general }: Books,
      cents: number[],
      fund = general,
    ) => ({
      lines: [
        ...cents.map((amount) => line(bank, fund, "debit", amount)),
        line(
          expense,
          fund,
          "credit",
          cents.reduce((sum, amount) => sum + amount, 0),
        ),
      ],
    });

    const retired = async (books: Books) => {
      await posted(db, books.org, entryOf(books));
      await expect(
        change(db, books.org, retiring(books.org, books.bank)),
      ).resolves.toMatchObject(APPLIED);
    };

    const inDeposits = async (run: (books: Books) => Promise<void>) => {
      await inBooks(db, async (books) => {
        await run(await onDeposit(db, books));
      });
    };

    const onLines = (...places: number[]) => ({
      ...refusedBy("account_retired"),
      refusals: places.map((place) => ({
        reason: "account_retired",
        line: place,
      })),
    });

    it("takes what brings its balance in that Fund to zero, in parts or at once, and not past it", async () => {
      await inDeposits(async (books) => {
        const { org, bank, general, relief } = books;
        await retired(books);

        const sending = (extra: JsonObject) =>
          post(db, org, entryOf(books, extra));

        const asked: [JsonObject, number[]][] = [
          [paying(books, [12_501]), [1]],
          [paying(books, [7000, 5501]), [1, 2]],
          [paying(books, [100], relief), [1]],
          [{ lines: spending(books, general, 100) }, [2]],
          [
            {
              lines: [
                line(bank, general, "debit", 100),
                line(bank, general, "credit", 100),
              ],
            },
            [1, 2],
          ],
        ];

        for (const [extra, places] of asked) {
          await expect(sending(extra), JSON.stringify(extra)).resolves.toEqual(
            onLines(...places),
          );
        }

        await posted(db, org, entryOf(books, paying(books, [2000, 500])));
        await expect(sending(paying(books, [10_001]))).resolves.toEqual(
          onLines(1),
        );
        await posted(db, org, entryOf(books, paying(books, [10_000])));
        await expect(sending(paying(books, [1]))).resolves.toEqual(onLines(1));
      });
    });

    it("takes no new activity through an adjustment of an entry that used it", async () => {
      await inDeposits(async (books) => {
        const { org, general, relief } = books;
        const id = await posted(db, org, entryOf(books));
        await expect(
          change(db, org, retiring(org, books.bank)),
        ).resolves.toMatchObject(APPLIED);

        const adjusting = (extra: JsonObject) =>
          entryOf(books, {
            ...extra,
            correction: "adjustment",
            corrects_entry_id: id,
          });

        const asked: [JsonObject, number[]][] = [
          [{ lines: spending(books, general, 100) }, [2]],
          [paying(books, [100], relief), [1]],
          [paying(books, [12_501]), [1]],
        ];

        for (const [extra, places] of asked) {
          await expect(
            post(db, org, adjusting(extra)),
            JSON.stringify(extra),
          ).resolves.toEqual(onLines(...places));
        }

        await posted(db, org, adjusting(paying(books, [500])));
      });
    });

    it("counts everything posted to it, whatever the date of the entry", async () => {
      await inDeposits(async (books) => {
        await retired(books);
        await posted(
          db,
          books.org,
          entryOf(books, { ...paying(books, [12_500]), entry_date: FOURTH }),
        );
        await expect(
          post(db, books.org, entryOf(books, paying(books, [1]))),
        ).resolves.toEqual(onLines(1));
      });
    });

    it("counts each Fund by itself when one entry settles two", async () => {
      await inDeposits(async (books) => {
        const { org, general, relief } = books;
        await posted(
          db,
          org,
          entryOf(books, { lines: spending(books, relief, 500) }),
        );
        await retired(books);
        const inGeneral = paying(books, [12_500]).lines;

        const both = (cents: number) =>
          post(
            db,
            org,
            entryOf(books, {
              lines: [...inGeneral, ...paying(books, [cents], relief).lines],
            }),
          );

        await expect(both(501)).resolves.toEqual(onLines(3));
        await expect(both(500)).resolves.toMatchObject(APPLIED);
        await expect(
          post(db, org, entryOf(books, paying(books, [1], general))),
        ).resolves.toEqual(onLines(1));
      });
    });

    it("settles the same way for an entry from a source", async () => {
      await inDeposits(async (books) => {
        const { org } = books;
        await retired(books);
        await expect(
          postFromSource(
            db,
            org,
            "source_fact",
            entryOf(books, paying(books, [12_501])),
            null,
          ),
        ).resolves.toMatchObject(onLines(1));
        await expect(
          postFromSource(
            db,
            org,
            "source_fact",
            entryOf(books, paying(books, [12_500])),
            null,
          ),
        ).resolves.toMatchObject(APPLIED);
        await db.query(SETTLE);
      });
    });
  });

  describe("two legal entities of one organization", () => {
    const inTwo = async (
      run: (ours: Books, theirs: Books) => Promise<void>,
    ) => {
      await inBooks(db, async (ours) => {
        const theirs = await neighbourBooks(db, ours);
        await run(ours, theirs);
      });
    };

    it("previews an account or a Fund of the other as unknown, with nothing it is called", async () => {
      await inTwo(async (ours, theirs) => {
        const entry = entryOf(ours, {
          lines: [
            line(ours.expense, theirs.general, "debit", 100),
            line(theirs.bank, theirs.general, "credit", 100),
          ],
        });

        const rename = async (word: string, revision: number) => {
          await expect(
            change(
              db,
              theirs.org,
              changing(
                theirs.org,
                { ...theirs.bank, revision },
                { p_name: `${word} bank` },
              ),
            ),
          ).resolves.toMatchObject(APPLIED);
          await role(db, null);
          await db.query("UPDATE public.funds SET name = $2 WHERE id = $1", [
            theirs.general,
            `${word} fund`,
          ]);
        };

        await rename("Secret", 1);
        const shown = await previewed(db, ours.org, entry);
        expect(shown).toMatchObject({
          refusals: [
            { reason: "fund_unknown", line: 1 },
            { reason: "account_unknown", line: 2 },
            { reason: "fund_unknown", line: 2 },
          ],
          lines: [
            { account_number: ours.expense.number, fund_name: null },
            {
              account_role: null,
              account_number: null,
              account_name: null,
              fund_name: null,
            },
          ],
          funds: [{ fund_name: null }],
        });
        expect(JSON.stringify(shown)).not.toContain("Secret");
        await rename("Hidden", 2);
        await expect(previewed(db, ours.org, entry)).resolves.toEqual(shown);
      });
    });

    it("corrects no entry of the other, and does not say that it exists", async () => {
      await inTwo(async (ours, theirs) => {
        const id = await posted(db, theirs.org, entryOf(theirs));

        for (const entry of [
          reversing(id),
          entryOf(ours, { correction: "adjustment", corrects_entry_id: id }),
        ]) {
          await expect(post(db, ours.org, entry)).resolves.toEqual({
            ...refusedBy("entry_unknown"),
            refusals: [{ reason: "entry_unknown" }],
          });
        }
      });
    });

    it("answers a command of one with a conflict for the other, and never with its entry", async () => {
      await inTwo(async (ours, theirs) => {
        const command = await posting(db, ours.org, entryOf(ours));
        await expect(send(db, ours.org, command)).resolves.toMatchObject(
          APPLIED,
        );
        await expect(
          send(db, theirs.org, {
            ...command,
            p_legal_entity_id: theirs.org.entity,
          }),
        ).resolves.toEqual(CONFLICT);
        await expect(stored(db, ours.org)).resolves.toEqual({
          entries: 1,
          lines: 2,
        });
      });
    });

    it("reads the entries of one only", async () => {
      await inTwo(async (ours, theirs) => {
        const mine = await posted(db, ours.org, entryOf(ours));
        const id = await posted(db, theirs.org, entryOf(theirs));
        await expect(idsOf(db, ours.org)).resolves.toEqual([mine]);
        await expect(idsOf(db, theirs.org)).resolves.toEqual([id]);
        await expect(
          idsOf(db, ours.org, { p_fund_id: theirs.general }),
        ).resolves.toEqual([]);
        await expect(
          idsOf(db, ours.org, { p_chart_entry_id: theirs.bank.id }),
        ).resolves.toEqual([]);
        await expect(readEntry(db, ours.org, id)).resolves.toEqual(
          refusedBy("entry_unknown"),
        );
        await expect(
          listEntries(db, ours.org, { p_after_entry_id: id }),
        ).resolves.toEqual(refusedBy("entry_unknown"));
      });
    });

    it("commits no line on an account or a Fund of the other", async () => {
      await inTwo(async (ours, theirs) => {
        for (const [lines, message] of [
          [
            plantedSpending(
              { bank: theirs.bank, expense: ours.expense },
              ours.general,
            ),
            "accounting_entry_account_not_in_books",
          ],
          [
            plantedSpending(ours, theirs.general),
            "accounting_entry_fund_not_in_books",
          ],
        ] as const) {
          await expect(
            plant(db, ours.org, { lines: [...lines] }),
          ).resolves.toMatchObject({ ok: false, message });
        }
      });
    });
  });

  describe("an account with a line", () => {
    it("keeps its role, for the command and for the owner, and may still be renamed", async () => {
      await inBooks(db, async (books) => {
        const { org, bank } = books;
        const roleChange = changing(org, bank, { p_chart_role: "other_asset" });
        await posted(db, org, entryOf(books));
        await expect(change(db, org, roleChange)).resolves.toMatchObject(
          refusedBy("role_is_fixed"),
        );
        await role(db, null);
        await expect(
          attempt(
            db,
            `UPDATE private.accounting_accounts
                SET account_role = 'other_asset', revision = revision + 1
              WHERE account_id = '${bank.id}'`,
          ),
        ).resolves.toMatchObject({ ok: false, code: "23514" });
        await expect(
          change(db, org, changing(org, bank, { p_name: "Main bank" })),
        ).resolves.toMatchObject(APPLIED);
      });
    });

    it("could change its role before", async () => {
      await inBooks(db, async (books) => {
        const { org, bank } = books;
        await expect(
          change(db, org, changing(org, bank, { p_chart_role: "other_asset" })),
        ).resolves.toMatchObject(APPLIED);
      });
    });
  });

  describe("reading", () => {
    it("lists entries newest first, by month, Fund and account", async () => {
      await inBooks(db, async (books) => {
        const { org, general, relief, bank } = books;
        const equipment = await accountFor(db, org, "property_and_equipment");

        const older = await posted(
          db,
          org,
          entryOf(books, { entry_date: month(-2) }),
        );

        const newest = await posted(
          db,
          org,
          entryOf(books, {
            lines: [
              line(equipment, relief, "debit", 4000),
              line(bank, relief, "credit", 4000),
            ],
          }),
        );

        const oldest = await posted(
          db,
          org,
          entryOf(books, { entry_date: month(-3) }),
        );

        await expect(idsOf(db, org)).resolves.toEqual([newest, older, oldest]);
        await expect(
          idsOf(db, org, { p_period_start: month(-2) }),
        ).resolves.toEqual([older]);
        await expect(idsOf(db, org, { p_fund_id: general })).resolves.toEqual([
          older,
          oldest,
        ]);
        await expect(
          idsOf(db, org, { p_chart_entry_id: equipment.id }),
        ).resolves.toEqual([newest]);
        await expect(listEntries(db, org)).resolves.toMatchObject({
          outcome: "found",
          state: "native",
          more: false,
          roles_by_hand: {
            bank: ["not_applicable"],
            other_income: [
              "with_donor_restrictions",
              "without_donor_restrictions",
            ],
          },
        });
      });
    });

    it("gives 50 at a time, each entry once", async () => {
      await inBooks(db, async (books) => {
        const { org, general } = books;
        const ids: string[] = [];

        for (let index = 0; index < 51; index += 1) {
          const { id } = await plant(db, org, {
            lines: plantedSpending(books, general, index + 1),
          });

          ids.push(id);
        }

        const first = await idsOf(db, org);
        expect(first).toHaveLength(50);
        await expect(listEntries(db, org)).resolves.toMatchObject({
          more: true,
        });

        const rest = await idsOf(db, org, {
          p_after_entry_id: first.at(-1) ?? null,
        });

        expect([...first, ...rest].toSorted()).toEqual(ids.toSorted());
      });
    });

    it("gives an empty list to books that are not in Core", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        await expect(listEntries(db, org)).resolves.toMatchObject({
          state: "not_managed",
          entries: [],
          more: false,
        });
      });
    });
  });

  describe("rights and boundaries", () => {
    it("refuses everyone without the right or from another organization, with no effect", async () => {
      await inBooks(db, async (books) => {
        const { org } = books;
        const { B } = await seedTwoTenants(db);

        const scope = {
          p_tenant_id: org.tenant,
          p_legal_entity_id: org.entity,
        };

        const commands = {
          read_accounting_entries: {
            ...scope,
            p_period_start: null,
            p_fund_id: null,
            p_chart_entry_id: null,
            p_after_entry_id: null,
            p_origin: null,
          },
          read_accounting_entry: { ...scope, p_entry_id: randomUUID() },
          preview_accounting_entry: { ...scope, p_entry: entryOf(books) },
          post_accounting_entry: await posting(db, org, entryOf(books)),
        };

        const people = [
          await staff(db, org, "development"),
          await staff(db, org, "member_care"),
          await staff(db, B, "finance"),
        ];

        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [org.finance.assignment],
        );

        for (const call of ENTRY_CALLS) {
          for (const who of [...people, org.finance]) {
            expect(
              (await callEntries(db, who, call, commands[call])).error,
              call,
            ).toMatchObject(DENIED);
          }
        }

        await expect(stored(db, org)).resolves.toEqual(NOTHING);
      });
    });

    it("answers no request role but a signed-in person, so no agent or job posts", async () => {
      await inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT DISTINCT p.proname AS name, r.rolname::text AS who
             FROM pg_proc AS p CROSS JOIN pg_roles AS r
            WHERE (p.pronamespace IN ('public'::regnamespace, 'tenant_guard'::regnamespace)
                     AND p.proname = ANY($1)
                   OR p.pronamespace = 'private'::regnamespace
                     AND p.proname ~ '^(post_native_entry|native_entry_|accounting_entry_)')
              AND NOT r.rolsuper
              AND r.rolname NOT IN ('tenant_guard', 'postgres')
              AND (NOT pg_has_role(r.oid, 'authenticated', 'USAGE')
                   OR p.pronamespace = 'private'::regnamespace)
              AND has_function_privilege(r.oid, p.oid, 'EXECUTE')`,
          [ENTRY_CALLS],
        );

        expect(rows).toEqual([]);
      });
    });

    it("asks for accounting.view to read and accounting.manage_setup to preview and post", async () => {
      await inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT p.proname AS name,
                  ARRAY(SELECT m[1] FROM regexp_matches(p.prosrc, '(accounting[.][a-z_]+)', 'g') AS m) AS asked
             FROM pg_proc p
            WHERE p.pronamespace = 'tenant_guard'::regnamespace AND p.proname = ANY($1)
            ORDER BY 1`,
          [ENTRY_CALLS],
        );

        expect(rows).toEqual([
          {
            name: "post_accounting_entry",
            asked: ["accounting.manage_setup", "accounting.manage_setup"],
          },
          {
            name: "preview_accounting_entry",
            asked: ["accounting.manage_setup"],
          },
          { name: "read_accounting_entries", asked: ["accounting.view"] },
          { name: "read_accounting_entry", asked: ["accounting.view"] },
        ]);
      });
    });

    it("closes the tables to every request role, the service role included", async () => {
      await inBooks(db, async ({ org }) => {
        for (const table of [ENTRIES, LINES]) {
          for (const sql of [
            `SELECT * FROM ${table}`,
            `DELETE FROM ${table}`,
          ]) {
            for (const name of ["anon", "service_role"]) {
              await role(db, name);
              expect((await attempt(db, sql)).code, `${name}: ${sql}`).toBe(
                "42501",
              );
            }

            expect((await asCaller(db, org.finance, sql)).code, sql).toBe(
              "42501",
            );
          }
        }
      });
    });

    it("changes no gift or other record", async () => {
      await inBooks(db, async (books) => {
        await seedTodaysRecords(db, await startedOrg(db));
        const before = await rowCounts(db);
        await posted(db, books.org, entryOf(books));
        const after = await rowCounts(db);
        expect(
          Object.keys(after)
            .filter((name) => after[name] !== before[name])
            .filter((name) => !name.includes("staff_session"))
            .toSorted(),
        ).toEqual([ENTRIES, LINES, "public.audit_logs"]);
      });
    });

    it("goes back only while the books hold no entry, and leaves them as they were", async () => {
      const down = sqlOf(`rollback_${NATIVE_MIGRATION}`);

      const laterUndone = [
        ...newestFirst(
          filesFrom(STEPS_MIGRATION),
          fieldFilesFrom(LIVE_BALANCE_MIGRATION),
        ),
        LOCKS_MIGRATION,
        DISPUTE_FUND_MIGRATION,
        MISSIONARY_MIGRATION,
        OPENINGS_MIGRATION,
        POSTING_MIGRATION,
      ].map((name) => sqlOf(`rollback_${name}`));

      await inTx(db, async () => {
        await db.query("SAVEPOINT empty");
        const books = await entryBooks(db);

        await posted(db, books.org, entryOf(books));
        await expect(db.query(down)).rejects.toMatchObject({ code: "23514" });
        await db.query("ROLLBACK TO SAVEPOINT empty");
        await db.query(laterUndone.join("\n"));
        await db.query(down);

        const { rows } = await db.query(
          `SELECT to_regclass('${ENTRIES}') AS entries, to_regclass('${LINES}') AS lines,
                  private.accounting_account_is_used($1, $2) AS used,
                  (SELECT count(*)::int FROM pg_proc
                    WHERE proname ~ 'native_entry|accounting_entr(y|ies)') AS functions`,
          [books.org.tenant, books.bank.id],
        );

        expect(rows).toEqual([
          { entries: null, lines: null, used: false, functions: 0 },
        ]);
      });
    });
  });

  describe("splitting an amount", () => {
    it("gives parts that add up to the whole, and the same parts for the same input", async () => {
      await inTx(db, async () => {
        const split = async (total: number, weights: number[]) => {
          const { rows } = await db.query(
            "SELECT private.split_by_weight($1, $2)::text[] AS parts",
            [total, weights],
          );

          const { parts } = readRow(rows[0]);
          assert.ok(Array.isArray(parts));

          return parts.map(Number);
        };

        await assertProperty(
          asyncProperty(
            integer({ min: 0, max: 1_000_000_000_000 }),
            array(integer({ min: 0, max: 1_000_000_000 }), {
              minLength: 1,
              maxLength: 12,
            }).filter((weights) => weights.some((weight) => weight > 0)),
            async (total, weights) => {
              const parts = await split(total, weights);
              expect(parts).toHaveLength(weights.length);
              expect(parts.reduce((sum, part) => sum + part, 0)).toBe(total);
              expect(parts.every((part) => part >= 0)).toBe(true);
              await expect(split(total, weights)).resolves.toEqual(parts);
            },
          ),
          { numRuns: 200 },
        );
      });
    });

    it("posts any split of a cost over Funds, balanced in each", async () => {
      await inBooks(db, async (books) => {
        const { org, general, relief } = books;

        await assertProperty(
          asyncProperty(
            integer({ min: 2, max: 9_999_999 }),
            integer({ min: 1, max: 100 }),
            integer({ min: 1, max: 100 }),
            async (total, first, second) => {
              const { rows } = await db.query(
                "SELECT private.split_by_weight($1, $2)::text[] AS parts",
                [total, [first, second]],
              );

              const { parts } = readRow(rows[0]);
              assert.ok(Array.isArray(parts));

              const lines = [general, relief].flatMap((fund, index) => {
                const cents = Number(parts[index]);

                return cents > 0 ? spending(books, fund, cents) : [];
              });

              const id = await posted(
                db,
                org,
                entryOf(books, { lines, reference: randomUUID() }),
              );

              await expect(readEntry(db, org, id)).resolves.toMatchObject({
                amount: total,
              });
              await role(db, null);
            },
          ),
          { numRuns: 15 },
        );
      });
    });
  });

  describe("two people at once", () => {
    const twoSessions = async (
      run: (sessions: {
        books: Books;
        s1: Client;
        s2: Client;
        pid: number;
      }) => Promise<void>,
      prepare: (books: Books) => Promise<void> = () => Promise.resolve(),
    ) => {
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([s1.connect(), s2.connect()]);

      try {
        await db.query("BEGIN");
        const books = await entryBooks(db);
        await prepare(books);
        await role(db, null);
        await db.query("COMMIT");
        committed.tenants.push(books.org.tenant);
        committed.users.push(books.org.finance.user);
        await s1.query("BEGIN");
        await s2.query("BEGIN");
        await run({ books, s1, s2, pid: await pidOf(s2) });
      } finally {
        await Promise.all([s1.end(), s2.end()]);
      }
    };

    const race = async <First, Second>(
      first: Promise<First>,
      second: () => Promise<Second>,
      { s1, s2, pid }: { s1: Client; s2: Client; pid: number },
    ) => {
      const one = await first;
      const waiting = second();
      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await expect(launch(s1, "COMMIT")).resolves.toMatchObject({ ok: true });
      const two = await waiting;
      await expect(launch(s2, "COMMIT")).resolves.toMatchObject({ ok: true });

      return [one, two];
    };

    const dated = (books: Books) => entryOf(books, { entry_date: FOURTH });

    it("posting and a soft close, in both orders", async () => {
      await twoSessions(async ({ books, ...sessions }) => {
        const { org } = books;
        const command = await posting(sessions.s1, org, dated(books));

        await expect(
          race(
            sendPeriod(
              sessions.s1,
              org,
              changingPeriod(org, "soft_close", FOURTH, 0),
            ),
            async () => await send(sessions.s2, org, command),
            sessions,
          ),
        ).resolves.toMatchObject([APPLIED, refusedBy("period_soft_closed")]);
      });
      await twoSessions(async ({ books, ...sessions }) => {
        const { org } = books;
        const command = await posting(sessions.s1, org, dated(books));

        await expect(
          race(
            send(sessions.s1, org, command),
            async () =>
              await sendPeriod(
                sessions.s2,
                org,
                changingPeriod(org, "soft_close", FOURTH, 0),
              ),
            sessions,
          ),
        ).resolves.toMatchObject([APPLIED, APPLIED]);
      });
    });

    it("posting and a reopening, in both orders", async () => {
      const closed = async ({ org }: Books) => {
        await softClose(db, org, FOURTH);
      };

      await twoSessions(async ({ books, ...sessions }) => {
        const { org } = books;
        const command = await posting(sessions.s1, org, dated(books));

        await expect(
          race(
            sendPeriod(
              sessions.s1,
              org,
              changingPeriod(org, "reopen_to_open", FOURTH, 1),
            ),
            async () => await send(sessions.s2, org, command),
            sessions,
          ),
        ).resolves.toMatchObject([APPLIED, STALE]);
      }, closed);
      await twoSessions(async ({ books, ...sessions }) => {
        const { org } = books;
        const command = await posting(sessions.s1, org, dated(books));

        await expect(
          race(
            send(sessions.s1, org, command),
            async () =>
              await sendPeriod(
                sessions.s2,
                org,
                changingPeriod(org, "reopen_to_open", FOURTH, 1),
              ),
            sessions,
          ),
        ).resolves.toMatchObject([refusedBy("period_soft_closed"), APPLIED]);
      }, closed);
    });

    it("two reversals of one entry", async () => {
      let id = "";

      await twoSessions(
        async ({ books, ...sessions }) => {
          const { org } = books;
          const one = await posting(sessions.s1, org, reversing(id));
          const two = await posting(sessions.s1, org, reversing(id));

          const [first, second] = await race(
            send(sessions.s1, org, one),
            async () => await send(sessions.s2, org, two),
            sessions,
          );

          expect(second).toMatchObject({
            ...refusedBy("entry_already_corrected"),
            refusals: [{ entry_id: readRow(first).entry_id }],
          });
        },
        async (books) => {
          id = await posted(db, books.org, entryOf(books));
        },
      );
    });

    it("two settlements of a retired account that would each fit alone", async () => {
      let books: Books;
      await twoSessions(
        async (sessions) => {
          const { org, bank, expense, general } = books;

          const settling = async () =>
            await posting(
              sessions.s1,
              org,
              entryOf(books, {
                lines: [
                  line(bank, general, "debit", 10_000),
                  line(expense, general, "credit", 10_000),
                ],
              }),
            );

          const one = await settling();
          const two = await settling();

          await expect(
            race(
              send(sessions.s1, org, one),
              async () => await send(sessions.s2, org, two),
              sessions,
            ),
          ).resolves.toMatchObject([APPLIED, refusedBy("account_retired")]);
        },
        async (started) => {
          books = await onDeposit(db, started);
          await posted(db, books.org, entryOf(books));
          await expect(
            change(db, books.org, retiring(books.org, books.bank)),
          ).resolves.toMatchObject(APPLIED);
        },
      );
    });

    it("dates a posting that waited after what it waited for, and still takes no later line", async () => {
      await twoSessions(async ({ books, ...sessions }) => {
        const { org, general } = books;
        const { s1, s2, pid } = sessions;
        const one = await posting(s1, org, entryOf(books));

        const two = await posting(
          s1,
          org,
          entryOf(books, { reference: "INV-205" }),
        );

        const first = readRow(await send(s1, org, one));
        const waiting = send(s2, org, two);
        await expect(blockedBy(db, pid)).resolves.toBe(true);

        const { moment } = readRow(
          (await db.query("SELECT clock_timestamp()::text AS moment")).rows[0],
        );

        await expect(launch(s1, "COMMIT")).resolves.toMatchObject({ ok: true });
        const second = readRow(await waiting);
        expect(second).toMatchObject(APPLIED);
        await role(s2, null);

        const { rows } = await s2.query(
          `SELECT posted_at > $3::timestamptz AS later
             FROM ${ENTRIES} WHERE tenant_id = $1 AND id = $2`,
          [org.tenant, second.entry_id, moment],
        );

        expect(rows).toEqual([{ later: true }]);

        const extra = plantedSpending(books, general);

        for (const mode of ["origin", "replica"]) {
          await s2.query(
            "SELECT set_config('session_replication_role', $1, true)",
            [mode],
          );

          for (const [place, refusal] of [
            [2, { message: "accounting_entry_closed" }],
            [0, { code: "23505" }],
          ] as const) {
            await expect(
              plantLines(
                s2,
                org.tenant,
                readText(first.entry_id),
                extra,
                place,
              ),
              `${mode} after line ${place}`,
            ).resolves.toMatchObject({ ok: false, ...refusal });
          }
        }

        await s2.query("SET LOCAL session_replication_role = origin");
        await expect(launch(s2, "COMMIT")).resolves.toMatchObject({ ok: true });
        await inTx(db, async () => {
          await expect(idsOf(db, org)).resolves.toEqual([
            second.entry_id,
            first.entry_id,
          ]);
        });
      });
    });

    it("asks the second session to check again after an identical hand entry is posted", async () => {
      await twoSessions(async ({ books, ...sessions }) => {
        const { org } = books;
        const first = await posting(sessions.s1, org, entryOf(books));
        const second = await posting(sessions.s1, org, entryOf(books));
        expect(first.p_command_id).not.toBe(second.p_command_id);

        const [one, two] = await race(
          send(sessions.s1, org, first),
          async () => await send(sessions.s2, org, second),
          sessions,
        );

        expect(one).toMatchObject(APPLIED);
        expect(two).toMatchObject({ outcome: "stale" });
        await inTx(db, async () => {
          await expect(idsOf(db, org)).resolves.toEqual([
            readRow(one).entry_id,
          ]);
        });
      });
    });

    it("one command sent twice", async () => {
      await twoSessions(async ({ books, ...sessions }) => {
        const { org } = books;
        const command = await posting(sessions.s1, org, entryOf(books));

        const [first, second] = await race(
          send(sessions.s1, org, command),
          async () => await send(sessions.s2, org, command),
          sessions,
        );

        expect(first).toMatchObject(APPLIED);
        expect(second).toEqual({
          ...readRow(first),
          outcome: "exact_replay",
        });
      });
    });

    it("posting and retiring the account, in both orders", async () => {
      await twoSessions(async ({ books, ...sessions }) => {
        const { org, bank } = books;
        const command = await posting(sessions.s1, org, entryOf(books));

        await expect(
          race(
            change(sessions.s1, org, retiring(org, bank)),
            async () => await send(sessions.s2, org, command),
            sessions,
          ),
        ).resolves.toMatchObject([APPLIED, refusedBy("account_retired")]);
      });
      await twoSessions(async ({ books, ...sessions }) => {
        const { org, bank } = books;
        const command = await posting(sessions.s1, org, entryOf(books));

        await expect(
          race(
            send(sessions.s1, org, command),
            async () => await change(sessions.s2, org, retiring(org, bank)),
            sessions,
          ),
        ).resolves.toMatchObject([APPLIED, refusedBy("account_holds_money")]);
      });
    });

    it("a planted entry and a hard close: the commit check waits and sees it", async () => {
      await twoSessions(
        async ({ books, s1, s2, pid }) => {
          const { org } = books;
          await hardClose(s1, org, FOURTH);
          await role(s1, null);
          await s1.query(
            "SELECT pg_advisory_xact_lock(hashtextextended('accounting_books:' || $1, 0))",
            [org.tenant],
          );

          const waiting = plant(s2, org, {
            date: FOURTH,
            lines: plantedSpending(books, books.general),
          });

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toMatchObject({
            ok: false,
            message: "accounting_entry_period_hard_closed",
          });
          await s2.query("ROLLBACK");
        },
        async ({ org }) => {
          await softClose(db, org, FOURTH);
        },
      );
    });

    it("a posting and a changed approval policy, in both orders", async () => {
      await twoSessions(async ({ books, s1, s2, pid }) => {
        const { org } = books;
        const command = await posting(s1, org, entryOf(books));
        await expect(send(s1, org, command)).resolves.toMatchObject(APPLIED);

        const waiting = launch(
          s2,
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 2896))",
          [org.tenant],
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await waiting;
        await s2.query("COMMIT");
      });
      await twoSessions(async ({ books, ...sessions }) => {
        const { org } = books;
        const command = await posting(sessions.s1, org, entryOf(books));
        await role(sessions.s1, null);
        await sessions.s1.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 2896))",
          [org.tenant],
        );
        await expect(
          race(
            askForTwo(sessions.s1, org.tenant, "separation_of_duties"),
            async () => await send(sessions.s2, org, command),
            sessions,
          ),
        ).resolves.toMatchObject([
          undefined,
          refusedBy("second_person_needed"),
        ]);
      });
    });

    it("lets a gift be posted while an entry is posted", async () => {
      await twoSessions(async ({ books, s1, s2 }) => {
        const { org } = books;
        const command = await posting(s1, org, entryOf(books));
        await expect(send(s1, org, command)).resolves.toMatchObject(APPLIED);
        await s2.query("SET LOCAL lock_timeout = '2s'");
        const donor = await addDonor(s2, org.tenant);
        await postGift(s2, org, donor, LAST);
        await expect(
          attempt(
            s2,
            `INSERT INTO public.posted_gift_lines
               (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount)
             SELECT tenant_id, id, legal_entity_id, currency, 1, $2, amount
               FROM public.posted_gifts WHERE tenant_id = $1
             RETURNING line_number`,
            [org.tenant, books.general],
          ),
        ).resolves.toMatchObject({ ok: true, rows: [{ line_number: 1 }] });
        await expect(
          attempt(s2, "SET CONSTRAINTS ALL IMMEDIATE"),
        ).resolves.toMatchObject({ ok: true });
        await s2.query("ROLLBACK");
        await s1.query("ROLLBACK");
      });
    });

    it("commits no entry under another isolation level", async () => {
      await inBooks(db, async (books) => {
        const { org } = books;
        const command = await posting(db, org, entryOf(books));
        await role(db, null);
        await db.query("COMMIT");
        committed.tenants.push(org.tenant);
        committed.users.push(org.finance.user);
        await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
        expect(
          (await callEntries(db, org.finance, "post_accounting_entry", command))
            .error,
        ).toMatchObject({ code: "25001" });
        await expect(
          plant(db, org, { lines: plantedSpending(books, books.general) }),
        ).resolves.toMatchObject({ code: "25001" });
      });
    });
  });
});

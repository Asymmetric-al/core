import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import {
  BANK_CALLS,
  BANK_TABLES,
  addAccount,
  adding,
  admit,
  admitted,
  bankRow,
  callBank,
  check,
  checking,
  confirming,
  countsOf,
  importing,
  lines,
  listOf,
  neighbourOf,
  openFile,
  read,
  reading,
  send,
  sent,
  sha256,
  shown,
  storedFile,
  takingBack,
  withdrawing,
} from "./bank-evidence-harness";
import type { BankCall, BankRow, Org, Sending } from "./bank-evidence-harness";

const committed: CommittedFixtures = { tenants: [], users: [] };

const refused = (reason: string) => ({ outcome: "refused", reason });

const APPLIED = { outcome: "applied" };
const STALE = { outcome: "stale" };
const NOT_FOUND = { outcome: "not_found" };
const CONFLICT = { outcome: "semantic_conflict" };

const RENT = bankRow("2026-03-02", -120_000, "RENT MARCH");
const GIFT = bankRow("2026-03-03", 5000, "DEPOSIT ANNA EXAMPLE");
const FEE = bankRow("2026-03-04", -250, "CARD FEE");

const MARCH = [RENT, GIFT, FEE];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1086: bank statements and staff-confirmed evidence",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, committed);
        assert.deepEqual(await leftovers(db, committed), {});
        assert.deepEqual((await foreignKeyOrphans(db)).orphans, []);
      } finally {
        await db.end();
      }
    });

    const withAccount = async (
      run: (org: Org, account: string) => Promise<void>,
    ) =>
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await run(org, await addAccount(db, org));
      });

    describe("bank accounts", () => {
      it("belongs to an entity whose books are not in Core, and needs no accounting setup", async () => {
        await withAccount(async (org, account) => {
          await expect(read(db, org)).resolves.toMatchObject({
            outcome: "found",
            accounts: [
              {
                bank_account_id: account,
                label: "Main checking",
                last4: "4821",
                currency: "usd",
              },
            ],
            statements: [],
            observations: [],
            has_more: false,
          });
          await role(db, null);

          const roots = await db.query(
            "SELECT 1 FROM public.accounting_roots WHERE tenant_id = $1",
            [org.tenant],
          );

          expect(roots.rows).toEqual([]);
        });
      });

      it.each<[string, JsonObject, string]>([
        ["no name", { p_label: "  " }, "account_label_invalid"],
        ["a long name", { p_label: "a".repeat(81) }, "account_label_invalid"],
        [
          "an account number in the name",
          { p_label: "Checking 12345" },
          "account_label_has_number",
        ],
        [
          "an account number in pieces",
          { p_label: "Checking 12-34-5" },
          "account_label_has_number",
        ],
        [
          "an account number in other digits",
          { p_label: "Checking １２３４５" },
          "account_label_has_number",
        ],
        [
          "an account number in Arabic digits",
          { p_label: "Checking ١٢٣٤٥" },
          "account_label_has_number",
        ],
        ["five last digits", { p_last4: "12345" }, "account_last4_invalid"],
        ["letters", { p_last4: "12a4" }, "account_last4_invalid"],
        ["no currency", { p_currency: null }, "account_currency_invalid"],
        [
          "a currency that Core doesn't know",
          { p_label: "Other", p_currency: "zzz" },
          "account_currency_invalid",
        ],
        ["a name in use", { p_label: "MAIN CHECKING" }, "account_label_taken"],
      ])("refuses %s", async (_, extra, reason) => {
        await withAccount(async (org) => {
          await expect(
            send(db, org, "add_bank_account", adding(org, extra)),
          ).resolves.toEqual(refused(reason));
          await expect(countsOf(db, org.tenant)).resolves.toMatchObject({
            "private.tenant_bank_accounts": 1,
          });
        });
      });

      it("works for each of two entities before either has started its accounting setup", async () => {
        await withAccount(async (org) => {
          const second = { ...org, entity: await addEntity(db, org.tenant) };
          await grantAllEntities(db, org.finance);

          for (const one of [org, second]) {
            const account = await addAccount(db, one, { p_label: "Payroll" });
            await admitted(db, one, { account, rows: MARCH, file: one.entity });
            await expect(lines(db, one)).resolves.toHaveLength(3);
          }

          await expect(
            send(
              db,
              org,
              "read_bank_evidence",
              reading(org, { p_legal_entity_id: null }),
            ),
          ).resolves.toEqual({ outcome: "multi_entity_not_ready" });
        });
      });

      it("leaves out an entity that the staff member may not work for", async () => {
        await withAccount(async (org) => {
          const second = { ...org, entity: await addEntity(db, org.tenant) };
          await expect(read(db, org)).resolves.toMatchObject({
            outcome: "found",
          });
          await expect(read(db, second)).resolves.toEqual(NOT_FOUND);
          await expect(
            send(db, second, "add_bank_account", adding(second)),
          ).resolves.toEqual(NOT_FOUND);
        });
      });

      it("adds one account once, also when the answer was lost", async () => {
        await withAccount(async (org) => {
          const command = adding(org, { p_label: "Savings", p_last4: null });
          const first = await send(db, org, "add_bank_account", command);
          expect(first).toMatchObject(APPLIED);
          await expect(
            send(db, org, "add_bank_account", command),
          ).resolves.toEqual({ ...first, outcome: "exact_replay" });
          await expect(
            send(db, org, "add_bank_account", {
              ...command,
              p_label: "Other",
            }),
          ).resolves.toEqual(CONFLICT);
        });
      });
    });

    describe("importing a statement", () => {
      it("keeps every row with its date, its sign and its statement", async () => {
        await withAccount(async (org, account) => {
          const statement = await admitted(db, org, { account, rows: MARCH });
          const page = await read(db, org);

          expect(listOf(page.statements)).toEqual([
            expect.objectContaining({
              statement_id: statement,
              bank_account_id: account,
              first_date: "2026-03-02",
              last_date: "2026-03-04",
              row_count: 3,
              new_count: 3,
              changed_count: 0,
              already_count: 0,
              standing: "live",
              withdrawal_reason: null,
            }),
          ]);
          expect(listOf(page.observations)).toEqual([
            expect.objectContaining({
              source_lane: "statement_import",
              standing: "current",
              booking_status: "posted",
              can_confirm_match: true,
              bank_date: "2026-03-04",
              direction: "money_out",
              amount_minor: 250,
              currency: "usd",
              description: "CARD FEE",
              explanation: null,
              statement_id: statement,
              row_number: 4,
            }),
            expect.objectContaining({
              direction: "money_in",
              amount_minor: 5000,
            }),
            expect.objectContaining({
              direction: "money_out",
              amount_minor: 120_000,
            }),
          ]);
        });
      });

      it("says what a file would do before it does it", async () => {
        await withAccount(async (org, account) => {
          const before = await countsOf(db, org.tenant);
          const { data } = await check(db, org, { account, rows: MARCH });
          expect(data).toMatchObject({
            outcome: "found",
            new_count: 3,
            already_count: 0,
            changed_count: 0,
            changed_rows: [],
            edge_count: 0,
            edge_rows: [],
            already_ranges: [],
            overlaps: [],
            let_go_count: 0,
            first_date: "2026-03-02",
            last_date: "2026-03-04",
          });
          await expect(countsOf(db, org.tenant)).resolves.toEqual(before);
        });
      });

      it("keeps two equal withdrawals of one day as two, and knows both again", async () => {
        await withAccount(async (org, account) => {
          const twice = [FEE, FEE, GIFT];
          await admitted(db, org, { account, rows: twice });
          await expect(lines(db, org)).resolves.toHaveLength(3);

          await expect(
            admit(db, org, { account, rows: [...twice, FEE] }),
          ).resolves.toMatchObject({
            ...APPLIED,
            already_count: 3,
            new_count: 1,
          });
          await expect(lines(db, org)).resolves.toHaveLength(4);
        });
      });

      it("answers the same file with the statement that is here", async () => {
        await withAccount(async (org, account) => {
          const statement = await admitted(db, org, { account, rows: MARCH });
          const same = { outcome: "already_imported", statement_id: statement };
          expect((await check(db, org, { account, rows: MARCH })).data).toEqual(
            same,
          );
          await expect(
            admit(db, org, { account, rows: MARCH }),
          ).resolves.toEqual(same);
          await expect(countsOf(db, org.tenant)).resolves.toMatchObject({
            "private.bank_statements": 1,
            "private.bank_evidence_observations": 3,
          });
        });
      });

      it("refuses the same file read in another way, or for another account", async () => {
        await withAccount(async (org, account) => {
          await admitted(db, org, { account, rows: MARCH, file: "march" });
          const turned = MARCH.map((row) => ({ ...row, cents: -row.cents }));
          expect(
            (await check(db, org, { account, rows: turned, file: "march" }))
              .data,
          ).toEqual(refused("file_read_differently"));

          const savings = await addAccount(db, org, { p_label: "Savings" });
          expect(
            (
              await check(db, org, {
                account: savings,
                rows: MARCH,
                file: "march",
              })
            ).data,
          ).toEqual(refused("file_in_other_account"));
        });
      });

      it("names no other account to a person who may not work for its entity", async () => {
        await withAccount(async (org, account) => {
          await admitted(db, org, { account, rows: MARCH, file: "march" });
          const other = await neighbourOf(db, org);

          const savings = await addAccount(db, other);
          const sending = { account: savings, rows: MARCH, file: "march" };
          const hidden = refused("file_needs_administrator");

          expect((await check(db, other, sending)).data).toEqual(hidden);
          await expect(
            admit(db, other, sending, { p_comparison_sha256: "a".repeat(64) }),
          ).resolves.toEqual(hidden);
        });
      });

      it("shows where a file covers the days of another, and adds only what is new", async () => {
        await withAccount(async (org, account) => {
          const first = await admitted(db, org, { account, rows: MARCH });

          const rows = [
            FEE,
            bankRow("2026-03-04", -900, "PARKING"),
            bankRow("2026-03-09", 7000, "DEPOSIT"),
          ];

          expect((await check(db, org, { account, rows })).data).toMatchObject({
            new_count: 2,
            already_count: 1,
            overlaps: [
              {
                statement_id: first,
                first_date: "2026-03-02",
                last_date: "2026-03-04",
                new_inside_count: 1,
                new_inside_rows: [3],
                missing_inside_count: 0,
              },
            ],
          });
          await expect(
            admit(db, org, { account, rows }),
          ).resolves.toMatchObject({ ...APPLIED, new_count: 2 });
          await expect(lines(db, org)).resolves.toHaveLength(5);
        });
      });

      it("takes one of two equal payments of a day split over two files as known, and shows which row", async () => {
        await withAccount(async (org, account) => {
          await admitted(db, org, { account, rows: MARCH });

          const next = [
            FEE,
            bankRow("2026-03-05", 7000, "DEPOSIT"),
            bankRow("2026-03-06", -900, "PARKING"),
          ];

          expect(
            (await check(db, org, { account, rows: next })).data,
          ).toMatchObject({
            new_count: 2,
            already_count: 1,
            already_ranges: [[2, 2]],
            edge_count: 1,
            edge_rows: [
              {
                row: 2,
                bank_date: "2026-03-04",
                direction: "money_out",
                amount_minor: 250,
                booking_status: "posted",
                description: "CARD FEE",
              },
            ],
          });
          await admitted(db, org, { account, rows: next });
          await expect(lines(db, org)).resolves.toHaveLength(5);
        });
      });

      it("shows the first fifty known rows on the first or last day of the other statement, and counts them all", async () => {
        await withAccount(async (org, account) => {
          const known = [
            bankRow("2026-03-06", -100, "FIRST DAY"),
            bankRow("2026-03-07", -100, "BETWEEN"),
            ...Array.from({ length: 60 }, (_, index) =>
              bankRow("2026-03-08", 100 + index, `ROW ${index}`),
            ),
          ];

          await admitted(db, org, { account, rows: known });

          const { data } = await check(db, org, {
            account,
            rows: [bankRow("2026-03-09", 1, "NEW"), ...known],
          });

          expect(data).toMatchObject({
            already_count: 62,
            already_ranges: [[3, 64]],
            edge_count: 61,
          });
          const edge = listOf(readRow(data).edge_rows);
          expect(edge).toHaveLength(50);
          expect(edge.slice(0, 2)).toMatchObject([
            { row: 3, description: "FIRST DAY" },
            { row: 5, description: "ROW 0" },
          ]);
        });
      });

      it("trusts the bank's own reference on the first and the last day", async () => {
        await withAccount(async (org, account) => {
          const row = { ...FEE, reference: "R-1" };
          await admitted(db, org, { account, rows: [row] });
          expect(
            (
              await check(db, org, {
                account,
                rows: [row, bankRow("2026-03-09", 1, "NEW")],
              })
            ).data,
          ).toMatchObject({ already_count: 1, edge_count: 0, edge_rows: [] });
        });
      });

      it("counts the rows of the other statement that this file lacks on the days they share", async () => {
        await withAccount(async (org, account) => {
          await admitted(db, org, { account, rows: MARCH });

          const { data } = await check(db, org, {
            account,
            rows: [FEE, bankRow("2026-03-03", 1, "INTEREST")],
          });

          expect(data).toMatchObject({
            overlaps: [{ new_inside_count: 1, missing_inside_count: 1 }],
          });
        });
      });

      it("counts a reworded row of a file without references as new, and says it lies inside the other statement", async () => {
        await withAccount(async (org, account) => {
          await admitted(db, org, { account, rows: MARCH });
          const rows = [{ ...RENT, text: "Rent, March" }, GIFT, FEE];
          expect((await check(db, org, { account, rows })).data).toMatchObject({
            new_count: 1,
            already_count: 2,
            overlaps: [{ new_inside_count: 1, new_inside_rows: [2] }],
          });
        });
      });

      it("imports nothing when the comparison is no longer the one shown", async () => {
        await withAccount(async (org, account) => {
          const later = await importing(db, org, { account, rows: MARCH });
          await admitted(db, org, { account, rows: [FEE] });
          const before = await countsOf(db, org.tenant);
          await expect(
            send(db, org, "import_bank_statement", later),
          ).resolves.toEqual(STALE);
          await expect(countsOf(db, org.tenant)).resolves.toEqual(before);
        });
      });

      it("imports nothing once another statement covers the days that seemed free", async () => {
        await withAccount(async (org, account) => {
          const later = await importing(db, org, { account, rows: MARCH });

          await admitted(db, org, {
            account,
            rows: MARCH.map((row) => ({ ...row, text: `${row.text} WORDED` })),
          });

          await expect(
            send(db, org, "import_bank_statement", later),
          ).resolves.toEqual(STALE);
          await expect(lines(db, org)).resolves.toHaveLength(3);
        });
      });

      it("imports nothing once the counted row it matched on another day is gone", async () => {
        await withAccount(async (org, account) => {
          const early = bankRow("2026-03-05", -700, "SHOP", {
            reference: "R-1",
          });

          const first = await admitted(db, org, { account, rows: [early] });

          const later = await importing(
            db,
            org,
            { account, rows: [{ ...early, date: "2026-04-01" }] },
            { p_accepts_changes: true },
          );

          await send(
            db,
            org,
            "withdraw_bank_statement",
            withdrawing(org, first),
          );
          await expect(
            send(db, org, "import_bank_statement", later),
          ).resolves.toEqual(STALE);
        });
      });

      it("replaces nothing once other rows go than the ones shown", async () => {
        await withAccount(async (org, account) => {
          const first = await admitted(db, org, { account, rows: MARCH });

          const later = await importing(
            db,
            org,
            {
              account,
              rows: [bankRow("2026-04-09", 7000, "DEPOSIT")],
              replaces: first,
            },
            { p_accepts_changes: true },
          );

          await admitted(db, org, { account, rows: [FEE] });
          await expect(
            send(db, org, "import_bank_statement", later),
          ).resolves.toEqual(STALE);
        });
      });

      it("sets no withdrawn statement beside a file", async () => {
        await withAccount(async (org, account) => {
          const first = await admitted(db, org, { account, rows: MARCH });
          await send(
            db,
            org,
            "withdraw_bank_statement",
            withdrawing(org, first),
          );
          expect(
            (await check(db, org, { account, rows: [FEE] })).data,
          ).toMatchObject({ new_count: 1, overlaps: [] });
        });
      });

      it("imports nothing when its rows are read in another way than the ones shown", async () => {
        await withAccount(async (org, account) => {
          const command = await importing(db, org, { account, rows: MARCH });

          const p_rows = sent(MARCH).map((row) => ({
            ...row,
            date: "2026-01-03",
          }));

          await expect(
            send(db, org, "import_bank_statement", { ...command, p_rows }),
          ).resolves.toEqual(STALE);
          await expect(
            send(db, org, "import_bank_statement", {
              ...command,
              p_left_out: [9],
            }),
          ).resolves.toEqual(STALE);
          await expect(
            send(db, org, "import_bank_statement", command),
          ).resolves.toMatchObject(APPLIED);
        });
      });

      it("applies one request once, and refuses its id for anything else", async () => {
        await withAccount(async (org, account) => {
          const command = await importing(db, org, { account, rows: MARCH });
          const first = await send(db, org, "import_bank_statement", command);
          expect(first).toMatchObject(APPLIED);
          await expect(
            send(db, org, "import_bank_statement", command),
          ).resolves.toEqual({ ...first, outcome: "exact_replay" });

          const others: JsonObject[] = [
            { p_rows: sent([FEE]) },
            { p_reading: { date: "Other" } },
            { p_file_id: randomUUID() },
            { p_accepts_changes: true },
            { p_left_out: [9] },
          ];

          for (const other of others) {
            await expect(
              send(db, org, "import_bank_statement", { ...command, ...other }),
            ).resolves.toEqual(CONFLICT);
          }
        });
      });

      it.each<[string, (rows: JsonObject[]) => Json]>([
        ["no row", () => []],
        ["no list", () => ({})],
        ["a zero amount", ([row = {}]) => [{ ...row, amount: 0 }]],
        ["a negative amount", ([row = {}]) => [{ ...row, amount: -5 }]],
        ["no direction", ([row = {}]) => [{ ...row, direction: null }]],
        ["another status", ([row = {}]) => [{ ...row, status: "booked" }]],
        ["no digest", ([row = {}]) => [{ ...row, sha256: null }]],
        [
          "an empty description",
          ([row = {}]) => [{ ...row, description: " " }],
        ],
        [
          "a control character",
          ([row = {}]) => [{ ...row, description: "a\u0007" }],
        ],
        ["one row number twice", ([row = {}]) => [row, { ...row, place: 2 }]],
        ["a place that skips one", ([row = {}]) => [{ ...row, place: 2 }]],
        [
          "one reference twice",
          (rows) => rows.map((row) => ({ ...row, reference: "A1" })),
        ],
      ])("refuses rows with %s, and keeps nothing", async (_, spoil) => {
        await withAccount(async (org, account) => {
          const command = await importing(db, org, { account, rows: MARCH });

          for (const name of [
            "check_bank_statement",
            "import_bank_statement",
          ] as const) {
            const args = {
              ...(name === "check_bank_statement"
                ? await checking(db, org, { account, rows: MARCH })
                : command),
              p_rows: spoil(sent(MARCH)),
            };

            await expect(
              callBank(db, org.finance, name, args),
            ).resolves.toMatchObject({
              error: { code: "22023", message: "bank_statement_invalid" },
            });
          }

          await expect(countsOf(db, org.tenant)).resolves.toMatchObject({
            "private.bank_statements": 0,
            "private.bank_evidence_observations": 0,
          });
        });
      });
    });

    describe("the file of a statement", () => {
      const missing = { data: refused("file_missing"), error: null };
      const sha = sha256("march");
      const other = "al1086_other";

      const cases: [string, (org: Org) => Promise<{ fileId: string }>][] = [
        ["an unknown file", async () => ({ fileId: randomUUID() })],
        [
          "a file whose upload was never checked",
          async ({ finance }) => ({
            fileId: await storedFile(db, finance, { sha, status: "uploading" }),
          }),
        ],
        [
          "a file with other bytes",
          async ({ finance }) => ({
            fileId: await storedFile(db, finance, { sha: sha256("april") }),
          }),
        ],
        [
          "a file of another kind",
          async ({ finance }) => {
            await role(db, null);
            await db.query(
              "INSERT INTO private.file_kinds SELECT $1, bucket, add_by, read_by, hold_by, retention_class, max_bytes, content_types FROM private.file_kinds WHERE kind = 'bank_statement'",
              [other],
            );

            return {
              fileId: await storedFile(db, finance, { sha, kind: other }),
            };
          },
        ],
        [
          "a file of another organization",
          async () => ({
            fileId: await storedFile(db, (await oneEntityTenant(db)).finance, {
              sha,
            }),
          }),
        ],
        [
          "a file that a colleague uploaded",
          async ({ tenant }) => ({
            fileId: await storedFile(
              db,
              await staff(db, { tenant }, "finance"),
              { sha },
            ),
          }),
        ],
        [
          "a file that was replaced since the check",
          async ({ finance, tenant }) => {
            const fileId = await storedFile(db, finance, { sha });
            await db.query(
              "UPDATE storage.objects SET id = $1 WHERE name = $2",
              [randomUUID(), `${tenant}/${fileId}`],
            );

            return { fileId };
          },
        ],
        [
          "an upload that has ended",
          async ({ finance }) => {
            const fileId = await storedFile(db, finance, { sha });
            await db.query(
              "ALTER TABLE private.stored_files DISABLE TRIGGER stored_file_is_written_once",
            );
            await db.query(
              "UPDATE private.stored_files SET upload_ends_at = now() - interval '1 second' WHERE id = $1",
              [fileId],
            );
            await db.query(
              "ALTER TABLE private.stored_files ENABLE ALWAYS TRIGGER stored_file_is_written_once",
            );

            return { fileId };
          },
        ],
      ];

      it.each(cases)(
        "answers for %s as for any that isn't here",
        async (_, make) => {
          await withAccount(async (org, account) => {
            const sending = { account, rows: MARCH, file: "march" };
            const good = await importing(db, org, sending);
            const { fileId } = await make(org);

            await expect(
              check(db, org, { ...sending, fileId }),
            ).resolves.toEqual(missing);
            await expect(
              callBank(db, org.finance, "import_bank_statement", {
                ...good,
                p_file_id: fileId,
              }),
            ).resolves.toEqual(missing);
            await expect(countsOf(db, org.tenant)).resolves.toMatchObject({
              "private.bank_statements": 0,
            });
          });
        },
      );

      const statusOf = async (file: unknown) => {
        await role(db, null);

        const { rows } = await db.query(
          "SELECT status FROM private.stored_files WHERE id = $1",
          [file],
        );

        return readRows(rows).map((row) => row.status);
      };

      it("is kept with its statement, and not kept when nothing is imported", async () => {
        await withAccount(async (org, account) => {
          const command = await importing(db, org, { account, rows: MARCH });
          await expect(
            send(db, org, "import_bank_statement", {
              ...command,
              p_comparison_sha256: "a".repeat(64),
            }),
          ).resolves.toEqual(STALE);
          await expect(statusOf(command.p_file_id)).resolves.toEqual([
            "checked",
          ]);

          const first = await send(db, org, "import_bank_statement", command);
          expect(first).toMatchObject(APPLIED);
          await expect(statusOf(command.p_file_id)).resolves.toEqual(["ready"]);

          const again = { ...command, p_command_id: randomUUID() };
          await expect(
            send(db, org, "import_bank_statement", again),
          ).resolves.toEqual({
            outcome: "already_imported",
            statement_id: first.statement_id,
          });
          await send(
            db,
            org,
            "withdraw_bank_statement",
            withdrawing(org, readText(first.statement_id)),
          );
          await expect(
            send(db, org, "import_bank_statement", again),
          ).resolves.toEqual(refused("file_missing"));
          await expect(
            check(db, org, {
              account,
              rows: MARCH,
              fileId: readText(command.p_file_id),
            }),
          ).resolves.toEqual({ data: refused("file_missing"), error: null });
        });
      });

      it("is neither kept nor imported when the store holds another size", async () => {
        await withAccount(async (org, account) => {
          const command = await importing(db, org, { account, rows: MARCH });
          await expect(
            callBank(db, org.finance, "import_bank_statement", {
              ...command,
              p_file_byte_size: 99,
            }),
          ).resolves.toMatchObject({
            error: { code: "55000", message: "bank_statement_file_differs" },
          });
          await expect(statusOf(command.p_file_id)).resolves.toEqual([
            "checked",
          ]);
          await expect(countsOf(db, org.tenant)).resolves.toMatchObject({
            "private.bank_statements": 0,
          });
        });
      });

      it("must be a file of the store, also for the table itself", async () => {
        await withAccount(async (org, account) => {
          await admitted(db, org, { account, rows: MARCH });
          await role(db, null);

          const columns = readRows(
            (
              await db.query(
                "SELECT attname AS name FROM pg_attribute WHERE attrelid = 'private.bank_statements'::regclass AND attnum > 0",
              )
            ).rows,
          ).map((row) => readText(row.name));

          await expect(
            attempt(
              db,
              `INSERT INTO private.bank_statements (${columns.join(", ")})
               SELECT ${columns
                 .map((name) =>
                   ["statement_id", "file_id"].includes(name)
                     ? "gen_random_uuid()"
                     : name,
                 )
                 .join(", ")}
                 FROM private.bank_statements WHERE tenant_id = $1`,
              [org.tenant],
            ),
          ).resolves.toMatchObject({
            code: "23503",
            constraint: "bank_statements_file_fk",
          });
        });
      });

      it("opens for who may import for its entity, and every opening is on record", async () => {
        await withAccount(async (org, account) => {
          const statement = await admitted(db, org, { account, rows: MARCH });
          const [one] = listOf((await read(db, org)).statements);
          expect(one?.statement_id).toBe(statement);
          const file = readText(one?.file_id);
          const neighbour = await neighbourOf(db, org);

          const viewer = await staff(db, { tenant: org.tenant }, "development");

          const waiting = await storedFile(db, org.finance, { sha });
          const closed = { opened: false, refusal: "not_found" };

          await expect(openFile(db, org.finance, file)).resolves.toMatchObject({
            opened: true,
            file_id: file,
            file_name: "march.csv",
          });
          await expect(openFile(db, neighbour.finance, file)).resolves.toEqual(
            closed,
          );
          await expect(openFile(db, org.finance, waiting)).resolves.toEqual(
            closed,
          );
          await expect(openFile(db, viewer, file)).resolves.toEqual({
            opened: false,
            refusal: "not_permitted",
          });
          await role(db, null);

          const { rows } = await db.query(
            "SELECT user_id, action, details->>'purpose' AS purpose FROM public.audit_logs WHERE resource_id = $1 AND resource_type = 'private_file' ORDER BY created_at",
            [file],
          );

          expect(rows).toEqual(
            [
              [org.finance.user, "private_file.opening_allowed"],
              [neighbour.finance.user, "private_file.opening_refused"],
              [viewer.user, "private_file.opening_refused"],
            ].map(([user_id, action]) => ({
              user_id,
              action,
              purpose: "bank_statement_review",
            })),
          );
        });
      });
    });

    describe("rows that move no money", () => {
      it("stay with the statement as numbers, and are no evidence", async () => {
        await withAccount(async (org, account) => {
          const leftOut = Array.from({ length: 60 }, (_, index) => 10 + index);
          await admitted(db, org, { account, rows: MARCH, leftOut });
          const page = await read(db, org);

          expect(listOf(page.statements)).toMatchObject([
            {
              row_count: 3,
              left_out_count: 60,
              left_out_rows: leftOut.slice(0, 50),
            },
          ]);
          expect(page.observations).toHaveLength(3);
        });
      });

      it("make the same rows another reading of the file", async () => {
        await withAccount(async (org, account) => {
          await admitted(db, org, { account, rows: MARCH, leftOut: [9] });
          expect((await check(db, org, { account, rows: MARCH })).data).toEqual(
            refused("file_read_differently"),
          );
        });
      });

      it.each<[string, Json]>([
        ["a row that is also evidence", [2]],
        ["one row twice", [9, 9]],
        ["row zero", [0]],
        ["another order", [9, 8]],
        ["no number", [null]],
        ["no list", null],
        [
          "more rows than a statement may have",
          Array.from({ length: 49_998 }, (_, index) => index + 10),
        ],
      ])("are refused with %s", async (_, p_left_out) => {
        await withAccount(async (org, account) => {
          const command = await importing(db, org, { account, rows: MARCH });

          await expect(
            callBank(db, org.finance, "import_bank_statement", {
              ...command,
              p_left_out,
            }),
          ).resolves.toMatchObject({
            error: { code: "22023", message: "bank_statement_invalid" },
          });
        });
      });
    });

    describe("the bank's own reference", () => {
      const first = bankRow("2026-03-05", -700, "PENDING SHOP", {
        reference: "R-1",
        status: "pending",
      });

      const later = bankRow("2026-03-06", -750, "SHOP", { reference: "R-1" });

      it("shows a pending row, which confirms no match, until the bank's posted row replaces it", async () => {
        await withAccount(async (org, account) => {
          await admitted(db, org, { account, rows: [first] });
          await expect(shown(db, org)).resolves.toMatchObject([
            { booking_status: "pending", can_confirm_match: false },
          ]);

          expect(
            (await check(db, org, { account, rows: [later] })).data,
          ).toMatchObject({
            changed_count: 1,
            changed_rows: [
              {
                row: 2,
                bank_date: "2026-03-05",
                amount_minor: 700,
                booking_status: "pending",
                description: "PENDING SHOP",
              },
            ],
          });
          await expect(
            admit(db, org, { account, rows: [later] }),
          ).resolves.toEqual(refused("changes_not_accepted"));
          await expect(
            admit(
              db,
              org,
              { account, rows: [later] },
              { p_accepts_changes: true },
            ),
          ).resolves.toMatchObject({ ...APPLIED, changed_count: 1 });

          const now = await shown(db, org);
          expect(now).toMatchObject([
            { amount_minor: 750, can_confirm_match: true },
          ]);
          const all = await shown(db, org, { p_with_earlier: true });
          expect(all).toMatchObject([
            { amount_minor: 750, standing: "current" },
            {
              amount_minor: 700,
              standing: "replaced",
              can_confirm_match: false,
            },
          ]);
          expect(now[0]?.supersedes_observation_id).toBe(
            all[1]?.observation_id,
          );
        });
      });

      it("knows a row again by its reference when another column changed", async () => {
        await withAccount(async (org, account) => {
          const row = sent([later]);
          await admitted(db, org, { account, rows: [later] });

          const { data } = await callBank(
            db,
            org.finance,
            "check_bank_statement",
            {
              ...(await checking(db, org, {
                account,
                rows: [later],
                file: "again",
              })),
              p_rows: row.map((one) => ({ ...one, sha256: "a".repeat(64) })),
            },
          );

          expect(data).toMatchObject({ already_count: 1, new_count: 0 });
        });
      });

      describe("that comes later than the row", () => {
        const PAID = bankRow("2026-03-05", -700, "SHOP", { reference: "R-1" });

        const REWORDED = bankRow("2026-03-05", -700, "SHOP INC", {
          reference: "R-1",
        });

        const named = (rows: BankRow[], reference: string | null) =>
          sent(rows).map((row) => ({
            ...row,
            reference: row.reference === null ? null : reference,
          }));

        const taken = async (
          org: Org,
          sending: Sending,
          p_rows: JsonObject[],
        ) => {
          const checked = readRow(
            (
              await callBank(db, org.finance, "check_bank_statement", {
                ...(await checking(db, org, sending)),
                p_rows,
              })
            ).data,
          );

          const answer = await send(db, org, "import_bank_statement", {
            ...(await importing(db, org, sending)),
            p_rows,
            p_comparison_sha256: readText(checked.comparison_sha256),
          });

          expect(answer).toMatchObject({
            ...APPLIED,
            already_count: checked.already_count,
          });

          return { checked, statement: readText(answer.statement_id) };
        };

        const knownBy = async (org: Org, account: string) =>
          (
            await check(db, org, {
              account,
              rows: [REWORDED],
              file: "reworded",
            })
          ).data;

        it("is kept when the same file is read again with its reference column", async () => {
          await withAccount(async (org, account) => {
            const rows = [PAID, FEE];

            const earlier = await taken(
              org,
              { account, rows, file: "march" },
              named(rows, null),
            );

            await expect(knownBy(org, account)).resolves.toMatchObject({
              new_count: 1,
            });

            const { checked, statement } = await taken(
              org,
              { account, rows, file: "march", replaces: earlier.statement },
              sent(rows),
            );

            expect(checked).toMatchObject({
              new_count: 0,
              changed_count: 0,
              already_count: 2,
              already_ranges: [[2, 3]],
              let_go_count: 0,
            });
            await expect(knownBy(org, account)).resolves.toMatchObject({
              new_count: 0,
              changed_count: 1,
            });
            await expect(
              lines(db, org, { p_statement_id: statement }),
            ).resolves.toEqual([
              "2026-03-04 -250 CARD FEE",
              "2026-03-05 -700 SHOP",
            ]);
            await expect(lines(db, org)).resolves.toHaveLength(2);
          });
        });

        it("is added by another file, and every statement still holds the row", async () => {
          await withAccount(async (org, account) => {
            const earlier = await taken(
              org,
              { account, rows: [PAID], file: "without" },
              named([PAID], null),
            );

            const second = await admitted(db, org, {
              account,
              rows: [GIFT, PAID],
            });

            for (const statement of [earlier.statement, second]) {
              await expect(
                lines(db, org, { p_statement_id: statement }),
              ).resolves.toContain("2026-03-05 -700 SHOP");
            }

            await expect(
              send(
                db,
                org,
                "withdraw_bank_statement",
                withdrawing(org, second),
              ),
            ).resolves.toMatchObject({ withdrawn_count: 1, restored_count: 0 });
            await expect(shown(db, org)).resolves.toMatchObject([
              { description: "SHOP", statement_id: earlier.statement },
            ]);
            await expect(knownBy(org, account)).resolves.toMatchObject({
              new_count: 0,
              changed_count: 1,
            });
          });
        });

        it("takes the place of another column's value only when that reading is replaced", async () => {
          await withAccount(async (org, account) => {
            const wrong = await taken(
              org,
              { account, rows: [PAID], file: "march" },
              named([PAID], "4,711.00"),
            );

            const beside = await taken(
              org,
              { account, rows: [PAID, RENT], file: "longer" },
              sent([PAID, RENT]),
            );

            await expect(knownBy(org, account)).resolves.toMatchObject({
              new_count: 1,
            });
            await send(
              db,
              org,
              "withdraw_bank_statement",
              withdrawing(org, beside.statement),
            );
            await taken(
              org,
              {
                account,
                rows: [PAID],
                file: "march",
                replaces: wrong.statement,
              },
              sent([PAID]),
            );
            await expect(knownBy(org, account)).resolves.toMatchObject({
              new_count: 0,
              changed_count: 1,
            });
            await expect(lines(db, org)).resolves.toEqual([
              "2026-03-05 -700 SHOP",
            ]);
          });
        });
      });

      it("refuses a file in which two rows match one row that is here", async () => {
        await withAccount(async (org, account) => {
          await admitted(db, org, { account, rows: [later] });
          const [known] = sent([later]);
          assert.ok(known);

          const rows = [
            { ...known, sha256: "b".repeat(64) },
            { ...known, row: 3, reference: null },
          ];

          await expect(
            callBank(db, org.finance, "check_bank_statement", {
              ...(await checking(db, org, {
                account,
                rows: [later],
                file: "twice",
              })),
              p_rows: rows,
            }),
          ).resolves.toMatchObject({ data: refused("rows_match_twice") });
          await expect(
            callBank(db, org.finance, "import_bank_statement", {
              ...(await importing(db, org, {
                account,
                rows: [later],
                file: "twice",
              })),
              p_rows: rows,
            }),
          ).resolves.toMatchObject({ data: refused("rows_match_twice") });
        });
      });

      describe("a row that is here twice, by its reference and by its cells", () => {
        const pending = bankRow("2026-03-05", -700, "SHOP", {
          reference: "R-1",
          status: "pending",
        });

        const posted: BankRow = { ...pending, status: "posted" };

        const taking = async (
          org: Org,
          sending: Sending,
          p_rows: JsonObject[],
        ) => {
          const asked: JsonObject = {
            ...(await checking(db, org, sending)),
            p_rows,
          };

          const { data } = await callBank(
            db,
            org.finance,
            "check_bank_statement",
            asked,
          );

          const command = {
            ...(await importing(db, org, {
              ...sending,
              rows: [FEE],
              fileId: readText(asked.p_file_id),
            })),
            p_rows,
          };

          return { checked: readRow(data), command };
        };

        const withoutReference = async (
          org: Org,
          account: string,
          file: string,
          rows = [posted],
        ) => {
          const { checked, command } = await taking(
            org,
            { account, rows, file },
            sent(rows).map((row) => ({ ...row, reference: null })),
          );

          const answer = await send(db, org, "import_bank_statement", {
            ...command,
            p_comparison_sha256: readText(checked.comparison_sha256),
          });

          expect(answer).toMatchObject(APPLIED);

          return readText(answer.statement_id);
        };

        const bothHere = async (org: Org, account: string) => {
          await admitted(db, org, { account, rows: [pending] });

          return await withoutReference(org, account, "without");
        };

        it("is refused by the check and the import, with the statement that holds the other", async () => {
          await withAccount(async (org, account) => {
            const second = await bothHere(org, account);
            const rows = [GIFT, posted];

            const { checked, command } = await taking(
              org,
              { account, rows, file: "longer" },
              sent(rows),
            );

            const refusal = {
              outcome: "row_here_twice",
              row: 3,
              statement_id: second,
              first_date: "2026-03-05",
              last_date: "2026-03-05",
            };

            const before = await countsOf(db, org.tenant);
            expect(checked).toEqual(refusal);
            await expect(
              send(db, org, "import_bank_statement", {
                ...command,
                p_accepts_changes: true,
              }),
            ).resolves.toEqual(refusal);
            await expect(countsOf(db, org.tenant)).resolves.toEqual(before);
          });
        });

        it("names a statement that still counts when the first holder is withdrawn", async () => {
          await withAccount(async (org, account) => {
            await admitted(db, org, { account, rows: [pending] });

            const second = await withoutReference(org, account, "earlier", [
              RENT,
              posted,
            ]);

            const third = await withoutReference(org, account, "again");
            await send(
              db,
              org,
              "withdraw_bank_statement",
              withdrawing(org, second),
            );

            const fourth = await withoutReference(org, account, "once more");

            for (const [replaces, named] of [
              [third, fourth],
              [fourth, third],
            ]) {
              const { checked } = await taking(
                org,
                { account, rows: [posted], file: "longer", replaces },
                sent([posted]),
              );

              expect(checked).toMatchObject({
                outcome: "row_here_twice",
                statement_id: named,
              });
            }
          });
        });

        it("comes in once the named statement goes, by withdrawal or by this replacement", async () => {
          for (const way of ["withdraw", "replace"]) {
            await withAccount(async (org, account) => {
              const second = await bothHere(org, account);

              if (way === "withdraw") {
                await send(
                  db,
                  org,
                  "withdraw_bank_statement",
                  withdrawing(org, second),
                );
              }

              const { checked, command } = await taking(
                org,
                {
                  account,
                  rows: [posted],
                  file: "longer",
                  replaces: way === "replace" ? second : null,
                },
                sent([posted]),
              );

              expect(checked).toMatchObject({
                outcome: "found",
                changed_count: 1,
              });
              await expect(
                send(db, org, "import_bank_statement", {
                  ...command,
                  p_accepts_changes: true,
                  p_comparison_sha256: readText(checked.comparison_sha256),
                }),
              ).resolves.toMatchObject({ ...APPLIED, changed_count: 1 });
              await expect(lines(db, org)).resolves.toEqual([
                "2026-03-05 -700 SHOP",
              ]);
            });
          }
        });
      });
    });

    describe("withdrawing and replacing a statement", () => {
      it("withdraws what only that statement holds, and keeps the rows", async () => {
        await withAccount(async (org, account) => {
          const first = await admitted(db, org, { account, rows: MARCH });

          const second = await admitted(db, org, {
            account,
            rows: [FEE, bankRow("2026-03-09", 7000, "DEPOSIT")],
          });

          await expect(
            send(db, org, "withdraw_bank_statement", withdrawing(org, first)),
          ).resolves.toMatchObject({
            ...APPLIED,
            withdrawn_count: 2,
            restored_count: 0,
          });
          await expect(lines(db, org)).resolves.toEqual([
            "2026-03-04 -250 CARD FEE",
            "2026-03-09 +7000 DEPOSIT",
          ]);
          await expect(
            lines(db, org, { p_statement_id: second }),
          ).resolves.toHaveLength(2);
          expect(
            (await shown(db, org)).map((row) => [
              row.description,
              row.statement_id,
              row.row_number,
            ]),
          ).toEqual([
            ["DEPOSIT", second, 3],
            ["CARD FEE", second, 2],
          ]);

          const page = await read(db, org, { p_with_earlier: true });
          expect(
            listOf(page.observations).filter(
              (row) => row.standing === "withdrawn",
            ),
          ).toHaveLength(2);
          expect(
            listOf(page.statements).find((one) => one.statement_id === first),
          ).toMatchObject({
            standing: "withdrawn",
            withdrawal_reason: "The wrong account was chosen.",
          });

          await expect(
            send(db, org, "withdraw_bank_statement", withdrawing(org, second)),
          ).resolves.toMatchObject({ withdrawn_count: 2 });
          await expect(lines(db, org)).resolves.toEqual([]);
        });
      });

      it("lets a withdrawn file come in again", async () => {
        await withAccount(async (org, account) => {
          const first = await admitted(db, org, { account, rows: MARCH });
          await send(
            db,
            org,
            "withdraw_bank_statement",
            withdrawing(org, first),
          );
          await expect(
            admit(db, org, { account, rows: MARCH }),
          ).resolves.toMatchObject({ ...APPLIED, new_count: 3 });
          await expect(lines(db, org)).resolves.toHaveLength(3);
        });
      });

      it("brings back the earlier row when the statement that changed it goes", async () => {
        await withAccount(async (org, account) => {
          const before = bankRow("2026-03-05", -700, "SHOP", {
            reference: "R-1",
          });

          const first = await admitted(db, org, { account, rows: [before] });

          const second = await admitted(
            db,
            org,
            { account, rows: [{ ...before, cents: -750 }] },
            { p_accepts_changes: true },
          );

          await expect(
            send(db, org, "withdraw_bank_statement", withdrawing(org, second)),
          ).resolves.toMatchObject({ withdrawn_count: 0, restored_count: 1 });
          await expect(shown(db, org)).resolves.toMatchObject([
            { amount_minor: 700, statement_id: first, row_number: 2 },
          ]);
        });
      });

      const goings: [
        string,
        (
          org: Org,
          account: string,
          statement: string,
        ) => ReturnType<typeof send>,
      ][] = [
        [
          "withdrawn",
          async (org, _account, statement) =>
            await send(
              db,
              org,
              "withdraw_bank_statement",
              withdrawing(org, statement),
            ),
        ],
        [
          "replaced",
          async (org, account, statement) =>
            await admit(db, org, {
              account,
              rows: [bankRow("2026-03-20", 100, "INTEREST")],
              replaces: statement,
            }),
        ],
      ];

      it.each(goings)(
        "brings back the earlier row for every statement that holds it once the changed one is %s",
        async (_way, goes) => {
          await withAccount(async (org, account) => {
            const before = bankRow("2026-03-05", -700, "SHOP", {
              reference: "R-1",
            });

            const first = await admitted(db, org, {
              account,
              rows: [before, FEE],
            });

            const second = await admitted(db, org, {
              account,
              rows: [GIFT, before],
            });

            const third = await admitted(
              db,
              org,
              { account, rows: [{ ...before, cents: -750 }] },
              { p_accepts_changes: true },
            );

            for (const statement of [first, second]) {
              await expect(
                lines(db, org, { p_statement_id: statement }),
              ).resolves.not.toContain("2026-03-05 -700 SHOP");
            }

            await expect(goes(org, account, third)).resolves.toMatchObject(
              APPLIED,
            );

            for (const statement of [first, second]) {
              await expect(
                lines(db, org, { p_statement_id: statement }),
              ).resolves.toContain("2026-03-05 -700 SHOP");
            }

            const { data } = await check(db, org, {
              account,
              rows: [bankRow("2026-03-05", 900, "REFUND")],
              file: "beside",
            });

            const missing = new Map(
              listOf(readRow(data).overlaps).map((overlap) => [
                overlap.statement_id,
                overlap.missing_inside_count,
              ]),
            );

            expect([missing.get(first), missing.get(second)]).toEqual([1, 1]);

            const [holder, other] = (await shown(db, org)).some(
              (row) => row.description === "SHOP" && row.statement_id === first,
            )
              ? [first, second]
              : [second, first];

            await send(
              db,
              org,
              "withdraw_bank_statement",
              withdrawing(org, holder),
            );
            await expect(
              shown(db, org, { p_statement_id: other }),
            ).resolves.toEqual(
              expect.arrayContaining([
                expect.objectContaining({
                  description: "SHOP",
                  amount_minor: 700,
                  statement_id: other,
                }),
              ]),
            );
            await send(
              db,
              org,
              "withdraw_bank_statement",
              withdrawing(org, other),
            );
            await expect(lines(db, org)).resolves.not.toContain(
              "2026-03-05 -700 SHOP",
            );
          });
        },
      );

      it("refuses a replacement that would bring back a row beside the same one without its reference", async () => {
        await withAccount(async (org, account) => {
          const before = bankRow("2026-03-05", -700, "SHOP", {
            reference: "R-1",
          });

          await admitted(db, org, { account, rows: [before] });

          const second = await admitted(
            db,
            org,
            { account, rows: [{ ...before, cents: -750 }] },
            { p_accepts_changes: true },
          );

          const command = await importing(db, org, {
            account,
            rows: [GIFT],
            replaces: second,
          });

          const without = {
            p_rows: sent([before]).map((row) => ({ ...row, reference: null })),
          };

          const refusal = { data: refused("reference_left_out"), error: null };

          await expect(
            callBank(db, org.finance, "check_bank_statement", {
              ...(await checking(db, org, {
                account,
                rows: [GIFT],
                replaces: second,
              })),
              ...without,
            }),
          ).resolves.toEqual(refusal);
          await expect(
            callBank(db, org.finance, "import_bank_statement", {
              ...command,
              ...without,
            }),
          ).resolves.toEqual(refusal);
        });
      });

      it("brings back no earlier row beside the same one that came without its reference since", async () => {
        await withAccount(async (org, account) => {
          const before = bankRow("2026-03-05", -700, "SHOP", {
            reference: "R-1",
          });

          await admitted(db, org, { account, rows: [before] });

          const second = await admitted(
            db,
            org,
            { account, rows: [{ ...before, cents: -750 }] },
            { p_accepts_changes: true },
          );

          const sending = { account, rows: [before], file: "without" };

          const p_rows = sent([before]).map((row) => ({
            ...row,
            reference: null,
          }));

          const { data } = await callBank(
            db,
            org.finance,
            "check_bank_statement",
            { ...(await checking(db, org, sending)), p_rows },
          );

          const third = await send(db, org, "import_bank_statement", {
            ...(await importing(db, org, sending)),
            p_rows,
            p_comparison_sha256: readText(readRow(data).comparison_sha256),
          });

          expect(third).toMatchObject({ ...APPLIED, new_count: 1 });
          await expect(
            send(db, org, "withdraw_bank_statement", withdrawing(org, second)),
          ).resolves.toMatchObject({
            ...APPLIED,
            withdrawn_count: 1,
            restored_count: 0,
          });
          await expect(shown(db, org)).resolves.toMatchObject([
            { amount_minor: 700, statement_id: third.statement_id },
          ]);
        });
      });

      it("applies one withdrawal once, and never a second one", async () => {
        await withAccount(async (org, account) => {
          const statement = await admitted(db, org, { account, rows: MARCH });
          const command = withdrawing(org, statement);
          const first = await send(db, org, "withdraw_bank_statement", command);
          await expect(
            send(db, org, "withdraw_bank_statement", command),
          ).resolves.toEqual({ ...first, outcome: "exact_replay" });
          await expect(
            send(db, org, "withdraw_bank_statement", {
              ...command,
              p_reason: "Another reason.",
            }),
          ).resolves.toEqual(CONFLICT);
          await expect(
            send(
              db,
              org,
              "withdraw_bank_statement",
              withdrawing(org, statement),
            ),
          ).resolves.toEqual(STALE);
        });
      });

      it.each([
        [" ", "reason_missing"],
        ["a".repeat(501), "reason_too_long"],
      ])("asks for a reason (%#)", async (p_reason, reason) => {
        await withAccount(async (org, account) => {
          const statement = await admitted(db, org, { account, rows: MARCH });
          await expect(
            send(
              db,
              org,
              "withdraw_bank_statement",
              withdrawing(org, statement, { p_reason }),
            ),
          ).resolves.toEqual(refused(reason));
        });
      });

      it("replaces a statement in one step: equal rows stay, the others go", async () => {
        await withAccount(async (org, account) => {
          const first = await admitted(db, org, { account, rows: MARCH });

          const kept = (await shown(db, org)).find(
            (row) => row.description === "CARD FEE",
          );

          const sending = {
            account,
            rows: [FEE, { ...RENT, cents: -125_000 }],
            replaces: first,
          };

          expect((await check(db, org, sending)).data).toMatchObject({
            new_count: 1,
            already_count: 1,
            let_go_count: 2,
            overlaps: [],
          });
          const second = await admitted(db, org, sending);
          const now = await shown(db, org);
          expect(now.map((row) => row.amount_minor)).toEqual([250, 125_000]);
          expect(now[0]?.observation_id).toBe(kept?.observation_id);
          expect(listOf((await read(db, org)).statements)).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                statement_id: first,
                standing: "replaced",
              }),
              expect.objectContaining({
                statement_id: second,
                standing: "live",
              }),
            ]),
          );
          await expect(
            admit(db, org, { ...sending, rows: [GIFT] }),
          ).resolves.toEqual(STALE);
        });
      });

      it("replaces a file that was read the wrong way round", async () => {
        await withAccount(async (org, account) => {
          const first = await admitted(db, org, {
            account,
            rows: MARCH,
            file: "march",
          });

          const rows = MARCH.map((row) => ({ ...row, cents: -row.cents }));
          await admitted(db, org, {
            account,
            rows,
            file: "march",
            replaces: first,
          });
          await expect(lines(db, org)).resolves.toEqual([
            "2026-03-02 +120000 RENT MARCH",
            "2026-03-03 -5000 DEPOSIT ANNA EXAMPLE",
            "2026-03-04 +250 CARD FEE",
          ]);
        });
      });
    });

    describe("a staff member's own word", () => {
      it("is always marked as such, and never stands in for a statement", async () => {
        await withAccount(async (org, account) => {
          const answer = await send(
            db,
            org,
            "confirm_bank_evidence",
            confirming(org, account),
          );

          expect(answer).toMatchObject(APPLIED);
          await expect(shown(db, org)).resolves.toMatchObject([
            {
              observation_id: answer.observation_id,
              source_lane: "staff_confirmed",
              statement_id: null,
              row_number: null,
              description: null,
              explanation: "Seen on the paper statement of March.",
              direction: "money_out",
              amount_minor: 4500,
            },
          ]);

          await expect(
            admit(db, org, {
              account,
              rows: [bankRow("2026-03-05", -4500, "SHOP")],
            }),
          ).resolves.toMatchObject({ new_count: 1 });
          await expect(shown(db, org)).resolves.toHaveLength(2);
        });
      });

      it("counts twice when two equal payments are confirmed one by one", async () => {
        await withAccount(async (org, account) => {
          const [one, two] = [
            confirming(org, account),
            confirming(org, account),
          ];

          await send(db, org, "confirm_bank_evidence", one);
          await send(db, org, "confirm_bank_evidence", two);
          await expect(shown(db, org)).resolves.toHaveLength(2);
        });
      });

      it.each<[JsonObject, string]>([
        [{ p_bank_date: null }, "bank_date_invalid"],
        [{ p_bank_date: "2999-01-01" }, "bank_date_in_the_future"],
        [{ p_direction: null }, "direction_missing"],
        [{ p_amount_minor: 0 }, "amount_invalid"],
        [{ p_amount_minor: -1 }, "amount_invalid"],
        [{ p_explanation: " " }, "explanation_missing"],
        [{ p_explanation: "a".repeat(501) }, "explanation_too_long"],
      ])("refuses %o", async (extra, reason) => {
        await withAccount(async (org, account) => {
          await expect(
            send(
              db,
              org,
              "confirm_bank_evidence",
              confirming(org, account, extra),
            ),
          ).resolves.toEqual(refused(reason));
        });
      });

      it("is replaced or withdrawn, never edited, and a statement's row is neither", async () => {
        await withAccount(async (org, account) => {
          const command = confirming(org, account);
          const first = await send(db, org, "confirm_bank_evidence", command);
          const id = readText(first.observation_id);
          await expect(
            send(db, org, "confirm_bank_evidence", command),
          ).resolves.toEqual({ ...first, outcome: "exact_replay" });
          await expect(
            send(db, org, "confirm_bank_evidence", {
              ...command,
              p_amount_minor: 1,
            }),
          ).resolves.toEqual(CONFLICT);
          await expect(
            send(
              db,
              org,
              "confirm_bank_evidence",
              confirming(org, account, { p_replaces_observation_id: id }),
            ),
          ).resolves.toEqual(refused("nothing_changed"));

          const second = await send(
            db,
            org,
            "confirm_bank_evidence",
            confirming(org, account, {
              p_replaces_observation_id: id,
              p_amount_minor: 4600,
            }),
          );

          expect(second).toMatchObject(APPLIED);
          await expect(
            send(db, org, "withdraw_bank_evidence", takingBack(org, id)),
          ).resolves.toEqual(STALE);
          const back = takingBack(org, readText(second.observation_id));
          const gone = await send(db, org, "withdraw_bank_evidence", back);
          expect(gone).toMatchObject(APPLIED);
          await expect(
            send(db, org, "withdraw_bank_evidence", back),
          ).resolves.toEqual({ ...gone, outcome: "exact_replay" });
          await expect(shown(db, org)).resolves.toEqual([]);

          const earlier = await shown(db, org, { p_with_earlier: true });

          expect(
            Object.fromEntries(
              earlier.map((row) => [
                row.amount_minor,
                [row.standing, row.withdrawal_reason],
              ]),
            ),
          ).toEqual({
            4500: ["replaced", null],
            4600: ["withdrawn", back.p_reason],
          });

          await admitted(db, org, { account, rows: [FEE] });
          const [row] = await shown(db, org);
          const imported = readText(row?.observation_id);
          await expect(
            send(db, org, "withdraw_bank_evidence", takingBack(org, imported)),
          ).resolves.toEqual(refused("evidence_from_statement"));
          await expect(
            send(
              db,
              org,
              "confirm_bank_evidence",
              confirming(org, account, { p_replaces_observation_id: imported }),
            ),
          ).resolves.toEqual(refused("evidence_from_statement"));
        });
      });
    });

    describe("reading", () => {
      it("pages from the newest day without skipping or repeating a row", async () => {
        await withAccount(async (org, account) => {
          const rows = Array.from({ length: 7 }, (_, index) =>
            bankRow(`2026-03-0${1 + (index % 3)}`, 100 + index, `Row ${index}`),
          );

          await admitted(db, org, { account, rows });
          const seen: unknown[] = [];
          let after: JsonObject = {};

          for (let page = 0; page < 4; page += 1) {
            const answer = await read(db, org, { p_limit: 2, ...after });
            const found = listOf(answer.observations);
            seen.push(...found.map((row) => row.observation_id));
            expect(answer.has_more).toBe(page < 3);
            const last = found.at(-1);
            after = {
              p_before_date: readText(last?.bank_date),
              p_before_observation_id: readText(last?.observation_id),
            };
          }

          expect(new Set(seen).size).toBe(7);
          expect(seen).toEqual(
            (await shown(db, org)).map((row) => row.observation_id),
          );
        });
      });

      it("shows one account, or one statement with the rows it shares", async () => {
        await withAccount(async (org, account) => {
          await admitted(db, org, { account, rows: MARCH });
          const savings = await addAccount(db, org, { p_label: "Savings" });
          await admitted(db, org, { account: savings, rows: [GIFT] });

          const shared = await admitted(db, org, {
            account,
            rows: [FEE, bankRow("2026-03-20", 1, "INTEREST")],
          });

          await expect(
            shown(db, org, { p_bank_account_id: savings }),
          ).resolves.toHaveLength(1);
          await expect(
            lines(db, org, { p_statement_id: shared }),
          ).resolves.toEqual([
            "2026-03-04 -250 CARD FEE",
            "2026-03-20 +1 INTEREST",
          ]);
        });
      });
    });

    describe("rights and boundaries", () => {
      const calls = async (org: Org, account: string, statement: string) => {
        const observation = readText(
          (
            await send(
              db,
              org,
              "confirm_bank_evidence",
              confirming(org, account),
            )
          ).observation_id,
        );

        return {
          add_bank_account: adding(org, { p_label: "Third" }),
          check_bank_statement: await checking(db, org, {
            account,
            rows: [GIFT],
          }),
          import_bank_statement: await importing(db, org, {
            account,
            rows: [RENT],
            file: "other",
          }),
          withdraw_bank_statement: withdrawing(org, statement),
          confirm_bank_evidence: confirming(org, account),
          withdraw_bank_evidence: takingBack(org, observation),
          read_bank_evidence: reading(org),
        } satisfies Record<BankCall, JsonObject>;
      };

      it("refuses everyone without the right or from another organization, with no effect", async () => {
        await withAccount(async (org, account) => {
          const statement = await admitted(db, org, { account, rows: MARCH });
          const args = await calls(org, account, statement);
          const outsider = (await oneEntityTenant(db)).finance;

          const others = [
            outsider,
            await staff(db, { tenant: org.tenant }, "development"),
            await staff(db, { tenant: org.tenant }, "member_care"),
          ];

          const before = await countsOf(db, org.tenant);

          for (const who of others) {
            for (const name of BANK_CALLS) {
              await expect(
                callBank(db, who, name, args[name]),
              ).resolves.toMatchObject({ error: { code: "42501" } });
            }
          }

          await expect(countsOf(db, org.tenant)).resolves.toEqual(before);
        });
      });

      it("finds no account, statement or evidence of another entity", async () => {
        await withAccount(async (org, account) => {
          const statement = await admitted(db, org, { account, rows: MARCH });
          const neighbour = { ...org, entity: await addEntity(db, org.tenant) };
          await grantAllEntities(db, org.finance);
          const args = await calls(org, account, statement);
          const before = await countsOf(db, org.tenant);

          for (const name of BANK_CALLS) {
            if (name === "add_bank_account" || name === "read_bank_evidence") {
              continue;
            }

            await expect(
              send(db, org, name, {
                ...args[name],
                p_legal_entity_id: neighbour.entity,
              }),
            ).resolves.toEqual(NOT_FOUND);
          }

          await expect(
            send(
              db,
              org,
              "read_bank_evidence",
              reading(neighbour, { p_bank_account_id: account }),
            ),
          ).resolves.toEqual(NOT_FOUND);
          await expect(read(db, neighbour)).resolves.toMatchObject({
            accounts: [],
            statements: [],
            observations: [],
          });
          await expect(countsOf(db, org.tenant)).resolves.toEqual(before);
        });
      });

      it("never copies a description, an explanation or a reason into the audit log", async () => {
        await withAccount(async (org, account) => {
          const statement = await admitted(db, org, { account, rows: MARCH });

          const evidence = await send(
            db,
            org,
            "confirm_bank_evidence",
            confirming(org, account),
          );

          await send(
            db,
            org,
            "withdraw_bank_evidence",
            takingBack(org, readText(evidence.observation_id)),
          );
          await send(
            db,
            org,
            "withdraw_bank_statement",
            withdrawing(org, statement),
          );
          await role(db, null);

          const audits = readRows(
            (
              await db.query(
                "SELECT action, resource_id, details FROM public.audit_logs WHERE tenant_id = $1 AND action LIKE 'bank_%' ORDER BY action",
                [org.tenant],
              )
            ).rows,
          );

          expect(audits.map((row) => row.action)).toEqual([
            "bank_account_added",
            "bank_evidence_confirmed_by_staff",
            "bank_evidence_withdrawn_by_staff",
            "bank_statement_imported",
            "bank_statement_withdrawn",
          ]);

          const text = JSON.stringify(audits).replaceAll(
            /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g,
            "an id",
          );

          for (const secret of [
            "ANNA",
            "RENT",
            "paper statement",
            "Entered twice",
            "wrong account",
            "4821",
          ]) {
            expect(text).not.toContain(secret);
          }
        });
      });

      it("closes the tables to every request role, and keeps every row as it was", async () => {
        await withAccount(async (org, account) => {
          const first = await admitted(db, org, { account, rows: MARCH });
          await admitted(db, org, { account, rows: [FEE] });
          await send(
            db,
            org,
            "withdraw_bank_statement",
            withdrawing(org, first),
          );

          for (const table of BANK_TABLES) {
            for (const name of ["anon", "authenticated", "service_role"]) {
              await role(db, name);
              await expect(
                attempt(db, `SELECT 1 FROM ${table}`),
              ).resolves.toMatchObject({ code: "42501" });
            }

            await role(db, null);
            await expect(
              attempt(
                db,
                `UPDATE ${table} SET tenant_id = tenant_id WHERE tenant_id = $1`,
                [org.tenant],
              ),
            ).resolves.toMatchObject({ ok: false });
            await expect(
              attempt(db, `DELETE FROM ${table} WHERE tenant_id = $1`, [
                org.tenant,
              ]),
            ).resolves.toMatchObject({ ok: false });
          }
        });
      });
    });

    describe("what the table itself refuses", () => {
      const COLUMNS =
        "tenant_id, legal_entity_id, bank_account_id, currency, observation_id, source_lane, standing, booking_status, bank_date, direction, amount_minor, description, bank_reference, statement_id, row_number, row_sha256, row_place, explanation, withdrawal_reason, supersedes_observation_id, recorded_at, recorded_by, recorded_by_assignment_id";

      const copy = async (from: string, changes: Record<string, string>) => {
        await role(db, null);

        return await attempt(
          db,
          `INSERT INTO private.bank_evidence_observations (${COLUMNS})
           SELECT ${COLUMNS.split(", ")
             .map((column) =>
               column === "observation_id"
                 ? "gen_random_uuid()"
                 : (changes[column] ?? column),
             )
             .join(", ")}
             FROM private.bank_evidence_observations WHERE observation_id = $1`,
          [from],
        );
      };

      it("counts no row again that names only a withdrawn statement", async () => {
        await withAccount(async (org, account) => {
          const statement = await admitted(db, org, { account, rows: [FEE] });
          const [row] = await shown(db, org);
          await send(
            db,
            org,
            "withdraw_bank_statement",
            withdrawing(org, statement),
          );

          await expect(
            copy(readText(row?.observation_id), {}),
          ).resolves.toMatchObject({
            code: "23514",
            message:
              "bank_evidence_observations: a withdrawn statement vouches for nothing",
          });
        });
      });

      it("counts a row once, keeps lanes apart and never calls staff evidence a statement", async () => {
        await withAccount(async (org, account) => {
          await admitted(db, org, { account, rows: [FEE] });
          const [row] = await shown(db, org);
          const imported = readText(row?.observation_id);

          const word = readText(
            (
              await send(
                db,
                org,
                "confirm_bank_evidence",
                confirming(org, account),
              )
            ).observation_id,
          );

          const link = (id: string) => ({
            supersedes_observation_id: `'${id}'::uuid`,
          });

          await expect(copy(imported, {})).resolves.toMatchObject({
            code: "23505",
          });
          await expect(copy(word, link(imported))).resolves.toMatchObject({
            code: "23514",
          });
          await expect(
            copy(imported, {
              ...link(imported),
              standing: "'withdrawn'",
              amount_minor: "1",
            }),
          ).resolves.toMatchObject({ code: "23514" });
          await expect(
            copy(word, { source_lane: "'statement_import'" }),
          ).resolves.toMatchObject({ code: "23514" });
          await expect(
            copy(imported, { source_lane: "'staff_confirmed'" }),
          ).resolves.toMatchObject({ code: "23514" });
          await expect(
            copy(word, { currency: "'eur'" }),
          ).resolves.toMatchObject({ code: "23503" });
          await expect(copy(word, link(word))).resolves.toMatchObject({
            ok: true,
          });
          await expect(copy(word, link(word))).resolves.toMatchObject({
            code: "23505",
          });
        });
      });
    });

    describe("two people at once", () => {
      const twoSessions = async (
        run: (given: {
          org: Org;
          account: string;
          s1: Client;
          s2: Client;
          pid: number;
        }) => Promise<void>,
      ) => {
        const s1 = new Client({ connectionString: ADMIN_URL });
        const s2 = new Client({ connectionString: ADMIN_URL });
        await Promise.all([s1.connect(), s2.connect()]);

        try {
          await db.query("BEGIN");
          const org = await oneEntityTenant(db);
          const account = await addAccount(db, org);
          await role(db, null);
          await db.query("COMMIT");
          committed.tenants.push(org.tenant);
          committed.users.push(org.finance.user);
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          await run({ org, account, s1, s2, pid: await pidOf(s2) });
        } finally {
          await Promise.all([s1.end(), s2.end()]);
        }
      };

      it("imports one file that two people send at the same moment once", async () => {
        await twoSessions(async ({ org, account, s1, s2, pid }) => {
          const sending = { account, rows: MARCH };
          const one = await importing(s1, org, sending);
          const two = await importing(s2, org, sending);
          const first = await send(s1, org, "import_bank_statement", one);
          expect(first).toMatchObject(APPLIED);
          const waiting = send(s2, org, "import_bank_statement", two);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toEqual({
            outcome: "already_imported",
            statement_id: first.statement_id,
          });
          await s2.query("COMMIT");
          await inTx(db, async () => {
            await expect(shown(db, org)).resolves.toHaveLength(3);
          });
        });
      });

      it("imports nothing on a comparison that a withdrawal changed first", async () => {
        await twoSessions(async ({ org, account, s1, s2, pid }) => {
          const statement = await admitted(s1, org, { account, rows: MARCH });
          await s1.query("COMMIT");
          await s1.query("BEGIN");

          const later = await importing(s2, org, {
            account,
            rows: [FEE, bankRow("2026-03-09", 1, "INTEREST")],
          });

          await send(
            s1,
            org,
            "withdraw_bank_statement",
            withdrawing(org, statement),
          );
          const waiting = send(s2, org, "import_bank_statement", later);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toEqual(STALE);
          await s2.query("COMMIT");
          await inTx(db, async () => {
            await expect(shown(db, org)).resolves.toEqual([]);
          });
        });
      });

      it("keeps the shared row when the import comes before the withdrawal", async () => {
        await twoSessions(async ({ org, account, s1, s2, pid }) => {
          const statement = await admitted(s1, org, { account, rows: MARCH });
          await s1.query("COMMIT");
          await s1.query("BEGIN");
          await admitted(s1, org, {
            account,
            rows: [FEE, bankRow("2026-03-09", 1, "INTEREST")],
          });

          const waiting = send(
            s2,
            org,
            "withdraw_bank_statement",
            withdrawing(org, statement),
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toMatchObject({ withdrawn_count: 2 });
          await s2.query("COMMIT");
          await inTx(db, async () => {
            await expect(lines(db, org)).resolves.toEqual([
              "2026-03-04 -250 CARD FEE",
              "2026-03-09 +1 INTEREST",
            ]);
          });
        });
      });

      it("imports nothing for a person who lost the right after the check", async () => {
        await twoSessions(async ({ org, account, s1, s2, pid }) => {
          const command = await importing(s2, org, { account, rows: MARCH });
          await s2.query("COMMIT");
          await s2.query("BEGIN");
          await s1.query(
            "UPDATE authz.memberships SET is_active = false WHERE id = $1",
            [org.finance.assignment],
          );

          const waiting = callBank(
            s2,
            org.finance,
            "import_bank_statement",
            command,
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toMatchObject({
            error: { code: "42501" },
          });
          await s2.query("COMMIT");
          await expect(countsOf(db, org.tenant)).resolves.toMatchObject({
            "private.bank_statements": 0,
            "private.bank_evidence_observations": 0,
          });
        });
      });

      it("holds up neither the books nor the entity while a statement comes in", async () => {
        await twoSessions(async ({ org, account, s1, s2 }) => {
          await admitted(s1, org, { account, rows: MARCH });
          await s2.query("SET LOCAL lock_timeout = '1s'");

          for (const sql of [
            "SELECT pg_advisory_xact_lock(hashtextextended('accounting_books:' || $1, 0))",
            "SELECT 1 FROM public.legal_entities WHERE tenant_id = $1::uuid FOR UPDATE",
            "SELECT 1 FROM public.funds WHERE tenant_id = $1::uuid FOR UPDATE",
          ]) {
            await expect(launch(s2, sql, [org.tenant])).resolves.toMatchObject({
              ok: true,
            });
          }

          await s1.query("COMMIT");
        });
      });
    });
  },
);

import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { wholeOf } from "../../packages/api/accounting/auditor-export-reader";
import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import { neighbourOf } from "../issue-1086/bank-evidence-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { LINES } from "./accounting-entries-harness";
import { act, month, softClose } from "./accounting-periods-harness";
import {
  YEAR,
  askExport,
  callExport,
  closedYear,
  exportParams,
  exportSql,
  made,
} from "./auditor-export-harness";
import { day, desk, moved } from "./bank-reconciliation-harness";
import { closed, closedForGood, fillSlots } from "./hard-close-harness";
import { behindTheGuards } from "./restore-check-harness";
import { withoutRight } from "./restrictions-harness";
import { OPENED_WITH, finishedMonth, yearEndsWith } from "./year-end-harness";

type ClosedYear = Awaited<ReturnType<typeof closedYear>>;

const LAST_MONTH = month(-3);

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const refusedBy = (reason: string, months: JsonObject[] = []) => ({
  outcome: "refused",
  reason,
  months,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the auditor's export of a closed year",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db, ["close_bank_accounts"]);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const inYear = (run: (books: ClosedYear) => Promise<void>) =>
      inTx(db, async () => {
        await run(await closedYear(db));
      });

    const askPart = (org: ClosedYear["org"], extra: JsonObject) =>
      callExport(db, org.finance, "read_accounting_year_export", {
        p_tenant_id: org.tenant,
        p_legal_entity_id: org.entity,
        p_year_start: YEAR,
        p_close_sequence: null,
        p_part: "year",
        p_after_id: null,
        p_after_ordinal: null,
        ...extra,
      });

    const withoutRecord = async (run: () => Promise<void>) => {
      await role(db, null);

      const { rows } = await db.query(
        "SELECT pg_get_functiondef(p.oid) AS definition FROM pg_proc AS p WHERE p.proname = 'accounting_year_record'",
      );

      await db.query(
        `CREATE OR REPLACE FUNCTION private.accounting_year_record(
           p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT, p_view JSONB)
         RETURNS JSONB LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT '{}'::JSONB $$`,
      );
      await run();
      await role(db, null);
      await db.query(readText(readRow(rows[0]).definition));
    };

    describe("isn't there", () => {
      it("for a year with a month that isn't hard closed, and names each", () =>
        inYear(async ({ org }) => {
          await softClose(db, org, month(-2));
          await expect(askExport(db, org, month(-2))).resolves.toStrictEqual(
            refusedBy(
              "year_not_closed",
              Array.from({ length: 12 }, (_, index) => ({
                period_start: month(index - 2),
                state: index === 0 ? "soft_closed" : "open",
                out_of_date: false,
              })),
            ),
          );
        }));

      it("for a year with a month that is out of date, and says so", () =>
        inTx(db, async () => {
          const books = await desk(db);
          const { org } = books;
          await yearEndsWith(db, org, month(-2));

          const { after } = await finishedMonth(db, books, -3, OPENED_WITH);
          await finishedMonth(db, books, -2, after);
          await closedForGood(db, org, month(-3), month(-2));

          const year = month(-13);
          await expect(askExport(db, org, year)).resolves.toMatchObject({
            outcome: "made",
          });
          await act(db, org, "reopen_to_soft_closed", month(-3));
          await closed(db, org, month(-3));
          await expect(askExport(db, org, year)).resolves.toStrictEqual(
            refusedBy("year_not_closed", [
              {
                period_start: month(-2),
                state: "hard_closed",
                out_of_date: true,
              },
            ]),
          );
        }));

      it.each([
        ["a year before the books", month(-26)],
        ["a day in the middle of a year", month(-5)],
        ["a year that hasn't begun", month(22)],
      ])("for %s", (_, start) =>
        inYear(async ({ org }) => {
          await expect(askExport(db, org, start)).resolves.toStrictEqual(
            refusedBy("year_unknown"),
          );
        }),
      );

      it("for a legal entity without books in Asym", () =>
        inTx(db, async () => {
          await expect(
            askExport(db, await startedOrg(db), YEAR),
          ).resolves.toStrictEqual(refusedBy("books_not_started"));
        }));

      it("for a year closed before Asym kept its names, until it is closed again", () =>
        inYear(async ({ org }) => {
          await act(db, org, "reopen_to_soft_closed", LAST_MONTH);
          await withoutRecord(async () => {
            await closed(db, org, LAST_MONTH);
          });
          await expect(askExport(db, org, YEAR)).resolves.toStrictEqual(
            refusedBy("names_not_kept"),
          );
          await act(db, org, "reopen_to_soft_closed", LAST_MONTH);
          await closed(db, org, LAST_MONTH);
          await expect(askExport(db, org, YEAR)).resolves.toMatchObject({
            outcome: "made",
          });
        }));

      it("for books that don't add up, and says which check failed", () =>
        inYear(async ({ org, statement }) => {
          await behindTheGuards(
            db,
            [LINES],
            `UPDATE ${LINES} SET debit_amount = debit_amount + 1 WHERE entry_id = $1 AND debit_amount IS NOT NULL`,
            [statement.entry],
          );
          await expect(askExport(db, org, YEAR)).resolves.toStrictEqual({
            outcome: "unproven",
            faults: ["entries_differ", "funds_unbalanced"],
          });
        }));
    });

    describe("answers like one that doesn't exist", () => {
      it("for a legal entity the person may not see, in this organization or another", () =>
        inYear(async ({ org }) => {
          const neighbour = await neighbourOf(db, org);
          const elsewhere = await startedOrg(db);

          for (const who of [neighbour.finance, elsewhere.finance]) {
            await expect(
              askExport(db, org, YEAR, { who }),
            ).resolves.toStrictEqual(NOT_FOUND);
          }

          await expect(
            askExport(db, { ...org, entity: randomUUID() }, YEAR),
          ).resolves.toStrictEqual(NOT_FOUND);
        }));

      it("without the right to see accounting", () =>
        inYear(async ({ org }) => {
          await expect(
            askExport(db, org, YEAR, {
              who: await staff(db, org, "development"),
            }),
          ).resolves.toStrictEqual(NOT_FOUND);
        }));

      it("for anybody but a signed-in person, so no agent or job makes it", () =>
        inYear(async ({ org }) => {
          const args = exportParams({
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_year_start: YEAR,
            p_part: "year",
          });

          for (const caller of ["anon", "service_role"]) {
            await role(db, null);
            await db.query(`SET LOCAL ROLE ${caller}`);
            await expect(attempt(db, exportSql, args)).resolves.toMatchObject({
              ok: false,
              code: "42501",
            });
          }

          await role(db, null);
        }));
    });

    describe("while it is made", () => {
      const beforePart = (part: string, happened: () => Promise<void>) => {
        let waits = true;

        return async ({ p_part: asked }: JsonObject) => {
          if (waits && asked === part) {
            waits = false;
            await happened();
          }
        };
      };

      it("stops when the right is taken away between two pages", () =>
        inYear(async ({ org }) => {
          const before = beforePart("lines", async () => {
            await withoutRight(db, "accounting.view");
          });

          await expect(
            askExport(db, org, YEAR, { before }),
          ).resolves.toStrictEqual(NOT_FOUND);
        }));

      it("stops when the year is reopened, or reopened and closed again, between two pages", () =>
        inYear(async ({ org }) => {
          const reopened = beforePart("lines", async () => {
            await act(db, org, "reopen_to_soft_closed", LAST_MONTH);
          });

          await expect(
            askExport(db, org, YEAR, { before: reopened }),
          ).resolves.toMatchObject({ reason: "year_not_closed" });

          await closed(db, org, LAST_MONTH);

          const closedAgain = beforePart("lines", async () => {
            await act(db, org, "reopen_to_soft_closed", LAST_MONTH);
            await closed(db, org, LAST_MONTH);
          });

          await expect(
            askExport(db, org, YEAR, { before: closedAgain }),
          ).resolves.toStrictEqual(refusedBy("export_changed"));
        }));

      it("isn't touched by what people post in the next year", () =>
        inYear(async (books) => {
          const first = await made(db, books.org, YEAR);

          const before = beforePart("lines", async () => {
            await moved(db, books, books.general, day(-2, 5), 77_777);
          });

          const second = await made(db, books.org, YEAR, { before });
          expect(second.zip.equals(first.zip)).toBe(true);
        }));

      it("reads nothing that people post in the next year either", () =>
        inYear(async (books) => {
          const { org } = books;

          const nextYear = async () => {
            const { data, error } = await askPart(org, { p_part: "next_year" });
            expect(error).toBeNull();

            return data;
          };

          const first = await nextYear();
          await moved(db, books, books.general, day(-2, 5), 77_777);
          await moved(db, books, books.relief, day(-2, 6), 100);
          await expect(nextYear()).resolves.toStrictEqual(first);
        }));

      it("never ends as a whole file when the year is reopened while it is sent", () =>
        inYear(async ({ org }) => {
          const answer = await askExport(db, org, YEAR);

          if (answer.outcome !== "made") {
            throw new Error("Expected an export");
          }

          await act(db, org, "reopen_to_soft_closed", LAST_MONTH);
          await expect(wholeOf(answer.bytes())).rejects.toThrow(
            "year_not_closed",
          );
        }));
    });

    it.each([
      ["a part it doesn't know", { p_part: "donors", p_after_id: null }],
      ["a day in a month", { p_year_start: day(-3, 2), p_after_id: null }],
      ["a year after an entry", { p_part: "year" }],
      ["a year from a place on", { p_after_id: null, p_after_ordinal: 1 }],
      ["a bank statement that isn't there", { p_part: "open_items" }],
      [
        "a place in no bank statement",
        { p_part: "open_items", p_after_id: null, p_after_ordinal: 1 },
      ],
      ["an entry of another year", { p_part: "lines", p_after_ordinal: 1 }],
      [
        "half a place",
        { p_part: "lines", p_after_ordinal: 1, p_after_id: null },
      ],
      ["an entry that isn't there", { p_part: "entries" }],
    ])("the database refuses to read %s", (_, extra) =>
      inYear(async (books) => {
        const { org } = books;
        const later = await moved(db, books, books.general, day(-2, 5), 100);

        const { error } = await askPart(org, { p_after_id: later, ...extra });
        expect(error?.code).toBe("22023");
      }),
    );
  },
);

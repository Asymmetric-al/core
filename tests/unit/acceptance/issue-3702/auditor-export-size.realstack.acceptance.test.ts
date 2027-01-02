import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES, LINES } from "./accounting-entries-harness";
import { booksSince, month, softClose } from "./accounting-periods-harness";
import {
  WITHOUT,
  chartFor,
  namedFund,
  openedEarlier,
} from "./accounting-reports-book";
import { fillBooks } from "./accounting-reports-harness";
import { exportServiceFor } from "./auditor-export-harness";
import { closed, closedForGood, fillSlots } from "./hard-close-harness";
import { yearEndsWith } from "./year-end-harness";

const COPIES = 24_999;

const LINES_IN_YEAR = 100_000;

const LIMIT_MS = 8000;

const YEAR = month(-12);

const MIB = 1024 ** 2;

const FILLED = [ENTRIES, LINES];

const LISTS = [
  "year",
  "opening",
  "people",
  "accounts",
  "account_changes",
  "funds",
  "fund_changes",
  "restrictions",
  "regions",
  "figures",
  "next_year",
  "periods",
  "period_exceptions",
  "policies",
  "statements",
  "files",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the auditor's export of a year with 100,000 lines",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    async function bigYear() {
      const org = await booksSince(db, 8);
      await yearEndsWith(db, org, month(-1));
      await openedEarlier(db, org, YEAR);
      const general = await namedFund(db, org, "General");
      const relief = await namedFund(db, org, "Relief");
      const chart = await chartFor(db, org);
      const spent = { restriction: WITHOUT, purpose: "program" };

      const [template] = await fillBooks(db, org, [
        {
          date: YEAR,
          origin: "by_hand",
          lines: [
            { account: chart.expense, fund: general, cents: 1234, ...spent },
            { account: chart.accrued, fund: general, cents: -1234 },
            { account: chart.travel, fund: relief, cents: 4321, ...spent },
            { account: chart.accrued, fund: relief, cents: -4321 },
          ],
        },
      ]);

      await role(db, null);

      for (const table of FILLED) {
        await db.query(`ALTER TABLE ${table} DISABLE TRIGGER ALL`);
      }

      await db.query(
        `CREATE TEMP TABLE bulk ON COMMIT DROP AS
         SELECT gen_random_uuid() AS entry,
                ($1::date + make_interval(months => n % 12, days => n % 28))::date AS day
           FROM generate_series(1, $2::int) AS n`,
        [YEAR, COPIES],
      );
      await db.query(
        `INSERT INTO ${ENTRIES}
         SELECT (jsonb_populate_record(e, jsonb_build_object(
                  'id', b.entry, 'entry_date', b.day, 'command_id', b.entry))).*
           FROM ${ENTRIES} AS e, bulk AS b WHERE e.id = $1`,
        [template],
      );
      await db.query(
        `INSERT INTO ${LINES}
         SELECT (jsonb_populate_record(l, jsonb_build_object('entry_id', b.entry))).*
           FROM ${LINES} AS l, bulk AS b WHERE l.entry_id = $1`,
        [template],
      );

      for (const table of FILLED) {
        await db.query(`ALTER TABLE ${table} ENABLE TRIGGER ALL`);
        await db.query(`ANALYZE ${table}`);
      }

      return org;
    }

    it(
      "reads each page within the limit of a request, holds little of it at once and gives the same bytes again",
      async () =>
        await inTx(db, async () => {
          const org = await bigYear();
          const months = Array.from({ length: 11 }, (_, n) => month(n - 12));
          await closedForGood(db, org, ...months);
          await db.query("SELECT set_config('statement_timeout', $1, true)", [
            String(LIMIT_MS),
          ]);
          await softClose(db, org, month(-1));
          const asked = performance.now();
          await closed(db, org, month(-1));
          const closing = performance.now() - asked;

          const parts = new Map<string, number>();
          const before = process.memoryUsage().rss;
          let highest = before;
          let last = performance.now();
          let slowest = 0;

          const makeIt = async () => {
            const started = performance.now();
            last = started;

            const answer = await exportServiceFor(db, org.finance, {
              before: async ({ p_part }) => {
                const part = readText(p_part);
                parts.set(part, (parts.get(part) ?? 0) + 1);
                highest = Math.max(highest, process.memoryUsage().rss);
                const now = performance.now();
                slowest = Math.max(slowest, now - last);
                last = now;
              },
            }).makeExport({ legalEntityId: org.entity, yearStart: YEAR });

            if (answer.outcome !== "made") {
              throw new Error(`Expected a file: ${JSON.stringify(answer)}`);
            }

            return { answer, took: performance.now() - started };
          };

          const first = await makeIt();
          let sent = 0;

          for await (const chunk of first.answer.bytes()) {
            sent += chunk.length;
          }

          process.stdout.write(
            `${JSON.stringify({
              lines: LINES_IN_YEAR,
              closeMs: Math.round(closing),
              makeMs: Math.round(first.took),
              slowestPageMs: Math.round(slowest),
              fileMiB: Math.round(sent / MIB),
              memoryMiB: Math.round((highest - before) / MIB),
              asked: Object.fromEntries(parts),
            })}\n`,
          );

          expect(sent).toBe(first.answer.size);

          const { standing, ...read } = Object.fromEntries(parts);
          expect(standing).toBe(20);
          expect(read).toStrictEqual({
            ...Object.fromEntries(LISTS.map((list) => [list, 1])),
            entries: 3 * 13,
            lines: 3 * 20,
            open_items: 3,
            bank_decisions: 3,
          });

          const second = await makeIt();
          expect(second.answer.sha256).toBe(first.answer.sha256);
        }),
      600_000,
    );
  },
);

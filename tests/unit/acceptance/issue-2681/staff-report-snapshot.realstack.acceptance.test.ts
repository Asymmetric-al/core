import { setTimeout as wait } from "node:timers/promises";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { givingKit } from "./staff-report-kit";
import { askReport, readReport } from "./staff-report-rows";
import type { ReportRequest } from "./staff-report-rows";
import {
  readBlockingPids,
  readInteger,
  readRow,
  readText,
} from "./postgres-result";
import {
  ADMIN_URL,
  asCaller,
  endClean,
  explainPlan,
  IN_MIGRATE_JOB,
  inTx,
  removeTwoTenants,
  replica,
  role,
  seedTwoTenants,
  staff,
  worker,
} from "./wp8a-rest1-harness";
import type { Fixture, Staff } from "./wp8a-rest1-harness";

const LIVE = "staff_giving_report_snapshot";
const COPY = "staff_giving_report_volatile_copy";

type Plan = ReturnType<typeof explainPlan>;

function nodes(plan: Plan): Plan[] {
  return [plan, ...(plan.Plans ?? []).flatMap((child) => nodes(child))];
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "the staff giving report as one statement",
  { timeout: 240_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    describe("while other sessions write", () => {
      const holder = new Client({ connectionString: ADMIN_URL });
      const reader = new Client({ connectionString: ADMIN_URL });
      const sessions = [holder, reader];

      beforeAll(() =>
        Promise.all(sessions.map((session) => session.connect())),
      );

      afterAll(() => Promise.all(sessions.map((session) => session.end())));

      async function pidOf(session: Client) {
        const { rows } = await session.query("SELECT pg_backend_pid() AS pid");

        return readInteger(readRow(rows[0]).pid);
      }

      async function untilBlocked(pid: number, by: number) {
        for (let attempt = 0; attempt < 800; attempt += 1) {
          const { rows } = await db.query("SELECT pg_blocking_pids($1) AS b", [
            pid,
          ]);

          if (readBlockingPids(readRow(rows[0]).b).includes(by)) {
            return;
          }

          await wait(25);
        }

        throw new Error("The report never waited for the held table");
      }

      async function addVolatileCopy() {
        const { rows } = await reader.query(
          "SELECT pg_get_functiondef(p.oid) AS definition FROM pg_proc AS p WHERE p.proname = $1",
          [LIVE],
        );

        const definition = readText(readRow(rows[0]).definition);

        const copy = definition
          .replace(`public.${LIVE}`, `public.${COPY}`)
          .replace(/^ STABLE /m, " VOLATILE ");

        expect(copy).toContain(" VOLATILE SECURITY DEFINER");
        await reader.query(copy);
        await reader.query(
          `GRANT EXECUTE ON FUNCTION public.${COPY}(text, date, date, jsonb, integer) TO authenticated`,
        );
      }

      const totals = (session: Client, who: Staff, name: string) =>
        asCaller(
          session,
          who,
          `SELECT public.${name}('missionaries') -> 'totals' AS totals`,
        );

      const totalsNow = (who: Staff) =>
        inTx(db, async () => {
          const answer = await totals(db, who, LIVE);
          expect(answer.ok, answer.message).toBe(true);

          return answer;
        });

      async function readAcrossWrites(name: string) {
        let fx: Fixture | null = null;
        let reading: ReturnType<typeof totals> | null = null;

        try {
          await db.query("BEGIN");
          fx = await seedTwoTenants(db);
          const { A } = fx;
          const kit = givingKit(db);
          const finance = await staff(db, A, "finance");
          const missionary = await worker(db, A, "standard");
          const giver = await kit.donor(A, { name: "Ada Giver" });

          const gift = await kit.gift(A, giver, "2026-02-01", [
            { cents: 5000, missionary },
          ]);

          const legacy = await kit.legacyGift(A, giver, 900, { missionary });
          await db.query("COMMIT");

          const before = await totalsNow(finance);
          const readerPid = await pidOf(reader);
          const holderPid = await pidOf(holder);
          await reader.query("BEGIN");
          await reader.query("SET LOCAL lock_timeout = '60s'");

          if (name === COPY) {
            await addVolatileCopy();
          }

          await holder.query("BEGIN");
          await holder.query(
            "LOCK TABLE public.parties IN ACCESS EXCLUSIVE MODE",
          );

          reading = totals(reader, finance, name);

          await untilBlocked(readerPid, holderPid);

          await db.query("BEGIN");
          await db.query("SET LOCAL lock_timeout = '10s'");
          await kit.refund(gift, 700);
          await kit.setLegacyRefund(A, legacy, 40);
          await db.query("COMMIT");
          await holder.query("ROLLBACK");

          const during = await reading;
          const after = await totalsNow(finance);

          return { before, during, after };
        } finally {
          await db.query("ROLLBACK");
          await holder.query("ROLLBACK");
          await reading;
          await reader.query("ROLLBACK");

          if (fx) {
            await removeTwoTenants(db, fx);
          }
        }
      }

      it("answers with the ledger as it was when the report was asked for, though the writes were in before it read a row", async () => {
        const { before, during, after } = await readAcrossWrites(LIVE);

        expect(after).not.toEqual(before);
        expect(during).toEqual(before);
      });

      it("would mix moments if the function were VOLATILE, which is what this test can tell apart", async () => {
        const { before, during, after } = await readAcrossWrites(COPY);

        expect(after).not.toEqual(before);
        expect(during).toEqual(after);
      });
    });

    describe("the work it does", () => {
      const kit = givingKit(db);

      async function planned(who: Staff, request: ReportRequest) {
        const plans: Plan[] = [];

        const collect = ({ message }: { message?: string }) => {
          if (message?.includes('"Query Text"')) {
            plans.push(...nodes(explainPlan(message)));
          }
        };

        await role(db, null);
        await db.query(`LOAD 'auto_explain';
          SET LOCAL auto_explain.log_analyze = on; SET LOCAL auto_explain.log_timing = off;
          SET LOCAL auto_explain.log_nested_statements = on; SET LOCAL auto_explain.log_format = 'json';
          SET LOCAL client_min_messages = 'log'; SET LOCAL auto_explain.log_min_duration = 0`);
        db.on("notice", collect);

        try {
          const answer = await askReport(db, who, request);
          expect(answer.ok, answer.message).toBe(true);
        } finally {
          db.off("notice", collect);
          await role(db, null);
          await db.query(
            "SET LOCAL auto_explain.log_min_duration = -1; SET LOCAL client_min_messages = 'notice'",
          );
        }

        return plans;
      }

      it("is bounded by the gifts of one organization and by the limit, never by the whole ledger", () =>
        inTx(db, async () => {
          const { A, B } = await seedTwoTenants(db);
          const finance = await staff(db, A, "finance");
          const giver = await kit.donor(A, { name: "Ada Giver" });
          const other = await kit.donor(B, { name: "Elsewhere" });
          await kit.postGifts(
            B,
            other,
            9000,
            100,
            "DATE '2026-01-01' + n % 300",
          );
          await role(db, null);
          await db.query(
            `INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status, gift_date, fund_id, intake_format)
             SELECT $1, $2, 100 + n, 'usd', 'completed', DATE '2026-01-01' + n % 300, $3, 'legacy_header'
               FROM generate_series(1, 9000) AS n`,
            [B.tenant, other, B.fund],
          );

          const gifts = await kit.postGifts(
            A,
            giver,
            300,
            1000,
            "DATE '2026-01-01' + n % 300",
          );

          for (const gift of gifts.slice(0, 40)) {
            await kit.refund(gift, 10);
          }

          await replica(
            db,
            `INSERT INTO public.posted_gift_entries (tenant_id, posted_gift_id, posted_gift_line_id,
               legal_entity_id, currency, entry_kind, amount_delta_cents, source_key, entry_number)
             SELECT tenant_id, posted_gift_id, id, legal_entity_id, currency, 'refund_reversal', -1, id::text, 1
               FROM public.posted_gift_lines
              WHERE tenant_id = $1`,
            [B.tenant],
          );

          for (let n = 0; n < 60; n += 1) {
            await kit.legacyGift(A, giver, 100 + n, { date: "2026-03-01" });
          }

          await db.query(
            "ANALYZE public.posted_gifts, public.posted_gift_lines, public.posted_gift_entries, public.posted_gift_successors, public.donations",
          );

          for (const slice of ["funds", "missionaries", "donors"] as const) {
            const all = await planned(finance, { slice });

            const readWhole = all
              .filter((node) => node["Node Type"] === "Seq Scan")
              .map((node) => node["Relation Name"])
              .filter((name) =>
                [
                  "donations",
                  "posted_gift_entries",
                  "posted_gift_lines",
                  "posted_gifts",
                ].includes(name ?? ""),
              );

            expect(readWhole, slice).toEqual([]);

            const canonical = all.filter(
              (node) =>
                node["Node Type"] === "Subquery Scan" && node.Alias === "v",
            );

            expect(
              canonical.map((node) => node["Actual Loops"]),
              "the canonical view is read once for each corrected or refunded gift",
            ).toEqual([40]);
          }

          const few = await planned(finance, { slice: "funds", limit: 50 });

          expect(
            few
              .filter(
                (node) =>
                  node["Relation Name"] === "posted_gifts" &&
                  node.Alias === "g",
              )
              .map((node) => [
                node["Actual Rows"],
                node["Rows Removed by Filter"] ?? 0,
              ]),
            "the search for the newest gifts stops one past the limit",
          ).toEqual([[51, 0]]);
        }));
    });

    it("answers one request in one row, however many gifts it adds up", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const kit = givingKit(db);
        const giver = await kit.donor(A, { name: "Ada Giver" });
        await kit.postGifts(A, giver, 2500, 100, "DATE '2026-01-01'");

        const answer = await askReport(db, finance, { slice: "funds" });
        const report = await readReport(db, finance, { slice: "funds" });

        expect(answer.rows).toHaveLength(1);
        expect(report.totals).toMatchObject({
          gift_count: 2500,
          amounts: [{ currency: "usd", amount_cents: 9_621_250 }],
        });
      }));
  },
);

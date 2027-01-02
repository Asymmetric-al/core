import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRequiredRow } from "../../../fixtures/pg-results";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import { readRowId, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  inTx,
  outcomeOf,
} from "../issue-2681/wp8a-rest2a-harness";
import { sha256Hex } from "../issue-2686/wp13-0-harness";
import { giftRow } from "../issue-2686/wp13-3-harness";
import { givingKit } from "../issue-3702/openings-harness";
import { inside, liveBalanceKit, migration } from "./live-balance-harness";
import { source } from "./support-sources-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1144 live support from Giving — dates and cutover",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const {
      activity,
      at,
      expectExactEntries,
      figures,
      firstLine,
      flush,
      kinds,
      kit,
      onLine,
      retry,
      setup,
      start,
      work,
    } = liveBalanceKit(db);

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it.each([
      {
        zone: "Pacific/Honolulu",
        issuer: "Pacific/Kiritimati",
        paid: "2026-01-31T11:00:00Z",
        refunded: "2026-01-31T11:05:00Z",
        day: "2026-01-31",
        receipt: "2026-02-01",
      },
      {
        zone: "Pacific/Kiritimati",
        issuer: "Pacific/Honolulu",
        paid: "2025-12-20T11:00:00Z",
        refunded: "2025-12-20T11:05:00Z",
        day: "2025-12-21",
        receipt: "2025-12-20",
      },
    ])(
      "uses the $zone cutover day when the issuer switches to $issuer before staging",
      ({ zone, issuer, paid, refunded, day, receipt }) =>
        inTx(db, async () => {
          const { A, admin, y, setZone } = await setup();
          await setZone(zone);
          await start("'2025-12-20 10:00+00'", zone);
          await setZone(issuer);

          const staged = await at(paid).stage(A, admin, {
            lines: [{ amount: 10_000, fund: A.fund }],
          });

          const gift = (await kit.approve(staged)).posted_gift_id;
          await flush();

          const reversal = await at(refunded).event(
            staged,
            "refund",
            "succeeded",
            1000,
          );

          await flush();
          await retry(gift);
          await expect(work(gift)).resolves.toEqual([]);

          const { rows } = await db.query(
            `SELECT DISTINCT g.gift_date::text AS gift, f.gift_date::text AS receipt,
                  g.gift_date_time_zone AS issuer, f.gift_date_time_zone AS receipt_zone
             FROM public.posted_gifts g JOIN public.gift_receipt_facts f ON f.posted_gift_id=g.id
            WHERE g.id=$1`,
            [gift],
          );

          expect(rows).toEqual([
            { gift: receipt, receipt, issuer, receipt_zone: issuer },
          ]);
          const line = await firstLine(gift);
          const credited = onLine(y, line);
          await expect(activity(gift)).resolves.toEqual([
            credited(day, "gift", 10_000, -10_000, `line:${line}`),
            credited(
              day,
              "gift_reversal",
              -1000,
              1000,
              `${reversal.id}/${line}`,
            ),
          ]);
        }),
    );

    it.each([
      {
        paid: "2025-03-09T04:59:00Z",
        refunded: "2025-03-09T05:01:00Z",
        lost: "2025-03-10T03:59:00Z",
        won: "2025-03-10T04:01:00Z",
        days: ["2025-03-08", "2025-03-09", "2025-03-09", "2025-03-10"] as const,
      },
      {
        paid: "2025-11-02T03:59:00Z",
        refunded: "2025-11-02T04:01:00Z",
        lost: "2025-11-03T04:59:00Z",
        won: "2025-11-03T05:01:00Z",
        days: ["2025-11-01", "2025-11-02", "2025-11-02", "2025-11-03"] as const,
      },
    ])(
      "dates delayed provider effects by the New York midnights around $paid",
      ({ paid, refunded, lost, won, days }) =>
        inTx(db, async () => {
          const { A, admin, y } = await setup();
          await start("'2025-01-01'", "America/New_York");

          const staged = await at(paid).stage(A, admin, {
            lines: [{ amount: 10_000, fund: A.fund }],
          });

          const refund = await at(refunded).event(
            staged,
            "refund",
            "succeeded",
            1000,
          );

          const dispute = await at(lost).event(staged, "dispute", "lost", 8000);

          const holds = await db.query<{ id: string }>(
            "SELECT id FROM public.staged_gift_holds WHERE tenant_id=$1 AND staged_gift_id=$2 AND resolved_at IS NULL",
            [A.tenant, staged.stageId],
          );

          for (const hold of holds.rows) {
            outcomeOf(
              await asCaller(
                db,
                admin,
                "SELECT public.resolve_gift_hold($1,$2,$3) AS r",
                [A.tenant, hold.id, "Reviewed the pre-post returns"],
              ),
            );
          }

          const gift = (await kit.approve(staged)).posted_gift_id;
          await flush();
          await at(won).event(staged, "dispute", "won", 8000, dispute.id);
          await flush();
          await expect(work(gift)).resolves.toEqual([]);
          const line = await firstLine(gift);
          const credited = onLine(y, line);
          await expect(activity(gift)).resolves.toEqual([
            credited(days[0], "gift", 10_000, -10_000, `line:${line}`),
            credited(
              days[2],
              "gift_reversal",
              -8000,
              8000,
              `${dispute.id}/${line}`,
            ),
            credited(
              days[1],
              "gift_reversal",
              -1000,
              1000,
              `${refund.id}/${line}`,
            ),
            credited(
              days[3],
              "gift_reinstated",
              8000,
              -8000,
              `${dispute.id}/${line}`,
            ),
          ]);
          await expectExactEntries(gift);
        }),
    );

    it.each([
      ["pending first", "2026-02-01"],
      ["success first", "2026-01-31"],
    ] as const)(
      "keeps both refund shares on one day across a late first link with %s",
      (order, day) =>
        inTx(db, async () => {
          const { A, admin, link, x, y } = await setup();
          await start();
          const other = await addFund(db, A, "Second destination");

          const staged = await at("2026-01-30T12:00:00Z").stage(A, admin, {
            lines: [
              { amount: 5000, fund: A.fund },
              { amount: 5000, fund: other },
            ],
          });

          const gift = (await kit.approve(staged)).posted_gift_id;
          await flush();
          const giving = givingKit(db);
          const id = `re_${randomUUID().replaceAll("-", "")}`;
          const created = "2026-01-31T23:45:00Z";
          const refund = { id, created, cents: 2000 };

          const pending = async () => {
            await giving.refund(A, staged, {
              ...refund,
              status: "pending",
              at: created,
            });
            await flush();
          };

          if (order === "pending first") {
            await pending();
          }

          await giving.refund(A, staged, {
            ...refund,
            status: "succeeded",
            at: "2026-02-01T00:10:00Z",
          });
          await flush();
          const first = await firstLine(gift);

          const second = readRowId(
            (
              await db.query(
                "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id=$1 AND line_number=2",
                [gift],
              )
            ).rows[0],
          );

          const credits = onLine(y, first);
          const held = onLine(x, second);

          const prior = [
            credits("2026-01-30", "gift", 5000, -5000, `line:${first}`),
            credits(day, "gift_reversal", -1000, 1000, `${id}/${first}`),
          ];

          await expect(activity(gift)).resolves.toEqual(prior);
          await expect(retry(gift)).resolves.toEqual({
            result: { outcome: "no_link" },
          });

          if (order === "success first") {
            await pending();
          }

          const observed = await db.query(
            `SELECT entry_kind, amount_delta_cents::int AS cents,
                (private.gift_change_happened_at(e) AT TIME ZONE 'UTC')::date::text AS day
           FROM public.posted_gift_entries e WHERE posted_gift_id=$1`,
            [gift],
          );

          expect(observed.rows).toEqual(
            Array.from({ length: 2 }, () => ({
              entry_kind: "refund_reversal",
              cents: -1000,
              day: "2026-02-01",
            })),
          );
          await expect(retry(gift)).resolves.toEqual({ result: null });
          await link(x, source("fund", other));
          await expect(retry(gift)).resolves.toEqual({
            result: { outcome: "settled" },
          });
          await expect(retry(gift)).resolves.toEqual({ result: null });
          await expect(work(gift)).resolves.toEqual([]);
          await expectExactEntries(gift);
          await expect(activity(gift)).resolves.toEqual([
            ...prior,
            held("2026-01-30", "gift", 5000, -5000, `line:${second}`),
            held(day, "gift_reversal", -1000, 1000, `${id}/${second}`),
          ]);

          const pin = await db.query(
            `SELECT p.entry_kind, p.provider_source, p.cutover_tz,
                  (p.happened_at AT TIME ZONE 'UTC')::date::text AS happened,
                  jsonb_array_length(p.evidence) AS answers, o.occurred_on::text AS day,
                  c.posted_gift_line_id AS first_line, d.observed_day::text AS conflict
             FROM private.field_account_provider_dates p
             JOIN private.field_account_occurrences o ON o.id=p.occurrence_id
             JOIN private.field_account_coverage c ON c.occurrence_id=o.id
             LEFT JOIN private.field_account_provider_date_conflicts d ON d.occurrence_id=o.id
            WHERE p.tenant_id=$1 AND p.posted_gift_id=$2`,
            [A.tenant, gift],
          );

          expect(pin.rows).toEqual([
            {
              entry_kind: "refund_reversal",
              provider_source: id,
              cutover_tz: "UTC",
              happened: day,
              answers: order === "success first" ? 1 : 2,
              day,
              first_line: first,
              conflict: order === "success first" ? "2026-02-01" : null,
            },
          ]);
          await expect(figures(A.tenant)).resolves.toEqual(
            expect.arrayContaining([
              { support_assignment_id: x, cents: "4000", pending: 0 },
              { support_assignment_id: y, cents: "4000", pending: 0 },
            ]),
          );
          await expect(
            attempt(
              db,
              "UPDATE private.field_account_provider_dates SET happened_at=now() WHERE posted_gift_id=$1",
              [gift],
            ),
          ).resolves.toMatchObject({ ok: false, code: "23514" });
          await db.query("SAVEPOINT activity");
          await expect(
            db.query(inside(`rollback_${migration}`)),
          ).rejects.toMatchObject({ code: "23514" });
          await db.query("ROLLBACK TO SAVEPOINT activity");
        }),
    );

    it("places all lines of one amount correction on its effective day across midnight", () =>
      inTx(db, async () => {
        const { A, admin, missionary, x, y } = await setup();
        await start("'2025-01-01'", "America/New_York");
        await db.query(
          "ALTER TABLE public.posted_gift_entries ALTER COLUMN effective_at SET DEFAULT '2025-04-01 04:01+00'",
        );

        const stage = await at("2025-04-01T03:59:00Z").stage(A, admin, {
          lines: [
            { amount: 2000, missionary },
            { amount: 1000, fund: A.fund },
          ],
        });

        const gift = (await kit.approve(stage)).posted_gift_id;
        await flush();

        const correction = await kit.correct(admin, gift, "amount_correction", {
          amountCents: 2700,
        });

        await flush();
        const successor = readRowId(correction);

        const { rows } = await db.query<{ id: string }>(
          "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id=$1 ORDER BY line_number",
          [gift],
        );

        const first = readRowId(rows[0]);
        const second = readRowId(rows[1]);
        const xLine = onLine(x, first);
        const yLine = onLine(y, second);
        await expect(kinds(gift)).resolves.toEqual(["gift", "gift_correction"]);
        await expect(activity(gift)).resolves.toEqual([
          xLine("2025-03-31", "gift", 2000, -2000, `line:${first}`),
          yLine("2025-03-31", "gift", 1000, -1000, `line:${second}`),
          xLine(
            "2025-04-01",
            "gift_correction",
            -200,
            200,
            `${successor}:${first}`,
            `successor:${successor}`,
          ),
          yLine(
            "2025-04-01",
            "gift_correction",
            -100,
            100,
            `${successor}:${second}`,
            `successor:${successor}`,
          ),
        ]);
        await expectExactEntries(gift);
      }));

    it.each([
      {
        before: "Pacific/Honolulu",
        after: "Pacific/Kiritimati",
        paid: "2025-12-20T11:00:00Z",
        admitted: true,
      },
      {
        before: "Pacific/Kiritimati",
        after: "Pacific/Honolulu",
        paid: "2025-12-20T09:00:00Z",
        admitted: false,
      },
    ])(
      "keeps the cutover date when the issuer changes from $before to $after",
      ({ before, after, paid, admitted }) =>
        inTx(db, async () => {
          const { A, admin, y, setZone } = await setup();

          await setZone(before);
          await start("'2025-12-20 10:00+00'", before);
          const dated = postingKit(db, () => Date.parse(paid) / 1000);

          const staged = await dated.stage(A, admin, {
            lines: [{ amount: 10_000, fund: A.fund }],
          });

          const gift = (await dated.approve(staged)).posted_gift_id;
          await flush();
          expect(
            (
              await db.query(
                "SELECT gift_date::text, gift_date_time_zone FROM public.posted_gifts WHERE id=$1",
                [gift],
              )
            ).rows,
          ).toEqual([{ gift_date: "2025-12-20", gift_date_time_zone: before }]);
          await expect(kinds(gift)).resolves.toEqual(admitted ? ["gift"] : []);
          await setZone(after);

          if (admitted) {
            await kit.event(staged, "refund", "succeeded", 10_000);
            await flush();
          }

          await retry(gift);
          await expect(kinds(gift)).resolves.toEqual(
            admitted ? ["gift", "gift_reversal"] : [],
          );
          await expect(work(gift)).resolves.toEqual(
            admitted
              ? []
              : [{ reason: "needs_opening", last_error_code: null }],
          );
          await expect(figures(A.tenant)).resolves.toContainEqual({
            support_assignment_id: y,
            cents: "0",
            pending: admitted ? 0 : 1,
          });
        }),
    );

    it("includes the exact posting instant at cutover", () =>
      inTx(db, async () => {
        const { A, admin } = await setup();
        const timed = postingKit(db, () => Math.floor(Date.now() / 1000));

        const staged = await timed.stage(A, admin, {
          lines: [{ amount: 10_000, fund: A.fund }],
        });

        await start();
        const gift = (await kit.approve(staged)).posted_gift_id;
        await start(
          `SELECT posted_at FROM public.posted_gifts WHERE id='${gift}'`,
        );
        await flush();
        await expect(work(gift)).resolves.toEqual([]);
        await expect(kinds(gift)).resolves.toEqual(["gift"]);
      }));

    it("keeps a date-only import on its stated day and records a later void on its own day", () =>
      inTx(db, async () => {
        const { A, admin, missionary, y } = await setup();
        await start("'2025-12-20 10:00+00'", "Pacific/Kiritimati");
        const donor = await kit.giver(A);
        const targets = { fund: A.fund, worker: missionary, donor: donor.id };
        const sourceName = "legacy_crm";

        const file = ["2025-12-20", "2025-12-21"].map((date, index) =>
          giftRow(sourceName, `gift-${index}`, targets, { date }),
        );

        const staff = async (sql: string, params: unknown[]) =>
          outcomeOf(await asCaller(db, admin, sql, params));

        const upload = await staff(
          "SELECT public.issue_import_upload($1,$2) r",
          [sourceName, randomUUID()],
        );

        const batch = readText(upload.batch_id);

        const take = (phase: string) =>
          kit.machine("SELECT tenant_guard.claim_import_chunk($1,$2,$3) r", [
            A.tenant,
            phase,
            batch,
          ]);

        await staff("SELECT public.start_import_dry_run($1) r", [batch]);
        const validate = await take("validate");

        const parsed = file.map((row, index) => ({
          row_no: index + 1,
          raw_hash: sha256Hex(JSON.stringify(row)),
          row,
          code: null,
        }));

        await kit.machine(
          "SELECT public.stage_import_chunk($1,$2,0,$3,$4,true) r",
          [
            batch,
            validate.attempt,
            file.reduce(
              (sum, row) => sum + Buffer.byteLength(JSON.stringify(row)) + 1,
              0,
            ),
            JSON.stringify(parsed),
          ],
        );

        const ready = await staff("SELECT public.read_import_batch($1,0) r", [
          batch,
        ]);

        expect(ready.state).toBe("ready");

        await staff("SELECT public.commit_import($1,$2,$3,$4) r", [
          batch,
          ready.digest,
          ready.expected,
          "Reviewed both dated gifts",
        ]);

        const apply = await take("apply");
        await kit.machine("SELECT public.apply_import_chunk($1,$2) r", [
          batch,
          apply.attempt,
        ]);
        await flush();

        const { rows } = await db.query<{ id: string }>(
          "SELECT id FROM public.posted_gifts WHERE tenant_id=$1 AND import_batch_id=$2 ORDER BY gift_date",
          [A.tenant, batch],
        );

        expect(rows).toHaveLength(2);
        const prior = readRowId(rows[0]);
        const gift = readRowId(rows[1]);
        await expect(work(prior)).resolves.toEqual([
          { reason: "needs_opening", last_error_code: null },
        ]);
        await expect(kinds(prior)).resolves.toEqual([]);
        await expect(work(gift)).resolves.toEqual([]);
        const line = await firstLine(gift);

        await db.query(
          "ALTER TABLE public.posted_gift_entries ALTER COLUMN effective_at SET DEFAULT '2025-12-22 10:30+00'",
        );

        const voided = readRowId(
          await kit.correct(admin, gift, "imported_void", {}),
        );

        await flush();
        const imported = onLine(y, line);
        await expect(activity(gift)).resolves.toEqual([
          imported("2025-12-21", "gift", 2500, -2500, `line:${line}`),
          imported(
            "2025-12-23",
            "gift_reversal",
            -2500,
            2500,
            `${voided}:${line}`,
            `successor:${voided}`,
          ),
        ]);
        await expect(work(gift)).resolves.toEqual([]);
      }));

    it("keeps pre-start gifts out of the figure pending an opening decision and protects the work on rollback", () =>
      inTx(db, async () => {
        const { post } = await setup();

        await start("clock_timestamp() + interval '1 hour'");
        const { gift } = await post();

        await expect(work(gift)).resolves.toEqual([
          { reason: "needs_opening", last_error_code: null },
        ]);
        await expect(kinds(gift)).resolves.toEqual([]);
        await db.query("SAVEPOINT pending");
        await expect(
          db.query(inside(`rollback_${migration}`)),
        ).rejects.toMatchObject({ code: "23514" });
        await db.query("ROLLBACK TO SAVEPOINT pending");
      }));

    it("holds a gift paid on the start day when it was posted just before the start instant", () =>
      inTx(db, async () => {
        const { A, admin, y } = await setup();

        const { rows: nowRows } = await db.query<{
          zone: string;
          seconds: number;
        }>(
          `SELECT CASE WHEN extract(hour FROM clock_timestamp() AT TIME ZONE 'UTC') = 23 THEN 'Pacific/Honolulu' ELSE 'UTC' END AS zone,
                floor(extract(epoch FROM clock_timestamp()))::int AS seconds`,
        );

        const { zone, seconds } = readRequiredRow(nowRows[0]);
        await start("clock_timestamp() + interval '1 minute'", zone);
        const timed = postingKit(db, () => seconds);

        const staged = await timed.stage(A, admin, {
          lines: [{ amount: 10_000, fund: A.fund }],
        });

        const gift = (await timed.approve(staged)).posted_gift_id;
        await flush();

        const { rows: checkRows } = await db.query<{
          same_day: boolean;
          before_start: boolean;
        }>(
          `SELECT (s.paid_at AT TIME ZONE b.cutover_zone)::date = (b.started_at AT TIME ZONE b.cutover_zone)::date AS same_day,
                g.posted_at < b.started_at AS before_start
           FROM public.posted_gifts g
           JOIN public.staged_gifts s ON s.tenant_id=g.tenant_id AND s.id=g.staged_gift_id
           CROSS JOIN LATERAL private.field_accounts_started_at(g.tenant_id, g.legal_entity_id, g.currency) b
          WHERE g.id=$1`,
          [gift],
        );

        expect(checkRows).toEqual([{ same_day: true, before_start: true }]);
        await expect(work(gift)).resolves.toEqual([
          { reason: "needs_opening", last_error_code: null },
        ]);
        await expect(kinds(gift)).resolves.toEqual([]);
        await expect(figures(A.tenant)).resolves.toContainEqual({
          support_assignment_id: y,
          cents: "0",
          pending: 1,
        });
      }));
  },
);

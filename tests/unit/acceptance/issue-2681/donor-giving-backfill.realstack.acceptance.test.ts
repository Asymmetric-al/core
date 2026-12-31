import { downOf, upOf } from "../shared/migration-sql";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  databaseRunner,
  main,
} from "../../../../scripts/db/backfill-donor-giving.mjs";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  feeFund,
  guardIntake,
  inTx,
  role,
  seedTwoTenants,
  staff,
  reapplyGiftDateAtPayment,
  rememberFunctions,
  unwindGiftDateAtPayment,
  requiredFixture as must,
} from "./wp8a-rest1-harness";
import type { Fixture, Side } from "./wp8a-rest1-harness";
import { removeRest2aTenants } from "./wp8a-rest2a-harness";

import { postingKit } from "./donor-giving-posting-harness";
import { readPostedLines, readRow, readText } from "./postgres-result";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";

const SCRIPT = "scripts/db/backfill-donor-giving.mjs";

const MIGRATION =
  "supabase/migrations/20270196010000_al2681_donor_giving_backfill.sql";

const ZERO_ROWS =
  "supabase/migrations/20270197010000_al2681_donor_giving_zero_rows.sql";

const NET_POSTING =
  "supabase/migrations/20270181010000_al2681_net_initial_receipt_posting.sql";

const RETURNED_GIFT =
  "supabase/migrations/20270202010000_al2681_returned_gift_closing_state.sql";

const RETURNED_GIFT_ROLLBACK =
  "supabase/migrations/rollback_20270202010000_al2681_returned_gift_closing_state.sql";

const RETURNED_GIFT_FOLLOW_UP =
  "supabase/migrations/20270210010000_al2681_returned_gift_closing_follow_up.sql";

const RETURNED_GIFT_FOLLOW_UP_ROLLBACK =
  "supabase/migrations/rollback_20270210010000_al2681_returned_gift_closing_follow_up.sql";

const FINISHERS = [
  "staged_gifts_finish_disputes",
  "staged_gifts_finish_preposted_refunds",
];

const CHECK = "private.check_donor_giving_coverage(uuid)";
const TYPE = "private.donor_giving_change";

const PARTS =
  "private.donor_giving_gift_parts(uuid,uuid[],uuid[],uuid[],uuid[],uuid[])";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const REQUEST_ROLES = [
  "anon",
  "authenticated",
  "service_role",
  "tenant_guard",
] as const;

const FIGURES = `donor_id::text, currency, designated_cents::text, fee_cover_cents::text, gift_count::text,
  named_designated_cents::text, named_fee_cover_cents::text, named_gift_count::text,
  last_gift_date::text, last_gift_id::text, last_designated_cents::text, last_fee_cover_cents::text,
  named_last_gift_date::text, named_last_gift_id::text, named_last_designated_cents::text,
  named_last_fee_cover_cents::text, ready`;

type Books = { entity: string; currency: string; fund: string; fee: string };

type Line = { amount: number; fee?: boolean };

type Gift = { id: string; lines: string[] };

type Coverage = {
  complete: boolean;
  expected_keys: number;
  stored_keys: number;
  missing_keys: number;
  extra_keys: number;
  unready_keys: number;
  mismatched_keys: number;
};

type Org = { side: Side; books: Books; donors: string[] };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 donor giving backfill: resumable owner job and its owner-only coverage check",
  { timeout: 300_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    let clock = 0;

    async function committed<T>(fn: () => Promise<T>) {
      await db.query("BEGIN");

      try {
        const result = await fn();
        await db.query("COMMIT");

        return result;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    async function usd(side: Side): Promise<Books> {
      return {
        entity: side.entity,
        currency: "usd",
        fund: side.fund,
        fee: await feeFund(db, side),
      };
    }

    async function donor(side: Side, id: string = randomUUID()) {
      await role(db, null);
      const party = randomUUID();
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Backfill fixture')",
        [party, side.tenant],
      );
      await db.query(
        "INSERT INTO public.donors (id, tenant_id, party_id, name) VALUES ($1, $2, $3, 'Backfill fixture')",
        [id, side.tenant, party],
      );

      return id;
    }

    async function post(
      side: Side,
      books: Books,
      donorId: string,
      date: string,
      list: Line[],
      options: {
        anonymous?: boolean;
        imported?: boolean;
        id?: string;
        donation?: string;
        q?: Client;
      } = {},
    ): Promise<Gift> {
      const q = options.q ?? db;
      await role(q, null);
      const id = options.id ?? randomUUID();
      const amount = list.reduce((sum, l) => sum + l.amount, 0);

      const fee = list
        .filter((l) => l.fee)
        .reduce((sum, l) => sum + l.amount, 0);

      await q.query(
        `INSERT INTO public.posted_gifts(id,tenant_id,donation_id,source_occurrence_key,posting_kind,donor_id,
           legal_entity_id,amount,fee_cover_amount_cents,currency,gift_date,is_anonymous,recorded_outside_asym,
           import_batch_id,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
         VALUES($1,$2,$3,$1::uuid::text,$4,$5,$6,$7,$8,$9,$10::date,$11,$12,$13,$14,$14,$15)`,
        [
          id,
          side.tenant,
          options.donation ?? null,
          options.imported ? "import" : "manual",
          donorId,
          books.entity,
          amount,
          fee,
          books.currency,
          date,
          options.anonymous ?? false,
          options.imported ?? false,
          options.imported ? randomUUID() : null,
          options.imported ? "recorded_outside_asym" : "issuer_tax_id_missing",
          options.imported ? "import" : "human",
        ],
      );

      const { rows } = await q.query(
        `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,
           fund_id,amount,is_fee_cover)
         SELECT $1,$2,$3,$4,a.n,a.fund,a.amount,a.fee
           FROM jsonb_to_recordset($5::jsonb) AS a(n integer,fund uuid,amount bigint,fee boolean)
         RETURNING id,line_number`,
        [
          side.tenant,
          id,
          books.entity,
          books.currency,
          JSON.stringify(
            list.map((l, i) => ({
              n: i + 1,
              fund: l.fee ? books.fee : books.fund,
              amount: l.amount,
              fee: l.fee ?? false,
            })),
          ),
        ],
      );

      await q.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
      await q.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);

      return {
        id,
        lines: readPostedLines(rows)
          .sort((a, b) => a.line_number - b.line_number)
          .map((r) => r.id),
      };
    }

    async function entry(
      side: Side,
      books: Books,
      gift: string,
      line: string | null | undefined,
      cents: number,
    ) {
      await role(db, null);

      if (line === null) {
        await allowOlderEntriesWithoutLine(db);
      }

      clock += 1;
      await db.query(
        `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
           currency,entry_kind,amount_delta_cents,source_key,created_at,effective_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,gen_random_uuid()::text,
           now()+make_interval(secs=>$8),now()+make_interval(secs=>$8))`,
        [
          side.tenant,
          gift,
          line,
          books.entity,
          books.currency,
          cents < 0 ? "refund_reversal" : "refund_reinstatement",
          cents,
          clock,
        ],
      );
    }

    async function coverage(tenant: string): Promise<Coverage> {
      await role(db, null);

      const { rows } = await db.query<Coverage>(
        `SELECT complete, expected_keys::int, stored_keys::int, missing_keys::int, extra_keys::int,
                unready_keys::int, mismatched_keys::int
           FROM private.check_donor_giving_coverage($1)`,
        [tenant],
      );

      expect(rows).toHaveLength(1);

      return must(rows[0]);
    }

    const gaps = (c: Coverage) => ({
      missing: c.missing_keys,
      extra: c.extra_keys,
      unready: c.unready_keys,
      mismatched: c.mismatched_keys,
    });

    async function figures(tenant: string) {
      await role(db, null);

      return (
        await db.query<{ donor_id: string }>(
          `SELECT ${FIGURES} FROM private.donor_giving WHERE tenant_id = $1 ORDER BY donor_id, currency`,
          [tenant],
        )
      ).rows;
    }

    async function rebuildAll(tenant: string) {
      await role(db, null);
      let after: string | null = null;

      do {
        after = must(
          (
            await db.query<{ last: string | null }>(
              "SELECT private.rebuild_donor_giving($1, $2, 2)::text AS last",
              [tenant, after],
            )
          ).rows[0],
        ).last;
      } while (after !== null);
    }

    async function backfill(
      argv: string[],
      stopAfter?: number,
      hooks: {
        before?: (call: number) => Promise<void>;
        after?: (call: number) => Promise<void>;
        sleep?: () => Promise<void>;
      } = {},
    ) {
      const signals = new EventTarget();
      const lines: string[] = [];
      const real = databaseRunner(ADMIN_URL, process.env);
      let batches = 0;

      const status = await main(
        argv,
        { NODE_ENV: "test" },
        {
          run: async (sql: string) => {
            const rebuilds = sql.includes("rebuild_donor_giving(");

            if (rebuilds) {
              batches += 1;
              await hooks.before?.(batches);
            }

            const out = await real(sql);

            if (rebuilds) {
              if (batches === stopAfter) {
                signals.dispatchEvent(new Event("SIGINT"));
              }

              await hooks.after?.(batches);
            }

            return out;
          },
          log: (l: string) => lines.push(l),
          error: (l: string) => lines.push(l),
          sleep: hooks.sleep ?? (async () => undefined),
          signals: {
            on: signals.addEventListener.bind(signals),
            off: signals.removeEventListener.bind(signals),
          },
        },
      );

      return {
        status,
        lines,
        batches,
        cursor:
          /--after-donor ([0-9a-f-]{36})/.exec(lines.at(-1) ?? "")?.[1] ?? null,
      };
    }

    function cli(tenant: string) {
      return spawnSync(
        process.execPath,
        [SCRIPT, "--tenant-id", tenant, "--batch-size", "2"],
        {
          encoding: "utf-8",
          timeout: 240_000,
          env: {
            ...process.env,
            BACKFILL_DATABASE_URL: ADMIN_URL,
            BACKFILL_SUPABASE_PROJECT_REF: "",
          },
        },
      );
    }

    async function organization(side: Side): Promise<Org> {
      const books = await usd(side);
      const donors = Array.from({ length: 6 }, () => randomUUID()).sort();

      for (const [i, id] of donors.entries()) {
        await donor(side, id);

        if (i % 2 === 0) {
          await post(side, books, id, `2026-03-0${i + 1}`, [
            { amount: 2500 + i },
            { amount: 75, fee: true },
          ]);
        }
      }

      return { side, books, donors };
    }

    async function committedWorld() {
      return await committed(async () => {
        const fx = await seedTwoTenants(db);
        const A = await organization(fx.A);
        const B = await organization(fx.B);

        const predating = await db.query(
          "DELETE FROM private.donor_giving WHERE tenant_id = ANY($1::uuid[]) AND ready AND gift_count = 0",
          [[fx.A.tenant, fx.B.tenant]],
        );

        expect(predating.rowCount).toBe(6);

        return { fx, A, B };
      });
    }

    async function lateDonor(side: Side, id: string = randomUUID()) {
      return await committed(() => donor(side, id));
    }

    const behind = () => `00000000-${randomUUID().slice(9)}`;

    async function previousRelease() {
      await role(db, null);

      return must(
        (
          await db.query<{
            finishers: number;
            bodies: string | null;
            schema_acl: string | null;
            policies: string | null;
          }>(
            `SELECT (SELECT count(*)::int FROM pg_trigger
                    WHERE tgrelid = 'public.staged_gifts'::regclass AND tgname = ANY($1)) AS finishers,
                  (SELECT string_agg(pg_get_functiondef(p.oid) || COALESCE(p.proacl::text, ''), E'\n' ORDER BY p.proname)
                     FROM pg_proc AS p
                    WHERE p.pronamespace = 'tenant_guard'::regnamespace
                      AND p.proname IN ('auto_post_staged_gift', 'approve_and_post_staged_gift')) AS bodies,
                  (SELECT nspacl::text FROM pg_namespace WHERE nspname = 'tenant_guard') AS schema_acl,
                  (SELECT string_agg(
                            schemaname || '.' || tablename || '.' || policyname || '|' || permissive || '|' ||
                              array_to_string(roles, ',') || '|' || cmd || '|' ||
                              COALESCE(qual, '') || '|' || COALESCE(with_check, ''),
                            E'\n' ORDER BY schemaname, tablename, policyname
                          )
                     FROM pg_policies) AS policies`,
            [FINISHERS],
          )
        ).rows[0],
      );
    }

    async function cleanup(fx: Fixture | undefined) {
      if (!fx) {
        return;
      }

      await role(db, null);
      await removeRest2aTenants(db, fx);
    }

    it("runs twice with exit 0 and complete coverage in both organizations, the other organization untouched by each run, covers a donor created after a run with no second run, and the second pass changes nothing (D-18, AL-2681: the world's rows at zero are removed to model donors created before donor creation wrote them)", async () => {
      let w: Awaited<ReturnType<typeof committedWorld>> | undefined;

      try {
        w = await committedWorld();

        for (const org of [w.A, w.B]) {
          const before = await coverage(org.side.tenant);
          expect(before.complete).toBe(false);
          expect(before.missing_keys).toBe(3);
        }

        const first: Record<string, unknown[]> = {};
        const untouched = await figures(w.B.side.tenant);

        const runBackfill = async (org: Org) => {
          const run = cli(org.side.tenant);
          expect(run.status, run.stdout + run.stderr).toBe(0);
          expect(run.stdout).toContain(
            `organization ${org.side.tenant}: complete=true expected=6 stored=6 missing=0 extra=0 unready=0 mismatched=0`,
          );
          expect(run.stdout.trim().split("\n").at(-1)).toBe(
            "coverage: complete",
          );
          await expect(coverage(org.side.tenant)).resolves.toMatchObject({
            complete: true,
            expected_keys: 6,
            stored_keys: 6,
          });
        };

        await runBackfill(w.A);
        await expect(figures(w.B.side.tenant)).resolves.toEqual(untouched);
        await expect(coverage(w.B.side.tenant)).resolves.toMatchObject({
          complete: false,
          missing_keys: 3,
        });
        await runBackfill(w.B);

        for (const org of [w.A, w.B]) {
          await lateDonor(org.side);
          await expect(coverage(org.side.tenant)).resolves.toMatchObject({
            complete: true,
            expected_keys: 7,
            stored_keys: 7,
          });
          first[org.side.tenant] = await figures(org.side.tenant);
        }

        for (const org of [w.A, w.B]) {
          const again = cli(org.side.tenant);
          expect(again.status, again.stdout + again.stderr).toBe(0);
          await expect(figures(w.B.side.tenant)).resolves.toEqual(
            first[w.B.side.tenant],
          );
          await expect(coverage(org.side.tenant)).resolves.toMatchObject({
            complete: true,
          });
          await expect(figures(org.side.tenant)).resolves.toEqual(
            first[org.side.tenant],
          );
        }
      } finally {
        await cleanup(w?.fx);
      }
    });

    it("stops after the first batch with the cursor printed and the organization incomplete, covers a donor created after the stop with no further run, then finishes from that cursor (D-18, AL-2681: the world's rows at zero are removed to model donors created before donor creation wrote them)", async () => {
      let w: Awaited<ReturnType<typeof committedWorld>> | undefined;

      try {
        w = await committedWorld();

        for (const org of [w.A, w.B]) {
          const t = org.side.tenant;

          const stopped = await backfill(
            ["--tenant-id", t, "--batch-size", "2"],
            1,
          );

          expect(stopped.status).toBe(1);
          expect(stopped.batches).toBe(1);
          expect(stopped.cursor).toBe(org.donors[1]);
          expect(stopped.lines.at(-1)).toBe(
            `stopped: organization ${t}; resume with --tenant-id ${t} --after-donor ${org.donors[1]}, or run again.`,
          );
          expect(stopped.lines.some((l) => l.includes("complete="))).toBe(
            false,
          );
          expect(gaps(await coverage(t))).toEqual({
            missing: 2,
            extra: 0,
            unready: 0,
            mismatched: 0,
          });
        }

        for (const org of [w.A, w.B]) {
          const t = org.side.tenant;
          const late = await lateDonor(org.side, behind());
          const secondDonor = must(org.donors[1]);
          expect(late).toSatisfy(
            (id: string) => id < secondDonor,
            `late donor must sort before ${secondDonor}`,
          );
          expect(gaps(await coverage(t))).toEqual({
            missing: 2,
            extra: 0,
            unready: 0,
            mismatched: 0,
          });

          const resumed = await backfill([
            "--tenant-id",
            t,
            "--after-donor",
            secondDonor,
            "--batch-size",
            "2",
          ]);

          expect(resumed.status, resumed.lines.join("\n")).toBe(0);
          expect(resumed.batches).toBe(3);
          await expect(coverage(t)).resolves.toMatchObject({
            complete: true,
            expected_keys: 7,
            stored_keys: 7,
          });
        }
      } finally {
        await cleanup(w?.fx);
      }
    });

    it("covers a zero-gift donor created behind the watermark at its creation and fills a gifted one on first touch, so the run that finishes is complete with no second run, and a currency added later stays missing until a rebuild fills it (D-18, AL-2681: donor creation now writes the zero-gift donor's row; a new currency still needs the job again)", async () => {
      let w: Awaited<ReturnType<typeof committedWorld>> | undefined;

      try {
        w = await committedWorld();
        const A = w.A;
        const t = A.side.tenant;

        const stopped = await backfill(
          ["--tenant-id", t, "--batch-size", "2"],
          1,
        );

        expect(stopped.cursor).toBe(A.donors[1]);

        const gifted = behind();
        const empty = behind();

        await committed(async () => {
          await donor(A.side, gifted);
          await donor(A.side, empty);
          await post(A.side, A.books, gifted, "2026-04-01", [
            { amount: 4100 },
            { amount: 60, fee: true },
          ]);
        });

        const cursor = must(stopped.cursor);
        expect(gifted < cursor && empty < cursor).toBe(true);

        const finished = await backfill([
          "--tenant-id",
          t,
          "--after-donor",
          cursor,
          "--batch-size",
          "2",
        ]);

        expect(finished.status, finished.lines.join("\n")).toBe(0);
        expect(finished.lines).toContain(
          `organization ${t}: complete=true expected=8 stored=8 missing=0 extra=0 unready=0 mismatched=0`,
        );
        expect(finished.lines.at(-1)).toBe("coverage: complete");
        expect(
          (
            await db.query(
              "SELECT donor_id::text, gift_count::text FROM private.donor_giving WHERE tenant_id = $1 AND donor_id = ANY($2::uuid[]) ORDER BY donor_id",
              [t, [gifted, empty]],
            )
          ).rows,
        ).toEqual(
          [
            { donor_id: gifted, gift_count: "1" },
            { donor_id: empty, gift_count: "0" },
          ].sort((x, y) => x.donor_id.localeCompare(y.donor_id)),
        );

        const other = await backfill(["--tenant-id", w.B.side.tenant]);
        expect(other.status).toBe(0);
        await expect(coverage(w.B.side.tenant)).resolves.toMatchObject({
          complete: true,
          expected_keys: 6,
        });

        await inTx(db, async () => {
          await role(db, null);
          await db.query(
            "ALTER TABLE public.legal_entities DROP CONSTRAINT IF EXISTS legal_entities_currency_check",
          );
          await db.query(
            `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
             VALUES ($1, $2, 'Canadian entity', 'US', 'cad', 'Canadian Legal Inc.')`,
            [randomUUID(), t],
          );

          await expect(coverage(t)).resolves.toMatchObject({
            complete: false,
            expected_keys: 16,
            missing_keys: 8,
          });
          await expect(coverage(must(w).B.side.tenant)).resolves.toMatchObject({
            complete: true,
          });

          await rebuildAll(t);
          await expect(coverage(t)).resolves.toMatchObject({
            complete: true,
            expected_keys: 16,
            stored_keys: 16,
          });
        });
      } finally {
        await cleanup(w?.fx);
      }
    });

    async function calibrationLedger() {
      const fx = await seedTwoTenants(db);
      const A = await usd(fx.A);
      const B = await usd(fx.B);
      const [low, high] = [randomUUID(), randomUUID()].sort();

      const split = await donor(fx.A);
      await post(fx.A, A, split, "2026-07-01", [{ amount: 1200 }], { id: low });

      const tied = await post(
        fx.A,
        A,
        split,
        "2026-07-01",
        [{ amount: 1000 }, { amount: 700 }, { amount: 90, fee: true }],
        { id: high },
      );

      await post(fx.A, A, split, "2026-05-01", [{ amount: 400 }], {
        anonymous: true,
      });

      const historic = await donor(fx.A);

      const old = await post(
        fx.A,
        A,
        historic,
        "2026-01-10",
        [{ amount: 8000 }, { amount: 2000 }, { amount: 300, fee: true }],
        { imported: true },
      );

      await entry(fx.A, A, old.id, null, -1500);

      const linked = await donor(fx.A);

      const { donationId: donation } = await guardIntake(db, fx.A, {
        amount: 2600,
      });

      await role(db, null);
      await post(fx.A, A, linked, "2026-06-01", [{ amount: 2600 }], {
        donation,
      });

      const zero = await donor(fx.A);

      const other = await donor(fx.B);
      await post(fx.B, B, other, "2026-05-20", [
        { amount: 4000 },
        { amount: 150, fee: true },
      ]);
      const otherZero = await donor(fx.B);

      await rebuildAll(fx.A.tenant);
      await rebuildAll(fx.B.tenant);

      return {
        fx,
        A,
        split,
        low,
        high,
        tied,
        historic,
        old,
        linked,
        zero,
        otherZero,
      };
    }

    it("keeps the previous release's approve path working while the job runs: a refund before posting, an automatic posting and corrections between its batches leave it no error, exit 0 and both organizations complete, and the current posting bodies are restored after it (the returned-gift follow-up 20270210010000 patches resolve_gift_hold, so it is unwound before the returned-gift Down and re-applied last)", async () => {
      const kit = postingKit(db);
      const current = await previousRelease();

      expect(current.finishers).toBe(0);

      const { w, s, auto } = await committed(async () => {
        const fixture = await kit.world();
        const A = await organization(fixture.A);
        await organization(fixture.B);
        const manualStage = await kit.stage(fixture.A, fixture.admin);
        await kit.event(manualStage, "refund", "succeeded", 3000);

        const autoStage = await kit.stage(fixture.A, fixture.admin, {
          giver: manualStage.giver,
        });

        const unfilled = await db.query(
          "DELETE FROM private.donor_giving WHERE tenant_id = $1 AND donor_id = ANY($2::uuid[])",
          [fixture.A.tenant, A.donors],
        );

        expect(unfilled.rowCount).toBe(6);

        return { w: fixture, s: manualStage, auto: autoStage };
      });

      const restoreFunctions = await rememberFunctions(db);
      let giftDateDowned = false;
      let followUpDowned = false;
      let returnedDowned = false;
      let downed = false;

      try {
        await committed(() => unwindGiftDateAtPayment(db));
        giftDateDowned = true;
        await committed(() => db.query(upOf(RETURNED_GIFT_FOLLOW_UP_ROLLBACK)));
        followUpDowned = true;
        await committed(() => db.query(upOf(RETURNED_GIFT_ROLLBACK)));
        returnedDowned = true;
        await committed(() => db.query(downOf(NET_POSTING)));
        downed = true;

        expect(
          (await previousRelease()).finishers,
          "the previous release's finishing triggers are back on staged gifts",
        ).toBe(2);

        let gift = "";

        const run = await backfill(
          ["--tenant-id", w.A.tenant, "--batch-size", "2"],
          undefined,
          {
            after: async (call) => {
              if (call === 1) {
                gift = await committed(
                  async () => (await kit.approve(s)).posted_gift_id,
                );
              } else if (call === 2) {
                await committed(() => kit.autoPost(auto));
              } else if (call === 3) {
                await committed(async () => {
                  await kit.directCorrections(w.admin);
                  await kit.correct(w.admin, gift, "amount_correction", {
                    amountCents: 5000,
                  });
                  await kit.correct(w.admin, gift, "anonymity_correction", {
                    anonymous: true,
                  });
                });
              }
            },
          },
        );

        expect(run.status, run.lines.join("\n")).toBe(0);
        expect(run.batches).toBeGreaterThan(3);
        expect(
          run.lines.filter((l) => /error|SQLSTATE|stopped/i.test(l)),
        ).toEqual([]);
        expect(run.lines).toContain("coverage: complete");
        expect(gaps(await coverage(w.A.tenant))).toEqual({
          missing: 0,
          extra: 0,
          unready: 0,
          mismatched: 0,
        });
        await expect(coverage(w.B.tenant)).resolves.toMatchObject({
          complete: true,
        });
        expect(
          (await figures(w.A.tenant)).find((r) => r.donor_id === s.giver.id),
        ).toMatchObject({
          gift_count: "2",
          named_gift_count: "1",
          ready: true,
        });
      } finally {
        if (downed) {
          await committed(() => db.query(upOf(NET_POSTING)));
        }

        if (returnedDowned) {
          await committed(() => db.query(upOf(RETURNED_GIFT)));
        }

        if (followUpDowned) {
          await committed(() => db.query(upOf(RETURNED_GIFT_FOLLOW_UP)));
        }

        if (giftDateDowned) {
          await committed(() => reapplyGiftDateAtPayment(db));
        }

        await committed(restoreFunctions);

        await cleanup(w);
      }

      await expect(previousRelease()).resolves.toEqual(current);
    });

    it("runs beside posting, refund and correction on donors it has rebuilt and donors it has not: an open posting holds a batch's row until the batch meets 55P03, the retry after that posting commits succeeds, every write is counted once, the other organization is untouched and nothing deadlocks", async () => {
      const kit = postingKit(db);
      const w = await committedWorld();
      const holder = new Client({ connectionString: ADMIN_URL });
      await holder.connect();

      try {
        const { fx, A } = w;

        const { first, ahead, aheadGift, admin } = await committed(async () => {
          const firstDonor = await donor(fx.A, behind());
          const aheadDonor = must(A.donors.at(-1));

          const futureGift = await post(
            fx.A,
            A.books,
            aheadDonor,
            "2026-05-01",
            [{ amount: 4000 }],
          );

          return {
            first: firstDonor,
            ahead: aheadDonor,
            aheadGift: futureGift,
            admin: await staff(db, fx.A, "admin"),
          };
        });

        const otherBefore = {
          coverage: await coverage(fx.B.tenant),
          figures: await figures(fx.B.tenant),
        };

        let held: Gift | undefined;
        let released = false;

        const run = await backfill(
          [
            "--tenant-id",
            fx.A.tenant,
            "--batch-size",
            "2",
            "--lock-timeout",
            "300",
          ],
          undefined,
          {
            before: async (call) => {
              if (call === 1) {
                await holder.query("BEGIN");
                held = await post(
                  fx.A,
                  A.books,
                  first,
                  "2026-05-02",
                  [{ amount: 1000 }],
                  { q: holder },
                );
              }
            },
            sleep: async () => {
              if (!released) {
                released = true;
                await holder.query("COMMIT");
              }
            },
            after: async (call) => {
              if (call === 2) {
                await committed(async () => {
                  await post(fx.A, A.books, first, "2026-05-03", [
                    { amount: 700 },
                  ]);
                  await entry(
                    fx.A,
                    A.books,
                    aheadGift.id,
                    aheadGift.lines[0],
                    -1500,
                  );
                  await kit.directCorrections(admin);
                  await kit.correct(admin, must(held).id, "amount_correction", {
                    amountCents: 600,
                  });
                  await kit.correct(
                    admin,
                    aheadGift.id,
                    "anonymity_correction",
                    { anonymous: true },
                  );
                });
              }
            },
          },
        );

        expect(run.status, run.lines.join("\n")).toBe(0);
        expect(
          released,
          "the open posting was released by the retry wait",
        ).toBe(true);
        expect(run.lines).toContain(
          `organization ${fx.A.tenant}: batch after the start met SQLSTATE 55P03; retry 1 of 5.`,
        );
        expect(run.lines.filter((l) => /40P01|40001|error/.test(l))).toEqual(
          [],
        );
        expect(run.lines).toContain("coverage: complete");
        expect(gaps(await coverage(fx.A.tenant))).toEqual({
          missing: 0,
          extra: 0,
          unready: 0,
          mismatched: 0,
        });

        const rows = await figures(fx.A.tenant);

        expect(
          rows.find((r) => r.donor_id === first),
          "the held posting, corrected to 600, and the later 700 are each counted once",
        ).toMatchObject({
          designated_cents: "1300",
          gift_count: "2",
          named_gift_count: "2",
          ready: true,
        });
        expect(
          rows.find((r) => r.donor_id === ahead),
          "the refund of 1500 from 4000 and the anonymity correction both land on a donor the job had not reached",
        ).toMatchObject({
          designated_cents: "2500",
          gift_count: "1",
          named_gift_count: "0",
          ready: true,
        });
        await expect(coverage(fx.B.tenant)).resolves.toEqual(
          otherBefore.coverage,
        );
        await expect(figures(fx.B.tenant)).resolves.toEqual(
          otherBefore.figures,
        );
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();

        try {
          await rebuildAll(w.fx.B.tenant);

          const kept = await coverage(w.fx.B.tenant);

          expect(
            [kept.complete, gaps(kept)],
            "organization B keeps its posted gifts, so it outlives this case; it is rebuilt by the product's own function so a later --all-tenants --verify-only on this database finds nothing missing",
          ).toEqual([
            true,
            { missing: 0, extra: 0, unready: 0, mismatched: 0 },
          ]);
        } finally {
          await cleanup(w.fx);
        }
      }
    });

    it("calibrates the check: a cent off, a swapped tied winner, a dropped history exclusion, a fee repeated per split, a dropped named filter and a linked header counted twice each fail it, and so do one missing, one extra and one unready key", () =>
      inTx(db, async () => {
        const c = await calibrationLedger();
        const a = c.fx.A.tenant;
        const b = c.fx.B.tenant;

        await expect(coverage(a)).resolves.toMatchObject({
          complete: true,
          expected_keys: 4,
          stored_keys: 4,
        });
        await expect(coverage(b)).resolves.toMatchObject({
          complete: true,
          expected_keys: 2,
        });
        expect(c.tied.lines).toHaveLength(3);

        const where = (d: string) =>
          `WHERE tenant_id = '${a}' AND donor_id = '${d}' AND currency = 'usd'`;

        const mutations: [string, string][] = [
          [
            "a cent off",
            `UPDATE private.donor_giving SET designated_cents = designated_cents + 1 ${where(c.split)}`,
          ],
          [
            "a swapped tied winner",
            `UPDATE private.donor_giving SET last_gift_id = '${c.low}', last_designated_cents = 1200,
               last_fee_cover_cents = 0, named_last_gift_id = '${c.low}', named_last_designated_cents = 1200,
               named_last_fee_cover_cents = 0 ${where(c.split)}`,
          ],
          [
            "a fee repeated per split",
            `UPDATE private.donor_giving SET fee_cover_cents = fee_cover_cents + 2 * 90,
               named_fee_cover_cents = named_fee_cover_cents + 2 * 90, last_fee_cover_cents = 3 * 90,
               named_last_fee_cover_cents = 3 * 90 ${where(c.split)}`,
          ],
          [
            "a dropped named filter",
            `UPDATE private.donor_giving SET named_designated_cents = designated_cents,
               named_fee_cover_cents = fee_cover_cents, named_gift_count = gift_count ${where(c.split)}`,
          ],
          [
            "a linked header counted twice",
            `UPDATE private.donor_giving SET designated_cents = designated_cents + 2600, gift_count = gift_count + 1,
               named_designated_cents = named_designated_cents + 2600, named_gift_count = named_gift_count + 1
               ${where(c.linked)}`,
          ],
        ];

        for (const [label, sql] of mutations) {
          await db.query("SAVEPOINT calibrate");
          await db.query(sql);
          expect(gaps(await coverage(a)), label).toEqual({
            missing: 0,
            extra: 0,
            unready: 0,
            mismatched: 1,
          });
          expect((await coverage(a)).complete, label).toBe(false);
          expect((await coverage(b)).complete, label).toBe(true);
          await db.query("ROLLBACK TO SAVEPOINT calibrate");
        }

        const shipped = readText(
          readRow(
            (
              await db.query(
                "SELECT pg_get_functiondef($1::regprocedure) AS def",
                [PARTS],
              )
            ).rows[0],
          ).def,
        );

        const blind = shipped.replace(
          "private.historic_designated_balances(g.tenant_id, g.id, p_excluded_entries)",
          "private.historic_designated_balances(g.tenant_id, g.id, '{}'::uuid[])",
        );

        expect(blind).not.toBe(shipped);

        const probe = () => entry(c.fx.A, c.A, c.old.id, c.old.lines[0], -100);

        await db.query("SAVEPOINT calibrate");
        await db.query(blind);
        await probe();
        expect(gaps(await coverage(a)), "a dropped history exclusion").toEqual({
          missing: 0,
          extra: 0,
          unready: 0,
          mismatched: 1,
        });
        expect((await coverage(b)).complete).toBe(true);
        await db.query("ROLLBACK TO SAVEPOINT calibrate");

        await db.query("SAVEPOINT calibrate");
        await probe();
        expect((await coverage(a)).complete, "the shipped exclusion").toBe(
          true,
        );
        await db.query("ROLLBACK TO SAVEPOINT calibrate");

        const keys: [string, string, Record<string, number>][] = [
          [
            "one missing key",
            `DELETE FROM private.donor_giving ${where(c.zero)}`,
            { missing: 1, extra: 0, unready: 0, mismatched: 0 },
          ],
          [
            "one extra key",
            `INSERT INTO private.donor_giving (tenant_id, donor_id, currency, ready) VALUES ('${a}', '${c.zero}', 'eur', true)`,
            { missing: 0, extra: 1, unready: 0, mismatched: 0 },
          ],
          [
            "one unready key",
            `UPDATE private.donor_giving SET ready = false ${where(c.zero)}`,
            { missing: 0, extra: 0, unready: 1, mismatched: 0 },
          ],
        ];

        for (const [label, sql, expected] of keys) {
          await db.query("SAVEPOINT calibrate");
          await db.query(sql);
          const found = await coverage(a);
          expect(gaps(found), label).toEqual(expected);
          expect(found.complete, label).toBe(false);
          expect((await coverage(b)).complete, label).toBe(true);
          await db.query("ROLLBACK TO SAVEPOINT calibrate");
        }

        await expect(coverage(a)).resolves.toMatchObject({ complete: true });
      }));

    it("keeps the check owner-only with its marks, refuses a missing or unknown organization, and never counts another organization's rows", () =>
      inTx(db, async () => {
        const c = await calibrationLedger();
        const a = c.fx.A.tenant;
        const b = c.fx.B.tenant;

        await role(db, null);

        const marks = await db.query(
          `SELECT pg_get_userbyid(p.proowner) AS owner, p.provolatile, p.proparallel, p.prosecdef,
                  p.proconfig, p.proacl::text AS acl, l.lanname
             FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
            WHERE p.oid = $1::regprocedure`,
          [CHECK],
        );

        expect(marks.rows).toEqual([
          {
            owner: "postgres",
            provolatile: "s",
            proparallel: "u",
            prosecdef: false,
            proconfig: ['search_path=""'],
            acl: "{postgres=X/postgres}",
            lanname: "plpgsql",
          },
        ]);

        for (const name of REQUEST_ROLES) {
          await role(db, name);

          const refused = await attempt(
            db,
            "SELECT * FROM private.check_donor_giving_coverage($1)",
            [a],
          );

          await role(db, null);
          expect(refused, name).toMatchObject({ ok: false, code: "42501" });
        }

        for (const tenant of [null, randomUUID()]) {
          const refused = await attempt(
            db,
            "SELECT * FROM private.check_donor_giving_coverage($1)",
            [tenant],
          );

          expect(refused, String(tenant)).toMatchObject({
            ok: false,
            code: "22023",
          });
        }

        const mine = await coverage(a);
        const theirs = await coverage(b);

        const removed = await db.query(
          "DELETE FROM private.donor_giving WHERE tenant_id = $1 AND donor_id <> $2",
          [b, c.otherZero],
        );

        const changed = await db.query(
          "UPDATE private.donor_giving SET designated_cents = designated_cents + 1 WHERE tenant_id = $1",
          [b],
        );

        expect([removed.rowCount, changed.rowCount]).toEqual([1, 1]);
        await expect(coverage(a)).resolves.toEqual(mine);

        const broken = {
          complete: false,
          expected_keys: theirs.expected_keys,
          stored_keys: 1,
          missing_keys: 1,
          extra_keys: 0,
          unready_keys: 0,
          mismatched_keys: 1,
        };

        expect(theirs.expected_keys).toBe(2);
        await expect(coverage(b)).resolves.toEqual(broken);

        await db.query(
          "DELETE FROM private.donor_giving WHERE tenant_id = $1 AND donor_id = $2",
          [a, c.zero],
        );
        await expect(coverage(b)).resolves.toEqual(broken);
      }));

    it("closes the row type to PUBLIC and the four request roles, and its Down restores the catalog and every effective type privilege (D-18, AL-2681: the zero-rows migration's Down runs first and its Up last, newest outermost)", () =>
      inTx(db, async () => {
        await role(db, null);

        const usage = async () =>
          (
            await db.query<{ role: string; usage: boolean }>(
              `SELECT r AS role, has_type_privilege(r, $1::regtype, 'USAGE') AS usage
                 FROM unnest($2::text[]) r ORDER BY r`,
              [TYPE, ["public", ...REQUEST_ROLES]],
            )
          ).rows;

        const closed = ["public", ...REQUEST_ROLES]
          .sort()
          .map((r) => ({ role: r, usage: false }));

        await expect(usage()).resolves.toEqual(closed);
        expect(
          (
            await db.query(
              "SELECT pg_get_userbyid(typowner) AS owner FROM pg_type WHERE oid = $1::regtype",
              [TYPE],
            )
          ).rows,
        ).toEqual([{ owner: "postgres" }]);

        const catalog = async () =>
          must(
            (
              await db.query<{ objects: string[] | null }>(
                `SELECT array_agg(x ORDER BY x) AS objects FROM (
                 SELECT 'proc ' || p.oid::regprocedure::text || ' ' || pg_get_userbyid(p.proowner) || ' '
                        || COALESCE(p.proacl::text, '') || ' ' || md5(pg_get_functiondef(p.oid))
                   FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) AND p.prokind = 'f'
                 UNION ALL
                 SELECT 'type ' || t.oid::regtype::text || ' ' || pg_get_userbyid(t.typowner)
                   FROM pg_type t WHERE t.typnamespace IN ('public'::regnamespace, 'private'::regnamespace)
               ) s(x)`,
              )
            ).rows[0],
          ).objects;

        const full = must(await catalog());
        await db.query(downOf(ZERO_ROWS));
        const live = must(await catalog());
        expect(live).toEqual(
          full.filter(
            (x) =>
              !x.startsWith("proc private.donor_giving_after_donors(") &&
              !x.startsWith("proc private.donor_giving_before_donor_delete("),
          ),
        );
        expect(full.length - live.length).toBe(2);
        expect(
          live.filter((x) =>
            x.startsWith(`proc ${CHECK.replace("(uuid)", "(")}`),
          ),
        ).toHaveLength(1);

        await db.query(downOf(MIGRATION));
        expect(
          (await db.query("SELECT to_regprocedure($1) AS f", [CHECK])).rows,
        ).toEqual([{ f: null }]);
        await expect(catalog()).resolves.toEqual(
          live.filter(
            (x) => !x.startsWith("proc private.check_donor_giving_coverage("),
          ),
        );
        await expect(usage()).resolves.toEqual(
          closed.map((r) => ({ ...r, usage: true })),
        );

        await db.query(upOf(MIGRATION));
        await expect(catalog()).resolves.toEqual(live);
        await expect(usage()).resolves.toEqual(closed);
        await db.query(upOf(ZERO_ROWS));
        await expect(catalog()).resolves.toEqual(full);
      }));

    it("ends a check that hangs past --check-timeout, names the option and exits 1, then verifies once unblocked", async () => {
      let w: Awaited<ReturnType<typeof committedWorld>> | undefined;
      const blocker = new Client({ connectionString: ADMIN_URL });

      try {
        w = await committedWorld();

        const rebuilt = await backfill([
          "--tenant-id",
          w.A.side.tenant,
          "--batch-size",
          "2",
        ]);

        expect(rebuilt.status, rebuilt.lines.join("\n")).toBe(0);

        await blocker.connect();
        await blocker.query("BEGIN");
        await blocker.query(
          "LOCK TABLE private.donor_giving IN ACCESS EXCLUSIVE MODE",
        );

        const started = Date.now();

        const timedOut = await backfill([
          "--tenant-id",
          w.A.side.tenant,
          "--verify-only",
          "--check-timeout",
          "1000",
        ]);

        const elapsedMs = Date.now() - started;

        await blocker.query("ROLLBACK");

        expect(timedOut.status, timedOut.lines.join("\n")).toBe(1);
        expect(timedOut.lines).toContain(
          `organization ${w.A.side.tenant}: not verified (the check ran past --check-timeout).`,
        );
        expect(timedOut.lines.at(-1)).toBe("coverage: NOT complete");
        expect(timedOut.lines).not.toContain("coverage: complete");
        expect(elapsedMs).toBeLessThan(30_000);

        const verified = await backfill([
          "--tenant-id",
          w.A.side.tenant,
          "--verify-only",
        ]);

        expect(verified.status, verified.lines.join("\n")).toBe(0);
        expect(verified.lines.at(-1)).toBe("coverage: complete");
      } finally {
        await blocker.query("ROLLBACK").catch(() => undefined);
        await blocker.end().catch(() => undefined);
        await cleanup(w?.fx);
      }
    });
  },
);

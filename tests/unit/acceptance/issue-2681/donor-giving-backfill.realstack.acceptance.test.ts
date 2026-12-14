import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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
  removeTwoTenants,
  role,
  seedTwoTenants,
} from "./wp8a-rest1-harness";
import type { Fixture, Side } from "./wp8a-rest1-harness";

const SCRIPT = "scripts/db/backfill-donor-giving.mjs";

const MIGRATION =
  "supabase/migrations/20270196010000_al2681_donor_giving_backfill.sql";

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

const read = (file: string) => readFileSync(file, "utf-8");

const upOf = (file: string) => {
  const sql = read(file);

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
};

const downOf = (file: string) => {
  const body = read(file)
    .match(
      /^-- Down begins\n(?:-- BEGIN;\n)?([\s\S]+?)\n(?:-- COMMIT;\n)?-- Down ends$/m,
    )?.[1]
    ?.replaceAll(/^-- ?/gm, "");

  if (!body) {
    throw new Error(`${file} has no Down block`);
  }

  return body;
};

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

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 donor giving backfill: resumable owner job and its owner-only coverage check",
  { timeout: 300_000 },
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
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
      } = {},
    ): Promise<Gift> {
      await role(db, null);
      const id = options.id ?? randomUUID();
      const amount = list.reduce((sum, l) => sum + l.amount, 0);

      const fee = list
        .filter((l) => l.fee)
        .reduce((sum, l) => sum + l.amount, 0);

      await db.query(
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

      const { rows } = await db.query(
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

      await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
      await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);

      return {
        id,
        lines: rows
          .sort((a, b) => a.line_number - b.line_number)
          .map((r) => r.id as string),
      };
    }

    async function entry(
      side: Side,
      books: Books,
      gift: string,
      line: string | null,
      cents: number,
    ) {
      await role(db, null);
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

      const { rows } = await db.query(
        `SELECT complete, expected_keys::int, stored_keys::int, missing_keys::int, extra_keys::int,
                unready_keys::int, mismatched_keys::int
           FROM private.check_donor_giving_coverage($1)`,
        [tenant],
      );

      expect(rows).toHaveLength(1);

      return rows[0] as Coverage;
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
        await db.query(
          `SELECT ${FIGURES} FROM private.donor_giving WHERE tenant_id = $1 ORDER BY donor_id, currency`,
          [tenant],
        )
      ).rows;
    }

    async function rebuildAll(tenant: string) {
      await role(db, null);
      let after: string | null = null;

      do {
        after = (
          await db.query(
            "SELECT private.rebuild_donor_giving($1, $2, 2)::text AS last",
            [tenant, after],
          )
        ).rows[0].last as string | null;
      } while (after !== null);
    }

    async function backfill(argv: string[], stopAfter?: number) {
      const signals = new EventEmitter();
      const lines: string[] = [];
      const real = databaseRunner(ADMIN_URL, process.env);
      let batches = 0;

      const status = await main(
        argv,
        {},
        {
          run: async (sql: string) => {
            const out = await real(sql);

            if (sql.includes("rebuild_donor_giving(")) {
              batches += 1;

              if (batches === stopAfter) {
                signals.emit("SIGINT");
              }
            }

            return out;
          },
          log: (l: string) => lines.push(l),
          error: (l: string) => lines.push(l),
          sleep: async () => undefined,
          signals,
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

        return {
          fx,
          A: await organization(fx.A),
          B: await organization(fx.B),
        };
      });
    }

    async function cleanup(fx: Fixture | undefined) {
      if (!fx) {
        return;
      }

      await role(db, null);
      await db.query(
        "DELETE FROM private.donor_giving WHERE tenant_id = ANY($1::uuid[])",
        [[fx.A.tenant, fx.B.tenant]],
      );
      await removeTwoTenants(db, fx);
    }

    it("runs twice with exit 0 and complete coverage in both organizations, and the second pass changes nothing", async () => {
      let w: Awaited<ReturnType<typeof committedWorld>> | undefined;

      try {
        w = await committedWorld();

        for (const org of [w.A, w.B]) {
          const before = await coverage(org.side.tenant);
          expect(before.complete).toBe(false);
          expect(before.missing_keys).toBe(3);
        }

        const first: Record<string, unknown[]> = {};

        for (const org of [w.A, w.B]) {
          const run = cli(org.side.tenant);
          expect(run.status, run.stdout + run.stderr).toBe(0);
          expect(run.stdout).toContain(
            `organization ${org.side.tenant}: complete=true expected=6 stored=6 missing=0 extra=0 unready=0 mismatched=0`,
          );
          expect(run.stdout.trim().split("\n").at(-1)).toBe(
            "coverage: complete",
          );
          expect(await coverage(org.side.tenant)).toMatchObject({
            complete: true,
            expected_keys: 6,
            stored_keys: 6,
          });
          first[org.side.tenant] = await figures(org.side.tenant);
        }

        for (const org of [w.A, w.B]) {
          const again = cli(org.side.tenant);
          expect(again.status, again.stdout + again.stderr).toBe(0);
          expect(await coverage(org.side.tenant)).toMatchObject({
            complete: true,
          });
          expect(await figures(org.side.tenant)).toEqual(
            first[org.side.tenant],
          );
        }
      } finally {
        await cleanup(w?.fx);
      }
    });

    it("stops after the first batch with the cursor printed and the organization incomplete, then finishes from that cursor", async () => {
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

          const resumed = await backfill([
            "--tenant-id",
            t,
            "--after-donor",
            org.donors[1]!,
            "--batch-size",
            "2",
          ]);

          expect(resumed.status, resumed.lines.join("\n")).toBe(0);
          expect(resumed.batches).toBe(3);
          expect(await coverage(t)).toMatchObject({
            complete: true,
            expected_keys: 6,
          });
        }
      } finally {
        await cleanup(w?.fx);
      }
    });

    it("leaves a zero-gift donor created behind the watermark as one missing key, fills a gifted one on first touch, and heals on the next run", async () => {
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

        const behind = () => `00000000-${randomUUID().slice(9)}`;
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

        expect(gifted < stopped.cursor! && empty < stopped.cursor!).toBe(true);

        const finished = await backfill([
          "--tenant-id",
          t,
          "--after-donor",
          stopped.cursor!,
          "--batch-size",
          "2",
        ]);

        expect(finished.status).toBe(1);
        expect(finished.lines).toContain(
          `organization ${t}: complete=false expected=8 stored=7 missing=1 extra=0 unready=0 mismatched=0`,
        );
        expect(finished.lines.at(-1)).toBe("coverage: NOT complete");
        expect(
          (
            await db.query(
              "SELECT donor_id::text FROM private.donor_giving WHERE tenant_id = $1 AND donor_id = ANY($2::uuid[])",
              [t, [gifted, empty]],
            )
          ).rows,
        ).toEqual([{ donor_id: gifted }]);

        const other = await backfill(["--tenant-id", w.B.side.tenant]);
        expect(other.status).toBe(0);
        expect(await coverage(w.B.side.tenant)).toMatchObject({
          complete: true,
          expected_keys: 6,
        });

        const healed = await backfill(["--tenant-id", t, "--batch-size", "2"]);
        expect(healed.status, healed.lines.join("\n")).toBe(0);
        expect(await coverage(t)).toMatchObject({
          complete: true,
          expected_keys: 8,
          stored_keys: 8,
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
      await donor(fx.B);

      await rebuildAll(fx.A.tenant);
      await rebuildAll(fx.B.tenant);

      return { fx, A, split, low, high, tied, historic, old, linked, zero };
    }

    it("calibrates the check: a cent off, a swapped tied winner, a dropped history exclusion, a fee repeated per split, a dropped named filter and a linked header counted twice each fail it, and so do one missing, one extra and one unready key", () =>
      inTx(db, async () => {
        const c = await calibrationLedger();
        const a = c.fx.A.tenant;
        const b = c.fx.B.tenant;

        expect(await coverage(a)).toMatchObject({
          complete: true,
          expected_keys: 4,
          stored_keys: 4,
        });
        expect(await coverage(b)).toMatchObject({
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

        const shipped = (
          await db.query("SELECT pg_get_functiondef($1::regprocedure) AS def", [
            PARTS,
          ])
        ).rows[0].def as string;

        const blind = shipped.replace(
          "private.historic_designated_balances(g.tenant_id, g.id, p_excluded_entries)",
          "private.historic_designated_balances(g.tenant_id, g.id, '{}'::uuid[])",
        );

        expect(blind).not.toBe(shipped);

        const probe = () => entry(c.fx.A, c.A, c.old.id, c.old.lines[0]!, -100);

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

        expect(await coverage(a)).toMatchObject({ complete: true });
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

        await db.query(
          "DELETE FROM private.donor_giving WHERE tenant_id = $1 AND donor_id <> $2",
          [b, c.zero],
        );
        await db.query(
          "UPDATE private.donor_giving SET designated_cents = designated_cents + 1 WHERE tenant_id = $1",
          [b],
        );

        expect(await coverage(a)).toEqual(mine);
        expect(await coverage(b)).toMatchObject({
          complete: false,
          expected_keys: theirs.expected_keys,
          stored_keys: 0,
          missing_keys: 2,
        });

        await db.query(
          "DELETE FROM private.donor_giving WHERE tenant_id = $1 AND donor_id = $2",
          [a, c.zero],
        );
        expect(await coverage(b)).toMatchObject({
          missing_keys: 2,
          stored_keys: 0,
        });
      }));

    it("closes the row type to PUBLIC and the four request roles, and its Down restores the catalog and every effective type privilege", () =>
      inTx(db, async () => {
        await role(db, null);

        const usage = async () =>
          (
            await db.query(
              `SELECT r AS role, has_type_privilege(r, $1::regtype, 'USAGE') AS usage
                 FROM unnest($2::text[]) r ORDER BY r`,
              [TYPE, ["public", ...REQUEST_ROLES]],
            )
          ).rows;

        const closed = ["public", ...REQUEST_ROLES]
          .sort()
          .map((r) => ({ role: r, usage: false }));

        expect(await usage()).toEqual(closed);
        expect(
          (
            await db.query(
              "SELECT pg_get_userbyid(typowner) AS owner FROM pg_type WHERE oid = $1::regtype",
              [TYPE],
            )
          ).rows,
        ).toEqual([{ owner: "postgres" }]);

        const catalog = async () =>
          (
            await db.query(
              `SELECT array_agg(x ORDER BY x) AS objects FROM (
                 SELECT 'proc ' || p.oid::regprocedure::text || ' ' || pg_get_userbyid(p.proowner) || ' '
                        || COALESCE(p.proacl::text, '') || ' ' || md5(pg_get_functiondef(p.oid))
                   FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) AND p.prokind = 'f'
                 UNION ALL
                 SELECT 'type ' || t.oid::regtype::text || ' ' || pg_get_userbyid(t.typowner)
                   FROM pg_type t WHERE t.typnamespace IN ('public'::regnamespace, 'private'::regnamespace)
               ) s(x)`,
            )
          ).rows[0].objects as string[];

        const live = await catalog();
        expect(
          live.filter((x) =>
            x.startsWith(`proc ${CHECK.replace("(uuid)", "(")}`),
          ),
        ).toHaveLength(1);

        await db.query(downOf(MIGRATION));
        expect(
          (await db.query("SELECT to_regprocedure($1) AS f", [CHECK])).rows,
        ).toEqual([{ f: null }]);
        expect(await catalog()).toEqual(
          live.filter(
            (x) => !x.startsWith("proc private.check_donor_giving_coverage("),
          ),
        );
        expect(await usage()).toEqual(
          closed.map((r) => ({ ...r, usage: true })),
        );

        await db.query(upOf(MIGRATION));
        expect(await catalog()).toEqual(live);
        expect(await usage()).toEqual(closed);
      }));
  },
);

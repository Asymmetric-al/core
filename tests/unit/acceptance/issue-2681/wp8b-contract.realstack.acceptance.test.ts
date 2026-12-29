import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { inTx, role } from "./wp8a-p2r1a-harness";
import { person } from "./wp8a-rest1-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  begin,
  begun,
  guestContact,
  launch,
  pidOf,
  rest2aWorld,
  twoSessions,
} from "./wp8a-rest2a-harness";
import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import {
  checkMigrationOrder,
  listSourceMigrations,
} from "../../../../scripts/release/migration-heads.mjs";
import { LOCKED_READ_COLUMNS } from "../../../../scripts/verify/tenant-rls-catalog.mjs";
import { Replay } from "../issue-2674/privileges-harness";
import { expectSecondDonorRefused } from "../shared/donor-party";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

const CONTRACT_VERSION = "20261201030000";
const FILE = "supabase/migrations/20261201030000_wp8b_contract.sql";
const source = () => readFileSync(FILE, "utf-8");

const body = () => {
  const s = source();

  return s.slice(
    s.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    s.lastIndexOf("\nCOMMIT;"),
  );
};

const catchUp = () => {
  const s = source();

  return s.slice(
    s.indexOf("-- catch-up: begin\n") + "-- catch-up: begin\n".length,
    s.indexOf("-- catch-up: end"),
  );
};

const throughCatchUp = () => {
  const s = source();

  return s.slice(
    s.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    s.indexOf("-- catch-up: end"),
  );
};

const DOWN_FILE =
  "supabase/migrations/rollback_20261201030000_wp8b_contract.sql";

const downBody = () => {
  const s = readFileSync(DOWN_FILE, "utf-8");

  return s.slice(
    s.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    s.lastIndexOf("\nCOMMIT;"),
  );
};

const manifest = readRow(
  JSON.parse(
    readFileSync("docs/security/field-policies/manifest.json", "utf-8"),
  ),
);

const LOCKED_TABLES = [
  "public.donation_saga_outbox",
  "public.donations",
  "public.staged_gifts",
  "public.donors",
  "public.account_links",
  "public.stripe_raw_events",
  "public.tenants",
  "public.parties",
  "auth.users",
].join(", ");

const DROPPED = [
  "public.begin_donation_saga(uuid,uuid,uuid,bigint,text,uuid,uuid,text,text,text,jsonb)",
  "public.atomic_create_donation_with_audit(uuid,uuid,uuid,uuid,bigint,text,uuid,text,text,jsonb,text,text)",
  "public.claim_donation_saga_event(uuid,uuid)",
  "public.claim_due_donation_saga_events(uuid,integer,uuid)",
  "public.claim_donation_saga_event_with_fee_quote(uuid,uuid,jsonb)",
  "public.complete_donation_saga_event(uuid,uuid,text,text,jsonb)",
  "public.record_donation_saga_failure(uuid,uuid,text,text,integer,integer)",
  "public.record_donation_saga_failure(uuid,uuid,text,text,integer,integer,uuid)",
  "public.claim_stripe_raw_event(uuid,uuid)",
  "public.complete_stripe_raw_event(uuid,uuid,text,jsonb,uuid)",
  "public.record_stripe_raw_event_failure(uuid,uuid,text,text,boolean,integer,integer)",
  "public.replace_staged_gift_allocations(uuid,uuid,jsonb)",
  "public.donor_portal_lifetime(uuid,uuid,uuid[])",
];

const KEPT = [
  "public.replace_staged_gift_allocations(uuid,uuid,jsonb,text)",
  "public.donor_portal_login_lifetime(uuid,uuid,uuid)",
  "public.checkout_giving_config(text,jsonb,text,uuid)",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b pull request 1: the line-based intake is the contract (real stack, every test rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    type World = Awaited<ReturnType<typeof rest2aWorld>>;

    type Side = World["A"];

    async function as(
      name: string | null,
      sql: string,
      params: unknown[] = [],
    ): Promise<string> {
      await role(db, null);
      await db.query("SAVEPOINT wp8b_as");

      try {
        if (name) {
          await db.query(`SET LOCAL ROLE ${name}`);
        }

        await db.query(sql, params);
        await db.query("RELEASE SAVEPOINT wp8b_as");

        return "ok";
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT wp8b_as");
        const err = readRow(error);

        return `${String(err.code)} ${String(err.message)}`;
      } finally {
        await role(db, null);
      }
    }

    async function runBody() {
      await role(db, null);
      await db.query("SET LOCAL lock_timeout = '10s'");
      await db.query(`LOCK TABLE ${LOCKED_TABLES} IN EXCLUSIVE MODE`);
      await db.query("SAVEPOINT wp8b_body");

      try {
        await db.query(body());
        await db.query("ROLLBACK TO SAVEPOINT wp8b_body");

        return { code: "applied", detail: "" };
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT wp8b_body");

        const err = readRow(error);

        return {
          code: `${String(err.code)} ${String(err.message)}`,
          detail: readText(err.detail ?? ""),
        };
      }
    }

    async function replica<T>(fn: () => Promise<T>) {
      await role(db, null);
      await db.query("SET LOCAL session_replication_role = replica");

      try {
        return await fn();
      } finally {
        await db.query("SET LOCAL session_replication_role = origin");
      }
    }

    async function legacyGift(
      side: Side,
      status: string,
      ageDays = 0,
      donor: string | null = null,
      updatedDays: number = ageDays,
    ) {
      return await replica(async () =>
        readRowId(
          (
            await db.query(
              `INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status, intake_format, created_at, updated_at)
               VALUES ($1, $2, 1000, 'usd', $3, 'legacy_header', now() - make_interval(days => $4), now() - make_interval(days => $5))
               RETURNING id`,
              [side.tenant, donor, status, ageDays, updatedDays],
            )
          ).rows[0],
        ),
      );
    }

    async function rawEvent(side: Side, status: string) {
      await replica(() =>
        db.query(
          `INSERT INTO public.stripe_raw_events (tenant_id, stripe_event_id, event_type, livemode, payload_sha256, processing_status)
           VALUES ($1, $2, 'payment_intent.succeeded', false, $3, $4)`,
          [
            side.tenant,
            `evt_${randomUUID().replaceAll("-", "")}`,
            createHash("sha256").update(randomUUID()).digest("hex"),
            status,
          ],
        ),
      );
    }

    async function legacyOutbox(
      side: Side,
      donation: string,
      donor: string,
      status: string,
    ) {
      await replica(() =>
        db.query(
          `INSERT INTO public.donation_saga_outbox (tenant_id, donation_id, donor_id, amount, currency, idempotency_key, status, kind)
           VALUES ($1, $2, $3, 1000, 'usd', $4, $5, 'legacy_saga')`,
          [side.tenant, donation, donor, randomUUID(), status],
        ),
      );
    }

    async function unchangedState() {
      await role(db, null);

      return (
        await db.query<{
          links: number;
          audits: number;
          raw_triggers: number;
          donation_keys: number;
        }>(
          `SELECT (SELECT count(*)::int FROM public.account_links) AS links,
                  (SELECT count(*)::int FROM public.audit_logs) AS audits,
                  (SELECT count(*)::int FROM pg_catalog.pg_trigger WHERE tgrelid = 'public.stripe_raw_events'::regclass AND NOT tgisinternal) AS raw_triggers,
                  (SELECT count(*)::int FROM pg_catalog.pg_constraint WHERE conname = 'donation_saga_outbox_donation_same_tenant_fk') AS donation_keys`,
        )
      ).rows[0];
    }

    async function tried(pid: number) {
      for (let i = 0; i < 200; i += 1) {
        const r = (
          await db.query<{ wait_event: string | null; blockers: number }>(
            "SELECT wait_event, cardinality(pg_catalog.pg_blocking_pids(pid)) AS blockers FROM pg_catalog.pg_stat_activity WHERE pid = $1",
            [pid],
          )
        ).rows[0];

        if (r && (r.wait_event === "PgSleep" || r.blockers > 0)) {
          return true;
        }

        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      }

      return false;
    }

    async function liveFirst(
      s1: Client,
      s2: Client,
      first: [string, unknown[]],
      second: [string, unknown[]],
    ) {
      await s1.query("BEGIN");
      await s1.query("SET LOCAL statement_timeout = '20s'");
      await s1.query(first[0], first[1]);
      await s2.query("BEGIN");
      await s2.query("SET LOCAL statement_timeout = '30s'");
      const pid2 = await pidOf(s2);
      const migrating = launch(s2, body());
      const attempted = await tried(pid2);
      const live = await launch(s1, second[0], second[1]);
      await s1.query(live.ok ? "COMMIT" : "ROLLBACK");
      const result = await migrating;
      await s2.query("ROLLBACK");
      expect(attempted).toBe(true);
      expect(live.ok ? "ok" : `${live.code} ${live.message}`).toBe("ok");
      expect(
        result.ok ? "applied" : `${result.code} ${result.message}`,
      ).toMatch(
        /^(42P07 relation "wp8b_contract_down" already exists|55P03 wp8b_contract_busy)/,
      );
    }

    type SessionWorld = Parameters<Parameters<typeof twoSessions>[2]>;

    async function committedGift(fx: SessionWorld[2], hosts: SessionWorld[3]) {
      await db.query("BEGIN");

      const g = begun(
        await begin(db, {
          host: hosts.site,
          lines: [{ fund: fx.A.fund, amount: 1000 }],
          contact: guestContact(),
        }),
      );

      await role(db, null);
      await db.query("COMMIT");

      return g;
    }

    async function donorOf(side: Side) {
      await role(db, null);
      const party = randomUUID();
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Planted Party')",
        [party, side.tenant],
      );

      return readRowId(
        (
          await db.query(
            "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, 'Planted Donor') RETURNING id",
            [side.tenant, party],
          )
        ).rows[0],
      );
    }

    async function planted<T>(fn: () => Promise<T>) {
      await role(db, null);
      await db.query("SAVEPOINT wp8b_plant");

      try {
        return await fn();
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT wp8b_plant");
      }
    }

    it("never 1: each gated kind planted in turn stops the migration with 55000 and its count, and the refused run, rolled back, leaves links, audits, the seal and the gift key as they were (that every gate stands before the first write is checked statically, addendum C6 e); production's rows (legacy gifts pending for more than 30 days, every queue drained) pass the gates (fix round R2, R7 b and R9 T5: an outbox row naming another organization's gift, legacy intakes processing within 30 days or created earlier and updated within them, raw events in every waiting or dead state, an outbox donor with no organization)", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);

        const RAW =
          /raw events received, processing, failed or dead-lettered: 1;/;

        const LEGACY =
          /legacy intakes pending or processing within 30 days: 1;/;

        const kinds: [string, RegExp, () => Promise<void> | Promise<string>][] =
          [
            [
              "a legacy saga outbox row not completed",
              /legacy saga outbox rows not completed: 1;/,
              async () =>
                await legacyOutbox(
                  w.A,
                  await legacyGift(w.A, "completed", 90),
                  await donorOf(w.A),
                  "pending",
                ),
            ],
            ...["received", "processing", "failed", "dead_letter"].map(
              (status): [string, RegExp, () => Promise<void>] => [
                `a raw event ${status}`,
                RAW,
                () => rawEvent(w.A, status),
              ],
            ),
            [
              "a legacy gift pending within 30 days",
              LEGACY,
              () => legacyGift(w.A, "pending", 29),
            ],
            [
              "a legacy gift processing within 30 days",
              LEGACY,
              () => legacyGift(w.A, "processing", 2),
            ],
            [
              "a legacy gift created 31 days ago and updated yesterday",
              LEGACY,
              () => legacyGift(w.A, "pending", 31, null, 1),
            ],
            [
              "a legacy gift created 2 days ago whose updated time reads 40 days ago (the later of the two times counts, not the updated time alone; addendum C6 c)",
              LEGACY,
              () => legacyGift(w.A, "pending", 2, null, 40),
            ],
            [
              "a staged gift with another organization's donor",
              /staged gifts with another organization's donor: 1;/,
              async () => {
                const gift = await legacyGift(w.A, "completed", 90);
                const foreign = await donorOf(w.B);
                await replica(() =>
                  db.query(
                    `INSERT INTO public.staged_gifts (tenant_id, donation_id, donor_id, amount, currency, intake_format)
                   VALUES ($1, $2, $3, 1000, 'usd', 'legacy_header')`,
                    [w.A.tenant, gift, foreign],
                  ),
                );
              },
            ],
            [
              "an outbox row with another organization's donor",
              /outbox rows with another or no organization's donor: 1;/,
              async () =>
                await legacyOutbox(
                  w.A,
                  await legacyGift(w.A, "completed", 90),
                  await donorOf(w.B),
                  "completed",
                ),
            ],
            [
              "an outbox row whose donor is in no organization (its donor id names no donor; a donor row without one cannot exist, donors_party_requires_tenant)",
              /outbox rows with another or no organization's donor: 1;/,
              async () =>
                await legacyOutbox(
                  w.A,
                  await legacyGift(w.A, "completed", 90),
                  randomUUID(),
                  "completed",
                ),
            ],
            [
              "an outbox row of one organization naming another organization's gift",
              /outbox rows naming another organization's gift: 1\./,
              async () =>
                await legacyOutbox(
                  w.B,
                  await legacyGift(w.A, "completed", 90),
                  await donorOf(w.B),
                  "completed",
                ),
            ],
          ];

        for (const [name, count, plant] of kinds) {
          const r = await planted(async () => {
            await plant();
            const before = await unchangedState();
            const result = await runBody();
            await expect(unchangedState(), name).resolves.toEqual(before);

            return result;
          });

          expect(r.code, name).toBe("55000 wp8b_contract_not_drained");
          expect(r.detail, name).toMatch(count);
          expect(r.detail, name).not.toMatch(
            /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/,
          );
        }

        const passed = await planted(async () => {
          await legacyGift(w.A, "pending", 31);
          await legacyGift(w.A, "processing", 300);

          return await runBody();
        });

        expect(passed.code).toMatch(
          /^42P07 relation "wp8b_contract_down" already exists/,
        );
      }));

    it("never 2 (drops): every dropped signature is gone and a call to it is 42883; the four-argument replace, the login lifetime and the anonymous checkout config stay", () =>
      inTx(db, async () => {
        await role(db, null);

        for (const signature of DROPPED) {
          expect(
            readRow(
              (
                await db.query("SELECT to_regprocedure($1) IS NULL AS gone", [
                  signature,
                ])
              ).rows[0],
            ).gone,
            signature,
          ).toBe(true);
        }

        for (const signature of KEPT) {
          expect(
            readRow(
              (
                await db.query(
                  "SELECT to_regprocedure($1) IS NOT NULL AS kept",
                  [signature],
                )
              ).rows[0],
            ).kept,
            signature,
          ).toBe(true);
        }

        await expect(
          as(
            "service_role",
            "SELECT public.claim_stripe_raw_event(gen_random_uuid(), gen_random_uuid())",
          ),
        ).resolves.toMatch(/^42883 /);
      }));

    it("never 2 (refusals): no runtime role writes, stages or re-points a staged gift at a legacy-format row, named or by default, even holding the table grants; postgres still may (fix round R1 and R7 b)", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);
        await db.query(
          "GRANT INSERT ON public.donations, public.donation_saga_outbox, public.staged_gifts TO service_role",
        );
        await db.query("GRANT UPDATE ON public.staged_gifts TO service_role");
        const service = /^23514 donation_legacy_intake_retired/;

        const insertGift = (format: string | null) =>
          format
            ? `INSERT INTO public.donations (tenant_id, amount, currency, intake_format) VALUES ('${w.A.tenant}', 1000, 'usd', '${format}')`
            : `INSERT INTO public.donations (tenant_id, amount, currency) VALUES ('${w.A.tenant}', 1000, 'usd')`;

        await expect(as("service_role", insertGift(null))).resolves.toMatch(
          service,
        );
        await expect(
          as("service_role", insertGift("legacy_header")),
        ).resolves.toMatch(service);

        for (const runtime of ["anon", "authenticated"]) {
          await expect(as(runtime, insertGift(null)), runtime).resolves.toMatch(
            /^42501 /,
          );
        }

        const gift = await legacyGift(w.A, "completed", 90);
        await expect(
          as(
            "service_role",
            "INSERT INTO public.staged_gifts (tenant_id, donation_id, amount, currency) VALUES ($1, $2, 1000, 'usd')",
            [w.A.tenant, gift],
          ),
        ).resolves.toMatch(/^23514 staged_gift_legacy_retired/);
        await expect(
          as(
            "service_role",
            `INSERT INTO public.donation_saga_outbox (tenant_id, donation_id, amount, currency, idempotency_key, status)
             VALUES ($1, $2, 1000, 'usd', $3, 'pending')`,
            [w.A.tenant, gift, randomUUID()],
          ),
        ).resolves.toMatch(/^23514 donation_saga_outbox_legacy_retired/);

        const second = await legacyGift(w.A, "completed", 90);
        await role(db, null);

        const stagedId = readRowId(
          (
            await db.query(
              "INSERT INTO public.staged_gifts (tenant_id, donation_id, amount, currency) VALUES ($1, $2, 1000, 'usd') RETURNING id",
              [w.A.tenant, gift],
            )
          ).rows[0],
        );

        const repoint =
          "UPDATE public.staged_gifts SET donation_id = $2 WHERE id = $1";

        await expect(
          as("service_role", repoint, [stagedId, second]),
        ).resolves.toMatch(/^23514 staged_gift_legacy_retired/);
        expect(
          readRow(
            (
              await db.query(
                "SELECT donation_id FROM public.staged_gifts WHERE id = $1",
                [stagedId],
              )
            ).rows[0],
          ).donation_id,
        ).toBe(gift);
        await expect(as(null, repoint, [stagedId, second])).resolves.toBe("ok");

        await role(db, null);
        await db.query("SAVEPOINT wp8b_guard");
        await db.query("SET LOCAL ROLE tenant_guard");
        await db.query("SELECT tenant_guard.enter($1::uuid)", [w.A.tenant]);
        let named = "ok";

        try {
          await db.query(insertGift("legacy_header"));
        } catch (error) {
          const err = readRow(error);
          named = `${String(err.code)} ${String(err.message)}`;
        }

        await db.query("ROLLBACK TO SAVEPOINT wp8b_guard");
        await role(db, null);
        expect(named).toMatch(/^42501 /);

        await expect(as(null, insertGift(null))).resolves.toBe("ok");
      }));

    it("never 3: a staged gift or outbox row cannot name another organization's donor (23503), an outbox row cannot name another organization's gift (23503, fix round R2), and deleting a donor clears a staged gift's reference without 23502 and is refused (23503) while an outbox row names it", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const gift = await legacyGift(w.A, "completed", 90);
        const foreign = await donorOf(w.B);
        await expect(
          as(
            null,
            "INSERT INTO public.staged_gifts (tenant_id, donation_id, donor_id, amount, currency) VALUES ($1, $2, $3, 1000, 'usd')",
            [w.A.tenant, gift, foreign],
          ),
        ).resolves.toMatch(/^23503 /);
        await expect(
          as(
            null,
            `INSERT INTO public.donation_saga_outbox (tenant_id, donation_id, donor_id, amount, currency, idempotency_key, status)
             VALUES ($1, $2, $3, 1000, 'usd', $4, 'completed')`,
            [w.A.tenant, gift, foreign, randomUUID()],
          ),
        ).resolves.toMatch(/^23503 /);
        const theirs = await legacyGift(w.B, "completed", 90);
        await expect(
          as(
            null,
            `INSERT INTO public.donation_saga_outbox (tenant_id, donation_id, donor_id, amount, currency, idempotency_key, status)
             VALUES ($1, $2, $3, 1000, 'usd', $4, 'completed')`,
            [w.A.tenant, theirs, await donorOf(w.A), randomUUID()],
          ),
        ).resolves.toMatch(
          /^23503 .*donation_saga_outbox_donation_same_tenant_fk/,
        );

        const own = await donorOf(w.A);
        await role(db, null);

        const staged = readRowId(
          (
            await db.query(
              "INSERT INTO public.staged_gifts (tenant_id, donation_id, donor_id, amount, currency) VALUES ($1, $2, $3, 1000, 'usd') RETURNING id",
              [w.A.tenant, gift, own],
            )
          ).rows[0],
        );

        const outbox = readRowId(
          (
            await db.query(
              `INSERT INTO public.donation_saga_outbox (tenant_id, donation_id, donor_id, amount, currency, idempotency_key, status)
             VALUES ($1, $2, $3, 1000, 'usd', $4, 'completed') RETURNING id`,
              [w.A.tenant, gift, own, randomUUID()],
            )
          ).rows[0],
        );

        await expect(
          as(null, "DELETE FROM public.donors WHERE id = $1", [own]),
        ).resolves.toMatch(/^23503 .*donation_saga_outbox_donor_id_fkey/);
        expect(
          (
            await db.query(
              `SELECT (SELECT donor_id FROM public.donation_saga_outbox WHERE id = $1) AS outbox`,
              [outbox],
            )
          ).rows[0],
        ).toEqual({ outbox: own });
        await replica(() =>
          db.query("DELETE FROM public.donation_saga_outbox WHERE id = $1", [
            outbox,
          ]),
        );
        await expect(
          as(null, "DELETE FROM public.donors WHERE id = $1", [own]),
        ).resolves.toBe("ok");
        expect(
          (
            await db.query(
              `SELECT donor_id AS staged, count(*) OVER ()::int AS kept FROM public.staged_gifts WHERE id = $1`,
              [staged],
            )
          ).rows[0],
        ).toEqual({ staged: null, kept: 1 });
      }));

    it("never 4: a signed-in person reads exactly the manifest's columns of donations, without the six locked ones (fix round R9 T6; AL-2671); a column the manifest does not name is not readable", () =>
      inTx(db, async () => {
        await role(db, null);

        const columns = Object.keys(
          readRow(readRow(manifest.record_types).donations),
        );

        const readable = (
          await db.query(
            `SELECT a.attname::text AS name FROM pg_catalog.pg_attribute AS a
              WHERE a.attrelid = 'public.donations'::regclass AND a.attnum > 0 AND NOT a.attisdropped
                AND has_column_privilege('authenticated', 'public.donations', a.attname, 'SELECT')`,
          )
        ).rows.map((r) => readText(readRow(r).name));

        const locked = new Set(
          LOCKED_READ_COLUMNS.filter((c) => c.startsWith("donations.")).map(
            (c) => c.slice("donations.".length),
          ),
        );

        expect(columns).toEqual(expect.arrayContaining([...locked]));
        expect([...readable].sort()).toEqual(
          columns.filter((c) => !locked.has(c)).sort(),
        );
        expect(columns).toHaveLength(40);
        expect(locked.size).toBe(6);

        for (const column of columns) {
          expect(
            readRow(
              (
                await db.query(
                  "SELECT has_column_privilege('authenticated', 'public.donations', $1, 'SELECT') AS may",
                  [column],
                )
              ).rows[0],
            ).may,
            column,
          ).toBe(!locked.has(column));
        }

        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name = 'donations' AND grantee = 'authenticated' AND privilege_type = 'SELECT'",
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
        await db.query(
          "ALTER TABLE public.donations ADD COLUMN wp8b_unlisted TEXT",
        );
        expect(
          readRow(
            (
              await db.query(
                "SELECT has_column_privilege('authenticated', 'public.donations', 'wp8b_unlisted', 'SELECT') AS may",
              )
            ).rows[0],
          ).may,
        ).toBe(false);
      }));

    it("never 5: the catch-up links a confirmed, unlinked login to its one Party and writes one audit row naming the migration; it skips a login with two Parties, a deleted login, a login already linked, an unconfirmed login, a Party that already has a linked login and a Party two new logins would share; donors keep their profile; a second run links nothing (fix round R5 and R7 b)", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const unlinked = await person(db, w.A, { donorProfile: true });

        const linked = await person(db, w.A, {
          link: true,
          donorProfile: true,
        });

        const twoParties = await person(db, w.A, { donorProfile: true });
        const deleted = await person(db, w.A, { donorProfile: true });

        const unconfirmed = await person(db, w.A, {
          donorProfile: true,
          confirmed: false,
        });

        const claimer = await person(db, w.A, { link: true });
        const beside = await person(db, w.A);
        const sharedWorker = await person(db, w.A, { worker: true });
        const sharedDonor = await person(db, w.A);
        await role(db, null);
        await db.query(
          "INSERT INTO public.donors (tenant_id, party_id, profile_id, name) VALUES ($1, $2, $3, 'Beside Donor'), ($1, $4, $5, 'Share Donor')",
          [
            w.A.tenant,
            claimer.party,
            beside.user,
            sharedWorker.party,
            sharedDonor.user,
          ],
        );
        await expectSecondDonorRefused(db, w.A.tenant, readText(claimer.party));
        await expectSecondDonorRefused(
          db,
          w.A.tenant,
          readText(sharedWorker.party),
        );
        const second = randomUUID();
        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Second Party')",
          [second, w.A.tenant],
        );
        await db.query(
          "INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id, profile_id) VALUES ($1, $2, $3, $4)",
          [w.A.tenant, w.A.entity, second, twoParties.user],
        );

        const hasDeletedAt = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'auth' AND table_name = 'users' AND column_name = 'deleted_at'",
              )
            ).rows[0],
          ).n,
        );

        if (!hasDeletedAt) {
          await db.query(
            "ALTER TABLE auth.users ADD COLUMN deleted_at TIMESTAMPTZ",
          );
        }

        await db.query(
          "UPDATE auth.users SET deleted_at = now() WHERE id = $1",
          [deleted.user],
        );

        const audits = async () =>
          readRows(
            (
              await db.query(
                "SELECT user_id, resource_id, details FROM public.audit_logs WHERE tenant_id = $1 AND action = 'account_link_catch_up' ORDER BY created_at, id",
                [w.A.tenant],
              )
            ).rows,
          );

        await db.query(catchUp());

        const links = async (user: string) =>
          readRows(
            (
              await db.query(
                "SELECT party_id, linked_via FROM public.account_links WHERE tenant_id = $1 AND user_id = $2",
                [w.A.tenant, user],
              )
            ).rows,
          );

        await expect(links(unlinked.user)).resolves.toEqual([
          { party_id: unlinked.party, linked_via: "profile_backfill" },
        ]);
        await expect(links(linked.user)).resolves.toEqual([
          { party_id: linked.party, linked_via: "account_claim" },
        ]);
        await expect(links(claimer.user)).resolves.toEqual([
          { party_id: claimer.party, linked_via: "account_claim" },
        ]);

        for (const skipped of [
          twoParties,
          deleted,
          unconfirmed,
          beside,
          sharedWorker,
          sharedDonor,
        ]) {
          await expect(links(skipped.user)).resolves.toEqual([]);
        }

        await expect(audits()).resolves.toEqual([
          {
            user_id: unlinked.user,
            resource_id: unlinked.party,
            details: {
              migration: "20261201030000",
              linked_via: "profile_backfill",
            },
          },
        ]);
        expect(
          readRow(
            (
              await db.query(
                "SELECT profile_id FROM public.donors WHERE id = $1",
                [unlinked.donor],
              )
            ).rows[0],
          ).profile_id,
        ).toBe(unlinked.user);

        const linksBefore = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.account_links WHERE tenant_id = $1",
                [w.A.tenant],
              )
            ).rows[0],
          ).n,
        );

        await db.query(catchUp());
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.account_links WHERE tenant_id = $1",
                  [w.A.tenant],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(linksBefore);
        await expect(audits()).resolves.toHaveLength(1);
      }));

    it("never 6: no runtime role holds or uses a write privilege on stripe_raw_events (fix round R9 T7), an owner write is refused in origin mode (23514), and its readers still select", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);

        const insert = `INSERT INTO public.stripe_raw_events (tenant_id, stripe_event_id, event_type, livemode, payload_sha256)
                        VALUES ('${w.A.tenant}', 'evt_${randomUUID().replaceAll("-", "")}', 'payment_intent.succeeded', false, repeat('a', 64))`;

        for (const runtime of ["service_role", "authenticated", "anon"]) {
          await expect(as(runtime, insert), runtime).resolves.toMatch(
            /^42501 /,
          );
        }

        await role(db, null);

        const held = (
          await db.query(
            `SELECT r.name || ' ' || p.priv AS grant
               FROM unnest(ARRAY['public', 'anon', 'authenticated', 'service_role', 'tenant_guard']) AS r(name),
                    unnest(ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p(priv)
              WHERE has_table_privilege(r.name, 'public.stripe_raw_events', p.priv)`,
          )
        ).rows.map((r) => readText(readRow(r).grant));

        expect(held).toEqual([]);
        await expect(as(null, insert)).resolves.toMatch(
          /^23514 stripe_raw_events_sealed/,
        );

        const rawId = await replica(async () =>
          readRowId((await db.query(`${insert} RETURNING id`)).rows[0]),
        );

        await expect(
          as(
            null,
            "UPDATE public.stripe_raw_events SET processing_status = 'processed' WHERE id = $1",
            [rawId],
          ),
        ).resolves.toMatch(/^23514 stripe_raw_events_sealed/);
        await expect(
          as(null, "DELETE FROM public.stripe_raw_events WHERE id = $1", [
            rawId,
          ]),
        ).resolves.toMatch(/^23514 stripe_raw_events_sealed/);

        await expect(
          as(null, "TRUNCATE public.stripe_raw_events CASCADE"),
        ).resolves.toMatch(/^23514 stripe_raw_events_sealed/);
        await expect(
          as(
            "service_role",
            "SELECT id, processing_status FROM public.stripe_raw_events LIMIT 1",
          ),
        ).resolves.toBe("ok");
        await role(db, null);
        expect(
          (
            await db.query(
              "SELECT tgenabled::text AS mode FROM pg_trigger WHERE tgname = 'stripe_raw_events_sealed' AND tgrelid = 'public.stripe_raw_events'::regclass",
            )
          ).rows,
        ).toEqual([{ mode: "O" }]);
      }));

    it("addendum C1, two sessions, the payment paths' order: a live writer holds an outbox row, the Up starts, the writer then writes its intake and commits; the Up never waits holding a lock, and completes after it or stops having changed nothing", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        expect.hasAssertions();
        const g = await committedGift(fx, hosts);
        await liveFirst(
          s1,
          s2,
          [
            "SELECT 1 FROM public.donation_saga_outbox WHERE id = $1 FOR NO KEY UPDATE",
            [g.operation_id],
          ],
          [
            "UPDATE public.donations SET updated_at = updated_at WHERE id = $1",
            [g.donation_id],
          ],
        );
      }));

    it("addendum C1, two sessions, a guest checkout's order (20261201000100:1722,1766): a live writer writes donations, the Up starts, the writer then takes the outbox and commits", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        expect.hasAssertions();
        const g = await committedGift(fx, hosts);
        await liveFirst(
          s1,
          s2,
          [
            "UPDATE public.donations SET updated_at = updated_at WHERE id = $1",
            [g.donation_id],
          ],
          [
            "SELECT 1 FROM public.donation_saga_outbox WHERE id = $1 FOR NO KEY UPDATE",
            [g.operation_id],
          ],
        );
      }));

    it("addendum C1, two sessions, a signed-in checkout's order (20261201000200:737,753): a live reader of donors, the Up starts, the reader then reads the outbox and commits", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx) => {
        expect.hasAssertions();
        await liveFirst(
          s1,
          s2,
          [
            "SELECT count(*) FROM public.donors WHERE tenant_id = $1",
            [fx.A.tenant],
          ],
          [
            "SELECT count(*) FROM public.donation_saga_outbox WHERE tenant_id = $1",
            [fx.A.tenant],
          ],
        );
      }));

    it("addendum C1, two sessions, a staff relink's order (20261130051200:666,734): a live reader of staging, the Up starts, the relink then writes donations and commits", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        expect.hasAssertions();
        const g = await committedGift(fx, hosts);
        await liveFirst(
          s1,
          s2,
          [
            "SELECT count(*) FROM public.staged_gifts WHERE tenant_id = $1",
            [fx.A.tenant],
          ],
          [
            "UPDATE public.donations SET updated_at = updated_at WHERE id = $1",
            [g.donation_id],
          ],
        );
      }));

    it("addendum C4, two sessions: no link is written beside the catch-up; a link another session is writing to the same Party is waited for, and the catch-up then skips that Party", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx) => {
        await db.query("BEGIN");
        const candidate = await person(db, fx.A, { donorProfile: true });
        const other = await person(db, fx.A);
        await role(db, null);
        await db.query("COMMIT");
        await s1.query("BEGIN");
        await s1.query("SET LOCAL statement_timeout = '20s'");
        await s1.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
          [fx.A.tenant, other.user, candidate.party],
        );
        await s2.query("BEGIN");
        await s2.query("SET LOCAL statement_timeout = '30s'");
        const pid2 = await pidOf(s2);
        const catching = launch(s2, throughCatchUp());
        const attempted = await tried(pid2);
        await s1.query("COMMIT");
        const ran = await catching;

        const logins = ran.ok
          ? (
              await s2.query(
                "SELECT user_id FROM public.account_links WHERE tenant_id = $1 AND party_id = $2 ORDER BY user_id",
                [fx.A.tenant, candidate.party],
              )
            ).rows.map((r) => readText(readRow(r).user_id))
          : [];

        await s2.query("ROLLBACK");
        expect(ran.ok ? "ran" : `${ran.code} ${ran.message}`).toBe("ran");
        expect(attempted).toBe(true);
        expect(logins).toEqual([other.user]);
      }));

    it("addendum C3: a legacy saga outbox row is history: no runtime role moves it to another gift or changes its donor, organization or any column, deletes or truncates it (23514, even holding the grants); postgres still may; deleting its gift still removes it", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const gift = await legacyGift(w.A, "completed", 90);
        const other = await legacyGift(w.A, "completed", 90);
        const donor = await donorOf(w.A);
        const otherDonor = await donorOf(w.A);
        await legacyOutbox(w.A, gift, donor, "completed");
        await role(db, null);

        const row = readRowId(
          (
            await db.query(
              "SELECT id FROM public.donation_saga_outbox WHERE donation_id = $1",
              [gift],
            )
          ).rows[0],
        );

        await db.query(
          "GRANT SELECT, UPDATE, DELETE, TRUNCATE ON public.donation_saga_outbox TO service_role",
        );
        await db.query(
          "GRANT SELECT, DELETE ON public.donations TO service_role",
        );

        for (const r of (
          await db.query<{ t: string }>(
            "SELECT DISTINCT conrelid::regclass::text AS t FROM pg_catalog.pg_constraint WHERE contype = 'f' AND confrelid = 'public.donation_saga_outbox'::regclass",
          )
        ).rows) {
          await db.query(`GRANT TRUNCATE ON ${r.t} TO service_role`);
        }

        for (const [sql, params] of [
          [
            "UPDATE public.donation_saga_outbox SET donation_id = $2 WHERE id = $1",
            [row, other],
          ],
          [
            "UPDATE public.donation_saga_outbox SET donor_id = $2 WHERE id = $1",
            [row, otherDonor],
          ],
          [
            "UPDATE public.donation_saga_outbox SET tenant_id = $2 WHERE id = $1",
            [row, w.B.tenant],
          ],
          [
            "UPDATE public.donation_saga_outbox SET last_error_message = 'note' WHERE id = $1",
            [row],
          ],
          ["DELETE FROM public.donation_saga_outbox WHERE id = $1", [row]],
          ["TRUNCATE public.donation_saga_outbox CASCADE", []],
        ] satisfies [string, unknown[]][]) {
          await expect(as("service_role", sql, params), sql).resolves.toMatch(
            /^23514 donation_saga_outbox_legacy_frozen/,
          );
        }

        await expect(
          as(
            null,
            "UPDATE public.donation_saga_outbox SET last_error_message = 'owner note' WHERE id = $1",
            [row],
          ),
        ).resolves.toBe("ok");
        await expect(
          as("service_role", "DELETE FROM public.donations WHERE id = $1", [
            gift,
          ]),
        ).resolves.toBe("ok");
        await role(db, null);
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.donation_saga_outbox WHERE id = $1",
                  [row],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
      }));

    it("addendum C2: run as written with plain psql, a Down that cannot go on ends psql with a non-zero status, and nothing after the error runs", async () => {
      const holder = new Client({ connectionString: ADMIN_URL });
      await holder.connect();

      try {
        await holder.query("BEGIN");
        await holder.query(
          "LOCK TABLE public.donation_saga_outbox IN ACCESS SHARE MODE",
        );
        const { connection, env } = psqlConnection(ADMIN_URL);

        const run = spawnSync(
          process.env.PSQL_BIN?.trim() || "psql",
          [connection, "-X", "-f", DOWN_FILE],
          { encoding: "utf-8", env, timeout: 120_000 },
        );

        expect(run.error).toBeUndefined();
        expect(run.status).not.toBe(0);
        expect(run.stderr).toMatch(/wp8b_contract_down_busy/);
        expect(run.stdout).not.toMatch(/pg_notify|COMMIT|ROLLBACK/);
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
      }

      await role(db, null);
      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM pg_catalog.pg_trigger WHERE tgname = 'stripe_raw_events_sealed' AND tgrelid = 'public.stripe_raw_events'::regclass",
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(1);
    }, 180_000);

    const checkContractRollback = (
      connection: Client,
      schema: "live" | "cutoff",
    ) =>
      inTx(connection, async () => {
        await role(connection, null);

        const fnState = async (name: string) =>
          (
            await connection.query<{
              definition: string;
              owner: string;
              acl: string[];
            }>(
              `SELECT pg_catalog.pg_get_functiondef(p.oid) AS definition,
                      pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                      ARRAY(SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END || ':' || x.privilege_type || ':' || x.is_grantable || ':' || x.grantor::regrole::text
                              FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS x ORDER BY 1) AS acl
                 FROM pg_catalog.pg_proc AS p WHERE p.oid = pg_catalog.to_regprocedure($1)`,
              [name],
            )
          ).rows[0] ?? null;

        function aclOf(row: unknown) {
          const { acl } = readRow(row);

          if (!Array.isArray(acl)) {
            throw new TypeError("Expected an array of access privileges");
          }

          return acl.map(readText);
        }

        const savedAcl = async (
          acl: string | null,
          owner: string | null,
          kind: string,
        ) =>
          aclOf(
            (
              await connection.query(
                `SELECT ARRAY(SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END || ':' || x.privilege_type || ':' || x.is_grantable || ':' || x.grantor::regrole::text
                              FROM pg_catalog.aclexplode(COALESCE($1::aclitem[], pg_catalog.acldefault($3::"char", $2::regrole))) AS x ORDER BY 1) AS acl`,
                [acl, owner, kind],
              )
            ).rows[0],
          );

        const tableAcl = async (table: string) =>
          aclOf(
            (
              await connection.query(
                `SELECT ARRAY(SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END || ':' || x.privilege_type || ':' || x.is_grantable || ':' || x.grantor::regrole::text
                              FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) AS x ORDER BY 1) AS acl
                 FROM pg_catalog.pg_class AS c WHERE c.oid = $1::regclass`,
                [table],
              )
            ).rows[0],
          );

        const columnAcls = async () =>
          readRows(
            (
              await connection.query(
                `SELECT a.attname::text AS name,
                      ARRAY(SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END || ':' || x.privilege_type || ':' || x.is_grantable || ':' || x.grantor::regrole::text
                              FROM pg_catalog.aclexplode(a.attacl) AS x ORDER BY 1) AS acl
                 FROM pg_catalog.pg_attribute AS a
                WHERE a.attrelid = 'public.donations'::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attacl IS NOT NULL
                ORDER BY 1`,
              )
            ).rows,
          );

        const columnSet = async (acl: string | null) =>
          aclOf(
            (
              await connection.query(
                `SELECT ARRAY(SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END || ':' || x.privilege_type || ':' || x.is_grantable || ':' || x.grantor::regrole::text
                              FROM pg_catalog.aclexplode($1::aclitem[]) AS x ORDER BY 1) AS acl`,
                [acl],
              )
            ).rows[0],
          );

        const keyDef = async (
          table: string | undefined,
          name: string | undefined,
        ) =>
          (
            await connection.query<{ def: string }>(
              "SELECT pg_catalog.pg_get_constraintdef(oid) AS def FROM pg_catalog.pg_constraint WHERE conrelid = $1::regclass AND conname = $2",
              [table, name],
            )
          ).rows[0]?.def ?? null;

        const added = async () =>
          readRows(
            (
              await connection.query(
                `SELECT (SELECT count(*)::int FROM pg_catalog.pg_trigger WHERE tgrelid = 'public.stripe_raw_events'::regclass AND NOT tgisinternal) AS raw_triggers,
                      (pg_catalog.to_regprocedure('private.stripe_raw_events_sealed()') IS NOT NULL) AS seal,
                      (pg_catalog.to_regclass('private.wp8b_contract_down') IS NOT NULL) AS record,
                      (pg_catalog.to_regclass('public.donations_tenant_id_id_key') IS NOT NULL) AS donation_index,
                      (SELECT count(*)::int FROM pg_catalog.pg_constraint WHERE conname = 'donation_saga_outbox_donation_same_tenant_fk') AS donation_keys,
                      (SELECT count(*)::int FROM pg_catalog.pg_trigger WHERE tgrelid = 'public.donation_saga_outbox'::regclass AND tgname LIKE 'donation_saga_outbox_legacy_%') AS legacy_triggers,
                      (pg_catalog.to_regprocedure('private.donation_saga_outbox_legacy_frozen()') IS NOT NULL) AS legacy_freeze`,
              )
            ).rows,
          )[0];

        const postState = async () => ({
          dropped: await Promise.all(DROPPED.map((name) => fnState(name))),
          replaced: await Promise.all(
            [
              "private.donations_intake_generation()",
              "private.staged_gifts_generation()",
              "private.donation_saga_outbox_kind()",
            ].map((name) => fnState(name)),
          ),
          donations: await tableAcl("public.donations"),
          raw: await tableAcl("public.stripe_raw_events"),
          columns: await columnAcls(),
          staged: await keyDef(
            "public.staged_gifts",
            "staged_gifts_donor_id_fkey",
          ),
          outbox: await keyDef(
            "public.donation_saga_outbox",
            "donation_saga_outbox_donor_id_fkey",
          ),
          added: await added(),
        });

        const before = await postState();

        const saved = (
          await connection.query<{
            kind: string;
            name: string;
            definition: string | null;
            owner: string | null;
            acl: string | null;
          }>(
            "SELECT kind, name, definition, owner, acl FROM private.wp8b_contract_down ORDER BY kind, name",
          )
        ).rows;

        const of = (kind: string) => saved.filter((r) => r.kind === kind);
        expect(
          of("function")
            .map((r) => r.name)
            .sort(),
        ).toEqual([...DROPPED].sort());
        expect(of("replaced")).toHaveLength(3);

        for (const row of of("function")) {
          expect(
            (await savedAcl(row.acl, row.owner, "f")).filter((g) =>
              /^(PUBLIC|anon|authenticated):/.test(g),
            ),
            row.name,
          ).toEqual([]);
        }

        if (schema === "live") {
          await connection.query(
            "CREATE SCHEMA IF NOT EXISTS supabase_migrations",
          );
          await connection.query(
            "CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text PRIMARY KEY)",
          );
          await connection.query(
            "INSERT INTO supabase_migrations.schema_migrations (version) SELECT '20991231000000' WHERE NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version > $1)",
            [CONTRACT_VERSION],
          );
          await expect(connection.query(downBody())).rejects.toMatchObject({
            code: "55000",
            message: "wp8b_contract_down_refused",
          });

          return;
        }

        const sourceAtCutoff = listSourceMigrations({
          root: process.cwd(),
        }).supabase.filter((version) => version <= CONTRACT_VERSION);

        expect(sourceAtCutoff.at(-1)).toBe(CONTRACT_VERSION);
        await connection.query(
          "INSERT INTO supabase_migrations.schema_migrations (version) SELECT unnest($1::text[]) ON CONFLICT (version) DO NOTHING",
          [sourceAtCutoff],
        );
        await connection.query(downBody());

        for (const row of [...of("function"), ...of("replaced")]) {
          const now = await fnState(row.name);
          expect(now, row.name).not.toBeNull();
          expect(readRow(now).definition, row.name).toBe(row.definition);
          expect(readRow(now).owner, row.name).toBe(row.owner);
          expect(readRow(now).acl, row.name).toEqual(
            await savedAcl(row.acl, row.owner, "f"),
          );
        }

        for (const row of of("table_acl")) {
          const actualTableAcl = await tableAcl(row.name);
          const expectedTableAcl = await savedAcl(row.acl, row.owner, "r");
          expect(actualTableAcl, row.name).toEqual(expectedTableAcl);
        }

        const actualColumnAcls = await columnAcls();

        const expectedColumnAcls = await Promise.all(
          of("column_acl").map(async (r) => ({
            name: r.name,
            acl: await columnSet(r.acl),
          })),
        );

        expect(actualColumnAcls).toEqual(expectedColumnAcls);

        for (const row of of("constraint")) {
          const [table, name] = row.name.split(" ");
          await expect(keyDef(table, name), row.name).resolves.toBe(
            row.definition,
          );
        }

        await expect(added()).resolves.toEqual({
          raw_triggers: 0,
          seal: false,
          record: false,
          donation_index: false,
          donation_keys: 0,
          legacy_triggers: 0,
          legacy_freeze: false,
        });

        const applied = (
          await connection.query(
            "SELECT version FROM supabase_migrations.schema_migrations",
          )
        ).rows.map((r) => readText(readRow(r).version));

        expect(applied).not.toContain(CONTRACT_VERSION);

        const order = checkMigrationOrder({
          ledger: "supabase",
          source: sourceAtCutoff,
          applied,
        });

        expect(order.ok, order.reason).toBe(true);
        expect(order.pending).toEqual([CONTRACT_VERSION]);

        await connection.query(body());
        await expect(postState()).resolves.toEqual(before);
      });

    it("refuses the Down on the live schema when a later migration is recorded", () => {
      expect.hasAssertions();

      return checkContractRollback(db, "live");
    });

    it("fix round R4: the Down, run as written, restores every dropped and replaced function with the body, owner and privileges recorded before the Up (each access list compared as a set of grantee, privilege, grant option and grantor, addendum C7), the two donor keys and the grants on donations and on the raw events, and removes what the Up added; the Up then applies again and leaves what it left", async () => {
      expect.hasAssertions();
      const replay = new Replay(ADMIN_URL, false);

      try {
        await replay.build((file) => file.slice(0, 14) > CONTRACT_VERSION);
        await checkContractRollback(await replay.db(), "cutoff");
      } finally {
        await replay.close();
      }
    }, 300_000);
  },
);

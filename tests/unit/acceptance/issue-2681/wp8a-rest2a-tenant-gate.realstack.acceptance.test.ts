import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "./wp8a-rest2a-harness";
import { readInteger, readRow, readText } from "./postgres-result";

const MIGRATIONS = path.join(
  import.meta.dirname,
  "../../../../supabase/migrations",
);

function gateStatements() {
  const name = readdirSync(MIGRATIONS).find((f) =>
    f.endsWith("_wp8a2_rest2a_tenant_not_null.sql"),
  );

  if (!name) {
    throw new Error("the tenant NOT NULL migration is missing");
  }

  const text = readFileSync(path.join(MIGRATIONS, name), "utf-8");
  const start = text.indexOf("-- gate: begin");
  const end = text.indexOf("-- gate: end");

  if (start === -1 || end < start) {
    throw new Error("the migration marks no gate");
  }

  return text.slice(start, end);
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8a part 2 rest, PR 2a: donations.tenant_id NOT NULL behind its count gate (W8-R16, record 964; real stack, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function beforeTheRule() {
      await role(db, null);
      await db.query(
        "ALTER TABLE public.donations ALTER COLUMN tenant_id DROP NOT NULL",
      );
      await db.query(
        "ALTER TABLE public.donations DROP CONSTRAINT donations_tenant_id_present",
      );
    }

    it("only checkout, held collection and the monthly invoice writer insert donations", () =>
      inTx(db, async () => {
        await role(db, null);

        const writers = (
          await db.query<{ f: string }>(
            `SELECT p.oid::regprocedure::text AS f
               FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
              WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND p.prokind IN ('f', 'p')
                AND pg_get_functiondef(p.oid) ~* 'insert\\s+into\\s+(public\\.)?donations[\\s(]'
              ORDER BY 1`,
          )
        ).rows.map((r) => readText(readRow(r).f));

        expect(writers).toEqual([
          "private.parked_held_collection(uuid,uuid,uuid,uuid,jsonb,jsonb)",
          "private.recurring_gift(uuid,uuid,jsonb,bigint,text,text,uuid,text,jsonb)",
          "tenant_guard.begin_line_gift(uuid,text,text,text,jsonb,bigint,text,boolean,text,jsonb,jsonb,uuid)",
        ]);
      }));

    it("before the rule each legacy writer already refuses a gift without an organization and writes nothing, so the rule changes no running statement (D-18, AL-2681 WP8b: both are now dropped, so each call is refused as 42883)", () =>
      inTx(db, async () => {
        await beforeTheRule();
        await role(db, "service_role");

        const saga = await attempt(
          db,
          "SELECT public.begin_donation_saga(NULL, $1, $1, 1000) AS r",
          [randomUUID()],
        );

        const atomic = await attempt(
          db,
          "SELECT public.atomic_create_donation_with_audit(NULL, $1, $1, NULL, 1000) AS r",
          [randomUUID()],
        );

        await role(db, null);
        expect([saga.code, atomic.code]).toEqual(["42883", "42883"]);

        const orphans = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.donations WHERE tenant_id IS NULL",
              )
            ).rows[0],
          ).n,
        );

        expect(orphans).toBe(0);
      }));

    it("the gate refuses with the count while a gift has no organization and changes nothing; on a clean table it makes the column NOT NULL", () =>
      inTx(db, async () => {
        await beforeTheRule();
        await db.query(
          "INSERT INTO public.donations (id, amount, currency, status) VALUES ($1, 500, 'usd', 'completed')",
          [randomUUID()],
        );
        const refused = await attempt(db, gateStatements());
        expect(`${refused.code} ${refused.message}`).toBe(
          "55000 donations_without_tenant",
        );

        const still = readRow(
          (
            await db.query(
              "SELECT attnotnull FROM pg_attribute WHERE attrelid = 'public.donations'::regclass AND attname = 'tenant_id'",
            )
          ).rows[0],
        ).attnotnull;

        expect(still).toBe(false);
        await db.query("DELETE FROM public.donations WHERE tenant_id IS NULL");
        const passed = await attempt(db, gateStatements());
        expect(passed.ok).toBe(true);

        const now = readRow(
          (
            await db.query(
              `SELECT a.attnotnull, c.convalidated
               FROM pg_attribute AS a
               JOIN pg_constraint AS c ON c.conrelid = a.attrelid AND c.conname = 'donations_tenant_id_present'
              WHERE a.attrelid = 'public.donations'::regclass AND a.attname = 'tenant_id'`,
            )
          ).rows[0],
        );

        expect(now).toEqual({ attnotnull: true, convalidated: true });
      }));

    it("the count is in the refusal's detail", () =>
      inTx(db, async () => {
        await beforeTheRule();

        for (let i = 0; i < 2; i += 1) {
          await db.query(
            "INSERT INTO public.donations (id, amount, currency, status) VALUES ($1, 500, 'usd', 'completed')",
            [randomUUID()],
          );
        }

        await db.query("SAVEPOINT gate_detail");

        const detail = await db
          .query(gateStatements())
          .then(() => null)
          .catch((error: unknown) => {
            if (!isRecord(error)) {
              throw error;
            }

            return error.detail ?? null;
          });

        await db.query("ROLLBACK TO SAVEPOINT gate_detail");
        expect(detail).toBe(
          "2 donations have no organization; bring each into line before this migration runs.",
        );
      }));
  },
);

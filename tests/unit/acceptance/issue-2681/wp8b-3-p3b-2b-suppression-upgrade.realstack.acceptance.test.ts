import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";

import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

import { evaluateEmailConsentRecord } from "../../../../packages/api/src/email/consent";
import {
  isLoopbackDatabaseUrl,
  psqlConnection,
} from "../../../../scripts/lib/psql.mjs";
import { ADMIN_URL, IN_MIGRATE_JOB, serviceClient } from "./wp8b-3-p3-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migration job supplies its database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

const name = "p3f-upgrade-" + randomUUID();
const directory = path.resolve("supabase/migrations");
const files = readdirSync(directory)
  .filter((file) => /^\d{14}_.+\.sql$/.test(file))
  .sort();
const expand = files.indexOf("20261218010000_wp8b_3_p3b_2b_event_path.sql");
const fileArgs = (from: number, to: number) =>
  files.slice(from, to).flatMap((file) => ["-f", path.join(directory, file)]);
let databaseUrl = "";
let created = false;

function run(...args: string[]) {
  const { connection, env } = psqlConnection(databaseUrl);
  const result = spawnSync(
    process.env.PSQL_BIN || "psql",
    [connection, "-Xq", "-v", "ON_ERROR_STOP=1", ...args],
    { encoding: "utf8", env },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr);
}

beforeAll(async () => {
  if (!ADMIN_URL) return;
  expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
  const url = new URL(ADMIN_URL);
  url.pathname = "/" + name;
  databaseUrl = url.href;
  const foundation = files.indexOf("20260214090000_foundation_1_schema.sql");
  expect(foundation).toBeGreaterThanOrEqual(0);
  expect(expand).toBeGreaterThan(foundation);
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    await admin.query('CREATE DATABASE "' + name + '"');
    created = true;
  } finally {
    await admin.end();
  }
  const historyOptions = ["-c", "SET synchronous_commit = off"];
  run(
    ...historyOptions,
    "-f",
    path.resolve("scripts/sql/supabase-compat-bootstrap.sql"),
    ...fileArgs(0, foundation),
  );
  run(
    ...historyOptions,
    "--single-transaction",
    ...fileArgs(foundation, foundation + 1),
  );
  run(...historyOptions, ...fileArgs(foundation + 1, expand));
}, 240_000);

afterAll(async () => {
  if (!created) return;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    await admin.query('DROP DATABASE IF EXISTS "' + name + '"');
  } finally {
    await admin.end();
  }
});

it.runIf(ADMIN_URL)(
  "the first event-path migration commits all readable suppressions together",
  async () => {
    const locker = new pg.Client({ connectionString: databaseUrl });
    const reader = new pg.Client({ connectionString: databaseUrl });
    const a = randomUUID();
    const b = randomUUID();
    try {
      await reader.connect();
      await locker.connect();
      await reader.query(
        "INSERT INTO public.tenants (id,name,slug) VALUES ($1,'First',$1::uuid::text),($2,'Second',$2::uuid::text)",
        [a, b],
      );
      const legacy = [
        [a, "ONE@example.invalid", "bounce"],
        [a, "one@example.invalid", "bounce"],
        [a, "TWO@example.invalid", "spam"],
        [a, "Two@example.invalid", "spam"],
        [a, "ONE@example.invalid", "manual"],
        [a, "FIRST@example.invalid", "unsubscribe"],
        [b, "ONE@example.invalid", "bounce"],
        [a, "not a mailbox", "manual"],
      ];
      for (const row of legacy) {
        await reader.query(
          "INSERT INTO public.email_suppressions(tenant_id,email,suppression_type,source) VALUES ($1,$2,$3,'resend')",
          row,
        );
      }
      await locker.query("BEGIN");
      await locker.query(
        "SELECT id FROM public.email_suppressions WHERE tenant_id=$1 AND email=$2 FOR UPDATE",
        [a, "TWO@example.invalid"],
      );
      try {
        expect(() => run(...fileArgs(expand, expand + 1))).toThrow(
          /lock timeout/i,
        );
        const assertUnchanged = async () => {
          const state = await reader.query(
            "SELECT to_regclass('private.mail_event_holds') AS deployed, count(*)::int AS rows FROM public.email_suppressions",
          );
          expect(state.rows[0]).toMatchObject({
            deployed: null,
            rows: legacy.length,
          });
          const { rows } = await reader.query(
            "SELECT tenant_id, email, suppression_type FROM public.email_suppressions",
          );
          expect(rows).toEqual(
            expect.arrayContaining(
              legacy.map(([tenant_id, email, suppression_type]) => ({
                tenant_id,
                email,
                suppression_type,
              })),
            ),
          );
        };
        await reader.query("BEGIN");
        try {
          await reader.query(
            "UPDATE public.email_suppressions SET email='altered@example.invalid' WHERE tenant_id=$1 AND email='ONE@example.invalid' AND suppression_type='manual'",
            [a],
          );
          await expect(assertUnchanged()).rejects.toMatchObject({
            name: "AssertionError",
          });
        } finally {
          await reader.query("ROLLBACK");
        }
        await assertUnchanged();
      } finally {
        await locker.query("ROLLBACK");
      }
      run(...fileArgs(expand, expand + 1));
      const rows = async () =>
        (
          await reader.query(
            "SELECT tenant_id,email,suppression_type FROM public.email_suppressions ORDER BY tenant_id,email,suppression_type",
          )
        ).rows;
      const migrated = await rows();
      expect(migrated).toHaveLength(6);
      expect(migrated).toEqual(
        expect.arrayContaining([
          {
            tenant_id: a,
            email: "one@example.invalid",
            suppression_type: "bounce",
          },
          {
            tenant_id: a,
            email: "one@example.invalid",
            suppression_type: "manual",
          },
          {
            tenant_id: a,
            email: "two@example.invalid",
            suppression_type: "spam",
          },
          {
            tenant_id: a,
            email: "first@example.invalid",
            suppression_type: "unsubscribe",
          },
          { tenant_id: a, email: "not a mailbox", suppression_type: "manual" },
          {
            tenant_id: b,
            email: "one@example.invalid",
            suppression_type: "bounce",
          },
        ]),
      );
      const result = await reader.query(
        "SELECT private.mail_suppressions_normalize() AS counts",
      );
      expect(result.rows[0].counts).toEqual({
        rewritten: 0,
        merged: 0,
        unreadable: 1,
      });
      const privileges = await reader.query(
        "SELECT role, has_function_privilege(role,'public.mail_suppression_key(text)','EXECUTE') AS lookup, has_function_privilege(role,'private.mail_suppressions_normalize()','EXECUTE') AS rewrite FROM unnest(ARRAY['postgres','anon','authenticated','service_role']) AS role",
      );
      expect(privileges.rows).toEqual([
        { role: "postgres", lookup: true, rewrite: true },
        { role: "anon", lookup: false, rewrite: false },
        { role: "authenticated", lookup: false, rewrite: false },
        { role: "service_role", lookup: true, rewrite: false },
      ]);
      run(...fileArgs(expand + 1, expand + 2));
      expect(await rows()).toEqual(migrated);
      for (const [email, messageType] of [
        ["one@example.invalid", "transactional"],
        ["two@example.invalid", "transactional"],
        ["first@example.invalid", "marketing"],
      ] as const) {
        const answer = await evaluateEmailConsentRecord({
          supabaseAdmin: serviceClient(databaseUrl) as never,
          tenantId: a,
          email,
          messageType,
        });
        expect(answer).toMatchObject({ allowed: false, reason: "suppressed" });
      }
    } finally {
      await locker.end();
      await reader.end();
    }
  },
);

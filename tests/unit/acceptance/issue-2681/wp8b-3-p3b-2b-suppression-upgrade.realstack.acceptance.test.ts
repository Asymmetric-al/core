import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";

import { evaluateEmailConsentRecord } from "../../../../packages/api/src/email/consent";
import { openMailReplay } from "./wp8b-mail-migration-replay";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  receiptClient,
  registerMailGuard,
  serviceClient,
} from "./wp8b-3-p3-harness";
import { readRow, readRows } from "./postgres-result";

const expand = "20261218010000_wp8b_3_p3b_2b_event_path.sql";
let replay: Awaited<ReturnType<typeof openMailReplay>>;

beforeAll(async () => {
  if (ADMIN_URL) {
    replay = await openMailReplay(ADMIN_URL, expand);
  }
}, 240_000);

afterAll(async () => {
  await replay?.close();
});

registerMailGuard();

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migration job supplies its database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

test.runIf(ADMIN_URL)(
  "the first event-path migration commits all readable suppressions together",
  async () => {
    const locker = new Client({ connectionString: replay.url });
    const reader = new Client({ connectionString: replay.url });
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
          "INSERT INTO public.email_suppressions(tenant_id,email,suppression_type,source,reason) VALUES ($1,$2,$3,'resend','original reason')",
          row,
        );
      }

      const snapshot = async () =>
        readRows(
          (
            await reader.query(
              "SELECT to_jsonb(s) AS row FROM public.email_suppressions s ORDER BY id",
            )
          ).rows,
        );

      const original = await snapshot();
      expect(original).toHaveLength(legacy.length);
      await locker.query("BEGIN");
      await locker.query(
        "SELECT id FROM public.email_suppressions WHERE tenant_id=$1 AND email=$2 FOR UPDATE",
        [a, "TWO@example.invalid"],
      );

      try {
        expect(() => replay.apply(expand)).toThrow(/lock timeout/i);

        const assertUnchanged = async () => {
          const state = await reader.query(
            "SELECT to_regclass('private.mail_event_holds') AS deployed, count(*)::int AS rows FROM public.email_suppressions",
          );

          expect(state.rows[0]).toMatchObject({
            deployed: null,
            rows: legacy.length,
          });
          await expect(snapshot()).resolves.toEqual(original);
        };

        for (const change of [
          "email='altered@example.invalid'",
          "id=gen_random_uuid()",
          "reason='changed reason'",
        ]) {
          await reader.query("BEGIN");

          try {
            const mutation = await reader.query(
              `UPDATE public.email_suppressions SET ${change} WHERE tenant_id=$1 AND email='ONE@example.invalid' AND suppression_type='manual' RETURNING id`,
              [a],
            );

            expect(mutation.rowCount).toBe(1);
            await expect(assertUnchanged()).rejects.toMatchObject({
              name: "AssertionError",
            });
          } finally {
            await reader.query("ROLLBACK");
          }
        }

        await assertUnchanged();
      } finally {
        await locker.query("ROLLBACK");
      }

      replay.apply(expand);

      const rows = async () =>
        readRows(
          (
            await reader.query(
              "SELECT tenant_id,email,suppression_type FROM public.email_suppressions ORDER BY tenant_id,email,suppression_type",
            )
          ).rows,
        );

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

      expect(readRow(result.rows[0]).counts).toEqual({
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
      replay.apply("20261218010100_wp8b_3_p3b_2b_event_path_contract.sql");
      await expect(rows()).resolves.toEqual(migrated);

      for (const [email, messageType] of [
        ["one@example.invalid", "transactional"],
        ["two@example.invalid", "transactional"],
        ["first@example.invalid", "marketing"],
      ] as const) {
        const answer = await evaluateEmailConsentRecord({
          supabaseAdmin: receiptClient(serviceClient(replay.url), "consent"),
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

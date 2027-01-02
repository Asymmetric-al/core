import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  TABLES,
  TOUCH,
  accountOf,
  agentProofBackward,
  exchangesBackward,
  agentProofForward,
  exchangesForward,
  backward,
  forward,
  limitStopBackward,
  limitStopForward,
  liveAgentBackward,
  liveAgentForward,
  one,
  organization,
  queueAuditBackward,
  queueAuditForward,
} from "./nhi-harness";

const NOTHING_LEFT = { tables: 0, functions: 0, columns: 0, index: true };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2310: who may own the tables, and how the migration goes back and forth",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const present = () =>
      one(
        db,
        `SELECT (SELECT count(*)::int FROM pg_class WHERE relnamespace = 'authz'::regnamespace
                    AND relkind = 'r' AND relname LIKE 'service_account%') AS tables,
                (SELECT count(*)::int FROM pg_proc WHERE pronamespace = 'authz'::regnamespace
                    AND proname LIKE '%service_account%') AS functions,
                (SELECT count(*)::int FROM pg_attribute WHERE attrelid = 'public.audit_logs'::regclass
                    AND attname = ANY ('{acted_by_agent,token_id,human_owner_id}') AND NOT attisdropped) AS columns,
                to_regclass('authz.memberships_mail_request_tenant_id') IS NOT NULL AS index`,
      );

    const catalog = async () =>
      readRows(
        (
          await db.query(
            `SELECT 'column' AS kind, a.attrelid::regclass || '.' || a.attname AS name,
                    concat_ws(' ', format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid)) AS text
               FROM pg_attribute AS a
               LEFT JOIN pg_attrdef AS d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
              WHERE a.attrelid = ANY ($1::regclass[]) AND a.attnum > 0 AND NOT a.attisdropped
             UNION ALL
             SELECT 'constraint', c.conname::text, pg_get_constraintdef(c.oid)
               FROM pg_constraint AS c WHERE c.conrelid = ANY ($1::regclass[])
             UNION ALL
             SELECT 'trigger', t.tgname::text, pg_get_triggerdef(t.oid)
               FROM pg_trigger AS t WHERE t.tgrelid = ANY ($1::regclass[]) AND NOT t.tgisinternal
             UNION ALL
             SELECT 'policy', p.polrelid::regclass || '.' || p.polname, concat_ws(' ', p.polcmd, p.polroles::regrole[],
                    pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid))
               FROM pg_policy AS p WHERE p.polrelid = ANY ($1::regclass[])
             UNION ALL
             SELECT 'column grants', a.attrelid::regclass || '.' || a.attname, a.attacl::text
               FROM pg_attribute AS a WHERE a.attrelid = ANY ($1::regclass[]) AND a.attacl IS NOT NULL
             UNION ALL
             SELECT 'grants', c.oid::regclass::text, concat_ws(' ', c.relacl::text, c.relrowsecurity, c.relforcerowsecurity)
               FROM pg_class AS c WHERE c.oid = ANY ($1::regclass[])
              ORDER BY 1, 2`,
            [`{${[...TABLES, "public.audit_logs"].join(",")}}`],
          )
        ).rows,
      );

    it("belong to a role that bypasses row security", async () => {
      const { rows } = await db.query(
        `SELECT r.rolname::text AS owner, r.rolsuper OR r.rolbypassrls AS bypasses
           FROM pg_roles AS r
          WHERE r.oid IN (SELECT c.relowner FROM pg_class AS c WHERE c.oid = ANY ($1::regclass[])
                          UNION ALL SELECT p.proowner FROM pg_proc AS p WHERE p.oid = $2::regprocedure)`,
        [`{${TABLES.join(",")}}`, TOUCH],
      );

      expect(readRows(rows)).toEqual([{ owner: "postgres", bypasses: true }]);
    });

    it("are refused to a role that does not, before anything is made", () =>
      inTx(db, async () => {
        const weak = `al2310_${randomUUID().slice(0, 8)}`;
        await db.query(exchangesBackward());
        await db.query(agentProofBackward());
        await db.query(queueAuditBackward());
        await db.query(limitStopBackward());
        await db.query(liveAgentBackward());
        await db.query(backward());
        await db.query(
          `CREATE ROLE ${weak} NOLOGIN NOSUPERUSER NOBYPASSRLS;
           GRANT USAGE, CREATE ON SCHEMA authz TO ${weak};`,
        );
        await role(db, weak);

        const refused = await attempt(db, forward());
        expect(refused).toMatchObject({ ok: false, code: "42501" });

        for (const table of TABLES) {
          expect(refused.message).toContain(table);
        }

        await role(db, null);
        await expect(present()).resolves.toEqual(NOTHING_LEFT);
      }));

    it("go away with the rollback and come back the same, leaving the memberships index alone", () =>
      inTx(db, async () => {
        await db.query("SET LOCAL search_path = ''");
        const before = await catalog();
        await db.query(exchangesBackward());
        await db.query(agentProofBackward());
        await db.query(queueAuditBackward());
        await db.query(limitStopBackward());
        await db.query(liveAgentBackward());
        await db.query(backward());
        await expect(present()).resolves.toEqual(NOTHING_LEFT);
        await db.query(forward());
        await db.query(liveAgentForward());
        await db.query(limitStopForward());
        await db.query(queueAuditForward());
        await db.query(agentProofForward());
        await db.query(exchangesForward());
        await expect(catalog()).resolves.toEqual(before);
      }));

    it("stop a second run at the first table", () =>
      inTx(db, async () => {
        await expect(attempt(db, forward())).resolves.toMatchObject({
          ok: false,
          code: "42P07",
        });
      }));

    describe("while other work goes on", () => {
      const other = new Client({ connectionString: ADMIN_URL });

      beforeAll(() => other.connect());

      afterAll(() => other.end());

      it("the rollback waits for the audit log before it holds anything a request reads", () =>
        inTx(db, async () => {
          await inTx(other, async () => {
            const waiting = await pidOf(db);
            await other.query(
              "LOCK TABLE public.audit_logs IN ROW EXCLUSIVE MODE",
            );

            const answer = launch(db, backward());
            await expect(blockedBy(other, waiting)).resolves.toBe(true);

            const { rows } = await other.query(
              `SELECT relation::regclass::text AS table, granted
                 FROM pg_locks
                WHERE pid = $1 AND mode = 'AccessExclusiveLock' AND locktype = 'relation'
                ORDER BY 1`,
              [waiting],
            );

            await other.query("SELECT pg_cancel_backend($1)", [waiting]);
            await expect(answer).resolves.toMatchObject({ code: "57014" });
            expect(readRows(rows)).toEqual([
              { table: "audit_logs", granted: false },
              {
                table: "authz.service_account_capability_grants",
                granted: true,
              },
              { table: "authz.service_accounts", granted: true },
            ]);
          });
        }));

      it.each(["public.tenants", "authz.memberships"])(
        "the rollback stops at once, and changes nothing, while %s is in use",
        async (table) => {
          await inTx(db, async () => {
            await inTx(other, async () => {
              await other.query(`LOCK TABLE ${table} IN ACCESS SHARE MODE`);
              const { code, message } = await attempt(db, backward());
              expect(code).toBe("55P03");
              expect(message).toContain("could not obtain lock");
              await expect(present()).resolves.toMatchObject({
                tables: 2,
                columns: 3,
              });
            });
          });
        },
      );
    });

    it("stay while an account exists", () =>
      inTx(db, async () => {
        const { owner } = await organization(db);
        await accountOf(db, owner);
        await expect(attempt(db, backward())).resolves.toMatchObject({
          ok: false,
          code: "23514",
        });
      }));

    it.each(["acted_by_agent", "token_id", "human_owner_id"])(
      "stay while an audit record holds %s",
      async (column) =>
        await inTx(db, async () => {
          const { tenant } = await organization(db);
          await db.query(exchangesBackward());
          await db.query(agentProofBackward());
          await db.query(queueAuditBackward());
          await db.query(
            `INSERT INTO public.audit_logs (tenant_id, action, resource_type, ${column})
             VALUES ($1, 'al2310.tried', 'task', gen_random_uuid())`,
            [tenant],
          );
          await expect(attempt(db, backward())).resolves.toMatchObject({
            ok: false,
            code: "23514",
          });
        }),
    );
  },
);

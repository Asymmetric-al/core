import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  enterAs,
  inTx,
  role,
} from "../issue-2681/wp8a-rest1-harness";
import { endAssignment } from "../issue-3581/assignment-legal-entities-harness";
import {
  accountOf,
  agentProofBackward,
  exchangesBackward,
  backward,
  forward,
  limitStopBackward,
  liveAgentBackward,
  memberOf,
  one,
  organization,
  queueAuditBackward,
} from "./nhi-harness";

const TRY_TO_RECORD =
  "INSERT INTO public.audit_logs (tenant_id, action, resource_type) VALUES ($1, 'al2310.tried', 'task')";

const COLUMNS = ["acted_by_agent", "human_owner_id", "token_id"];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2310: the audit log can say which agent acted, and for whom",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const auditOf = async (
      tenant: string,
      agent: { account: string; token: string; owner: string },
    ) => {
      await db.query("SELECT private.name_agent_for_audit($1, $2, $3)", [
        agent.account,
        agent.token,
        agent.owner,
      ]);

      return await attempt(db, TRY_TO_RECORD, [tenant]);
    };

    it("adds three empty columns without a default, a key or a check", async () => {
      const { rows } = await db.query(
        `SELECT a.attname::text AS column, format_type(a.atttypid, a.atttypmod) AS type,
                a.attnotnull AS required, a.atthasdef AS has_default, a.attacl IS NOT NULL AS own_grant,
                EXISTS (SELECT 1 FROM pg_constraint AS c
                         WHERE c.conrelid = a.attrelid AND a.attnum = ANY (c.conkey)) AS constrained
           FROM pg_attribute AS a
          WHERE a.attrelid = 'public.audit_logs'::regclass AND a.attname = ANY ($1::text[])
          ORDER BY a.attname COLLATE "C"`,
        [COLUMNS],
      );

      expect(readRows(rows)).toEqual(
        COLUMNS.map((column) => ({
          column,
          type: "uuid",
          required: false,
          has_default: false,
          own_grant: false,
          constrained: false,
        })),
      );
    });

    it("neither rewrites the table nor changes a row that was there", () =>
      inTx(db, async () => {
        const { tenant, admin, owner } = await organization(db);
        await db.query(exchangesBackward());
        await db.query(agentProofBackward());
        await db.query(queueAuditBackward());
        await db.query(limitStopBackward());
        await db.query(liveAgentBackward());
        await db.query(backward());
        await endAssignment(db, admin, owner.assignment);

        const before = await one(
          db,
          `SELECT pg_relation_filenode('public.audit_logs') AS file,
                  (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM public.audit_logs AS a WHERE a.tenant_id = $1) AS rows`,
          [tenant],
        );

        await db.query(forward());

        const after = await one(
          db,
          `SELECT pg_relation_filenode('public.audit_logs') AS file,
                  (SELECT jsonb_agg(to_jsonb(a) - $2::text[] ORDER BY a.id) FROM public.audit_logs AS a WHERE a.tenant_id = $1) AS rows`,
          [tenant, COLUMNS],
        );

        expect(before.rows).toHaveLength(1);
        expect(after).toEqual(before);
      }));

    it("is written by the trigger alone, and a command that names no agent leaves them empty", () =>
      inTx(db, async () => {
        const { rows } = await db.query(
          "SELECT p.oid::regprocedure::text AS writer FROM pg_proc AS p WHERE p.prosrc ~ 'acted_by_agent|human_owner_id'",
        );

        expect(readRows(rows)).toEqual([
          { writer: "private.fill_audit_agent()" },
        ]);

        const { tenant, admin, owner } = await organization(db);
        await endAssignment(db, admin, owner.assignment);
        await expect(
          one(
            db,
            `SELECT count(*)::int AS rows, count(acted_by_agent)::int AS agents,
                    count(token_id)::int AS tokens, count(human_owner_id)::int AS owners
               FROM public.audit_logs WHERE tenant_id = $1`,
            [tenant],
          ),
        ).resolves.toEqual({ rows: 1, agents: 0, tokens: 0, owners: 0 });
      }));

    it("can be read by the server only, not by a signed-in person of any kind", () =>
      inTx(db, async () => {
        const north = await organization(db);
        const south = await organization(db);
        const donor = await memberOf(db, north.tenant, "donor");
        const missionary = await memberOf(db, north.tenant, "missionary");

        const agent = {
          account: await accountOf(db, north.owner),
          token: randomUUID(),
          owner: north.owner.user,
        };

        await enterAs(db, "tenant_guard", north.tenant);
        await expect(auditOf(north.tenant, agent)).resolves.toMatchObject({
          ok: true,
        });

        const sql =
          "SELECT acted_by_agent, token_id, human_owner_id FROM public.audit_logs WHERE action = 'al2310.tried'";

        await enterAs(db, "service_role", north.tenant);
        await expect(attempt(db, sql)).resolves.toEqual({
          ok: true,
          rows: [
            {
              acted_by_agent: agent.account,
              token_id: agent.token,
              human_owner_id: agent.owner,
            },
          ],
        });

        for (const who of [
          north.owner,
          north.admin,
          south.admin,
          donor,
          missionary,
        ]) {
          await expect(asCaller(db, who, sql)).resolves.toMatchObject({
            code: "42501",
          });
        }

        await enterAs(db, "anon", north.tenant);
        await expect(
          attempt(db, "SELECT acted_by_agent FROM public.audit_logs"),
        ).resolves.toMatchObject({ code: "42501" });
      }));

    it("lets a signed-in person neither write nor change them; only the guard writes, in its own organization", () =>
      inTx(db, async () => {
        const north = await organization(db);
        const south = await organization(db);

        const agent = {
          account: await accountOf(db, north.owner),
          token: randomUUID(),
          owner: north.owner.user,
        };

        for (const sql of [
          "INSERT INTO public.audit_logs (action, resource_type, acted_by_agent) VALUES ('x', 'y', gen_random_uuid())",
          "UPDATE public.audit_logs SET human_owner_id = gen_random_uuid()",
        ]) {
          await expect(asCaller(db, north.admin, sql)).resolves.toMatchObject({
            code: "42501",
          });
        }

        await enterAs(db, "tenant_guard", north.tenant);
        await expect(
          attempt(db, TRY_TO_RECORD, [south.tenant]),
        ).resolves.toMatchObject({
          code: "42501",
          message:
            'new row violates row-level security policy for table "audit_logs"',
        });
        await expect(auditOf(north.tenant, agent)).resolves.toMatchObject({
          ok: true,
        });
        await expect(auditOf(south.tenant, agent)).resolves.toMatchObject({
          code: "42501",
        });
        await expect(
          attempt(db, "UPDATE public.audit_logs SET acted_by_agent = NULL"),
        ).resolves.toMatchObject({ code: "42501" });
      }));

    it("keeps the record of what an agent did after the agent ended", () =>
      inTx(db, async () => {
        const { tenant, owner } = await organization(db);
        const account = await accountOf(db, owner);
        await enterAs(db, "tenant_guard", tenant);
        await auditOf(tenant, {
          account,
          token: randomUUID(),
          owner: owner.user,
        });
        await role(db, null);
        await db.query("DELETE FROM authz.service_accounts WHERE id = $1", [
          account,
        ]);
        await expect(
          one(
            db,
            "SELECT acted_by_agent, human_owner_id FROM public.audit_logs WHERE tenant_id = $1",
            [tenant],
          ),
        ).resolves.toEqual({
          acted_by_agent: account,
          human_owner_id: owner.user,
        });
      }));
  },
);

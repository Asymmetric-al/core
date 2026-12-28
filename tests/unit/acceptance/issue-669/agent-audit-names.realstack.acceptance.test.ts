import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  enterAs,
  inTx,
  outcomeOf,
  role,
} from "../issue-2681/wp8a-rest1-harness";
import { endAssignment } from "../issue-3581/assignment-legal-entities-harness";
import { administrators, made } from "./agent-commands-harness";
import { EXCHANGE_ENTRIES } from "./agent-reach";
import { BEGIN_AGENT_COMMAND } from "./agent-proof-harness";
import {
  agentProofBackward,
  exchangesBackward,
  agentProofForward,
  exchangesForward,
  one,
  organization,
  queueAuditBackward,
  queueAuditForward,
} from "./nhi-harness";

const NAME = "SELECT private.name_agent_for_audit($1, $2, $3)";

const RECORD =
  "INSERT INTO public.audit_logs (tenant_id, action, resource_type) VALUES ($1, 'al2898.tried', 'task')";

const BY_HAND = `INSERT INTO public.audit_logs
    (tenant_id, action, resource_type, acted_by_agent, token_id, human_owner_id)
  VALUES ($1, 'al2898.tried', 'task', gen_random_uuid(), gen_random_uuid(), gen_random_uuid())`;

const FOR_MEMBERS =
  "  PERFORM private.hold_agent_work_for_members(v_ctx.tenant_id);\n";

const ADDED = [
  [
    "private.lock_tenant(uuid)",
    "  SELECT private.hold_agent_work_for_organization(p_tenant_id);\n",
  ],
  ["tenant_guard.revoke_membership(uuid,uuid,text)", FOR_MEMBERS],
  [
    "tenant_guard.set_assignment_legal_entity(uuid,uuid,text,uuid,boolean,text)",
    FOR_MEMBERS,
  ],
  [
    "tenant_guard.change_membership_role(uuid,uuid,text,text,boolean,text,timestamp with time zone)",
    `
           OR (m.role = v_role
               AND m.staff_role IS NOT DISTINCT FROM v_staff
               AND m.user_id = (SELECT t.user_id
                                  FROM authz.memberships AS t
                                 WHERE t.tenant_id = v_ctx.tenant_id
                                   AND t.id = p_membership_id))`,
  ],
] as const;

const NOBODY = { agent: null, token: null, owner: null };

const FOREIGN_ROW = {
  ok: false,
  code: "42501",
  message: "An agent's audit row belongs to the organization it works in",
};

const agentOf = () => ({
  agent: randomUUID(),
  token: randomUUID(),
  owner: randomUUID(),
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2898: the database itself writes which agent acted into the audit log",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const name = async ({ agent, token, owner }: ReturnType<typeof agentOf>) =>
      await db.query(NAME, [agent, token, owner]);

    const recorded = async (tenant: string | null, action = "al2898.tried") => {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT acted_by_agent AS agent, token_id AS token, human_owner_id AS owner
           FROM public.audit_logs
          WHERE tenant_id IS NOT DISTINCT FROM $1 AND action = $2`,
        [tenant, action],
      );

      return readRows(rows);
    };

    it("leaves the row of a person's command empty", () =>
      inTx(db, async () => {
        const { anna, ben, tenant } = await administrators(db);
        await made(db, anna);
        await endAssignment(db, ben, anna.assignment);

        for (const action of [
          "agent_made",
          "membership_revoked",
          "agent_stopped",
        ]) {
          await expect(recorded(tenant, action)).resolves.toEqual([NOBODY]);
        }
      }));

    it("leaves the row of a worker empty", () =>
      inTx(db, async () => {
        const { tenant } = await organization(db);
        await enterAs(db, "tenant_guard", tenant);
        await db.query(RECORD, [tenant]);
        await expect(recorded(tenant)).resolves.toEqual([NOBODY]);
      }));

    it("lets the service key write a row of no organization, as the ledger of operators' codes does", () =>
      inTx(db, async () => {
        await db.query("GRANT INSERT ON public.audit_logs TO service_role");
        await db.query("DELETE FROM public.audit_logs WHERE tenant_id IS NULL");
        await role(db, "service_role");
        await db.query(
          `INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, details, ip_address)
           VALUES (NULL, gen_random_uuid(), 'al2898.tried', 'operator_mfa', '{}', '192.0.2.0/24')`,
        );
        await expect(recorded(null)).resolves.toEqual([NOBODY]);
      }));

    it.each(["tenant_guard", "service_role", null])(
      "drops an agent that %s names by hand",
      (writer) =>
        inTx(db, async () => {
          const { tenant } = await organization(db);
          await db.query("GRANT INSERT ON public.audit_logs TO service_role");
          await (writer === null
            ? role(db, null)
            : enterAs(db, writer, tenant));
          await db.query(BY_HAND, [tenant]);
          await expect(recorded(tenant)).resolves.toEqual([NOBODY]);
        }),
    );

    it("writes the named agent into every row of the transaction, whatever the row says", () =>
      inTx(db, async () => {
        const { tenant } = await organization(db);
        const agent = agentOf();
        await enterAs(db, "tenant_guard", tenant);
        await name(agent);
        await db.query(RECORD, [tenant]);
        await db.query(BY_HAND, [tenant]);
        await expect(recorded(tenant)).resolves.toEqual([agent, agent]);
      }));

    it("refuses an agent's row of another organization, of none, and before one is entered", () =>
      inTx(db, async () => {
        const north = await organization(db);
        const south = await organization(db);
        await enterAs(db, "tenant_guard", north.tenant);
        await name(agentOf());
        await role(db, null);

        for (const tenant of [south.tenant, null]) {
          await expect(attempt(db, RECORD, [tenant])).resolves.toMatchObject(
            FOREIGN_ROW,
          );
        }

        await expect(
          attempt(db, RECORD, [north.tenant]),
        ).resolves.toMatchObject({ ok: true });
        await db.query("SELECT set_config('app.current_tenant_id', '', true)");

        for (const tenant of [north.tenant, null]) {
          await expect(attempt(db, RECORD, [tenant])).resolves.toMatchObject(
            FOREIGN_ROW,
          );
        }
      }));

    it("names all three or none", () =>
      inTx(db, async () => {
        const { tenant } = await organization(db);
        const { agent, token, owner } = agentOf();
        await enterAs(db, "tenant_guard", tenant);

        for (const names of [
          [null, token, owner],
          [agent, null, owner],
          [agent, token, null],
        ]) {
          await expect(attempt(db, NAME, names)).resolves.toMatchObject({
            ok: false,
            code: "22004",
          });
        }

        await db.query(RECORD, [tenant]);
        await expect(recorded(tenant)).resolves.toEqual([NOBODY]);
      }));

    it("forgets the agent when the transaction ends, on the same connection", async () => {
      await db.query("BEGIN");
      await name(agentOf());
      await db.query("COMMIT");

      await inTx(db, async () => {
        const { tenant } = await organization(db);
        await enterAs(db, "tenant_guard", tenant);
        await db.query(RECORD, [tenant]);
        await expect(recorded(tenant)).resolves.toEqual([NOBODY]);
      });
    });

    it("lets only the guard name an agent, and nobody run the trigger's function", () =>
      inTx(db, async () => {
        const { admin, tenant } = await organization(db);

        const { rows } = await db.query(
          `SELECT f.name, p.prosecdef AS definer, p.proowner::regrole::text AS owner,
                  ARRAY(SELECT r.name FROM unnest('{anon,authenticated,service_role,tenant_guard}'::text[]) AS r(name)
                         WHERE has_function_privilege(r.name, p.oid, 'EXECUTE') ORDER BY 1) AS runs
             FROM unnest('{private.fill_audit_agent(),"private.name_agent_for_audit(uuid,uuid,uuid)"}'::text[]) AS f(name)
             JOIN pg_proc AS p ON p.oid = f.name::regprocedure
            ORDER BY f.name`,
        );

        expect(readRows(rows)).toEqual([
          {
            name: "private.fill_audit_agent()",
            definer: false,
            owner: "postgres",
            runs: [],
          },
          {
            name: "private.name_agent_for_audit(uuid,uuid,uuid)",
            definer: false,
            owner: "postgres",
            runs: ["tenant_guard"],
          },
        ]);

        await expect(
          one(
            db,
            `SELECT tgenabled::text AS enabled, pg_get_triggerdef(oid) AS text
               FROM pg_trigger
              WHERE tgrelid = 'public.audit_logs'::regclass AND tgname = 'audit_logs_fill_agent'`,
          ),
        ).resolves.toEqual({
          enabled: "O",
          text: "CREATE TRIGGER audit_logs_fill_agent BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION private.fill_audit_agent()",
        });

        const { agent, token, owner } = agentOf();
        await expect(
          asCaller(db, admin, NAME, [agent, token, owner]),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
        await enterAs(db, "service_role", tenant);
        await expect(
          attempt(db, NAME, [agent, token, owner]),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
      }));

    it("goes back to the earlier functions and forward again, and keeps what the log says", () =>
      inTx(db, async () => {
        const { anna, ben, tenant } = await administrators(db);
        const agent = agentOf();
        await enterAs(db, "tenant_guard", tenant);
        await name(agent);
        await db.query(RECORD, [tenant]);

        const functions = async () => {
          await role(db, null);

          const { rows } = await db.query(
            `SELECT p.oid::regprocedure::text AS name, pg_get_functiondef(p.oid) AS text,
                    p.proowner::regrole::text AS owner, p.proacl::text AS grants,
                    obj_description(p.oid, 'pg_proc') AS comment
               FROM pg_proc AS p
              WHERE p.prosrc ~ 'agent_work|app\\.agent_id'
                 OR p.oid::regprocedure::text ~ '^(private\\.lock_tenant|tenant_guard\\.(change_membership_role|revoke_membership|set_assignment_legal_entity|lock_live_agent))\\('
              ORDER BY 1`,
          );

          return readRows(rows);
        };

        await role(db, null);
        await db.query(exchangesBackward());
        await db.query(agentProofBackward());
        const after = await functions();
        await db.query(queueAuditBackward());
        const before = await functions();

        const changed = after
          .filter(
            ({ name: called, text }) =>
              before.find((old) => old.name === called)?.text !== text,
          )
          .map(({ name: called }) => called);

        expect(changed).toEqual([
          "private.fill_audit_agent()",
          "private.hold_agent_work_for_members(uuid)",
          "private.hold_agent_work_for_organization(uuid)",
          "private.lock_tenant(uuid)",
          "private.name_agent_for_audit(uuid,uuid,uuid)",
          "private.share_agent_work(uuid)",
          "tenant_guard.change_membership_role(uuid,uuid,text,text,boolean,text,timestamp with time zone)",
          "tenant_guard.revoke_membership(uuid,uuid,text)",
          "tenant_guard.set_assignment_legal_entity(uuid,uuid,text,uuid,boolean,text)",
        ]);

        for (const [called, added] of ADDED) {
          const text = readText(
            after.find((entry) => entry.name === called)?.text,
          );

          expect(text.split(added)).toHaveLength(2);
          expect(text.replace(added, "")).toBe(
            before.find((entry) => entry.name === called)?.text,
          );
        }

        expect(
          before.map(({ name: called, owner, grants }) => [
            called,
            owner,
            grants,
          ]),
        ).toEqual(
          after
            .filter(({ name: called }) =>
              before.some((old) => old.name === called),
            )
            .map(({ name: called, owner, grants }) => [called, owner, grants]),
        );
        await expect(recorded(tenant)).resolves.toEqual([agent]);

        await db.query(queueAuditForward());
        await expect(functions()).resolves.toEqual(after);
        await db.query(agentProofForward());
        await db.query(exchangesForward());
        await role(db, null);
        outcomeOf(
          await asCaller(
            db,
            ben,
            "SELECT public.revoke_membership($1, $2, 'Leaves the team') AS r",
            [tenant, anna.assignment],
          ),
        );
      }));

    it("is asked only by the opening, request counter and credential commands", async () => {
      const { rows } = await db.query(
        "SELECT oid::regprocedure::text AS caller FROM pg_proc WHERE prosrc ~ 'name_agent_for_audit' OR (prosrc ~ 'app\\.agent_' AND proname NOT IN ('name_agent_for_audit', 'fill_audit_agent')) ORDER BY proname",
      );

      expect(
        readRows(rows)
          .map(({ caller }) => readText(caller))
          .toSorted(),
      ).toEqual(
        [
          BEGIN_AGENT_COMMAND,
          "tenant_guard.take_agent_request(uuid,bytea,text)",
          ...EXCHANGE_ENTRIES,
        ].toSorted(),
      );
    });
  },
);

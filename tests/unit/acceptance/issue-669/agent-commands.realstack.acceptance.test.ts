import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { AGENT_CAPABILITIES } from "../../../../packages/auth/capabilities";
import { readRow, readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  enterAs,
  inTx,
  outcomeOf,
  role,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import {
  LENDABLE,
  LIVE,
  administrators,
  agentAudits,
  agentRow,
  asStaleCaller,
  changeRole,
  grantRows,
  inDays,
  insertLiveAgents,
  listAgents,
  made,
  makeAgent,
  makeCall,
  setRights,
  stopAgent,
  stoppedBy,
} from "./agent-commands-harness";
import type { NewAgent } from "./agent-commands-harness";
import { accountOf, grantTo, one } from "./nhi-harness";

const COMMANDS = [
  "make_agent(uuid,uuid,text,text[],timestamp with time zone)",
  "set_agent_rights(uuid,uuid,text[],timestamp with time zone,timestamp with time zone)",
  "stop_agent(uuid,uuid,text)",
  "list_agents(uuid,boolean,timestamp with time zone,uuid)",
];

const NOT_HELD_COMMAND = {
  ok: false,
  code: "42501",
  message:
    "tenant_guard: the selected assignment does not hold the capability this command requires",
};

const FRESH_PROOF = {
  ok: false,
  code: "42501",
  hint: "FRESH_PROOF_REQUIRED",
};

const ID_TAKEN = {
  ok: false,
  code: "23505",
  message: "An agent cannot be made with this id; try again with a new one",
  hint: "AGENT_ID_TAKEN",
};

const NO_AGENT = {
  ok: false,
  code: "P0002",
  message: "No agent with that id in this organization",
};

const ANY_TEXT: unknown = expect.any(String);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2310: an administrator makes an agent, limits it and stops it",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    describe("the rights an agent may be given", () => {
      it("are the same list in the database and in the app", async () => {
        const { listed } = await one(
          db,
          "SELECT authz.agent_capabilities() AS listed",
        );

        expect(listed).toEqual([...AGENT_CAPABILITIES]);
      });

      it("can be read by the guard and by nobody else", async () => {
        await expect(
          one(
            db,
            `SELECT ARRAY(SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                            FROM aclexplode(p.proacl) AS a ORDER BY 1) AS holders
               FROM pg_proc AS p WHERE p.oid = 'authz.agent_capabilities()'::regprocedure`,
          ),
        ).resolves.toEqual({ holders: ["postgres", "tenant_guard"] });
      });
    });

    it("gives the four commands to signed-in people only, through a wrapper that runs as the caller", async () => {
      const { rows } = await db.query(
        `SELECT n.nspname || '.' || p.proname AS command, p.proowner::regrole::text AS owner, p.prosecdef AS definer,
                p.proconfig AS config,
                ARRAY(SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                        FROM aclexplode(p.proacl) AS a WHERE a.grantee <> p.proowner) AS holders
           FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
          WHERE p.oid = ANY ($1::regprocedure[])
          ORDER BY 1`,
        [
          COMMANDS.flatMap((name) => [
            `public.${name}`,
            `tenant_guard.${name}`,
          ]),
        ],
      );

      const names = [
        "list_agents",
        "make_agent",
        "set_agent_rights",
        "stop_agent",
      ];

      const expected = (schema: string, owner: string, definer: boolean) =>
        names.map((name) => ({
          command: `${schema}.${name}`,
          owner,
          definer,
          config: ['search_path=""'],
          holders: ["authenticated"],
        }));

      expect(readRows(rows)).toEqual([
        ...expected("public", "postgres", false),
        ...expected("tenant_guard", "tenant_guard", true),
      ]);
    });

    describe("make_agent", () => {
      it("makes an agent of the caller's own assignment, with its rights, and records who did it", () =>
        inTx(db, async () => {
          const { anna, tenant } = await administrators(db);
          const end = inDays(90);

          const agent = await made(db, anna, {
            name: "  Books \n",
            expiresAt: end,
          });

          expect(agent).toMatchObject({
            changed: true,
            tenant_id: tenant,
            name: "Books",
            capabilities: [LENDABLE],
          });
          expect(Date.parse(String(agent.expires_at))).toBe(Date.parse(end));
          await expect(agentRow(db, agent.id)).resolves.toEqual(LIVE);
          await expect(
            one(
              db,
              "SELECT tenant_id, owner_membership_id, display_name FROM authz.service_accounts WHERE id = $1",
              [agent.id],
            ),
          ).resolves.toEqual({
            tenant_id: tenant,
            owner_membership_id: anna.assignment,
            display_name: "Books",
          });
          await expect(grantRows(db, agent.id)).resolves.toEqual([
            {
              capability: LENDABLE,
              giver: anna.assignment,
              expires_at: new Date(end),
            },
          ]);
          await expect(agentAudits(db, tenant)).resolves.toEqual([
            {
              user_id: anna.user,
              action: "agent_made",
              resource_type: "service_account",
              resource_id: agent.id,
              details: {
                assignment_id: anna.assignment,
                name: "Books",
                rights: {
                  capabilities: [LENDABLE],
                  expires_at: agent.expires_at,
                },
              },
              acted_by_agent: null,
              token_id: null,
              human_owner_id: null,
            },
          ]);
        }));

      it("makes an agent that can do nothing yet, and names a right once", () =>
        inTx(db, async () => {
          const { anna } = await administrators(db);

          const idle = await made(db, anna, {
            name: "Idle",
            capabilities: [],
            expiresAt: inDays(1),
          });

          expect(idle).toMatchObject({ capabilities: [], expires_at: null });
          await expect(grantRows(db, idle.id)).resolves.toEqual([]);

          await expect(
            made(db, anna, { capabilities: [LENDABLE, LENDABLE] }),
          ).resolves.toMatchObject({ capabilities: [LENDABLE] });
        }));

      it("asks for the right to manage members", () =>
        inTx(db, async () => {
          const { tenant } = await administrators(db);
          const finance = await staff(db, { tenant }, "finance");
          await expect(makeAgent(db, finance)).resolves.toMatchObject(
            NOT_HELD_COMMAND,
          );
        }));

      it("asks for fresh proof", () =>
        inTx(db, async () => {
          const { anna, tenant } = await administrators(db);
          const { sql, values } = makeCall(anna);
          await expect(
            asStaleCaller(db, anna, sql, values),
          ).resolves.toMatchObject(FRESH_PROOF);
          await expect(agentAudits(db, tenant)).resolves.toEqual([]);
        }));

      it.each<[string, NewAgent, { code: string; hint?: string }]>([
        [
          "a right that is not on the list, although the caller holds it",
          { capabilities: ["sites.manage"] },
          { code: "42501", hint: "AGENT_RIGHT_NOT_OFFERED" },
        ],
        [
          "a listed right beside one that is not on the list",
          { capabilities: [LENDABLE, "people.manage_members"] },
          { code: "42501", hint: "AGENT_RIGHT_NOT_OFFERED" },
        ],
        ["no list of rights", { capabilities: null }, { code: "22023" }],
        [
          "an empty place in the list",
          { capabilities: [LENDABLE, null] },
          { code: "22023" },
        ],
        [
          "an end that has passed",
          { expiresAt: "2026-01-01T00:00:00Z" },
          { code: "22023", hint: "AGENT_END_NOT_LATER" },
        ],
        [
          "an end that never comes",
          { expiresAt: "infinity" },
          { code: "22023", hint: "AGENT_END_NOT_LATER" },
        ],
        ["no id", { id: null }, { code: "22004" }],
        ...[
          null,
          "",
          " \t\n",
          "\u00A0",
          "a".repeat(121),
          "Bo\noks",
          "Bo\u0007oks",
          "Books\u200B",
          "\u202EskooB",
          "\uFEFFBooks",
          "Bo\u200Eoks",
          "Bo\u2060oks",
          "Bo\u2066oks",
          "Bo\u061Coks",
          "\u00AD",
          "\u2800",
          "\u3164",
          "\uFE0F\u200D",
        ].map(
          (name) =>
            [
              `the name ${JSON.stringify(name)?.slice(0, 20)}`,
              { name },
              { code: "22023", hint: "AGENT_NAME_INVALID" },
            ] satisfies [string, NewAgent, { code: string; hint: string }],
        ),
      ])("refuses %s", (_, asked, refusal) =>
        inTx(db, async () => {
          const { anna, tenant } = await administrators(db);
          await expect(makeAgent(db, anna, asked)).resolves.toMatchObject({
            ok: false,
            ...refusal,
          });
          await expect(agentAudits(db, tenant)).resolves.toEqual([]);
        }),
      );

      it("takes a name of 120 characters, and letters of any language", () =>
        inTx(db, async () => {
          const { anna } = await administrators(db);

          for (const name of [
            "é".repeat(120),
            "کتاب‌ها",
            "帳簿 📚",
            "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645",
            "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}",
            "\u845B\u{E0100}\u57CE",
            "\u182D\u180B",
          ]) {
            await expect(made(db, anna, { name })).resolves.toMatchObject({
              name,
            });
          }
        }));

      it("refuses a listed right that the caller does not hold", () =>
        inTx(db, async () => {
          const { anna } = await administrators(db);
          await role(db, null);
          await db.query(
            `CREATE OR REPLACE FUNCTION authz.agent_capabilities() RETURNS text[] LANGUAGE sql IMMUTABLE
             SET search_path = '' AS $$ SELECT ARRAY['accounting.view', 'care.access'] $$`,
          );
          await expect(
            makeAgent(db, anna, { capabilities: ["care.access"] }),
          ).resolves.toMatchObject({
            ok: false,
            code: "42501",
            hint: "AGENT_RIGHT_NOT_HELD",
          });
        }));

      it("answers a second click with the same agent and records nothing more", () =>
        inTx(db, async () => {
          const { anna, tenant } = await administrators(db);
          const asked = { id: randomUUID(), expiresAt: inDays(90) };
          const first = await made(db, anna, asked);
          const second = await made(db, anna, asked);
          expect(second).toEqual({ ...first, changed: false });
          await expect(agentAudits(db, tenant)).resolves.toHaveLength(1);
        }));

      it("answers a second click for the fiftieth agent", () =>
        inTx(db, async () => {
          const { anna } = await administrators(db);
          await insertLiveAgents(db, anna, 49);
          const asked = { id: randomUUID() };
          await expect(made(db, anna, asked)).resolves.toMatchObject({
            changed: true,
          });
          await expect(made(db, anna, asked)).resolves.toMatchObject({
            changed: false,
          });
        }));

      it("gives one neutral refusal for an id that is used in any other way", () =>
        inTx(db, async () => {
          const { anna, ben } = await administrators(db);
          const elsewhere = await administrators(db);
          const foreign = await made(db, elsewhere.anna);
          const expiresAt = inDays(5);
          const own = await made(db, anna, { expiresAt });

          const stopped = await made(db, anna, { name: "Old" });
          outcomeOf(await stopAgent(db, anna, stopped.id));

          const tries = [
            [anna, { id: foreign.id, name: "New" }],
            [anna, { id: own.id, name: "Other name", expiresAt }],
            [anna, { id: own.id, capabilities: [] }],
            [anna, { id: own.id, expiresAt: inDays(6) }],
            [ben, { id: own.id, expiresAt }],
            [anna, { id: stopped.id, name: "Old" }],
          ] as const;

          for (const [who, asked] of tries) {
            await expect(makeAgent(db, who, asked)).resolves.toMatchObject(
              ID_TAKEN,
            );
          }

          await expect(agentRow(db, stopped.id)).resolves.toEqual(
            stoppedBy("person"),
          );
        }));

      it("never lets two live agents of an organization share a name, whatever its case, form, spacing or invisible characters", () =>
        inTx(db, async () => {
          const { anna, ben } = await administrators(db);
          const first = await made(db, anna, { name: "Café Books" });

          for (const name of [
            "Café Books",
            "CAFÉ BOOKS",
            "Cafe\u0301 books ",
            "Café  Books",
            "Café\u00A0Books",
            "Café Books\u200D",
            "Ca\u00ADfé Books",
          ]) {
            await expect(makeAgent(db, ben, { name })).resolves.toMatchObject({
              ok: false,
              code: "23505",
              hint: "AGENT_NAME_TAKEN",
            });
          }

          const elsewhere = await administrators(db);
          await made(db, elsewhere.anna, { name: "Café Books" });

          outcomeOf(await stopAgent(db, ben, first.id));
          await expect(
            made(db, ben, { name: "Café Books" }),
          ).resolves.toMatchObject({ changed: true });

          await role(db, null);
          await expect(
            attempt(
              db,
              "INSERT INTO authz.service_accounts (tenant_id, owner_membership_id, display_name) VALUES ($1, $2, U&'CAF\\00C9\\00A0 books\\200D')",
              [anna.tenant, anna.assignment],
            ),
          ).resolves.toMatchObject({
            code: "23505",
            constraint: "service_accounts_live_name_uq",
          });
        }));

      it("stops at 50 live agents and goes on when one is stopped", () =>
        inTx(db, async () => {
          const { anna, ben } = await administrators(db);
          const elsewhere = await administrators(db);
          await insertLiveAgents(db, elsewhere.anna, 50);
          const [first = ""] = await insertLiveAgents(db, anna, 49);
          await made(db, ben, { name: "Number 50" });

          await expect(
            makeAgent(db, anna, { name: "Number 51" }),
          ).resolves.toMatchObject({
            ok: false,
            code: "55000",
            hint: "AGENT_LIMIT_REACHED",
          });

          outcomeOf(await stopAgent(db, ben, first));
          await expect(
            made(db, anna, { name: "Number 51" }),
          ).resolves.toMatchObject({ changed: true });
        }));
    });

    describe("set_agent_rights", () => {
      it("replaces the whole set and its end, and records before and after", () =>
        inTx(db, async () => {
          const { anna, tenant } = await administrators(db);
          const agent = await made(db, anna, { expiresAt: inDays(90) });
          const end = inDays(30);

          const shorter = outcomeOf(
            await setRights(db, anna, agent.id, {
              expiresAt: end,
              version: agent.version,
            }),
          );

          expect(shorter).toMatchObject({
            changed: true,
            capabilities: [LENDABLE],
          });
          await expect(grantRows(db, agent.id)).resolves.toMatchObject([
            { expires_at: new Date(end) },
          ]);

          const none = outcomeOf(
            await setRights(db, anna, agent.id, {
              capabilities: [],
              version: String(shorter.updated_at),
            }),
          );

          expect(none).toMatchObject({ capabilities: [], expires_at: null });
          await expect(grantRows(db, agent.id)).resolves.toEqual([]);

          const audits = await agentAudits(db, tenant);

          expect(audits.map(({ action }) => action)).toEqual([
            "agent_made",
            "agent_rights_changed",
            "agent_rights_changed",
          ]);
          expect(audits.at(-1)).toMatchObject({
            user_id: anna.user,
            resource_id: agent.id,
            resource_type: "service_account",
            details: {
              assignment_id: anna.assignment,
              name: "Books",
              from: {
                capabilities: [LENDABLE],
                expires_at: shorter.expires_at,
              },
              to: { capabilities: [], expires_at: null },
            },
            acted_by_agent: null,
          });
          await expect(agentRow(db, agent.id)).resolves.toEqual(LIVE);
        }));

      it("answers changed: false for the same set, and records nothing", () =>
        inTx(db, async () => {
          const { anna, tenant } = await administrators(db);
          const agent = await made(db, anna);

          await expect(
            setRights(db, anna, agent.id, { version: agent.version }).then(
              outcomeOf,
            ),
          ).resolves.toMatchObject({
            changed: false,
            updated_at: agent.version,
          });
          await expect(agentAudits(db, tenant)).resolves.toHaveLength(1);
        }));

      it("belongs to the owner's assignment alone, not to another administrator and not to the same person's other team", () =>
        inTx(db, async () => {
          const { anna, ben, tenant } = await administrators(db);
          const agent = await made(db, anna);

          const other = await one(
            db,
            `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
             VALUES ($1, $2, 'staff', 'hr', true) RETURNING id`,
            [anna.user, tenant],
          );

          for (const who of [ben, { ...anna, assignment: String(other.id) }]) {
            await expect(
              setRights(db, who, agent.id, {
                capabilities: [],
                version: agent.version,
              }),
            ).resolves.toMatchObject({
              ok: false,
              code: "42501",
              message:
                "Only the person who made this agent, in the role they made it with, can change its rights",
              hint: "AGENT_NOT_YOURS",
            });
          }

          await expect(grantRows(db, agent.id)).resolves.toHaveLength(1);
        }));

      it("asks for the right to manage members, and for fresh proof", () =>
        inTx(db, async () => {
          const { anna, tenant } = await administrators(db);
          const agent = await made(db, anna);
          const finance = await staff(db, { tenant }, "finance");
          await expect(
            setRights(db, finance, agent.id, { version: agent.version }),
          ).resolves.toMatchObject(NOT_HELD_COMMAND);
          await expect(
            asStaleCaller(
              db,
              anna,
              "SELECT public.set_agent_rights($1, $2, '{}', NULL, $3)",
              [tenant, agent.id, agent.version],
            ),
          ).resolves.toMatchObject(FRESH_PROOF);
        }));

      it("refuses an old version, a missing one, a stopped agent and a right that is not on the list", () =>
        inTx(db, async () => {
          const { anna } = await administrators(db);
          const agent = await made(db, anna);

          const next = outcomeOf(
            await setRights(db, anna, agent.id, {
              expiresAt: inDays(1),
              version: agent.version,
            }),
          );

          const version = String(next.updated_at);
          await expect(
            setRights(db, anna, agent.id, {
              capabilities: [],
              version: agent.version,
            }),
          ).resolves.toMatchObject({ ok: false, code: "40001" });
          await expect(
            setRights(db, anna, agent.id, { version: null }),
          ).resolves.toMatchObject({ ok: false, code: "22004" });
          await expect(
            setRights(db, anna, null, { version }),
          ).resolves.toMatchObject({ ok: false, code: "22004" });
          await expect(
            setRights(db, anna, agent.id, {
              capabilities: ["accounting.release"],
              version,
            }),
          ).resolves.toMatchObject({
            ok: false,
            code: "42501",
            hint: "AGENT_RIGHT_NOT_OFFERED",
          });

          outcomeOf(await stopAgent(db, anna, agent.id));
          await expect(
            setRights(db, anna, agent.id, { capabilities: [], version }),
          ).resolves.toMatchObject({
            ok: false,
            code: "55000",
            hint: "AGENT_STOPPED",
          });
        }));
    });

    describe("stop_agent", () => {
      it("lets another administrator stop it, without fresh proof, and records the reason", () =>
        inTx(db, async () => {
          const { anna, ben, tenant } = await administrators(db);
          const agent = await made(db, anna);

          const answer = outcomeOf(
            await asStaleCaller(
              db,
              ben,
              "SELECT public.stop_agent($1, $2, ' Not needed ') AS r",
              [tenant, agent.id],
            ),
          );

          expect(answer).toMatchObject({
            changed: true,
            agent_id: agent.id,
            stop_cause: "person",
          });
          await expect(agentRow(db, agent.id)).resolves.toEqual(
            stoppedBy("person"),
          );
          expect((await agentAudits(db, tenant)).at(-1)).toEqual({
            user_id: ben.user,
            action: "agent_stopped",
            resource_type: "service_account",
            resource_id: agent.id,
            details: {
              reason: "Not needed",
              assignment_id: ben.assignment,
              name: "Books",
              owner_membership_id: anna.assignment,
              stop_cause: "person",
            },
            acted_by_agent: null,
            token_id: null,
            human_owner_id: null,
          });
        }));

      it("answers a second stop with changed: false and the first time, and records nothing", () =>
        inTx(db, async () => {
          const { anna, ben, tenant } = await administrators(db);
          const agent = await made(db, anna);
          const first = outcomeOf(await stopAgent(db, anna, agent.id));

          const second = outcomeOf(
            await stopAgent(db, ben, agent.id, { reason: "Again" }),
          );

          expect(second).toEqual({ ...first, changed: false });
          await expect(agentRow(db, agent.id)).resolves.toEqual(
            stoppedBy("person"),
          );
          const audits = await agentAudits(db, tenant);
          expect(audits).toHaveLength(2);
          expect(audits.at(-1)).toMatchObject({ details: { reason: null } });
        }));

      it("asks for the right to manage members, an id, and a reason that is not too long", () =>
        inTx(db, async () => {
          const { anna, tenant } = await administrators(db);
          const agent = await made(db, anna);
          const finance = await staff(db, { tenant }, "finance");
          await expect(stopAgent(db, finance, agent.id)).resolves.toMatchObject(
            NOT_HELD_COMMAND,
          );
          await expect(stopAgent(db, anna, null)).resolves.toMatchObject({
            ok: false,
            code: "22004",
          });
          await expect(
            stopAgent(db, anna, agent.id, { reason: "a".repeat(501) }),
          ).resolves.toMatchObject({ ok: false, code: "22023" });
          await expect(agentRow(db, agent.id)).resolves.toEqual(LIVE);
        }));

      it("is refused to someone who was an administrator and no longer is", () =>
        inTx(db, async () => {
          const { anna, ben } = await administrators(db);
          const agent = await made(db, anna);
          await changeRole(db, anna, ben.assignment, {
            staffRole: "finance",
            isAdmin: false,
          });
          await expect(stopAgent(db, ben, agent.id)).resolves.toMatchObject(
            NOT_HELD_COMMAND,
          );
          await expect(agentRow(db, agent.id)).resolves.toEqual(LIVE);
        }));

      it("is final, also for the tables' owner", () =>
        inTx(db, async () => {
          const { anna, tenant } = await administrators(db);
          const agent = await made(db, anna);
          outcomeOf(await stopAgent(db, anna, agent.id));

          const restart =
            "UPDATE authz.service_accounts SET is_active = true, stopped_at = NULL, stop_cause = NULL WHERE id = $1";

          await role(db, null);
          await expect(attempt(db, restart, [agent.id])).resolves.toMatchObject(
            {
              ok: false,
              code: "23514",
              message: "A stopped agent stays stopped; make a new one",
            },
          );
          await enterAs(db, "tenant_guard", tenant);
          await expect(attempt(db, restart, [agent.id])).resolves.toMatchObject(
            { ok: false, code: "23514" },
          );
        }));

      it.each([
        [
          "a stopped agent without a time",
          "is_active = false, stop_cause = 'person'",
        ],
        [
          "a stopped agent without a cause",
          "is_active = false, stopped_at = now()",
        ],
        ["a live agent with a time", "stopped_at = now()"],
        ["a live agent with a cause", "stop_cause = 'person'"],
        [
          "a cause that does not exist",
          "is_active = false, stopped_at = now(), stop_cause = 'bored'",
        ],
      ])("the table refuses %s", (_, change) =>
        inTx(db, async () => {
          const { anna } = await administrators(db);
          const agent = await accountOf(db, anna);
          await expect(
            attempt(
              db,
              `UPDATE authz.service_accounts SET ${change} WHERE id = $1`,
              [agent],
            ),
          ).resolves.toMatchObject({ ok: false, code: "23514" });
        }),
      );
    });

    describe("list_agents", () => {
      const page = async (...asked: Parameters<typeof listAgents>) => {
        const { agents, next } = outcomeOf(await listAgents(...asked));

        return {
          agents: readRows(Array.isArray(agents) ? agents : []),
          next,
        };
      };

      it("shows each agent with its owner, its rights and what became of it, and no credential field", () =>
        inTx(db, async () => {
          const { anna, ben, tenant } = await administrators(db);
          await role(db, null);
          await db.query(
            "UPDATE public.profiles SET display_name = 'Anna Admin' WHERE user_id = $1",
            [anna.user],
          );
          await db.query(
            "INSERT INTO public.profiles (id, user_id, display_name) SELECT $1, $1, 'Anna Admin' WHERE NOT EXISTS (SELECT 1 FROM public.profiles WHERE user_id = $1)",
            [anna.user],
          );

          const old = await made(db, anna, { name: "Old" });
          outcomeOf(await stopAgent(db, ben, old.id));
          const books = await made(db, anna, { expiresAt: inDays(90) });

          const { agents, next } = await page(db, ben);
          expect(next).toBeNull();
          expect(agents).toEqual([
            {
              agent_id: books.id,
              name: "Books",
              is_active: true,
              owner_membership_id: anna.assignment,
              owner_name: "Anna Admin",
              is_own: false,
              rights: [
                { capability: LENDABLE, offered: true, held_by_owner: true },
              ],
              expires_at: books.expires_at,
              made_at: ANY_TEXT,
              updated_at: books.version,
              stopped_at: null,
              stop_cause: null,
            },
            expect.objectContaining({
              agent_id: old.id,
              is_active: false,
              stop_cause: "person",
              stopped_at: ANY_TEXT,
              rights: [
                { capability: LENDABLE, offered: true, held_by_owner: true },
              ],
            }),
          ]);

          const own = await page(db, anna);
          expect(own.agents.map(({ is_own }) => is_own)).toEqual([true, true]);
          await expect(agentAudits(db, tenant)).resolves.toHaveLength(3);

          await made(db, ben, { name: "Ben's" });
          expect((await page(db, anna)).agents).toContainEqual(
            expect.objectContaining({ is_own: false, owner_name: null }),
          );
        }));

      it("says which right the owner no longer holds, and which one agents may no longer have", () =>
        inTx(db, async () => {
          const { anna, tenant } = await administrators(db);

          const hr = await one(
            db,
            `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role)
             VALUES ($1, $2, 'staff', 'hr') RETURNING id`,
            [anna.user, tenant],
          );

          const owner = { ...anna, assignment: String(hr.id) };
          const agent = await accountOf(db, owner);
          await grantTo(db, anna, agent, { capability: LENDABLE });
          await grantTo(db, anna, agent, { capability: "admin.crm.manage" });

          const { agents } = await page(db, anna);
          expect(readRow(agents[0]).rights).toEqual(
            [
              {
                capability: LENDABLE,
                offered: true,
                held_by_owner: false,
              },
              {
                capability: "admin.crm.manage",
                offered: false,
                held_by_owner: true,
              },
            ].toSorted((a, b) => (a.capability < b.capability ? -1 : 1)),
          );
        }));

      it("asks for the right to manage members and no fresh proof", () =>
        inTx(db, async () => {
          const { anna, tenant } = await administrators(db);
          const finance = await staff(db, { tenant }, "finance");
          await expect(listAgents(db, finance)).resolves.toMatchObject(
            NOT_HELD_COMMAND,
          );
          await expect(
            asStaleCaller(db, anna, "SELECT public.list_agents($1) AS r", [
              tenant,
            ]),
          ).resolves.toMatchObject({
            ok: true,
            rows: [{ r: { agents: [], next: null } }],
          });
        }));

      it("gives 50 at a time, live ones first and each group newest first, and every agent once", () =>
        inTx(db, async () => {
          const { anna, tenant } = await administrators(db);
          await insertLiveAgents(db, anna, 50);
          await db.query(
            `UPDATE authz.service_accounts
                SET created_at = now() - (substr(display_name, 7)::int / 5) * interval '1 day'
              WHERE tenant_id = $1`,
            [tenant],
          );
          await db.query(
            `INSERT INTO authz.service_accounts
               (tenant_id, owner_membership_id, display_name, is_active, stopped_at, stop_cause, created_at)
             SELECT $1, $2, 'Old ' || n, false, now(), 'person', now() + (n / 7) * interval '1 day'
               FROM generate_series(1, 70) AS n`,
            [tenant, anna.assignment],
          );

          const { rows } = await db.query(
            `SELECT id FROM authz.service_accounts WHERE tenant_id = $1
              ORDER BY is_active DESC, created_at DESC, id DESC`,
            [tenant],
          );

          const seen: unknown[] = [];
          const sizes: number[] = [];
          let after: readonly unknown[] = [null, null, null];

          for (let turn = 0; turn < 5; turn += 1) {
            const { agents, next } = await page(db, anna, after);
            seen.push(...agents.map(({ agent_id }) => agent_id));
            sizes.push(agents.length);

            if (next === null) {
              break;
            }

            const key = readRow(next);
            after = [key.is_active, key.made_at, key.agent_id];
          }

          expect(sizes).toEqual([50, 50, 20]);
          expect(seen).toEqual(readRows(rows).map(({ id }) => id));

          await expect(
            listAgents(db, anna, [true, null, null]),
          ).resolves.toMatchObject({ ok: false, code: "22023" });
        }));
    });

    it("answers every command about another organization's agent as about none, and shows nothing of it", () =>
      inTx(db, async () => {
        const here = await administrators(db);
        const there = await administrators(db);
        const agent = await made(db, there.anna);
        const version = agent.version;

        for (const id of [agent.id, randomUUID()]) {
          await expect(
            setRights(db, here.anna, id, { version }),
          ).resolves.toMatchObject(NO_AGENT);
          await expect(stopAgent(db, here.anna, id)).resolves.toMatchObject(
            NO_AGENT,
          );
        }

        expect(outcomeOf(await listAgents(db, here.anna))).toEqual({
          agents: [],
          next: null,
        });

        const tenant = there.tenant;

        for (const answer of [
          await makeAgent(db, here.anna, { tenant }),
          await setRights(db, here.anna, agent.id, { tenant, version }),
          await stopAgent(db, here.anna, agent.id, { tenant }),
          await listAgents(db, here.anna, undefined, tenant),
        ]) {
          expect(answer).toMatchObject({
            ok: false,
            code: "42501",
            message:
              "tenant_guard: the selected assignment is not a live assignment of the caller in this tenant",
          });
        }

        await expect(agentRow(db, agent.id)).resolves.toEqual(LIVE);
      }));

    it.each(["suspended", "closed"])(
      "answers nobody while the organization is %s",
      (status) =>
        inTx(db, async () => {
          const { anna, tenant } = await administrators(db);
          const agent = await made(db, anna);
          await role(db, null);
          await db.query(
            "UPDATE public.tenants SET status = $2 WHERE id = $1",
            [tenant, status],
          );

          for (const answer of [
            await makeAgent(db, anna, { name: "New" }),
            await setRights(db, anna, agent.id, { version: agent.version }),
            await stopAgent(db, anna, agent.id),
            await listAgents(db, anna),
          ]) {
            expect(answer).toMatchObject({ ok: false, code: "42501" });
          }
        }),
    );
  },
);

import { randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import type pg from "pg";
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
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import { endAssignment } from "../issue-3581/assignment-legal-entities-harness";
import {
  LENDABLE,
  administrators,
  changeRole,
  makeAgent,
  setRights,
  stopAgent,
} from "./agent-commands-harness";
import {
  BEGIN_AGENT_COMMAND,
  addRow,
  AGENT_ENTRIES,
  begin,
  books,
  claimName,
  connect,
  connectionRow,
  inMinutes,
  issueToken,
  otherOrganization,
  refusals,
  refusedWith,
  renameWebsite,
  request,
  switchOffAddressTriggers,
  websiteOf,
} from "./agent-proof-harness";
import type { Connected, World } from "./agent-proof-harness";
import {
  accountOf,
  agentProofBackward,
  exchangesBackward,
  agentProofForward,
  exchangesForward,
  grantTo,
  offerToAgents,
  one,
  operatorOf,
  setStatusAsOperator,
} from "./nhi-harness";

type Change = (
  db: pg.Client,
  world: World,
  connected: Connected,
) => Promise<void>;

type Refusal = readonly [
  name: string,
  reason: "credential" | "right",
  cause: string,
  change: Change,
];

const onConnection =
  (set: string): Change =>
  async (db, _world, { connection }) => {
    await db.query(`UPDATE authz.agent_connections SET ${set} WHERE id = $1`, [
      connection,
    ]);
  };

const onName =
  (set: string): Change =>
  async (db, { website }) => {
    await switchOffAddressTriggers(db);
    await db.query(`UPDATE public.site_domains SET ${set} WHERE host = $1`, [
      website.host,
    ]);
  };

async function suspend(db: pg.Client, tenant: string) {
  await setStatusAsOperator(db, await operatorOf(db), tenant, "suspended");

  await db.query("SELECT set_config('request.jwt.claims', '', true)");
}

const REFUSALS: readonly Refusal[] = [
  [
    "somebody ended the connection",
    "credential",
    "credential_ended",
    onConnection("ended_at = now(), end_cause = 'person'"),
  ],
  [
    "the connection has passed its end",
    "credential",
    "credential_expired",
    onConnection("expires_at = clock_timestamp()"),
  ],
  [
    "the token ended a moment ago, after this transaction began",
    "credential",
    "credential_expired",
    async (db, _world, { token }) => {
      await db.query(
        "UPDATE authz.agent_tokens SET access_expires_at = clock_timestamp() WHERE id = $1",
        [token],
      );
    },
  ],
  [
    "the organization is suspended",
    "credential",
    "tenant_inactive",
    (db, { tenant }) => suspend(db, tenant),
  ],
  [
    "Anna moves to another team",
    "credential",
    "owner_revoked",
    async (db, { ben, anna }) => {
      await changeRole(db, ben, anna.assignment, {
        staffRole: "development",
        isAdmin: true,
      });
    },
  ],
  [
    "Anna's membership ends",
    "credential",
    "owner_revoked",
    async (db, { ben, anna }) => {
      await endAssignment(db, ben, anna.assignment);
    },
  ],
  [
    "Anna stops being an administrator",
    "credential",
    "inactive",
    async (db, { ben, anna }) => {
      await changeRole(db, ben, anna.assignment, {
        staffRole: "finance",
        isAdmin: false,
      });
    },
  ],
  [
    "the agent is stopped",
    "credential",
    "inactive",
    async (db, { ben, agent }) => {
      outcomeOf(await stopAgent(db, ben, agent.id));
    },
  ],
  [
    "the agent's epoch was raised",
    "credential",
    "epoch_mismatch",
    async (db, { agent }) => {
      await db.query(
        "UPDATE authz.service_accounts SET credential_epoch = 1 WHERE id = $1",
        [agent.id],
      );
    },
  ],
  [
    "the name is no longer active",
    "credential",
    "address",
    onName("activation_proved_at = NULL"),
  ],
  [
    "the main address is another name now",
    "credential",
    "address",
    async (db, { tenant, website }) => {
      await switchOffAddressTriggers(db);
      const host = `b-${randomUUID()}.example`;
      await claimName(db, { tenant, site: website.site }, host);
      await db.query(
        "UPDATE public.sites SET primary_domain = $2 WHERE id = $1",
        [website.site, host],
      );
    },
  ],
  [
    "the main address is another name with the same generation",
    "credential",
    "address",
    (db, { website }) => renameWebsite(db, website),
  ],
  [
    "the organization has no main address",
    "credential",
    "address",
    async (db, { website }) => {
      await switchOffAddressTriggers(db);
      await db.query(
        "UPDATE public.sites SET primary_domain = NULL WHERE id = $1",
        [website.site],
      );
    },
  ],
  [
    "the name was released and claimed again",
    "credential",
    "address",
    async (db, { tenant, website }) => {
      await switchOffAddressTriggers(db);
      await db.query("DELETE FROM public.site_domains WHERE host = $1", [
        website.host,
      ]);
      await claimName(db, { tenant, site: website.site }, website.host);
    },
  ],
  [
    "the connection was allowed another right only",
    "right",
    "scope",
    onConnection("capabilities = '{accounting.release}'"),
  ],
  [
    "Anna takes the right from the agent",
    "right",
    "grant",
    async (db, { anna, agent }) => {
      outcomeOf(
        await setRights(db, anna, agent.id, {
          capabilities: [],
          version: agent.version,
        }),
      );
    },
  ],
  [
    "the agent's right has passed its end",
    "right",
    "grant",
    async (db, { agent }) => {
      await db.query(
        "UPDATE authz.service_account_capability_grants SET expires_at = clock_timestamp() WHERE service_account_id = $1",
        [agent.id],
      );
    },
  ],
  [
    "agents may no longer hold the right",
    "right",
    "grant",
    (db) => offerToAgents(db, ["accounting.release"]),
  ],
  [
    "Anna may no longer act in the connection's Legal Entity",
    "right",
    "entity",
    async (db, { anna, ben }) => {
      await db.query(
        "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = clock_timestamp(), withdrawn_by = $2 WHERE assignment_id = $1",
        [anna.assignment, ben.user],
      );
    },
  ],
];

const NOT_NULL = {
  "authz.agent_connections": [
    "tenant_id",
    "service_account_id",
    "credential_epoch",
    "legal_entity_id",
    "capabilities",
    "issued_for_host",
    "host_generation",
    "client_id",
    "client_name",
    "allowed_by_assignment_id",
    "created_at",
    "expires_at",
  ],
  "authz.agent_tokens": [
    "tenant_id",
    "connection_id",
    "access_digest",
    "access_expires_at",
    "refresh_digest",
    "refresh_expires_at",
    "tries",
    "tries_since",
    "refused_tries",
    "created_at",
  ],
} as const;

const NEW_FUNCTIONS = [
  "private.agent_connection_state(authz.agent_connections)",
  "private.agent_home_address(uuid)",
  "private.agent_refusal(uuid,uuid,text,text)",
  "private.agent_request_host(text)",
  "private.agent_scope_ok(text[])",
  "private.take_agent_slot(uuid,uuid)",
  BEGIN_AGENT_COMMAND,
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2898: the database proves an agent's token in the transaction that does the work",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const withBooks = (
      work: (world: World, connected: Connected) => Promise<void>,
    ) =>
      inTx(db, async () => {
        const world = await books(db);
        await work(world, await connect(db, world));
      });

    it("lets Anna's agent begin, for her, at North, with the right it was asked for", () =>
      withBooks(async (world, connected) => {
        const answer = await request(db, world, connected);

        expect(answer.rows).toEqual([
          {
            person: `(${world.anna.user},${world.tenant},${world.anna.assignment},staff,finance,t)`,
            agent_id: world.agent.id,
            connection_id: connected.connection,
            token_id: connected.token,
            legal_entity_id: world.north,
            refusal: null,
          },
        ]);
        await expect(refusals(db, world.tenant)).resolves.toEqual([]);
      }));

    it.each(REFUSALS)(
      "refuses when %s: %s, and only the audit log says %s",
      (_name, reason, cause, change) =>
        withBooks(async (world, connected) => {
          await role(db, null);
          await change(db, world, connected);
          await expect(request(db, world, connected)).resolves.toEqual(
            refusedWith(reason),
          );
          await expect(refusals(db, world.tenant)).resolves.toEqual([
            {
              user_id: world.anna.user,
              resource_type: "service_account",
              resource_id: world.agent.id,
              details: {
                reason,
                cause,
                right: LENDABLE,
                connection_id: connected.connection,
              },
              acted_by_agent: world.agent.id,
              token_id: connected.token,
              human_owner_id: world.anna.user,
            },
          ]);
        }),
    );

    it("refuses a right that the owner does not hold, although the agent was given it", () =>
      withBooks(async (world) => {
        const hr = await staff(db, { tenant: world.tenant }, "development");
        const agent = await accountOf(db, hr);
        await grantTo(db, world.anna, agent, { capability: LENDABLE });
        const connected = await connect(db, { ...world, agent: { id: agent } });

        await expect(request(db, world, connected)).resolves.toEqual(
          refusedWith("right"),
        );
        await expect(refusals(db, world.tenant)).resolves.toMatchObject([
          { details: { reason: "right", cause: "right" } },
        ]);
      }));

    it.each([
      ["b.example", "b.example"],
      ["a name inside its own", "www.HOST"],
      ["nothing", ""],
      ["no address at all", null],
      ["two trailing dots", "HOST.."],
      ["an address of more than 300 bytes", `${"a".repeat(301)}.HOST`],
    ])("refuses a request that came to %s", (_name, address) =>
      withBooks(async (world, connected) => {
        await expect(
          request(db, world, connected, {
            address: address?.replace("HOST", world.website.host) ?? null,
          }),
        ).resolves.toEqual(refusedWith("credential"));
        await expect(refusals(db, world.tenant)).resolves.toMatchObject([
          { details: { cause: "address" } },
        ]);
      }),
    );

    it("reads the address as Core reads any host: capitals, a port and one last dot do not matter", () =>
      withBooks(async (world, connected) => {
        const { host } = world.website;

        for (const address of [
          host.toUpperCase(),
          `${host}:443`,
          `${host}.`,
          `${host}.:8443`,
        ]) {
          const { rows } = await request(db, world, connected, { address });
          expect(rows).toMatchObject([{ refusal: null }]);

          await role(db, null);
          await expect(
            one(
              db,
              "SELECT private.agent_request_host($1) AS ours, (SELECT count(*)::int FROM public.resolve_verified_host($1)) AS found",
              [address],
            ),
          ).resolves.toEqual({ ours: host, found: 1 });
        }
      }));

    it("does not take a sign that only looks like a letter of its name for that letter", async () => {
      await expect(
        one(
          db,
          "SELECT private.agent_request_host(U&'\\212A.example') = 'k.example' AS same, private.agent_request_host('K.example') AS host",
        ),
      ).resolves.toEqual({ same: false, host: "k.example" });
    });

    it("answers an unknown token like an ended one, and records nothing", () =>
      withBooks(async (world, connected) => {
        for (const digest of [
          randomBytes(32),
          connected.digest.subarray(0, 31),
          null,
        ]) {
          await expect(
            request(db, world, connected, { digest }),
          ).resolves.toEqual(refusedWith("credential"));
        }

        await expect(refusals(db, world.tenant)).resolves.toEqual([]);
      }));

    it("knows no token of another organization", () =>
      withBooks(async (north, connected) => {
        const south = await otherOrganization(db);
        await expect(
          request(db, north, connected, { tenant: south.tenant }),
        ).resolves.toEqual(refusedWith("credential"));
        await enterAs(db, "tenant_guard", south.tenant);
        await expect(
          attempt(
            db,
            "SELECT refusal FROM tenant_guard.begin_agent_command($1, $2, $3, $4)",
            [north.tenant, connected.digest, north.website.host, LENDABLE],
          ),
        ).resolves.toMatchObject({ rows: [{ refusal: "credential" }] });

        for (const { tenant } of [north, south]) {
          await expect(refusals(db, tenant)).resolves.toEqual([]);
        }
      }));

    it("refuses a connection without an entity, should its column ever allow one", () =>
      withBooks(async (world) => {
        await role(db, null);
        await db.query(
          "ALTER TABLE authz.agent_connections ALTER COLUMN legal_entity_id DROP NOT NULL",
        );
        const connected = await connect(db, world, { legal_entity_id: null });

        await expect(request(db, world, connected)).resolves.toEqual(
          refusedWith("right"),
        );
        await expect(refusals(db, world.tenant)).resolves.toMatchObject([
          { details: { reason: "right", cause: "entity" } },
        ]);
      }));

    it("says changed_meanwhile when nothing is wrong any more", () =>
      withBooks(async (world, connected) => {
        await enterAs(db, "tenant_guard", world.tenant);
        await expect(
          one(db, "SELECT * FROM private.agent_refusal($1, $2, $3, $4)", [
            world.tenant,
            connected.token,
            world.website.host,
            LENDABLE,
          ]),
        ).resolves.toEqual({
          reason: "credential",
          cause: "changed_meanwhile",
        });
      }));

    it("names the first cause when several are true", () =>
      withBooks(async (world, connected) => {
        const wrong = {
          address: "b.example",
          capability: "accounting.release",
        };

        const seen: string[] = [];

        const steps: Change[] = [
          () => Promise.resolve(),
          async (_db, { ben, agent }) => {
            outcomeOf(await stopAgent(db, ben, agent.id));
          },
          async (_db, { ben, anna }) => {
            await endAssignment(db, ben, anna.assignment);
          },
          (_db, { tenant }) => suspend(db, tenant),
          onConnection("expires_at = clock_timestamp()"),
          onConnection("ended_at = now(), end_cause = 'reuse'"),
        ];

        for (const step of steps) {
          await role(db, null);
          await step(db, world, connected);
          await expect(request(db, world, connected, wrong)).resolves.toEqual(
            refusedWith("credential"),
          );
        }

        for (const { details } of await refusals(db, world.tenant)) {
          seen.push(
            readText(
              Object.entries(details ?? {}).find(
                ([key]) => key === "cause",
              )?.[1],
            ),
          );
        }

        expect(seen).toEqual([
          "address",
          "inactive",
          "owner_revoked",
          "tenant_inactive",
          "credential_expired",
          "credential_ended",
        ]);
      }));

    it.each(["ended_at", "end_cause"])(
      "can still lock the connection after losing UPDATE on %s alone",
      (column) =>
        withBooks(async (world, connected) => {
          await role(db, null);
          await db.query(
            `REVOKE UPDATE (${column}) ON authz.agent_connections FROM tenant_guard`,
          );

          const answer = await request(db, world, connected);

          expect(answer).toMatchObject({
            ok: true,
            rows: [{ connection_id: connected.connection, refusal: null }],
          });
          await expect(refusals(db, world.tenant)).resolves.toEqual([]);
        }),
    );

    it.each([
      "SELECT ON authz.service_accounts",
      "UPDATE (credential_epoch, is_active, stop_cause, stopped_at, updated_at) ON authz.service_accounts",
      "SELECT ON authz.service_account_capability_grants",
      "SELECT ON authz.agent_connections",
      "UPDATE (ended_at, end_cause) ON authz.agent_connections",
      "SELECT ON authz.agent_tokens",
      "SELECT ON public.site_domains",
      "EXECUTE ON FUNCTION tenant_guard.lock_live_assignment(tenant_guard.command_context, text)",
      "EXECUTE ON FUNCTION private.share_agent_work(uuid)",
      "EXECUTE ON FUNCTION private.take_agent_slot(uuid, uuid)",
    ])("fails loudly, and never as a refusal, without %s", (privilege) =>
      withBooks(async (world, connected) => {
        await role(db, null);
        await db.query(`REVOKE ${privilege} FROM tenant_guard`);
        const answer = await request(db, world, connected);
        expect(answer).toMatchObject({
          ok: false,
          code: "42501",
        });
        expect(answer.message).toMatch(/^permission denied for /);
        await expect(refusals(db, world.tenant)).resolves.toEqual([]);
      }),
    );

    it.each([
      ["a signed-in person", "request.jwt.claims", '{"sub":"USER"}'],
      ["an assignment", "request.headers", '{"x-asym-assignment":"USER"}'],
    ])("does not run in a request of %s", (_name, setting, value) =>
      withBooks(async (world, connected) => {
        await role(db, null);
        await db.query("SELECT set_config($1, $2, true)", [
          setting,
          value.replace("USER", world.anna.user),
        ]);
        await expect(request(db, world, connected)).resolves.toMatchObject({
          ok: false,
          code: "42501",
          message:
            "tenant_guard: an agent's command does not run in a person's request",
        });
      }),
    );

    it.each([null, "", " "])("asks for a right: %j is an error", (capability) =>
      withBooks(async (world, connected) => {
        await expect(
          request(db, world, connected, { capability }),
        ).resolves.toMatchObject({ ok: false, code: "22023" });
      }),
    );

    it.each(["REPEATABLE READ", "SERIALIZABLE"])(
      "refuses to work at %s",
      async (level) => {
        await db.query(`BEGIN ISOLATION LEVEL ${level}`);

        try {
          const world = await books(db);
          await expect(
            request(db, world, await connect(db, world)),
          ).resolves.toMatchObject({ ok: false, code: "25001" });
        } finally {
          await db.query("ROLLBACK");
        }
      },
    );

    it("answers every question about who is signed in with nobody, inside an entry that the service key calls", () =>
      withBooks(async (world, connected) => {
        await role(db, null);
        await db.query("GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard");
        await db.query(`
          CREATE FUNCTION tenant_guard.al2898_probe(p_tenant_id uuid, p_digest bytea, p_address text)
          RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
          DECLARE
            v_agent tenant_guard.agent_command;
            v_question text;
            v_answer text;
            v_answers jsonb;
          BEGIN
            PERFORM tenant_guard.enter(p_tenant_id);
            v_agent := tenant_guard.begin_agent_command(p_tenant_id, p_digest, p_address, 'accounting.view');
            v_answers := jsonb_build_object('refusal', v_agent.refusal, 'actor', (v_agent.person).actor_id);
            FOREACH v_question IN ARRAY ARRAY[
              'current_user', 'tenant_guard.current_tenant_id()', 'tenant_guard.caller_id()',
              'tenant_guard.request_claims() ->> ''sub''', 'tenant_guard.request_assignment_id()',
              'private.caller_profile_id()', 'authz.current_tenant_id()', 'authz.request_tenant_id()',
              'authz.request_assignment()', 'authz.request_assignment_id()', 'authz.staff_read()',
              'auth.uid()', 'auth.jwt()'
            ] LOOP
              BEGIN
                EXECUTE 'SELECT (' || v_question || ')::text' INTO v_answer;
              EXCEPTION WHEN insufficient_privilege THEN v_answer := SQLERRM; END;
              v_answers := v_answers || jsonb_build_object(v_question, v_answer);
            END LOOP;
            BEGIN
              PERFORM private.require_fresh_staff_proof(p_tenant_id, (v_agent.person).actor_id);
              v_answer := 'fresh';
            EXCEPTION WHEN insufficient_privilege THEN v_answer := SQLERRM; END;
            RETURN v_answers || jsonb_build_object('fresh proof', v_answer,
              'members of others', (SELECT count(*) FROM authz.memberships WHERE tenant_id <> p_tenant_id));
          END $$`);
        await db.query(
          "ALTER FUNCTION tenant_guard.al2898_probe(uuid, bytea, text) OWNER TO tenant_guard",
        );
        await db.query(
          "GRANT EXECUTE ON FUNCTION tenant_guard.al2898_probe(uuid, bytea, text) TO service_role",
        );
        await otherOrganization(db);
        await db.query(
          `SELECT set_config('request.jwt.claims', '{"role":"service_role","iss":"supabase"}', true),
                  set_config('request.headers', '{"host":"core.example"}', true),
                  set_config('app.current_tenant_id', '', true)`,
        );
        await role(db, "service_role");

        const { answer } = await one(
          db,
          "SELECT tenant_guard.al2898_probe($1, $2, $3) AS answer",
          [world.tenant, connected.digest, world.website.host],
        );

        expect(answer).toEqual({
          refusal: null,
          actor: world.anna.user,
          current_user: "tenant_guard",
          "tenant_guard.current_tenant_id()": world.tenant,
          "tenant_guard.caller_id()": null,
          "tenant_guard.request_claims() ->> 'sub'": null,
          "tenant_guard.request_assignment_id()": null,
          "private.caller_profile_id()": null,
          "authz.request_tenant_id()": null,
          "authz.current_tenant_id()":
            "permission denied for function request_assignment",
          "authz.request_assignment()":
            "permission denied for function request_assignment",
          "authz.request_assignment_id()":
            "permission denied for function request_assignment_id",
          "authz.staff_read()": "permission denied for function staff_read",
          "auth.uid()": "permission denied for schema auth",
          "auth.jwt()": "permission denied for schema auth",
          "fresh proof": "Staff verification required.",
          "members of others": 0,
        });
      }));

    it("names the agent for the audit rows that the work writes", () =>
      withBooks(async (world, connected) => {
        await request(db, world, connected);
        await db.query(
          "INSERT INTO public.audit_logs (tenant_id, action, resource_type) VALUES ($1, 'al2898.worked', 'task')",
          [world.tenant],
        );
        await role(db, null);
        await expect(
          one(
            db,
            "SELECT acted_by_agent, token_id, human_owner_id FROM public.audit_logs WHERE tenant_id = $1 AND action = 'al2898.worked'",
            [world.tenant],
          ),
        ).resolves.toEqual({
          acted_by_agent: world.agent.id,
          token_id: connected.token,
          human_owner_id: world.anna.user,
        });
      }));

    it("knows one meaning of an ended connection", () =>
      withBooks(async (world, connected) => {
        const state = async () => {
          await enterAs(db, "tenant_guard", world.tenant);

          const answer = await one(
            db,
            `SELECT state.cause, state.ended_at IS NOT NULL AS dated,
                    state.ended_at = connection.ended_at AS own,
                    state.ended_at = connection.expires_at AS past,
                    state.ended_at = agent.stopped_at AS stopped
               FROM authz.agent_connections AS connection
               JOIN authz.service_accounts AS agent ON agent.id = connection.service_account_id
              CROSS JOIN LATERAL private.agent_connection_state(connection) AS state
              WHERE connection.id = $1`,
            [connected.connection],
          );

          await role(db, null);

          return answer;
        };

        await expect(state()).resolves.toMatchObject({
          cause: null,
          dated: false,
        });
        await db.query("SAVEPOINT raised");
        await db.query(
          "UPDATE authz.service_accounts SET credential_epoch = 7 WHERE id = $1",
          [world.agent.id],
        );
        await expect(state()).resolves.toMatchObject({
          cause: "agent_epoch",
          dated: false,
        });
        await db.query("ROLLBACK TO SAVEPOINT raised");
        outcomeOf(await stopAgent(db, world.ben, world.agent.id));
        await expect(state()).resolves.toMatchObject({
          cause: "agent_person",
          stopped: true,
        });
        await onConnection("expires_at = clock_timestamp()")(
          db,
          world,
          connected,
        );
        await expect(state()).resolves.toMatchObject({
          cause: "expired",
          past: true,
        });
        await onConnection("ended_at = now(), end_cause = 'client'")(
          db,
          world,
          connected,
        );
        await expect(state()).resolves.toMatchObject({
          cause: "client",
          own: true,
        });
      }));

    it("asks the fact the website's own address comes from", () =>
      withBooks(async ({ tenant, anna, website }) => {
        const both = async () => {
          const theirs = await asCaller(
            db,
            anna,
            "SELECT host FROM public.organization_website_host()",
          );

          await enterAs(db, "tenant_guard", tenant);

          const ours = await one(
            db,
            "SELECT host FROM private.agent_home_address($1)",
            [tenant],
          );

          await role(db, null);

          return [ours.host, theirs.rows[0]?.host ?? null];
        };

        await expect(both()).resolves.toEqual([website.host, website.host]);
        await db.query(
          `UPDATE public.site_domains SET website_recheck = '{"control":false}' WHERE host = $1`,
          [website.host],
        );
        await expect(both()).resolves.toEqual([website.host, website.host]);
        await db.query(
          "SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED; ALTER TABLE public.sites DROP CONSTRAINT sites_check; ALTER TABLE public.site_domains DROP CONSTRAINT site_domains_website_site",
        );

        for (const change of [
          "UPDATE public.site_domains SET activation_proved_at = NULL WHERE site_id = $1",
          "UPDATE public.site_domains SET surfaces = '{donor_account}' WHERE site_id = $1",
          "UPDATE public.sites SET status = 'inactive' WHERE id = $1",
          "UPDATE public.sites SET is_default = false WHERE id = $1",
          "UPDATE public.sites SET primary_domain = NULL WHERE id = $1",
        ]) {
          await db.query("SAVEPOINT changed");
          await db.query(change, [website.site]);
          await expect(both()).resolves.toEqual([null, null]);
          await db.query("ROLLBACK TO SAVEPOINT changed");
        }
      }));

    it.each(
      Object.entries(NOT_NULL).flatMap(([table, columns]) =>
        columns.map((column) => [table, column] as const),
      ),
    )("%s.%s is never empty", (table, column) =>
      withBooks(async (world, { connection }) => {
        await role(db, null);

        const row =
          table === "authz.agent_tokens"
            ? {
                tenant_id: world.tenant,
                connection_id: connection,
                access_digest: randomBytes(32),
                access_expires_at: inMinutes(5),
                refresh_digest: randomBytes(32),
                refresh_expires_at: inMinutes(15),
                refresh_used_at: new Date(),
              }
            : connectionRow(world);

        await expect(
          addRow(db, table, { ...row, [column]: null }),
        ).rejects.toMatchObject({
          code: "23502",
          column,
        });
      }),
    );

    it.each([
      [
        "another organization's entity",
        "agent_connections_legal_entity_fk",
        { legal_entity_id: "SOUTH" },
      ],
      [
        "no right",
        "agent_connections_capabilities_check",
        { capabilities: [] },
      ],
      [
        "an empty right",
        "agent_connections_capabilities_check",
        { capabilities: [LENDABLE, null] },
      ],
      [
        "a name that is no right",
        "agent_connections_capabilities_check",
        { capabilities: ["accounting"] },
      ],
      [
        "capitals in its address",
        "agent_connections_issued_for_host_check",
        { issued_for_host: "A.example" },
      ],
      [
        "a port in its address",
        "agent_connections_issued_for_host_check",
        { issued_for_host: "a.example:443" },
      ],
      [
        "a label of 64 characters in its address",
        "agent_connections_issued_for_host_check",
        { issued_for_host: `${"a".repeat(64)}.example` },
      ],
      [
        "an address of 254 bytes",
        "agent_connections_issued_for_host_check",
        {
          issued_for_host: [63, 63, 63, 62]
            .map((length) => "a".repeat(length))
            .join("."),
        },
      ],
      [
        "an address without a dot",
        "agent_connections_issued_for_host_check",
        { issued_for_host: "localhost" },
      ],
      [
        "an empty name of its program",
        "agent_connections_client_name_check",
        { client_name: "" },
      ],
      [
        "a name of its program that is too long",
        "agent_connections_client_name_check",
        { client_name: "a".repeat(121) },
      ],
      [
        "an empty program",
        "agent_connections_client_id_check",
        { client_id: "" },
      ],
      [
        "a program that is too long",
        "agent_connections_client_id_check",
        { client_id: "a".repeat(2049) },
      ],
      [
        "an end that never comes",
        "agent_connections_ended_at_check",
        { ended_at: "infinity", end_cause: "person" },
      ],
      [
        "no end",
        "agent_connections_expires_at_check",
        { expires_at: "infinity" },
      ],
      [
        "an end without a cause",
        "agent_connections_ended_check",
        { ended_at: inMinutes(0) },
      ],
      [
        "a cause without an end",
        "agent_connections_ended_check",
        { end_cause: "person" },
      ],
      [
        "a cause nobody knows",
        "agent_connections_end_cause_check",
        { ended_at: inMinutes(0), end_cause: "expired" },
      ],
      [
        "an epoch below nothing",
        "agent_connections_credential_epoch_check",
        { credential_epoch: -1 },
      ],
    ])("refuses a connection with %s", (_name, constraint, values) =>
      withBooks(async (world) => {
        const south = await otherOrganization(db);

        const row = Object.fromEntries(
          Object.entries({ ...connectionRow(world), ...values }).map(
            ([key, value]) => [key, value === "SOUTH" ? south.entity : value],
          ),
        );

        await expect(
          addRow(db, "authz.agent_connections", row),
        ).rejects.toMatchObject({ constraint });
      }),
    );

    it("accepts the longest address, program and name", () =>
      withBooks(async (world) => {
        await role(db, null);
        await expect(
          addRow(
            db,
            "authz.agent_connections",
            connectionRow(world, {
              issued_for_host: [63, 63, 63, 61]
                .map((length) => "a".repeat(length))
                .join("."),
              client_id: "a".repeat(2048),
              client_name: "a".repeat(120),
            }),
          ),
        ).resolves.toMatchObject({ tenant_id: world.tenant });
      }));

    it("names what a connection and a token belong to by six keys, none of which lets a row go", () =>
      inTx(db, async () => {
        await db.query("SET LOCAL search_path = ''");

        const { rows } = await db.query(
          `SELECT conname AS name, pg_get_constraintdef(oid) AS text
           FROM pg_constraint
          WHERE contype = 'f'
            AND conrelid IN ('authz.agent_connections'::regclass, 'authz.agent_tokens'::regclass)
          ORDER BY conname`,
        );

        expect(
          Object.fromEntries(
            readRows(rows).map(({ name, text }) => [name, text]),
          ),
        ).toEqual({
          agent_connections_allowed_by_fk:
            "FOREIGN KEY (allowed_by_assignment_id, tenant_id) REFERENCES authz.memberships(id, tenant_id) ON DELETE RESTRICT",
          agent_connections_legal_entity_fk:
            "FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES public.legal_entities(tenant_id, id) ON DELETE RESTRICT",
          agent_connections_service_account_fk:
            "FOREIGN KEY (service_account_id, tenant_id) REFERENCES authz.service_accounts(id, tenant_id) ON DELETE RESTRICT",
          agent_connections_tenant_fk:
            "FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT",
          agent_tokens_connection_fk:
            "FOREIGN KEY (connection_id, tenant_id) REFERENCES authz.agent_connections(id, tenant_id) ON DELETE RESTRICT",
          agent_tokens_tenant_fk:
            "FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT",
        });
      }));

    it("ties a connection's agent and its maker, and a token, to one organization", () =>
      withBooks(async (world, connected) => {
        const south = await administrators(db);
        const theirs = outcomeOf(await makeAgent(db, south.anna));
        await role(db, null);

        for (const values of [
          { service_account_id: theirs.agent_id },
          { allowed_by_assignment_id: south.anna.assignment },
          { tenant_id: south.tenant },
        ]) {
          await db.query("SAVEPOINT tried");
          await expect(
            addRow(db, "authz.agent_connections", {
              ...connectionRow(world),
              ...values,
            }),
          ).rejects.toMatchObject({ code: "23503" });
          await db.query("ROLLBACK TO SAVEPOINT tried");
        }

        await db.query(
          "UPDATE authz.agent_tokens SET refresh_used_at=now() WHERE id=$1",
          [connected.token],
        );
        await expect(
          issueToken(db, south.tenant, connected.connection),
        ).rejects.toMatchObject({
          code: "23503",
          constraint: "agent_tokens_connection_fk",
        });
      }));

    it("keeps only whole SHA-256 digests, each once, with an end", () =>
      withBooks(async (world, { connection, digest }) => {
        await role(db, null);

        for (const [values, constraint] of [
          [{ access_digest: digest }, "agent_tokens_access_digest_uq"],
          [
            { access_digest: randomBytes(31) },
            "agent_tokens_access_digest_check",
          ],
          [
            { access_digest: randomBytes(33) },
            "agent_tokens_access_digest_check",
          ],
          [
            { access_expires_at: "infinity" },
            "agent_tokens_access_expires_at_check",
          ],
        ] as const) {
          await db.query("SAVEPOINT tried");
          await expect(
            addRow(db, "authz.agent_tokens", {
              tenant_id: world.tenant,
              connection_id: connection,
              access_digest: randomBytes(32),
              access_expires_at: inMinutes(5),
              refresh_digest: randomBytes(32),
              refresh_expires_at: inMinutes(15),
              refresh_used_at: new Date(),
              ...values,
            }),
          ).rejects.toMatchObject({ constraint });
          await db.query("ROLLBACK TO SAVEPOINT tried");
        }
      }));

    it("keeps the rows while anything names them: nobody deletes an agent, its entity or its maker from under them", () =>
      withBooks(async (world, { connection }) => {
        await role(db, null);

        for (const [table, id] of [
          ["authz.agent_connections", connection],
          ["authz.service_accounts", world.agent.id],
          ["public.legal_entities", world.north],
          ["authz.memberships", world.anna.assignment],
        ]) {
          await expect(
            attempt(db, `DELETE FROM ${table} WHERE id = $1`, [id]),
          ).resolves.toMatchObject({ ok: false, code: "23503" });
        }
      }));

    it("limits the guard to issue, counting and endings and the server to identifiers and digests", async () => {
      const { rows } = await db.query(
        `SELECT c.oid::regclass::text AS name, c.relrowsecurity AND c.relforcerowsecurity AS forced,
                ARRAY(SELECT format('%s %s', g.grantee, g.privilege_type)
                        FROM information_schema.table_privileges AS g
                       WHERE g.table_schema = 'authz' AND g.table_name = c.relname AND g.grantee <> 'postgres'
                       ORDER BY 1) AS whole,
                ARRAY(SELECT format('%s %s %s', a.grantee::regrole, a.privilege_type, t.attname)
                        FROM pg_attribute AS t CROSS JOIN LATERAL aclexplode(t.attacl) AS a
                       WHERE t.attrelid = c.oid ORDER BY 1) AS columns,
                ARRAY(SELECT format('%s %s %s', p.polname, p.polcmd, p.polroles::regrole[]) FROM pg_policy AS p
                       WHERE p.polrelid = c.oid) AS policies
           FROM pg_class AS c
          WHERE c.oid IN ('authz.agent_authorization_requests'::regclass, 'authz.agent_connections'::regclass,
                          'authz.agent_tokens'::regclass)
          ORDER BY 1`,
      );

      expect(readRows(rows)).toEqual([
        {
          name: "authz.agent_authorization_requests",
          forced: true,
          whole: ["tenant_guard INSERT", "tenant_guard SELECT"],
          columns: [
            "service_role SELECT code_digest",
            "service_role SELECT id",
            "service_role SELECT tenant_id",
            "tenant_guard UPDATE capabilities",
            "tenant_guard UPDATE client_name",
            "tenant_guard UPDATE client_read_at",
            "tenant_guard UPDATE code_digest",
            "tenant_guard UPDATE code_expires_at",
            "tenant_guard UPDATE credential_epoch",
            "tenant_guard UPDATE decided_at",
            "tenant_guard UPDATE decision",
            "tenant_guard UPDATE legal_entity_id",
            "tenant_guard UPDATE refused_tries",
            "tenant_guard UPDATE service_account_id",
            "tenant_guard UPDATE tries",
          ],
          policies: ["tenant_guard_isolation * {tenant_guard}"],
        },
        {
          name: "authz.agent_connections",
          forced: true,
          whole: ["tenant_guard INSERT", "tenant_guard SELECT"],
          columns: [
            "tenant_guard UPDATE end_cause",
            "tenant_guard UPDATE ended_at",
          ],
          policies: ["tenant_guard_isolation * {tenant_guard}"],
        },
        {
          name: "authz.agent_tokens",
          forced: true,
          whole: ["tenant_guard INSERT", "tenant_guard SELECT"],
          columns: [
            "service_role SELECT access_digest",
            "service_role SELECT id",
            "service_role SELECT refresh_digest",
            "service_role SELECT tenant_id",
            "tenant_guard UPDATE refresh_used_at",
            "tenant_guard UPDATE refused_tries",
            "tenant_guard UPDATE refused_tries_since",
            "tenant_guard UPDATE tries",
            "tenant_guard UPDATE tries_since",
          ],
          policies: ["tenant_guard_isolation * {tenant_guard}"],
        },
      ]);
    });

    it("shows the guard no connection and no token of another organization", () =>
      withBooks(async () => {
        const south = await otherOrganization(db);
        await enterAs(db, "tenant_guard", south.tenant);

        for (const table of Object.keys(NOT_NULL)) {
          await expect(
            one(db, `SELECT count(*)::int AS seen FROM ${table}`),
          ).resolves.toEqual({ seen: 0 });
        }
      }));

    it("lets the service key find a request's organization by the digest, and nothing more", () =>
      withBooks(async (world, { digest, token }) => {
        await enterAs(db, "service_role", world.tenant);
        await expect(
          one(
            db,
            "SELECT id, tenant_id FROM authz.agent_tokens WHERE access_digest = $1",
            [digest],
          ),
        ).resolves.toEqual({ id: token, tenant_id: world.tenant });

        for (const sql of [
          "SELECT connection_id FROM authz.agent_tokens",
          "SELECT access_expires_at FROM authz.agent_tokens",
          "SELECT * FROM authz.agent_connections",
          "SELECT id FROM authz.agent_connections",
          "INSERT INTO authz.agent_tokens (tenant_id) VALUES (gen_random_uuid())",
          "UPDATE authz.agent_tokens SET tenant_id = tenant_id",
          "DELETE FROM authz.agent_tokens",
        ]) {
          await expect(attempt(db, sql)).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
        }
      }));

    it("lets nobody but the guard run one of its functions, a signed-in owner included", () =>
      withBooks(async (world, { digest }) => {
        await role(db, null);

        const { rows } = await db.query(
          `SELECT p.oid::regprocedure::text AS name, p.prosecdef AS definer,
                  p.proowner::regrole::text AS owner, p.proconfig AS settings,
                  ARRAY(SELECT r.name FROM unnest('{anon,authenticated,service_role,tenant_guard}'::text[]) AS r(name)
                         WHERE has_function_privilege(r.name, p.oid, 'EXECUTE') ORDER BY 1) AS runs
             FROM unnest($1::text[]) AS f(name)
             JOIN pg_proc AS p ON p.oid = f.name::regprocedure
            ORDER BY 1`,
          [NEW_FUNCTIONS],
        );

        expect(readRows(rows)).toEqual(
          NEW_FUNCTIONS.toSorted().map((name) => ({
            name,
            definer: false,
            owner: "postgres",
            settings: ['search_path=""'],
            runs: ["tenant_guard"],
          })),
        );

        const call =
          "SELECT refusal FROM tenant_guard.begin_agent_command($1, $2, $3, $4)";

        const values = [world.tenant, digest, world.website.host, LENDABLE];

        await expect(
          asCaller(db, world.anna, call, values),
        ).resolves.toMatchObject({ ok: false, code: "42501" });

        for (const name of ["anon", "service_role"]) {
          await enterAs(db, name, world.tenant);
          await expect(attempt(db, call, values)).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
        }
      }));

    it("goes back only while no connection exists, and forward again to the same functions", () =>
      inTx(db, async () => {
        const world = await books(db);
        await db.query(exchangesBackward());
        await db.query("SAVEPOINT connected");
        await addRow(db, "authz.agent_connections", connectionRow(world));
        await expect(attempt(db, agentProofBackward())).resolves.toMatchObject({
          ok: false,
          code: "55000",
        });
        await db.query("ROLLBACK TO SAVEPOINT connected");

        const objects = async () => {
          const { rows } = await db.query(
            `SELECT p.oid::regprocedure::text AS name, pg_get_functiondef(p.oid) AS text,
                    p.proacl::text AS grants, obj_description(p.oid, 'pg_proc') AS comment
               FROM pg_proc AS p
              WHERE p.pronamespace IN ('private'::regnamespace, 'tenant_guard'::regnamespace)
                AND p.prokind = 'f' AND p.proname ~ 'agent'
              ORDER BY 1`,
          );

          return readRows(rows);
        };

        await role(db, null);
        const after = await objects();
        await db.query(agentProofBackward());
        const before = await objects();
        const named = new Set(before.map(({ name }) => name));
        expect(
          after
            .map(({ name }) => readText(name))
            .filter((name) => !named.has(name))
            .toSorted(),
        ).toEqual([...NEW_FUNCTIONS, ...AGENT_ENTRIES].toSorted());
        await expect(
          one(
            db,
            "SELECT to_regclass('authz.agent_connections') AS connections, to_regclass('authz.agent_tokens') AS tokens, to_regtype('tenant_guard.agent_command') AS answer",
          ),
        ).resolves.toEqual({ connections: null, tokens: null, answer: null });
        await db.query(agentProofForward());
        await expect(objects()).resolves.toEqual(after);
        await db.query(exchangesForward());
        await role(db, null);
        const connected = await connect(db, world);
        await expect(request(db, world, connected)).resolves.toMatchObject({
          rows: [{ refusal: null }],
        });
      }));

    it("has an address of its own in every organization", () =>
      withBooks(async (north, connected) => {
        const south = await administrators(db);

        const website = await websiteOf(
          db,
          south.tenant,
          `s-${randomUUID()}.example`,
        );

        await expect(
          begin(db, {
            tenant: north.tenant,
            digest: connected.digest,
            address: website.host,
          }),
        ).resolves.toEqual(refusedWith("credential"));
      }));
  },
);

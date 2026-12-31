import { createHash, randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { addEntity } from "../issue-1041/accounting-doorway-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  inTx,
  outcomeOf,
  role,
  worker,
} from "../issue-2681/wp8a-rest1-harness";
import type { Attempt } from "../issue-2681/wp8a-rest1-harness";
import { blockedBy, pidOf } from "../issue-2681/wp8a-rest2a-harness";
import { setScope } from "../issue-3581/assignment-legal-entities-harness";
import { month } from "../issue-3702/accounting-periods-harness";
import {
  FIRST_YEAR_END,
  LAST_MONTH,
  OPENED,
} from "../issue-3702/accounting-reports-book";
import { changeRole, setRights, stopAgent } from "./agent-commands-harness";
import {
  AGENT_ENTRIES,
  books,
  claimName,
  connect,
  switchOffAddressTriggers,
} from "./agent-proof-harness";
import {
  ADMITTED,
  ALLOWED,
  CAN,
  GAPS,
  REPORT,
  TAKE,
  agentWithBooks,
  annasGaps,
  annasReport,
  answerOf,
  asServer,
  auditOf,
  countsOf,
  giveEntity,
  inOrder,
  refusedFor,
} from "./agent-reads-harness";
import type { AgentWithBooks } from "./agent-reads-harness";
import { CHANGE_ROLE } from "./agent-queue-commands";
import {
  agentReadsBackward,
  agentReadsForward,
  operatorOf,
  removeOperator,
  setStatusAsOperator,
} from "./nhi-harness";

const NEW_FUNCTIONS = [
  "public.agent_can_view_accounting(bytea,text)",
  "public.take_agent_request(bytea,text)",
  "public.agent_read_accounting_report(bytea,text,date,date)",
  "public.agent_read_accounting_report_gaps(bytea,text,date)",
  ...AGENT_ENTRIES,
];

const MONTHS = [
  [null, null],
  [null, LAST_MONTH],
  [OPENED, FIRST_YEAR_END],
  [month(-3), month(-2)],
  [null, month(-21)],
  [null, month(1)],
  [LAST_MONTH, month(-2)],
] as const;

const UNKNOWN = createHash("sha256").update("nobody's token").digest();

type Change = (db: Client, world: AgentWithBooks) => Promise<void>;

const sql =
  (text: string, values: (world: AgentWithBooks) => unknown[]): Change =>
  async (db, world) => {
    await db.query(text, values(world));
  };

const PAPER: readonly [
  name: string,
  reason: "credential" | "right",
  cause: string,
  change: Change,
][] = [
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
    "Anna moves to another team",
    "credential",
    "owner_revoked",
    async (db, { ben, anna }) => {
      await changeRole(db, ben, anna.assignment, {
        staffRole: "development",
        isAdmin: false,
      });
    },
  ],
  [
    "Ben stops the agent",
    "credential",
    "inactive",
    async (db, { ben, agent }) => {
      outcomeOf(await stopAgent(db, ben, agent.id));
    },
  ],
  [
    "its token has ended",
    "credential",
    "credential_expired",
    sql(
      "UPDATE authz.agent_tokens SET access_expires_at = now() WHERE id = $1",
      ({ connected }) => [connected.token],
    ),
  ],
  [
    "the connection has ended",
    "credential",
    "credential_ended",
    sql(
      "UPDATE authz.agent_connections SET ended_at = now(), end_cause = 'person' WHERE id = $1",
      ({ connected }) => [connected.connection],
    ),
  ],
  [
    "the organization's main address is another one",
    "credential",
    "address",
    async (db, { tenant, website }) => {
      await switchOffAddressTriggers(db);
      await claimName(db, { tenant, site: website.site }, "c.example");
      await db.query(
        "UPDATE public.sites SET primary_domain = $2 WHERE id = $1",
        [website.site, "c.example"],
      );
    },
  ],
  [
    "the organization is suspended",
    "credential",
    "tenant_inactive",
    async (db, world) => {
      const operator = await operatorOf(db);
      await setStatusAsOperator(
        db,
        { ...world, ...operator },
        world.tenant,
        "suspended",
      );
    },
  ],
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2898: the two report reads, for an agent",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const report = (
      { website, connected }: Pick<AgentWithBooks, "website" | "connected">,
      [first, last]: readonly (string | null)[] = [null, null],
      { digest = connected.digest, address = website.host } = {},
    ) => asServer(db, REPORT, [digest, address, first, last]);

    const gaps = (
      { website, connected }: Pick<AgentWithBooks, "website" | "connected">,
      last: string | null = LAST_MONTH,
      { digest = connected.digest, address = website.host } = {},
    ) => asServer(db, GAPS, [digest, address, last]);

    const proof = (
      { website, connected }: Pick<AgentWithBooks, "website" | "connected">,
      { digest = connected.digest, address = website.host } = {},
    ) => asServer(db, CAN, [digest, address]);

    const everyCall = async (world: AgentWithBooks, asked = {}) => [
      answerOf(await report(world, [null, null], asked)),
      answerOf(await gaps(world, LAST_MONTH, asked)),
      answerOf(await proof(world, asked)),
    ];

    const every = (answer: unknown) => [answer, answer, answer];

    it("gives the agent what its owner reads, whatever the order of the figures", async () => {
      await inTx(db, async () => {
        const world = await agentWithBooks(db);

        const said: string[] = [];

        for (const months of MONTHS) {
          const agents = JSON.stringify(
            inOrder(answerOf(await report(world, months))),
          );

          said.push(agents);
          expect(agents).toBe(
            JSON.stringify(inOrder(await annasReport(db, world, months))),
          );
        }

        for (const last of [
          LAST_MONTH,
          month(-6),
          month(-21),
          month(24),
          null,
        ]) {
          const agents = JSON.stringify(answerOf(await gaps(world, last)));
          said.push(agents);
          expect(agents).toBe(JSON.stringify(await annasGaps(db, world, last)));
        }

        for (const outcome of [
          "found",
          "before_opening",
          "month_unknown",
          "months_not_in_one_year",
        ]) {
          expect(said.join("\n")).toContain(`"${outcome}"`);
        }

        await expect(
          auditOf(db, world.tenant, "agent_request_refused"),
        ).resolves.toEqual([]);
      });
    }, 60_000);

    it.each(PAPER)(
      "refuses both reads and the proof when %s: %s, with the cause %s in the audit",
      async (_name, reason, cause, change) => {
        await inTx(db, async () => {
          const world = await agentWithBooks(db);
          await role(db, null);
          await change(db, world);
          await expect(everyCall(world)).resolves.toEqual(
            every(refusedFor(reason)),
          );
          await expect(
            auditOf(db, world.tenant, "agent_request_refused"),
          ).resolves.toMatchObject([
            { details: { cause, right: "accounting.view" } },
            { details: { cause, right: "accounting.view" } },
            { details: { cause, right: "accounting.view" } },
          ]);
        });
      },
      60_000,
    );

    it("refuses all three at another address, and for a token nobody has, which leaves no trace", async () => {
      await inTx(db, async () => {
        const world = await agentWithBooks(db);
        await expect(
          everyCall(world, { address: "b.example" }),
        ).resolves.toEqual(every(refusedFor("credential")));
        await expect(
          auditOf(db, world.tenant, "agent_request_refused"),
        ).resolves.toHaveLength(3);
        await expect(everyCall(world, { digest: UNKNOWN })).resolves.toEqual(
          every(refusedFor("credential")),
        );
        await expect(everyCall(world, { digest: null })).resolves.toEqual(
          every(refusedFor("credential")),
        );
        await expect(
          auditOf(db, world.tenant, "agent_request_refused"),
        ).resolves.toHaveLength(3);
        await expect(countsOf(db, world.agent.id)).resolves.toEqual([]);
      });
    }, 60_000);

    it("reads the connection's legal entity alone, and nothing once its owner has lost it", async () => {
      await inTx(db, async () => {
        const world = await agentWithBooks(db);
        const south = await addEntity(db, world.tenant);
        await giveEntity(db, world.anna, south);

        const elsewhere = {
          ...world,
          connected: await connect(db, world, { legal_entity_id: south }),
        };

        await expect(everyCall(world)).resolves.toMatchObject([
          { outcome: "found", legal_entity_id: world.north },
          { outcome: "found" },
          ALLOWED,
        ]);
        await expect(everyCall(elsewhere)).resolves.toEqual([
          { outcome: "multi_entity_not_ready" },
          { outcome: "multi_entity_not_ready" },
          ALLOWED,
        ]);
        await role(db, null);
        await db.query(
          "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = clock_timestamp(), withdrawn_by = $3 WHERE assignment_id = $1 AND legal_entity_id = $2",
          [world.anna.assignment, world.north, world.ben.user],
        );
        await expect(everyCall(world)).resolves.toEqual(
          every(refusedFor("right")),
        );
        const refusal = { details: { reason: "right", cause: "entity" } };
        await expect(
          auditOf(db, world.tenant, "agent_request_refused"),
        ).resolves.toMatchObject([refusal, refusal, refusal]);
        await expect(annasReport(db, world, [null, null])).resolves.toEqual({
          outcome: "not_found",
        });
      });
    }, 60_000);

    it("keeps a protected worker's name out", async () => {
      await inTx(db, async () => {
        const world = await agentWithBooks(db);
        const { org, relief } = world.book;
        const missionary = await worker(db, org, "restricted");
        await role(db, null);
        await db.query(
          "UPDATE public.funds SET name = 'Support of Sam Ortiz', fund_kind = 'missionary', missionary_id = $2 WHERE id = $1",
          [relief, missionary],
        );
        const said = JSON.stringify(await everyCall(world));
        expect(said).toContain(relief);
        expect(said).not.toContain("Ortiz");
      });
    }, 60_000);

    it("opens every new function to Core's server alone", async () => {
      await inTx(db, async () => {
        await role(db, null);

        const { rows } = await db.query<{ name: string; may: string[] }>(
          `SELECT name, ARRAY(SELECT r.rolname::text FROM pg_roles AS r
                    WHERE r.rolname IN ('anon', 'authenticated', 'authenticator', 'service_role')
                      AND has_function_privilege(r.oid, name, 'EXECUTE')) AS may
             FROM unnest($1::text[]) AS name`,
          [NEW_FUNCTIONS],
        );

        expect(rows).toEqual(
          NEW_FUNCTIONS.map((name) => ({ name, may: ["service_role"] })),
        );
      });
    });

    it("refuses a visitor, a signed-in person and the agent's owner", async () => {
      await inTx(db, async () => {
        const world = await books(db);
        const connected = await connect(db, world);

        const calls = [
          [TAKE, [connected.digest, world.website.host]],
          [REPORT, [connected.digest, world.website.host, null, null]],
          [GAPS, [connected.digest, world.website.host, LAST_MONTH]],
          [CAN, [connected.digest, world.website.host]],
        ] as const;

        const denied = { ok: false, code: "42501" };

        for (const [call, values] of calls) {
          await role(db, "anon");
          await expect(attempt(db, call, [...values])).resolves.toMatchObject(
            denied,
          );
          await expect(
            asCaller(db, world.anna, call, [...values]),
          ).resolves.toMatchObject(denied);
        }
      });
    });

    it("gives Core's server four columns of a token, and no inner function or count", async () => {
      await inTx(db, async () => {
        const world = await books(db);
        await connect(db, world);

        const ask = async (text: string): Promise<Attempt> =>
          await asServer(db, text, []);

        await expect(
          ask(
            "SELECT id, access_digest, refresh_digest, tenant_id FROM authz.agent_tokens",
          ),
        ).resolves.toMatchObject({ ok: true });

        for (const text of [
          "SELECT connection_id FROM authz.agent_tokens",
          "SELECT access_expires_at FROM authz.agent_tokens",
          "SELECT refresh_expires_at FROM authz.agent_tokens",
          "SELECT refresh_used_at FROM authz.agent_tokens",
          "SELECT 1 FROM authz.agent_connections",
          "SELECT 1 FROM private.agent_request_counts",
          "SELECT private.accounting_report(NULL, NULL, NULL, NULL)",
          "SELECT private.accounting_report_gaps(NULL, NULL, NULL)",
          "SELECT tenant_guard.begin_agent_command(NULL, NULL, NULL, NULL)",
        ]) {
          await expect(ask(text), text).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
        }
      });
    });

    it("goes back to what was there before, and forward again", async () => {
      await inTx(db, async () => {
        await role(db, null);

        const present = async () =>
          (
            await db.query<{ there: number }>(
              `SELECT count(to_regprocedure(name))::int
                      + (to_regclass('private.agent_request_counts') IS NOT NULL)::int AS there
                 FROM unnest($1::text[]) AS name`,
              [NEW_FUNCTIONS],
            )
          ).rows[0]?.there;

        await expect(present()).resolves.toBe(NEW_FUNCTIONS.length + 1);
        await db.query(agentReadsBackward());
        await expect(present()).resolves.toBe(0);
        await db.query(agentReadsForward());
        await expect(present()).resolves.toBe(NEW_FUNCTIONS.length + 1);
      });
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2898: an agent's request behind a person's command (committed sessions)",
  () => {
    const admin = new Client({ connectionString: ADMIN_URL });
    const person = new Client({ connectionString: ADMIN_URL });
    const server = new Client({ connectionString: ADMIN_URL });
    const worlds: Awaited<ReturnType<typeof newWorld>>[] = [];

    async function newWorld() {
      const world = await agentWithBooks(admin, `a-${randomUUID()}.example`);

      return { ...world, ...(await operatorOf(admin)) };
    }

    beforeAll(async () => {
      await Promise.all(
        [admin, person, server].map((client) => client.connect()),
      );
    });

    beforeEach(async () => {
      await admin.query("BEGIN");
      worlds.push(await newWorld());
      await admin.query("COMMIT");
    });

    afterEach(async () => {
      await Promise.all(
        [person, server].map((client) => client.query("ROLLBACK")),
      );

      for (const { tenant, anna, ben, operator, book } of worlds.splice(0)) {
        await removeOperator(admin, operator);
        await removeTenantsAndLogins(admin, {
          tenants: [tenant],
          users: [anna.user, ben.user, book.org.finance.user, operator],
        });
      }
    });

    afterAll(async () => {
      await Promise.all([admin, person, server].map((client) => client.end()));
    });

    function theWorld() {
      const world = worlds[0];

      if (!world) {
        throw new Error("no world was made");
      }

      return world;
    }

    async function changeOfAnnasRole(
      world: Awaited<ReturnType<typeof newWorld>>,
    ) {
      await admin.query("BEGIN");
      const command = await CHANGE_ROLE.prepare(admin, world);
      await admin.query("COMMIT");

      return command;
    }

    it.each(["COMMIT", "ROLLBACK"] as const)(
      "checks the right again after admission when the owner's change ends with %s",
      async (ending) => {
        const world = theWorld();
        const { tenant, agent, anna, connected, website } = world;

        await person.query("BEGIN");
        const human = await annasReport(person, world, [null, null]);
        await person.query("COMMIT");
        expect(human).toMatchObject({
          outcome: "found",
          legal_entity_id: world.north,
        });
        const { figures } = readRow(human);
        expect(Array.isArray(figures) && figures.length > 0).toBe(true);

        const caller = [connected.digest, website.host];
        await server.query("BEGIN");
        expect(answerOf(await asServer(server, TAKE, caller))).toEqual(
          ADMITTED,
        );
        await server.query("COMMIT");

        await person.query("BEGIN");

        const result = await setRights(person, anna, agent.id, {
          capabilities: [],
          version: agent.version,
        });

        expect(outcomeOf(result)).toMatchObject({ changed: true });

        await server.query("BEGIN");
        const pid = await pidOf(server);
        const report = asServer(server, REPORT, [...caller, null, null]);
        const waited = await blockedBy(admin, pid);
        await person.query(ending);
        const answer = answerOf(await report);
        await server.query("COMMIT");
        expect(waited).toBe(true);

        const revoked = ending === "COMMIT";
        expect(inOrder(answer)).toEqual(
          revoked ? refusedFor("right") : inOrder(human),
        );
        await person.query("BEGIN");
        const after = await annasReport(person, world, [null, null]);
        await person.query("COMMIT");
        expect(inOrder(after)).toEqual(inOrder(human));

        await admin.query("BEGIN");
        const changes = await auditOf(admin, tenant, "agent_rights_changed");
        const refusals = await auditOf(admin, tenant, "agent_request_refused");
        await admin.query("COMMIT");

        const changed = {
          user_id: anna.user,
          resource_id: agent.id,
          acted_by_agent: null,
        };

        const refusal = {
          details: { cause: "grant", right: "accounting.view" },
        };

        expect(changes).toMatchObject(revoked ? [changed] : []);
        expect(refusals).toMatchObject(revoked ? [refusal] : []);
      },
      60_000,
    );

    it("refuses a report that waited while its owner lost the Legal Entity, and records why", async () => {
      const world = theWorld();
      const { tenant, anna, ben, north, connected, website } = world;
      await person.query("BEGIN");
      await expect(
        setScope(person, ben, {
          membership: anna.assignment,
          entity: north,
          granted: false,
        }),
      ).resolves.toMatchObject({ ok: true });
      await server.query("BEGIN");
      const pid = await pidOf(server);

      const report = asServer(server, REPORT, [
        connected.digest,
        website.host,
        null,
        null,
      ]);

      await expect(blockedBy(admin, pid)).resolves.toBe(true);
      await person.query("COMMIT");
      expect(answerOf(await report)).toEqual(refusedFor("right"));
      await server.query("COMMIT");
      await admin.query("BEGIN");
      await expect(
        auditOf(admin, tenant, "agent_request_refused"),
      ).resolves.toMatchObject([
        { details: { reason: "right", cause: "entity" } },
      ]);
      await admin.query("COMMIT");
    }, 60_000);

    it("gives up a read after two seconds, says so, and leaves no audit row", async () => {
      const world = theWorld();
      const { tenant, connected, website } = world;
      const command = await changeOfAnnasRole(world);
      await person.query("BEGIN");
      await expect(command(person)).resolves.toMatchObject({ ok: true });

      for (const [text, values] of [
        [REPORT, [connected.digest, website.host, null, null]],
        [GAPS, [connected.digest, website.host, LAST_MONTH]],
        [CAN, [connected.digest, website.host]],
      ] as const) {
        const started = performance.now();
        await server.query("BEGIN");
        await expect(asServer(server, text, values)).resolves.toMatchObject({
          ok: false,
          code: "55P03",
        });
        await server.query("COMMIT");
        const waited = performance.now() - started;
        expect(waited).toBeGreaterThan(1900);
        expect(waited).toBeLessThan(6000);
      }

      await person.query("ROLLBACK");
      await admin.query("BEGIN");
      await expect(
        auditOf(admin, tenant, "agent_request_refused"),
      ).resolves.toEqual([]);
      await admin.query("COMMIT");
    }, 60_000);

    it("waits with an agent's first count while a command stops this agent, and not while one holds the organization", async () => {
      const world = theWorld();
      const { tenant, agent, connected, website } = world;
      const command = await changeOfAnnasRole(world);

      const take = async () => {
        await server.query("BEGIN");

        const answer = await asServer(server, TAKE, [
          connected.digest,
          website.host,
        ]);

        await server.query("COMMIT");

        return answer;
      };

      const admitted = { ok: true, rows: [{ r: { outcome: "admitted" } }] };
      await person.query("BEGIN");
      await expect(command(person)).resolves.toMatchObject({ ok: true });
      const started = performance.now();
      await expect(take()).resolves.toMatchObject({ ok: false, code: "55P03" });
      expect(performance.now() - started).toBeLessThan(6000);
      await person.query("ROLLBACK");
      await person.query("BEGIN");
      await person.query("SELECT private.lock_tenant($1)", [tenant]);
      await expect(countsOf(admin, agent.id)).resolves.toEqual([]);
      await expect(take()).resolves.toEqual(admitted);
      await person.query("ROLLBACK");
      await person.query("BEGIN");
      await expect(command(person)).resolves.toMatchObject({ ok: true });
      await expect(take()).resolves.toEqual(admitted);
      await person.query("ROLLBACK");
    }, 60_000);
  },
);

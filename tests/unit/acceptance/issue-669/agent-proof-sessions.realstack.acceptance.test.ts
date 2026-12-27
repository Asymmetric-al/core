import { randomUUID } from "node:crypto";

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

import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import { attempt, role } from "../issue-2681/wp8a-rest1-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  pidOf,
} from "../issue-2681/wp8a-rest2a-harness";
import { made, setRights, stopAgent } from "./agent-commands-harness";
import {
  books,
  connect,
  refusals,
  refusedWith,
  request,
} from "./agent-proof-harness";
import type { AgentRequest, Connected } from "./agent-proof-harness";
import { CHANGE_ROLE, INVITE, REVOKE } from "./agent-queue-commands";
import type { Work } from "./agent-queue-commands";
import { operatorOf, removeOperator, setStatusAsOperator } from "./nhi-harness";

const PLACES_OF_AN_ORGANIZATION = 5;

const LANES = 3;

const HOLD_MS = 300;

const STREAM_MS = 4000;

const NOT_GIVEN = "accounting.release";

const newWorld = async (db: Client) => {
  const world = await books(db);

  return {
    ...world,
    ...(await operatorOf(db)),
    connected: await connect(db, world),
  };
};

type World = Awaited<ReturnType<typeof newWorld>>;

type Outcome = { ok: boolean; code?: string };

type Ending = {
  name: string;
  reason: "credential" | "right";
  cause: string;
  prepare: (db: Client, world: World) => Promise<Work<Outcome>>;
};

const END_CONNECTION =
  "UPDATE authz.agent_connections SET ended_at = now(), end_cause = 'person' WHERE id = $1";

const ENDINGS: readonly Ending[] = [
  {
    name: "stop_agent",
    reason: "credential",
    cause: "inactive",
    prepare:
      async (_db, { ben, agent }) =>
      (db) =>
        stopAgent(db, ben, agent.id),
  },
  {
    name: "set_agent_rights",
    reason: "right",
    cause: "grant",
    prepare:
      async (_db, { anna, agent }) =>
      (db) =>
        setRights(db, anna, agent.id, {
          capabilities: [],
          version: agent.version,
        }),
  },
  {
    name: "revoke_membership",
    reason: "credential",
    cause: "owner_revoked",
    prepare: REVOKE.prepare,
  },
  {
    name: "change_membership_role",
    reason: "credential",
    cause: "owner_revoked",
    prepare: CHANGE_ROLE.prepare,
  },
  {
    name: "a suspension",
    reason: "credential",
    cause: "tenant_inactive",
    prepare: async (_db, world) => async (db) => {
      await setStatusAsOperator(db, world, world.tenant, "suspended");

      return { ok: true };
    },
  },
  {
    name: "the connection's end, behind the agent's queue",
    reason: "credential",
    cause: "credential_ended",
    prepare:
      async (_db, { tenant, connected }) =>
      async (db) => {
        await db.query("SELECT private.hold_agent_work($1)", [tenant]);

        return await attempt(db, END_CONNECTION, [connected.connection]);
      },
  },
  {
    name: "the connection's end, by its row alone",
    reason: "credential",
    cause: "credential_ended",
    prepare:
      async (_db, { connected }) =>
      (db) =>
        attempt(db, END_CONNECTION, [connected.connection]),
  },
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2898: an agent's proof holds until its work has committed (committed sessions)",
  () => {
    const admin = new Client({ connectionString: ADMIN_URL });

    const sessions = Array.from(
      { length: PLACES_OF_AN_ORGANIZATION + 1 },
      () => new Client({ connectionString: ADMIN_URL }),
    );

    const worlds: World[] = [];

    const world = () => {
      const current = worlds.at(-1);

      if (!current) {
        throw new Error("no world was made");
      }

      return current;
    };

    const session = (index: number) => {
      const client = sessions[index];

      if (!client) {
        throw new Error(`there is no session ${index}`);
      }

      return client;
    };

    async function committed<T>(work: Work<T>) {
      await admin.query("BEGIN");
      const answer = await work(admin);
      await admin.query("COMMIT");

      return answer;
    }

    const ask = (
      db: Client,
      connected: Pick<Connected, "digest"> = world().connected,
      asked: Partial<AgentRequest> = {},
    ) => request(db, world(), connected, asked);

    beforeAll(async () => {
      await Promise.all([admin, ...sessions].map((client) => client.connect()));
    });

    beforeEach(async () => {
      worlds.push(await committed(newWorld));
    });

    afterEach(async () => {
      await Promise.all(
        [admin, ...sessions].map((client) => client.query("ROLLBACK")),
      );

      for (const gone of worlds.splice(0)) {
        const { rows } = await admin.query(
          "SELECT DISTINCT user_id FROM authz.memberships WHERE tenant_id = $1",
          [gone.tenant],
        );

        await removeOperator(admin, gone.operator);
        await removeTenantsAndLogins(admin, {
          tenants: [gone.tenant],
          users: [
            gone.operator,
            ...readRows(rows).map(({ user_id }) => readText(user_id)),
          ],
        });
      }
    });

    afterAll(async () => {
      await Promise.all([admin, ...sessions].map((client) => client.end()));
    });

    const causes = async () =>
      (await refusals(admin, world().tenant)).map(({ details }) => details);

    const refusedFor = ({ reason, cause }: Ending) => [
      {
        reason,
        cause,
        right: "accounting.view",
        connection_id: world().connected.connection,
      },
    ];

    it.each(ENDINGS)(
      "$name first: the request waits for it, and is refused",
      async (ending) => {
        const work = await committed((db) => ending.prepare(db, world()));
        const [person, agent] = [session(0), session(1)];
        await person.query("BEGIN");
        await expect(work(person)).resolves.toMatchObject({ ok: true });
        await agent.query("BEGIN");
        const pid = await pidOf(agent);
        const answer = ask(agent);
        await expect(blockedBy(admin, pid)).resolves.toBe(true);
        await person.query("COMMIT");
        await expect(answer).resolves.toEqual(refusedWith(ending.reason));
        await agent.query("COMMIT");
        await expect(causes()).resolves.toEqual(refusedFor(ending));
      },
    );

    it.each(ENDINGS)(
      "the request first: $name waits until its work is done, and the next request is refused",
      async (ending) => {
        const work = await committed((db) => ending.prepare(db, world()));
        const [person, agent] = [session(0), session(1)];
        await agent.query("BEGIN");
        await expect(ask(agent)).resolves.toMatchObject({
          rows: [{ refusal: null }],
        });
        await person.query("BEGIN");
        const pid = await pidOf(person);
        const answer = work(person);
        await expect(blockedBy(admin, pid)).resolves.toBe(true);
        await agent.query("COMMIT");
        await expect(answer).resolves.toMatchObject({ ok: true });
        await person.query("COMMIT");
        await expect(causes()).resolves.toEqual([]);
        await expect(committed((db) => ask(db))).resolves.toEqual(
          refusedWith(ending.reason),
        );
        await expect(causes()).resolves.toEqual(refusedFor(ending));
      },
    );

    it.each([
      [
        "an expired token",
        "credential_expired",
        "UPDATE authz.agent_tokens SET access_expires_at = now() WHERE connection_id = $1",
      ],
      [
        "a token of an expired connection",
        "credential_expired",
        "UPDATE authz.agent_connections SET expires_at = now() WHERE id = $1",
      ],
      ["a token of an ended connection", "credential_ended", END_CONNECTION],
    ])(
      "answers %s at once while a person's command is open, and holds nobody's row",
      async (_name, cause, sql) => {
        const { anna, agent: working, connected } = world();
        await committed((db) => db.query(sql, [connected.connection]));

        const commands = await committed(async (db) => [
          await CHANGE_ROLE.prepare(db, world()),
          (open: Client) => stopAgent(open, world().ben, working.id),
        ]);

        const [person, agent, other] = [session(0), session(1), session(2)];

        for (const command of commands) {
          await person.query("BEGIN");
          await expect(command(person)).resolves.toMatchObject({ ok: true });
          await agent.query("BEGIN");
          await agent.query("SET LOCAL lock_timeout = '500ms'");
          await expect(ask(agent)).resolves.toEqual(refusedWith("credential"));
          await person.query("ROLLBACK");
          await other.query("BEGIN");

          for (const [table, id] of [
            ["authz.memberships", anna.assignment],
            ["authz.service_accounts", working.id],
            ["authz.agent_connections", connected.connection],
          ]) {
            const { rowCount } = await other.query(
              `SELECT 1 FROM ${table} WHERE id = $1 FOR UPDATE SKIP LOCKED`,
              [id],
            );

            expect([table, rowCount]).toEqual([table, 1]);
          }

          await other.query("ROLLBACK");
          await agent.query("COMMIT");
        }

        await expect(causes()).resolves.toMatchObject([{ cause }, { cause }]);
      },
    );

    it.each([
      [
        "token",
        "UPDATE authz.agent_tokens SET access_expires_at = clock_timestamp() + interval '1 second' WHERE connection_id = $1",
      ],
      [
        "connection",
        "UPDATE authz.agent_connections SET expires_at = clock_timestamp() + interval '1 second' WHERE id = $1",
      ],
    ])(
      "refuses a request whose %s ends while it waits for a person's command",
      async (_name, sql) => {
        const { ben, agent: working, connected } = world();
        const [person, agent] = [session(0), session(1)];
        await person.query("BEGIN");
        await expect(stopAgent(person, ben, working.id)).resolves.toMatchObject(
          { ok: true },
        );
        await agent.query("BEGIN");
        const pid = await pidOf(agent);
        await committed((db) => db.query(sql, [connected.connection]));
        const answer = ask(agent);
        await expect(blockedBy(admin, pid)).resolves.toBe(true);
        await admin.query("SELECT pg_sleep(1.1)");
        await person.query("ROLLBACK");
        await expect(answer).resolves.toEqual(refusedWith("credential"));
        await agent.query("COMMIT");
        await expect(causes()).resolves.toMatchObject([
          { cause: "credential_expired" },
        ]);
      },
    );

    it("keeps the record of a refusal when the caller has committed", async () => {
      await expect(
        committed((db) => ask(db, undefined, { address: "b.example" })),
      ).resolves.toEqual(refusedWith("credential"));
      await expect(causes()).resolves.toMatchObject([{ cause: "address" }]);
    });

    it("lets two requests of one agent work at once, and answers busy to the third, without a wait or a record", async () => {
      const other = await committed((db) => connect(db, world()));

      for (const index of [0, 1, 2]) {
        await session(index).query("BEGIN");
      }

      const answers = [
        await ask(session(0)),
        await ask(session(1), other),
        await ask(session(2)),
      ];

      expect(answers).toMatchObject([
        { rows: [{ refusal: null }] },
        { rows: [{ refusal: null }] },
        refusedWith("busy"),
      ]);
      await session(2).query("COMMIT");
      await session(0).query("COMMIT");
      await expect(committed((db) => ask(db))).resolves.toMatchObject({
        rows: [{ refusal: null }],
      });
      await expect(causes()).resolves.toEqual([]);
    });

    it("lets five requests of one organization work at once, and answers busy to the sixth; another organization is not in the count", async () => {
      const connections = await committed(async (db) => {
        const current = world();
        const all = [current.connected];

        for (const name of ["Second", "Third"]) {
          const agent = await made(db, current.anna, {
            name,
            id: randomUUID(),
          });

          all.push(await connect(db, { ...current, agent }));
        }

        return all;
      });

      const answers: unknown[] = [];

      for (const [index, client] of sessions.entries()) {
        await client.query("BEGIN");
        answers.push(
          await ask(
            client,
            connections[Math.floor(index / 2)] ?? world().connected,
          ),
        );
      }

      expect(answers).toMatchObject([
        ...Array.from({ length: PLACES_OF_AN_ORGANIZATION }, () => ({
          rows: [{ refusal: null }],
        })),
        refusedWith("busy"),
      ]);

      worlds.push(await committed(newWorld));
      await expect(committed((db) => ask(db))).resolves.toMatchObject({
        rows: [{ refusal: null }],
      });
    });

    it("a stream of refused requests that overlap does not hold off a person's command", async () => {
      const command = await committed((db) => INVITE.prepare(db, world()));
      const refused: number[] = [];
      const done = new AbortController();
      const started = performance.now();

      const lane = async (db: Client, index: number) => {
        await db.query("SELECT pg_sleep($1)", [
          (index * HOLD_MS) / LANES / 1000,
        ]);

        while (
          !done.signal.aborted &&
          performance.now() - started < STREAM_MS
        ) {
          await db.query("BEGIN");
          await expect(
            ask(db, undefined, { capability: NOT_GIVEN }),
          ).resolves.toEqual(refusedWith("right"));
          refused.push(performance.now());
          await db.query("SELECT pg_sleep($1)", [HOLD_MS / 1000]);
          await db.query("COMMIT");
        }
      };

      const stream = Promise.all(sessions.slice(0, LANES).map(lane));

      try {
        await expect
          .poll(() => refused.length, { timeout: 10_000 })
          .toBeGreaterThan(LANES);
        const asked = performance.now();
        await expect(committed(command)).resolves.toMatchObject({ ok: true });
        const finished = performance.now();
        expect(
          refused.filter((at) => at > asked && at < finished).length,
        ).toBeLessThanOrEqual(LANES);
        expect(finished - asked).toBeLessThan(STREAM_MS / 2);
      } finally {
        done.abort();
        await stream;
      }
    }, 30_000);

    it("holds its queues, its organization, its owner, its agent and its connection, and no Site or name", async () => {
      const agent = session(0);
      await agent.query("BEGIN");
      await ask(agent);

      const other = session(1);

      const free = async (table: string, id: string) => {
        await other.query("BEGIN");
        await role(other, null);

        const { rowCount } = await other.query(
          `SELECT 1 FROM ${table} WHERE id::text = $1 FOR UPDATE SKIP LOCKED`,
          [id],
        );

        await other.query("ROLLBACK");

        return rowCount === 1;
      };

      const { tenant, anna, agent: working, connected, website } = world();

      expect([
        await free("public.tenants", tenant),
        await free("authz.memberships", anna.assignment),
        await free("authz.service_accounts", working.id),
        await free("authz.agent_connections", connected.connection),
        await free("authz.agent_tokens", connected.token),
        await free("public.sites", website.site),
      ]).toEqual([false, false, false, false, true, true]);

      const { rows } = await other.query(
        "SELECT 1 FROM public.site_domains WHERE host = $1 FOR UPDATE SKIP LOCKED",
        [website.host],
      );

      expect(rows).toHaveLength(1);
    });
  },
);

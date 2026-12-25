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
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  pidOf,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Attempt } from "../issue-2681/wp8a-rest2a-harness";
import {
  LENDABLE,
  administrators,
  made,
  makeAgent,
  setRights,
  stopAgent,
} from "./agent-commands-harness";
import {
  CHANGE_ROLE,
  COMMANDS,
  INVITE,
  REVOKE,
  WITHDRAW_ENTITIES,
} from "./agent-queue-commands";
import type { Work } from "./agent-queue-commands";
import {
  REFUSED,
  actAsAgent,
  one,
  operatorOf,
  removeOperator,
  setStatusAsOperator,
} from "./nhi-harness";

const LANES = 3;

const HOLD_MS = 300;

const STREAM_MS = 4000;

const ROUNDS = 40;

const newWorld = async (db: Client) => ({
  ...(await administrators(db)),
  ...(await operatorOf(db)),
});

type World = Awaited<ReturnType<typeof newWorld>>;

type Agent = Awaited<ReturnType<typeof made>>;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2898: commands that end or narrow a membership wait their turn, not for a gap (committed sessions)",
  () => {
    const admin = new Client({ connectionString: ADMIN_URL });

    const lanes = Array.from(
      { length: LANES },
      () => new Client({ connectionString: ADMIN_URL }),
    );

    const [first, second, third] = lanes;
    const worlds: World[] = [];

    const world = () => {
      const current = worlds.at(-1);

      if (!current) {
        throw new Error("no world was made");
      }

      return current;
    };

    async function committed<T>(work: Work<T>) {
      await admin.query("BEGIN");
      const answer = await work(admin);
      await admin.query("COMMIT");

      return answer;
    }

    const act =
      (agent: Agent): Work<Attempt> =>
      (db) =>
        actAsAgent(db, {
          tenant: world().tenant,
          agent: agent.id,
          owner: world().anna.assignment,
          epoch: 0,
          capability: LENDABLE,
        });

    const inOneTransaction = async <T>(db: Client, work: Work<T>) => {
      await db.query("BEGIN");

      try {
        return await work(db);
      } finally {
        await db.query("COMMIT");
      }
    };

    beforeAll(async () => {
      await Promise.all([admin, ...lanes].map((client) => client.connect()));
    });

    beforeEach(async () => {
      worlds.push(await committed(newWorld));
    });

    afterEach(async () => {
      await Promise.all(
        [admin, ...lanes].map((client) => client.query("ROLLBACK")),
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
      await Promise.all([admin, ...lanes].map((client) => client.end()));
    });

    it.each(COMMANDS)(
      "$name is done within one request's length while an agent's requests overlap without a gap",
      async ({ prepare, withoutHosts }) => {
        const agent = await committed((db) => made(db, world().anna));
        const command = await committed((db) => prepare(db, world()));
        const granted: number[] = [];
        const refused: number[] = [];
        const done = new AbortController();
        const started = performance.now();

        const work = async (db: Client, lane: number) => {
          await db.query("SELECT pg_sleep($1)", [
            (lane * HOLD_MS) / LANES / 1000,
          ]);

          while (
            !done.signal.aborted &&
            performance.now() - started < STREAM_MS
          ) {
            await db.query("BEGIN");
            const { ok } = await act(agent)(db);
            (ok ? granted : refused).push(performance.now());
            await db.query("SELECT pg_sleep($1)", [HOLD_MS / 1000]);
            await db.query("COMMIT");
          }
        };

        const stream = Promise.all(lanes.map(work));

        try {
          await expect.poll(() => granted.length).toBeGreaterThan(LANES);
          const asked = performance.now();

          const { answer, answered } = await inOneTransaction(
            admin,
            async (db) => ({
              answer: await command(db),
              answered: performance.now(),
            }),
          );

          const finished = performance.now();

          expect([undefined, withoutHosts]).toContain(answer.code);
          expect(refused.filter((at) => at < answered)).toEqual([]);
          expect(
            granted.filter((at) => at > asked && at < finished).length,
          ).toBeLessThanOrEqual(LANES);
          expect(finished - asked).toBeLessThan(STREAM_MS / 2);
        } finally {
          done.abort();
          await stream;
        }
      },
      30_000,
    );

    const beside = [
      {
        other: "make_agent",
        ask: () => (db: Client) =>
          makeAgent(db, world().ben, { name: "Beside" }),
      },
      {
        other: "set_agent_rights",
        ask: (agent: Agent) => (db: Client) =>
          setRights(db, world().anna, agent.id, {
            capabilities: [],
            version: agent.version,
          }),
      },
      {
        other: "stop_agent",
        ask: (agent: Agent) => (db: Client) =>
          stopAgent(db, world().ben, agent.id),
      },
      {
        other: "a suspension",
        refusal: "42501",
        ask: () => async (db: Client) => {
          await setStatusAsOperator(db, world(), world().tenant, "suspended");

          return { ok: true, code: undefined };
        },
      },
    ];

    const pairs = [REVOKE, CHANGE_ROLE, WITHDRAW_ENTITIES, INVITE].flatMap(
      ({ name, prepare }) =>
        beside.flatMap((pair) => [
          { ...pair, name, prepare, isFirst: true },
          { ...pair, name, prepare, isFirst: false },
        ]),
    );

    it.each(pairs)(
      "$name and $other both end while an agent works (the command asked first: $isFirst)",
      async ({ prepare, ask, refusal, isFirst }) => {
        const agent = await committed((db) => made(db, world().anna));
        const command = await committed((db) => prepare(db, world()));
        const other = ask(agent);

        if (!first || !second || !third) {
          throw new Error("three sessions are needed");
        }

        await first.query("BEGIN");
        await expect(act(agent)(first)).resolves.toMatchObject({ ok: true });

        const waiting = async (
          db: Client,
          work: Work<{ ok: boolean; code?: string }>,
        ) => {
          await db.query("BEGIN");
          const pid = await pidOf(db);

          const ending = (async () => {
            const answer = await work(db);
            await db.query("COMMIT");

            return answer;
          })();

          await expect(blockedBy(admin, pid)).resolves.toBe(true);

          return { ending };
        };

        const earlier = await waiting(second, isFirst ? command : other);
        const later = await waiting(third, isFirst ? other : command);
        await first.query("COMMIT");
        const answers = [await earlier.ending, await later.ending];
        expect(answers.map(({ code }) => code)).not.toContain("40P01");
        expect([undefined, refusal]).toContain(answers[0]?.code);
      },
    );

    it.each([REVOKE, CHANGE_ROLE])(
      "$name before the agent's request: the request waits and is refused",
      async ({ prepare }) => {
        const agent = await committed((db) => made(db, world().anna));
        const command = await committed((db) => prepare(db, world()));

        if (!first || !second) {
          throw new Error("two sessions are needed");
        }

        await first.query("BEGIN");
        await expect(command(first)).resolves.toMatchObject({ ok: true });
        await second.query("BEGIN");
        const pid = await pidOf(second);
        const request = act(agent)(second);
        await expect(blockedBy(admin, pid)).resolves.toBe(true);
        await first.query("COMMIT");
        await expect(request).resolves.toMatchObject(REFUSED);
      },
    );

    it("holds up no request for someone who may not use these commands", async () => {
      const agent = await committed((db) => made(db, world().anna));

      const [revoke, withdraw] = await committed(async (db) => [
        await REVOKE.prepare(db, world()),
        await WITHDRAW_ENTITIES.prepare(db, world()),
      ]);

      await committed((db) =>
        db.query(
          "UPDATE authz.memberships SET is_tenant_admin = false WHERE id = $1",
          [world().ben.assignment],
        ),
      );

      if (!first || !second) {
        throw new Error("two sessions are needed");
      }

      await first.query("BEGIN");
      await expect(act(agent)(first)).resolves.toMatchObject({ ok: true });
      await second.query("BEGIN");
      await second.query("SET LOCAL lock_timeout = '2s'");

      for (const command of [revoke, withdraw]) {
        await expect(command(second)).resolves.toMatchObject({
          ok: false,
          code: "42501",
        });
      }
    });

    it(`never deadlocks: ${ROUNDS} rounds of these commands beside every command about agents, with no order`, async () => {
      const answers = new Map<string, number>();

      const note = (code: string) =>
        answers.set(code, (answers.get(code) ?? 0) + 1);

      const { anna, ben, tenant } = world();

      const run = async (db: Client, work: Work<unknown>) => {
        await db.query("BEGIN");

        try {
          const text = JSON.stringify((await work(db)) ?? { ok: true });
          note(/"code":"(\w+)"/.exec(text)?.[1] ?? "ok");
          await db.query("COMMIT");
        } catch (error) {
          note(/deadlock|40P01/.test(String(error)) ? "40P01" : "thrown");
          await db.query("ROLLBACK");
        }
      };

      const giveUp =
        (work: Work<Attempt>): Work<unknown> =>
        async (db) => {
          await db.query("SAVEPOINT before_the_end");
          const answer = await work(db);
          await db.query("SELECT pg_sleep(0.01)");
          await db.query("ROLLBACK TO SAVEPOINT before_the_end");

          return answer;
        };

      for (let round = 0; round < ROUNDS; round += 1) {
        const agent = await committed((db) =>
          made(db, anna, { name: `Round ${round}` }),
        );

        const ending = await committed(async (db) => {
          const works: Work<unknown>[] = [];

          for (const { prepare } of COMMANDS) {
            works.push(giveUp(await prepare(db, world())));
          }

          return works;
        });

        const others: Work<unknown>[] = [
          (db) => makeAgent(db, ben, { name: `Beside ${round}` }),
          (db) =>
            setRights(db, anna, agent.id, {
              capabilities: [LENDABLE],
              version: agent.version,
            }),
          act(agent),
          (db) => stopAgent(db, anna, agent.id),
          async (db) => {
            await setStatusAsOperator(db, world(), tenant, "suspended");
            await setStatusAsOperator(db, world(), tenant, "active");
          },
        ];

        const pick = (works: Work<unknown>[], index: number) =>
          works[index % works.length] ?? act(agent);

        await Promise.all([
          run(admin, pick(ending, round)),
          ...lanes.map((db, lane) =>
            run(
              db,
              lane === 0
                ? pick(ending, round * 2 + 1)
                : pick(others, round + lane),
            ),
          ),
        ]);
      }

      expect(answers.get("40P01") ?? 0).toBe(0);
      expect(answers.get("ok")).toBeGreaterThan(ROUNDS * 2);
      await expect(
        one(admin, "SELECT status FROM public.tenants WHERE id = $1", [tenant]),
      ).resolves.toEqual({ status: "active" });
    }, 120_000);
  },
);

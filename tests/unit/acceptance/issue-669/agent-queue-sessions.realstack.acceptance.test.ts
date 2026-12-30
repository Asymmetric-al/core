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

import { randomUUID } from "node:crypto";

import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import {
  readBlockingPids,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  pidOf,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  asCaller,
  attempt,
  enterAs,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import type { Staff } from "../issue-2681/wp8a-rest1-harness";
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
  STOP,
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

const CORE_HOST = "localhost:3130";

const QUEUES = [
  "agent_work_organization:",
  "agent_work_members:",
  "agent_work:",
] as const;

const ids = {
  first: () => `0${randomUUID().slice(1)}`,
  low: () => `2${randomUUID().slice(1)}`,
  middle: () => `8${randomUUID().slice(1)}`,
  last: () => `f${randomUUID().slice(1)}`,
};

async function placed(db: Client, who: Staff, assignment: string) {
  await db.query("UPDATE authz.memberships SET id = $1 WHERE id = $2", [
    assignment,
    who.assignment,
  ]);

  return { ...who, assignment };
}

const workAsPerson = async (db: Client, who: Staff, capability: string) => {
  await enterAs(db, "tenant_guard", who.tenant);

  return await attempt(
    db,
    "SELECT tenant_guard.lock_live_assignment(ROW($1, $2, $3, NULL, NULL, NULL)::tenant_guard.command_context, $4)",
    [who.user, who.tenant, who.assignment, capability],
  );
};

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
    const passing = new Client({ connectionString: ADMIN_URL });
    const worlds: World[] = [];
    let addedHost = false;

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
      await Promise.all(
        [admin, passing, ...lanes].map((client) => client.connect()),
      );

      const { rowCount } = await admin.query(
        "INSERT INTO private.core_surface_hosts (surface, host) VALUES ('staff', $1) ON CONFLICT (surface) DO NOTHING",
        [CORE_HOST],
      );

      addedHost = rowCount === 1;
    });

    beforeEach(async () => {
      worlds.push(await committed(newWorld));
    });

    afterEach(async () => {
      await Promise.all(
        [admin, passing, ...lanes].map((client) => client.query("ROLLBACK")),
      );

      for (const gone of worlds.splice(0)) {
        const { rows } = await admin.query(
          `SELECT user_id FROM authz.memberships WHERE tenant_id = $1
            UNION
           SELECT person.id FROM auth.users AS person
             JOIN public.membership_invitations AS invitation
               ON invitation.email_normalized = lower(person.email)
            WHERE invitation.tenant_id = $1`,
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
      if (addedHost) {
        await admin.query(
          "DELETE FROM private.core_surface_hosts WHERE surface = 'staff' AND host = $1",
          [CORE_HOST],
        );
      }

      await Promise.all(
        [admin, passing, ...lanes].map((client) => client.end()),
      );
    });

    const blockersOf = async (pid: number) =>
      readBlockingPids(
        (await one(admin, "SELECT pg_blocking_pids($1) AS pids", [pid])).pids,
      );

    const waitsFor = async (pid: number, blocker: number) => {
      await expect
        .poll(() => blockersOf(pid), { timeout: 10_000 })
        .toContain(blocker);
    };

    async function begun(db: Client, work: Work<Attempt>) {
      await db.query("BEGIN");
      const pid = await pidOf(db);

      const ending = (async () => {
        const answer = await work(db);
        await db.query("COMMIT");

        return answer;
      })();

      return { pid, ending };
    }

    async function blockersUntilDone(work: Work<Attempt>) {
      await passing.query("BEGIN");
      await passing.query("SET LOCAL lock_timeout = '3s'");
      const pid = await pidOf(passing);
      const blockers = new Set<number>();
      const done = new AbortController();

      const ending = (async () => {
        try {
          return await work(passing);
        } finally {
          await passing.query("COMMIT");
          done.abort();
        }
      })();

      while (!done.signal.aborted) {
        for (const blocker of await blockersOf(pid)) {
          blockers.add(blocker);
        }
      }

      return { answer: await ending, blockers: [...blockers] };
    }

    it.each([...COMMANDS, STOP])(
      "$name is done within one request's length while an agent's requests overlap without a gap",
      async ({ prepare }) => {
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
          await expect
            .poll(() => granted.length, { timeout: 10_000 })
            .toBeGreaterThan(LANES);
          const asked = performance.now();

          const { answer, answered } = await inOneTransaction(
            admin,
            async (db) => ({
              answer: await command(db),
              answered: performance.now(),
            }),
          );

          const finished = performance.now();

          expect(answer.code).toBeUndefined();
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
        refusal: "42501",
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
        const codes = answers.map(({ code }) => code);
        expect(codes).toContain(undefined);
        expect([undefined, refusal]).toEqual(expect.arrayContaining(codes));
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

    it("lets a revocation and a stop pass an invitation that waits for people's commands", async () => {
      const { tenant, anna, ben } = world();

      const { agent, finance, leaver } = await committed(async (db) => ({
        agent: await made(db, anna),
        finance: await staff(db, { tenant }, "finance"),
        leaver: await staff(db, { tenant }, "mobilizer"),
      }));

      const invite = await committed((db) => INVITE.prepare(db, world()));

      if (!first || !second || !third) {
        throw new Error("three sessions are needed");
      }

      await first.query("BEGIN");
      const long = await pidOf(first);
      await expect(
        workAsPerson(first, finance, "accounting.view"),
      ).resolves.toMatchObject({ ok: true });
      const invitation = await begun(third, invite);
      await waitsFor(invitation.pid, long);
      await second.query("BEGIN");
      const overlapping = await pidOf(second);
      await expect(
        workAsPerson(second, finance, "accounting.view"),
      ).resolves.toMatchObject({ ok: true });
      await first.query("COMMIT");
      await waitsFor(invitation.pid, overlapping);

      for (const work of [
        (db: Client) =>
          asCaller(
            db,
            ben,
            "SELECT public.revoke_membership($1, $2, 'Leaves') AS r",
            [tenant, leaver.assignment],
          ),
        (db: Client) => stopAgent(db, ben, agent.id),
      ]) {
        const { answer, blockers } = await blockersUntilDone(work);
        expect(blockers).not.toContain(invitation.pid);
        expect(answer).toMatchObject({ ok: true });
      }

      await waitsFor(invitation.pid, overlapping);
      await second.query("COMMIT");
      await expect(invitation.ending).resolves.toMatchObject({ ok: true });
    });

    it("lets a stop pass a revocation that waits for another administrator's command", async () => {
      const { tenant, anna } = world();

      const { agent, busy, cara, leaver } = await committed(async (db) => ({
        agent: await made(db, anna),
        busy: await placed(
          db,
          await staff(db, { tenant }, "admin"),
          ids.first(),
        ),
        cara: await placed(
          db,
          await staff(db, { tenant }, "admin"),
          ids.last(),
        ),
        leaver: await staff(db, { tenant }, "mobilizer"),
      }));

      if (!first || !second) {
        throw new Error("two sessions are needed");
      }

      await first.query("BEGIN");
      const long = await pidOf(first);
      await expect(
        workAsPerson(first, busy, "people.manage_members"),
      ).resolves.toMatchObject({ ok: true });

      const revocation = await begun(second, (db) =>
        asCaller(
          db,
          anna,
          "SELECT public.revoke_membership($1, $2, 'Leaves') AS r",
          [tenant, leaver.assignment],
        ),
      );

      await waitsFor(revocation.pid, long);

      const { answer, blockers } = await blockersUntilDone((db) =>
        stopAgent(db, cara, agent.id),
      );

      expect(blockers).not.toContain(revocation.pid);
      expect(answer).toMatchObject({ ok: true });
      await waitsFor(revocation.pid, long);
      await first.query("COMMIT");
      await expect(revocation.ending).resolves.toMatchObject({ ok: true });
    });

    it.each(QUEUES.map((queue, index) => ({ queue, before: index })))(
      "a request that waits at $queue holds only the queues before it",
      async ({ queue, before }) => {
        const agent = await committed((db) => made(db, world().anna));
        const { tenant } = world();

        if (!first || !second) {
          throw new Error("two sessions are needed");
        }

        await first.query("BEGIN");
        await first.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [queue + tenant],
        );
        const request = await begun(second, act(agent));
        await waitsFor(request.pid, await pidOf(first));

        const { rows } = await admin.query(
          `SELECT q.name
             FROM unnest($1::text[]) WITH ORDINALITY AS q(name, place)
             JOIN pg_locks AS l
               ON l.locktype = 'advisory' AND l.objsubid = 1
              AND (l.classid::bigint << 32) | l.objid::bigint = hashtextextended(q.name || $2, 0)
            WHERE l.pid = $3 AND l.granted
            ORDER BY q.place`,
          [QUEUES, tenant, request.pid],
        );

        expect(readRows(rows).map(({ name }) => name)).toEqual(
          QUEUES.slice(0, before),
        );
        await first.query("COMMIT");
        await expect(request.ending).resolves.toMatchObject({ ok: true });
      },
    );

    describe("a role change back into a team the person was in, beside a revocation of that ended membership", () => {
      it.each([
        { place: "before", isFirst: true },
        { place: "after", isFirst: true },
        { place: "before", isFirst: false },
        { place: "after", isFirst: false },
      ] as const)(
        "both answer, with the ended row $place the administrators' (the role change asked first: $isFirst)",
        async ({ place, isFirst }) => {
          const { tenant } = world();
          const old = place === "before" ? ids.first() : ids.last();

          const { ben, cara, dan, gate } = await committed(async (db) => {
            const people = {
              ben: await placed(
                db,
                await staff(db, { tenant }, "admin"),
                ids.middle(),
              ),
              cara: await staff(db, { tenant }, "admin"),
              dan: await placed(
                db,
                await staff(db, { tenant }, "development"),
                ids.low(),
              ),
              gate: await placed(
                db,
                await staff(db, { tenant }, "admin"),
                `e${randomUUID().slice(1)}`,
              ),
            };

            await db.query(
              `INSERT INTO authz.memberships (id, user_id, tenant_id, role, staff_role, is_active)
               VALUES ($1, $2, $3, 'staff', 'mobilizer', true)`,
              [old, people.dan.user, tenant],
            );
            await db.query(
              "UPDATE authz.memberships SET is_active = false WHERE id = $1",
              [old],
            );

            return people;
          });

          const { version } = await one(
            admin,
            "SELECT updated_at::text AS version FROM authz.memberships WHERE id = $1",
            [dan.assignment],
          );

          if (!first || !second || !third) {
            throw new Error("three sessions are needed");
          }

          const move: Work<Attempt> = (db) =>
            asCaller(
              db,
              ben,
              "SELECT public.change_membership_role($1, $2, 'staff', 'mobilizer', false, 'Moves back', $3::timestamptz) AS r",
              [tenant, dan.assignment, version],
            );

          const revoke: Work<Attempt> = (db) =>
            asCaller(
              db,
              cara,
              "SELECT public.revoke_membership($1, $2, 'Left long ago') AS r",
              [tenant, old],
            );

          await first.query("BEGIN");
          await first.query(
            "SELECT id FROM authz.memberships WHERE id = $1 FOR SHARE",
            [gate.assignment],
          );
          const earlier = await begun(second, isFirst ? move : revoke);
          await waitsFor(earlier.pid, await pidOf(first));
          const other = await begun(third, isFirst ? revoke : move);
          await waitsFor(other.pid, earlier.pid);
          await first.query("COMMIT");
          const answers = [await earlier.ending, await other.ending];

          expect(isFirst ? answers : answers.toReversed()).toMatchObject([
            { ok: true },
            isFirst ? { ok: true } : { ok: false, code: "P0002" },
          ]);
        },
      );
    });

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

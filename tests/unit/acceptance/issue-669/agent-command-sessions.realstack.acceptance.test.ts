import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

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
  vi,
} from "vitest";

import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readBlockingPids } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  pidOf,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Attempt } from "../issue-2681/wp8a-rest2a-harness";
import { attempt, enterAs } from "../issue-2681/wp8a-rest1-harness";
import { endAssignment } from "../issue-3581/assignment-legal-entities-harness";
import {
  LENDABLE,
  LIVE,
  administrators,
  agentRow,
  changeRole,
  grantRows,
  insertLiveAgents,
  made,
  makeAgent,
  setRights,
  stopAgent,
  stoppedBy,
} from "./agent-commands-harness";
import {
  REFUSED,
  actAsAgent,
  lockAgent,
  one,
  operatorOf,
  removeOperator,
  setStatusAsOperator,
} from "./nhi-harness";

type World = Awaited<ReturnType<typeof administrators>> &
  Awaited<ReturnType<typeof operatorOf>>;

type Work<T> = (db: Client) => Promise<T>;

const OK = { ok: true };

const STOPPED = { ok: false, code: "55000", hint: "AGENT_STOPPED" };

const NOT_LIVE = { ok: false, code: "42501" };

const STOP_LIMIT_MS = 3000;
const QUEUE_SETUP_MS = 5000;

const newWorld: Work<World> = async (db) => ({
  ...(await administrators(db)),
  ...(await operatorOf(db)),
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2310: two people at the same moment (committed sessions)",
  () => {
    const admin = new Client({ connectionString: ADMIN_URL });
    const left = new Client({ connectionString: ADMIN_URL });
    const right = new Client({ connectionString: ADMIN_URL });
    const sessions = [admin, left, right];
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

    async function inOrder<A, B>(first: Work<A>, second: Work<B>) {
      const early = await first(left);
      const pid = await pidOf(right);
      const waiting = second(right);
      await expect(blockedBy(admin, pid)).resolves.toBe(true);
      await left.query("COMMIT");
      const late = await waiting;
      await right.query("COMMIT");

      return [early, late] as const;
    }

    const liveAgents = async (owner?: string) => {
      const { live } = await one(
        admin,
        `SELECT count(*)::int AS live FROM authz.service_accounts
          WHERE tenant_id = $1 AND is_active AND ($2::uuid IS NULL OR owner_membership_id = $2)`,
        [world().tenant, owner ?? null],
      );

      return live;
    };

    beforeAll(async () => {
      await Promise.all(sessions.map((client) => client.connect()));
    });

    beforeEach(async () => {
      worlds.push(await committed(newWorld));
      await Promise.all([left.query("BEGIN"), right.query("BEGIN")]);
    });

    afterEach(async () => {
      await Promise.all(sessions.map((client) => client.query("ROLLBACK")));

      for (const gone of worlds.splice(0)) {
        await removeOperator(admin, gone.operator);
        await removeTenantsAndLogins(admin, {
          tenants: [gone.tenant],
          users: [gone.anna.user, gone.ben.user, gone.operator],
        });
      }
    });

    afterAll(async () => {
      await Promise.all(sessions.map((client) => client.end()));
    });

    it("gives the fiftieth place to one of two people", async () => {
      const { anna, ben } = world();
      await committed((db) => insertLiveAgents(db, anna, 49));

      const [first, second] = await inOrder(
        (db) => makeAgent(db, anna, { name: "Mine" }),
        (db) => makeAgent(db, ben, { name: "Yours" }),
      );

      expect(first).toMatchObject(OK);
      expect(second).toMatchObject({
        ok: false,
        code: "55000",
        hint: "AGENT_LIMIT_REACHED",
      });
      await expect(liveAgents()).resolves.toBe(50);
    });

    it("makes one agent of two clicks with one id", async () => {
      const { anna } = world();
      const asked = { id: randomUUID() };

      const [first, second] = await inOrder(
        (db) => made(db, anna, asked),
        (db) => made(db, anna, asked),
      );

      expect(first.changed).toBe(true);
      expect(second).toEqual({ ...first, changed: false });
      await expect(liveAgents()).resolves.toBe(1);
    });

    it("gives one id to one of two organizations, and the other learns nothing", async () => {
      const { anna } = world();
      worlds.unshift(await committed(newWorld));
      const [elsewhere] = worlds;
      const id = randomUUID();

      const [first, second] = await inOrder(
        (db) => makeAgent(db, anna, { id }),
        (db) => makeAgent(db, elsewhere?.anna ?? anna, { id }),
      );

      expect(first).toMatchObject(OK);
      expect(second).toMatchObject({
        ok: false,
        code: "23505",
        hint: "AGENT_ID_TAKEN",
      });
    });

    it("gives a name to one of two people", async () => {
      const { anna, ben } = world();

      const [first, second] = await inOrder(
        (db) => makeAgent(db, anna, { name: "Books" }),
        (db) => makeAgent(db, ben, { name: "BOOKS" }),
      );

      expect(first).toMatchObject(OK);
      expect(second).toMatchObject({
        ok: false,
        code: "23505",
        hint: "AGENT_NAME_TAKEN",
      });
    });

    const withdraw: (agent: { id: string; version: string }) => Work<Attempt> =
      (agent) => (db) =>
        setRights(db, world().anna, agent.id, {
          capabilities: [],
          version: agent.version,
        });

    describe("with an agent of Anna's", () => {
      const start = async () => await committed((db) => made(db, world().anna));

      it("new rights and then a stop: both happen, and it ends stopped", async () => {
        const { anna, ben } = world();
        const agent = await start();

        const answers = await inOrder(
          (db) =>
            setRights(db, anna, agent.id, {
              capabilities: [],
              version: agent.version,
            }),
          (db) => stopAgent(db, ben, agent.id),
        );

        expect(answers).toMatchObject([OK, OK]);
        await expect(agentRow(admin, agent.id)).resolves.toEqual(
          stoppedBy("person"),
        );
      });

      it("a stop and then new rights: the rights are refused", async () => {
        const { anna, ben } = world();
        const agent = await start();

        const answers = await inOrder(
          (db) => stopAgent(db, ben, agent.id),
          (db) =>
            setRights(db, anna, agent.id, {
              capabilities: [],
              version: agent.version,
            }),
        );

        expect(answers).toMatchObject([OK, STOPPED]);
      });

      it("new rights twice from one version: the second is told to reload", async () => {
        const { anna } = world();
        const agent = await start();

        const clear: Work<Attempt> = (db) =>
          setRights(db, anna, agent.id, {
            capabilities: [],
            version: agent.version,
          });

        await expect(inOrder(clear, clear)).resolves.toMatchObject([
          OK,
          { ok: false, code: "40001" },
        ]);
      });

      const act: (agent: string) => Work<Attempt> = (agent) => (db) =>
        actAsAgent(db, {
          tenant: world().tenant,
          agent,
          owner: world().anna.assignment,
          epoch: 0,
          capability: LENDABLE,
        });

      it("the agent's work and then a stop: the stop waits for the work", async () => {
        const agent = await start();
        await expect(
          inOrder(act(agent.id), (db) => stopAgent(db, world().ben, agent.id)),
        ).resolves.toMatchObject([OK, OK]);
      });

      it("a stop and then the agent's work: the work is refused", async () => {
        const agent = await start();
        await expect(
          inOrder((db) => stopAgent(db, world().ben, agent.id), act(agent.id)),
        ).resolves.toMatchObject([OK, REFUSED]);
      });

      it("a withdrawn right and then the agent's work: the work is refused", async () => {
        const agent = await start();
        await expect(
          inOrder(withdraw(agent), act(agent.id)),
        ).resolves.toMatchObject([OK, REFUSED]);
      });

      it("the agent's work and then a withdrawn right: the change waits for the work", async () => {
        const agent = await start();
        await expect(
          inOrder(act(agent.id), withdraw(agent)),
        ).resolves.toMatchObject([OK, OK]);
      });
    });

    const claimOf = (agent: string) => ({
      tenant: world().tenant,
      agent,
      owner: world().anna.assignment,
      epoch: 0,
      capability: LENDABLE,
    });

    it("stops an agent whose requests overlap without a gap, before any later request", async () => {
      const agent = await committed((db) => made(db, world().anna));
      const claim = claimOf(agent.id);
      const holder = new Client({ connectionString: ADMIN_URL });
      const stopper = new Client({ connectionString: ADMIN_URL });
      const delayed = new Client({ connectionString: ADMIN_URL });

      const others = Array.from(
        { length: 2 },
        () => new Client({ connectionString: ADMIN_URL }),
      );

      const workers = [delayed, ...others];
      const lanes = [holder, stopper, ...workers];
      const queued: Promise<Attempt>[] = [];
      const deadline = new AbortController();

      const waitsFor = async (
        request: Promise<Attempt>,
        pid: number,
        blockers: number[],
      ) => {
        const seen = await vi.waitUntil(
          async () => {
            const answer = await Promise.race([
              request,
              one(admin, "SELECT pg_blocking_pids($1) AS pids", [pid]).then(
                ({ pids }) => readBlockingPids(pids),
              ),
            ]);

            if (!Array.isArray(answer)) {
              throw new TypeError(
                "The request finished before it joined the queue",
              );
            }

            return answer.length > 0 && answer;
          },
          { timeout: QUEUE_SETUP_MS },
        );

        const byPid = (a: number, b: number) => a - b;
        expect(seen.toSorted(byPid)).toEqual(blockers.toSorted(byPid));
      };

      try {
        for (const db of lanes) {
          await db.connect();
          await db.query("BEGIN");
        }

        for (const db of [holder, ...workers]) {
          await expect(actAsAgent(db, claim)).resolves.toMatchObject(OK);
        }

        await delayed.query("COMMIT");
        await delayed.query("BEGIN");
        await enterAs(delayed, "tenant_guard", claim.tenant);

        const delayedPid = await pidOf(delayed);
        const active = await Promise.all([holder, ...others].map(pidOf));
        const stopPid = await pidOf(stopper);
        const stopping = stopAgent(stopper, world().ben, agent.id);
        await waitsFor(stopping, stopPid, active);

        const late = lockAgent(delayed, claim);
        queued.push(late);
        await waitsFor(late, delayedPid, [stopPid]);

        for (const db of others) {
          await db.query("COMMIT");
          await db.query("BEGIN");
          const pid = await pidOf(db);
          const next = actAsAgent(db, claim);
          queued.push(next);
          await waitsFor(next, pid, [stopPid]);
        }

        const finishStop = async () => {
          await holder.query("COMMIT");
          const result = await stopping;
          await stopper.query("COMMIT");

          return result;
        };

        const started = performance.now();
        await expect(
          Promise.race([
            finishStop(),
            wait(STOP_LIMIT_MS, "stop timed out", { signal: deadline.signal }),
          ]),
        ).resolves.toMatchObject(OK);
        expect(performance.now() - started).toBeLessThan(STOP_LIMIT_MS);

        await expect(
          Promise.all(queued),
          "Every request queued behind the stop must be refused, even one that entered its tenant earlier",
        ).resolves.toMatchObject(workers.map(() => REFUSED));
        await expect(agentRow(admin, agent.id)).resolves.toEqual(
          stoppedBy("person"),
        );

        for (const db of workers) {
          await db.query("COMMIT");
          await db.query("BEGIN");
          await expect(actAsAgent(db, claim)).resolves.toMatchObject(REFUSED);
        }
      } finally {
        deadline.abort();
        await Promise.all(lanes.map((db) => db.end()));
      }
    }, 30_000);

    it("holds up no request for someone who may not stop an agent", async () => {
      const { anna, ben, tenant } = world();
      const agent = await committed((db) => made(db, anna));
      await committed((db) =>
        changeRole(db, anna, ben.assignment, {
          staffRole: "finance",
          isAdmin: false,
        }),
      );
      await expect(actAsAgent(left, claimOf(agent.id))).resolves.toMatchObject(
        OK,
      );
      await right.query("SET LOCAL lock_timeout = '2s'");
      const refused = { ok: false, code: "42501" };
      await expect(stopAgent(right, ben, agent.id)).resolves.toMatchObject(
        refused,
      );
      await expect(makeAgent(right, ben)).resolves.toMatchObject(refused);
      await expect(
        setRights(right, ben, agent.id, { tenant, version: agent.version }),
      ).resolves.toMatchObject(refused);
    });

    it.each(["the stop", "the suspension"])(
      "lets a stop and a suspension both end while an agent works, with %s asked first",
      async (first) => {
        const { ben, tenant } = world();
        const agent = await committed((db) => made(db, world().anna));
        const other = new Client({ connectionString: ADMIN_URL });
        await other.connect();

        try {
          await other.query("BEGIN");
          await expect(
            actAsAgent(left, claimOf(agent.id)),
          ).resolves.toMatchObject(OK);

          const stopping = async () => {
            const { code } = await stopAgent(right, ben, agent.id);
            await right.query("COMMIT");

            return code;
          };

          const suspending = async () => {
            await setStatusAsOperator(other, world(), tenant, "suspended");
            await other.query("COMMIT");

            return "suspended";
          };

          const waits = async (
            db: Client,
            act: () => Promise<string | undefined>,
          ) => {
            const pid = await pidOf(db);
            const acting = act();
            await expect(blockedBy(admin, pid)).resolves.toBe(true);

            return { acting };
          };

          const stop = () => waits(right, stopping);
          const suspend = () => waits(other, suspending);

          const asked =
            first === "the stop"
              ? [await stop(), await suspend()]
              : [await suspend(), await stop()];

          await left.query("COMMIT");

          const codes = await Promise.all(asked.map(({ acting }) => acting));

          expect(codes).not.toContain("40P01");
          await left.query("BEGIN");
          await expect(
            actAsAgent(left, claimOf(agent.id)),
          ).resolves.toMatchObject(REFUSED);
        } finally {
          await other.query("ROLLBACK");
          await other.end();
        }
      },
    );

    const leave: Work<string> = async (db) => {
      await endAssignment(db, world().ben, world().anna.assignment);

      return "left";
    };

    const move: Work<string> = async (db) => {
      await changeRole(db, world().ben, world().anna.assignment, {
        staffRole: "development",
        isAdmin: true,
      });

      return "moved";
    };

    const demote: Work<string> = async (db) => {
      await changeRole(db, world().ben, world().anna.assignment, {
        staffRole: "finance",
        isAdmin: false,
      });

      return "demoted";
    };

    it.each<
      [string, (agent: { id: string; version: string }) => Work<Attempt>]
    >([
      ["make_agent", () => (db) => makeAgent(db, world().anna)],
      ["set_agent_rights", withdraw],
      ["stop_agent", (agent) => (db) => stopAgent(db, world().anna, agent.id)],
    ])(
      "%s waits for the agents' work before it holds any row",
      async (_, command) => {
        const { anna, tenant } = world();

        const agent = await committed((db) =>
          made(db, anna, { name: "Already here" }),
        );

        await left.query("SELECT private.share_agent_work($1)", [tenant]);
        const pid = await pidOf(right);
        const waiting = command(agent)(right);
        await expect(blockedBy(admin, pid)).resolves.toBe(true);

        await admin.query("BEGIN");

        for (const [table, id] of [
          ["public.tenants", tenant],
          ["authz.memberships", anna.assignment],
        ]) {
          await expect(
            attempt(
              admin,
              `SELECT id FROM ${table} WHERE id = $1 FOR NO KEY UPDATE NOWAIT`,
              [id],
            ),
          ).resolves.toMatchObject({ ok: true, rows: [{ id }] });
        }

        await admin.query("ROLLBACK");
        await left.query("COMMIT");
        await expect(waiting).resolves.toMatchObject(OK);
      },
    );

    it("refuses a stop by someone who loses the right while the stop waits", async () => {
      const { anna, ben } = world();
      const { id } = await committed((db) => made(db, ben));
      const [, answer] = await inOrder(demote, (db) => stopAgent(db, anna, id));
      expect(answer).toMatchObject(NOT_LIVE);
      await expect(agentRow(admin, id)).resolves.toEqual(LIVE);
    });

    it("refuses new rights when the organization is suspended while they wait", async () => {
      const { anna, tenant } = world();
      const agent = await committed((db) => made(db, anna));

      const [, answer] = await inOrder(
        (db) => setStatusAsOperator(db, world(), tenant, "suspended"),
        withdraw(agent),
      );

      expect(answer).toMatchObject(NOT_LIVE);
      await expect(grantRows(admin, agent.id)).resolves.toHaveLength(1);
    });

    describe("a stop beside revoke_membership of the owner", () => {
      const stop: (agent: string) => Work<Attempt> = (agent) => (db) =>
        stopAgent(db, world().ben, agent);

      it("keeps the person as the cause when the stop comes first", async () => {
        const { id } = await committed((db) => made(db, world().anna));
        const [answer] = await inOrder(stop(id), leave);
        expect(answer).toMatchObject(OK);
        await expect(agentRow(admin, id)).resolves.toEqual(stoppedBy("person"));
      });

      it("finds the agent stopped when the owner left first", async () => {
        const { id } = await committed((db) => made(db, world().anna));
        const [, answer] = await inOrder(leave, stop(id));
        expect(answer).toMatchObject({
          ok: true,
          rows: [{ r: { changed: false } }],
        });
        await expect(agentRow(admin, id)).resolves.toEqual(
          stoppedBy("owner_left"),
        );
      });
    });

    describe.each([
      ["revoke_membership", leave],
      ["a move to another team", move],
      ["the end of being an administrator", demote],
    ] as const)("make_agent beside %s of its owner", (_, end) => {
      it("leaves no live agent when the agent comes first", async () => {
        const { anna } = world();

        const [agent] = await inOrder((db) => made(db, anna), end);

        await expect(agentRow(admin, agent.id)).resolves.toMatchObject({
          is_active: false,
          epoch: 1,
        });
        await expect(liveAgents(anna.assignment)).resolves.toBe(0);
      });

      it("makes no agent when the owner ends first", async () => {
        const { anna } = world();
        const [, agent] = await inOrder(end, (db) => makeAgent(db, anna));
        expect(agent).toMatchObject(NOT_LIVE);
        await expect(liveAgents(anna.assignment)).resolves.toBe(0);
      });

      it("makes the agent when the change is taken back", async () => {
        const { anna } = world();
        await end(left);
        const pid = await pidOf(right);
        const waiting = made(right, anna);
        await expect(blockedBy(admin, pid)).resolves.toBe(true);
        await left.query("ROLLBACK");
        const agent = await waiting;
        await right.query("COMMIT");
        await expect(agentRow(admin, agent.id)).resolves.toEqual(LIVE);
      });
    });

    it("never deadlocks: 40 rounds of every command at once, with no order", async () => {
      const { anna, ben, tenant } = world();
      const deadlocks: string[] = [];
      const answers = new Map<string, number>();

      const note = (code: string) => {
        answers.set(code, (answers.get(code) ?? 0) + 1);

        if (code === "40P01") {
          deadlocks.push(code);
        }
      };

      const attemptIn = async (db: Client, work: Work<Attempt>) => {
        await db.query("BEGIN");

        try {
          const answer = await work(db);
          note(answer.ok ? "ok" : (answer.code ?? "?"));
          await db.query("COMMIT");
        } catch (error) {
          note(String(error).includes("deadlock") ? "40P01" : "refused");
          await db.query("ROLLBACK");
        }
      };

      await Promise.all([left.query("COMMIT"), right.query("COMMIT")]);
      const three = new Client({ connectionString: ADMIN_URL });
      await three.connect();

      try {
        for (let round = 0; round < 40; round += 1) {
          const agent = await committed((db) =>
            made(db, anna, { name: `Round ${round}` }),
          );

          const flag: Work<Attempt> = async (db) => {
            await changeRole(db, ben, anna.assignment, {
              staffRole: "finance",
              isAdmin: false,
            });
            await changeRole(db, ben, anna.assignment, {
              staffRole: "finance",
              isAdmin: true,
            });

            return { ok: true, rows: [] };
          };

          const works: Work<Attempt>[] = [
            (db) => makeAgent(db, ben, { name: `Beside ${round}` }),
            (db) =>
              setRights(db, anna, agent.id, {
                capabilities: [],
                version: agent.version,
              }),
            (db) => stopAgent(db, ben, agent.id),
            (db) =>
              actAsAgent(db, {
                tenant,
                agent: agent.id,
                owner: anna.assignment,
                epoch: 0,
                capability: LENDABLE,
              }),
            flag,
            async (db) => {
              await endAssignment(db, ben, anna.assignment);
              await db.query("ROLLBACK");
              await db.query("BEGIN");

              return { ok: true, rows: [] };
            },
            (db) => stopAgent(db, anna, agent.id),
            async (db) => {
              await setStatusAsOperator(db, world(), tenant, "suspended");
              await setStatusAsOperator(db, world(), tenant, "active");

              return { ok: true, rows: [] };
            },
          ];

          const turned = works.map(
            (_, index) => works[(index + round) % works.length] ?? flag,
          );

          await Promise.all(
            [left, right, three].map((db, index) =>
              attemptIn(db, turned[index] ?? flag),
            ),
          );
        }
      } finally {
        await three.end();
      }

      expect(deadlocks).toEqual([]);
      expect(answers.get("ok")).toBeGreaterThan(40);
    }, 120_000);
  },
);

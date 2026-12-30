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
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  pidOf,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  changed,
  setScope,
} from "../issue-3581/assignment-legal-entities-harness";
import {
  allowed,
  credential,
  end,
  exchange,
  issued,
  pair,
  paused,
  right,
  rotate,
} from "./agent-exchange-harness";
import { refusedWith, request } from "./agent-proof-harness";
import {
  CHANGE_ROLE,
  REVOKE,
  STOP,
  WITHDRAW_ENTITIES,
} from "./agent-queue-commands";
import type { Work } from "./agent-queue-commands";
import {
  one,
  operatorOf,
  removeOperator,
  setStatusAsOperator,
} from "./nhi-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

const setup = async (db: Client) => ({
  ...(await allowed(db)),
  ...(await operatorOf(db)),
});

type World = Awaited<ReturnType<typeof setup>>;

type Change = {
  name: string;
  prepare: (db: Client, w: World) => Promise<Work<{ ok: boolean }>>;
  refusal: typeof credential | typeof paused;
  cause: string;
};

const changes: Change[] = [
  { ...STOP, refusal: credential, cause: "inactive" },
  { ...REVOKE, refusal: credential, cause: "owner_revoked" },
  { ...CHANGE_ROLE, refusal: credential, cause: "owner_revoked" },
  {
    name: "withdrawal of the last legal entity",
    refusal: right,
    cause: "entity",
    prepare: async (db, { anna, ben, north }) => {
      await expect(
        changed(db, ben, {
          membership: anna.assignment,
          scope: "all_legal_entities",
          granted: false,
        }),
      ).resolves.toMatchObject({ changed: true });

      return (session) =>
        setScope(session, ben, {
          membership: anna.assignment,
          entity: north,
          granted: false,
        });
    },
  },
  {
    name: "suspend",
    refusal: paused,
    cause: "tenant_inactive",
    prepare: async (_db, w) => async (db) => {
      await setStatusAsOperator(db, w, w.tenant, "suspended");

      return { ok: true };
    },
  },
  {
    name: "revoke by access digest",
    refusal: credential,
    cause: "credential_ended",
    prepare: async (_db, w) => async (db) => {
      const answer = await end(db, w.first.access);

      return { ok: answer.outcome === "done" };
    },
  },
];

describe.skipIf(!ADMIN_URL)(
  "AL-2898 credential exchanges in committed sessions",
  () => {
    const open = () => new Client({ connectionString: ADMIN_URL });
    const admin = open();
    const left = open();
    const rightSide = open();
    const late = open();
    const clients = [admin, left, rightSide, late];
    let world: World;

    const committed = async <T>(work: Work<T>) => {
      await admin.query("BEGIN");
      const result = await work(admin);
      await admin.query("COMMIT");

      return result;
    };

    const start = async (db: Client) => {
      await db.query("BEGIN");
      await db.query("SET LOCAL lock_timeout='7s'");

      return await pidOf(db);
    };

    const released = async <T>(
      holder: Client,
      waiter: Client,
      work: Work<T>,
    ) => {
      const pid = await start(waiter);
      const waiting = work(waiter);
      await expect(blockedBy(admin, pid)).resolves.toBe(true);
      await holder.query("COMMIT");
      const result = await waiting;
      await waiter.query("COMMIT");

      return result;
    };

    const firstIssue = async () => {
      await expect(
        committed((db) => exchange(db, world)),
      ).resolves.toMatchObject(issued);
    };

    const proof = (db: Client) =>
      request(db, world, { digest: world.first.access });

    beforeAll(async () => {
      await Promise.all(clients.map((db) => db.connect()));
    });
    beforeEach(async () => {
      world = await committed(setup);

      return async () => {
        await removeOperator(admin, world.operator);
        await removeTenantsAndLogins(admin, {
          tenants: [world.tenant],
          users: [world.operator, world.anna.user, world.ben.user],
        });
      };
    });
    afterEach(async () => {
      await Promise.all(clients.map((db) => db.query("ROLLBACK")));
    });

    afterAll(async () => {
      await Promise.all(clients.map((db) => db.end()));
    });

    it.each([
      ["left", "code", left, rightSide],
      ["right", "code", rightSide, left],
      ["left", "refresh", left, rightSide],
      ["right", "refresh", rightSide, left],
    ] as const)(
      "the %s session wins the %s once and the other ends the family",
      async (_name, step, first, second) => {
        if (step === "refresh") {
          await firstIssue();
        }

        const redeem = step === "code" ? exchange : rotate;

        const loser = {
          ...world,
          first: step === "code" ? pair() : world.first,
          next: pair(),
        };

        await start(first);
        await expect(redeem(first, world)).resolves.toMatchObject(issued);
        await expect(
          released(first, second, (db) => redeem(db, loser)),
        ).resolves.toEqual(credential);
        await expect(committed(proof)).resolves.toEqual(
          refusedWith("credential"),
        );
        await expect(
          one(
            admin,
            `SELECT c.end_cause, count(t.id)::int AS total FROM authz.agent_connections c JOIN authz.agent_tokens t ON t.connection_id=c.id WHERE c.id=$1 GROUP BY c.end_cause`,
            [world.id],
          ),
        ).resolves.toEqual({
          end_cause: "reuse",
          total: step === "code" ? 1 : 2,
        });
      },
    );

    it("keeps the individual grant when All entities is withdrawn", async () => {
      await firstIssue();

      const withdraw = await committed((db) =>
        WITHDRAW_ENTITIES.prepare(db, world),
      );

      await start(left);
      await expect(withdraw(left)).resolves.toMatchObject({ ok: true });
      await expect(
        released(left, rightSide, (db) => rotate(db, world)),
      ).resolves.toMatchObject(issued);
    });

    it.each(changes)(
      "$name takes effect before a waiting rotation",
      async (change) => {
        await firstIssue();
        const perform = await committed((db) => change.prepare(db, world));
        await start(left);
        await expect(perform(left)).resolves.toMatchObject({ ok: true });
        await expect(
          released(left, rightSide, (db) => rotate(db, world)),
        ).resolves.toEqual(change.refusal);
        await expect(
          one(
            admin,
            "SELECT refresh_used_at FROM authz.agent_tokens WHERE connection_id=$1",
            [world.id],
          ),
        ).resolves.toEqual({ refresh_used_at: null });
        await expect(
          one(
            admin,
            "SELECT details->>'cause' AS cause FROM public.audit_logs WHERE tenant_id=$1 AND action='agent_request_refused'",
            [world.tenant],
          ),
        ).resolves.toEqual({ cause: change.cause });
      },
    );

    it.each(["reuse", "revoke"] as const)(
      "issues nothing on the newest refresh token when it waited behind a %s with the older one",
      async (action) => {
        await firstIssue();
        await expect(
          committed((db) => rotate(db, world)),
        ).resolves.toMatchObject(issued);
        await start(left);
        await expect(
          action === "reuse"
            ? rotate(left, world)
            : end(left, world.first.refresh),
        ).resolves.toEqual(
          action === "reuse" ? credential : { outcome: "done" },
        );
        await expect(
          released(left, rightSide, (db) =>
            rotate(
              db,
              { ...world, next: pair() },
              { digest: world.next.refresh },
            ),
          ),
        ).resolves.toEqual(credential);
        await expect(
          one(
            admin,
            "SELECT count(*)::int AS issued FROM authz.agent_tokens WHERE connection_id=$1",
            [world.id],
          ),
        ).resolves.toEqual({ issued: 2 });
      },
    );

    it.each(changes)(
      "rotation holds its proof until commit before $name",
      async (change) => {
        await firstIssue();
        const perform = await committed((db) => change.prepare(db, world));
        await start(left);
        await expect(rotate(left, world)).resolves.toMatchObject(issued);
        await expect(released(left, rightSide, perform)).resolves.toMatchObject(
          { ok: true },
        );
        await expect(
          committed((db) =>
            rotate(
              db,
              { ...world, next: pair() },
              { digest: world.next.refresh },
            ),
          ),
        ).resolves.toEqual(change.refusal);
      },
    );

    it.each(["reuse", "revoke"] as const)(
      "%s waits for the existing proof and finishes ahead of a later proof",
      async (action) => {
        await firstIssue();
        await expect(
          committed((db) => rotate(db, world)),
        ).resolves.toMatchObject(issued);
        await start(left);
        await expect(proof(left)).resolves.toMatchObject({
          rows: [{ refusal: null }],
        });
        const endingPid = await start(rightSide);

        const ending =
          action === "reuse"
            ? rotate(rightSide, world)
            : end(rightSide, world.next.refresh);

        await expect(blockedBy(admin, endingPid)).resolves.toBe(true);
        const latePid = await start(late);
        const waiting = proof(late);
        await expect(blockedBy(admin, latePid)).resolves.toBe(true);
        await left.query("COMMIT");
        await expect(ending).resolves.toEqual(
          action === "reuse" ? credential : { outcome: "done" },
        );
        await expect(blockedBy(admin, latePid)).resolves.toBe(true);
        await rightSide.query("COMMIT");
        await expect(waiting).resolves.toEqual(refusedWith("credential"));
        await late.query("COMMIT");
      },
    );

    it("checks code expiry again after a queue wait", async () => {
      await start(left);
      await left.query("SELECT private.hold_agent_work($1)", [world.tenant]);
      await admin.query(
        "UPDATE authz.agent_authorization_requests SET code_expires_at=clock_timestamp()+interval '1 second' WHERE id=$1",
        [world.id],
      );
      const pid = await start(rightSide);
      const answer = exchange(rightSide, world);
      await expect(blockedBy(admin, pid)).resolves.toBe(true);
      await admin.query("SELECT pg_sleep(1)");
      await left.query("COMMIT");
      await expect(answer).resolves.toEqual(credential);
      await rightSide.query("COMMIT");
      await expect(
        one(
          admin,
          "SELECT count(*)::int AS total FROM authz.agent_connections WHERE id=$1",
          [world.id],
        ),
      ).resolves.toEqual({ total: 0 });
    });

    it("skips a request still being judged during cleanup", async () => {
      await admin.query(
        "UPDATE authz.agent_authorization_requests SET expires_at=now()-interval '2 days', code_expires_at=now() WHERE id=$1",
        [world.id],
      );
      await start(left);
      await expect(exchange(left, world)).resolves.toEqual(credential);
      await start(rightSide);
      await rightSide.query("SELECT public.trim_agent_credentials(100)");
      await expect(
        one(
          rightSide,
          "SELECT id FROM authz.agent_authorization_requests WHERE id=$1",
          [world.id],
        ),
      ).resolves.toEqual({ id: world.id });
      await left.query("COMMIT");
      await rightSide.query("SELECT public.trim_agent_credentials(100)");
      await expect(
        one(
          rightSide,
          "SELECT count(*)::int AS total FROM authz.agent_authorization_requests WHERE id=$1",
          [world.id],
        ),
      ).resolves.toEqual({ total: 0 });
    });

    it("serializes concurrent refusals around the 21st limit and leaves rolled-back or timed-out waits uncounted", async () => {
      await firstIssue();
      await admin.query(
        "UPDATE authz.agent_tokens SET tries=20, refused_tries=19, refused_tries_since=now() WHERE connection_id=$1",
        [world.id],
      );

      const finish = async (session: Client) => {
        const answer = await rotate(session, world, { client: "other" });
        await session.query("COMMIT");

        return answer;
      };

      await start(left);
      await expect(rotate(left, world, { client: "other" })).resolves.toEqual(
        credential,
      );
      const secondPid = await start(rightSide);
      const second = finish(rightSide);
      await expect(blockedBy(admin, secondPid)).resolves.toBe(true);
      const thirdPid = await start(late);
      const third = finish(late);
      await expect(blockedBy(admin, thirdPid)).resolves.toBe(true);

      await left.query("COMMIT");
      await expect(Promise.all([second, third])).resolves.toEqual([
        credential,
        credential,
      ]);

      const { rows } = await admin.query<{ action: string }>(
        `SELECT action FROM public.audit_logs
          WHERE tenant_id=$1 AND acted_by_agent=$2 AND action IN ('agent_request_refused', 'agent_refresh_limit_reached')
          ORDER BY created_at, id`,
        [world.tenant, world.agent.id],
      );

      expect(rows.map(({ action }) => action)).toEqual([
        "agent_request_refused",
        "agent_refresh_limit_reached",
      ]);
      await expect(
        one(
          admin,
          "SELECT tries, refused_tries FROM authz.agent_tokens WHERE connection_id=$1",
          [world.id],
        ),
      ).resolves.toEqual({ tries: 23, refused_tries: 22 });

      await admin.query(
        "UPDATE authz.agent_tokens SET refused_tries_since=now()-interval '1 hour' WHERE connection_id=$1",
        [world.id],
      );

      await start(left);
      await expect(rotate(left, world, { client: "other" })).resolves.toEqual(
        credential,
      );
      await rightSide.query("BEGIN");
      await rightSide.query("SET LOCAL ROLE service_role");
      await rightSide.query("SET LOCAL lock_timeout='100ms'");
      await expect(
        rightSide.query(
          "SELECT tenant_guard.exchange_agent_refresh($1,$2,$3,$4,$5,$6)",
          [
            world.tenant,
            world.first.refresh,
            "other",
            world.website.host,
            world.next.access,
            world.next.refresh,
          ],
        ),
      ).rejects.toMatchObject({ code: "55P03" });
      await rightSide.query("ROLLBACK");
      await left.query("ROLLBACK");

      await expect(
        one(
          admin,
          "SELECT tries, refused_tries FROM authz.agent_tokens WHERE connection_id=$1",
          [world.id],
        ),
      ).resolves.toEqual({ tries: 23, refused_tries: 22 });
    });
  },
);

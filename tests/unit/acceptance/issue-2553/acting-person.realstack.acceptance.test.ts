import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import * as pg from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import {
  readBlockingPids,
  readColumn,
  readInteger,
} from "../../../fixtures/pg-results";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import {
  LEDGER,
  TABLE,
  asService,
  call,
  databaseWorld,
  failureSchema,
} from "../issue-2547/database-world";
import {
  LEASE_LOST,
  claimArgs,
  completeArgs,
  dataOf,
} from "../issue-2547/harness";
import { describeActingPerson } from "./acting-scenarios";
import { stage } from "./harness";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2553: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2553 acting person on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const other = new pg.Client({ connectionString: ADMIN_URL });
  const holder = new pg.Client({ connectionString: ADMIN_URL });
  const A = randomUUID();
  const B = randomUUID();
  const { world, clear } = databaseWorld(db, A, B);

  beforeAll(async () => {
    await Promise.all([db.connect(), other.connect(), holder.connect()]);
    await db.query(
      `insert into public.tenants (id, name, slug)
       values ($1::uuid, 'AL-2553 A', $1::uuid::text), ($2::uuid, 'AL-2553 B', $2::uuid::text)`,
      [A, B],
    );
  });

  beforeEach(clear);

  afterAll(async () => {
    try {
      await clear();
      await db.query("delete from public.tenants where id in ($1, $2)", [A, B]);
    } finally {
      await Promise.all([db.end(), other.end(), holder.end()]);
    }
  });

  describeActingPerson("real database", () => world);

  type Command = readonly [name: string, args: JsonObject];

  const race = async (first: Command, second: Command) => {
    const pid = readInteger(
      readColumn(
        (await other.query("select pg_backend_pid() as pid")).rows[0],
        "pid",
      ),
    );

    await holder.query("begin");
    await holder.query("set local role service_role");
    const answer = await call(holder, ...first);
    const waiting = asService(other, ...second);

    try {
      await expect
        .poll(async () => {
          const { rows } = await db.query(
            "select pg_blocking_pids($1) as pids",
            [pid],
          );

          return readBlockingPids(readColumn(rows[0], "pids")).length;
        })
        .toBeGreaterThan(0);
    } catch (error) {
      await holder.query("rollback");
      await waiting;

      throw error;
    }

    await holder.query("commit");

    return { first: answer, second: await waiting };
  };

  describe("two connections, after a hand-over", () => {
    const handedOver = async () => {
      const s = stage(world);
      const old = await s.begin();
      await world.rpc("claim_workflow_chunk", claimArgs(A, old));

      const resumed = await s.queue(
        s.carrier.chunkRequest({
          ...s.place,
          chunk: 1,
          personId: s.resumer,
          resumeId: identifier(randomUUID()),
        }),
      );

      return { s, old, resumed };
    };

    it("refuses the confirmer's completion once the resumer has the chunk", async () => {
      const { s, old, resumed } = await handedOver();
      await world.expireLeases();

      const { first, second } = await race(
        ["claim_workflow_chunk", claimArgs(A, resumed)],
        ["complete_workflow_chunk", completeArgs(A, old, 1)],
      );

      expect(first).toMatchObject({ outcome: "claimed", fencing_token: 2 });
      expect(second).toMatchObject(LEASE_LOST);
      dataOf(
        await world.rpc("complete_workflow_chunk", completeArgs(A, resumed, 2)),
      );
      await expect(s.leases()).resolves.toMatchObject([
        { status: "completed", actor_id: s.resumer },
      ]);
    });

    it("keeps the confirmer when their completion came first", async () => {
      const { s, old, resumed } = await handedOver();

      const { first, second } = await race(
        ["complete_workflow_chunk", completeArgs(A, old, 1)],
        ["claim_workflow_chunk", claimArgs(A, resumed)],
      );

      expect(first).toMatchObject({ outcome: "completed" });
      expect(second).toMatchObject({ data: { outcome: "completed" } });
      await expect(s.leases()).resolves.toMatchObject([
        { status: "completed", actor_id: s.confirmer },
      ]);
    });
  });

  describe("access", () => {
    it("records a person only on a completed chunk", async () => {
      const s = stage(world);
      const id = await s.begin();
      await world.rpc("claim_workflow_chunk", claimArgs(A, id));
      await expect(
        db.query(
          `update ${TABLE} set actor_id = $1 where dispatch_request_id = $2`,
          [s.confirmer, id],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    });

    it("lets only the service role pause, for its own organization", async () => {
      for (const schema of ["public", "tenant_guard"]) {
        const { rows } = await db.query(
          `select r.role, has_function_privilege(r.role, $1::regprocedure, 'execute') as allowed
             from unnest(array['anon', 'authenticated', 'service_role']) as r(role)`,
          [`${schema}.pause_workflow_chunk(uuid, uuid, bigint, integer)`],
        );

        expect(rows).toEqual([
          { role: "anon", allowed: false },
          { role: "authenticated", allowed: false },
          { role: "service_role", allowed: true },
        ]);
      }

      const id = await stage(world).begin();
      await db.query("begin");
      await db.query("set local role service_role");
      await expect(
        db.query("select tenant_guard.pause_workflow_chunk($1, $2, null, 30)", [
          B,
          id,
        ]),
      ).rejects.toMatchObject({ code: "42501" });
      await db.query("rollback");
    });

    it.each([0, 86_401, null])(
      "refuses a pause of %s seconds",
      async (seconds) => {
        const id = await stage(world).begin();
        await expect(
          world.rpc("pause_workflow_chunk", {
            p_expected_tenant_id: A,
            p_dispatch_request_id: id,
            p_held_token: null,
            p_pause_seconds: seconds,
          }),
        ).resolves.toMatchObject({ code: "22023" });
      },
    );

    it("lets the guard queue a chunk request that names one person by identifier", async () => {
      const plain = "workflow-chunk/import/7/1/2";

      const insert = async (extra: JsonObject, key = plain) => {
        await db.query("begin");

        try {
          await db.query(
            "select set_config('app.current_tenant_id', $1, true)",
            [A],
          );
          await db.query("set local role tenant_guard");
          await db.query(
            `insert into ${LEDGER}
               (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context)
             values ($1, 'fixtures', 'workflows/chunk.requested', 'import', '7', $3, $2)`,
            [A, { planRevision: 1, chunk: 2, ...extra }, key],
          );

          return "";
        } catch (error) {
          return failureSchema.parse(error).code;
        } finally {
          await db.query("rollback");
        }
      };

      const actorId = randomUUID();
      await expect(insert({ actorId })).resolves.toBe("");

      for (const refused of [
        { actorId: "Ruth Baker" },
        { actorId: null },
        { actorId: 7 },
        { actorId, role: "admin" },
        { personName: "Ruth Baker" },
      ]) {
        await expect(insert(refused)).resolves.toBe("42501");
      }

      const resumed = `${plain}/${randomUUID()}`;
      await expect(insert({ actorId }, resumed)).resolves.toBe("");
      await expect(insert({}, resumed)).resolves.toBe("42501");

      for (const key of [
        `${plain}/again`,
        `${plain}/`,
        `${resumed}/${randomUUID()}`,
        `workflow-chunk/import/7/1/3/${randomUUID()}`,
      ]) {
        await expect(insert({ actorId }, key)).resolves.toBe("42501");
      }
    });
  });
});

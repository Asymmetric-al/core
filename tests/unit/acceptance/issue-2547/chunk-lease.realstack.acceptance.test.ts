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
import { z } from "zod";

import {
  readBlockingPids,
  readColumn,
  readInteger,
} from "../../../fixtures/pg-results";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { describeChunkLease } from "./chunk-scenarios";
import {
  LEASE_LOST,
  SUBJECT_TYPE,
  claimArgs,
  completeArgs,
  leaseRowSchema,
  renewArgs,
  requestRowSchema,
} from "./harness";
import type { Answer, World } from "./harness";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const TABLE = "public.workflow_chunk_leases";
const LEDGER = "public.workflow_dispatch_requests";

const COMMANDS = [
  ["claim_workflow_chunk", "uuid, uuid, integer, bigint, integer"],
  ["renew_workflow_chunk", "uuid, uuid, bigint, integer"],
  ["complete_workflow_chunk", "uuid, uuid, bigint, jsonb, boolean"],
] as const;

const failureSchema = z.object({ code: z.string(), message: z.string() });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2547: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2547 chunk lease on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const other = new pg.Client({ connectionString: ADMIN_URL });
  const A = randomUUID();
  const B = randomUUID();

  beforeAll(async () => {
    await Promise.all([db.connect(), other.connect()]);
    await db.query(
      `insert into public.tenants (id, name, slug)
       values ($1::uuid, 'AL-2547 A', $1::uuid::text), ($2::uuid, 'AL-2547 B', $2::uuid::text)`,
      [A, B],
    );
  });

  const clear = async () => {
    for (const table of [TABLE, LEDGER]) {
      await db.query(`delete from ${table} where tenant_id in ($1, $2)`, [
        A,
        B,
      ]);
    }
  };

  beforeEach(clear);

  afterAll(async () => {
    try {
      await clear();
      await db.query("delete from public.tenants where id in ($1, $2)", [A, B]);
    } finally {
      await Promise.all([db.end(), other.end()]);
    }
  });

  const call = async (client: pg.Client, name: string, args: JsonObject) => {
    const names = Object.keys(args);
    const list = names.map((key, index) => `${key} => $${index + 1}`);

    const values = names.map((key) => {
      const value = args[key];

      return key === "p_result" ? JSON.stringify(value) : value;
    });

    const result = await client.query(
      `select public.${name}(${list.join(", ")}) as answer`,
      values,
    );

    return z.json().parse(readColumn(result.rows[0], "answer"));
  };

  const asService = async (
    client: pg.Client,
    name: string,
    args: JsonObject,
  ): Promise<Answer> => {
    await client.query("begin");

    try {
      await client.query("set local role service_role");
      const data = await call(client, name, args);
      await client.query("commit");

      return { data };
    } catch (error) {
      await client.query("rollback");

      return failureSchema.parse(error);
    }
  };

  const rowsOf = async <Row>(table: string, schema: z.ZodType<Row>) => {
    const result = await db.query(
      `select to_jsonb(t) as row from ${table} as t
        where tenant_id in ($1, $2) order by created_at`,
      [A, B],
    );

    return result.rows.map((row) => schema.parse(readColumn(row, "row")));
  };

  const world: World = {
    A,
    B,
    rpc: async (name, args) => await asService(db, name, args),
    start: async ({ tenantId, subjectId, chunk = 1, planRevision = 1 }) => {
      const id = randomUUID();

      await db.query(
        `insert into ${LEDGER}
           (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context)
         values ($1, $2, 'fixtures', 'workflows/chunk.requested', $3, $4, 'fixture/' || $1::uuid::text, $5)`,
        [id, tenantId, SUBJECT_TYPE, subjectId, { planRevision, chunk }],
      );

      return id;
    },
    requests: async () => await rowsOf(LEDGER, requestRowSchema),
    leases: async () => await rowsOf(TABLE, leaseRowSchema),
    expireLeases: async () => {
      for (const table of [TABLE, LEDGER]) {
        await db.query(
          `update ${table} set lease_expires_at = now() - interval '1 second'
            where tenant_id in ($1, $2) and lease_expires_at is not null`,
          [A, B],
        );
      }
    },
  };

  describeChunkLease("real database", () => world);

  const waitUntilBlocked = async (pid: number) => {
    for (let tries = 0; tries < 200; tries += 1) {
      const result = await db.query("select pg_blocking_pids($1) as pids", [
        pid,
      ]);

      if (readBlockingPids(readColumn(result.rows[0], "pids")).length > 0) {
        return;
      }

      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    }

    throw new Error("The second connection never waited");
  };

  const race = async (firstId: string, secondId: string) => {
    const holder = new pg.Client({ connectionString: ADMIN_URL });
    await holder.connect();

    try {
      const pid = readInteger(
        readColumn(
          (await other.query("select pg_backend_pid() as pid")).rows[0],
          "pid",
        ),
      );

      await holder.query("begin");
      await holder.query("set local role service_role");

      const first = await call(
        holder,
        "claim_workflow_chunk",
        claimArgs(A, firstId),
      );

      const waiting = asService(
        other,
        "claim_workflow_chunk",
        claimArgs(A, secondId),
      );

      await waitUntilBlocked(pid);
      await holder.query("commit");

      return { first, second: await waiting };
    } finally {
      await holder.end();
    }
  };

  describe("two connections", () => {
    it("claim the same new chunk at once: one gets it, the other leaves no trace", async () => {
      const subjectId = randomUUID();
      const id = await world.start({ tenantId: A, subjectId });
      const again = await world.start({ tenantId: A, subjectId });

      for (const second of [id, again]) {
        await db.query(`delete from ${TABLE} where subject_id = $1`, [
          subjectId,
        ]);
        const answers = await race(id, second);

        expect(answers.first).toMatchObject({
          outcome: "claimed",
          fencing_token: 1,
        });
        expect(answers.second).toMatchObject({
          data: { outcome: "not_acquired" },
        });

        const leases = await world.leases();

        expect(
          leases.filter((row) => row.subject_id === subjectId),
        ).toMatchObject([{ fencing_token: 1, dispatch_request_id: id }]);

        const requests = await world.requests();

        expect(requests.find((row) => row.id === again)).toMatchObject({
          dispatch_attempts: 0,
          lease_expires_at: null,
        });
      }
    });

    it("take over the same expired chunk at once: the token rises once", async () => {
      const subjectId = randomUUID();
      const id = await world.start({ tenantId: A, subjectId });
      await world.rpc("claim_workflow_chunk", claimArgs(A, id));
      await world.expireLeases();
      const { first, second } = await race(id, id);

      expect(first).toMatchObject({ outcome: "claimed", fencing_token: 2 });
      expect(second).toMatchObject({ data: { outcome: "not_acquired" } });
    });
  });

  describe("limits", () => {
    it("refuses a lease, result or request the lease cannot carry", async () => {
      const id = await world.start({ tenantId: A, subjectId: randomUUID() });

      for (const seconds of [0, -1, 86_401, null]) {
        await expect(
          world.rpc("claim_workflow_chunk", {
            ...claimArgs(A, id),
            p_lease_seconds: seconds,
          }),
        ).resolves.toMatchObject({ code: "22023" });
      }

      await world.rpc("claim_workflow_chunk", claimArgs(A, id));

      for (const args of [
        { ...renewArgs(A, id, 1), p_lease_seconds: 0 },
        { ...renewArgs(A, id, 1), p_lease_seconds: null },
      ]) {
        await expect(
          world.rpc("renew_workflow_chunk", args),
        ).resolves.toMatchObject({
          code: "22023",
        });
      }

      for (const args of [
        { ...completeArgs(A, id, 1), p_result: [1] },
        { ...completeArgs(A, id, 1), p_result: { note: "x".repeat(9000) } },
        { ...completeArgs(A, id, 1), p_has_next: null },
      ]) {
        await expect(
          world.rpc("complete_workflow_chunk", args),
        ).resolves.toMatchObject({
          code: "22023",
        });
      }

      const place = await world.start({
        tenantId: A,
        subjectId: randomUUID(),
        chunk: 0,
      });

      await expect(
        world.rpc("claim_workflow_chunk", claimArgs(A, place)),
      ).resolves.toMatchObject({ code: "22023" });

      await db.query(
        `update ${LEDGER} set workflow_name = 'other' where id = $1`,
        [place],
      );

      for (const [name, args] of [
        ["claim_workflow_chunk", claimArgs(A, place)],
        ["renew_workflow_chunk", renewArgs(A, place, 1)],
        ["complete_workflow_chunk", completeArgs(A, place, 1)],
      ] as const) {
        await expect(world.rpc(name, args)).resolves.toMatchObject({
          code: "42501",
        });
      }

      await expect(
        world.rpc("renew_workflow_chunk", renewArgs(A, id, 1)),
      ).resolves.toMatchObject({ data: { outcome: "renewed" } });
    });

    it("undoes the writes of the caller's transaction when its token is old", async () => {
      const id = await world.start({ tenantId: A, subjectId: randomUUID() });
      await world.rpc("claim_workflow_chunk", claimArgs(A, id));
      await world.expireLeases();
      await world.rpc("claim_workflow_chunk", claimArgs(A, id));

      await db.query("begin");
      await db.query("update public.tenants set name = 'late' where id = $1", [
        A,
      ]);
      await expect(
        call(db, "complete_workflow_chunk", completeArgs(A, id, 1)),
      ).rejects.toMatchObject(LEASE_LOST);
      await expect(db.query("commit")).resolves.toMatchObject({
        command: "ROLLBACK",
      });
      await expect(
        db.query("select name from public.tenants where id = $1", [A]),
      ).resolves.toMatchObject({ rows: [{ name: "AL-2547 A" }] });
    });
  });

  describe("access", () => {
    it("carries the guard policy and no request or service grant", async () => {
      const table = await db.query(
        `select c.relrowsecurity, c.relforcerowsecurity,
                array(select polname::text from pg_policy where polrelid = c.oid) as policies,
                array(select distinct grantee::text from information_schema.table_privileges
                       where table_schema = 'public' and table_name = 'workflow_chunk_leases'
                       order by 1) as grantees
           from pg_class as c where c.oid = '${TABLE}'::regclass`,
      );

      expect(table.rows).toEqual([
        {
          relrowsecurity: true,
          relforcerowsecurity: true,
          policies: ["tenant_guard_isolation"],
          grantees: ["postgres", "tenant_guard"],
        },
      ]);
    });

    it.each(["anon", "authenticated", "service_role"])(
      "refuses %s on the table",
      async (role) => {
        for (const sql of [
          `select 1 from ${TABLE}`,
          `insert into ${TABLE} default values`,
          `update ${TABLE} set fencing_token = 1`,
          `delete from ${TABLE}`,
        ]) {
          await db.query("begin");
          await db.query(`set local role ${role}`);
          await expect(db.query(sql)).rejects.toMatchObject({ code: "42501" });
          await db.query("rollback");
        }
      },
    );

    it("lets only the service role run the commands", async () => {
      for (const [name, types] of COMMANDS) {
        for (const signature of [
          `public.${name}(${types})`,
          `tenant_guard.${name}(${types})`,
        ]) {
          const { rows } = await db.query(
            `select r.role, has_function_privilege(r.role, $1::regprocedure, 'execute') as allowed
               from unnest(array['anon', 'authenticated', 'service_role']) as r(role)`,
            [signature],
          );

          expect(rows, signature).toEqual([
            { role: "anon", allowed: false },
            { role: "authenticated", allowed: false },
            { role: "service_role", allowed: true },
          ]);
        }
      }
    });

    it("refuses a request of another organization inside the guard as well", async () => {
      const id = await world.start({ tenantId: B, subjectId: randomUUID() });
      await world.rpc("claim_workflow_chunk", claimArgs(B, id));

      for (const sql of [
        "select tenant_guard.claim_workflow_chunk($1, $2, 40, 1, null)",
        "select tenant_guard.renew_workflow_chunk($1, $2, 1, 40)",
        "select tenant_guard.complete_workflow_chunk($1, $2, 1, '{}', false)",
      ]) {
        await db.query("begin");
        await db.query("set local role service_role");
        await expect(db.query(sql, [A, id])).rejects.toMatchObject({
          code: "42501",
        });
        await db.query("rollback");
      }
    });

    it("lets the guard queue only a chunk request on the ledger", async () => {
      const insert = async (key: string, context: JsonObject) => {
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
             values ($1, 'fixtures', 'workflows/chunk.requested', 'record', '7', $2, $3)`,
            [A, key, context],
          );

          return "";
        } catch (error) {
          return failureSchema.parse(error).code;
        } finally {
          await db.query("rollback");
        }
      };

      await expect(
        insert("workflow-chunk/record/7/1/2", {
          planRevision: 1,
          chunk: 2,
        }),
      ).resolves.toBe("");
      await expect(
        insert("workflow-chunk/record/7/1/3", {
          planRevision: 1,
          chunk: 2,
        }),
      ).resolves.toBe("42501");
      await expect(
        insert("workflow-chunk/record/7/1/2", {
          planRevision: 1,
          chunk: 2,
          donorName: "x",
        }),
      ).resolves.toBe("42501");
    });
  });

  it("finds expired chunk leases through their own index", async () => {
    const { rows } = await db.query(
      `select indisvalid from pg_index
        where indexrelid = 'public.workflow_dispatch_requests_expired_lease_idx'::regclass`,
    );

    expect(rows).toEqual([{ indisvalid: true }]);
  });
});

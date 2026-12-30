import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { JsonObject } from "@asym/database/types";
import * as pg from "pg";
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
import { z } from "zod";

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import {
  asService,
  call,
  databaseWorld,
  LEDGER,
} from "../issue-2547/database-world";
import { claimArgs, dataOf, deliver, LEASE_LOST } from "../issue-2547/harness";
import { turnOn } from "./harness";
import {
  confirmedImport,
  describeImportJob,
  nextEvent,
  peopleFile,
  recordArgs,
} from "./job-scenarios";
import { codeOf, committedRows, realWorld, removeWorld } from "./real-world";
import type { RealWorld } from "./real-world";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const IMPORTS = "public.imports_migration_imports";

const JOB_FUNCTIONS = [
  "read_import_chunk",
  "read_import_job",
  "record_import_outcomes",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2557: the migrate job supplies the admin database URL for the job",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2557 the import job on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const other = new pg.Client({ connectionString: ADMIN_URL });
  const worlds: RealWorld[] = [];
  const counted: Record<string, number>[] = [];

  const makeWorld = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);

    return world;
  };

  beforeAll(async () => {
    await Promise.all([db.connect(), other.connect()]);
  });

  beforeEach(async () => {
    counted.push(await committedRows(db));
  });

  afterEach(async () => {
    for (const world of worlds.splice(0)) {
      await removeWorld(db, world);
    }

    const left = await committedRows(db);

    if (!isDeepStrictEqual(left, counted.at(-1))) {
      throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
    }
  });

  afterAll(async () => {
    await Promise.all([db.end(), other.end()]);
  });

  describeImportJob("the shared scenarios", makeWorld);

  const running = async (rows = 3) => {
    const world = await makeWorld();
    await turnOn(world);
    await turnOn(world, world.B);
    const s = await confirmedImport(world, peopleFile(rows), 1);

    const requests = await world.work.requests();

    const { id: request } = z
      .object({ id: z.string() })
      .parse(
        requests.find(
          ({ subject_id: subject, subject_type: type }) =>
            type === "import" && subject === s.id,
        ),
      );

    return { world, s, request };
  };

  const claim = async (world: RealWorld, request: string, size = 100) =>
    z.object({ fencing_token: z.number() }).parse(
      dataOf(
        await world.work.rpc("claim_workflow_chunk", {
          ...claimArgs(world.A, request),
          p_chunk_size: size,
        }),
      ),
    ).fencing_token;

  const added = (row: number): JsonObject => ({
    row_number: row,
    outcome: "added",
    reason_code: null,
    added_record_id: randomUUID(),
  });

  it("stores the request for the first chunk with the confirmation, or neither", async () => {
    const { world, s } = await running();

    const { rows } = await db.query(
      `select r.product_area, r.workflow_name, r.idempotency_key, r.context, r.status,
              r.xmin::text = i.xmin::text as together
         from ${LEDGER} r join ${IMPORTS} i on i.id::text = r.subject_id
        where i.id = $1 and r.subject_type = 'import'`,
      [s.id],
    );

    expect(rows).toEqual([
      {
        product_area: "imports-migration",
        workflow_name: "workflows/chunk.requested",
        idempotency_key: `workflow-chunk/import/${s.id}/1/1`,
        context: {
          planRevision: 1,
          chunk: 1,
          actorId: world.personOf(world.A),
        },
        status: "pending",
        together: true,
      },
    ]);
  });

  it("lets only the service role ask, and answers an unknown request as unknown", async () => {
    const { rows } = await db.query(
      `select n.nspname || '.' || p.proname as name,
              has_function_privilege('anon', p.oid, 'execute')
                or has_function_privilege('authenticated', p.oid, 'execute') as people,
              has_function_privilege('service_role', p.oid, 'execute') as service
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.proname = any ($1) order by 1`,
      [JOB_FUNCTIONS],
    );

    expect(rows).toEqual(
      ["public", "tenant_guard"].flatMap((schema) =>
        JOB_FUNCTIONS.map((name) => ({
          name: `${schema}.${name}`,
          people: false,
          service: true,
        })),
      ),
    );

    const unknown = { data: { outcome: "unknown_anchor" } };
    const id = randomUUID();

    await expect(
      asService(db, "read_import_job", { p_dispatch_request_id: id }),
    ).resolves.toEqual(unknown);
    await expect(
      asService(db, "read_import_chunk", {
        p_dispatch_request_id: id,
        p_fencing_token: 1,
      }),
    ).resolves.toEqual(unknown);
    await expect(
      asService(db, "record_import_outcomes", recordArgs(id, 1, [])),
    ).resolves.toEqual(unknown);
  });

  it("refuses a request of another organization, and one that names no confirmed import", async () => {
    const { world, s, request } = await running();

    await db.query("begin");
    await db.query("set local role service_role");
    await expect(
      db.query("select tenant_guard.read_import_job($1, $2)", [
        world.B,
        request,
      ]),
    ).rejects.toMatchObject({ code: "42501" });
    await db.query("rollback");

    const foreign = await world.work.create({
      tenantId: world.B,
      productArea: "imports-migration",
      workflowName: "workflows/chunk.requested",
      subject: { type: "import", id: s.id },
      idempotencyKey: `workflow-chunk/import/${s.id}/1/1`,
      context: { planRevision: 1, chunk: 1, actorId: world.personOf(world.B) },
    });

    await expect(
      asService(db, "read_import_job", {
        p_dispatch_request_id: foreign?.id ?? "",
      }),
    ).resolves.toEqual({ data: { outcome: "not_found" } });

    const otherType = await world.work.create({
      tenantId: world.A,
      productArea: "fixtures",
      workflowName: "workflows/chunk.requested",
      subject: { type: "fixture_record", id: s.id },
      idempotencyKey: `fixture/${randomUUID()}`,
      context: { planRevision: 1, chunk: 1 },
    });

    await expect(
      asService(db, "read_import_job", {
        p_dispatch_request_id: otherType?.id ?? "",
      }),
    ).resolves.toEqual({ data: { outcome: "not_found" } });
  });

  it("refuses a row of another import of the same organization", async () => {
    const { world, s, request } = await running(2);

    await s.start();
    await s.drain();

    const second = await confirmedImport(world, peopleFile(5), 1);
    const requests = await world.work.requests();

    const { id: secondRequest } = z
      .object({ id: z.string() })
      .parse(
        requests.find(
          ({ subject_id: subject, subject_type: type }) =>
            type === "import" && subject === second.id,
        ),
      );

    const token = await claim(world, secondRequest, 2);

    await expect(
      world.work.rpc(
        "record_import_outcomes",
        recordArgs(request, token, [added(2)]),
      ),
    ).resolves.toMatchObject(LEASE_LOST);
    await expect(
      world.work.rpc(
        "record_import_outcomes",
        recordArgs(secondRequest, token, [added(6)]),
      ),
    ).resolves.toMatchObject({ code: "22023" });
    await expect(world.outcomes(second.id)).resolves.toEqual([]);
    await expect(world.outcomes(s.id)).resolves.toHaveLength(2);
  });

  it("stores nothing for a person the import no longer names", async () => {
    const { world, s, request } = await running();
    const token = await claim(world, request);

    await db.query(
      `update ${IMPORTS} set acting_profile_id = $2 where id = $1`,
      [s.id, world.personOf(world.B)],
    );

    const replaced = { data: { outcome: "replaced" } };

    await expect(
      world.work.rpc("read_import_chunk", {
        p_dispatch_request_id: request,
        p_fencing_token: token,
      }),
    ).resolves.toEqual(replaced);
    await expect(
      world.work.rpc(
        "record_import_outcomes",
        recordArgs(request, token, [added(2)]),
      ),
    ).resolves.toEqual(replaced);
    await expect(world.outcomes(s.id)).resolves.toEqual([]);

    await s.start();
    await world.work.expireLeases();

    await expect(s.drain()).resolves.toEqual([
      { outcome: "stopped", reason: "job_request_refused" },
    ]);
    expect(s.asked).toEqual([]);
  });

  it("keeps each stored outcome, and refuses one after the end", async () => {
    const { world, s, request } = await running();
    await s.start();
    await s.drain();

    for (const statement of [
      "update public.imports_migration_row_outcomes set outcome = 'not_added', reason_code = 'x', added_record_id = null where import_id = $1",
      "delete from public.imports_migration_row_outcomes where import_id = $1",
    ]) {
      await expect(db.query(statement, [s.id])).rejects.toSatisfy(
        (error) => codeOf(error) !== "",
      );
    }

    await expect(
      world.work.rpc(
        "record_import_outcomes",
        recordArgs(request, 1, [added(2)]),
      ),
    ).resolves.toMatchObject(LEASE_LOST);

    const { rows } = await db.query(
      `select status, written_count, not_written_count, finished_at is not null as finished
         from ${IMPORTS} where id = $1`,
      [s.id],
    );

    expect(rows).toEqual([
      {
        status: "done",
        written_count: 3,
        not_written_count: 0,
        finished: true,
      },
    ]);
  });

  const waitsFor = async (client: pg.Client) => {
    const { rows } = await client.query("select pg_backend_pid() as pid");
    const { pid } = z.object({ pid: z.number() }).parse(rows[0]);

    return async () => {
      await expect
        .poll(async () => {
          const found = await db.query(
            "select cardinality(pg_blocking_pids($1)) as blockers",
            [pid],
          );

          return z.object({ blockers: z.number() }).parse(found.rows[0])
            .blockers;
        })
        .toBeGreaterThan(0);
    };
  };

  it("counts two chunks that end at the same moment, and ends the import once", async () => {
    const holder = new pg.Client({ connectionString: ADMIN_URL });
    await holder.connect();

    try {
      const { world, s, request } = await running(4);
      const token = await claim(world, request, 2);

      const second = await world.work.create({
        tenantId: world.A,
        productArea: "imports-migration",
        workflowName: "workflows/chunk.requested",
        subject: { type: "import", id: s.id },
        idempotencyKey: `workflow-chunk/import/${s.id}/1/2`,
        context: {
          planRevision: 1,
          chunk: 2,
          actorId: world.personOf(world.A),
        },
      });

      const secondToken = await claim(world, second?.id ?? "", 2);

      for (const [id, fence] of [
        [request, token],
        [second?.id ?? "", secondToken],
      ] as const) {
        await expect(
          asService(db, "read_import_chunk", {
            p_dispatch_request_id: id,
            p_fencing_token: fence,
          }),
        ).resolves.toMatchObject({ data: { outcome: "found" } });
      }

      const isWaiting = await waitsFor(other);

      await holder.query("begin");
      await holder.query("set local role service_role");

      await expect(
        call(
          holder,
          "record_import_outcomes",
          recordArgs(request, token, [added(2), added(3)]),
        ),
      ).resolves.toMatchObject({ status: "importing", written_count: 2 });

      const waiting = asService(
        other,
        "record_import_outcomes",
        recordArgs(second?.id ?? "", secondToken, [added(4), added(5)]),
      );

      await isWaiting();
      await holder.query("commit");

      await expect(waiting).resolves.toMatchObject({
        data: { status: "done", written_count: 4, not_written_count: 0 },
      });
      await expect(world.outcomes(s.id)).resolves.toHaveLength(4);
    } finally {
      await holder.end();
    }
  });

  it("gives one chunk to one of two workers, and the late one stores nothing", async () => {
    const { world, s } = await running();
    await s.start();
    const event = nextEvent(s);
    const twin = databaseWorld(other, world.A, world.B).world;

    const outcomes = await Promise.all([
      s.run(event),
      deliver(twin, s.job, s.box, event),
    ]);

    expect(outcomes).toContainEqual({
      outcome: "completed",
      replayed: false,
      result: { added: 3, notAdded: 0 },
      next: "none",
    });
    expect(
      outcomes.filter(
        (answer) => answer.outcome === "completed" && !answer.replayed,
      ),
    ).toHaveLength(1);
    expect(s.asked).toHaveLength(3);
    expect(s.people.size).toBe(3);
    await expect(world.outcomes(s.id)).resolves.toHaveLength(3);
    await expect(s.view()).resolves.toMatchObject({
      status: { code: "done" },
      outcomes: { written: 3, notWritten: 0 },
    });
  });
});

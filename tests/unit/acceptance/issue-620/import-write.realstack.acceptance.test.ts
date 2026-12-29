import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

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

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { asServiceWithin } from "../issue-2547/database-world";
import { LEASE_LOST } from "../issue-2547/harness";
import { recordArgs } from "../issue-2557/job-scenarios";
import {
  callAs,
  codeOf,
  committedRows,
  inOrder,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import {
  changeStored,
  claimedImport,
  claimImport,
  claimRequest,
  countsOf,
  createImported,
  handOut,
  IMPORTS,
  OUTCOMES,
  peopleCount,
  personOf,
  RECEIPTS,
  refused,
  removePeople,
  REQUESTS,
  runningImport,
  STAGED,
  takeCrmManage,
  takeImportsRun,
  valueOf,
  valuesOf,
} from "./harness";
import type { Held, Running } from "./harness";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const answered = (outcome: string) => ({ data: { outcome } });

const LOST = answered("authority_lost");
const NOT_OPEN = answered("row_not_open");
const UNKNOWN = answered("unknown_anchor");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#620: the migrate job supplies the admin database URL for the write of an import",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "#620 an import adds a person only with its batch in hand",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      await db.query("begin");
    });

    afterEach(async () => {
      await db.query("rollback");
    });

    afterAll(async () => {
      await db.end();
    });

    const people = async ({ world }: Running) =>
      (await countsOf(db, world.A)).parties;

    const record = async (
      { world, request, token }: Running,
      outcomes: Parameters<typeof recordArgs>[2],
    ) => {
      await expect(
        world.work.rpc(
          "record_import_outcomes",
          recordArgs(request, token, outcomes),
        ),
      ).resolves.toMatchObject(answered("recorded"));
    };

    const addedAs = (row: number, personId: string) => ({
      row_number: row,
      outcome: "added",
      reason_code: null,
      added_record_id: personId,
    });

    const complete = async (
      { world, request, token }: Running,
      hasNext: boolean,
    ) => {
      await expect(
        world.work.rpc("complete_workflow_chunk", {
          p_expected_tenant_id: world.A,
          p_dispatch_request_id: request,
          p_fencing_token: token,
          p_result: { added: 1, notAdded: 0 },
          p_has_next: hasNext,
        }),
      ).resolves.toMatchObject(answered("completed"));
    };

    const pressStop = async ({ world, id }: Running) => {
      const member = world.staffOf(world.A);

      await expect(
        callAs(db, member, "end_data_import", {
          p_tenant_id: world.A,
          p_operation_id: randomUUID(),
          p_import_id: id,
          p_wish: "stop",
        }),
      ).resolves.toMatchObject({
        data: { outcome: "recorded", import: { status: "stopping" } },
      });
    };

    const rowIn = ({ rows }: Running, index: number) => {
      const row = rows[index]?.row;

      if (row === undefined) {
        throw new Error("The import has too few rows");
      }

      return row;
    };

    const closed = async () => {
      const running = await runningImport(db, 1);

      const { personId, state } = personOf(await createImported(db, running));

      await record(running, [addedAs(rowIn(running, 0), personId)]);
      await complete(running, false);
      await expect(
        valueOf(
          db,
          `select to_jsonb(status) as value from ${IMPORTS} where id = $1`,
          [running.id],
        ),
      ).resolves.toBe("done");

      return {
        running,
        replayed: {
          data: { outcome: "added", personId, repeated: true, state },
        },
      };
    };

    it("adds nobody before the rows were given out", async () => {
      const running = await claimedImport(db, await realWorld(db), 1);

      await expect(createImported(db, running)).resolves.toEqual(NOT_OPEN);
      await expect(people(running)).resolves.toBe(0);

      await handOut(running.world, running);
      personOf(await createImported(db, running));
      await expect(people(running)).resolves.toBe(1);
    });

    it("finishes the batch in hand after Stop and starts no other", async () => {
      const running = await claimedImport(db, await realWorld(db), 3, 2);
      await handOut(running.world, running);
      personOf(await createImported(db, running));
      await pressStop(running);

      personOf(await createImported(db, running, { row: rowIn(running, 1) }));
      await expect(
        createImported(db, running, { row: rowIn(running, 2) }),
      ).resolves.toEqual(answered("import_not_running"));
      await expect(people(running)).resolves.toBe(2);
    });

    it("gives no second batch a write after Stop", async () => {
      const running = await claimedImport(db, await realWorld(db), 3, 1);
      const { world, id } = running;
      await handOut(world, running);
      const { personId } = personOf(await createImported(db, running));
      await record(running, [addedAs(rowIn(running, 0), personId)]);
      await complete(running, true);

      const next = {
        ...running,
        ...(await claimImport(world, id, { batch: 2, size: 1 })),
      };

      await changeStored(
        db,
        `update ${IMPORTS} set status = 'stopping', importing_stopped = 'stopped_by_person' where id = $1`,
        [id],
      );
      await expect(
        createImported(db, next, { row: rowIn(running, 1) }),
      ).resolves.toEqual(answered("import_not_running"));
      await expect(people(running)).resolves.toBe(1);
    });

    it.each(["authority_lost", "write_not_confirmed"])(
      "adds nobody while an import stops because of %s",
      async (reason) => {
        const running = await runningImport(db, 1);

        await changeStored(
          db,
          `update ${IMPORTS} set status = 'stopping', importing_stopped = $2 where id = $1`,
          [running.id, reason],
        );
        await expect(createImported(db, running)).resolves.toEqual(
          answered("import_not_running"),
        );
        await expect(people(running)).resolves.toBe(0);
      },
    );

    it("adds nobody for a worker that lost its batch, and still names whom it added", async () => {
      const running = await runningImport(db, 2);
      const { world, id } = running;
      const { personId } = personOf(await createImported(db, running));
      await world.work.expireLeases();

      const missing = { row: rowIn(running, 1) };
      await expect(createImported(db, running, missing)).resolves.toEqual(
        LEASE_LOST,
      );

      const next = { ...running, ...(await claimImport(world, id)) };

      expect(next.token).toBeGreaterThan(running.token);
      await expect(createImported(db, running, missing)).resolves.toEqual(
        LEASE_LOST,
      );
      await expect(createImported(db, next, missing)).resolves.toEqual(
        NOT_OPEN,
      );
      await handOut(world, next);
      await expect(createImported(db, running, missing)).resolves.toEqual(
        LEASE_LOST,
      );
      await expect(people(running)).resolves.toBe(1);

      for (const worker of [running, next]) {
        await expect(createImported(db, worker)).resolves.toMatchObject({
          data: { outcome: "added", personId, repeated: true },
        });
      }

      personOf(await createImported(db, next, missing));
      await expect(people(running)).resolves.toBe(2);
    });

    it("writes for no request but the one of this import and this plan", async () => {
      const running = await runningImport(db, 1);
      const { world } = running;

      const own = async (tenant: string): Promise<Held> => {
        const request = randomUUID();

        await db.query(
          `insert into public.workflow_dispatch_requests
             (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context)
           values ($1, $2, 'imports', 'workflows/chunk.requested', 'import', $3, $4, $5)`,
          [
            request,
            tenant,
            randomUUID(),
            `workflow-chunk/import/${request}`,
            { planRevision: 1, chunk: 1, actorId: world.personOf(tenant) },
          ],
        );

        return await claimRequest(world, tenant, request);
      };

      const leaveOrganization = async () => {
        await db.query("select set_config('app.current_tenant_id', '', true)");
      };

      const refusedByAll = async () => {
        for (const ask of [
          async () => await own(world.B),
          async () => await own(world.A),
          () => ({ plan: 2 }),
          () => ({ importId: randomUUID() }),
        ]) {
          await leaveOrganization();
          await expect(
            createImported(db, running, await ask()),
          ).resolves.toEqual(UNKNOWN);
        }
      };

      await refusedByAll();
      await expect(people(running)).resolves.toBe(0);
      personOf(await createImported(db, running));
      await refusedByAll();
      await expect(people(running)).resolves.toBe(1);
      await expect(countsOf(db, world.B)).resolves.toEqual(peopleCount(0));
    });

    it("answers a lost reply after the import ended, also without its rows", async () => {
      const { running, replayed } = await closed();

      await expect(createImported(db, running)).resolves.toEqual(replayed);
      await changeStored(db, `delete from ${STAGED} where import_id = $1`, [
        running.id,
      ]);
      await expect(createImported(db, running)).resolves.toEqual(replayed);
      await expect(people(running)).resolves.toBe(1);
    });

    it("answers an ended import for the same values, the same decision and the same person only", async () => {
      const { running } = await closed();
      const { world } = running;

      await expect(
        createImported(db, running, {
          values: valuesOf({ first_name: "Somebody" }),
        }),
      ).resolves.toEqual(refused("changed_since_check"));

      for (const separateFrom of [[randomUUID()], null]) {
        await expect(
          createImported(db, running, { separateFrom }),
        ).resolves.toEqual(refused("value_not_accepted"));
      }

      await expect(
        createImported(db, running, { values: [] }),
      ).resolves.toEqual(refused("value_not_accepted"));

      for (const profile of [world.personOf(world.B), randomUUID(), null]) {
        await expect(createImported(db, running, { profile })).resolves.toEqual(
          LOST,
        );
      }

      await expect(createImported(db, running, { row: 99 })).resolves.toEqual(
        refused("value_not_accepted"),
      );
      await expect(
        createImported(db, running, {
          row: 99,
          values: running.rows[0]?.values,
        }),
      ).resolves.toEqual(LEASE_LOST);
      await expect(people(running)).resolves.toBe(1);
    });

    it.each([
      ["imports.run", takeImportsRun],
      ["admin.crm.manage", takeCrmManage],
    ])("answers an ended import no longer without %s", async (_, take) => {
      const { running } = await closed();
      await take(db);

      await expect(createImported(db, running)).resolves.toEqual(LOST);
      await expect(people(running)).resolves.toBe(1);
    });

    it.each([
      [
        "the import names somebody else",
        `update ${IMPORTS} set acting_profile_id = $2::uuid where id = $1`,
        ({ world, id }: Running) => ({
          values: [id, world.personOf(world.B)],
          profile: world.personOf(world.B),
        }),
      ],
      [
        "the request names somebody else",
        `update ${REQUESTS} set context = jsonb_set(context, '{actorId}', to_jsonb($2::text)) where id = $1`,
        ({ world, request }: Running) => ({
          values: [request, world.personOf(world.B)],
          profile: world.personOf(world.A),
        }),
      ],
      [
        "the request names nobody",
        `update ${REQUESTS} set context = context - 'actorId' where id = $1`,
        ({ world, request }: Running) => ({
          values: [request],
          profile: world.personOf(world.A),
        }),
      ],
    ])(
      "names nobody of an ended import when %s, and does again once they agree",
      async (_, change, disagreeing) => {
        const { running, replayed } = await closed();
        const { world, id } = running;
        const { values, profile } = disagreeing(running);

        const stored = async () =>
          await valueOf(
            db,
            `select jsonb_build_array(
               (select jsonb_agg(to_jsonb(r) order by r.identity) from ${RECEIPTS} r where r.tenant_id = $1),
               (select jsonb_agg(to_jsonb(o) order by o.row_number) from ${OUTCOMES} o where o.import_id = $2),
               (select to_jsonb(i) - 'acting_profile_id' from ${IMPORTS} i where i.id = $2)) as value`,
            [world.A, id],
          );

        const [before, counts] = [await stored(), await countsOf(db, world.A)];
        await db.query("savepoint disagreeing");
        await changeStored(db, change, values);

        await expect(createImported(db, running, { profile })).resolves.toEqual(
          UNKNOWN,
        );
        await expect(stored()).resolves.toEqual(before);
        await expect(countsOf(db, world.A)).resolves.toEqual(counts);

        await db.query("rollback to savepoint disagreeing");
        await expect(createImported(db, running)).resolves.toEqual(replayed);
        await expect(stored()).resolves.toEqual(before);
        await expect(countsOf(db, world.A)).resolves.toEqual(counts);
      },
    );

    it("names nobody who was erased since", async () => {
      const { running } = await closed();
      await db.query(
        `update ${RECEIPTS} set party_id = null, values_digest = null, erased_at = now() where tenant_id = $1`,
        [running.world.A],
      );

      await expect(createImported(db, running)).resolves.toEqual(
        refused("changed_since_check"),
      );
      await expect(people(running)).resolves.toBe(1);
    });

    it("refuses the server's own work both entries that ask for no batch", async () => {
      const { world, id, rows } = await runningImport(db, 1);

      for (const schema of ["public", "tenant_guard"]) {
        await db.query("savepoint attempt");
        await db.query("set local role service_role");

        const answer = await db
          .query(
            `select ${schema}.create_imported_person($1, $2, $3, $4, $5, '{}')`,
            [
              world.A,
              id,
              rows[0]?.row,
              world.personOf(world.A),
              JSON.stringify(rows[0]?.values),
            ],
          )
          .then(() => "answered")
          .catch(codeOf);

        await db.query("rollback to savepoint attempt");
        expect(answer, schema).toBe("42501");
      }

      await expect(countsOf(db, world.A)).resolves.toEqual(peopleCount(0));
    });

    it("needs a request, and an organization that is the one of the request", async () => {
      const running = await runningImport(db, 1);
      const { world, id, rows, request, token } = running;

      await expect(
        createImported(db, running, { request: null }),
      ).resolves.toEqual(UNKNOWN);
      await db.query("savepoint attempt");
      await db.query("set local role service_role");
      await expect(
        db.query(
          "select tenant_guard.write_imported_person($1, $2, $3, $4, 1, $5, $6, $7, '{}')",
          [
            world.B,
            request,
            token,
            id,
            rows[0]?.row,
            world.personOf(world.A),
            JSON.stringify(rows[0]?.values),
          ],
        ),
      ).rejects.toMatchObject({ code: "42501" });
      await db.query("rollback to savepoint attempt");
    });
  },
);

describe.skipIf(!ADMIN_URL)("#620 two workers of one import at once", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const first = new pg.Client({ connectionString: ADMIN_URL });
  const second = new pg.Client({ connectionString: ADMIN_URL });
  const worlds: RealWorld[] = [];
  const counted: Record<string, number>[] = [];

  beforeAll(async () => {
    await Promise.all([db.connect(), first.connect(), second.connect()]);
  });

  beforeEach(async () => {
    counted.push(await committedRows(db));
  });

  afterEach(async () => {
    await Promise.all([first.query("rollback"), second.query("rollback")]);

    for (const world of worlds.splice(0)) {
      await removePeople(db, world.A);
      await removeWorld(db, world);
    }

    const left = await committedRows(db);

    if (!isDeepStrictEqual(left, counted.at(-1))) {
      throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
    }
  });

  afterAll(async () => {
    await Promise.all([db.end(), first.end(), second.end()]);
  });

  const started = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);
    const running = await claimedImport(db, world, 1);
    await handOut(world, running);

    return running;
  };

  it("makes one person when both write the same row", async () => {
    const running = await started();

    const write = async (client: pg.Client) =>
      await createImported(client, running);

    const [one, other] = await inOrder(
      { first, second, watcher: db },
      write,
      write,
    );

    expect(other).toEqual({ data: { ...personOf(one), repeated: true } });
    await expect(countsOf(db, running.world.A)).resolves.toEqual(
      peopleCount(1),
    );
  });

  it("adds nobody once the batch belongs to another worker", async () => {
    const running = await started();
    const { world, request, token } = running;

    const [, late] = await inOrder(
      { first, second, watcher: db },
      async (client) => {
        await client.query(
          "update public.workflow_chunk_leases set lease_expires_at = now() where tenant_id = $1 and lease_expires_at is not null",
          [world.A],
        );

        return await asServiceWithin(client, "claim_workflow_chunk", {
          p_expected_tenant_id: world.A,
          p_dispatch_request_id: request,
          p_lease_seconds: 60,
          p_held_token: null,
          p_recovery_limit: null,
          p_chunk_size: 100,
        });
      },
      async (client) => await createImported(client, running),
    );

    expect(token).toBe(1);
    expect(late).toEqual(LEASE_LOST);
    await expect(countsOf(db, world.A)).resolves.toEqual(peopleCount(0));
  });
});

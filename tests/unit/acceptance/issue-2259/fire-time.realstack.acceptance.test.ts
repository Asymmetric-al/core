import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { Json, JsonObject } from "@asym/database/types";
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
import { asService, call, LEDGER } from "../issue-2547/database-world";
import { claimArgs, dataOf, deliver, drain } from "../issue-2547/harness";
import {
  MATCHES,
  saved,
  stage,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import {
  confirmedImport,
  nextEvent,
  peopleFile,
  recordArgs,
} from "../issue-2557/job-scenarios";
import {
  addMember,
  callAs,
  committedRows,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { Member, RealWorld } from "../issue-2557/real-world";
import { describeFireTime } from "./fire-time-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const IMPORTS = "public.imports_migration_imports";
const GUARD = "imports_migration_imports_guard";
const CHUNK_ROWS = 100;
const LOST = { data: { outcome: "authority_lost" } };

type ImportStop = "authority_lost" | "organization_suspended";

const LOSSES: readonly [
  string,
  (db: pg.Client, member: Member) => Promise<void>,
  ImportStop?,
][] = [
  [
    "the assignment is ended",
    async (db, { assignment }) => {
      await db.query(
        "update authz.memberships set revoked_at = now() where id = $1",
        [assignment],
      );
    },
  ],
  [
    "the assignment is set inactive",
    async (db, { assignment }) => {
      await db.query(
        "update authz.memberships set is_active = false where id = $1",
        [assignment],
      );
    },
  ],
  [
    "the assignment is given to another person",
    async (db, { assignment, tenant, user }) => {
      const other = await addMember(db, tenant, { kind: "missionary" });
      await db.query(
        "update authz.memberships set user_id = $2 where id = $1",
        [assignment, other.user],
      );
      await db.query(
        "insert into authz.memberships (user_id, tenant_id, role) values ($1, $2, 'missionary')",
        [user, tenant],
      );
    },
  ],
  [
    "the organization is suspended",
    async (db, { tenant }) => {
      await db.query(
        "update public.tenants set status = 'suspended' where id = $1",
        [tenant],
      );
    },
    "organization_suspended",
  ],
  [
    "the capability is taken away",
    async (db, { assignment }) => {
      await db.query(
        "delete from authz.import_test_rights where assignment_id = $1",
        [assignment],
      );
    },
  ],
  [
    "the assignment ends while the same person holds a second one with every right",
    async (db, { assignment, tenant, user }) => {
      await db.query(
        `with second as (
           insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
           values ($1, $2, 'staff', 'hr', true) returning id
         )
         insert into authz.import_test_rights
         select second.id, first.rights from second cross join authz.import_test_rights first where first.assignment_id = $3`,
        [user, tenant, assignment],
      );
      await db.query(
        "update authz.memberships set is_active = false where id = $1",
        [assignment],
      );
    },
  ],
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2259: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2259 the stored assignment", () => {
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
    await other.query("rollback");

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

  describeFireTime("the shared scenarios", makeWorld);

  const started = async () => {
    const world = await makeWorld();
    await turnOn(world);

    return world;
  };

  const importing = async (rows: number) => {
    const world = await started();
    const s = await confirmedImport(world, peopleFile(rows), 1);

    return { world, s, id: s.id };
  };

  const checking = async (rows = 2) => {
    const world = await started();
    const s = stage(world);

    const confirmed = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(await toColumns(s, peopleFile(rows), 1)),
        columns: MATCHES,
      }),
    );

    await startCheck(s, target(confirmed));

    return { world, s, id: confirmed.id };
  };

  const planPart = async ({ world, s }: Awaited<ReturnType<typeof checking>>) =>
    await deliver(
      world.work,
      s.planJob,
      s.planBox,
      nextEvent({ box: s.planBox }),
    );

  const requestOf = async (id: string, type: string, chunk = 1) => {
    const { rows } = await db.query(
      `select id from ${LEDGER} where subject_id = $1 and subject_type = $2 and context ->> 'chunk' = $3`,
      [id, type, String(chunk)],
    );

    return z.object({ id: z.string() }).parse(rows[0]).id;
  };

  const claim = async (world: RealWorld, request: string) =>
    z.object({ fencing_token: z.number() }).parse(
      dataOf(
        await world.work.rpc("claim_workflow_chunk", {
          ...claimArgs(world.A, request),
          p_chunk_size: CHUNK_ROWS,
        }),
      ),
    ).fencing_token;

  const storedImport = async (id: string) => {
    const { rows } = await db.query(
      `select to_jsonb(i) as stored from ${IMPORTS} i where id = $1`,
      [id],
    );

    return z.object({ stored: z.record(z.string(), z.json()) }).parse(rows[0])
      .stored;
  };

  const paused = (
    recorded: Json,
    id: string,
    column: string,
    reason: ImportStop = "authority_lost",
  ): Json =>
    z
      .array(z.array(z.record(z.string(), z.json())))
      .parse(recorded)
      .map((rows) =>
        rows.map((row) =>
          row.id === id ? { ...row, [column]: reason, updated_at: null } : row,
        ),
      );

  const JOB_LOST = { outcome: "authority_lost", waiting: null };

  const jobFacts = (answer: Json) =>
    z.object({ data: z.record(z.string(), z.json()) }).parse(answer).data;

  const STILL_STOPPING = { data: { outcome: "recorded", status: "stopping" } };

  const ended = (
    recorded: Json,
    id: string,
    reason: ImportStop = "authority_lost",
    reversalDeadline: string | null = null,
  ): Json =>
    z
      .array(z.array(z.record(z.string(), z.json())))
      .parse(recorded)
      .map((rows) =>
        rows.map((row) =>
          row.id === id
            ? {
                ...row,
                status: "needs_attention",
                importing_stopped: reason,
                writing_token: null,
                revision: Number(row.revision) + 1,
                finished_at: null,
                reversal_deadline: reversalDeadline,
                updated_at: null,
              }
            : row,
        ),
      );

  const stopping = (recorded: Json, id: string): Json =>
    z
      .array(z.array(z.record(z.string(), z.json())))
      .parse(ended(recorded, id))
      .map((rows) =>
        rows.map((row) =>
          row.id === id ? { ...row, status: "stopping" } : row,
        ),
      );

  const settled = (recorded: Json, id: string): Json =>
    z
      .array(z.array(z.record(z.string(), z.json())))
      .parse(recorded)
      .map((rows) =>
        rows.map((row) =>
          row.id === id ? { ...row, finished_at: null, updated_at: null } : row,
        ),
      );

  const added = (row: number): JsonObject => ({
    row_number: row,
    outcome: "added",
    reason_code: null,
    added_record_id: randomUUID(),
  });

  const refused = (row: number): JsonObject => ({
    row_number: row,
    outcome: "not_added",
    reason_code: "changed_since_check",
    added_record_id: null,
  });

  const plannedRow = (row: number): JsonObject => ({
    row_number: row,
    planned: "new",
  });

  it.each(LOSSES)(
    "ends an import before its next part, and changes nothing else, when %s",
    async (_, lose, reason = "authority_lost") => {
      const { world, s, id } = await importing(CHUNK_ROWS + 1);
      await s.start();
      await s.run(nextEvent(s));
      const kept = await world.recorded();
      await lose(db, world.staffOf(world.A));

      await expect(s.drain()).resolves.toMatchObject([
        { outcome: "stopped", reason },
      ]);

      expect(s.asked).toHaveLength(CHUNK_ROWS);

      const { rows } = await db.query(
        `select to_jsonb(finished_at + interval '720 hours') as deadline from ${IMPORTS} where id = $1`,
        [id],
      );

      const { deadline } = z.object({ deadline: z.string() }).parse(rows[0]);

      expect(settled(await world.recorded(), id)).toEqual(
        ended(kept, id, reason, deadline),
      );
    },
  );

  it.each(LOSSES)(
    "pauses the next part of a check, and changes nothing else, when %s",
    async (_, lose, reason = "authority_lost") => {
      const found = await checking();
      await planPart(found);
      const { world, s, id } = found;
      const kept = await world.recorded();
      await lose(db, world.staffOf(world.A));

      await expect(
        drain(world.work, s.planJob, s.planBox),
      ).resolves.toMatchObject([{ outcome: "stopped", reason }]);

      expect(s.matched).toEqual([]);
      expect(settled(await world.recorded(), id)).toEqual(
        paused(kept, id, "checking_stopped", reason),
      );
    },
  );

  it("refuses each function of an import that reads or writes for the person", async () => {
    const calls: readonly [string, (token: number) => JsonObject][] = [
      ["read_import_job", () => ({})],
      ["read_import_chunk", (token) => ({ p_fencing_token: token })],
      ["read_import_chunk_sources", (token) => ({ p_fencing_token: token })],
      [
        "read_import_unfiled_duplicates",
        (token) => ({ p_fencing_token: token }),
      ],
      [
        "record_import_duplicates",
        (token) => ({ p_fencing_token: token, p_duplicates: [] }),
      ],
      [
        "record_import_lost_fields",
        (token) => ({ p_fencing_token: token, p_fields: [], p_outcomes: [] }),
      ],
      [
        "record_import_outcomes",
        (token) => ({ p_fencing_token: token, p_outcomes: [refused(2)] }),
      ],
    ];

    for (const [name, more] of calls) {
      const { world, id } = await importing(3);
      const request = await requestOf(id, "import");
      const token = await claim(world, request);
      const kept = await world.recorded();
      await world.endAssignment(world.A);

      const answer = await asService(db, name, {
        p_dispatch_request_id: request,
        ...more(token),
      });

      const lost =
        name === "read_import_job"
          ? { data: { ...jobFacts(answer), ...JOB_LOST } }
          : LOST;

      expect(answer, name).toEqual(lost);

      expect(settled(await world.recorded(), id), name).toEqual(
        ended(kept, id),
      );
    }
  });

  it("refuses each function of a check that reads or writes for the person", async () => {
    const calls: readonly [string, (token: number) => JsonObject][] = [
      ["read_import_plan_job", () => ({})],
      ["read_import_plan_chunk", (token) => ({ p_fencing_token: token })],
      ["read_import_chunk_sources", (token) => ({ p_fencing_token: token })],
      [
        "open_import_plan",
        (token) => ({ p_fencing_token: token, p_content: "{}" }),
      ],
      [
        "stage_import_plan_rows",
        (token) => ({
          p_fencing_token: token,
          p_first_position: 1,
          p_rows: [],
        }),
      ],
      [
        "record_import_plan_rows",
        (token) => ({ p_fencing_token: token, p_rows: [plannedRow(2)] }),
      ],
      ["finish_import_plan", (token) => ({ p_fencing_token: token })],
      ["stop_import_plan", () => ({ p_code: "unsafe_file" })],
    ];

    for (const [name, more] of calls) {
      const { world, id } = await checking();
      const request = await requestOf(id, "import_plan");
      const token = await claim(world, request);
      const kept = await world.recorded();
      await world.endAssignment(world.A);

      await expect(
        asService(db, name, {
          p_dispatch_request_id: request,
          ...more(token),
        }),
        name,
      ).resolves.toEqual(LOST);
      expect(settled(await world.recorded(), id), name).toEqual(
        paused(kept, id, "checking_stopped"),
      );
    }
  });

  it("stays ended when the assignment becomes live again", async () => {
    const { world, s, id } = await importing(3);
    await s.start();
    await world.endAssignment(world.A);
    await s.drain();

    await db.query(
      "update authz.memberships set is_active = true, is_tenant_admin = true where id = $1",
      [world.staffOf(world.A).assignment],
    );

    await expect(
      asService(db, "read_import_job", {
        p_dispatch_request_id: await requestOf(id, "import"),
      }),
    ).resolves.toMatchObject({ data: { outcome: "ended" } });
    expect(s.asked).toEqual([]);
  });

  it("does not end an import for a request that names another person", async () => {
    const { world, id } = await importing(3);

    const stray = await world.work.create({
      tenantId: world.A,
      productArea: "imports-migration",
      workflowName: "workflows/chunk.requested",
      subject: { type: "import", id },
      idempotencyKey: `stray/${randomUUID()}`,
      context: { planRevision: 1, chunk: 1, actorId: randomUUID() },
    });

    await world.endAssignment(world.A);

    await expect(
      asService(db, "read_import_job", {
        p_dispatch_request_id: stray?.id ?? "",
      }),
    ).resolves.toEqual({ data: { outcome: "replaced" } });
    await expect(storedImport(id)).resolves.toMatchObject({
      importing_stopped: null,
    });
  });

  it.each([
    ["import", "acting_assignment_id", "importing_stopped"],
    ["import_plan", "checking_assignment_id", "checking_stopped"],
  ])(
    "stops the work of an import stored without an assignment (%s)",
    async (type, column, reason) => {
      const { id } = type === "import" ? await importing(3) : await checking();

      await db.query("begin");
      await db.query(`alter table ${IMPORTS} disable trigger ${GUARD}`);
      await db.query(`update ${IMPORTS} set ${column} = null where id = $1`, [
        id,
      ]);
      await db.query(`alter table ${IMPORTS} enable always trigger ${GUARD}`);
      await db.query("commit");

      await expect(
        asService(
          db,
          type === "import" ? "read_import_job" : "read_import_plan_job",
          { p_dispatch_request_id: await requestOf(id, type) },
        ),
      ).resolves.toMatchObject(LOST);
      await expect(storedImport(id)).resolves.toMatchObject({
        [reason]: "authority_lost",
      });
    },
  );

  const isWaiting = async (client: pg.Client) => {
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

  const END = "update authz.memberships set is_active = false where id = $1";

  const readyToWrite = async (
    kind: "a check" | "an import",
    outcomes: readonly JsonObject[] = [added(2)],
  ) => {
    if (kind === "an import") {
      const { world, id } = await importing(3);
      const request = await requestOf(id, "import");
      const token = await claim(world, request);

      await expect(
        asService(db, "read_import_chunk", {
          p_dispatch_request_id: request,
          p_fencing_token: token,
        }),
      ).resolves.toMatchObject({ data: { outcome: "found" } });

      return {
        world,
        id,
        name: "record_import_outcomes",
        args: recordArgs(request, token, outcomes),
        reason: "importing_stopped",
      };
    }

    const found = await checking();
    await planPart(found);
    const { world, id } = found;
    const request = await requestOf(id, "import_plan", 2);
    const token = await claim(world, request);

    await expect(
      asService(db, "read_import_plan_chunk", {
        p_dispatch_request_id: request,
        p_fencing_token: token,
      }),
    ).resolves.toMatchObject({ data: { outcome: "found" } });

    return {
      world,
      id,
      name: "record_import_plan_rows",
      args: {
        p_dispatch_request_id: request,
        p_fencing_token: token,
        p_rows: [plannedRow(2)],
      },
      reason: "checking_stopped",
    };
  };

  it.each(["an import", "a check"] as const)(
    "waits for an ending under way between the read and the write of %s, then writes nothing",
    async (kind) => {
      const { world, id, name, args, reason } = await readyToWrite(kind, [
        refused(2),
      ]);

      const kept = await world.recorded();
      const holder = new pg.Client({ connectionString: ADMIN_URL });
      await holder.connect();

      try {
        const waits = await isWaiting(other);
        await holder.query("begin");
        await holder.query(END, [world.staffOf(world.A).assignment]);

        const writing = asService(other, name, args);

        await waits();
        await holder.query("commit");

        await expect(writing).resolves.toMatchObject(
          kind === "an import" ? STILL_STOPPING : LOST,
        );
        expect(settled(await world.recorded(), id)).toEqual(
          kind === "an import" ? stopping(kept, id) : paused(kept, id, reason),
        );
      } finally {
        await holder.end();
      }
    },
  );

  it("stores a person who was added, and the stop with it, when an ending was under way", async () => {
    const { world, id, name, args } = await readyToWrite("an import", [
      added(2),
      refused(3),
    ]);

    const holder = new pg.Client({ connectionString: ADMIN_URL });
    await holder.connect();

    try {
      const waits = await isWaiting(other);
      await holder.query("begin");
      await holder.query(END, [world.staffOf(world.A).assignment]);
      const writing = asService(other, name, args);
      await waits();
      await holder.query("commit");

      await expect(writing).resolves.toMatchObject(STILL_STOPPING);
      await expect(world.outcomes(id)).resolves.toMatchObject([
        { row_number: 2, outcome: "added" },
      ]);
      await expect(storedImport(id)).resolves.toMatchObject({
        status: "stopping",
        written_count: 1,
        not_written_count: 0,
        importing_stopped: "authority_lost",
      });
    } finally {
      await holder.end();
    }
  });

  it("finishes a stopping import when its last people were added", async () => {
    const { world, id, name, args } = await readyToWrite("an import", [
      added(2),
      added(3),
      added(4),
    ]);

    await world.endAssignment(world.A);
    await expect(
      asService(db, "read_import_job", {
        p_dispatch_request_id: await requestOf(id, "import"),
      }),
    ).resolves.toMatchObject({
      data: { outcome: "found", is_stopping: true },
    });
    await expect(storedImport(id)).resolves.toMatchObject({
      importing_stopped: "authority_lost",
    });

    await expect(asService(db, name, args)).resolves.toMatchObject({
      data: { outcome: "recorded", status: "done" },
    });
    await expect(storedImport(id)).resolves.toMatchObject({
      status: "done",
      written_count: 3,
      importing_stopped: null,
    });
  });

  it("refuses a row of another part also when the assignment ended", async () => {
    const { world, id, name, args } = await readyToWrite("an import", [
      added(2),
      added(9),
    ]);

    await world.endAssignment(world.A);
    await expect(asService(db, name, args)).resolves.toMatchObject({
      code: "22023",
    });
    await expect(world.outcomes(id)).resolves.toEqual([]);
  });

  it.each(["an import", "a check"] as const)(
    "makes an ending wait until the write of %s under way is stored",
    async (kind) => {
      const { world, id, name, args, reason } = await readyToWrite(kind);
      const holder = new pg.Client({ connectionString: ADMIN_URL });
      await holder.connect();

      try {
        const waits = await isWaiting(other);
        await holder.query("begin");
        await holder.query("set local role service_role");
        await expect(call(holder, name, args)).resolves.toMatchObject({
          outcome: "recorded",
        });

        const ending = other.query(END, [world.staffOf(world.A).assignment]);

        await waits();
        await holder.query("commit");
        await ending;

        await expect(storedImport(id)).resolves.toMatchObject({
          [reason]: null,
        });
        await expect(asService(db, name, args)).resolves.toMatchObject(
          kind === "an import" ? STILL_STOPPING : LOST,
        );
      } finally {
        await holder.end();
      }
    },
  );

  it("takes the assignment from the caller's own token, and from nothing a caller sends", async () => {
    const world = await started();
    const s = stage(world);
    const reviewed = await toReview(s, peopleFile(2), 1);
    const member = world.staffOf(world.A);
    const colleague = await addMember(db, world.A, { admin: true });

    const { rows: named } = await db.query(
      `select p.oid::regprocedure::text as name from pg_proc p
        where p.proname in ('confirm_data_import', 'request_data_import_plan')
          and exists (select from unnest(p.proargnames) as a (name) where a.name ~ 'assignment|membership')`,
    );

    expect(named).toEqual([]);

    const asked = {
      operationId: randomUUID(),
      importId: reviewed.id,
      planRevision: 1,
      expectedRevision: reviewed.revision,
    };

    await expect(
      s.commands.confirm(s.caller(), {
        ...asked,
        assignmentId: colleague.assignment ?? "",
      }),
    ).resolves.toEqual({ outcome: "refused", code: "request_refused" });

    const press = async (caller: Member) => {
      await db.query("begin");

      const answer = await callAs(db, caller, "confirm_data_import", {
        p_tenant_id: world.A,
        p_operation_id: asked.operationId,
        p_import_id: asked.importId,
        p_plan_revision: asked.planRevision,
        p_expected_revision: asked.expectedRevision,
        p_may_wait: true,
        p_left_out_fields: [],
      });

      await db.query("commit");

      return answer;
    };

    await expect(
      press({ ...member, assignment: colleague.assignment ?? "" }),
    ).resolves.toMatchObject({ code: "42501" });
    await expect(press(member)).resolves.toMatchObject({
      data: { outcome: "recorded" },
    });
    await expect(storedImport(reviewed.id)).resolves.toMatchObject({
      acting_assignment_id: member.assignment,
      confirmed_by: member.user,
    });

    await expect(
      db.query(
        `update ${IMPORTS} set acting_assignment_id = $2 where id = $1`,
        [reviewed.id, colleague.assignment],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("keeps the assignment of a check for as long as the check runs", async () => {
    const { world, id } = await checking();
    const colleague = await addMember(db, world.A, { admin: true });

    await expect(storedImport(id)).resolves.toMatchObject({
      checking_assignment_id: world.staffOf(world.A).assignment,
    });
    await expect(
      db.query(
        `update ${IMPORTS} set checking_assignment_id = $2 where id = $1`,
        [id, colleague.assignment],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});

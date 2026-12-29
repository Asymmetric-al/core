import { randomUUID } from "node:crypto";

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

import { createImportsList } from "../../../../packages/api/src/admin/imports-migration/import-list";
import {
  LISTED_KINDS,
  wantedIn,
} from "../../../../packages/api/src/admin/imports-migration/import-list-answer";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { requiredItem } from "../../helpers/required-item";
import { age, countOf, sweeping } from "../issue-2555/sweep-world";
import { claimArgs, dataOf, deliver } from "../issue-2547/harness";
import { stage, toReview, turnOn } from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import {
  confirmedImport,
  failingOnce,
  nextEvent,
  peopleFile,
  recordArgs,
} from "../issue-2557/job-scenarios";
import { addMember, callAs, realWorld } from "../issue-2557/real-world";
import type { Member } from "../issue-2557/real-world";
import type { Arguments } from "../issue-2552/harness";
import { fileOf, knownPeople } from "../issue-2561/people";
import { csv, knownPeople as matchedPeople } from "../issue-2568/known-people";
import { FILE_NAME, listRealWorld } from "./list-real-world";
import { describeImportsList } from "./list-scenarios";
import { STATUS_NEEDS_ATTENTION } from "./list-world";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const IMPORTS = "public.imports_migration_imports";

const CONTENT = [
  "held_rows",
  "plan_decisions",
  "staged_rows",
  "plan_revisions",
  "mapping_versions",
].map((name) => `public.imports_migration_${name}`);

const SIGNATURE =
  "read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2562: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2562 the Imports list on a real database", () => {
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

  const list = async (
    member: Member | string,
    tenant: string,
    changes: Arguments = {},
  ) =>
    await callAs(db, member, "read_data_imports", {
      p_tenant_id: tenant,
      p_needs_attention: false,
      p_kind: null,
      p_status: null,
      p_started_by: null,
      p_from: null,
      p_to: null,
      p_page: 1,
      p_page_size: 20,
      ...changes,
    });

  const shown = async ({ ports, caller }: Stage) =>
    await createImportsList(ports).read(
      caller(),
      wantedIn(new URLSearchParams()),
    );

  const deleteContent = async (importId: string) => {
    const deleted: Record<string, number> = {};

    for (const table of CONTENT) {
      await db.query(`alter table ${table} disable trigger user`);

      const { rowCount } = await db.query(
        `delete from ${table} where import_id = $1`,
        [importId],
      );

      deleted[table] = rowCount ?? 0;
    }

    return deleted;
  };

  describeImportsList(async () => await listRealWorld(db));

  it("starts the 30 days at the finish instant across a daylight saving change", async () => {
    const { world, seed } = await listRealWorld(db);

    await db.query(
      "update public.tenants set default_timezone = $2 where id = $1",
      [world.A, "America/New_York"],
    );
    await db.query("set local time zone 'America/New_York'");
    await seed({
      status: "done",
      at: "2026-02-15T15:00:00Z",
      rows: 1,
      added: 1,
    });

    await expect(shown(stage(world))).resolves.toMatchObject({
      imports: [
        { reversalDeadline: "17 Mar 2026, 11:00 Eastern Daylight Time" },
      ],
    });
  });

  it.each([
    ["people_import", true],
    ["gift_file", true],
    ["switch_run", false],
  ] as const)(
    "gives a finished %s with saved rows a reversal deadline: %s",
    async (kind, hasDeadline) => {
      const { world, seed } = await listRealWorld(db);
      await seed({ kind, status: "done", rows: 1, added: 1 });
      const answer = await shown(stage(world));

      if ("outcome" in answer) {
        throw new Error(answer.code);
      }

      const listed = requiredItem(answer.imports, 0);
      expect(listed.finishedAt).toBeTruthy();
      expect(listed.reversalDeadline !== null).toBe(hasDeadline);
    },
  );

  it("lists one saved fill-in as Filled in, including after its rows expire", async () => {
    const world = await realWorld(db);
    await turnOn(world);

    const s = await confirmedImport(
      world,
      fileOf(["Filled"]),
      1,
      (prepared) => {
        knownPeople(prepared);
      },
    );

    await s.start();
    await s.drain();

    await expect(s.view()).resolves.toMatchObject({
      status: { code: "done" },
      outcomes: { filledIn: 1, notFilledIn: 0 },
    });
    await expect(list(world.staffOf(world.A), world.A)).resolves.toMatchObject({
      data: {
        imports: [{ id: s.id, outcomes: { filled_in: 1, not_filled_in: 0 } }],
      },
    });

    const before = await shown(s);
    expect(before).toMatchObject({
      imports: [
        {
          id: s.id,
          rows: 1,
          outcomes: [
            { code: "added", label: "Added", count: 0 },
            { code: "not_added", label: "Not added", count: 0 },
            { code: "filled_in", label: "Filled in", count: 1 },
          ],
        },
      ],
    });

    await expect(deleteContent(s.id)).resolves.toMatchObject({
      "public.imports_migration_staged_rows": 1,
    });
    await expect(shown(s)).resolves.toEqual(before);
  });

  it("counts settled rows once while writes are pending, moved, partially saved or refused", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const s = stage(world);
    const people = matchedPeople(s);
    people.know("Moved");
    people.know("Filled");
    people.know("Part", { employer: "South" });
    people.know("Kept", { employer: "South" });

    const { file, columns } = csv([
      { first_name: "Moved", employer: "North" },
      { first_name: "Filled", employer: "North", email: "f@example.org" },
      { first_name: "Part", employer: "North", email: "p@example.org" },
      { first_name: "Kept", employer: "North" },
      { first_name: "New" },
    ]);

    const { id, revision } = await toReview(s, file, 1, columns);
    await expect(shown(s)).resolves.toMatchObject({
      imports: [{ id, status: { code: "ready_to_review" }, outcomes: [] }],
    });

    const confirmed = await s.commands.confirm(s.caller(), {
      operationId: randomUUID(),
      importId: id,
      expectedRevision: revision,
      planRevision: 1,
    });

    if (confirmed.outcome === "refused" || confirmed.job === undefined) {
      throw new Error("Confirm gave no job");
    }

    const request = confirmed.job.dispatchRequestId;

    const claimed = await world.work.rpc("claim_workflow_chunk", {
      ...claimArgs(world.A, request),
      p_chunk_size: 100,
    });

    const { fencing_token: token } = z
      .object({ fencing_token: z.number() })
      .parse(dataOf(claimed));

    await expect(
      world.work.rpc("read_import_chunk", {
        p_dispatch_request_id: request,
        p_fencing_token: token,
      }),
    ).resolves.toMatchObject({ data: { outcome: "found" } });

    const results = async () => {
      const answer = await shown(s);

      if ("outcome" in answer) {
        throw new Error(answer.code);
      }

      const row = requiredItem(answer.imports, 0);
      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        {
          summary: row.outcomes,
          finishedAt: row.finishedAt,
          reversalDeadline: row.reversalDeadline,
        },
      );

      return {
        status: row.status.code,
        outcomes: row.outcomes.map(({ code, count }) => [code, count]),
      };
    };

    await expect(results()).resolves.toEqual({
      status: "importing",
      outcomes: [
        ["added", 0],
        ["not_added", 0],
        ["kept", 1],
        ["waiting", 4],
      ],
    });

    await expect(
      world.work.rpc(
        "record_import_outcomes",
        recordArgs(request, token, [
          { row_number: 2, outcome: "kept" },
          { row_number: 3, outcome: "filled_in", reason_code: "email_taken" },
        ]),
      ),
    ).resolves.toMatchObject({ data: { outcome: "recorded" } });
    await expect(results()).resolves.toEqual({
      status: "importing",
      outcomes: [
        ["added", 0],
        ["not_added", 0],
        ["filled_in", 1],
        ["kept", 2],
        ["waiting", 2],
      ],
    });

    await expect(
      world.work.rpc(
        "record_import_outcomes",
        recordArgs(request, token, [
          {
            row_number: 4,
            outcome: "not_filled_in",
            reason_code: "email_taken",
          },
          { row_number: 6, outcome: "not_added", reason_code: "owner_refused" },
        ]),
      ),
    ).resolves.toMatchObject({ data: { outcome: "recorded" } });
    await expect(results()).resolves.toEqual({
      status: "needs_attention",
      outcomes: [
        ["added", 0],
        ["not_added", 1],
        ["filled_in", 1],
        ["not_filled_in", 1],
        ["kept", 2],
      ],
    });
  });

  it("retains unanswered and untouched counts after the staging sweep", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const s = await confirmedImport(world, peopleFile(105), 1);
    await s.start();
    const failed = failingOnce(world.work, "record_import_outcomes", "before");
    await expect(
      deliver(failed, s.job, s.box, nextEvent(s), 4),
    ).rejects.toThrow("unexpected_failure");
    s.answers.wrote = (identity) =>
      identity.endsWith("/row/2") ? { outcome: "unknown" } : undefined;
    await s.drain();

    const sweeps = sweeping(db, world);
    await sweeps.startDeleting("run_staging");
    await age(db, s.id, 31);
    const before = await shown(s);

    if ("outcome" in before) {
      throw new Error(before.code);
    }

    const row = requiredItem(before.imports, 0);
    expect(row.outcomes.map(({ code, count }) => [code, count])).toEqual([
      ["added", 99],
      ["not_added", 0],
      ["no_result", 1],
      ["not_reached", 5],
    ]);
    expect(row.reversalDeadline).toBeTruthy();

    const summary = {
      summary: row.outcomes,
      finishedAt: row.finishedAt,
      reversalDeadline: row.reversalDeadline,
    };

    await expect(s.view()).resolves.toMatchObject(summary);
    await sweeps.sweep();
    await expect(
      countOf(db, "public.imports_migration_staged_rows", "import_id = $1", [
        s.id,
      ]),
    ).resolves.toBe(0);
    await expect(shown(s)).resolves.toEqual(before);
    await expect(s.view()).resolves.toMatchObject(summary);
  });

  it("gives a finished import the same row after its content was deleted", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const s = await confirmedImport(world, peopleFile(3), 1);
    await s.start();
    await s.drain();

    const before = await shown(s);

    expect(before).toMatchObject({
      total: 1,
      imports: [
        {
          id: s.id,
          status: { code: "done" },
          rows: 3,
          outcomes: [
            { code: "added", count: 3 },
            { code: "not_added", count: 0 },
          ],
        },
      ],
    });

    await expect(deleteContent(s.id)).resolves.toMatchObject({
      "public.imports_migration_staged_rows": 3,
      "public.imports_migration_plan_revisions": 1,
    });

    await expect(shown(s)).resolves.toEqual(before);
  });

  it("lists a draft while its content is being deleted, and not once it is gone", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const s = stage(world);
    const { id, name } = await toReview(s, peopleFile(3), 1);

    await db.query(
      `update ${IMPORTS}
          set mapping_version = null, plan_revision = null, row_count = null,
              new_count = null, needs_fixing_count = null,
              revision = revision + 1
        where id = $1`,
      [id],
    );

    await deleteContent(id);

    await expect(shown(s)).resolves.toMatchObject({
      total: 1,
      imports: [{ id, name, rows: null, outcomes: [] }],
    });

    await db.query(`alter table ${IMPORTS} disable trigger user`);
    await db.query(`delete from ${IMPORTS} where id = $1`, [id]);

    await expect(shown(s)).resolves.toMatchObject({
      any: false,
      total: 0,
      imports: [],
    });
  });

  it("has a decision for every kind an import can have", async () => {
    const { rows } = await db.query(
      `select pg_get_constraintdef(oid) as definition from pg_constraint
        where conrelid = 'public.imports_migration_imports'::regclass
          and conname = 'imports_migration_imports_kind_check'`,
    );

    const [{ definition }] = z
      .tuple([z.object({ definition: z.string() })])
      .parse(rows);

    const kinds = [...definition.matchAll(/'([a-z_]+)'/g)].map(
      ([, kind]) => kind,
    );

    expect(kinds).toContain("people_import");
    expect(LISTED_KINDS).toEqual(expect.arrayContaining(kinds));
  });

  it("has a decision about attention for every status an import can have", async () => {
    const { rows } = await db.query(
      `select pg_get_constraintdef(oid) as definition from pg_constraint
        where conrelid = 'public.imports_migration_imports'::regclass
          and conname = 'imports_migration_imports_status_check'`,
    );

    const [{ definition }] = z
      .tuple([z.object({ definition: z.string() })])
      .parse(rows);

    expect(
      [...definition.matchAll(/'([a-z_]+)'/g)].map(([, status]) => status),
    ).toEqual(Object.keys(STATUS_NEEDS_ATTENTION));
  });

  it("offers the people by name, whatever their IDs are", async () => {
    const { world, seed, starter } = await listRealWorld(db);
    await seed({}, { by: "colleague" }, { by: "unnamed" });

    const byId = (["staff", "colleague", "unnamed"] as const)
      .map((by) => starter(by))
      .toSorted();

    const given = ["Cy Third", "bo Second", "Ana First"];

    for (const [index, id] of byId.entries()) {
      await db.query(
        "update public.profiles set display_name = $2 where user_id = $1",
        [id, given[index]],
      );
    }

    await expect(list(world.staffOf(world.A), world.A)).resolves.toMatchObject({
      data: { people: given.toReversed().map((name) => ({ name })) },
    });
  });

  it("refuses every caller who is no live administrator of this ministry", async () => {
    const { world, seed } = await listRealWorld(db);
    await seed({});
    const { A, B } = world;

    const refused = [
      [world.staffOf(B), A],
      [await addMember(db, A), A],
      [await addMember(db, A, { admin: true, active: false }), A],
      [await addMember(db, A, { kind: "donor" }), A],
      [world.operatorId, A],
    ] as const;

    for (const [member, tenant] of refused) {
      await expect(list(member, tenant)).resolves.toMatchObject({
        code: "42501",
      });
    }

    await expect(list(world.staffOf(A), A)).resolves.toMatchObject({
      data: { total: 1 },
    });
  });

  it("answers a colleague of another ministry and an unknown person alike", async () => {
    const { world, seed } = await listRealWorld(db);
    await seed({}, { tenant: "B" });
    const { A, B } = world;

    const [foreign, unknown] = [
      await list(world.staffOf(A), A, {
        p_started_by: world.staffOf(B).user,
      }),
      await list(world.staffOf(A), A, { p_started_by: randomUUID() }),
    ];

    expect(foreign).toEqual(unknown);
    expect(JSON.stringify(foreign)).not.toContain(B);
  });

  it("gives the file name to nobody, whatever is asked", async () => {
    const { world, seed } = await listRealWorld(db);
    await seed({ status: "done", rows: 2, added: 2 });
    const { A } = world;

    for (const word of [FILE_NAME, "Reyes"]) {
      const answer = await list(world.staffOf(A), A, {
        p_kind: word,
        p_status: word,
      });

      expect(answer).toMatchObject({ data: { any: true, total: 0 } });
      expect(JSON.stringify(answer)).not.toContain(FILE_NAME);
    }

    expect(JSON.stringify(await list(world.staffOf(A), A))).not.toContain(
      FILE_NAME,
    );
  });

  it("counts an import that waits for its first plan as being checked", async () => {
    const { world, seed } = await listRealWorld(db);
    await seed({ status: "ready_to_review" });
    const { A } = world;

    await expect(
      list(world.staffOf(A), A, { p_status: "checking_file" }),
    ).resolves.toMatchObject({
      data: { total: 1, statuses: ["checking_file"] },
    });
  });

  it.each<Arguments>([
    { p_page: 0 },
    { p_page: null },
    { p_page_size: 0 },
    { p_page_size: 101 },
    { p_page_size: null },
    { p_needs_attention: null },
  ])("refuses a page it can't read: %o", async (changes) => {
    const { world } = await listRealWorld(db);

    await expect(
      list(world.staffOf(world.A), world.A, changes),
    ).resolves.toMatchObject({
      code: "22023",
    });
  });

  it("keeps the guard and public read signed-in only", async () => {
    const { rows } = await db.query(
      `select p.oid::regprocedure::text as name, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer,
              array(select r from unnest(array['anon', 'authenticated', 'service_role']) as r
                     where has_function_privilege(r, p.oid, 'execute')) as callers
         from pg_proc as p
        where p.oid in (to_regprocedure($1), to_regprocedure($2))
        order by p.prosecdef`,
      [`public.${SIGNATURE}`, `tenant_guard.${SIGNATURE}`],
    );

    expect(rows).toMatchObject([
      { owner: "postgres", definer: false, callers: ["authenticated"] },
      { owner: "tenant_guard", definer: true, callers: ["authenticated"] },
    ]);
  });

  it("leaves the table itself closed to the caller", async () => {
    const { world, seed } = await listRealWorld(db);
    await seed({});

    await db.query("savepoint closed");
    await db.query("set local role authenticated");

    await expect(
      db.query("select id from public.imports_migration_imports"),
    ).rejects.toMatchObject({ code: "42501" });

    await db.query("rollback to savepoint closed");
    await expect(list(world.staffOf(world.A), world.A)).resolves.toHaveProperty(
      "data",
    );
  });
});

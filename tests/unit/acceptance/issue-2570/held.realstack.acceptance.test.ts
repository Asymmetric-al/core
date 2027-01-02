import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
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
  asServiceWithin,
  LEDGER,
} from "../issue-2547/database-world";
import { claimArgs, dataOf, deliver } from "../issue-2547/harness";
import {
  checkRows,
  MATCHES,
  pressConfirm,
  readImport,
  saved,
  stage,
  startCheck,
  target,
  toColumns,
  turnOn,
} from "../issue-2557/harness";
import {
  codeOf,
  committedRows,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { fileOf, knownPeople, recordIdOf } from "../issue-2561/people";
import type { KindName } from "../issue-2561/people";
import { describeHeldRows } from "./held-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const HELD = "public.imports_migration_held_rows";
const REVIEWS = "public.imports_migration_held_reviews";
const ROWS = "public.imports_migration_staged_rows";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2570: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2570 held rows on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const worlds: RealWorld[] = [];
  const counted: Record<string, number>[] = [];

  const makeWorld = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);

    return world;
  };

  beforeAll(async () => {
    await db.connect();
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
    await db.end();
  });

  describeHeldRows("the shared scenarios", makeWorld);

  const mapped = async (kinds: readonly KindName[]) => {
    const world = await makeWorld();
    await turnOn(world);
    const s = stage(world);
    const people = knownPeople(s);

    const confirmed = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(await toColumns(s, fileOf(kinds), 1)),
        columns: MATCHES,
      }),
    );

    return { world, s, people, confirmed, id: confirmed.id };
  };

  const heldImport = async () => {
    const found = await mapped(["Filled", "Fresh"]);
    found.people.hide("Filled2x");
    await checkRows(found.s, target(found.confirmed));

    return found;
  };

  const attempt = async (sql: string, values: unknown[] = []) => {
    await db.query("begin");

    try {
      await db.query(sql, values);

      return "";
    } catch (error) {
      return codeOf(error);
    } finally {
      await db.query("rollback");
    }
  };

  const move = (id: string, revision: number, state: string) =>
    [
      `update ${HELD} set state = '${state}' where import_id = $1 and plan_revision = $2`,
      [id, revision],
    ] as const;

  it("lets nobody but the server's own functions near the record", async () => {
    const { rows } = await db.query(
      `select r.rolname as holder, string_agg(p.name, ', ' order by p.name) as held
         from pg_roles r
        cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) as p (name)
        where r.rolname in ('anon', 'authenticated', 'service_role', 'tenant_guard')
          and has_table_privilege(r.rolname, $1, p.name)
        group by 1`,
      [HELD],
    );

    expect(rows).toEqual([
      { holder: "tenant_guard", held: "DELETE, INSERT, SELECT" },
    ]);

    const { rows: writable } = await db.query(
      `select r.rolname as holder, string_agg(a.attname, ', ' order by a.attname) as columns
         from pg_roles r cross join pg_attribute a
        where r.rolname in ('anon', 'authenticated', 'service_role', 'tenant_guard')
          and a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped
          and has_column_privilege(r.rolname, a.attrelid, a.attnum, 'UPDATE')
        group by 1`,
      [HELD],
    );

    expect(writable).toEqual([
      {
        holder: "tenant_guard",
        columns:
          "review_changes, review_code, review_email_match, review_handed_out, review_household_rows, review_request_id, state",
      },
    ]);

    const { rows: naming } = await db.query(
      `select p.oid::regprocedure::text as name,
              has_function_privilege('anon', p.oid, 'execute')
                or has_function_privilege('authenticated', p.oid, 'execute') as people
         from pg_proc p where p.prosrc ~ 'imports_migration_held_rows' order by 1`,
    );

    expect(naming).toEqual(
      [
        "private.guard_imports_migration_import()",
        "tenant_guard.bring_in_held_import_row(uuid,uuid,uuid,uuid,uuid,integer,jsonb,boolean)",
        "tenant_guard.delete_sweep_piece(uuid,text,uuid,integer)",
        "tenant_guard.expire_held_import_rows(uuid,uuid,integer)",
        "tenant_guard.hold_held_review(uuid,uuid,bigint,boolean,boolean)",
        "tenant_guard.import_still_writes(imports_migration_imports)",
        "tenant_guard.import_with_open_review(uuid)",
        "tenant_guard.leave_out_held_import_row(uuid,uuid,uuid,uuid,uuid,integer,integer,uuid)",
        "tenant_guard.list_sweep_artifacts(uuid,text,uuid,integer,uuid)",
        "tenant_guard.read_held_import_rows(uuid,uuid,uuid,uuid,integer,integer,integer,integer)",
        "tenant_guard.read_held_review_status(uuid,uuid,uuid,uuid,integer)",
        "tenant_guard.read_held_review(uuid,uuid,bigint,boolean)",
        "tenant_guard.read_import_review_records(uuid,uuid,uuid,uuid,integer,text,text)",
        "tenant_guard.read_import_review_rows(uuid,uuid,uuid,uuid,integer,text,text,text,text,text,integer,integer)",
        "tenant_guard.record_import_plan_rows(uuid,uuid,bigint,jsonb)",
        "tenant_guard.release_held_review(imports_migration_imports,uuid,text,integer)",
        "tenant_guard.settle_held_review(uuid,uuid,bigint,jsonb,text)",
        "tenant_guard.store_held_review(imports_migration_imports,imports_migration_held_rows,jsonb)",
        "tenant_guard.sweep_artifact_size(uuid,text,uuid)",
        "tenant_guard.sweep_sources()",
      ].map((name) => ({ name, people: false })),
    );

    const { rows: guard } = await db.query(
      `select r.rolname from pg_roles r
        where r.rolname in ('anon', 'authenticated', 'service_role', 'tenant_guard')
          and has_function_privilege(r.rolname, 'private.guard_imports_migration_held_row()', 'execute')`,
    );

    expect(guard).toEqual([]);
  });

  it("names no record on the staged row", async () => {
    const { id } = await heldImport();

    const { rows } = await db.query(
      `select to_jsonb(s) as stored from ${ROWS} s where import_id = $1 and row_number = 2`,
      [id],
    );

    const { stored } = z
      .object({ stored: z.record(z.string(), z.json()) })
      .parse(rows[0]);

    expect(stored).toMatchObject({
      planned: "held",
      reason_code: null,
      record_id: null,
      record_revision: null,
      matched_by: null,
      match_planned: null,
      changes: null,
      decision: null,
      refused_choice: null,
      refused_fields: null,
    });
    expect(JSON.stringify(stored)).not.toContain(recordIdOf("Filled2x"));
  });

  it("starts held and in no other state", async () => {
    const { id } = await heldImport();

    const copy = (state: string) =>
      `insert into ${HELD}
       select (jsonb_populate_record(h, jsonb_build_object('row_number', 3, 'state', '${state}'))).*
         from ${HELD} h where h.import_id = $1`;

    await expect(attempt(copy("held"), [id])).resolves.toBe("");
    await expect(attempt(copy("reviewed"), [id])).resolves.toBe("23514");
    await expect(attempt(copy("expired"), [id])).resolves.toBe("23514");
  });

  it("changes nothing but its state, and is never emptied", async () => {
    const { s, id } = await heldImport();
    await expect(confirmed(s, id, 1)).resolves.toBe("recorded");

    for (const change of [
      `record_id = '${randomUUID()}'`,
      "record_revision = 'r9'",
      `prepared_by = '${randomUUID()}'`,
      "row_number = 3",
      "held_at = held_at - interval '1 day'",
    ]) {
      await expect(
        attempt(`update ${HELD} set ${change} where import_id = $1`, [id]),
        change,
      ).resolves.toBe("23514");
    }

    await expect(attempt(`truncate ${HELD}`)).resolves.not.toBe("");
  });

  const confirmed = async (
    s: Awaited<ReturnType<typeof mapped>>["s"],
    importId: string,
    planRevision: number,
  ) => {
    const answer = await pressConfirm(s, importId, { planRevision });

    return answer.outcome === "refused" ? answer.code : "recorded";
  };

  it("moves only forward, and only for the plan that was confirmed", async () => {
    const { s, id } = await heldImport();
    await checkRows(s, target(await readImport(s, id)));

    const { rows } = await db.query(
      `select plan_revision, state from ${HELD} where import_id = $1 order by 1`,
      [id],
    );

    expect(rows).toEqual([
      { plan_revision: 1, state: "held" },
      { plan_revision: 2, state: "held" },
    ]);

    await db.query(
      `insert into ${REVIEWS}
         (tenant_id, environment, import_id, plan_revision, row_number, operation_id,
          import_revision, decision, outcome, actor_id, retention_class)
       select tenant_id, environment, import_id, plan_revision, row_number, gen_random_uuid(),
              1, 'leave_out', 'left_out', prepared_by, 'run_evidence'
         from ${HELD} where import_id = $1`,
      [id],
    );

    for (const revision of [1, 2]) {
      await expect(
        attempt(...withList(move(id, revision, "reviewed"))),
      ).resolves.toBe("23514");
    }

    await expect(confirmed(s, id, 2)).resolves.toBe("recorded");

    for (const state of ["reviewed", "expired"]) {
      await expect(attempt(...withList(move(id, 1, state)))).resolves.toBe(
        "23514",
      );
      await expect(attempt(...withList(move(id, 2, state)))).resolves.toBe("");
    }

    for (const [first, then] of [
      ["reviewed", "held"],
      ["reviewed", "expired"],
      ["expired", "held"],
    ] as const) {
      await db.query("begin");
      await db.query(...withList(move(id, 2, first)));
      await expect(
        db.query(...withList(move(id, 2, then))),
        `${first} to ${then}`,
      ).rejects.toThrow(/./);
      await db.query("rollback");
    }
  });

  it("shows another ministry's guard nothing", async () => {
    const { world, id } = await heldImport();

    const seenFrom = async (tenant: string) => {
      await db.query("begin");

      try {
        await db.query("set local role tenant_guard");
        await db.query("select tenant_guard.enter($1)", [tenant]);

        const { rows } = await db.query(
          `select count(*)::int as n from ${HELD} where import_id = $1`,
          [id],
        );

        return z.object({ n: z.number() }).parse(rows[0]).n;
      } finally {
        await db.query("rollback");
      }
    };

    await expect(seenFrom(world.A)).resolves.toBe(1);
    await expect(seenFrom(world.B)).resolves.toBe(0);
  });

  const claimedPart = async ({
    world,
    s,
    confirmed: record,
    id,
  }: Awaited<ReturnType<typeof mapped>>): Promise<JsonObject> => {
    await startCheck(s, target(record));
    const event = s.planBox.events.shift();

    if (event === undefined) {
      throw new Error("No event was sent");
    }

    await deliver(world.work, s.planJob, s.planBox, event);

    const { rows } = await db.query(
      `select id from ${LEDGER} where subject_id = $1 and context ->> 'chunk' = '2'`,
      [id],
    );

    const request = z.object({ id: z.string() }).parse(rows[0]).id;

    const { fencing_token: token } = z
      .object({ fencing_token: z.number() })
      .parse(
        dataOf(
          await world.work.rpc("claim_workflow_chunk", {
            ...claimArgs(world.A, request),
            p_chunk_size: 100,
          }),
        ),
      );

    return { p_dispatch_request_id: request, p_fencing_token: token };
  };

  it("says of a part which file and columns its plan was made from, whatever the import says by now", async () => {
    const found = await mapped(["Filled"]);
    const { file } = await readImport(found.s, found.id);
    const held = await claimedPart(found);

    await db.query("begin");

    try {
      await db.query(
        "alter table public.imports_migration_imports disable trigger user",
      );
      await db.query(
        "update public.imports_migration_imports set file_id = gen_random_uuid(), mapping_version = 1 where id = $1",
        [found.id],
      );

      await expect(
        asServiceWithin(db, "read_import_plan_chunk", held),
      ).resolves.toMatchObject({
        data: {
          source: {
            file_id: file?.id,
            mapping_version: 2,
            catalog_revision: "catalog-1",
            policy_revision: "policy-1",
          },
          rows: [{ row: 2 }],
        },
      });
    } finally {
      await db.query("rollback");
    }
  });

  it("stores no held row without its record, and no record for another row", async () => {
    const found = await mapped(["Filled"]);
    const { world, id } = found;
    const held = await claimedPart(found);

    const store = async (given: JsonObject) =>
      await asService(db, "record_import_plan_rows", {
        ...held,
        p_rows: [{ row_number: 2, ...given }],
      });

    const names = {
      held_record_id: recordIdOf("Filled2x"),
      held_record_revision: "r1",
    };

    for (const given of [
      { planned: "held" },
      { planned: "held", held_record_id: names.held_record_id },
      {
        planned: "held",
        held_record_revision: names.held_record_revision,
      },
      { planned: "new", ...names },
      { planned: "left_out", held_record_id: names.held_record_id },
      { ...names },
    ]) {
      await expect(store(given), JSON.stringify(given)).resolves.toMatchObject({
        code: "22023",
      });
    }

    await expect(world.heldRows(id)).resolves.toEqual([]);
    await expect(store({ planned: "held", ...names })).resolves.toMatchObject({
      data: { outcome: "recorded" },
    });
    await expect(world.heldRows(id)).resolves.toMatchObject([
      { row_number: 2, record_id: names.held_record_id, state: "held" },
    ]);
  });
});

const withList = ([sql, values]: readonly [string, readonly unknown[]]): [
  string,
  unknown[],
] => [sql, [...values]];

describe.skipIf(!ADMIN_URL)("#2570 taking the held rows back", () => {
  const database = `acc2570_${randomUUID().replaceAll("-", "")}`;
  let admin: pg.Client;
  let own: pg.Client;

  beforeAll(async () => {
    const url = new URL(ADMIN_URL);
    url.pathname = `/${database}`;
    admin = new pg.Client({ connectionString: ADMIN_URL });
    own = new pg.Client({ connectionString: url.toString() });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${database} TEMPLATE template0`);
    await own.connect();
  });

  beforeEach(async () => {
    await own.query(`begin;
      create table public.imports_migration_imports (
        checking_revision integer, checking_stopped text
      );
      create table public.imports_migration_held_rows (row_number integer);`);
  });

  afterEach(async () => {
    await own.query("rollback");
  });

  afterAll(async () => {
    await own.end();
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.end();
  });

  const body = () => {
    const rollback = readFileSync(
      "supabase/migrations/rollback_20270357363180_al2570_held_rows.sql",
      "utf-8",
    );

    return rollback.slice(
      rollback.indexOf("LOCK TABLE"),
      rollback.indexOf("GRANT CREATE"),
    );
  };

  const refusal = async () => {
    try {
      await own.query(body());

      return null;
    } catch (error) {
      return error instanceof Error ? error.message : "";
    }
  };

  it("may happen before the first check and between two", async () => {
    await expect(refusal()).resolves.toBeNull();

    await own.query(`insert into public.imports_migration_imports
      values (null, null), (3, 'temporarily_unavailable')`);

    await expect(refusal()).resolves.toBeNull();
  });

  it("is refused while rows are being checked", async () => {
    await own.query(
      "insert into public.imports_migration_imports values (3, null)",
    );

    await expect(refusal()).resolves.toContain("being checked");
  });

  it("is refused over a held row", async () => {
    await own.query(
      "insert into public.imports_migration_held_rows values (2)",
    );

    await expect(refusal()).resolves.toContain("held for review");
  });
});

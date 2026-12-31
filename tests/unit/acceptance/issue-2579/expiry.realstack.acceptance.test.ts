import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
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
import { z } from "zod";

import { momentIn } from "../../../../packages/api/src/admin/imports-migration/import-list-words";
import { reversalMoment } from "../../../../packages/api/src/admin/imports-migration/import-words";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { asService, asServiceWithin } from "../issue-2547/database-world";
import { stage, turnOn } from "../issue-2557/harness";
import {
  callAs,
  codeOf,
  committedRows,
  inOrder,
  realWorld,
  removeWorld,
  withoutTriggers,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { storageDouble } from "../issue-2555/storage-double";
import { holding, holdOf } from "../issue-2555/hold-world";
import {
  answersOf,
  countOf,
  logOf,
  STAGING,
  sweeping,
  T,
} from "../issue-2555/sweep-world";
import { stepsAfter } from "../issue-2674/harness";
import {
  describeHeldExpiry,
  expire,
  finishedWithHeld,
  listedOf,
  requestOf,
  resumeRemaining,
  REVIEW_TIME,
  statesOf,
  stoppedWithHeld,
  viewOf,
} from "./expiry-scenarios";
import { giveLevel, LEAVE_OUT, leaveOutRow, leavingOut } from "./held-review";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const BEFORE_BRING_IN = "20270357366756_al2575_clear_values.sql";
const MIGRATION = "20270357366751_al2579_held_expiry.sql";
const IMPORTS = T("imports");
const HELD = T("held_rows");
const EXPIRE = "expire_held_import_rows";
const HOUR = 3_600_000;

const asking = (
  world: RealWorld,
  request: string | undefined,
  limit: number | null,
) => ({
  p_expected_tenant_id: world.A,
  p_dispatch_request_id: request ?? null,
  p_limit: limit,
});

const batch = (file: string) =>
  readFileSync(`supabase/migrations/${file}`, "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2579: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2579 held rows on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const first = new pg.Client({ connectionString: ADMIN_URL });
  const second = new pg.Client({ connectionString: ADMIN_URL });
  const worlds: RealWorld[] = [];
  const counted: Record<string, number>[] = [];

  const makeWorld = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);

    return world;
  };

  beforeAll(async () => {
    await Promise.all([db.connect(), first.connect(), second.connect()]);
  });

  beforeEach(async () => {
    counted.push(await committedRows(db));
  });

  afterEach(async () => {
    await Promise.all(
      [db, first, second].map(async (client) => await client.query("rollback")),
    );

    for (const world of worlds.splice(0)) {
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

  describeHeldExpiry("the shared scenarios", makeWorld);

  const committedImport = async () => {
    const world = await makeWorld();
    await turnOn(world);
    const s = await finishedWithHeld(world);
    await world.finishAt(s.id, new Date(Date.now() - REVIEW_TIME));

    return { world, s };
  };

  const requestsOf = async (world: RealWorld) => {
    const requests = await world.work.requests();

    return requests.flatMap(({ id, tenant_id: owner }) =>
      owner === world.A ? [id] : [],
    );
  };

  describe("two connections", () => {
    it("count each row once when both move the rows at the same moment", async () => {
      const { world, s } = await committedImport();

      const [one, other] = await requestsOf(world);

      const answers = await inOrder(
        { first, second, watcher: db },
        async (client) =>
          await asServiceWithin(client, EXPIRE, asking(world, one, 1000)),
        async (client) =>
          await asServiceWithin(client, EXPIRE, asking(world, other, 1000)),
      );

      expect(answers).toEqual([
        {
          data: {
            outcome: "expired",
            tenant_id: world.A,
            import_id: s.id,
            rows: 2,
          },
        },
        { data: { outcome: "nothing_due", tenant_id: world.A } },
      ]);
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        notReviewedInTime: 2,
      });
    });

    it("keep the review that held the import first", async () => {
      const { world, s } = await committedImport();
      const request = await requestOf(world);
      await world.finishAt(s.id, new Date(Date.now() + 3000 - REVIEW_TIME));

      const answers = await inOrder(
        { first, second, watcher: db },
        async (client) => {
          const answer = await asServiceWithin(
            client,
            LEAVE_OUT,
            leavingOut(s.id, world.assignmentOf(world.A)),
          );

          await client.query("select pg_sleep(3.1)");

          return answer;
        },
        async (client) =>
          await asServiceWithin(client, EXPIRE, asking(world, request, 1000)),
      );

      expect(answers).toMatchObject([
        { data: { outcome: "recorded" } },
        { data: { outcome: "expired", import_id: s.id, rows: 1 } },
      ]);
      await expect(statesOf(world, s.id)).resolves.toEqual([
        [1, 3, "reviewed"],
        [1, 5, "expired"],
      ]);

      const { rows } = await db.query(
        `select held_count, expired_count, reviewed_count, review_left_out_count from ${IMPORTS} where id = $1`,
        [s.id],
      );

      expect(rows).toEqual([
        {
          held_count: 2,
          expired_count: 1,
          reviewed_count: 1,
          review_left_out_count: 1,
        },
      ]);
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        notReviewedInTime: 1,
      });
    });

    it("start again from nothing after the first try was cut off", async () => {
      const { world, s } = await committedImport();
      const before = await world.recorded();
      const request = await requestOf(world);
      await first.query("begin");
      await asServiceWithin(first, EXPIRE, asking(world, request, 1));
      await first.query("rollback");

      await expect(world.recorded()).resolves.toEqual(before);
      await expect(expire(world)).resolves.toEqual({
        expired: 2,
        finished: true,
      });
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        notReviewedInTime: 2,
      });
    });
  });

  it("works for the ministry of the request alone, and for a request of the imports", async () => {
    const { world, s } = await committedImport();

    const askWith = async (area: string) => {
      const { rows } = await db.query(
        `insert into public.workflow_dispatch_requests
           (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key)
         values ($1, $2, 'acc2579', 'acc2579', 'acc2579', $2) returning id`,
        [world.B, area],
      );

      const { id } = z.object({ id: z.string() }).parse(rows[0]);

      return await asService(db, EXPIRE, {
        ...asking(world, id, 10),
        p_expected_tenant_id: world.B,
      });
    };

    await expect(askWith("imports-migration")).resolves.toEqual({
      data: { outcome: "nothing_due", tenant_id: world.B },
    });
    await expect(askWith("money")).resolves.toMatchObject({ code: "42501" });
    await expect(statesOf(world, s.id)).resolves.toEqual([
      [1, 3, "held"],
      [1, 5, "held"],
    ]);
  });

  it("moves nothing until the moment of the database clock comes", async () => {
    const { world, s } = await committedImport();
    const request = await requestOf(world);

    await db.query("begin");
    await db.query(`alter table ${IMPORTS} disable trigger user`);
    await db.query(
      `update ${IMPORTS} set finished_at = clock_timestamp() - interval '720 hours' + interval '2 seconds' where id = $1`,
      [s.id],
    );
    await db.query(
      `alter table ${IMPORTS} enable always trigger imports_migration_imports_guard`,
    );

    const ask = async () =>
      await asServiceWithin(db, EXPIRE, asking(world, request, 1000));

    await expect(ask()).resolves.toMatchObject({
      data: { outcome: "nothing_due" },
    });
    await db.query("select pg_sleep(2.1)");
    await expect(ask()).resolves.toMatchObject({
      data: { outcome: "expired", rows: 2 },
    });
    await db.query("rollback");
  });
});

describe.skipIf(!ADMIN_URL)("#2579 the review deadline", () => {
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

  const setup = async () => {
    const world = await realWorld(db);
    await turnOn(world);
    await turnOn(world, world.B);
    const double = storageDouble();
    const sweeps = sweeping(db, world, double.storage);

    return {
      world,
      sweeps,
      holds: holding(db, world, sweeps, double.storage),
      s: await finishedWithHeld(world),
    };
  };

  const endsIn = async (
    world: RealWorld,
    importId: string,
    milliseconds: number,
  ) => {
    await world.finishAt(
      importId,
      new Date(Date.now() + milliseconds - REVIEW_TIME),
    );
  };

  const uploadOf = async (importId: string) => {
    const { rows } = await db.query(
      `select file_id from ${IMPORTS} where id = $1`,
      [importId],
    );

    return z.object({ file_id: z.string() }).parse(rows[0]).file_id;
  };

  const storedOf = async (importId: string) => {
    const left: Record<string, number> = {};

    for (const table of [...STAGING, "uploads"]) {
      left[table] = await countOf(db, T(table), "import_id = $1", [importId]);
    }

    return left;
  };

  const refusal = async (sql: string, values: unknown[] = []) => {
    await db.query("savepoint attempt");

    try {
      await db.query(sql, values);

      return "";
    } catch (error) {
      return codeOf(error);
    } finally {
      await db.query("rollback to savepoint attempt");
    }
  };

  it("leaves rows out while deletion is report-only and paused, and deletes nothing", async () => {
    const { world, sweeps, s } = await setup();
    const file = await uploadOf(s.id);
    const stored = await storedOf(s.id);
    expect((await sweeps.settings()).get("import_file")).toMatchObject({
      state: "report_only",
    });

    await endsIn(world, s.id, HOUR);
    await sweeps.sweep();
    await sweeps.nextDay();
    await expect(expire(world)).resolves.toEqual({
      expired: 0,
      finished: true,
    });

    await endsIn(world, s.id, -1000);
    await sweeps.set("sweep", "paused");
    await sweeps.sweep();
    await sweeps.nextDay();
    await expect(expire(world)).resolves.toEqual({
      expired: 2,
      finished: true,
    });
    await expect(answersOf(db, s.id)).resolves.not.toContain("would_delete");

    await sweeps.set("sweep", "running");
    await sweeps.sweep();

    await expect(answersOf(db, file)).resolves.toContain("would_delete");
    await expect(answersOf(db, s.id)).resolves.toContain("would_delete");
    await expect(storedOf(s.id)).resolves.toEqual(stored);
    await expect(logOf(db, file)).resolves.toEqual([]);
    await expect(logOf(db, s.id)).resolves.toEqual([]);
    await expect(viewOf(s, s.id)).resolves.toMatchObject({
      status: { code: "needs_attention" },
      reviewDeadline: null,
      notReviewedInTime: 2,
    });
  });

  it("keeps its date and its effect under a Legal hold", async () => {
    const { world, holds, s } = await setup();
    await endsIn(world, s.id, HOUR);
    const { reviewDeadline } = await viewOf(s, s.id);
    holdOf(await holds.place());

    await expect(viewOf(s, s.id)).resolves.toMatchObject({ reviewDeadline });

    await endsIn(world, s.id, -1000);
    const stored = await storedOf(s.id);
    await expect(expire(world)).resolves.toEqual({
      expired: 2,
      finished: true,
    });
    await expect(storedOf(s.id)).resolves.toEqual(stored);
  });

  it("repeats a decision while its row is stored, and keeps only its trace after the rows are deleted", async () => {
    const { world, sweeps, s } = await setup();
    giveLevel(s);
    const operationId = randomUUID();
    const changes = { operationId };
    await expect(leaveOutRow(s, s.id, 3, { changes })).resolves.toMatchObject({
      outcome: "recorded",
    });

    await endsIn(world, s.id, -1000);
    await expect(expire(world)).resolves.toMatchObject({ expired: 1 });
    await sweeps.startDeleting("run_staging");

    const askAgain = async () => [
      await leaveOutRow(s, s.id, 3, { changes }),
      await leaveOutRow(s, s.id, 3),
    ];

    await expect(askAgain()).resolves.toMatchObject([
      { outcome: "existing" },
      { outcome: "existing" },
    ]);

    const kept = async () => {
      const { history, summary, leftOutInReview, notReviewedInTime } =
        await viewOf(s, s.id);

      return {
        history,
        summary,
        leftOutInReview,
        notReviewedInTime,
        reviews: await world.heldReviews(s.id),
      };
    };

    const before = await kept();
    expect(before).toMatchObject({
      leftOutInReview: 1,
      notReviewedInTime: 1,
      reviews: [{ row_number: 3, operation_id: operationId }],
    });
    expect(before.history.map(({ did }) => did)).toContain(
      "Left out held rows",
    );

    await sweeps.sweep();
    await expect(storedOf(s.id)).resolves.toMatchObject({
      held_rows: 0,
      staged_rows: 0,
    });

    const notFound = { outcome: "refused", code: "held_row_not_found" };
    await expect(askAgain()).resolves.toEqual([notFound, notFound]);
    await expect(kept()).resolves.toEqual(before);
  });

  const datesAt = async (tenant: string, importId: string, file: string) => {
    await db.query("select tenant_guard.enter($1)", [tenant]);

    const { rows } = await db.query(
      `select tenant_guard.import_review_ends_at(i) as review,
              (select u.due_at from tenant_guard.list_sweep_artifacts(i.tenant_id, 'uploads', null, 1, $2) u) as file,
              (select u.due_at from tenant_guard.list_sweep_artifacts(i.tenant_id, 'imports', null, 1, i.id) u) as staging,
              private.imports_deletion_date('import_file', jsonb_build_object('committed_at', coalesce(i.first_finished_at, i.finished_at))) as rule
         from ${IMPORTS} i where i.id = $1`,
      [importId, file],
    );

    return z
      .object({
        review: z.date(),
        file: z.date(),
        staging: z.date(),
        rule: z.date(),
      })
      .parse(rows[0]);
  };

  it.each([
    [
      "America/New_York",
      "2026-02-15T15:00:00.000Z",
      "2026-03-17T15:00:00.000Z",
      "17 Mar 2026, 11:00 Eastern Daylight Time",
      "17 March 2026, 11:00 AM Eastern Time",
    ],
    [
      "Europe/Berlin",
      "2026-10-10T08:30:00.000Z",
      "2026-11-09T08:30:00.000Z",
      "9 Nov 2026, 09:30 Central European Standard Time",
      "9 November 2026, 9:30 AM Central European Time",
    ],
  ])(
    "is the one stored date of the file, across the clock change in %s",
    async (zone, finished, ends, shown, reversal) => {
      const { world, s } = await setup();
      await db.query(
        "update public.tenants set default_timezone = $2 where id = $1",
        [world.A, zone],
      );
      await db.query("select set_config('TimeZone', $1, true)", [zone]);
      await world.finishAt(s.id, new Date(finished));

      const dates = await datesAt(world.A, s.id, await uploadOf(s.id));

      for (const date of Object.values(dates)) {
        expect(date.toISOString()).toBe(ends);
      }

      expect(momentIn(ends, zone)).toBe(shown);
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        reviewDeadline: shown,
        reversalDeadline: reversal,
      });
    },
  );

  it("keeps the file and staging clocks and can expire a held row during a resumed batch", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const s = await stoppedWithHeld(world);
    const file = await uploadOf(s.id);
    const finish = new Date("2026-02-15T15:00:00.000Z");
    await world.finishAt(s.id, finish);
    const before = await datesAt(world.A, s.id, file);
    expect(before.file.toISOString()).toBe("2026-03-17T15:00:00.000Z");
    await resumeRemaining(s);
    await expect(datesAt(world.A, s.id, file)).resolves.toEqual(before);

    await expect(
      refusal(`update ${IMPORTS} set first_finished_at = now() where id = $1`, [
        s.id,
      ]),
    ).resolves.toBe("23514");

    await expect(expire(world)).resolves.toMatchObject({ expired: 1 });
    await s.drain();
    await expect(datesAt(world.A, s.id, file)).resolves.toEqual(before);
    await expect(expire(world)).resolves.toMatchObject({ expired: 0 });
    await expect(viewOf(s, s.id)).resolves.toMatchObject({
      status: { code: "needs_attention" },
      reviewDeadline: null,
      notReviewedInTime: 1,
      reversalDeadline: reversalMoment(
        before.file.toISOString(),
        "Asia/Bangkok",
      ),
    });
  });

  it("ends at the exact moment, and not a microsecond earlier", async () => {
    const { world, s } = await setup();
    await world.finishAt(s.id, new Date("2026-02-15T15:00:00.000Z"));

    const { rows } = await db.query(
      `select tenant_guard.import_review_ended(i, tenant_guard.import_review_ends_at(i) - interval '1 microsecond') as before,
              tenant_guard.import_review_ended(i, tenant_guard.import_review_ends_at(i)) as at,
              tenant_guard.import_review_ended(i, tenant_guard.import_review_ends_at(i) + interval '1 microsecond') as after
         from ${IMPORTS} i where i.id = $1`,
      [s.id],
    );

    expect(rows).toEqual([{ before: false, at: true, after: true }]);
  });

  it("keeps the same totals and the reason after the rows were deleted", async () => {
    const { world, s } = await setup();
    await endsIn(world, s.id, -1000);
    await expire(world);
    const { summary } = await viewOf(s, s.id);
    const listed = await listedOf(s, s.id);

    for (const table of STAGING) {
      await db.query(`alter table ${T(table)} disable trigger user`);
      await db.query(`delete from ${T(table)} where import_id = $1`, [s.id]);
    }

    await expect(viewOf(s, s.id)).resolves.toMatchObject({
      status: { code: "needs_attention" },
      summary,
      notReviewedInTime: 2,
    });
    await expect(listedOf(s, s.id)).resolves.toEqual(listed);
    await expect(expire(world)).resolves.toEqual({
      expired: 0,
      finished: true,
    });
  });

  describe("the stored count", () => {
    const count = (id: string, value: string) =>
      [
        `update ${IMPORTS} set expired_count = ${value} where id = $1`,
        [id],
      ] as const;

    it("is only ever the number of rows that were left out", async () => {
      const { world, s } = await setup();

      const change = async (value: string) => {
        const [sql, values] = count(s.id, value);

        return await refusal(sql, [...values]);
      };

      await endsIn(world, s.id, HOUR);
      await expect(change("2")).resolves.toBe("23514");

      await endsIn(world, s.id, -1000);
      await expect(change("1")).resolves.toBe("23514");
      await expect(change("3")).resolves.toBe("23514");

      await expire(world);
      await expect(change("1")).resolves.toBe("23514");
      await expect(change("0")).resolves.toBe("23514");
      await expect(change("3")).resolves.toBe("23514");
      await expect(change("2")).resolves.toBe("");
    });

    it("stays 0 before the import finished", async () => {
      const world = await realWorld(db);
      await turnOn(world);
      const s = stage(world);

      const { id } = await s.commands
        .start(s.caller(), {
          operationId: "7d2a3f8e-1c55-4b0a-9e53-0c7be8a0b001",
          kind: "people_import",
        })
        .then((answer) => {
          if (answer.outcome === "refused") {
            throw new Error(answer.code);
          }

          return answer.import;
        });

      const [sql, values] = count(id, "1");
      await expect(refusal(sql, [...values])).resolves.toBe("23514");
    });
  });

  describe("who may move the rows", () => {
    it("is the server alone, with a bounded number of rows", async () => {
      const { world, s } = await setup();
      await endsIn(world, s.id, -1000);
      const request = await requestOf(world);

      await expect(
        callAs(
          db,
          world.staffOf(world.A),
          EXPIRE,
          asking(world, request, 10),
          "public",
        ),
      ).resolves.toMatchObject({ code: "42501" });

      for (const limit of [0, 1001, null]) {
        await expect(
          world.work.rpc(EXPIRE, asking(world, request, limit)),
        ).resolves.toMatchObject({ code: "22023" });
      }

      await expect(statesOf(world, s.id)).resolves.toEqual([
        [1, 3, "held"],
        [1, 5, "held"],
      ]);
    });

    it("lets the guard change only the state and review work on a held row", async () => {
      const { rows } = await db.query(
        `select a.attname as name from pg_attribute a
          where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped
            and has_column_privilege('tenant_guard', a.attrelid, a.attnum, 'UPDATE') order by a.attnum`,
        [HELD],
      );

      expect(rows).toEqual([
        { name: "state" },
        { name: "review_request_id" },
        { name: "review_email_match" },
        { name: "review_changes" },
        { name: "review_household_rows" },
        { name: "review_handed_out" },
        { name: "review_code" },
      ]);
    });
  });
});

describe.skipIf(!ADMIN_URL)("#2579 taking the step back", () => {
  const database = `acc2579_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(ADMIN_URL || "postgresql://localhost");
  url.pathname = `/${database}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  const own = new pg.Client({ connectionString: url.toString() });

  beforeAll(async () => {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${database} TEMPLATE template0`);
    execFileSync(process.execPath, ["scripts/verify/supabase-migrations.mjs"], {
      env: { ...process.env, DATABASE_URL: url.toString() },
      maxBuffer: 256 * 1024 * 1024,
      stdio: "pipe",
    });
    await own.connect();
  }, 600_000);

  beforeEach(async () => {
    await own.query("begin");
  });

  afterEach(async () => {
    await own.query("rollback");
  });

  afterAll(async () => {
    try {
      await own.end();
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  const definitions = async () => {
    await own.query("set local search_path = ''");

    const { rows } = await own.query(
      `select p.oid::regprocedure::text as name, pg_get_functiondef(p.oid) as definition,
              pg_get_userbyid(p.proowner) as owner,
              (select array_agg(a::text order by a::text) from unnest(p.proacl) a) as grants
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'private', 'tenant_guard') and p.prokind = 'f'
          and p.proname ~ '(import|held)' order by 1`,
    );

    const { rows: tables } = await own.query(
      `select c.relname as name, c.relacl::text as grants,
              (select array_agg(a.attname || coalesce(a.attacl::text, '') order by a.attnum)
                 from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as columns
         from pg_class c where c.oid = any ($1::regclass[]) order by 1`,
      [[HELD, IMPORTS]],
    );

    const { rows: policies } = await own.query(
      "select record_type, field_key, surface, visible from public.field_policies where record_type = 'imports_migration_imports' order by 2, 3",
    );

    return { rows, tables, policies };
  };

  it("removes what this step added, and the step gives it all back", async () => {
    const { back, forward } = stepsAfter(MIGRATION);
    const before = await definitions();
    await own.query(back);
    await own.query(batch(`rollback_${MIGRATION}`));

    const without = await definitions();

    expect(JSON.stringify(without)).not.toMatch(
      /first_finished_at|expired_count|import_review_end|expire_held_import_rows/,
    );

    await own.query(batch(MIGRATION));
    await own.query(forward);
    await expect(definitions()).resolves.toEqual(before);
  });

  it("keeps the original finish after a resume even before expiry runs", async () => {
    await own.query(stepsAfter(BEFORE_BRING_IN).back);
    const world = await realWorld(own);
    await turnOn(world);
    const s = await stoppedWithHeld(world);
    await resumeRemaining(s);

    await own.query(stepsAfter(MIGRATION, BEFORE_BRING_IN).back);
    await expect(own.query(batch(`rollback_${MIGRATION}`))).rejects.toThrow(
      "a resumed import still needs its original deadlines",
    );
  });

  it("is refused once a row was left out", async () => {
    await own.query(stepsAfter(BEFORE_BRING_IN).back);
    const world = await realWorld(own);
    await turnOn(world);
    const s = await finishedWithHeld(world);
    await withoutTriggers(own, [IMPORTS], async () => {
      await own.query(`update ${IMPORTS} set finished_at = $2 where id = $1`, [
        s.id,
        new Date(Date.now() - REVIEW_TIME - 1000),
      ]);
    });
    await expect(expire(world)).resolves.toEqual({
      expired: 2,
      finished: true,
    });

    await own.query(stepsAfter(MIGRATION, BEFORE_BRING_IN).back);
    await expect(own.query(batch(`rollback_${MIGRATION}`))).rejects.toThrow(
      expect.objectContaining({ code: "55000" }),
    );
  });
});

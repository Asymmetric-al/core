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

import { keysOfLevel } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import type { ReviewPerson } from "../../../../packages/api/src/identity/tenant-guard";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { giveImportRights } from "../issue-2543/import-rights";
import {
  asService,
  asServiceWithin,
  failureSchema,
} from "../issue-2547/database-world";
import { dataOf } from "../issue-2547/harness";
import { T } from "../issue-2555/sweep-world";
import { turnOn } from "../issue-2557/harness";
import {
  addMember,
  assignmentOf,
  callAs,
  committedRows,
  inOrder,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { RealWorld, Step } from "../issue-2557/real-world";
import { recordIdOf } from "../issue-2561/people";
import { migrationBody, stepsAfter } from "../issue-2674/harness";
import {
  finishedWithHeld,
  requestOf,
  REVIEW_TIME,
  statesOf,
} from "./expiry-scenarios";
import { LEAVE_OUT, leavingOut } from "./held-review";
import { describeHeldReview } from "./review-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const BEFORE_NEWEST_FIRST = [
  "20270357366752_al2575_replace_values.sql",
  "20270357366751_al2579_held_expiry.sql",
];

const BEFORE_BRING_IN = "20270357366813_al2575_clear_values.sql";
const MIGRATION = "20270357366753_al2579_held_review.sql";
const IMPORTS = T("imports");
const HELD = T("held_rows");
const REVIEWS = T("held_reviews");
const READ_HELD = "read_held_import_rows";
const HOUR = 3_600_000;
const NO_ID = "00000000-0000-0000-0000-000000000000";

const RECORDED = { data: { outcome: "recorded" } };

const leaveOut =
  (...given: Parameters<typeof leavingOut>): Step =>
  async (client) =>
    await asServiceWithin(client, LEAVE_OUT, leavingOut(...given));

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2579: the migrate job supplies the admin database URL for a review",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2579 a review on a real database", () => {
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

  describeHeldReview("the shared scenarios", makeWorld);

  const heldImport = async () => {
    const world = await makeWorld();
    await turnOn(world);
    const s = await finishedWithHeld(world);

    return { world, s, person: world.assignmentOf(world.A) };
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

  const press = async (...given: Parameters<typeof leavingOut>) =>
    await asService(db, LEAVE_OUT, leavingOut(...given));

  const reviewsOf = async (importId: string) => {
    const { rows } = await db.query(
      `select row_number, decision, outcome, actor_id from ${REVIEWS} where import_id = $1 order by 1`,
      [importId],
    );

    return z.array(z.record(z.string(), z.json())).parse(rows);
  };

  const line = (row: number, { userId }: ReviewPerson) => ({
    row_number: row,
    decision: "leave_out",
    outcome: "left_out",
    actor_id: userId,
  });

  const countsOf = async (importId: string) => {
    const { rows } = await db.query(
      `select held_count, expired_count, reviewed_count, review_left_out_count from ${IMPORTS} where id = $1`,
      [importId],
    );

    return z.array(z.record(z.string(), z.number())).parse(rows)[0];
  };

  const counts = (reviewed: number, expired = 0) => ({
    held_count: 2,
    expired_count: expired,
    reviewed_count: reviewed,
    review_left_out_count: reviewed,
  });

  const race = async (one: Step, other: Step) =>
    await inOrder({ first, second, watcher: db }, one, other);

  describe("bringing in a held row", () => {
    const admit = "bring_in_held_import_row";

    const item = (row: number) => ({
      row_number: row,
      record_id: recordIdOf(`Held${row}x`),
      prior_request_id: null,
      changes: [],
      household_rows: 0,
      may_replace: false,
    });

    const asking = (
      id: string,
      person: ReviewPerson,
      rows: readonly number[] = [3],
    ) => ({
      p_membership_id: person.assignmentId,
      p_actor_user_id: person.userId,
      p_import_id: id,
      p_plan_revision: 1,
      p_operation_id: randomUUID(),
      p_probe: false,
      p_items: rows.map(item),
    });

    const bringIn =
      (args: JsonObject): Step =>
      async (client) =>
        await asServiceWithin(client, admit, args);

    it("checks the plan without starting a job and keeps one ordered request through retries", async () => {
      const { s, person, world } = await heldImport();
      const args = asking(s.id, person, [5, 3]);

      const requests = async () =>
        (
          await db.query<JsonObject>(
            `select r.rows, r.actor_id, d.context, d.subject_type, d.idempotency_key
           from public.imports_migration_held_review_requests r
           join public.workflow_dispatch_requests d on d.tenant_id = r.tenant_id and d.subject_id = r.request_id::text
          where r.tenant_id = $1 and r.import_id = $2`,
            [world.A, s.id],
          )
        ).rows;

      await expect(
        asService(db, admit, { ...args, p_probe: true }),
      ).resolves.toMatchObject({
        data: { outcome: "ready", tenant_id: world.A },
      });

      await expect(requests()).resolves.toEqual([]);

      const result = await asService(db, admit, args);

      expect(result).toMatchObject({
        data: { outcome: "recorded", refused: [] },
      });

      const receipt = z
        .object({
          data: z.object({
            review_id: z.guid(),
            request_id: z.guid(),
            import: z.object({ revision: z.number() }),
          }),
        })
        .parse(result).data;

      const existing = {
        data: {
          outcome: "existing",
          request_id: null,
          review_id: null,
          refused: [],
          import: { revision: receipt.import.revision },
        },
      };

      await expect(
        asService(db, admit, { ...args, p_items: [item(3), item(5)] }),
      ).resolves.toMatchObject(existing);

      await expect(
        asService(db, admit, asking(s.id, person)),
      ).resolves.toMatchObject(existing);

      await expect(
        asService(db, admit, { ...args, p_items: [item(3)] }),
      ).resolves.toMatchObject({
        code: "22023",
        message: "operation_id_is_used",
      });

      await expect(
        press(s.id, person, { p_operation_id: args.p_operation_id }),
      ).resolves.toMatchObject({
        code: "22023",
        message: "operation_id_is_used",
      });

      await expect(requests()).resolves.toEqual([
        {
          rows: [3, 5],
          actor_id: person.userId,
          subject_type: "import_review",
          context: {
            planRevision: 1,
            chunk: 1,
            actorId: world.personOf(world.A),
          },
          idempotency_key: `workflow-chunk/import_review/${receipt.review_id}/1/1`,
        },
      ]);

      await expect(reviewsOf(s.id)).resolves.toEqual([]);

      await expect(countsOf(s.id)).resolves.toEqual(counts(0));
    });

    it("keeps the accepted plan through expiry and counts only unclaimed rows", async () => {
      const { world, s, person } = await heldImport();
      const ask = asking(s.id, person);
      const request = await requestOf(world);

      const expire = async () =>
        await asService(db, "expire_held_import_rows", {
          p_expected_tenant_id: world.A,
          p_dispatch_request_id: request,
          p_limit: 1000,
        });

      await expect(asService(db, admit, ask)).resolves.toMatchObject(RECORDED);
      await endsIn(world, s.id, -HOUR);
      await expect(
        asService(db, admit, asking(s.id, person, [5])),
      ).resolves.toMatchObject({ data: { outcome: "review_time_over" } });
      await expect(expire()).resolves.toMatchObject({
        data: { outcome: "expired", rows: 1 },
      });
      await expect(expire()).resolves.toMatchObject({
        data: { outcome: "nothing_due" },
      });
      await expect(statesOf(world, s.id)).resolves.toEqual([
        [1, 3, "held"],
        [1, 5, "expired"],
      ]);
      await expect(asService(db, admit, ask)).resolves.toMatchObject({
        data: { outcome: "existing", request_id: null },
      });
      await expect(countsOf(s.id)).resolves.toEqual(counts(0, 1));
      await db.query("begin");
      await db.query("select set_config('app.current_tenant_id', $1, true)", [
        world.A,
      ]);
      await db.query("set local role tenant_guard");

      const staging = await db.query(
        "select kept_because from tenant_guard.list_sweep_artifacts($1, 'imports', null, 100, $2) where artifact_class = 'run_staging'",
        [world.A, s.id],
      );

      await db.query("rollback");
      expect(staging.rows).toEqual([{ kept_because: "in_use" }]);
    });

    it("starts only permitted rows and keeps the refused numbers on replay", async () => {
      const { s, person } = await heldImport();

      const replacement = {
        ...item(3),
        changes: [
          { field: "last_name", result: "Reyes", kept: false, replaces: true },
        ],
      };

      const ask = asking(s.id, person);

      await expect(
        asService(db, admit, { ...ask, p_items: [replacement] }),
      ).resolves.toMatchObject({
        data: { outcome: "replace_not_held" },
      });

      const pair = { ...ask, p_items: [item(5), replacement] };

      await expect(asService(db, admit, pair)).resolves.toMatchObject({
        data: { outcome: "recorded", refused: [3] },
      });
      await expect(asService(db, admit, pair)).resolves.toMatchObject({
        data: { outcome: "existing", refused: [3], request_id: null },
      });
      await expect(
        asService(db, admit, asking(s.id, person)),
      ).resolves.toMatchObject({ data: { outcome: "other_import_running" } });
      await expect(press(s.id, person)).resolves.toMatchObject(RECORDED);
    });

    it("rejects duplicate, oversized or incomplete choices without starting a request", async () => {
      const { s, person } = await heldImport();
      const ask = asking(s.id, person);

      for (const items of [
        [],
        [item(3), item(3)],
        Array.from({ length: 101 }, (_, index) => item(index + 1)),
        [
          {
            ...item(3),
            changes: [
              { field: "last_name", kept: false, clears: true, result: "" },
            ],
          },
        ],
      ]) {
        await expect(
          asService(db, admit, { ...ask, p_items: items }),
        ).resolves.toMatchObject({ code: "22023" });
      }

      await expect(
        asService(db, admit, {
          ...ask,
          p_items: [{ ...item(3), record_id: randomUUID() }],
        }),
      ).resolves.toMatchObject({ data: { outcome: "held_row_not_found" } });
      await expect(
        asService(db, admit, {
          ...ask,
          p_items: [{ ...item(3), prior_request_id: randomUUID() }],
        }),
      ).resolves.toMatchObject({ data: { outcome: "changed_elsewhere" } });
      await expect(asService(db, admit, ask)).resolves.toMatchObject(RECORDED);
      await db.query("begin");
      await expect(
        db.query(
          migrationBody(
            "supabase/migrations/rollback_20270357366814_al2579_bring_held_rows_in.sql",
          ),
        ),
      ).rejects.toMatchObject({ code: "55000" });
    });

    it("gives a row to the first reviewer and refuses overlapping work", async () => {
      const { world, s, person } = await heldImport();
      const other = await world.addColleague(world.A);

      await expect(
        race(
          bringIn(asking(s.id, person)),
          bringIn(asking(s.id, other, [3, 5])),
        ),
      ).resolves.toMatchObject([
        RECORDED,
        { data: { outcome: "already_reviewed" } },
      ]);

      await expect(press(s.id, other)).resolves.toMatchObject({
        data: { outcome: "changed_elsewhere" },
      });

      await expect(
        press(s.id, other, {
          p_row_number: 5,
          p_record_id: recordIdOf("Held5x"),
        }),
      ).resolves.toMatchObject(RECORDED);

      await expect(reviewsOf(s.id)).resolves.toEqual([line(5, other)]);
    });

    it("does not let Leave out pass an earlier admission on the same row", async () => {
      const { world, s, person } = await heldImport();
      const other = await world.addColleague(world.A);

      await expect(
        race(bringIn(asking(s.id, person)), leaveOut(s.id, other)),
      ).resolves.toMatchObject([
        RECORDED,
        { data: { outcome: "changed_elsewhere" } },
      ]);
      await expect(reviewsOf(s.id)).resolves.toEqual([]);
      await expect(countsOf(s.id)).resolves.toEqual(counts(0));
    });

    it.each(["leave out", "bring in"])(
      "shares operation IDs across imports and decisions when %s goes first",
      async (firstDecision) => {
        const { world, s, person } = await heldImport();
        const next = await finishedWithHeld(world);
        const ask = asking(s.id, person);
        const operation = { p_operation_id: ask.p_operation_id };
        const leaving = leaveOut(next.id, person, operation);
        const bringing = bringIn(ask);
        const leftFirst = firstDecision === "leave out";

        const answers = leftFirst
          ? await race(leaving, bringing)
          : await race(bringing, leaving);

        expect(answers).toMatchObject([
          RECORDED,
          { code: "22023", message: "operation_id_is_used" },
        ]);
        await expect(reviewsOf(next.id)).resolves.toEqual(
          leftFirst ? [line(3, person)] : [],
        );
        await expect(reviewsOf(s.id)).resolves.toEqual([]);

        const repeated = leftFirst
          ? await press(next.id, person, operation)
          : await asService(db, admit, ask);

        expect(repeated).toMatchObject({ data: { outcome: "existing" } });
      },
    );

    it("makes admission wait for expiry and refuses both expired rows", async () => {
      const { world, s, person } = await heldImport();
      const request = await requestOf(world);
      await endsIn(world, s.id, -HOUR);

      const expire: Step = (client) =>
        asServiceWithin(client, "expire_held_import_rows", {
          p_expected_tenant_id: world.A,
          p_dispatch_request_id: request,
          p_limit: 1000,
        });

      await expect(
        race(expire, bringIn(asking(s.id, person, [3, 5]))),
      ).resolves.toMatchObject([
        { data: { outcome: "expired", rows: 2 } },
        { data: { outcome: "review_time_over" } },
      ]);
      await expect(countsOf(s.id)).resolves.toEqual(counts(0, 2));
    });

    it("leaves out a row before the waiting reviewer can claim it", async () => {
      const { world, s, person } = await heldImport();
      const other = await world.addColleague(world.A);

      await expect(
        race(leaveOut(s.id, person), bringIn(asking(s.id, other))),
      ).resolves.toMatchObject([
        RECORDED,
        { data: { outcome: "already_reviewed" } },
      ]);

      await expect(reviewsOf(s.id)).resolves.toEqual([line(3, person)]);
    });
  });

  describe("two connections", () => {
    it("store one review when two people decide about one row", async () => {
      const { world, s, person } = await heldImport();
      const other = await world.addColleague(world.A);

      await expect(
        race(leaveOut(s.id, person), leaveOut(s.id, other)),
      ).resolves.toMatchObject([
        RECORDED,
        { data: { outcome: "already_reviewed" } },
      ]);
      await expect(reviewsOf(s.id)).resolves.toEqual([line(3, person)]);
      await expect(countsOf(s.id)).resolves.toEqual(counts(1));
      await expect(statesOf(world, s.id)).resolves.toEqual([
        [1, 3, "reviewed"],
        [1, 5, "held"],
      ]);
    });

    it("answer one operation sent twice alike", async () => {
      const { s, person } = await heldImport();
      const same = leaveOut(s.id, person, { p_operation_id: randomUUID() });

      await expect(race(same, same)).resolves.toMatchObject([
        RECORDED,
        { data: { outcome: "existing" } },
      ]);
      await expect(reviewsOf(s.id)).resolves.toEqual([line(3, person)]);
      await expect(countsOf(s.id)).resolves.toEqual(counts(1));
    });

    it.each(["first", "second"] as const)(
      "take one operation for one row, also when two imports are asked at the same moment and the %s comes first",
      async (leading) => {
        const { world, s, person } = await heldImport();
        const later = await finishedWithHeld(world);

        const [winner, loser] =
          leading === "first" ? [s.id, later.id] : [later.id, s.id];

        const operation = { p_operation_id: randomUUID() };

        const answers = await race(
          leaveOut(winner, person, operation),
          leaveOut(loser, person, operation),
        );

        expect(answers).toMatchObject([
          RECORDED,
          { code: "22023", message: "operation_id_is_used" },
        ]);
        await expect(reviewsOf(winner)).resolves.toEqual([line(3, person)]);
        await expect(reviewsOf(loser)).resolves.toEqual([]);
        await expect(countsOf(loser)).resolves.toEqual(counts(0));
        await expect(press(winner, person, operation)).resolves.toMatchObject({
          data: { outcome: "existing" },
        });
        await expect(press(loser, person)).resolves.toMatchObject(RECORDED);
      },
    );

    it("refuse the review that waited for the expiry step", async () => {
      const { world, s, person } = await heldImport();
      const request = await requestOf(world);
      await endsIn(world, s.id, -1000);

      await expect(
        race(
          async (client) =>
            await asServiceWithin(client, "expire_held_import_rows", {
              p_expected_tenant_id: world.A,
              p_dispatch_request_id: request,
              p_limit: 1000,
            }),
          leaveOut(s.id, person),
        ),
      ).resolves.toMatchObject([
        { data: { outcome: "expired", rows: 2 } },
        { data: { outcome: "review_time_over" } },
      ]);
      await expect(reviewsOf(s.id)).resolves.toEqual([]);
      await expect(countsOf(s.id)).resolves.toEqual(counts(0, 2));
    });

    it("refuse a person whose assignment ended while the request waited", async () => {
      const { world, s, person } = await heldImport();

      const [, late] = await race(
        async (client) => {
          await client.query(
            "update authz.memberships set is_active = false where id = $1",
            [person.assignmentId],
          );

          return { data: null };
        },
        leaveOut(s.id, person),
      );

      expect(late).toMatchObject({ code: "42501" });
      await expect(reviewsOf(s.id)).resolves.toEqual([]);
      await expect(countsOf(s.id)).resolves.toEqual(counts(0));
      await expect(statesOf(world, s.id)).resolves.toEqual([
        [1, 3, "held"],
        [1, 5, "held"],
      ]);
    });
  });

  const attempt = async (
    world: RealWorld,
    role: string,
    sql: string,
    values: unknown[] = [],
  ) => {
    await db.query("begin");

    try {
      await db.query("select set_config('app.current_tenant_id', $1, true)", [
        world.A,
      ]);
      await db.query(`set local role ${role}`);
      await db.query(sql, values);

      return { code: "", message: "" };
    } catch (error) {
      return failureSchema.parse(error);
    } finally {
      await db.query("rollback");
    }
  };

  describe("the stored facts", () => {
    it("move a row only with its review, and a count only with its rows", async () => {
      const { world, s, person } = await heldImport();

      const change = async (sql: string) =>
        await attempt(world, "tenant_guard", sql, [s.id]);

      const refused = (message: string) => ({ code: "23514", message });
      const row = `update ${HELD} set state = 'reviewed' where import_id = $1 and row_number = 3`;
      const without = refused("imports_migration_held_row_has_no_review");
      await expect(change(row)).resolves.toEqual(without);

      await expect(press(s.id, person)).resolves.toMatchObject(RECORDED);

      await expect(change(row)).resolves.toEqual(
        refused("imports_migration_held_row_is_fixed"),
      );
      await expect(change(row.replace("= 3", "= 5"))).resolves.toEqual(without);

      for (const state of ["held", "expired"]) {
        await expect(
          change(row.replace("reviewed", state)),
          state,
        ).resolves.toEqual(refused("imports_migration_state_move_refused"));
      }

      for (const count of [
        "reviewed_count = 2, review_left_out_count = 2",
        "reviewed_count = 0, review_left_out_count = 0",
        "reviewed_count = 2",
        "review_left_out_count = 0",
      ]) {
        await expect(
          change(`update ${IMPORTS} set ${count} where id = $1`),
          count,
        ).resolves.toEqual(
          refused("imports_migration_reviewed_rows_are_miscounted"),
        );
      }

      for (const fixed of [
        "revision = revision + 1",
        "updated_at = clock_timestamp()",
        "held_count = held_count - 1",
      ]) {
        await expect(
          change(`update ${IMPORTS} set ${fixed} where id = $1`),
          fixed,
        ).resolves.toEqual(refused("imports_migration_import_is_fixed"));
      }
    });

    it("are never changed, deleted or emptied", async () => {
      const { world, s, person } = await heldImport();
      await expect(press(s.id, person)).resolves.toMatchObject(RECORDED);

      for (const change of [
        `update ${REVIEWS} set actor_id = gen_random_uuid()`,
        `delete from ${REVIEWS}`,
        `truncate ${REVIEWS}`,
      ]) {
        await expect(
          attempt(world, "tenant_guard", change),
          change,
        ).resolves.toMatchObject({ code: "42501" });
        await expect(
          attempt(world, "postgres", change),
          change,
        ).resolves.toEqual({
          code: "23514",
          message: "posted_fact_immutable",
        });
      }

      await expect(reviewsOf(s.id)).resolves.toEqual([line(3, person)]);
    });

    it("take one review of a row, with a result that fits its decision", async () => {
      const { world, s, person } = await heldImport();
      await expect(press(s.id, person)).resolves.toMatchObject(RECORDED);

      const copy = async (changes: JsonObject) =>
        await attempt(
          world,
          "tenant_guard",
          `insert into ${REVIEWS}
           select (jsonb_populate_record(r, $2::jsonb)).* from ${REVIEWS} r where r.import_id = $1`,
          [s.id, { row_number: 5, ...changes }],
        );

      const refusals = [
        [{ row_number: 3 }, "23505"],
        [{ row_number: 0 }, "23514"],
        [{ operation_id: NO_ID }, "23514"],
        [{ import_revision: 0 }, "23514"],
        [{ outcome: "filled_in" }, "23514"],
        [{ decision: "bring_in" }, "23514"],
        [{ decision: "bring_in", outcome: "not_filled_in" }, "23514"],
        [{ saved_with_kept: true }, "23514"],
        [{ reason_code: "Someone's name" }, "23514"],
        [{ retention_class: "run_staging" }, "23514"],
        [{ tenant_id: world.B }, "42501"],
        [{ import_id: randomUUID() }, "23503"],
      ] as const;

      for (const [changes, code] of refusals) {
        await expect(
          copy(changes),
          JSON.stringify(changes),
        ).resolves.toMatchObject({ code });
      }

      for (const changes of [
        {},
        {
          decision: "bring_in",
          matched_record_id: recordIdOf("Held5x"),
          outcome: "filled_in",
          changed: true,
        },
        {
          decision: "bring_in",
          matched_record_id: recordIdOf("Held5x"),
          outcome: "kept",
          saved_with_kept: true,
        },
        {
          decision: "bring_in",
          matched_record_id: recordIdOf("Held5x"),
          outcome: "no_change",
        },
        {
          decision: "bring_in",
          matched_record_id: recordIdOf("Held5x"),
          outcome: "not_filled_in",
          reason_code: "changed_since_check",
        },
      ]) {
        await expect(copy(changes), JSON.stringify(changes)).resolves.toEqual({
          code: "",
          message: "",
        });
      }
    });

    it("open to nobody but the server's own functions", async () => {
      const { rows } = await db.query(
        `select r.rolname as holder, string_agg(p.name, ', ' order by p.name) as held
           from pg_roles r
          cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) as p (name)
          where r.rolname in ('anon', 'authenticated', 'service_role', 'tenant_guard')
            and has_table_privilege(r.rolname, $1, p.name)
          group by 1`,
        [REVIEWS],
      );

      expect(rows).toEqual([
        { holder: "tenant_guard", held: "INSERT, SELECT" },
      ]);

      const { rows: functions } = await db.query(
        `select n.nspname || '.' || p.proname as name, p.prosecdef as definer,
                pg_get_userbyid(p.proowner) as owner,
                array(select r from unnest(array['anon', 'authenticated', 'service_role', 'tenant_guard']) r
                       where has_function_privilege(r, p.oid, 'execute')) as callers
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where p.proname = any ($1) order by 1`,
        [[LEAVE_OUT, READ_HELD]],
      );

      const wrapper = {
        definer: false,
        owner: "postgres",
        callers: ["service_role"],
      };

      const guarded = {
        definer: true,
        owner: "tenant_guard",
        callers: ["service_role", "tenant_guard"],
      };

      expect(functions).toEqual([
        { name: `public.${LEAVE_OUT}`, ...wrapper },
        { name: `public.${READ_HELD}`, ...wrapper },
        { name: `tenant_guard.${LEAVE_OUT}`, ...guarded },
        { name: `tenant_guard.${READ_HELD}`, ...guarded },
      ]);
    });
  });

  const listing = (
    importId: string,
    { assignmentId, userId }: ReviewPerson,
    changes: JsonObject = {},
  ): JsonObject => ({
    p_membership_id: assignmentId,
    p_actor_user_id: userId,
    p_import_id: importId,
    p_plan_revision: 1,
    p_row_number: null,
    p_after_row: 0,
    p_limit: 1000,
    ...changes,
  });

  const list = async (...given: Parameters<typeof listing>) =>
    await asService(db, READ_HELD, listing(...given));

  const rowsOf = (answer: Awaited<ReturnType<typeof list>>) => {
    const { rows } = z
      .object({ rows: z.array(z.object({ row: z.int(), state: z.string() })) })
      .parse(dataOf(answer));

    return rows.map(({ row, state }) => [row, state]);
  };

  const rowsIn = async (...given: Parameters<typeof list>) =>
    rowsOf(await list(...given));

  describe("who is answered", () => {
    it("is a person with Manage of the same ministry", async () => {
      const { world, s, person } = await heldImport();
      const manage = keysOfLevel("manage");
      const stranger = world.assignmentOf(world.B);

      for (const ask of [press, list]) {
        await expect(ask(s.id, stranger)).resolves.toEqual({
          data: { outcome: "not_found" },
        });
        await expect(
          ask(s.id, { ...person, userId: stranger.userId }),
        ).resolves.toMatchObject({ code: "42501" });
        await expect(
          ask(s.id, { ...person, assignmentId: randomUUID() }),
        ).resolves.toMatchObject({ code: "42501" });
      }

      for (const missing of [...manage, undefined]) {
        const member = await addMember(db, world.A);
        await giveImportRights(
          db,
          member.user,
          world.A,
          manage.filter((key) => key !== missing),
        );

        for (const ask of [list, press]) {
          await expect(
            ask(s.id, assignmentOf(member)),
            `without ${missing ?? "nothing"}`,
          ).resolves.toMatchObject(
            missing === undefined ? { data: {} } : { code: "42501" },
          );
        }
      }

      await expect(countsOf(s.id)).resolves.toEqual(counts(1));
    });

    it("gets the held rows with their record and their values, and no reason", async () => {
      const { world, s, person } = await heldImport();

      const { rows } = z
        .object({ rows: z.array(z.json()) })
        .parse(dataOf(await list(s.id, person)));

      expect(rows).toEqual(
        [3, 5].map((row) => ({
          row,
          record_id: recordIdOf(`Held${row}x`),
          record_revision: "r1",
          prior_request_id: null,
          open: false,
          own: false,
          review_code: null,
          effects: [
            { field: "first_name", value: `Held${row}x` },
            { field: "last_name", value: "Reyes" },
            { field: "email", value: `held${row}x@file.example.org` },
          ],
          has_source_id: false,
          household_rows: 0,
          address_from_service: false,
          withheld: [],
          withheld_restrictions: [],
          state: "held",
          cells: [
            { column: 1, value: `Held${row}x` },
            { column: 2, value: "Reyes" },
            { column: 3, value: `held${row}x@file.example.org` },
          ].map((cell) => expect.objectContaining(cell) as unknown),
        })),
      );
      await expect(rowsIn(s.id, person, { p_limit: 1 })).resolves.toEqual([
        [3, "held"],
      ]);
      await expect(rowsIn(s.id, person, { p_after_row: 3 })).resolves.toEqual([
        [5, "held"],
      ]);

      await expect(press(s.id, person)).resolves.toMatchObject(RECORDED);
      await expect(rowsIn(s.id, person)).resolves.toEqual([[5, "held"]]);
      await expect(rowsIn(s.id, person, { p_row_number: 3 })).resolves.toEqual([
        [3, "reviewed"],
      ]);

      await endsIn(world, s.id, -1000);
      await expect(rowsIn(s.id, person)).resolves.toEqual([]);
      await expect(rowsIn(s.id, person, { p_row_number: 5 })).resolves.toEqual([
        [5, "held"],
      ]);
      await expect(rowsIn(s.id, person, { p_row_number: 2 })).resolves.toEqual(
        [],
      );
    });

    it("gives a person whose assignment holds View alone both counts and no row", async () => {
      const { world, s, person } = await heldImport();
      await expect(press(s.id, person)).resolves.toMatchObject(RECORDED);
      const viewer = await addMember(db, world.A);
      await giveImportRights(db, viewer.user, world.A, ["imports.view"]);

      for (const ask of [list, press]) {
        await expect(ask(s.id, assignmentOf(viewer))).resolves.toMatchObject({
          code: "42501",
        });
      }

      await db.query("begin");
      await expect(
        callAs(db, viewer, "read_data_import", {
          p_tenant_id: world.A,
          p_import_id: s.id,
        }),
      ).resolves.toMatchObject({
        data: {
          import: {
            held_count: 2,
            expired_count: 0,
            reviewed_count: 1,
            review_left_out_count: 1,
          },
        },
      });
    });

    it("needs the confirmed plan and usable arguments", async () => {
      const { s, person } = await heldImport();
      const changed = { data: { outcome: "changed_elsewhere" } };

      for (const ask of [press, list]) {
        for (const plan of [2, null]) {
          await expect(
            ask(s.id, person, { p_plan_revision: plan }),
          ).resolves.toEqual(changed);
        }
      }

      for (const changes of [
        { p_limit: 0 },
        { p_limit: 1001 },
        { p_limit: null },
        { p_after_row: -1 },
        { p_after_row: null },
      ]) {
        await expect(
          list(s.id, person, changes),
          JSON.stringify(changes),
        ).resolves.toMatchObject({ code: "22023" });
      }

      for (const changes of [
        { p_operation_id: null },
        { p_operation_id: NO_ID },
        { p_row_number: null },
        { p_row_number: 0 },
        { p_record_id: null },
      ]) {
        await expect(
          press(s.id, person, changes),
          JSON.stringify(changes),
        ).resolves.toMatchObject({ code: "22023" });
      }

      for (const changes of [
        { p_record_id: recordIdOf("Held5x") },
        { p_row_number: 2 },
        { p_row_number: 77 },
      ]) {
        await expect(
          press(s.id, person, changes),
          JSON.stringify(changes),
        ).resolves.toEqual({ data: { outcome: "held_row_not_found" } });
      }

      await expect(reviewsOf(s.id)).resolves.toEqual([]);
      await expect(countsOf(s.id)).resolves.toEqual(counts(0));
    });

    it("needs a moment of its own for each change", async () => {
      const { s, person } = await heldImport();
      await db.query("begin isolation level repeatable read");

      await expect(leaveOut(s.id, person)(db)).resolves.toMatchObject({
        code: "25001",
      });
    });
  });

  describe("a large import that the statistics do not know yet", () => {
    const ROWS = T("staged_rows");
    const TABLES = [IMPORTS, ROWS, HELD, REVIEWS];
    const FIRST = 10;
    const LISTED = 2000;
    const LAST = FIRST + LISTED - 1;
    const AFTER = LAST - 500;

    const grown = async (importId: string) => {
      await db.query("begin");

      for (const table of TABLES) {
        await db.query(`alter table ${table} disable trigger user`);
      }

      await db.query(
        `insert into ${ROWS}
         select copied.* from ${ROWS} s
          cross join generate_series($2::int, $3::int) n
          cross join lateral jsonb_populate_record(s, jsonb_build_object(
                  'row_number', n, 'position', n,
                  'content', s.content || jsonb_build_object('ordinal', n))) copied
          where s.import_id = $1 and s.row_number = 3`,
        [importId, FIRST, LAST],
      );
      await db.query(
        `insert into ${HELD}
         select copied.* from ${HELD} h
          cross join generate_series($2::int, $3::int) n
          cross join lateral jsonb_populate_record(h, jsonb_build_object('row_number', n)) copied
          where h.import_id = $1 and h.row_number = 3`,
        [importId, FIRST, LAST],
      );
      await db.query(
        `update ${IMPORTS} set row_count = row_count + $2, held_count = held_count + $2 where id = $1`,
        [importId, LISTED],
      );

      const unknown = [...TABLES, T("plan_revisions"), T("mapping_versions")];
      await db.query(
        "delete from pg_catalog.pg_statistic where starelid = any ($1::regclass[])",
        [unknown],
      );
      await db.query(
        "update pg_catalog.pg_class set reltuples = -1 where oid = any ($1::regclass[])",
        [unknown],
      );
    };

    const halfExpiredHalfReviewed = async (
      importId: string,
      { userId }: ReviewPerson,
    ) => {
      await db.query(
        `update ${HELD} set state = case when row_number % 2 = 0 then 'reviewed' else 'expired' end
          where import_id = $1 and row_number >= $2`,
        [importId, FIRST],
      );
      await db.query(
        `insert into ${REVIEWS}
           (tenant_id, environment, import_id, plan_revision, row_number, operation_id, import_revision,
            decision, outcome, actor_id, retention_class)
         select tenant_id, environment, import_id, plan_revision, row_number, gen_random_uuid(), 1,
                'leave_out', 'left_out', $2, 'run_evidence'
           from ${HELD} where import_id = $1 and state = 'reviewed'`,
        [importId, userId],
      );
      await db.query(
        `update ${IMPORTS} set expired_count = $2, reviewed_count = $2, review_left_out_count = $2 where id = $1`,
        [importId, LISTED / 2],
      );
    };

    const rowsRead = async () => {
      const { rows } = await db.query(
        `select sum(seq_tup_read + idx_tup_fetch)::int as n
           from pg_stat_xact_user_tables where relid = any ($1::regclass[])`,
        [TABLES],
      );

      return z.object({ n: z.number() }).parse(rows[0]).n;
    };

    const costOf = async <Answer>(read: () => Promise<Answer>) => {
      const before = await rowsRead();
      const answer = await read();

      return { answer, rows: (await rowsRead()) - before };
    };

    it("is listed and counted by reading its rows once", async () => {
      const { s, person } = await heldImport();

      const asked = {
        p_membership_id: person.assignmentId,
        p_actor_user_id: person.userId,
        p_import_id: s.id,
        p_plan_revision: 1,
        p_group: "left_out",
        p_outcome: null,
      };

      const shown = Array.from(
        { length: LAST - AFTER },
        (_, n) => AFTER + 1 + n,
      );

      await grown(s.id);

      const held = await costOf(async () =>
        rowsOf(
          await asServiceWithin(
            db,
            READ_HELD,
            listing(s.id, person, { p_after_row: AFTER }),
          ),
        ),
      );

      expect(held.answer).toEqual(shown.map((row) => [row, "held"]));
      await halfExpiredHalfReviewed(s.id, person);

      const listed = await costOf(async () =>
        dataOf(
          await asServiceWithin(db, "read_import_review_rows", {
            ...asked,
            p_reason_code: null,
            p_problem_code: null,
            p_search: null,
            p_after_row: AFTER,
            p_limit: 1000,
          }),
        ),
      );

      expect(listed.answer).toMatchObject({
        rows: shown.map((row) => ({
          row,
          group: "left_out",
          expired: row % 2 === 1,
          left_out_in_review: row % 2 === 0,
        })),
      });

      const grouped = await costOf(async () =>
        dataOf(await asServiceWithin(db, "read_import_review_records", asked)),
      );

      const { records } = z
        .object({
          records: z.array(
            z.object({
              rows: z.int(),
              expired: z.boolean(),
              left_out_in_review: z.boolean(),
            }),
          ),
        })
        .parse(grouped.answer);

      expect(records).toHaveLength(3);
      expect(records).toEqual(
        expect.arrayContaining([
          { rows: 1, expired: false, left_out_in_review: false },
          { rows: LISTED / 2, expired: true, left_out_in_review: false },
          { rows: LISTED / 2, expired: false, left_out_in_review: true },
        ]),
      );

      for (const { rows } of [held, listed, grouped]) {
        expect(rows).toBeGreaterThan(0);
        expect(rows).toBeLessThan(6 * LISTED);
      }
    });
  });

  describe("taking the step back", () => {
    const definitions = async () => {
      await db.query("set local search_path = ''");

      const { rows } = await db.query(
        `select p.oid::regprocedure::text as name, pg_get_functiondef(p.oid) as definition,
                pg_get_userbyid(p.proowner) as owner, obj_description(p.oid, 'pg_proc') as said,
                (select array_agg(a::text order by a::text) from unnest(p.proacl) a) as grants
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname in ('public', 'private', 'tenant_guard') and p.prokind = 'f'
            and p.proname ~ '(import|held)' order by 1`,
      );

      const { rows: tables } = await db.query(
        `select c.relname as name, c.relacl::text as grants,
                (select array_agg(a.attname || coalesce(a.attacl::text, '') order by a.attnum)
                   from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as columns,
                (select array_agg(k.conname || ' ' || pg_get_constraintdef(k.oid) order by k.conname)
                   from pg_constraint k where k.conrelid = c.oid) as rules
           from pg_class c where c.oid in (select to_regclass(t.name) from unnest($1::text[]) as t (name)) order by 1`,
        [[HELD, IMPORTS, REVIEWS]],
      );

      const { rows: policies } = await db.query(
        "select record_type, field_key, surface, visible from public.field_policies where record_type ~ '^imports_migration_(imports|held)' order by 1, 2, 3",
      );

      return { rows, tables, policies };
    };

    const undo = async (file: string) => {
      await db.query(migrationBody(`supabase/migrations/rollback_${file}`));
    };

    const redo = async (file: string) => {
      await db.query(migrationBody(`supabase/migrations/${file}`));
    };

    it("restores what stood before it, and the step gives it all back", async () => {
      const { back, forward } = stepsAfter(MIGRATION);
      await db.query("begin");
      const before = await definitions();
      await db.query(back);
      await undo(MIGRATION);

      const without = await definitions();

      expect(JSON.stringify(without)).not.toMatch(
        /held_reviews|reviewed_count|review_left_out|left_out_in_review|leave_out_held|read_held_import|held_rows_left_out/,
      );

      for (const file of BEFORE_NEWEST_FIRST) {
        await undo(file);
      }

      for (const file of BEFORE_NEWEST_FIRST.toReversed()) {
        await redo(file);
      }

      await expect(definitions()).resolves.toEqual(without);

      await redo(MIGRATION);
      await db.query(forward);
      await expect(definitions()).resolves.toEqual(before);
    });

    it("is refused once a row was reviewed", async () => {
      await db.query("begin");
      await db.query(stepsAfter(BEFORE_BRING_IN).back);

      const world = await realWorld(db);
      await turnOn(world);
      const s = await finishedWithHeld(world);

      await expect(
        leaveOut(s.id, world.assignmentOf(world.A))(db),
      ).resolves.toMatchObject(RECORDED);

      await db.query(stepsAfter(MIGRATION, BEFORE_BRING_IN).back);
      await expect(undo(MIGRATION)).rejects.toMatchObject({ code: "55000" });
    });
  });
});

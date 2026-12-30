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
import { z } from "zod";

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { asService } from "../issue-2547/database-world";
import { turnOn } from "../issue-2557/harness";
import {
  committedRows,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { recordIdOf } from "../issue-2561/people";
import { finishedWithHeld } from "./expiry-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const READ = "read_held_review";
const SETTLE = "settle_held_review";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2579: the migrate job supplies the admin database URL for bringing rows in",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "#2579 bringing in held rows on a real database",
  () => {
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
      await db.query("rollback");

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

    const accepted = async (rows: readonly number[] = [3, 5]) => {
      const world = await makeWorld();
      await turnOn(world);
      const s = await finishedWithHeld(world);
      const reviewer = await world.addColleague(world.A);

      const press = await asService(db, "bring_in_held_import_row", {
        p_membership_id: reviewer.assignmentId,
        p_actor_user_id: reviewer.userId,
        p_operation_id: randomUUID(),
        p_import_id: s.id,
        p_plan_revision: 1,
        p_probe: false,
        p_items: rows.map((row) => ({
          row_number: row,
          record_id: recordIdOf(`Held${row}x`),
          prior_request_id: null,
          changes: [],
          household_rows: 0,
          may_replace: false,
        })),
      });

      const { data } = z
        .object({
          data: z.object({
            outcome: z.literal("recorded"),
            request_id: z.guid(),
            review_id: z.guid(),
          }),
        })
        .parse(press);

      const anchor = {
        p_expected_tenant_id: world.A,
        p_dispatch_request_id: data.request_id,
      };

      const profile = z
        .object({ id: z.guid() })
        .parse(
          (
            await db.query(
              "select id from public.profiles where user_id = $1",
              [reviewer.userId],
            )
          ).rows[0],
        ).id;

      return { world, s, reviewer, profile, anchor, request: data.review_id };
    };

    type Review = Awaited<ReturnType<typeof accepted>>;

    const claim = async (anchor: Review["anchor"]) => {
      const result = await asService(db, "claim_workflow_chunk", {
        ...anchor,
        p_lease_seconds: 60,
        p_chunk_size: 1,
      });

      const { data } = z
        .object({
          data: z.object({
            outcome: z.literal("claimed"),
            fencing_token: z.number(),
          }),
        })
        .parse(result);

      return { ...anchor, p_fencing_token: data.fencing_token };
    };

    const inspect = async (anchor: Review["anchor"]) =>
      await asService(db, READ, {
        ...anchor,
        p_fencing_token: null,
        p_hand_out: false,
      });

    const read = async (
      fence: Awaited<ReturnType<typeof claim>>,
      handOut = false,
    ) => await asService(db, READ, { ...fence, p_hand_out: handOut });

    it("shows the reviewer on the dispatch and hands out the first row only to its current lease", async () => {
      const { anchor, profile, s, world } = await accepted();
      expect(profile).not.toBe(world.personOf(world.A));

      const metadata = await inspect(anchor);

      expect(metadata).toMatchObject({
        data: {
          outcome: "found",
          acting_profile_id: profile,
          import_id: s.id,
          refusal: null,
        },
      });
      expect(metadata).not.toHaveProperty("data.row");
      expect(metadata).not.toHaveProperty("data.use");

      const fence = await claim(anchor);

      const expected = {
        data: {
          outcome: "found",
          acting_profile_id: profile,
          import_id: s.id,
          row: {
            ordinal: 3,
            record_id: recordIdOf("Held3x"),
            fitted_record_ids: null,
            changes: [],
          },
        },
      };

      await expect(
        read({ ...fence, p_fencing_token: fence.p_fencing_token + 1 }, true),
      ).resolves.toMatchObject({ code: "55000" });
      await expect(read(fence)).resolves.toMatchObject(expected);
      await expect(read(fence, true)).resolves.toMatchObject({
        data: { ...expected.data, was_handed_out: false },
      });
      await expect(read(fence, true)).resolves.toMatchObject({
        data: { ...expected.data, was_handed_out: true },
      });
      await expect(read(fence)).resolves.toMatchObject({
        data: { was_handed_out: true },
      });
    });

    it("settles a no-change row once and replays only its recorded completion", async () => {
      const { anchor, reviewer, s } = await accepted([3]);
      const fence = await claim(anchor);

      const settle = async () =>
        await asService(db, SETTLE, {
          ...fence,
          p_result: {
            row_number: 3,
            outcome: "no_change",
            changed: false,
            reason_code: null,
            added_record_id: null,
          },
          p_code: null,
        });

      await expect(settle()).resolves.toMatchObject({ code: "22023" });
      await expect(read(fence, true)).resolves.toMatchObject({
        data: { outcome: "found" },
      });
      await expect(settle()).resolves.toMatchObject({
        data: { outcome: "recorded" },
      });
      await expect(inspect(anchor)).resolves.toMatchObject({
        data: { outcome: "completed" },
      });
      await expect(settle()).resolves.toMatchObject({ code: "55000" });

      const result = await db.query(
        `select r.matched_record_id, r.actor_id, r.decision, r.outcome, r.changed, i.review_no_change_count, i.review_saved_at
         from public.imports_migration_held_reviews r
         join public.imports_migration_imports i on i.tenant_id = r.tenant_id and i.environment = r.environment and i.id = r.import_id
        where r.import_id = $1`,
        [s.id],
      );

      expect(result.rows).toEqual([
        {
          matched_record_id: recordIdOf("Held3x"),
          actor_id: reviewer.userId,
          decision: "bring_in",
          outcome: "no_change",
          changed: false,
          review_no_change_count: 1,
          review_saved_at: null,
        },
      ]);
    });
  },
);

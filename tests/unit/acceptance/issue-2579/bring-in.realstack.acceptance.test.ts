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

import { createHeldReview } from "../../../../packages/api/src/admin/imports-migration/held-review";
import { reviewResult } from "../../../../packages/api/src/admin/imports-migration/held-review-records";
import type { ReviewResult } from "../../../../packages/api/src/admin/imports-migration/held-review-records";
import { describeBringIn } from "./bring-in-scenarios";
import { giveLevel, listHeld } from "./held-review";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { giveImportRights } from "../issue-2543/import-rights";
import { asService, asServiceWithin } from "../issue-2547/database-world";
import { readImport, turnOn } from "../issue-2557/harness";
import {
  committedRows,
  inOrder,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { RealWorld, Step } from "../issue-2557/real-world";
import { confirmedImport } from "../issue-2557/job-scenarios";
import { fileOf, knownPeople, recordIdOf } from "../issue-2561/people";
import { finishedWithHeld, listedIn, viewOf } from "./expiry-scenarios";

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
    const leader = new pg.Client({ connectionString: ADMIN_URL });
    const follower = new pg.Client({ connectionString: ADMIN_URL });
    const clients = [db, leader, follower];

    const race = (first: Step, second: Step) =>
      inOrder({ first: leader, second: follower, watcher: db }, first, second);

    const worlds: RealWorld[] = [];
    const counted: Record<string, number>[] = [];

    const makeWorld = async () => {
      const world = await realWorld(db, { commits: true });
      worlds.push(world);

      return world;
    };

    beforeAll(async () => {
      await Promise.all(clients.map((client) => client.connect()));
    });

    beforeEach(async () => {
      counted.push(await committedRows(db));
    });

    afterEach(async () => {
      await Promise.all(clients.map((client) => client.query("rollback")));

      for (const world of worlds.splice(0)) {
        await removeWorld(db, world);
      }

      const left = await committedRows(db);

      if (!isDeepStrictEqual(left, counted.at(-1))) {
        throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
      }
    });

    afterAll(async () => {
      await Promise.all(clients.map((client) => client.end()));
    });

    const withoutSaving = async (world: RealWorld) => {
      const s = await confirmedImport(
        world,
        fileOf(["Held", "Fresh"]),
        1,
        (prepared) => {
          knownPeople(prepared);
        },
      );

      s.answers.next = () => ({ outcome: "refused", code: "owner_refused" });
      await s.start();
      await s.drain();

      return s;
    };

    const accepted = async (
      rows: readonly number[] = [3, 5],
      changes: JsonObject[] = [],
      finish: (
        world: RealWorld,
      ) => ReturnType<typeof finishedWithHeld> = finishedWithHeld,
    ) => {
      const world = await makeWorld();
      await turnOn(world);
      const s = await finish(world);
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
          changes,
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

    interface Proof {
      tenant: string;
      profile: string;
      request: string;
      importId: string;
      plan: number;
      row: number;
      person: string;
      dispatch: string;
      token: number;
    }

    const completedLine = async (
      proof: Proof,
      offered: ReviewResult | undefined,
    ) => {
      if (!offered || offered.row !== proof.row) {
        return false;
      }

      const match = await db.query(
        `select 1
         from public.imports_migration_held_review_requests q
         join public.workflow_chunk_leases l
           on l.tenant_id = q.tenant_id and l.subject_type = 'import_review'
          and l.subject_id = q.request_id::text and l.plan_revision = q.plan_revision
          and l.chunk_size = 1 and l.status = 'completed' and l.result ->> 'reviewed' = '1'
         join public.imports_migration_held_reviews r
           on r.tenant_id = q.tenant_id and r.environment = q.environment
          and r.import_id = q.import_id and r.plan_revision = q.plan_revision
          and r.operation_id = q.operation_id and r.import_revision = q.import_revision
          and r.actor_id = q.actor_id and r.row_number = q.rows[l.chunk_key]
         where q.tenant_id = $1 and q.environment = private.imports_environment()
           and q.profile_id = $2 and q.request_id = $3 and q.import_id = $4 and q.plan_revision = $5
           and r.row_number = $6 and r.matched_record_id = $7 and r.decision = 'bring_in'
           and l.dispatch_request_id = $8 and l.fencing_token = $9
           and r.outcome = ($10::jsonb ->> 'outcome')
           and r.reason_code is not distinct from ($10::jsonb ->> 'reason_code')
           and r.changed = (r.outcome = 'filled_in' or ($10::jsonb ->> 'changed')::boolean)
           and r.saved_with_kept = coalesce(($10::jsonb ->> 'saved_with_kept')::boolean, false)
           and r.left_out_fields is not distinct from ($10::jsonb -> 'left_out_fields')`,
        [
          proof.tenant,
          proof.profile,
          proof.request,
          proof.importId,
          proof.plan,
          proof.row,
          proof.person,
          proof.dispatch,
          proof.token,
          reviewResult(offered),
        ],
      );

      return match.rowCount === 1;
    };

    describeBringIn(
      "#2579 integrated review commands and worker",
      makeWorld,
      async (_world, { reviewId, write, review }, offered) =>
        await completedLine(
          {
            tenant: write.actingPerson.tenantId,
            profile: write.actingPerson.personId,
            request: reviewId,
            importId: write.origin.importId,
            plan: write.fence.planRevision,
            row: write.origin.row,
            person: review.row.record_id,
            dispatch: write.fence.dispatchRequestId,
            token: write.fence.fencingToken,
          },
          offered,
        ),
    );

    it("only acknowledges the exact settled row, reviewer, result and lease", async () => {
      const { anchor, profile, request, s, world } = await accepted([3, 5]);
      const fence = await claim(anchor);

      const proof = {
        tenant: world.A,
        profile,
        request,
        importId: s.id,
        plan: 1,
        row: 3,
        person: recordIdOf("Held3x"),
        dispatch: anchor.p_dispatch_request_id,
        token: fence.p_fencing_token,
      };

      const offered: ReviewResult = {
        row: 3,
        matched: "no_change",
        changed: false,
        effects: [],
      };

      await expect(read(fence, true)).resolves.toMatchObject({
        data: { outcome: "found" },
      });
      await expect(completedLine(proof, offered)).resolves.toBe(false);
      await expect(
        asService(db, SETTLE, {
          ...fence,
          p_result: reviewResult(offered),
          p_code: null,
        }),
      ).resolves.toMatchObject({ data: { outcome: "recorded" } });

      await expect(completedLine(proof, offered)).resolves.toBe(true);
      await expect(completedLine(proof, undefined)).resolves.toBe(false);
      await expect(completedLine(proof, { ...offered, row: 5 })).resolves.toBe(
        false,
      );
      await expect(
        completedLine(proof, {
          row: 3,
          matched: "filled_in",
          changed: true,
          effects: [],
        }),
      ).resolves.toBe(false);

      for (const changed of [
        { token: proof.token + 1 },
        { plan: 2 },
        { dispatch: randomUUID() },
        { profile: randomUUID() },
        { person: recordIdOf("Held5x") },
        { request: randomUUID() },
        { importId: randomUUID() },
        { row: 5 },
        { tenant: randomUUID() },
      ]) {
        await expect(
          completedLine({ ...proof, ...changed }, offered),
        ).resolves.toBe(false);
      }
    });

    const settleWith = (
      fence: Awaited<ReturnType<typeof claim>>,
      result: JsonObject | null,
      code: string | null = null,
    ) => asService(db, SETTLE, { ...fence, p_result: result, p_code: code });

    const filling = (row: number) => ({
      row_number: row,
      outcome: "filled_in",
      changed: true,
      reason_code: null,
      added_record_id: null,
    });

    const editable = [{ field: "given_name", kept: false, result: "New" }];

    const secondOf = (value: unknown, anchor: Review["anchor"]) => ({
      ...anchor,
      p_dispatch_request_id: z
        .object({
          data: z.object({
            completion: z.object({ next_request: z.object({ id: z.guid() }) }),
          }),
        })
        .parse(value).data.completion.next_request.id,
    });

    it("starts the 720 hour reversal period at the first save in review", async () => {
      const { s, anchor } = await accepted([2], editable, withoutSaving);

      const before = await db.query(
        "select reversal_deadline from public.imports_migration_imports where id=$1",
        [s.id],
      );

      expect(before.rows).toEqual([{ reversal_deadline: null }]);
      const first = await claim(anchor);
      await read(first, true);
      await expect(settleWith(first, filling(2))).resolves.toMatchObject({
        data: { outcome: "recorded" },
      });

      const { rows } = await db.query(
        "select reversal_deadline = review_saved_at + interval '720 hours' as exact from public.imports_migration_imports where id=$1",
        [s.id],
      );

      expect(rows).toEqual([{ exact: true }]);
      await expect(readImport(s, s.id)).resolves.toMatchObject({
        hasStartedSaving: true,
        reviewSaved: true,
      });
    });

    it("stores each write with its admission and replays the same successor without extending the reversal date", async () => {
      const { anchor, s } = await accepted([3, 5], editable);
      const first = await claim(anchor);
      await read(first, true);

      for (const wrong of [
        { ...filling(3), changed: false, outcome: "no_change" },
        { ...filling(3), outcome: "not_filled_in" },
        { ...filling(3), added_record_id: randomUUID() },
        { ...filling(3), saved_with_kept: true },
        { ...filling(3), reason_code: "invented" },
        filling(5),
      ]) {
        await expect(settleWith(first, wrong)).resolves.toMatchObject({
          code: "22023",
        });
      }

      const saved = await settleWith(first, filling(3));
      expect(saved).toMatchObject({
        data: { outcome: "recorded", code: null },
      });
      const next = secondOf(saved, anchor);

      const date = async () =>
        z
          .object({ review_saved_at: z.date(), reversal_deadline: z.date() })
          .parse(
            (
              await db.query(
                "select review_saved_at, reversal_deadline from public.imports_migration_imports where id=$1",
                [s.id],
              )
            ).rows[0],
          );

      const once = await date();
      expect(once.reversal_deadline.getTime()).toBeGreaterThan(
        once.review_saved_at.getTime(),
      );
      await expect(
        asService(db, "claim_workflow_chunk", {
          ...anchor,
          p_chunk_size: 1,
          p_lease_seconds: 60,
        }),
      ).resolves.toMatchObject({
        data: {
          outcome: "completed",
          next_request: { id: next.p_dispatch_request_id },
        },
      });
      const second = await claim(next);
      await expect(read(second, true)).resolves.toMatchObject({
        data: { row: { ordinal: 5 } },
      });
      await expect(
        settleWith(second, {
          ...filling(5),
          outcome: "kept",
          saved_with_kept: true,
        }),
      ).resolves.toMatchObject({
        data: { outcome: "recorded", completion: { next_request: null } },
      });
      await expect(date()).resolves.toEqual(once);

      const lines = await db.query(
        `select r.row_number,r.outcome,r.changed,r.captured_effects,i.reviewed_count,i.review_filled_in_count,i.review_kept_count,
        r.import_revision=q.import_revision as original_revision from public.imports_migration_held_reviews r
        join public.imports_migration_held_review_requests q using(tenant_id,environment,import_id,operation_id)
        join public.imports_migration_imports i on i.tenant_id=q.tenant_id and i.environment=q.environment and i.id=q.import_id
        where r.import_id=$1 order by r.row_number`,
        [s.id],
      );

      const common = {
        reviewed_count: 2,
        review_filled_in_count: 1,
        review_kept_count: 1,
        changed: true,
        captured_effects: null,
        original_revision: true,
      };

      expect(lines.rows).toEqual([
        { ...common, row_number: 3, outcome: "filled_in" },
        { ...common, row_number: 5, outcome: "kept" },
      ]);
    });

    it("rejects a made-up write on a no-change plan and sends an individual refusal to the next row", async () => {
      const { anchor } = await accepted();
      const first = await claim(anchor);
      await read(first, true);
      await expect(settleWith(first, filling(3))).resolves.toMatchObject({
        code: "22023",
      });
      await expect(settleWith(first, null, "invented")).resolves.toMatchObject({
        code: "22023",
      });

      const refused = await settleWith(
        first,
        null,
        "held_row_has_closed_column",
      );

      const next = secondOf(refused, anchor);
      await expect(read(await claim(next))).resolves.toMatchObject({
        data: { row: { ordinal: 5 } },
      });
    });

    it("discards a handed-out result when the reviewer loses Manage and expires the late releases", async () => {
      const { anchor, world, s, reviewer } = await accepted([3, 5], editable);
      const first = await claim(anchor);
      await read(first, true);
      await world.finishAt(s.id, new Date(Date.now() - 731 * 3_600_000));
      await giveImportRights(db, reviewer.userId, world.A, []);
      const refused = await read(first);
      expect(refused).toMatchObject({ data: { refusal: "authority_lost" } });
      expect(refused).not.toHaveProperty("data.row");
      await expect(settleWith(first, filling(3))).resolves.toMatchObject({
        data: { code: "authority_lost", completion: { next_request: null } },
      });

      const rows = await db.query(
        `select h.state,h.review_code,h.review_handed_out,i.expired_count,i.reviewed_count
          from public.imports_migration_held_rows h join public.imports_migration_imports i on i.id=h.import_id
          where h.import_id=$1 and h.review_request_id is not null`,
        [s.id],
      );

      expect(rows.rows).toEqual(
        Array.from({ length: 2 }, () => ({
          state: "expired",
          review_code: "authority_lost",
          review_handed_out: false,
          expired_count: 2,
          reviewed_count: 0,
        })),
      );
    });

    const stopArgs = (review: Review, caller = review.reviewer) => ({
      p_membership_id: caller.assignmentId,
      p_actor_user_id: caller.userId,
      p_import_id: review.s.id,
      p_request_id: review.request,
      p_plan_revision: 1,
    });

    const stop = (review: Review, caller = review.reviewer) =>
      asService(db, "stop_held_review", stopArgs(review, caller));

    const giveUp = (anchor: Review["anchor"], token: number | null) =>
      asService(db, "give_up_held_review", { ...anchor, p_held_token: token });

    it.each(["Stop", "settlement"])(
      "serializes Stop with settlement when %s gets the lock first",
      async (first) => {
        const review = await accepted([3, 5], editable);
        const fence = await claim(review.anchor);
        await expect(read(fence, true)).resolves.toMatchObject({
          data: { outcome: "found" },
        });

        const end: Step = (client) =>
          asServiceWithin(client, "stop_held_review", stopArgs(review));

        const finish: Step = (client) =>
          asServiceWithin(client, SETTLE, {
            ...fence,
            p_result: filling(3),
            p_code: null,
          });

        const [done, stopped] =
          first === "Stop"
            ? (await race(end, finish)).toReversed()
            : await race(finish, end);

        expect(stopped).toMatchObject({ data: { outcome: "recorded" } });
        expect(done).toMatchObject({
          data: {
            outcome: "recorded",
            completion: { result: { reviewed: 1 } },
          },
        });

        const stopFirst = first === "Stop";

        expect(done).toMatchObject({
          data: {
            completion: {
              ...(stopFirst && { next_request: null }),
            },
          },
        });

        const last = stopFirst ? review.anchor : secondOf(done, review.anchor);

        await expect(inspect(last)).resolves.toMatchObject({
          data: { outcome: stopFirst ? "completed" : "ended" },
        });

        await expect(
          review.world.heldReviews(review.s.id),
        ).resolves.toMatchObject([{ row_number: 3, outcome: "filled_in" }]);
        await expect(stop(review)).resolves.toMatchObject({
          data: { outcome: "existing" },
        });
      },
    );

    it.each(["Stop", "hand-out"])(
      "serializes Stop with hand-out when %s gets the lock first",
      async (first) => {
        const review = await accepted([3, 5], editable);
        const fence = await claim(review.anchor);

        const end: Step = (client) =>
          asServiceWithin(client, "stop_held_review", stopArgs(review));

        const start: Step = (client) =>
          asServiceWithin(client, READ, { ...fence, p_hand_out: true });

        const [work, stopped] =
          first === "Stop"
            ? (await race(end, start)).toReversed()
            : await race(start, end);

        expect(stopped).toMatchObject({ data: { outcome: "recorded" } });
        expect(work).toMatchObject({
          data: { outcome: first === "Stop" ? "ended" : "found" },
        });
        const result = await settleWith(fence, filling(3));

        const stopFirst = first === "Stop";

        expect(result).toMatchObject(
          stopFirst
            ? { data: { outcome: "ended" } }
            : {
                data: {
                  outcome: "recorded",
                  completion: { next_request: null },
                },
              },
        );
        await expect(
          review.world.heldReviews(review.s.id),
        ).resolves.toMatchObject(stopFirst ? [] : [{ row_number: 3 }]);
      },
    );

    it("rejects a stale settlement that waited for a renewed lease", async () => {
      const { anchor, s, world } = await accepted([3], editable);
      const fence = await claim(anchor);
      await expect(read(fence, true)).resolves.toMatchObject({
        data: { outcome: "found" },
      });
      await db.query(
        "update public.workflow_chunk_leases set lease_expires_at = clock_timestamp() where dispatch_request_id = $1",
        [anchor.p_dispatch_request_id],
      );

      const [renewed, stale] = await race(
        (client) =>
          asServiceWithin(client, "claim_workflow_chunk", {
            ...anchor,
            p_lease_seconds: 60,
            p_chunk_size: 1,
          }),
        (client) =>
          asServiceWithin(client, SETTLE, {
            ...fence,
            p_result: filling(3),
            p_code: null,
          }),
      );

      const replacement = {
        ...fence,
        p_fencing_token: fence.p_fencing_token + 1,
      };

      expect(renewed).toMatchObject({
        data: {
          outcome: "claimed",
          fencing_token: replacement.p_fencing_token,
        },
      });
      expect(stale).toMatchObject({ code: "55000" });
      await expect(world.heldReviews(s.id)).resolves.toEqual([]);
      await expect(read(replacement, true)).resolves.toMatchObject({
        data: { outcome: "found", was_handed_out: true },
      });
      await expect(settleWith(replacement, filling(3))).resolves.toMatchObject({
        data: { outcome: "recorded" },
      });
      await expect(world.heldReviews(s.id)).resolves.toMatchObject([
        { row_number: 3 },
      ]);
    });

    it("only the reviewer can stop, and a row already handed out finishes without a successor", async () => {
      const review = await accepted([3, 5], editable);
      const { anchor, world } = review;
      const first = await claim(anchor);
      const other = await world.addColleague(world.A);

      await expect(stop(review, other)).resolves.toMatchObject({
        data: { outcome: "held_row_not_found" },
      });
      await expect(read(first, true)).resolves.toMatchObject({
        data: { outcome: "found" },
      });
      await expect(stop(review)).resolves.toMatchObject({
        data: { outcome: "recorded" },
      });
      await expect(stop(review)).resolves.toMatchObject({
        data: { outcome: "existing" },
      });
      await expect(settleWith(first, filling(3))).resolves.toMatchObject({
        data: { outcome: "recorded", completion: { next_request: null } },
      });

      const result = await db.query(
        "select row_number, state, review_code from public.imports_migration_held_rows where import_id=$1 order by row_number",
        [review.s.id],
      );

      expect(result.rows).toEqual([
        { row_number: 3, state: "reviewed", review_code: null },
        { row_number: 5, state: "held", review_code: "stopped_by_person" },
      ]);
    });

    it("stopping before hand-out ends even claimed work", async () => {
      const review = await accepted();
      const first = await claim(review.anchor);

      await expect(stop(review)).resolves.toMatchObject({
        data: { outcome: "recorded" },
      });
      await expect(read(first, true)).resolves.toMatchObject({
        data: { outcome: "ended" },
      });
      await expect(
        giveUp(review.anchor, first.p_fencing_token),
      ).resolves.toMatchObject({ data: { outcome: "unchanged" } });
    });

    it("only the last holder can give up the review, once", async () => {
      const { anchor, s } = await accepted();
      const first = await claim(anchor);

      await read(first, true);
      await expect(giveUp(anchor, null)).resolves.toMatchObject({
        data: { outcome: "unchanged" },
      });
      await expect(
        giveUp(anchor, first.p_fencing_token + 1),
      ).resolves.toMatchObject({ data: { outcome: "unchanged" } });
      await expect(
        giveUp(anchor, first.p_fencing_token),
      ).resolves.toMatchObject({
        data: {
          outcome: "given_up",
          failure: { import_id: s.id, code: "repeated_failure" },
        },
      });
      await expect(
        giveUp(anchor, first.p_fencing_token),
      ).resolves.toMatchObject({ data: { outcome: "unchanged" } });
      await expect(read(first, true)).resolves.toMatchObject({ code: "55000" });

      const result = await db.query(
        "select review_code,review_handed_out from public.imports_migration_held_rows where import_id=$1",
        [s.id],
      );

      expect(result.rows).toEqual(
        Array.from({ length: 2 }, () => ({
          review_code: "repeated_failure",
          review_handed_out: false,
        })),
      );
    });

    it("the dead-letter scan gives up the exact review and reports one failure", async () => {
      const { anchor, s, world } = await accepted();

      await db.query(
        "update public.workflow_dispatch_requests set status = 'dead_letter', dead_letter_at = now(), lease_expires_at = null where id=$1",
        [anchor.p_dispatch_request_id],
      );
      await expect(
        asService(db, "list_given_up_import_starts", { p_limit: 100 }),
      ).resolves.toMatchObject({
        data: [
          { request_id: anchor.p_dispatch_request_id, tenant_id: world.A },
        ],
      });
      await expect(
        asService(db, "request_waiting_import", anchor),
      ).resolves.toMatchObject({
        data: {
          outcome: "nothing_to_request",
          failure: { import_id: s.id, code: "repeated_failure" },
        },
      });
      await expect(
        asService(db, "request_waiting_import", anchor),
      ).resolves.toMatchObject({ data: { outcome: "nothing_to_request" } });

      const replay = await asService(db, "request_waiting_import", anchor);

      expect(replay).not.toHaveProperty("data.failure");
    });

    const identity = ({ s }: Review, caller: Review["reviewer"]) => ({
      p_import_id: s.id,
      p_membership_id: caller.assignmentId,
      p_actor_user_id: caller.userId,
      p_plan_revision: 1,
    });

    const progress = (review: Review, caller = review.reviewer) =>
      asService(db, "read_held_review_status", identity(review, caller));

    const listing = (
      review: Review,
      caller = review.reviewer,
      row: number | null = null,
    ) =>
      asService(db, "read_held_import_rows", {
        ...identity(review, caller),
        p_row_number: row,
        p_after_row: 0,
        p_limit: 20,
      });

    it("only a free row gets preview data, and only its reviewer can read its work after the date", async () => {
      const review = await accepted([3]);
      const { anchor, world, request, s, reviewer } = review;
      const other = await world.addColleague(world.A);
      const listed = await listing(review);

      expect(listed).toMatchObject({
        data: {
          outcome: "found",
          rows: [
            { row: 3, own: true, open: true },
            {
              row: 5,
              own: false,
              open: false,
              prior_request_id: null,
              household_rows: 0,
              address_from_service: false,
            },
          ],
        },
      });
      expect(listed).toHaveProperty("data.use.fields");
      expect(listed).toHaveProperty("data.rows.1.effects");
      expect(listed).not.toHaveProperty("data.rows.0.effects");
      await expect(listing(review, other, 3)).resolves.toMatchObject({
        data: { rows: [{ row: 3, own: false, open: true }] },
      });
      await expect(progress(review, other)).resolves.toMatchObject({
        data: { request_id: null, rows: [] },
      });

      const fence = await claim(anchor);

      await world.finishAt(s.id, new Date(Date.now() - 731 * 3_600_000));
      await expect(listing(review)).resolves.toMatchObject({
        data: { rows: [] },
      });

      const after = await listing(review, reviewer, 5);

      expect(after).toMatchObject({
        data: { rows: [{ row: 5, state: "held" }] },
      });
      expect(after).not.toHaveProperty("data.rows.0.effects");
      await expect(progress(review)).resolves.toMatchObject({
        data: {
          request_id: request,
          rows: [{ row: 3, state: "held", code: null, outcome: null }],
        },
      });
      await read(fence, true);
      await expect(
        settleWith(fence, {
          ...filling(3),
          outcome: "no_change",
          changed: false,
        }),
      ).resolves.toMatchObject({ data: { outcome: "recorded" } });
      await expect(progress(review)).resolves.toMatchObject({
        data: {
          request_id: request,
          rows: [
            {
              row: 3,
              state: "reviewed",
              code: null,
              outcome: "no_change",
              saved_with_kept: false,
            },
          ],
        },
      });
    });

    it("keeps returned rows free to review without attributing their refusal to a new reviewer", async () => {
      const review = await accepted([3]);
      const other = await review.world.addColleague(review.world.A);

      await stop(review);
      await expect(progress(review)).resolves.toMatchObject({
        data: {
          request_id: review.request,
          rows: [{ row: 3, state: "held", code: "stopped_by_person" }],
        },
      });
      await expect(listing(review, other, 3)).resolves.toMatchObject({
        data: {
          rows: [
            {
              row: 3,
              prior_request_id: review.request,
              open: false,
              own: false,
              review_code: null,
            },
          ],
        },
      });
    });

    const reportRows = (
      review: Review,
      group: string | null,
      outcome: string | null = null,
    ) =>
      asService(db, "read_import_review_rows", {
        ...identity(review, review.reviewer),
        p_group: group,
        p_outcome: outcome,
        p_search: null,
        p_reason_code: null,
        p_problem_code: null,
        p_after_row: 0,
        p_limit: 100,
      });

    const reportRecords = (
      review: Review,
      group: string | null,
      outcome: string | null = null,
    ) =>
      asService(db, "read_import_review_records", {
        ...identity(review, review.reviewer),
        p_group: group,
        p_outcome: outcome,
      });

    const peopleSaved = ({ s, reviewer }: Review) =>
      asService(db, "read_import_people", {
        p_import_id: s.id,
        p_membership_id: reviewer.assignmentId,
        p_actor_user_id: reviewer.userId,
        p_after: null,
        p_limit: 100,
      });

    it.each(["filled_in", "kept"] as const)(
      "counts %s once, keeps incomplete reviews in the download and lists only changed people",
      async (outcome) => {
        const review = await accepted([3, 5], editable);
        const first = await claim(review.anchor);
        const group = outcome === "kept" ? "kept" : "fill_in";
        const id = recordIdOf("Held3x");

        await read(first, true);

        const saved = await settleWith(first, {
          ...filling(3),
          outcome,
          ...(outcome === "kept" && { saved_with_kept: true }),
        });

        const second = await claim(secondOf(saved, review.anchor));

        await read(second, true);
        await expect(
          settleWith(second, {
            ...filling(5),
            outcome: "not_filled_in",
            reason_code: "restriction_partly_saved",
            changed: false,
          }),
        ).resolves.toMatchObject({ data: { outcome: "recorded" } });
        await expect(reportRows(review, group, outcome)).resolves.toMatchObject(
          {
            data: {
              brought_in_count: 2,
              rows: [
                {
                  row: 3,
                  group,
                  brought_in: true,
                  record_id: id,
                  changes: editable,
                  left_out_in_review: false,
                },
              ],
            },
          },
        );
        await expect(
          reportRecords(review, group, outcome),
        ).resolves.toMatchObject({
          data: {
            brought_in_count: 2,
            records: [{ record_id: id, brought_in: true, rows: 1 }],
          },
        });
        await expect(reportRows(review, "held")).resolves.toMatchObject({
          data: { rows: [] },
        });
        await expect(reportRecords(review, "held")).resolves.toMatchObject({
          data: { records: [] },
        });

        const { s } = review;
        const kept = Number(outcome === "kept");
        await expect(readImport(s, s.id)).resolves.toMatchObject({
          plan: { groups: { held: 0, kept, fill_in: 2 - kept } },
          reviewSaved: true,
          broughtIn: 2,
          inReview: 2 - kept,
        });
        await expect(viewOf(s, s.id)).resolves.toMatchObject({
          outcomes: {
            written: 2,
            kept: 0,
            allKept: kept,
            filledIn: 1 - kept,
            notFilledIn: 1,
            inReview: 2 - kept,
          },
        });
        const listed = await listedIn(s, s.id, "fill_in");
        expect(listed.rows.map(({ notice }) => notice)).toEqual(
          Array.from({ length: 2 - kept }, () => "Reviewed"),
        );

        const download = z
          .object({
            data: z.object({
              rows: z.array(
                z.object({
                  row: z.number(),
                  group: z.string(),
                  brought_in: z.boolean(),
                  outcome_code: z.string().nullable(),
                }),
              ),
            }),
          })
          .parse(await reportRows(review, null, "did_not_come_in"));

        expect(download.data.rows.filter((item) => item.brought_in)).toEqual([
          {
            row: 5,
            group: "fill_in",
            brought_in: true,
            outcome_code: "restriction_partly_saved",
          },
        ]);

        const { data } = z
          .object({ data: z.object({ people: z.array(z.guid()) }) })
          .parse(await peopleSaved(review));

        expect(data.people).toContain(id);
        expect(data.people).not.toContain(recordIdOf("Held5x"));
      },
    );

    it("counts reviewed no-change rows without claiming a write or returning their match on the remaining hold", async () => {
      const review = await accepted([3]);
      const first = await claim(review.anchor);

      await read(first, true);
      await settleWith(first, {
        ...filling(3),
        outcome: "no_change",
        changed: false,
      });
      await expect(
        reportRows(review, "no_change", "no_change"),
      ).resolves.toMatchObject({
        data: {
          brought_in_count: 1,
          rows: [{ row: 3, brought_in: true, group: "no_change" }],
        },
      });
      await expect(reportRows(review, "held")).resolves.toMatchObject({
        data: { rows: [{ row: 5, brought_in: false, record_id: null }] },
      });
      await expect(readImport(review.s, review.s.id)).resolves.toMatchObject({
        plan: { groups: { held: 1, no_change: 1 } },
        broughtIn: 1,
        reviewSaved: false,
      });
      await expect(reportRecords(review, "held")).resolves.toMatchObject({
        data: { records: [{ record_id: null, brought_in: false, rows: 1 }] },
      });
    });

    const asking = async () => {
      const world = await makeWorld();
      await turnOn(world);
      const s = await finishedWithHeld(world);
      const people = knownPeople(s);
      giveLevel(s);
      const review = createHeldReview(s.ports);
      const page = await listHeld(s, s.id);

      expect(page).toMatchObject({
        outcome: "found",
        rows: [
          { row: 3, choices: ["bring_in", "leave_out"] },
          { row: 5, choices: ["bring_in", "leave_out"] },
        ],
      });

      const { rows: items } = z
        .object({
          rows: z.array(z.object({ row: z.number(), previewId: z.string() })),
        })
        .parse(page);

      const body = {
        importId: s.id,
        operationId: randomUUID(),
        planRevision: 1,
        items,
        choice: "bring_in",
      };

      const admitted = await review.bringIn(s.caller(), body);

      expect(admitted).toMatchObject({ outcome: "recorded" });

      const { job } = z
        .object({
          job: z.object({
            dispatchRequestId: z.guid(),
            subject: z.object({ id: z.guid() }),
          }),
        })
        .parse(admitted);

      await expect(review.bringIn(s.caller(), body)).resolves.toMatchObject({
        outcome: "existing",
      });

      return {
        s,
        world,
        people,
        review,
        requestId: job.subject.id,
        anchor: {
          p_expected_tenant_id: world.A,
          p_dispatch_request_id: job.dispatchRequestId,
        },
      };
    };

    it("reports a review and Stop only to its requester with current sight", async () => {
      const { s, people, requestId, review } = await asking();
      const open = { row: 3, state: "open", says: "Bringing in row 3…" };
      const next = { row: 5, state: "open", says: "Bringing in row 5…" };
      await expect(viewOf(s, s.id)).resolves.toMatchObject({
        ownReviews: [open, next],
        stopReviewId: requestId,
      });

      const hidden = await s.queries.readImport(s.caller(), s.id, {
        hidden: true,
      });

      expect(hidden).not.toHaveProperty("ownReviews");
      expect(hidden).not.toHaveProperty("stopReviewId");
      people.hide("Held3x", { sight: "alias", alias: "Protected 1" });
      const partial = await viewOf(s, s.id);
      expect(partial).toMatchObject({ ownReviews: [next] });
      expect(partial).not.toHaveProperty("stopReviewId");

      const stopWork = {
        importId: s.id,
        requestId,
        choice: "stop",
        planRevision: 1,
      };

      await expect(review.stop(s.caller(), stopWork)).resolves.toMatchObject({
        outcome: "refused",
        code: "held_row_not_found",
      });
      knownPeople(s);
      await expect(review.stop(s.caller(), stopWork)).resolves.toMatchObject({
        outcome: "recorded",
      });
      await expect(review.stop(s.caller(), stopWork)).resolves.toMatchObject({
        outcome: "existing",
      });
      const stopped = await viewOf(s, s.id);
      expect(stopped).toMatchObject({
        ownReviews: [
          {
            row: 3,
            state: "came_back",
            says: "Row 3 is still held. You stopped this review. Check the remaining rows before trying again.",
          },
          { row: 5, state: "came_back" },
        ],
      });
      expect(stopped).not.toHaveProperty("stopReviewId");
      await s.seat("Next reviewer");
      giveLevel(s);
      await expect(viewOf(s, s.id)).resolves.not.toHaveProperty("ownReviews");
    });

    it("keeps the latest own review after the deadline and distinguishes a write from a returned row", async () => {
      const { world, s, anchor, requestId } = await asking();
      await world.finishAt(s.id, new Date(Date.now() - 731 * 3_600_000));
      const before = await viewOf(s, s.id);
      expect(before).not.toHaveProperty("reviewsHeld");
      expect(before).toMatchObject({
        stopReviewId: requestId,
        reviewEnded: true,
      });
      const first = await claim(anchor);
      await read(first, true);
      const done = await settleWith(first, filling(3));
      const second = await claim(secondOf(done, anchor));
      await settleWith(second, null, "person_unavailable");
      const after = await viewOf(s, s.id);
      expect(after).toMatchObject({
        ownReviews: [
          { row: 3, state: "stored", says: "Row 3 is brought in." },
          { row: 5, state: "came_back" },
        ],
      });
      expect(after).not.toHaveProperty("stopReviewId");
    });
  },
);

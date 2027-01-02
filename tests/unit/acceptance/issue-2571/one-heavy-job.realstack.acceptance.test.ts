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

import {
  startWaitingImport,
  stopImport,
} from "../../../../packages/api/src/admin/imports-migration/import-job-records";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import {
  asService,
  asServiceWithin,
  databaseWorld,
  LEDGER,
} from "../issue-2547/database-world";
import { claimArgs, clientOf, drain } from "../issue-2547/harness";
import type { Answer } from "../issue-2547/harness";
import { change as changeSwitch } from "../issue-2552/harness";
import {
  readImport,
  stage,
  startCheck,
  target,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import { recordArgs } from "../issue-2557/job-scenarios";
import {
  addBatch,
  callAs,
  codeOf,
  committedRows,
  inOrder,
  realWorld,
  removeWorld,
  withoutTriggers,
} from "../issue-2557/real-world";
import type { Member, RealWorld, Step } from "../issue-2557/real-world";
import { recordIdOf } from "../issue-2561/people";
import { finishedWithHeld } from "../issue-2579/expiry-scenarios";
import { describeFiling } from "./filing-scenarios";
import { describeOneHeavyJob } from "./one-heavy-job-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const IMPORTS = "public.imports_migration_imports";
const FILE_ROWS = [3, 4, 6];

const REQUEST_ONLY = { anon: false, authenticated: false, service_role: true };

const recorded = (status: string) => ({
  data: { outcome: "recorded", import: { status } },
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2571: the migrate job supplies the admin database URL for one heavy job",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2571 one heavy job on a real database", () => {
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

  describeOneHeavyJob(
    "the shared scenarios",
    makeWorld,
    ({ A, B }) => databaseWorld(second, A, B).world,
  );
  describeFiling(makeWorld, db);

  const committed = async (client: pg.Client, step: Step) => {
    await client.query("begin");
    const answer = await step(client);
    await client.query("commit");

    return answer;
  };

  const race = async (one: Step, other: Step) =>
    await inOrder({ first, second, watcher: db }, one, other);

  const inTurn = async (isFirst: boolean, one: Step, other: Step) => {
    if (isFirst) {
      return await race(one, other);
    }

    const [late, early] = await race(other, one);

    return [early, late] as const;
  };

  const confirm =
    (member: Member, id: string, revision: number, plan = 1): Step =>
    async (client) =>
      await callAs(client, member, "confirm_data_import", {
        p_tenant_id: member.tenant,
        p_operation_id: randomUUID(),
        p_import_id: id,
        p_plan_revision: plan,
        p_expected_revision: revision,
        p_may_wait: true,
        p_left_out_fields: [],
      });

  const requestsOf = async (id: string) => {
    const { rows } = await db.query(
      `select id, context from ${LEDGER} where subject_id = $1 and subject_type = 'import' order by created_at`,
      [id],
    );

    return z.array(z.object({ id: z.string(), context: z.json() })).parse(rows);
  };

  const requestOf = async (id: string) => {
    const [request] = await requestsOf(id);

    if (request === undefined) {
      throw new Error("The import has no request");
    }

    return request.id;
  };

  const storedImport = async (id: string) => {
    const { rows } = await db.query(
      `select status, importing_stopped, started_at::text, finished_at is not null as finished from ${IMPORTS} where id = $1`,
      [id],
    );

    return z
      .object({
        status: z.string(),
        importing_stopped: z.string().nullable(),
        started_at: z.string().nullable(),
        finished: z.boolean(),
      })
      .parse(rows[0]);
  };

  const runningIn = async (tenant: string) => {
    const { rows } = await db.query(
      "select import_id, kind, started_by_name from tenant_guard.running_heavy_job($1)",
      [tenant],
    );

    return z.array(z.record(z.string(), z.json())).parse(rows);
  };

  const ministry = async (count: number) => {
    const world = await makeWorld();
    await turnOn(world);
    await turnOn(world, world.B);
    const s = stage(world);
    const reviewed: { id: string; press: Step }[] = [];
    const member = world.staffOf(world.A);

    for (let index = 0; index < count; index += 1) {
      const { id, revision } = await toReview(s);
      reviewed.push({ id, press: confirm(member, id, revision) });
    }

    const nothing = {
      id: "",
      press: async () => {
        await Promise.resolve();

        throw new Error("This import was not made");
      },
    };

    const [one = nothing, two = nothing, three = nothing] = reviewed;

    return { world, s, member, one, two, three };
  };

  const service =
    (name: string, args: JsonObject): Step =>
    async (client) =>
      await asServiceWithin(client, name, args);

  const lastRows = async (world: RealWorld, id: string): Promise<Step> => {
    const request = await requestOf(id);

    const claimed = z
      .object({ data: z.object({ fencing_token: z.number() }) })
      .parse(
        await world.work.rpc("claim_workflow_chunk", {
          ...claimArgs(world.A, request),
          p_chunk_size: 100,
        }),
      );

    await committed(
      db,
      service("read_import_chunk", {
        p_dispatch_request_id: request,
        p_fencing_token: claimed.data.fencing_token,
      }),
    );

    return service(
      "record_import_outcomes",
      recordArgs(
        request,
        claimed.data.fencing_token,
        FILE_ROWS.map((row) => ({
          row_number: row,
          outcome: "added",
          reason_code: null,
          added_record_id: randomUUID(),
        })),
      ),
    );
  };

  const firstImporter =
    (member: Member): Step =>
    async (client) => {
      await client.query("savepoint batch");

      try {
        return { data: await addBatch(client, member) };
      } catch (error) {
        await client.query("rollback to savepoint batch");

        return { code: codeOf(error), message: "" };
      }
    };

  const heldDecision = async (world: RealWorld) => {
    const { id } = await finishedWithHeld(world);
    const reviewer = world.assignmentOf(world.A);

    const who = {
      p_membership_id: reviewer.assignmentId,
      p_actor_user_id: reviewer.userId,
      p_import_id: id,
      p_plan_revision: 1,
    };

    return {
      open: service("bring_in_held_import_row", {
        ...who,
        p_operation_id: randomUUID(),
        p_probe: false,
        p_items: [
          {
            row_number: 3,
            record_id: recordIdOf("Held3x"),
            prior_request_id: null,
            changes: [],
            household_rows: 0,
            may_replace: false,
          },
        ],
      }),
      stop: (request: string) =>
        service("stop_held_review", { ...who, p_request_id: request }),
    };
  };

  const turnOfTwo = async (count = 2) => {
    const all = await ministry(count);
    await committed(db, all.one.press);
    await committed(db, all.two.press);
    await committed(db, await lastRows(all.world, all.one.id));

    const start = service("start_waiting_import", {
      p_expected_tenant_id: all.world.A,
      p_dispatch_request_id: await requestOf(all.two.id),
    });

    return { ...all, start };
  };

  describe("while the ministry lock is held", () => {
    const behindLock = async (
      tenant: string,
      action: Step,
      during: () => Promise<void>,
    ) => {
      await first.query("begin");
      await first.query(
        "select pg_advisory_xact_lock(hashtextextended('imports_active:' || $1::text, 0))",
        [tenant],
      );

      const answer = committed(second, action);

      try {
        await expect
          .poll(
            async () =>
              (
                await first.query(
                  "select 1 from pg_locks where not granted and locktype = 'advisory' and pg_backend_pid() = any(pg_blocking_pids(pid))",
                )
              ).rowCount,
          )
          .toBeGreaterThan(0);
        await during();
      } finally {
        await first.query("commit");
      }

      return await answer;
    };

    it("refuses a check that expires while Confirm waits", async () => {
      const { world, member, s, one } = await ministry(1);
      await startCheck(s, target(await readImport(s, one.id)));
      await db.query(
        `update ${IMPORTS} set checking_started_at = clock_timestamp() - interval '24 hours' + interval '3 seconds' where id = $1`,
        [one.id],
      );
      await drain(world.work, s.planJob, s.planBox);

      const current = await readImport(s, one.id);
      const press = confirm(member, one.id, current.revision, 2);

      await expect(
        behindLock(world.A, press, async () => {
          await db.query(
            `select pg_sleep(greatest(0, extract(epoch from (plan_started_at + interval '24 hours' - clock_timestamp())) + 0.1)) from ${IMPORTS} where id = $1`,
            [one.id],
          );
        }),
      ).resolves.toEqual({ data: { outcome: "check_out_of_date" } });
      await expect(readImport(s, one.id)).resolves.toMatchObject({
        status: "ready_to_review",
        confirmed: false,
      });
      await expect(requestsOf(one.id)).resolves.toEqual([]);
    });

    it("stops a waiting import whose check expires while its start waits", async () => {
      const { world, start, two } = await turnOfTwo();
      await db.query("begin");
      await withoutTriggers(db, [IMPORTS], async () => {
        await db.query(
          `update ${IMPORTS} set plan_started_at = clock_timestamp() - interval '24 hours' + interval '3 seconds' where id = $1`,
          [two.id],
        );
      });
      await db.query("commit");

      await expect(
        behindLock(world.A, start, async () => {
          await db.query(
            `select pg_sleep(greatest(0, extract(epoch from (plan_started_at + interval '24 hours' - clock_timestamp())) + 0.1)) from ${IMPORTS} where id = $1`,
            [two.id],
          );
        }),
      ).resolves.toMatchObject({ data: { outcome: "check_out_of_date" } });
      await expect(storedImport(two.id)).resolves.toMatchObject({
        status: "stopped",
        started_at: null,
      });
    });

    it.each(["Confirm", "queued start"])(
      "sees a switch turned off while %s waits",
      async (kind) => {
        const waiting = kind === "queued start";

        const {
          world: active,
          action,
          id,
        } = waiting
          ? await turnOfTwo().then(({ world, start, two }) => ({
              world,
              action: start,
              id: two.id,
            }))
          : await ministry(1).then(({ world, one }) => ({
              world,
              action: one.press,
              id: one.id,
            }));

        await expect(
          behindLock(active.A, action, async () => {
            await changeSwitch(active, active.A, "people_import", false);
          }),
        ).resolves.toMatchObject({ data: { outcome: "not_switched_on" } });
        await expect(storedImport(id)).resolves.toMatchObject({
          status: waiting ? "waiting_to_start" : "ready_to_review",
          started_at: null,
        });
      },
    );
  });

  it.each(["Confirm", "Cancel"])(
    "refuses %s when the assignment ends while it waits",
    async (kind) => {
      const { member, one } = await ministry(1);

      const press: Step =
        kind === "Confirm"
          ? one.press
          : async (client) =>
              await callAs(client, member, "end_data_import", {
                p_tenant_id: member.tenant,
                p_operation_id: randomUUID(),
                p_import_id: one.id,
                p_wish: "cancel",
              });

      await first.query("begin");
      await first.query(
        "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
        [member.assignment],
      );

      const answer = committed(second, press);

      try {
        await expect
          .poll(
            async () =>
              (
                await first.query(
                  "select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))",
                )
              ).rowCount,
          )
          .toBeGreaterThan(0);
      } finally {
        await first.query("commit");
        await answer;
      }

      await expect(answer).resolves.toMatchObject({ code: "42501" });
      await expect(storedImport(one.id)).resolves.toMatchObject({
        status: "ready_to_review",
      });
      await expect(requestsOf(one.id)).resolves.toEqual([]);
    },
  );

  describe("two at the same moment", () => {
    it.each([true, false])(
      "a held review and the first importer compete for the same place (review first %s)",
      async (reviewFirst) => {
        const { world, member } = await ministry(0);
        const decision = await heldDecision(world);

        const [review, added] = await inTurn(
          reviewFirst,
          decision.open,
          firstImporter(member),
        );

        expect(review).toMatchObject({
          data: { outcome: reviewFirst ? "recorded" : "other_import_running" },
        });
        expect("code" in added ? added.code : "").toBe(
          reviewFirst ? "55000" : "",
        );
        await expect(runningIn(world.A)).resolves.toEqual([
          { import_id: null, kind: null, started_by_name: null },
        ]);
      },
    );

    it.each([true, false])(
      "a held review and Resume compete for the same place (review first %s)",
      async (reviewFirst) => {
        const { world, member, one } = await ministry(1);
        const decision = await heldDecision(world);
        await committed(db, one.press);

        const stopped = await db.query(
          `update ${IMPORTS} set status='needs_attention', finished_at=now(), importing_stopped='authority_lost' where id=$1 returning revision`,
          [one.id],
        );

        const { revision } = z
          .object({ revision: z.number() })
          .parse(stopped.rows[0]);

        const resume: Step = (client) =>
          callAs(client, member, "resume_data_import", {
            p_tenant_id: world.A,
            p_operation_id: randomUUID(),
            p_import_id: one.id,
            p_expected_revision: revision,
            p_left_out_fields: [],
          });

        const [review, resumed] = await inTurn(
          reviewFirst,
          decision.open,
          resume,
        );

        expect(review).toMatchObject({
          data: { outcome: reviewFirst ? "recorded" : "other_import_running" },
        });
        expect(resumed).toMatchObject({
          data: { outcome: reviewFirst ? "other_import_running" : "recorded" },
        });
        await expect(runningIn(world.A)).resolves.toMatchObject([
          { import_id: reviewFirst ? null : one.id },
        ]);
      },
    );

    it("a held review waits for an earlier review and leaves the other import alone", async () => {
      const { world } = await ministry(0);
      const earlier = await heldDecision(world);
      const later = await heldDecision(world);

      await expect(race(earlier.open, later.open)).resolves.toMatchObject([
        { data: { outcome: "recorded" } },
        { data: { outcome: "other_import_running" } },
      ]);
      await expect(runningIn(world.A)).resolves.toHaveLength(1);
    });

    it("a held review cannot pass an older waiting import even after the running import finishes", async () => {
      const { world, one, two } = await ministry(2);
      const decision = await heldDecision(world);
      await committed(db, one.press);
      await committed(db, two.press);
      await committed(db, await lastRows(world, one.id));
      await expect(runningIn(world.A)).resolves.toEqual([]);
      await expect(committed(db, decision.open)).resolves.toMatchObject({
        data: { outcome: "other_import_running" },
      });
      await expect(storedImport(two.id)).resolves.toMatchObject({
        status: "waiting_to_start",
      });
    });

    it("a held review cannot pass an earlier Confirm", async () => {
      const { world, one } = await ministry(1);
      const decision = await heldDecision(world);

      await expect(race(one.press, decision.open)).resolves.toMatchObject([
        recorded("importing"),
        { data: { outcome: "other_import_running" } },
      ]);
      await expect(runningIn(world.A)).resolves.toMatchObject([
        { import_id: one.id },
      ]);
    });

    it("a held review keeps a later Confirm waiting without naming the reviewer, then releases it once", async () => {
      const { world, one } = await ministry(1);
      const decision = await heldDecision(world);
      const [review, saved] = await race(decision.open, one.press);

      expect(saved).toMatchObject(recorded("waiting_to_start"));
      await expect(runningIn(world.A)).resolves.toEqual([
        { import_id: null, kind: null, started_by_name: null },
      ]);

      const request = z
        .object({ data: z.object({ review_id: z.guid() }) })
        .parse(review).data.review_id;

      const start = service("start_waiting_import", {
        p_expected_tenant_id: world.A,
        p_dispatch_request_id: await requestOf(one.id),
      });

      await expect(committed(db, start)).resolves.toMatchObject({
        data: { outcome: "other_import_running" },
      });
      await expect(storedImport(one.id)).resolves.toMatchObject({
        status: "waiting_to_start",
        started_at: null,
      });
      await expect(race(decision.stop(request), start)).resolves.toMatchObject([
        { data: { outcome: "recorded" } },
        { data: { outcome: "started" } },
      ]);
      await expect(requestsOf(one.id)).resolves.toHaveLength(1);
      await expect(runningIn(world.A)).resolves.toMatchObject([
        { import_id: one.id },
      ]);
    });

    it("two imports are confirmed: one starts and the other waits", async () => {
      const { world, one, two } = await ministry(2);

      await expect(race(one.press, two.press)).resolves.toMatchObject([
        recorded("importing"),
        recorded("waiting_to_start"),
      ]);
      await expect(requestsOf(one.id)).resolves.toHaveLength(1);
      await expect(requestsOf(two.id)).resolves.toEqual([]);
      await expect(runningIn(world.A)).resolves.toMatchObject([
        { import_id: one.id },
      ]);

      const { rows } = await db.query(
        `select i.id, s.actor_id, u.samples, u.header_reads
           from ${IMPORTS} i
           join public.imports_migration_import_steps s
             on (s.tenant_id, s.environment, s.import_id) = (i.tenant_id, i.environment, i.id)
           join public.imports_migration_uploads u
             on (u.tenant_id, u.environment, u.import_id, u.id) = (i.tenant_id, i.environment, i.id, i.file_id)
          where i.tenant_id = $1 and i.id in ($2, $3) and s.step = 'import_confirmed'
          order by i.started_at nulls last`,
        [world.A, one.id, two.id],
      );

      expect(rows).toEqual(
        [one.id, two.id].map((id) => ({
          id,
          actor_id: world.staffOf(world.A).user,
          samples: null,
          header_reads: null,
        })),
      );
    });

    it.each([true, false])(
      "the end of an import and a new Confirm never leave a waiting import unasked (end first: %s)",
      async (endFirst) => {
        const { world, one, two } = await ministry(2);
        await committed(db, one.press);
        const end = await lastRows(world, one.id);

        await expect(inTurn(endFirst, end, two.press)).resolves.toMatchObject([
          { data: { outcome: "recorded", status: "done" } },
          recorded(endFirst ? "importing" : "waiting_to_start"),
        ]);
        await expect(requestsOf(two.id)).resolves.toHaveLength(1);
      },
    );

    it.each([true, false])(
      "the end of an import and a new Confirm: the older waiting import comes first (end first: %s)",
      async (endFirst) => {
        const { world, one, two, three } = await ministry(3);
        await committed(db, one.press);
        await committed(db, two.press);
        const end = await lastRows(world, one.id);

        await expect(inTurn(endFirst, end, three.press)).resolves.toMatchObject(
          [
            { data: { outcome: "recorded", status: "done" } },
            recorded("waiting_to_start"),
          ],
        );
        await expect(requestsOf(two.id)).resolves.toHaveLength(1);
        await expect(requestsOf(three.id)).resolves.toEqual([]);
        await expect(runningIn(world.A)).resolves.toEqual([]);
      },
    );

    it.each([true, false])(
      "the stop of an import and a new Confirm (stop first: %s)",
      async (stopFirst) => {
        const { world, one, two } = await ministry(2);
        await committed(db, one.press);

        const stop = service("stop_import_job", {
          p_expected_tenant_id: world.A,
          p_dispatch_request_id: await requestOf(one.id),
          p_code: "not_switched_on",
          p_only_waiting: false,
        });

        await expect(inTurn(stopFirst, stop, two.press)).resolves.toMatchObject(
          [
            { data: { outcome: "stopped" } },
            recorded(stopFirst ? "importing" : "waiting_to_start"),
          ],
        );
        await expect(requestsOf(two.id)).resolves.toHaveLength(1);
        await expect(storedImport(one.id)).resolves.toMatchObject({
          status: "needs_attention",
          importing_stopped: "not_switched_on",
          finished: true,
        });
      },
    );

    it("two start jobs of one import start it once", async () => {
      const { two, start } = await turnOfTwo();

      await expect(race(start, start)).resolves.toMatchObject([
        { data: { outcome: "started" } },
        { data: { outcome: "started" } },
      ]);

      const stored = await storedImport(two.id);

      expect(stored.status).toBe("importing");
      expect(stored.started_at).not.toBeNull();
      await committed(db, start);
      await expect(storedImport(two.id)).resolves.toEqual(stored);
    });

    it.each([true, false])(
      "the start of a waiting import and a new Confirm: the new one waits (start first: %s)",
      async (startFirst) => {
        const { world, two, three, start } = await turnOfTwo(3);

        await expect(
          inTurn(startFirst, start, three.press),
        ).resolves.toMatchObject([
          { data: { outcome: "started" } },
          recorded("waiting_to_start"),
        ]);
        await expect(runningIn(world.A)).resolves.toMatchObject([
          { import_id: two.id },
        ]);
      },
    );

    it.each([true, false])(
      "the start of a waiting import and of the first importer: only the first one starts (import first: %s)",
      async (importFirst) => {
        const { world, member, two, start } = await turnOfTwo();

        const [started, added] = await inTurn(
          importFirst,
          start,
          firstImporter(member),
        );

        expect(started).toMatchObject({
          data: { outcome: importFirst ? "started" : "other_import_running" },
        });
        expect("code" in added ? added.code : "").toBe(
          importFirst ? "55000" : "",
        );
        await expect(runningIn(world.A)).resolves.toHaveLength(1);
        await expect(storedImport(two.id)).resolves.toMatchObject({
          status: importFirst ? "importing" : "waiting_to_start",
        });
      },
    );

    it("two scans ask for a waiting import once", async () => {
      const { world, two } = await turnOfTwo();
      const givenUp = await requestOf(two.id);

      await db.query(
        `update ${LEDGER} set status = 'dead_letter', dead_letter_at = now(), lease_expires_at = null where id = $1`,
        [givenUp],
      );

      const ask = service("request_waiting_import", {
        p_expected_tenant_id: world.A,
        p_dispatch_request_id: givenUp,
      });

      await expect(race(ask, ask)).resolves.toMatchObject([
        { data: { outcome: "requested", request: { subject_id: two.id } } },
        { data: { outcome: "nothing_to_request" } },
      ]);
      await expect(requestsOf(two.id)).resolves.toHaveLength(2);
    });

    it("another ministry doesn't wait for a lock of this one", async () => {
      const { world, s, one } = await ministry(1);
      const neighbour = { ...s, caller: () => s.caller(world.B) };
      const { id, revision } = await toReview(neighbour);

      await first.query("begin");
      await expect(one.press(first)).resolves.toMatchObject(
        recorded("importing"),
      );
      await second.query("begin");
      await second.query("set local lock_timeout = '2s'");
      await expect(
        confirm(world.staffOf(world.B), id, revision)(second),
      ).resolves.toMatchObject(recorded("importing"));
      await second.query("commit");
      await first.query("commit");
    });
  });

  describe("what the database itself holds", () => {
    it("has room for one running import of a ministry", async () => {
      const { one, two } = await ministry(2);
      await committed(db, one.press);
      await committed(db, two.press);

      await expect(
        db.query(
          `update ${IMPORTS} set status = 'importing', started_at = now() where id = $1`,
          [two.id],
        ),
      ).rejects.toMatchObject({
        code: "23505",
        constraint: "imports_migration_imports_one_running",
      });
    });

    it("keeps the first importer out while a stopping import may still write", async () => {
      const { world, member, one } = await ministry(1);
      await committed(db, one.press);
      await lastRows(world, one.id);
      await expect(
        committed(
          db,
          service("stop_import_job", {
            p_expected_tenant_id: world.A,
            p_dispatch_request_id: await requestOf(one.id),
            p_code: "not_switched_on",
            p_only_waiting: false,
          }),
        ),
      ).resolves.toEqual({
        data: { outcome: "stopping", tenant_id: world.A },
      });

      await expect(addBatch(db, member)).rejects.toMatchObject({
        code: "55000",
        message: "people_import_running",
      });

      await world.work.expireLeases();
      await expect(addBatch(db, member)).rejects.toMatchObject({
        code: "55000",
        message: "people_import_running",
      });
      await db.query(
        `select tenant_guard.end_import(i, null, 0, false) from ${IMPORTS} i where id = $1`,
        [one.id],
      );
      await expect(addBatch(db, member)).resolves.toBeDefined();
    });

    it("moves a waiting import only on to importing or stopped, and never changes a stopped one", async () => {
      const { one, two } = await ministry(2);
      await committed(db, one.press);
      await committed(db, two.press);

      const refusedCode = async (change: string) => {
        await db.query("begin");

        try {
          await db.query(`update ${IMPORTS} set ${change} where id = $1`, [
            two.id,
          ]);

          return "";
        } catch (error) {
          return codeOf(error);
        } finally {
          await db.query("rollback");
        }
      };

      for (const change of [
        "status = 'done', started_at = now(), finished_at = now()",
        "status = 'ready_to_review'",
        "status = 'stopped', finished_at = now()",
        "importing_stopped = 'authority_lost'",
        "started_at = now()",
        "plan_sha256 = repeat('0', 64)",
      ]) {
        await expect(refusedCode(change), change).resolves.toBe("23514");
      }

      await db.query(
        `update ${IMPORTS} set status = 'stopped', finished_at = now(), importing_stopped = 'authority_lost' where id = $1`,
        [two.id],
      );

      for (const change of [
        "status = 'importing', started_at = now(), importing_stopped = null, finished_at = null",
        "importing_stopped = null",
        "updated_at = now() + interval '1 day'",
      ]) {
        await expect(refusedCode(change), change).resolves.toBe("23514");
      }
    });

    it("asks with identifiers only, once, in the transaction of the end", async () => {
      const { world, one, two } = await ministry(2);
      await committed(db, one.press);
      await committed(db, two.press);
      const end = await lastRows(world, one.id);

      await db.query("begin");
      await end(db);
      await expect(requestsOf(two.id)).resolves.toHaveLength(1);
      await db.query("rollback");
      await expect(requestsOf(two.id)).resolves.toEqual([]);

      await committed(db, end);
      await expect(requestsOf(two.id)).resolves.toMatchObject([
        {
          context: {
            planRevision: 1,
            chunk: 1,
            actorId: world.personOf(world.A),
          },
        },
      ]);

      const [request] = await requestsOf(two.id);

      expect(
        Object.keys(z.record(z.string(), z.json()).parse(request?.context)),
      ).toHaveLength(3);
    });
  });

  describe("the name of the person", () => {
    const waitsFor = async (member: Member, id: string) => {
      const { data } = z
        .object({
          data: z.object({ waits_for: z.record(z.string(), z.json()) }),
        })
        .parse(
          await callAs(db, member, "read_data_import", {
            p_tenant_id: member.tenant,
            p_import_id: id,
          }),
        );

      return data.waits_for;
    };

    it("is the name other staff screens show, and is held back for a restricted person", async () => {
      const { member, one, two } = await ministry(2);
      await committed(db, one.press);
      await committed(db, two.press);
      await db.query("begin");

      await expect(waitsFor(member, two.id)).resolves.toMatchObject({
        job: "import",
        kind: "people_import",
        started_by: null,
      });

      await db.query(
        "update public.profiles set display_name = 'Grace Field' where user_id = $1",
        [member.user],
      );
      await expect(waitsFor(member, two.id)).resolves.toMatchObject({
        started_by: "Grace Field",
      });

      const party = randomUUID();

      await db.query(
        "insert into public.parties (id, tenant_id, display_name, public_alias) values ($1, $2, 'Grace Field', 'Gee')",
        [party, member.tenant],
      );
      await db.query(
        "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')",
        [member.tenant, member.user, party],
      );

      for (const [level, name] of [
        ["standard", "Grace Field"],
        ["sensitive", "Grace Field"],
        ["restricted", null],
        ["high_risk", null],
      ]) {
        await db.query(
          "update public.parties set security_level = $2, security_level_source = 'manual' where id = $1",
          [party, level],
        );
        await expect(
          waitsFor(member, two.id),
          String(level),
        ).resolves.toMatchObject({ started_by: name });
      }
    });
  });

  describe("who may call what", () => {
    it("opens the start and the stop to the server's own work only", async () => {
      const { rows } = await db.query(
        `select n.nspname || '.' || p.proname as name,
                has_function_privilege('anon', p.oid, 'execute') as anon,
                has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
                has_function_privilege('service_role', p.oid, 'execute') as service_role
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where p.proname = any ($1) order by 1`,
        [
          [
            "import_still_files_duplicates",
            "list_given_up_import_starts",
            "ask_import_to_stop",
            "end_import",
            "read_waiting_import",
            "request_next_import",
            "request_waiting_import",
            "running_heavy_job",
            "start_waiting_import",
            "stop_import_job",
          ],
        ],
      );

      const nobody = { ...REQUEST_ONLY, service_role: false };

      expect(rows).toEqual([
        { name: "public.list_given_up_import_starts", ...REQUEST_ONLY },
        { name: "public.read_waiting_import", ...REQUEST_ONLY },
        { name: "public.request_waiting_import", ...REQUEST_ONLY },
        { name: "public.start_waiting_import", ...REQUEST_ONLY },
        { name: "public.stop_import_job", ...REQUEST_ONLY },
        { name: "tenant_guard.ask_import_to_stop", ...nobody },
        { name: "tenant_guard.end_import", ...nobody },
        { name: "tenant_guard.import_still_files_duplicates", ...nobody },
        { name: "tenant_guard.read_waiting_import", ...REQUEST_ONLY },
        { name: "tenant_guard.request_next_import", ...nobody },
        { name: "tenant_guard.request_waiting_import", ...REQUEST_ONLY },
        { name: "tenant_guard.running_heavy_job", ...nobody },
        { name: "tenant_guard.start_waiting_import", ...REQUEST_ONLY },
        { name: "tenant_guard.stop_import_job", ...REQUEST_ONLY },
      ]);
    });

    const waitingCommands = [
      ["read_waiting_import", {}],
      ["start_waiting_import", {}],
      ["stop_import_job", { p_code: "authority_lost", p_only_waiting: false }],
      ["request_waiting_import", {}],
    ] as const;

    it("cannot stop an import with another ministry's request", async () => {
      const { world, one } = await ministry(1);
      await committed(db, one.press);

      const before = await storedImport(one.id);

      const anchor = {
        tenantId: world.B,
        dispatchRequestId: await requestOf(one.id),
      };

      await expect
        .soft(stopImport(clientOf(world.work), anchor, "authority_lost"))
        .resolves.toBe("stopped");
      await expect(storedImport(one.id)).resolves.toEqual(before);
    });

    it("cannot start an import with another ministry's request", async () => {
      const { world, two } = await turnOfTwo();
      const before = await storedImport(two.id);

      const anchor = {
        tenantId: world.B,
        dispatchRequestId: await requestOf(two.id),
      };

      await expect
        .soft(startWaitingImport(clientOf(world.work), anchor))
        .resolves.toBe("refused");
      await expect(storedImport(two.id)).resolves.toEqual(before);
    });

    it("treats another ministry's request as unknown in every waiting command", async () => {
      const { world, two } = await turnOfTwo();
      const id = await requestOf(two.id);

      await db.query(
        `update ${LEDGER} set status = 'dead_letter', dead_letter_at = now(), lease_expires_at = null where id = $1`,
        [id],
      );

      const before = await world.recorded();

      for (const [name, more] of waitingCommands) {
        await expect(
          asService(db, name, {
            p_expected_tenant_id: world.B,
            p_dispatch_request_id: id,
            ...more,
          }),
          name,
        ).resolves.toEqual({ data: { outcome: "unknown_anchor" } });
      }

      await expect(world.recorded()).resolves.toEqual(before);
      await expect(requestsOf(two.id)).resolves.toHaveLength(1);
    });

    it("knows no request that doesn't exist, and leaves a check of rows alone", async () => {
      const { world, one } = await ministry(1);

      const { rows } = await db.query(
        `select id from ${LEDGER} where subject_id = $1 and subject_type = 'import_plan'`,
        [one.id],
      );

      const check = z.object({ id: z.string() }).parse(rows[0]).id;

      for (const [name, more] of waitingCommands) {
        const ask = async (request: string): Promise<Answer> =>
          await asService(db, name, {
            p_expected_tenant_id: world.A,
            p_dispatch_request_id: request,
            ...more,
          });

        await expect(ask(randomUUID()), name).resolves.toEqual({
          data: { outcome: "unknown_anchor" },
        });
        await expect(ask(check), name).resolves.toEqual({
          data: { outcome: "not_found" },
        });
      }

      await expect(runningIn(world.A)).resolves.toEqual([]);
    });
  });
});

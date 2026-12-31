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
  vi,
} from "vitest";
import { z } from "zod";

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { LEDGER } from "../issue-2547/database-world";
import { drainOwn, subjectOf } from "../issue-2547/harness";
import { change as changeSwitch } from "../issue-2552/harness";
import { stage, turnOn } from "../issue-2557/harness";
import {
  callAs,
  committedRows,
  inOrder,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { Member, RealWorld, Step } from "../issue-2557/real-world";
import { filingImport } from "../issue-2571/filing-scenarios";
import {
  committed,
  firstImporter,
  heldDecision,
  service,
} from "../issue-2571/steps";
import {
  IMPORTS,
  recordOf,
  REVERSALS,
  STEPS,
  TURNS,
} from "../issue-2586/stored-reversals";
import { migrationBody, stepsAfter } from "../issue-2674/harness";
import { valueOf } from "../issue-620/harness";
import {
  ask,
  blockerOf,
  confirmableImport,
  confirmableReversal,
  headOf,
  peopleWorker,
} from "./turns";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const MIGRATION = "20270357470400_al2598_heavy_jobs.sql";
const NOT_OPEN = { code: "55000", message: "imports: this turn is not open" };
const PAUSED_IMPORTER = { state: "paused", phase: "apply" };
const PAGE = 100;
const JOB_TYPES = new Set(["import", "import_reversal"]);

const HELPERS = [
  "first_waiting_job(uuid)",
  "heavy_blocker(uuid, text, uuid)",
  "hold_heavy_queue(uuid)",
  "import_waits_for(public.imports_migration_imports)",
  "open_job_turn(public.imports_migration_import_reversals)",
  "release_job_turn(public.imports_migration_job_turns, text)",
  "start_job_turn(public.imports_migration_job_turns)",
  "waiting_jobs(uuid)",
].map((name) => `tenant_guard.${name}`);

const said = (data: Json) => ({ data });

const answered = (outcome: string, more: JsonObject = {}) => ({
  data: { outcome, ...more },
});

const confirmed = (status: string) =>
  answered("recorded", { import: { status } });

const reviewOf = (answer: unknown) =>
  z.object({ data: z.object({ review_id: z.guid() }) }).parse(answer).data
    .review_id;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2598: the migrate job supplies the admin database URL for the queue",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2598 one queue for heavy jobs", () => {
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
    vi.restoreAllMocks();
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

  const press = async (step: Step) => await committed(db, step);

  const race = async (one: Step, other: Step) =>
    await inOrder({ first, second, watcher: db }, one, other);

  const inTurn = async (isFirst: boolean, one: Step, other: Step) => {
    if (isFirst) {
      return await race(one, other);
    }

    const [late, early] = await race(other, one);

    return [early, late] as const;
  };

  const emptyMinistry = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);
    await turnOn(world);
    await turnOn(world, world.B);

    return world;
  };

  const around = (world: RealWorld) => {
    const s = stage(world);
    const { A } = world;

    const requestsOf = async (id: string) =>
      (await world.work.requests()).filter(
        ({ subject_id: of, subject_type: type }) =>
          of === id && JOB_TYPES.has(type),
      );

    const lastRequest = async (id: string) => {
      const request = (await requestsOf(id)).at(-1);

      if (request === undefined) {
        throw new Error("This job has no request");
      }

      return request.id;
    };

    const die = async (request: string) => {
      await db.query(
        `update ${LEDGER} set status = 'dead_letter', dead_letter_at = now(), lease_expires_at = null where id = $1`,
        [request],
      );
      await world.work.expireLeases();
    };

    const running = async () => {
      const { rows } = await db.query(
        "select import_id, kind from tenant_guard.running_heavy_job($1)",
        [A],
      );

      return z
        .array(
          z.object({
            import_id: z.string().nullable(),
            kind: z.string().nullable(),
          }),
        )
        .parse(rows);
    };

    const turnsOf = async (id: string) =>
      await recordOf(db, TURNS, "job_id = $1 order by t.turn_no", [id]);

    const statusOf = async (id: string) =>
      await valueOf(
        db,
        `select to_jsonb(status) as value from ${IMPORTS} where id = $1`,
        [id],
      );

    const worker = peopleWorker(world, s);

    const ending = async (id: string) =>
      service("stop_import_job", {
        p_expected_tenant_id: A,
        p_dispatch_request_id: await lastRequest(id),
        p_code: "not_switched_on",
        p_only_waiting: false,
      });

    const writes = async (id: string) => {
      await expect(worker.written(id)).resolves.toBe(0);

      for (let rounds = 0; rounds < 3; rounds += 1) {
        await worker.round();
      }

      await expect(statusOf(id)).resolves.toBe("done");
      await expect(worker.written(id)).resolves.toBe(worker.whole);
    };

    return {
      world,
      s,
      A,
      member: world.staffOf(A),
      worker,
      ending,
      ends: async (id: string) => {
        await expect(press(await ending(id))).resolves.toMatchObject(
          answered("stopped"),
        );
      },
      writes,
      requestsOf,
      lastRequest,
      running,
      turnsOf,
      statusOf,
      die,
      reversal: async () => await confirmableReversal(db, world),
      people: async (tenant = A) => await confirmableImport(world, s, tenant),
      startOf: async (id: string) =>
        service("start_waiting_import", {
          p_expected_tenant_id: A,
          p_dispatch_request_id: await lastRequest(id),
        }),
      askFor: (request: string) =>
        service("request_waiting_import", {
          p_expected_tenant_id: A,
          p_dispatch_request_id: request,
        }),
      attemptOf: async (id: string) =>
        (await recordOf(db, REVERSALS, "reversal_id = $1", [id]))[0],
      runsAlone: async (id: string) => {
        await expect(running()).resolves.toEqual([
          { import_id: id, kind: "import_reversal" },
        ]);
      },
    };
  };

  const ministry = async () => around(await emptyMinistry());

  describe("what the helpers answer", () => {
    it("belong to the database and are open to the tenant role alone", async () => {
      const { rows } = await db.query(
        `select p.oid::regprocedure::text as name, p.proowner::regrole::text as owner, p.prosecdef as definer,
                array(select r.rolname::text from pg_roles r
                       where r.rolname in ('anon', 'authenticated', 'service_role', 'tenant_guard')
                         and has_function_privilege(r.oid, p.oid, 'execute')) as open_to
           from pg_proc p where p.oid = any ($1::regprocedure[]) order by 1`,
        [HELPERS],
      );

      expect(rows).toHaveLength(HELPERS.length);

      for (const row of rows) {
        expect(row).toMatchObject({
          owner: "postgres",
          definer: false,
          open_to: ["tenant_guard"],
        });
      }
    });

    it("name the job in front, and nothing for the job itself", async () => {
      const { A, world, member, people, reversal } = await ministry();
      const taken = await reversal();
      const [one, two] = [await people(), await people()];

      const front = async (type: string, id: string) =>
        await press(blockerOf(A, type, id));

      await expect(front("import", one.id)).resolves.toEqual(said(null));
      await expect(press(headOf(A))).resolves.toEqual(said(null));

      await press(one.confirm);
      await press(two.confirm);
      await expect(front("import", one.id)).resolves.toEqual(said(null));
      await expect(front("import", two.id)).resolves.toEqual(said("import"));
      await expect(front("import_reversal", taken.id)).resolves.toEqual(
        said("import"),
      );
      await expect(
        press(blockerOf(world.B, "import", randomUUID())),
      ).resolves.toEqual(said(null));
      await expect(press(headOf(A))).resolves.toMatchObject(
        said({
          job_type: "import",
          job_id: two.id,
          revision: 1,
          chunk: 1,
          profile_id: world.personOf(A),
        }),
      );

      await db.query("begin");
      await db.query(
        `update ${IMPORTS} set status = 'needs_attention', finished_at = now(), importing_stopped = 'authority_lost' where id = $1`,
        [one.id],
      );
      await expect(blockerOf(A, "import", two.id)(db)).resolves.toEqual(
        said(null),
      );
      await expect(
        blockerOf(A, "import_reversal", taken.id)(db),
      ).resolves.toEqual(said("older_job"));
      await firstImporter(member, PAUSED_IMPORTER)(db);
      await db.query("rollback");
    });

    it("open one turn for an attempt that runs", async () => {
      const { reversal, turnsOf, attemptOf, member, world, A } =
        await ministry();

      const taken = await reversal();
      const refused = { code: "55000" };

      await expect(press(taken.open)).resolves.toMatchObject(refused);
      await expect(press(taken.confirm)).resolves.toEqual(said("started"));
      await expect(press(taken.open)).resolves.toMatchObject(refused);
      await expect(turnsOf(taken.id)).resolves.toMatchObject([
        {
          tenant_id: A,
          import_id: taken.importId,
          turn_no: 1,
          kind: "import_reversal",
          generation: 2,
          first_chunk: 1,
          actor_profile: world.personOf(A),
          confirmed_user: member.user,
          released_at: null,
        },
      ]);
      await expect(attemptOf(taken.id)).resolves.toMatchObject({
        state: "running",
      });
    });

    it("start a turn once and give it back once", async () => {
      const { reversal, turnsOf, runsAlone, running } = await ministry();
      const taken = await reversal();
      await press(taken.confirm);
      const started = await turnsOf(taken.id);

      await expect(press(taken.begin)).resolves.toEqual(said("started"));
      await expect(turnsOf(taken.id)).resolves.toEqual(started);
      await runsAlone(taken.id);

      await expect(press(taken.stop)).resolves.toEqual(said("stopped"));
      await expect(running()).resolves.toEqual([]);
      const ended = await turnsOf(taken.id);
      expect(ended).toMatchObject([{ release_code: "stopped" }]);

      await expect(press(taken.release("failed"))).resolves.toEqual(NOT_OPEN);
      await expect(press(taken.begin)).resolves.toEqual(NOT_OPEN);
      await expect(turnsOf(taken.id)).resolves.toEqual(ended);

      await expect(press(taken.resume)).resolves.toEqual(said("started"));
      await expect(turnsOf(taken.id)).resolves.toMatchObject([
        { turn_no: 1, generation: 2 },
        { turn_no: 2, generation: 3, released_at: null },
      ]);
    });

    it("give back a turn that never started", async () => {
      const { reversal, people, turnsOf, writes } = await ministry();
      const taken = await reversal();
      const one = await people();
      await press(one.confirm);
      await expect(press(taken.confirm)).resolves.toEqual(said("waiting"));
      await expect(press(taken.release("paused"))).resolves.toEqual(
        said("released"),
      );
      await expect(turnsOf(taken.id)).resolves.toMatchObject([
        { started_at: null, release_code: "paused" },
      ]);
      await writes(one.id);
    });

    it("refuse a snapshot that cannot see who came before", async () => {
      const { A } = await ministry();
      await db.query("begin isolation level repeatable read");
      await expect(headOf(A)(db)).resolves.toMatchObject({ code: "25001" });
    });
  });

  describe("two at the same moment", () => {
    it("an import is confirmed first, and the reversal starts after it", async () => {
      const { reversal, people, writes, runsAlone } = await ministry();
      const taken = await reversal();
      const one = await people();

      await expect(race(one.confirm, taken.confirm)).resolves.toMatchObject([
        confirmed("importing"),
        said("waiting"),
      ]);
      await writes(one.id);
      await expect(press(taken.begin)).resolves.toEqual(said("started"));
      await runsAlone(taken.id);
    });

    it("a reversal is confirmed first, and the import starts after it", async () => {
      const { reversal, people, writes, runsAlone } = await ministry();
      const taken = await reversal();
      const one = await people();

      await expect(race(taken.confirm, one.confirm)).resolves.toMatchObject([
        said("started"),
        confirmed("waiting_to_start"),
      ]);
      await runsAlone(taken.id);
      await expect(press(taken.stop)).resolves.toEqual(said("stopped"));
      await writes(one.id);
    });

    it("two reversals are confirmed, and the second starts after the first", async () => {
      const { reversal, runsAlone, people, writes } = await ministry();
      const [one, two] = [await reversal(), await reversal()];
      const later = await people();

      await expect(race(one.confirm, two.confirm)).resolves.toEqual([
        said("started"),
        said("waiting"),
      ]);
      await expect(press(two.begin)).resolves.toEqual(said("waiting"));
      await press(later.confirm);
      await runsAlone(one.id);
      await expect(race(one.stop, two.begin)).resolves.toEqual([
        said("stopped"),
        said("started"),
      ]);
      await runsAlone(two.id);
      await press(two.stop);
      await writes(later.id);
    });

    it("two deliveries start one turn once", async () => {
      const { reversal, people, turnsOf, writes } = await ministry();
      const taken = await reversal();
      const one = await people();
      await press(one.confirm);
      await press(taken.confirm);
      await writes(one.id);

      await expect(race(taken.begin, taken.begin)).resolves.toEqual([
        said("started"),
        said("started"),
      ]);
      await expect(turnsOf(taken.id)).resolves.toHaveLength(1);
    });

    it.each([true, false])(
      "the end of a reversal and a new Confirm never leave an import unasked (end first: %s)",
      async (endFirst) => {
        const { reversal, people, requestsOf, writes } = await ministry();
        const taken = await reversal();
        const one = await people();
        await press(taken.confirm);

        await expect(
          inTurn(endFirst, taken.stop, one.confirm),
        ).resolves.toMatchObject([
          said("stopped"),
          confirmed(endFirst ? "importing" : "waiting_to_start"),
        ]);
        await expect(requestsOf(one.id)).resolves.toHaveLength(1);
        await writes(one.id);
      },
    );

    it.each([true, false])(
      "the end of an import and the Confirm of a reversal (end first: %s)",
      async (endFirst) => {
        const all = await ministry();
        const taken = await all.reversal();
        const one = await all.people();
        await press(one.confirm);

        await expect(
          inTurn(endFirst, await all.ending(one.id), taken.confirm),
        ).resolves.toMatchObject([
          answered("stopped"),
          said(endFirst ? "started" : "waiting"),
        ]);
        await expect(press(taken.begin)).resolves.toEqual(said("started"));
        await all.runsAlone(taken.id);
      },
    );

    it("the first importer comes first, and the reversal starts after it", async () => {
      const { reversal, member, world, A, runsAlone } = await ministry();
      const taken = await reversal();

      const [added, began] = await race(firstImporter(member), taken.confirm);

      expect(added).toHaveProperty("data");
      expect(began).toEqual(said("waiting"));
      await expect(press(taken.begin)).resolves.toEqual(said("waiting"));
      await world.endFirstImporter(A);
      await expect(press(taken.begin)).resolves.toEqual(said("started"));
      await runsAlone(taken.id);
    });

    it("a reversal comes first, and the first importer stays out until it ends", async () => {
      const { reversal, member, runsAlone } = await ministry();
      const taken = await reversal();

      const [began, added] = await race(taken.confirm, firstImporter(member));

      expect(began).toEqual(said("started"));
      expect(added).toMatchObject({ code: "55000" });
      await runsAlone(taken.id);
      await press(taken.stop);
      await expect(press(firstImporter(member))).resolves.toHaveProperty(
        "data",
      );
    });

    it("a paused first importer keeps a reversal waiting, and a waiting reversal keeps the first importer out", async () => {
      const { reversal, member, world, A, runsAlone, people } =
        await ministry();

      const taken = await reversal();
      const one = await people();
      await expect(
        press(firstImporter(member, PAUSED_IMPORTER)),
      ).resolves.toHaveProperty("data");
      await expect(press(taken.confirm)).resolves.toEqual(said("waiting"));
      await expect(press(blockerOf(A, "import", one.id))).resolves.toEqual(
        said("first_importer"),
      );
      await world.endFirstImporter(A);
      await expect(press(firstImporter(member))).resolves.toMatchObject({
        code: "55000",
      });
      await expect(press(taken.begin)).resolves.toEqual(said("started"));
      await runsAlone(taken.id);
    });

    it("a review of held rows comes first, and the reversal starts after it", async () => {
      const all = await ministry();
      const taken = await all.reversal();
      const decision = await heldDecision(all.world);
      const one = await all.people();

      const [review, began] = await race(decision.open, taken.confirm);

      expect(review).toMatchObject(answered("recorded"));
      expect(began).toEqual(said("waiting"));
      await expect(
        press(blockerOf(all.A, "import_reversal", taken.id)),
      ).resolves.toEqual(said("review"));
      await press(one.confirm);
      await press(decision.stop(reviewOf(review)));
      await expect(press(taken.begin)).resolves.toEqual(said("started"));
      await all.runsAlone(taken.id);
      await press(taken.stop);
      await all.writes(one.id);
    });

    it("a reversal comes first, and a review of held rows waits for its end", async () => {
      const all = await ministry();
      const taken = await all.reversal();
      const decision = await heldDecision(all.world);

      const [began, review] = await race(taken.confirm, decision.open);

      expect(began).toEqual(said("started"));
      expect(review).toMatchObject(answered("other_import_running"));
      await all.runsAlone(taken.id);
      await press(taken.stop);
      await expect(press(decision.open)).resolves.toMatchObject(
        answered("recorded"),
      );
    });

    it("a review cannot pass a reversal that waits", async () => {
      const all = await ministry();
      const taken = await all.reversal();
      const decision = await heldDecision(all.world);
      const one = await all.people();
      await press(one.confirm);
      await press(taken.confirm);
      await all.writes(one.id);

      await expect(press(decision.open)).resolves.toMatchObject(
        answered("other_import_running"),
      );
      await expect(press(taken.begin)).resolves.toEqual(said("started"));
      await all.runsAlone(taken.id);
    });

    it("a reversal waits until an import has filed its possible duplicates", async () => {
      const world = await emptyMinistry();
      const taken = await confirmableReversal(db, world);
      const filing = await filingImport(world);
      const file = filing.s.owners.fileDuplicates;
      const answers: unknown[] = [];

      vi.spyOn(filing.s.owners, "fileDuplicates").mockImplementationOnce(
        async (question) => {
          answers.push(
            await committed(second, taken.confirm),
            await committed(
              second,
              blockerOf(world.A, "import_reversal", taken.id),
            ),
          );

          return await file(question);
        },
      );
      await drainOwn(world.work, filing.oneRow, filing.box);
      expect(filing.box.events.map(subjectOf)).toContainEqual({
        type: "import_reversal",
        id: taken.id,
      });
      expect(answers).toEqual([said("waiting"), said("duplicate_filing")]);
      await expect(press(taken.begin)).resolves.toEqual(said("started"));
      await around(world).runsAlone(taken.id);
    });

    it("another ministry starts at once", async () => {
      const { reversal, people, world, writes } = await ministry();
      const taken = await reversal();
      const theirs = await people(world.B);
      const ours = await people();

      await first.query("begin");
      await expect(taken.confirm(first)).resolves.toEqual(said("started"));
      await second.query("begin");
      await second.query("set local lock_timeout = '2s'");
      await expect(theirs.confirm(second)).resolves.toMatchObject(
        confirmed("importing"),
      );
      await second.query("commit");
      await first.query("commit");
      await press(ours.confirm);
      await press(taken.stop);
      await writes(ours.id);
    });
  });

  describe("the order", () => {
    it("is the order of the Confirms, whatever kind of job it is", async () => {
      const all = await ministry();
      const [taken, last] = [await all.reversal(), await all.reversal()];
      const [one, two] = [await all.people(), await all.people()];

      await press(one.confirm);
      await expect(press(taken.confirm)).resolves.toEqual(said("waiting"));
      await expect(press(two.confirm)).resolves.toMatchObject(
        confirmed("waiting_to_start"),
      );
      await expect(press(last.confirm)).resolves.toEqual(said("waiting"));

      await all.ends(one.id);
      await expect(all.requestsOf(two.id)).resolves.toEqual([]);
      await expect(press(last.begin)).resolves.toEqual(said("waiting"));
      await expect(press(taken.begin)).resolves.toEqual(said("started"));
      await press(taken.stop);
      await expect(press(last.begin)).resolves.toEqual(said("waiting"));
      await expect(press(blockerOf(all.A, "import", two.id))).resolves.toEqual(
        said(null),
      );
      await all.writes(two.id);
      await expect(press(last.begin)).resolves.toEqual(said("started"));
      await all.runsAlone(last.id);
    });

    it("sends an import that is taken up again behind the ones that wait", async () => {
      const all = await ministry();
      const taken = await all.reversal();
      const [one, two] = [await all.people(), await all.people()];
      await press(one.confirm);
      await press(taken.confirm);

      const { rows } = await db.query(
        `update ${IMPORTS} set status = 'needs_attention', finished_at = now(), importing_stopped = 'authority_lost' where id = $1 returning revision`,
        [one.id],
      );

      const { revision } = z.object({ revision: z.number() }).parse(rows[0]);

      const resume = async () =>
        await press(
          async (client) =>
            await callAs(client, all.member, "resume_data_import", {
              p_tenant_id: all.A,
              p_operation_id: randomUUID(),
              p_import_id: one.id,
              p_expected_revision: revision,
              p_left_out_fields: [],
            }),
        );

      await expect(resume()).resolves.toMatchObject(
        answered("other_import_running"),
      );
      await expect(press(taken.begin)).resolves.toEqual(said("started"));
      await expect(resume()).resolves.toMatchObject(
        answered("other_import_running"),
      );
      await press(two.confirm);
      await press(taken.stop);
      await all.writes(two.id);
      await expect(resume()).resolves.toMatchObject(answered("recorded"));
    });
  });

  describe("nothing stays behind a job that cannot start", () => {
    const behindOne = async () => {
      const all = await ministry();
      const taken = await all.reversal();
      const [one, two] = [await all.people(), await all.people()];
      await press(one.confirm);

      return { ...all, taken, one, two };
    };

    it("lets a reversal pass an import of a kind that is switched off, and never asks for that kind itself", async () => {
      const all = await behindOne();
      await press(all.two.confirm);
      await press(all.taken.confirm);
      await all.ends(all.one.id);
      await expect(all.requestsOf(all.two.id)).resolves.toHaveLength(1);
      await changeSwitch(all.world, all.A, "people_import", false);

      await expect(press(await all.startOf(all.two.id))).resolves.toMatchObject(
        answered("not_switched_on"),
      );
      await expect(press(all.taken.begin)).resolves.toEqual(said("started"));
      await all.runsAlone(all.taken.id);
      await press(all.taken.stop);
      await expect(all.statusOf(all.two.id)).resolves.toBe("waiting_to_start");
      await all.worker.round();
      await expect(all.statusOf(all.two.id)).resolves.toBe("waiting_to_start");

      await changeSwitch(all.world, all.A, "people_import", true);
      await all.writes(all.two.id);
    });

    it("goes on when the check of the first one is out of date", async () => {
      const all = await behindOne();
      const three = await all.people();
      await press(all.two.confirm);
      await press(all.taken.confirm);
      await press(three.confirm);
      await all.world.agePlan(all.two.id, 25);
      await all.ends(all.one.id);

      await all.worker.round();
      await expect(all.statusOf(all.two.id)).resolves.toBe("stopped");
      await expect(press(all.taken.begin)).resolves.toEqual(said("started"));
      await press(all.taken.stop);
      await all.writes(three.id);
      await expect(all.worker.written(all.two.id)).resolves.toBe(0);
    });

    it.each([
      [
        "may no longer import",
        "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
      ],
      [
        "has no account any more",
        "with gone as (delete from authz.memberships where id = $1 returning user_id) delete from auth.users where id in (select user_id from gone)",
      ],
    ])("goes on when the person of the first one %s", async (_, loss) => {
      const all = await behindOne();
      await press(all.two.confirm);
      const { assignment } = all.member;
      await all.s.handToColleague();
      const three = await all.people();
      await press(all.taken.confirm);
      await press(three.confirm);
      await all.ends(all.one.id);
      await db.query(loss, [assignment]);

      await all.worker.round();
      await expect(all.statusOf(all.two.id)).resolves.toBe("stopped");
      await expect(press(all.taken.begin)).resolves.toEqual(said("started"));
      await press(all.taken.stop);
      await all.writes(three.id);
      await expect(all.worker.written(all.two.id)).resolves.toBe(0);
    });

    it("goes on when a send was lost", async () => {
      const all = await behindOne();
      await press(all.taken.confirm);
      await press(all.two.confirm);
      await all.ends(all.one.id);
      await press(all.taken.begin);
      await press(all.taken.stop);
      await expect(all.requestsOf(all.two.id)).resolves.toMatchObject([
        { status: "pending" },
      ]);
      await all.writes(all.two.id);
    });

    it("gives a reversal up whose request died before a worker took it, and goes on", async () => {
      const all = await behindOne();
      await press(all.taken.confirm);
      await press(all.two.confirm);
      await all.ends(all.one.id);
      const request = await all.lastRequest(all.taken.id);
      await all.die(request);

      await db.query("begin");
      await expect(all.askFor(request)(db)).resolves.toMatchObject(
        answered("requested"),
      );
      await db.query("rollback");
      await expect(all.attemptOf(all.taken.id)).resolves.toMatchObject({
        state: "running",
      });

      await expect(press(all.askFor(request))).resolves.toEqual({
        data: {
          outcome: "requested",
          tenant_id: all.A,
          failure: {
            import_id: all.taken.importId,
            reversal_id: all.taken.id,
            code: "repeated_failure",
          },
          request: expect.objectContaining({
            subject_type: "import",
            subject_id: all.two.id,
          }) as unknown,
        },
      });
      await expect(all.attemptOf(all.taken.id)).resolves.toMatchObject({
        state: "failed",
        cause: "repeated_failure",
        generation: 2,
      });
      await expect(all.turnsOf(all.taken.id)).resolves.toMatchObject([
        { started_at: null, release_code: "failed" },
      ]);
      await expect(
        recordOf(db, STEPS, "reversal_id = $1 order by t.seq desc limit 1", [
          all.taken.id,
        ]),
      ).resolves.toMatchObject([
        {
          step: "failed",
          result: "failed",
          cause: "repeated_failure",
          actor_id: all.member.user,
        },
      ]);

      await expect(press(all.askFor(request))).resolves.toMatchObject(
        answered("nothing_to_request"),
      );
      await all.writes(all.two.id);
      await expect(press(all.taken.resume)).resolves.toEqual(said("started"));
    });

    it("gives a reversal up while another job runs, and leaves that job alone", async () => {
      const all = await behindOne();
      await press(all.taken.confirm);
      await press(all.two.confirm);
      const request = await all.lastRequest(all.taken.id);
      await all.die(request);

      await expect(press(all.askFor(request))).resolves.toMatchObject(
        answered("nothing_to_request", {
          failure: { reversal_id: all.taken.id },
        }),
      );
      await expect(all.running()).resolves.toMatchObject([
        { import_id: all.one.id },
      ]);
      await all.writes(all.one.id);
      await expect(all.worker.written(all.two.id)).resolves.toBe(
        all.worker.whole,
      );
    });

    it("settles two dead requests of one ministry in one scan", async () => {
      const all = await behindOne();
      const other = await all.people();
      await press(all.two.confirm);
      await press(all.taken.confirm);
      await press(other.confirm);
      await all.ends(all.one.id);

      for (const id of [all.two.id, all.taken.id]) {
        await all.die(await all.lastRequest(id));
      }

      await all.writes(all.two.id);
      await expect(all.attemptOf(all.taken.id)).resolves.toMatchObject({
        state: "failed",
      });
      await expect(all.worker.written(other.id)).resolves.toBe(
        all.worker.whole,
      );
    });

    it("leaves a reversal alone when an older request of it dies", async () => {
      const all = await behindOne();
      await all.writes(all.one.id);
      await press(all.taken.confirm);
      const older = await all.lastRequest(all.taken.id);
      await press(all.taken.stop);
      await press(all.taken.resume);
      await press(all.two.confirm);
      await all.die(older);
      const before = await all.attemptOf(all.taken.id);

      await expect(press(all.askFor(older))).resolves.toEqual(
        answered("nothing_to_request", { tenant_id: all.A }),
      );
      await expect(all.attemptOf(all.taken.id)).resolves.toEqual(before);
      await expect(
        press(
          ask(
            all.A,
            `select to_jsonb(tenant_guard.start_job_turn(t)) as answer from ${TURNS} t where job_id = $1 and turn_no = 1`,
            [all.taken.id],
          ),
        ),
      ).resolves.toEqual(NOT_OPEN);
      await all.runsAlone(all.taken.id);
      await press(all.taken.stop);
      await all.writes(all.two.id);
    });

    it("asks once when a scan, a delivery and a Confirm meet", async () => {
      const all = await behindOne();
      const three = await all.people();
      await press(all.two.confirm);
      await all.ends(all.one.id);
      const request = await all.lastRequest(all.two.id);
      await all.die(request);

      await expect(
        race(all.askFor(request), three.confirm),
      ).resolves.toMatchObject([
        answered("requested", { request: { subject_id: all.two.id } }),
        confirmed("waiting_to_start"),
      ]);
      const start = await all.startOf(all.two.id);
      await expect(race(start, all.askFor(request))).resolves.toMatchObject([
        answered("started"),
        answered("nothing_to_request"),
      ]);
      await expect(all.requestsOf(all.two.id)).resolves.toHaveLength(2);
      await all.writes(all.two.id);
      await expect(all.worker.written(three.id)).resolves.toBe(
        all.worker.whole,
      );
    });
  });

  describe("the requests that nobody sends any more", () => {
    const listed = async (limit = PAGE) =>
      z
        .array(z.object({ tenant_id: z.guid(), request_id: z.guid() }))
        .parse(
          await valueOf(
            db,
            "select public.list_given_up_import_starts($1) as value",
            [limit],
          ),
        );

    const halfAnHourLater = async () => {
      const text = z
        .string()
        .parse(
          await valueOf(
            db,
            "select to_jsonb(pg_get_functiondef('public.list_given_up_import_starts(integer)'::regprocedure)) as value",
          ),
        );

      await db.query(
        text.replaceAll(
          "pg_catalog.now()",
          "(pg_catalog.now() + interval '30 minutes')",
        ),
      );
    };

    const dead = async (
      tenant: string,
      type: string,
      count: number,
      days = 0,
    ) => {
      const { rows } = await db.query(
        `insert into ${LEDGER} (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key,
                                status, dead_letter_at, context)
         select $1, 'imports-migration', 'workflows/chunk.requested', $2, gen_random_uuid()::text,
                gen_random_uuid()::text, 'dead_letter', now() - make_interval(days => $4),
                '{"planRevision": 1, "chunk": 1}'
           from generate_series(1, $3) returning id`,
        [tenant, type, count, days],
      );

      return z
        .array(z.object({ id: z.guid() }))
        .parse(rows)
        .map(({ id }) => id);
    };

    it("are listed for every job of every ministry, a page at a time", async () => {
      const world = await emptyMinistry();
      await db.query("begin");
      const before = await listed();

      const ids = [
        ...(await dead(world.A, "import", 90)),
        ...(await dead(world.A, "import_reversal", 30)),
        ...(await dead(world.B, "import", 30)),
      ];

      const one = (await listed()).map(({ request_id: id }) => id);
      await halfAnHourLater();
      const two = (await listed()).map(({ request_id: id }) => id);

      expect(before).toEqual([]);
      expect(one).toHaveLength(PAGE);
      expect(two).toHaveLength(PAGE);
      expect(new Set([...one, ...two])).toEqual(new Set(ids));
      await expect(listed(0)).resolves.toEqual([]);
      await expect(listed(1000)).resolves.toHaveLength(PAGE);
    });

    it("keep a reversal for good, and an import for thirty days", async () => {
      const world = await emptyMinistry();
      await db.query("begin");
      await dead(world.A, "import", 1, 31);
      const [kept = ""] = await dead(world.A, "import_reversal", 1, 31);

      await expect(listed()).resolves.toEqual([
        { tenant_id: world.A, request_id: kept },
      ]);
      await db.query(
        `insert into ${LEDGER} (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context, created_at)
         select tenant_id, product_area, workflow_name, subject_type, subject_id, 'newer', context, created_at + interval '1 second'
           from ${LEDGER} where id = $1`,
        [kept],
      );
      await expect(listed()).resolves.toEqual([]);
    });
  });

  describe("what a waiting import tells its reader", () => {
    const waitsFor = async (member: Member, id: string) => {
      const answer = z
        .object({
          data: z.object({ waits_for: z.record(z.string(), z.json()) }),
        })
        .parse(
          await press(
            async (client) =>
              await callAs(client, member, "read_data_import", {
                p_tenant_id: member.tenant,
                p_import_id: id,
              }),
          ),
        );

      return answer.data.waits_for;
    };

    it("is the job in front, its person and its start, and nothing that finds it", async () => {
      const all = await ministry();
      const [taken, next] = [await all.reversal(), await all.reversal()];
      const [one, two] = [await all.people(), await all.people()];
      await db.query(
        "update public.profiles set display_name = 'Grace Field' where user_id = $1",
        [all.member.user],
      );
      await press(taken.confirm);
      await press(next.confirm);
      await press(one.confirm);

      const told = await waitsFor(all.member, one.id);

      expect(told).toEqual({
        job: "older_import",
        in_front: "import_reversal",
        kind: null,
        started_at: expect.any(String) as unknown,
        started_by: "Grace Field",
      });
      expect(JSON.stringify(told)).not.toMatch(
        new RegExp([taken.id, taken.importId, next.id].join("|")),
      );

      await press(taken.stop);
      await expect(waitsFor(all.member, one.id)).resolves.toEqual({
        job: "older_import",
        in_front: "import_reversal",
        kind: null,
        started_at: null,
        started_by: null,
      });

      await press(next.stop);
      await press(two.confirm);
      await expect(waitsFor(all.member, two.id)).resolves.toMatchObject({
        job: "older_import",
        in_front: "older_job",
        started_by: null,
      });
      await press(await all.startOf(one.id));
      await expect(waitsFor(all.member, two.id)).resolves.toMatchObject({
        job: "import",
        in_front: "import",
        kind: "people_import",
        started_by: "Grace Field",
      });
      await all.writes(one.id);
      await expect(all.worker.written(two.id)).resolves.toBe(all.worker.whole);
    });

    it("names neither the review nor the first importer", async () => {
      const all = await ministry();
      const decision = await heldDecision(all.world);
      const one = await all.people();
      const nobody = { kind: null, started_at: null, started_by: null };

      const review = reviewOf(await press(decision.open));

      await press(one.confirm);
      await expect(waitsFor(all.member, one.id)).resolves.toEqual({
        job: "older_import",
        in_front: "review",
        ...nobody,
      });

      await press(decision.stop(review));
      await all.writes(one.id);
    });
  });

  describe("the way back", () => {
    const installed = async () =>
      await valueOf(
        db,
        `select jsonb_object_agg(p.oid::regprocedure::text, jsonb_build_array(
                  p.proowner::regrole::text, p.proacl::text, p.prosecdef, md5(p.prosrc), obj_description(p.oid)))
                as value
           from pg_proc p where p.pronamespace = any ('{tenant_guard,private,public}'::regnamespace[])
            and p.prokind = 'f'`,
      );

    const steps = () => {
      const { back, forward } = stepsAfter(MIGRATION);
      const folder = "supabase/migrations";

      return {
        back: `${back}\n${migrationBody(`${folder}/rollback_${MIGRATION}`)}`,
        forward: `${migrationBody(`${folder}/${MIGRATION}`)}\n${forward}`,
      };
    };

    it("takes the queue away, and the way forward gives the same again", async () => {
      await db.query("begin");
      await db.query("set local search_path = ''");
      const now = await installed();
      await db.query(steps().back);
      const before = JSON.stringify(await installed());

      for (const name of [
        "heavy_blocker",
        "waiting_job",
        "open_job_turn",
        "start_job_turn",
        "release_job_turn",
        "hold_heavy_queue",
        "import_waits_for",
      ]) {
        expect(before).not.toContain(name);
      }

      await db.query(steps().forward);
      await expect(installed()).resolves.toEqual(now);
    });

    it("is closed once a reversal was confirmed", async () => {
      const { reversal } = await ministry();
      const taken = await reversal();
      await press(taken.confirm);
      await press(taken.stop);
      await db.query("begin");
      await expect(db.query(steps().back)).rejects.toMatchObject({
        code: "55000",
      });
    });
  });
});

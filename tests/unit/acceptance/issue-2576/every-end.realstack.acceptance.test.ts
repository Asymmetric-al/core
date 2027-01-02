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

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { giveImportRights } from "../issue-2543/import-rights";
import {
  asService,
  asServiceWithin,
  LEDGER,
} from "../issue-2547/database-world";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { REGISTRY } from "../issue-2552/harness";
import {
  claimArgs,
  deliver,
  drain,
  outbox,
  recover,
} from "../issue-2547/harness";
import {
  checkRows,
  FILE,
  MATCHES,
  pressConfirm,
  readImport,
  readSentFile,
  readWith,
  saved,
  sendFile,
  stage,
  start as startImport,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import { recordArgs } from "../issue-2557/job-scenarios";
import {
  callAs,
  codeOf,
  committedRows,
  inOrder,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { Member, RealWorld, Step } from "../issue-2557/real-world";
import { csv, knownPeople } from "../issue-2568/known-people";
import { describeEveryEnd } from "./every-end-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const IMPORTS = "public.imports_migration_imports";
const ROWS = "public.imports_migration_staged_rows";
const LEASES = "public.workflow_chunk_leases";
const FILE_ROWS = [3, 4, 6];

const answered = (outcome: string) => ({ data: { outcome } });

const recorded = (status: string) => ({
  data: { outcome: "recorded", import: { status } },
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2576: the migrate job supplies the admin database URL for the ends of an import",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2576 every end on a real database", () => {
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

  describeEveryEnd("the shared scenarios", makeWorld);

  const committed = async (step: Step) => {
    await db.query("begin");
    const answer = await step(db);
    await db.query("commit");

    return answer;
  };

  const inTurn = async (isFirst: boolean, one: Step, other: Step) => {
    const clients = { first, second, watcher: db };

    if (isFirst) {
      return await inOrder(clients, one, other);
    }

    const [late, early] = await inOrder(clients, other, one);

    return [early, late] as const;
  };

  const press =
    (
      member: Member,
      id: string,
      wish: string,
      operationId = randomUUID(),
    ): Step =>
    async (client) =>
      await callAs(client, member, "end_data_import", {
        p_tenant_id: member.tenant,
        p_operation_id: operationId,
        p_import_id: id,
        p_wish: wish,
      });

  const service =
    (name: string, args: JsonObject): Step =>
    async (client) =>
      await asServiceWithin(client, name, args);

  const storedImport = async (id: string) => {
    const { rows } = await db.query(
      `select status, importing_stopped as reason, handed_out_to, finished_at is not null as finished from ${IMPORTS} where id = $1`,
      [id],
    );

    return z.record(z.string(), z.json()).parse(rows[0]);
  };

  const requestsOf = async (id: string) => {
    const { rows } = await db.query(
      `select id from ${LEDGER} where subject_id = $1 and subject_type = 'import' order by created_at`,
      [id],
    );

    return z.array(z.object({ id: z.string() })).parse(rows);
  };

  const requestOf = async (id: string, batch = 1) => {
    const request = (await requestsOf(id))[batch - 1];

    if (request === undefined) {
      throw new Error("The import has no request");
    }

    return request.id;
  };

  const confirming =
    (
      member: Member,
      { id, revision }: { readonly id: string; readonly revision: number },
      omitted: (number | string | null)[] = [],
      operationId = randomUUID(),
    ): Step =>
    async (client) =>
      await callAs(client, member, "confirm_data_import", {
        p_tenant_id: member.tenant,
        p_operation_id: operationId,
        p_import_id: id,
        p_plan_revision: 1,
        p_expected_revision: revision,
        p_may_wait: true,
        p_left_out_fields: [],
        p_omitted_rows: omitted,
      });

  const running = async (count = 1) => {
    const world = await makeWorld();
    await turnOn(world);
    const s = stage(world);
    const member = world.staffOf(world.A);
    const ids: string[] = [];

    for (let index = 0; index < count; index += 1) {
      const { id, revision } = await toReview(s);
      await committed(confirming(member, { id, revision }));
      ids.push(id);
    }

    const [one = "", two = ""] = ids;

    return { world, member, one, two };
  };

  it("closes old deliveries even when the same person goes on", async () => {
    const { world, one } = await running();
    const s = stage(world);
    const original = await requestOf(one);

    await db.query(
      `update ${IMPORTS} set status='needs_attention', finished_at=now(), importing_stopped='authority_lost' where id=$1`,
      [one],
    );

    await expect(
      s.commands.resume(s.caller(), target(await readImport(s, one))),
    ).resolves.toMatchObject({ outcome: "recorded" });

    const readJob = async (request: string) =>
      await committed(
        service("read_import_job", { p_dispatch_request_id: request }),
      );

    await expect(readJob(original)).resolves.toMatchObject(
      answered("replaced"),
    );
    await expect(readJob(await requestOf(one, 2))).resolves.toMatchObject(
      answered("found"),
    );
  });

  it("names the colleague who went on when the second run loses permission", async () => {
    const { world, one } = await running();
    const s = stage(world);
    await s.seat("Ben Moss");

    await db.query(
      `update ${IMPORTS} set status='needs_attention', finished_at=now(), importing_stopped='authority_lost' where id=$1`,
      [one],
    );

    const answer = await s.commands.resume(
      s.caller(),
      target(await readImport(s, one)),
    );

    if (answer.outcome !== "recorded" || !answer.job) {
      throw new Error("Missing the resumed import job");
    }

    const job = createPeopleImportJob({
      owners: s.owners,
      access: s.ports.access,
      registry: REGISTRY,
    });

    const box = outbox();
    await sendJob(answer.job, box.dispatcher);
    s.take("imports.run");
    await drain(world.work, job, box);
    await s.seat("Cora Hill");
    const view = await s.queries.readImport(s.caller(), one);
    expect(view).toHaveProperty(
      "notice",
      expect.stringContaining("Ben Moss no longer had permission"),
    );
  });

  it("lets a runner without Prepare resume from field keys alone and keeps both replies reduced", async () => {
    const { world, one } = await running();
    const s = stage(world);

    const stopped = await db.query(
      `update ${IMPORTS} set status='needs_attention', finished_at=now(), importing_stopped='authority_lost' where id=$1 returning revision`,
      [one],
    );

    const { revision } = z
      .object({ revision: z.number() })
      .parse(stopped.rows[0]);

    const name = "Autumn letter";
    s.permissions.grantLevel(world.personOf(world.A), "manage", {
      tenantId: world.A,
    });
    await expect(
      s.commands.rename(s.caller(), {
        operationId: randomUUID(),
        importId: one,
        expectedVersion: 0,
        name,
      }),
    ).resolves.toMatchObject({ outcome: "recorded" });

    await s.handToColleague();
    s.take("imports.prepare");
    const member = world.staffOf(world.A);

    const who = { staffOf: world.A };
    const ids = { p_tenant_id: world.A, p_import_id: one };
    const read = async () => await world.backend(who, "read_data_import", ids);

    await giveImportRights(db, member.user, world.A, ["imports.view"]);
    const following = await read();
    expect(following).toMatchObject({ data: { mapping: null, history: [] } });
    expect(following).not.toHaveProperty("data.resume_fields");
    await giveImportRights(db, member.user, world.A, [
      "imports.view",
      "imports.run",
    ]);

    const allowed = await read();
    expect(allowed).toMatchObject({
      data: {
        mapping: null,
        resume_fields: ["first_name", "last_name", "email"],
      },
    });
    expect(allowed).not.toHaveProperty("data.import.file_id");
    expect(allowed).not.toHaveProperty("data.import.file_choice");
    await expect(s.queries.readImport(s.caller(), one)).resolves.toMatchObject({
      resume: { remaining: 3 },
    });

    const command = {
      ...ids,
      p_operation_id: randomUUID(),
      p_expected_revision: revision,
      p_left_out_fields: [],
    };

    for (const outcome of ["recorded", "existing"]) {
      const answer = await world.backend(who, "resume_data_import", command);
      expect(answer).toMatchObject({
        data: {
          outcome,
          import: {
            file_id: null,
            file_name: null,
            mapping_version: null,
            acting_profile_id: null,
          },
        },
      });
      expect(answer).not.toHaveProperty("data.import.mapped_fields");
      expect(answer).not.toHaveProperty("data.import.file_choice");
      expect(answer).not.toHaveProperty("data.import.resumed_by");
    }

    const runningAgain = await read();
    expect(runningAgain).not.toHaveProperty("data.resume_fields");
    const after = await s.queries.readImport(s.caller(), one);

    if (after.outcome === "refused") {
      throw new Error(after.code);
    }

    expect(after).toMatchObject({
      name,
      rename: null,
      status: { code: "importing" },
    });
    expect(after.history).toContainEqual(
      expect.objectContaining({ did: "Continued the import" }),
    );
  });

  it("lets only one staff resume win and keeps both people in the history", async () => {
    const { world, member, one } = await running();
    const colleague = await world.addColleague(world.A);

    const stopped = await db.query(
      `update ${IMPORTS} set status='needs_attention', finished_at=now(), importing_stopped='authority_lost' where id=$1 returning revision`,
      [one],
    );

    const { revision } = z
      .object({ revision: z.number() })
      .parse(stopped.rows[0]);

    const takeOver =
      (who: Member): Step =>
      async (client) =>
        await callAs(client, who, "resume_data_import", {
          p_tenant_id: world.A,
          p_operation_id: randomUUID(),
          p_import_id: one,
          p_expected_revision: revision,
          p_left_out_fields: [],
        });

    await expect(
      inTurn(
        true,
        takeOver({
          ...member,
          user: colleague.userId,
          assignment: colleague.assignmentId,
        }),
        takeOver(member),
      ),
    ).resolves.toMatchObject([
      recorded("importing"),
      answered("already_running"),
    ]);

    const { rows } = await db.query(
      `select i.confirmed_by, i.resumed_by, i.acting_assignment_id, s.step, s.actor_id
        from ${IMPORTS} i join public.imports_migration_import_steps s on s.import_id=i.id
        where i.id=$1 and s.step in ('import_confirmed','import_resumed') order by s.revision`,
      [one],
    );

    expect(rows).toMatchObject([
      { step: "import_confirmed", actor_id: member.user },
      {
        step: "import_resumed",
        actor_id: colleague.userId,
        confirmed_by: member.user,
        resumed_by: colleague.userId,
        acting_assignment_id: colleague.assignmentId,
      },
    ]);
    await expect(requestsOf(one)).resolves.toHaveLength(2);
  });

  describe("a suspended ministry", () => {
    const suspend = async (world: RealWorld, suspended: boolean) => {
      await db.query("update public.tenants set status = $2 where id = $1", [
        world.A,
        suspended ? "suspended" : "active",
      ]);
    };

    it("names suspension during a row check and lets the same person check again", async () => {
      const world = await makeWorld();
      await turnOn(world);
      const s = stage(world);
      const mapped = await toColumns(s);

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: MATCHES,
        }),
      );

      await startCheck(s, target(confirmed));
      await suspend(world, true);
      const delivery = await drain(world.work, s.planJob, s.planBox);
      await suspend(world, false);
      expect
        .soft(delivery)
        .toMatchObject([
          { outcome: "stopped", reason: "organization_suspended" },
        ]);
      await expect
        .soft(s.queries.readImport(s.caller(), mapped.id))
        .resolves.toMatchObject({
          check: {
            state: "stopped",
            happened:
              "This import stopped because your ministry's access was suspended.",
            nextStep: "Check the rows again.",
          },
        });
      const record = await readImport(s, mapped.id);
      const retried = await checkRows(s, target(record));
      expect(retried.plan).toBeDefined();
    });

    it("names suspension during a file read and lets the same person read again", async () => {
      const world = await makeWorld();
      await turnOn(world);
      const s = stage(world);
      const draft = await startImport(s);
      const sent = await sendFile(s, target(draft), FILE);
      await suspend(world, true);
      const delivery = await readSentFile(s, sent);
      await suspend(world, false);
      expect
        .soft(delivery)
        .toMatchObject([
          { outcome: "stopped", reason: "organization_suspended" },
        ]);
      await expect
        .soft(s.queries.readImport(s.caller(), draft.id))
        .resolves.toMatchObject({
          prepared: {
            file: {
              state: "stopped",
              readAgain: true,
              advice: {
                happened:
                  "This import stopped because your ministry's access was suspended.",
                nextStep: "Read the file again.",
              },
            },
          },
        });
      saved(await readWith(s, await readImport(s, draft.id)));
      await expect(
        s.queries.readImport(s.caller(), draft.id),
      ).resolves.toMatchObject({
        prepared: { file: { state: "read" } },
      });
    });

    const queue = async (withDuplicate = false, rows = 101) => {
      const world = await makeWorld();
      await turnOn(world);
      const s = stage(world);
      const people = knownPeople(s);

      const job = createPeopleImportJob({
        owners: s.owners,
        access: s.ports.access,
        registry: REGISTRY,
      });

      const box = outbox();

      const add = async (count: number, decide = false) => {
        const { file, columns } = csv(
          Array.from({ length: count }, (_, index) => ({
            first_name: `New${index + 1}`,
            employer: "Northside",
          })),
        );

        const match = s.answers.match;

        if (decide) {
          const other = people.know("Benedict");
          s.answers.match = ({ row }) =>
            row === 2
              ? {
                  match: "uncertain",
                  reason: "uncertain_match",
                  record: { id: other, revision: "r1" },
                  fitted: [{ id: other, revision: "r1" }],
                }
              : { match: "none" };
        }

        const { id } = await toReview(s, file, 1, columns);

        if (decide) {
          await expect(
            s.commands.decideRow(s.caller(), {
              operationId: randomUUID(),
              importId: id,
              planRevision: 1,
              row: 2,
              seenDecision: null,
              choice: "add_as_new",
            }),
          ).resolves.toMatchObject({ outcome: "recorded" });
        }

        const answer = await pressConfirm(s, id);
        s.answers.match = match;

        if (answer.outcome === "refused") {
          throw new Error(answer.code);
        }

        if (answer.job !== undefined) {
          await sendJob(answer.job, box.dispatcher);
        }

        return id;
      };

      const runNext = async () => {
        const event = box.events.shift();

        if (event === undefined) {
          throw new Error("No import waiting for delivery");
        }

        return await deliver(world.work, job, box, event, 4);
      };

      const one = await add(rows, withDuplicate);
      const two = await add(1);
      const three = await add(2);
      await expect(runNext()).resolves.toMatchObject({ outcome: "completed" });
      expect(s.asked).toHaveLength(100);

      return { world, s, one, two, three, runNext, job, box };
    };

    it("keeps the waiting line and starts only fresh checks when the ministry returns", async () => {
      const { world, s, one, two, three, runNext, job, box } = await queue();
      await suspend(world, true);
      await expect.soft(runNext()).resolves.toMatchObject({
        outcome: "stopped",
        reason: "organization_suspended",
      });
      await expect.soft(storedImport(one)).resolves.toMatchObject({
        status: "needs_attention",
        reason: "organization_suspended",
        handed_out_to: 100,
        finished: true,
      });
      await expect(runNext()).resolves.toEqual({ outcome: "paused" });
      expect(s.asked).toHaveLength(100);

      for (const id of [two, three]) {
        await expect(storedImport(id)).resolves.toMatchObject({
          status: "waiting_to_start",
          reason: null,
          finished: false,
          handed_out_to: 0,
        });
      }

      await expect(requestsOf(three)).resolves.toEqual([]);
      await world.agePlan(two, 25);
      await suspend(world, false);
      await world.finishAt(one, s.permissions.ports.now());
      await expect(
        s.queries.readImport(s.caller(), one),
      ).resolves.toMatchObject({
        notice:
          "This import stopped because your ministry's access was suspended. Rows that are already saved stay. Prepare reversal is the way to take them back.",
      });
      await world.work.expireLeases();
      await recover(world.work, box, { jobs: [job] });
      await drain(world.work, job, box);
      await expect(storedImport(two)).resolves.toMatchObject({
        status: "stopped",
        reason: "check_out_of_date",
      });
      await expect(storedImport(three)).resolves.toMatchObject({
        status: "done",
        reason: null,
      });
      expect(s.asked).toHaveLength(102);
    });

    it("keeps an unfiled possible duplicate when suspension stops the import", async () => {
      const { world, s, one, runNext, job, box } = await queue(true);
      await suspend(world, true);
      await expect(runNext()).resolves.toEqual({ outcome: "paused" });
      await expect(storedImport(one)).resolves.toMatchObject({
        status: "needs_attention",
        reason: "organization_suspended",
        finished: true,
      });
      expect(s.filed).toEqual([]);

      await suspend(world, false);
      await world.work.expireLeases();
      await recover(world.work, box, { jobs: [job] });
      await drain(world.work, job, box);
      await expect(world.duplicates(one)).resolves.toHaveLength(1);
      expect(s.filed).toHaveLength(1);
    });

    it.each(["before the filing is read", "while the owner files"] as const)(
      "keeps a possible duplicate when suspension comes inside the last batch, %s",
      async (when) => {
        const { world, s, one, runNext, job, box } = await queue(true);
        const [event] = box.events.splice(0, 1);

        if (event === undefined) {
          throw new Error("No batch waiting for delivery");
        }

        const { fileDuplicates } = s.owners;

        const interrupted = createPeopleImportJob({
          owners: {
            ...s.owners,
            fileDuplicates: async (asked) => {
              const answer = await fileDuplicates(asked);
              await suspend(world, true);

              return answer;
            },
          },
          access: s.ports.access,
          registry: REGISTRY,
        });

        const work: typeof world.work = {
          ...world.work,
          rpc: async (name, args) => {
            if (name === "read_import_unfiled_duplicates") {
              await suspend(world, true);
            }

            return await world.work.rpc(name, args);
          },
        };

        await expect(
          when === "while the owner files"
            ? deliver(world.work, interrupted, box, event)
            : deliver(work, job, box, event),
        ).resolves.toEqual({ outcome: "paused" });
        await expect(storedImport(one)).resolves.toMatchObject({
          status: "done",
          finished: true,
        });
        await expect(world.duplicates(one)).resolves.toEqual([]);
        await world.work.expireLeases();
        await recover(world.work, box, { jobs: [job] });
        await expect(runNext()).resolves.toEqual({ outcome: "paused" });
        await suspend(world, false);
        await world.work.expireLeases();
        await recover(world.work, box, { jobs: [job] });
        await drain(world.work, job, box);
        await expect(world.duplicates(one)).resolves.toHaveLength(1);
        expect(
          new Set(
            s.filed.flatMap(({ people }) =>
              people.map(({ identity }) => identity),
            ),
          ),
        ).toEqual(new Set([`import/${one}/row/2/duplicate`]));
      },
    );

    it("keeps a possible duplicate when suspension stops the last batch halfway", async () => {
      const { world, s, one, job, box } = await queue(true, 105);
      const [event] = box.events.splice(0, 1);

      if (event === undefined) {
        throw new Error("No batch waiting for delivery");
      }

      let written = 0;

      const interrupted = createPeopleImportJob({
        owners: {
          ...s.owners,
          addPerson: async (person) => {
            const answer = await s.owners.addPerson(person);
            written += 1;

            if (written === 2) {
              await suspend(world, true);

              return { outcome: "authority_lost" };
            }

            return answer;
          },
        },
        access: s.ports.access,
        registry: REGISTRY,
      });

      await expect(
        deliver(world.work, interrupted, box, event),
      ).resolves.toEqual({ outcome: "paused" });
      await expect(storedImport(one)).resolves.toMatchObject({
        status: "needs_attention",
        reason: "organization_suspended",
        finished: true,
      });
      expect(s.filed).toEqual([]);
      await suspend(world, false);
      await world.work.expireLeases();
      await recover(world.work, box, { jobs: [job] });
      await drain(world.work, job, box);
      await expect(world.duplicates(one)).resolves.toHaveLength(1);
      expect(s.filed).toHaveLength(1);
    });

    it("can retry when suspension arrives between the filing check and the profile read", async () => {
      const { world, s, one, job, box } = await queue(true);
      await committed(press(world.staffOf(world.A), one, "stop"));
      const event = box.events.shift();

      if (event === undefined) {
        throw new Error("No filing waiting for delivery");
      }

      const interrupted: typeof job = {
        ...job,
        limits: async (ref, client) => {
          await suspend(world, true);

          return await job.limits(ref, client);
        },
      };

      await expect(
        deliver(world.work, interrupted, box, event),
      ).rejects.toThrow("workflow_chunk_paused");
      expect(s.filed).toEqual([]);
      await suspend(world, false);
      await deliver(world.work, job, box, event, 1);
      await expect(world.duplicates(one)).resolves.toHaveLength(1);
      expect(s.filed).toHaveLength(1);
    });

    it.each([true, false])(
      "serializes a waiting start and suspension (suspension first: %s)",
      async (suspensionFirst) => {
        const { world, member, one, two } = await running(2);
        await committed(press(member, one, "cancel"));

        const change: Step = async (client) => {
          await client.query(
            "update public.tenants set status = 'suspended' where id = $1",
            [world.A],
          );

          return answered("suspended");
        };

        const args = {
          p_expected_tenant_id: world.A,
          p_dispatch_request_id: await requestOf(two),
        };

        await expect(
          inTurn(
            suspensionFirst,
            change,
            service("start_waiting_import", args),
          ),
        ).resolves.toMatchObject([
          answered("suspended"),
          answered(suspensionFirst ? "paused" : "started"),
        ]);
        await expect(
          committed(
            service("read_import_job", {
              p_dispatch_request_id: args.p_dispatch_request_id,
            }),
          ),
        ).resolves.toMatchObject(
          answered(suspensionFirst ? "paused" : "organization_suspended"),
        );
        await expect(storedImport(two)).resolves.toMatchObject({
          status: suspensionFirst ? "waiting_to_start" : "needs_attention",
          reason: suspensionFirst ? null : "organization_suspended",
          handed_out_to: 0,
        });
      },
    );

    it("checks the assignment again after suspension", async () => {
      const { world, member, one, two } = await running(2);
      await committed(press(member, one, "cancel"));

      const start = service("start_waiting_import", {
        p_expected_tenant_id: world.A,
        p_dispatch_request_id: await requestOf(two),
      });

      await suspend(world, true);
      await expect(committed(start)).resolves.toMatchObject(answered("paused"));
      await world.endAssignment(world.A);
      await suspend(world, false);
      await expect(committed(start)).resolves.toMatchObject(
        answered("authority_lost"),
      );
      await expect(storedImport(two)).resolves.toMatchObject({
        status: "stopped",
        reason: "authority_lost",
        handed_out_to: 0,
      });
    });

    it("pauses a start and a late refusal on the same waiting request", async () => {
      const { world, member, one, two } = await running(2);
      await committed(press(member, one, "cancel"));

      const args = {
        p_expected_tenant_id: world.A,
        p_dispatch_request_id: await requestOf(two),
      };

      await suspend(world, true);
      await expect(
        committed(service("start_waiting_import", args)),
      ).resolves.toMatchObject(answered("paused"));
      await expect(
        committed(
          service("stop_import_job", {
            ...args,
            p_code: "authority_lost",
            p_only_waiting: true,
          }),
        ),
      ).resolves.toMatchObject(answered("unchanged"));
      await expect(storedImport(two)).resolves.toMatchObject({
        status: "waiting_to_start",
        reason: null,
      });
      await suspend(world, false);
      await expect(
        committed(service("start_waiting_import", args)),
      ).resolves.toMatchObject(answered("started"));
    });
  });

  const claimed = async (
    world: RealWorld,
    id: string,
    { size = 100, batch = 1 } = {},
  ) => {
    const request = await requestOf(id, batch);

    const { data } = z
      .object({ data: z.object({ fencing_token: z.number() }) })
      .parse(
        await world.work.rpc("claim_workflow_chunk", {
          ...claimArgs(world.A, request),
          p_chunk_size: size,
        }),
      );

    const held = {
      p_dispatch_request_id: request,
      p_fencing_token: data.fencing_token,
    };

    return {
      held,
      read: service("read_import_chunk", held),
      save: service(
        "record_import_outcomes",
        recordArgs(
          request,
          data.fencing_token,
          FILE_ROWS.map((row) => ({
            row_number: row,
            outcome: "added",
            reason_code: null,
            added_record_id: randomUUID(),
          })),
        ),
      ),
    };
  };

  it("keeps the dashboard on the signed-in guard and its dispatch read private", async () => {
    const { rows } = await db.query(
      `select p.prosecdef as definer, p.proowner::regrole::text as owner,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') as signed_in,
              has_function_privilege('service_role', p.oid, 'EXECUTE') as worker,
              has_function_privilege('anon', p.oid, 'EXECUTE') as guest
         from pg_proc p
        where p.oid in (to_regprocedure('private.workflow_dispatch_summaries()'),
                        to_regprocedure('public.admin_workflow_run_summaries()'),
                        to_regprocedure('tenant_guard.admin_workflow_run_summaries(uuid)'))
        order by p.pronamespace::regnamespace::text`,
    );

    expect(rows).toEqual([
      {
        definer: true,
        owner: "postgres",
        signed_in: false,
        worker: false,
        guest: false,
      },
      {
        definer: false,
        owner: "postgres",
        signed_in: true,
        worker: false,
        guest: false,
      },
      {
        definer: true,
        owner: "tenant_guard",
        signed_in: true,
        worker: false,
        guest: false,
      },
    ]);
  });

  it.each([
    ["done", "completed", null],
    ["attention", "needs_attention", "email_taken"],
    ["stopped", "stopped", "cancelled_by_person"],
    ["file changed", "stopped", "file_not_safe"],
    ["failed", "failed", "repeated_failure"],
    ["suspension", "needs_attention", "organization_suspended"],
  ] as const)(
    "shows the stored import end in the run view for %s",
    async (path, state, code) => {
      const { world, member, one, two } = await running(
        path === "file changed" ? 2 : 1,
      );

      if (path === "file changed") {
        await committed(press(member, one, "cancel"));
        await committed(
          service("stop_import_job", {
            p_expected_tenant_id: world.A,
            p_dispatch_request_id: await requestOf(two),
            p_only_waiting: true,
            p_code: "file_not_safe",
          }),
        );
      } else if (path === "suspension") {
        await db.query(
          "update public.tenants set status = 'suspended' where id = $1",
          [world.A],
        );
        await committed(
          service("read_import_job", {
            p_dispatch_request_id: await requestOf(one),
          }),
        );
        await db.query(
          "update public.tenants set status = 'active' where id = $1",
          [world.A],
        );
      } else if (path === "stopped") {
        await committed(press(member, one, "cancel"));
      } else {
        const { held, read, save } = await claimed(world, one);

        if (path === "failed") {
          await committed(
            service("give_up_import", {
              p_expected_tenant_id: world.A,
              p_dispatch_request_id: held.p_dispatch_request_id,
              p_held_token: held.p_fencing_token,
            }),
          );
        } else {
          await committed(read);

          const refusedRows = FILE_ROWS.map((row) => ({
            row_number: row,
            outcome: "not_added",
            reason_code: "email_taken",
            added_record_id: null,
          }));

          await committed(
            path === "done"
              ? save
              : service(
                  "record_import_outcomes",
                  recordArgs(
                    held.p_dispatch_request_id,
                    held.p_fencing_token,
                    refusedRows,
                  ),
                ),
          );
        }
      }

      const id = path === "file changed" ? two : one;

      await expect(storedImport(id)).resolves.toMatchObject({
        status: state === "completed" ? "done" : state,
      });
      await db.query("begin");
      await callAs(db, member, "admin_workflow_run_summaries", {});
      await db.query("set local role authenticated");

      const { rows } = await db.query(
        "select state, last_error_code from public.admin_workflow_run_summaries() where subject_type = 'import' and subject_id = $1",
        [id],
      );

      await db.query("rollback");
      expect(rows).toEqual([{ state, last_error_code: code }]);
    },
  );

  const ownerWrite =
    (
      world: RealWorld,
      id: string,
      held: { p_dispatch_request_id: string; p_fencing_token: number },
      row = 3,
      person = world.personOf(world.A),
    ): Step =>
    async (client) => {
      await client.query("set local role tenant_guard");
      await client.query("select tenant_guard.enter($1)", [world.A]);

      const { rows } = await client.query(
        "select tenant_guard.hold_import_write($1, $2, $3, $4, $5, $6, $7) as outcome",
        [
          world.A,
          held.p_dispatch_request_id,
          held.p_fencing_token,
          id,
          1,
          person,
          row,
        ],
      );

      await client.query("reset role");

      return { data: z.object({ outcome: z.string() }).parse(rows[0]) };
    };

  it("fences the rows outside Confirm even when the batch can write its neighbours", async () => {
    const world = await makeWorld();
    await turnOn(world);
    const s = stage(world);
    const member = world.staffOf(world.A);
    const people = knownPeople(s);
    people.know("Ana", { employer: "" });

    const { file, columns } = csv([
      { first_name: "Ana", employer: "Northside" },
      { first_name: "Ben" },
    ]);

    const { id, revision } = await toReview(s, file, 1, columns);

    const confirm = async (omitted: (number | string | null)[]) =>
      await committed(confirming(member, { id, revision }, omitted));

    for (const invalid of [[4], [null], [2, 2], ["2"], [2.5], [3]]) {
      await expect(confirm(invalid)).resolves.toMatchObject({ code: "22023" });
    }

    people.know("Ben", { employer: "" });

    const filled = csv([
      { first_name: "Ana", employer: "Northside" },
      { first_name: "Ben", employer: "Southside" },
    ]);

    const nothingLeft = await toReview(s, filled.file, 1, filled.columns);

    await expect(
      committed(confirming(member, nothingLeft, [2, 3])),
    ).resolves.toMatchObject({ code: "22023" });

    await expect(confirm([2])).resolves.toMatchObject(recorded("importing"));
    await expect(confirm([2])).resolves.toMatchObject({
      data: { outcome: "existing" },
    });
    await expect(confirm([])).resolves.toMatchObject({
      data: { outcome: "changed_elsewhere" },
    });
    const { held, read } = await claimed(world, id);
    const answer = await committed(read);

    const { data } = z
      .object({ data: z.object({ rows: z.array(z.json()) }) })
      .parse(answer);

    expect(data.rows[0]).toEqual({
      ordinal: 2,
      planned: "fill_in",
      omitted: true,
    });
    expect(data.rows[1]).toMatchObject({ ordinal: 3, planned: "new" });
    await expect(
      committed(service("read_import_chunk_sources", held)),
    ).resolves.toMatchObject({
      data: { rows: [{ row: 3 }] },
    });
    await expect(committed(ownerWrite(world, id, held, 2))).resolves.toEqual(
      answered("refused"),
    );
    await expect(committed(ownerWrite(world, id, held, 3))).resolves.toEqual(
      answered("held"),
    );
    await expect(
      asService(
        db,
        "record_import_outcomes",
        recordArgs(held.p_dispatch_request_id, held.p_fencing_token, [
          {
            row_number: 2,
            outcome: "filled_in",
            reason_code: null,
            added_record_id: null,
          },
        ]),
      ),
    ).resolves.toMatchObject({ code: "22023" });
  });

  it.each([true, false])(
    "serializes an owner transaction with closing the batch for look-up (owner first: %s)",
    async (ownerFirst) => {
      const { world, member, one } = await running();
      const { read, held } = await claimed(world, one);
      const write = ownerWrite(world, one, held);
      await expect(committed(write)).resolves.toEqual(answered("refused"));
      await committed(read);
      await expect(committed(ownerWrite(world, one, held, 1))).resolves.toEqual(
        answered("refused"),
      );
      await expect(
        committed(ownerWrite(world, one, held, 3, randomUUID())),
      ).resolves.toEqual(answered("refused"));
      await expect(
        committed(ownerWrite(world, randomUUID(), held)),
      ).resolves.toEqual(answered("refused"));
      await committed(press(member, one, "stop"));
      const owner = ownerFirst ? first : second;
      await owner.query(
        "create temp table owner_receipt (saved boolean) on commit preserve rows",
      );

      const writeAndRecord: Step = async (client) => {
        const answer = await write(client);

        if (isDeepStrictEqual(answer, answered("held"))) {
          await client.query("insert into pg_temp.owner_receipt values (true)");
        }

        return answer;
      };

      await expect(
        inTurn(ownerFirst, writeAndRecord, read),
      ).resolves.toMatchObject([
        answered(ownerFirst ? "held" : "refused"),
        { data: { is_stopping: true } },
      ]);
      await expect(committed(write)).resolves.toEqual(answered("refused"));

      const receipts = await owner.query(
        "select saved from pg_temp.owner_receipt",
      );

      await owner.query("drop table pg_temp.owner_receipt");
      expect(receipts.rows).toEqual(ownerFirst ? [{ saved: true }] : []);
      await committed(
        service("settle_import_stop", {
          p_expected_tenant_id: world.A,
          ...held,
          p_is_sure: true,
          p_unsure_rows: 0,
          p_part_rows: receipts.rows.length,
        }),
      );
      await expect(committed(write)).resolves.toEqual(answered("ended"));
      await expect(storedImport(one)).resolves.toMatchObject({
        status: ownerFirst ? "needs_attention" : "stopped",
      });
    },
  );

  it("withdraws permission to write when the assignment ends after handout", async () => {
    const { world, one } = await running();
    const { read, held } = await claimed(world, one);
    await committed(read);
    await world.endAssignment(world.A);
    await expect(committed(ownerWrite(world, one, held))).resolves.toEqual(
      answered("authority_lost"),
    );
    await expect(storedImport(one)).resolves.toMatchObject({
      status: "stopping",
      reason: "authority_lost",
    });
  });

  it("rejects the previous owner and its stop under the replacement lease", async () => {
    const { world, one } = await running();
    const { read, held } = await claimed(world, one);
    await committed(read);
    await world.work.expireLeases();
    const next = await claimed(world, one);
    await committed(next.read);
    await expect(committed(ownerWrite(world, one, held))).rejects.toMatchObject(
      { code: "55000" },
    );
    await db.query("rollback");
    await expect(
      asService(db, "stop_claimed_import", {
        p_expected_tenant_id: world.A,
        ...held,
        p_code: "authority_lost",
      }),
    ).resolves.toMatchObject({ code: "55000" });
    await expect(committed(ownerWrite(world, one, next.held))).resolves.toEqual(
      answered("held"),
    );
    await expect(
      committed(
        service("stop_claimed_import", {
          p_expected_tenant_id: world.A,
          ...next.held,
          p_code: "authority_lost",
        }),
      ),
    ).resolves.toMatchObject(answered("stopping"));
    await expect(committed(ownerWrite(world, one, next.held))).resolves.toEqual(
      answered("refused"),
    );
  });

  it("changes nothing for a request of another organization", async () => {
    const { world, member, one } = await running();
    const { read, held } = await claimed(world, one);
    await committed(read);

    const refusedByAll = async () => {
      const before = await storedImport(one);

      for (const [name, more] of [
        [
          "give_up_import",
          {
            p_dispatch_request_id: held.p_dispatch_request_id,
            p_held_token: held.p_fencing_token,
          },
        ],
        ["stop_claimed_import", { ...held, p_code: "authority_lost" }],
        [
          "settle_import_stop",
          { ...held, p_is_sure: true, p_unsure_rows: 0, p_part_rows: 0 },
        ],
      ] as const) {
        await expect(
          committed(service(name, { p_expected_tenant_id: world.B, ...more })),
          name,
        ).resolves.toEqual(answered("unknown_anchor"));
      }

      await expect(storedImport(one)).resolves.toEqual(before);
    };

    await refusedByAll();
    await committed(press(member, one, "stop"));
    await committed(read);
    await refusedByAll();
  });

  describe("one batch after the other", () => {
    const NAMES = ["Ana", "Ben", "Cy"];

    const confirmed = async (
      kinds: readonly ("known" | "new" | "unsure")[],
      { size, omitted = [] }: { size: number; omitted?: number[] },
    ) => {
      const world = await makeWorld();
      await turnOn(world);
      const s = stage(world);
      const member = world.staffOf(world.A);
      const people = knownPeople(s);
      const other = people.know("Benedict");
      const findMatch = s.answers.match;

      for (const [index, kind] of kinds.entries()) {
        if (kind === "known") {
          people.know(NAMES[index] ?? "", { employer: "" });
        }
      }

      s.answers.match = (origin) =>
        kinds[origin.row - 2] === "unsure"
          ? {
              match: "uncertain",
              reason: "uncertain_match",
              record: { id: other, revision: "r1" },
              fitted: [{ id: other, revision: "r1" }],
            }
          : (findMatch?.(origin) ?? { match: "none" });

      const { file, columns } = csv(
        kinds.map((_, index) => ({
          first_name: NAMES[index] ?? "",
          employer: "Northside",
        })),
      );

      const { id } = await toReview(s, file, 1, columns);

      for (const [index, kind] of kinds.entries()) {
        if (kind === "unsure") {
          await s.commands.decideRow(s.caller(), {
            operationId: randomUUID(),
            importId: id,
            planRevision: 1,
            row: index + 2,
            seenDecision: null,
            choice: "add_as_new",
          });
        }
      }

      const seen = await s.queries.readImport(s.caller(), id);

      if (seen.outcome === "refused") {
        throw new Error(seen.code);
      }

      await expect(
        committed(confirming(member, { id, revision: seen.revision }, omitted)),
      ).resolves.toMatchObject(recorded("importing"));

      const { read, held } = await claimed(world, id, { size });
      await committed(read);

      const record = async (row: number, more: JsonObject = {}) => {
        await expect(
          committed(
            service("record_import_outcomes", {
              ...held,
              p_outcomes: [
                {
                  row_number: row,
                  outcome: "added",
                  reason_code: null,
                  added_record_id: randomUUID(),
                  ...more,
                },
              ],
            }),
          ),
        ).resolves.toMatchObject(answered("recorded"));
      };

      const complete = async () => {
        await expect(
          committed(
            service("complete_workflow_chunk", {
              p_expected_tenant_id: world.A,
              ...held,
              p_result: { added: 1, notAdded: 0 },
              p_has_next: true,
            }),
          ),
        ).resolves.toMatchObject(answered("completed"));
      };

      return { world, member, id, held, record, complete };
    };

    it("refuses an owner's write in the next batch before its rows were handed out", async () => {
      const { world, id, held, record, complete } = await confirmed(
        ["new", "new"],
        { size: 1 },
      );

      await record(2);
      await complete();
      const next = await claimed(world, id, { size: 1, batch: 2 });

      expect(next.held.p_fencing_token).toBe(held.p_fencing_token);
      await expect(
        committed(ownerWrite(world, id, next.held)),
      ).resolves.toEqual(answered("refused"));
      await committed(next.read);
      await expect(
        committed(ownerWrite(world, id, next.held)),
      ).resolves.toEqual(answered("held"));
    });

    it("leaves a given-up filing alone while a worker holds its lease", async () => {
      const { world, held, record } = await confirmed(["unsure"], {
        size: 100,
      });

      await record(2);
      await world.work.setRequest(held.p_dispatch_request_id, {
        status: "dead_letter",
        lease_expires_at: null,
      });

      const giveUp = service("give_up_import", {
        p_expected_tenant_id: world.A,
        p_dispatch_request_id: held.p_dispatch_request_id,
        p_held_token: null,
      });

      await expect(committed(giveUp)).resolves.toMatchObject(
        answered("unchanged"),
      );
      await world.work.expireLeases();
      await expect(committed(giveUp)).resolves.toMatchObject(
        answered("given_up"),
      );
    });

    it("needs attention when the only thing saved belongs to a person that was kept", async () => {
      const { world, member, id, record } = await confirmed(
        ["known", "known"],
        { size: 1 },
      );

      await record(2, {
        outcome: "kept",
        added_record_id: null,
        saved_with_kept: true,
      });
      await world.work.expireLeases();
      await expect(committed(press(member, id, "stop"))).resolves.toMatchObject(
        recorded("needs_attention"),
      );
    });

    it("looks nothing up for a row that Confirm left out", async () => {
      const { world, member, id, record } = await confirmed(
        ["known", "known", "new"],
        { size: 2, omitted: [2] },
      );

      await record(3, { outcome: "filled_in", added_record_id: null });
      await world.work.expireLeases();
      await expect(committed(press(member, id, "stop"))).resolves.toMatchObject(
        recorded("needs_attention"),
      );
      await expect(storedImport(id)).resolves.toMatchObject({ finished: true });
    });

    it("files nothing more after the right is gone, with a batch still open", async () => {
      const { world, id, record, complete } = await confirmed(
        ["unsure", "new"],
        { size: 1 },
      );

      await record(2);
      await complete();
      await expect(
        committed(
          service("stop_import_job", {
            p_expected_tenant_id: world.A,
            p_dispatch_request_id: await requestOf(id, 2),
            p_code: "authority_lost",
            p_only_waiting: false,
          }),
        ),
      ).resolves.toMatchObject(answered("stopped"));
    });
  });

  it("refuses an end under the operation of another step", async () => {
    const world = await makeWorld();
    await turnOn(world);
    const member = world.staffOf(world.A);
    const reviewed = await toReview(stage(world));
    const operationId = randomUUID();
    await committed(confirming(member, reviewed, [], operationId));
    await expect(
      committed(press(member, reviewed.id, "cancel", operationId)),
    ).resolves.toMatchObject({
      code: "22023",
      message: "operation_id_is_used",
    });
    await expect(storedImport(reviewed.id)).resolves.toMatchObject({
      status: "importing",
    });
  });

  describe("two at the same moment", () => {
    it.each([true, false])(
      "Cancel and the first rows for a worker: either nothing was handed out, or it isn't canceled (Cancel first: %s)",
      async (cancelFirst) => {
        const { world, member, one } = await running();
        const { read } = await claimed(world, one);
        const cancel = press(member, one, "cancel");

        await expect(inTurn(cancelFirst, cancel, read)).resolves.toMatchObject(
          cancelFirst
            ? [recorded("stopped"), answered("ended")]
            : [answered("has_started_saving"), answered("found")],
        );
        await expect(storedImport(one)).resolves.toMatchObject(
          cancelFirst
            ? { status: "stopped", handed_out_to: 0, finished: true }
            : { status: "importing", handed_out_to: 100, finished: false },
        );
      },
    );

    it.each([true, false])(
      "Stop and the end of the last batch (Stop first: %s)",
      async (stopFirst) => {
        const { world, member, one } = await running();
        const { read, save } = await claimed(world, one);
        await committed(read);

        await expect(
          inTurn(stopFirst, press(member, one, "stop"), save),
        ).resolves.toMatchObject([
          stopFirst ? recorded("stopping") : answered("already_ended"),
          { data: { outcome: "recorded", status: "done" } },
        ]);
        await expect(storedImport(one)).resolves.toMatchObject({
          status: "done",
          reason: null,
          finished: true,
        });
      },
    );

    it("two people stop one import: one wish, one step", async () => {
      const { world, member, one } = await running();
      const { read } = await claimed(world, one);
      await committed(read);
      const stop = press(member, one, "stop");

      await expect(inTurn(true, stop, stop)).resolves.toMatchObject([
        recorded("stopping"),
        { data: { outcome: "existing", import: { status: "stopping" } } },
      ]);

      const { rows } = await db.query(
        "select step from public.imports_migration_import_steps where import_id = $1 and step like 'import_%' order by revision",
        [one],
      );

      expect(rows).toEqual([
        { step: "import_confirmed" },
        { step: "import_stop_asked" },
      ]);
    });

    it.each([true, false])(
      "Cancel and the start of an import that waited (Cancel first: %s)",
      async (cancelFirst) => {
        const { member, one, two } = await running(2);
        await committed(press(member, one, "cancel"));

        const start = service("start_waiting_import", {
          p_expected_tenant_id: member.tenant,
          p_dispatch_request_id: await requestOf(two),
        });

        await expect(
          inTurn(cancelFirst, press(member, two, "cancel"), start),
        ).resolves.toMatchObject([
          recorded("stopped"),
          answered(cancelFirst ? "ended" : "started"),
        ]);
        await expect(storedImport(two)).resolves.toMatchObject({
          status: "stopped",
          reason: "cancelled_by_person",
          handed_out_to: 0,
        });
      },
    );

    it.each([true, false])(
      "The last failure of a worker and the scan that sends its request again (the worker first: %s)",
      async (workerFirst) => {
        const { world, one } = await running();
        const { read, held } = await claimed(world, one);
        await committed(read);
        await world.work.expireLeases();

        const giveUp = service("give_up_import", {
          p_expected_tenant_id: world.A,
          p_dispatch_request_id: held.p_dispatch_request_id,
          p_held_token: held.p_fencing_token,
        });

        const sendAgain = service(
          "claim_workflow_chunk",
          claimArgs(world.A, held.p_dispatch_request_id, null, 10),
        );

        await expect(
          inTurn(workerFirst, giveUp, sendAgain),
        ).resolves.toMatchObject([
          answered(workerFirst ? "given_up" : "unchanged"),
          answered("claimed"),
        ]);
        await expect(storedImport(one)).resolves.toMatchObject(
          workerFirst
            ? { status: "stopping", reason: "repeated_failure" }
            : { status: "importing", reason: null },
        );
        await expect(requestsOf(one)).resolves.toHaveLength(
          workerFirst ? 2 : 1,
        );
      },
    );

    it.each([true, false])(
      "Stop and the last failure of a worker: one look-up, and the reason of the first (Stop first: %s)",
      async (stopFirst) => {
        const { world, member, one } = await running();
        const { read, held } = await claimed(world, one);
        await committed(read);

        const giveUp = service("give_up_import", {
          p_expected_tenant_id: world.A,
          p_dispatch_request_id: held.p_dispatch_request_id,
          p_held_token: held.p_fencing_token,
        });

        await expect(
          inTurn(stopFirst, press(member, one, "stop"), giveUp),
        ).resolves.toMatchObject([
          stopFirst
            ? recorded("stopping")
            : { data: { outcome: "existing", import: { status: "stopping" } } },
          answered("given_up"),
        ]);
        await expect(storedImport(one)).resolves.toMatchObject({
          status: "stopping",
          reason: stopFirst ? "stopped_by_person" : "repeated_failure",
        });
        await expect(requestsOf(one)).resolves.toHaveLength(2);
      },
    );

    it("two scans give an import up once", async () => {
      const { world, one } = await running();
      const { read, held } = await claimed(world, one);
      await committed(read);
      await world.work.setRequest(held.p_dispatch_request_id, {
        status: "dead_letter",
        lease_expires_at: null,
      });
      await world.work.expireLeases();

      const ask = service("request_waiting_import", {
        p_expected_tenant_id: world.A,
        p_dispatch_request_id: held.p_dispatch_request_id,
      });

      await expect(inTurn(true, ask, ask)).resolves.toMatchObject([
        { data: { outcome: "requested", request: { subject_id: one } } },
        answered("nothing_to_request"),
      ]);
      await expect(storedImport(one)).resolves.toMatchObject({
        status: "stopping",
        reason: "repeated_failure",
      });
      await expect(requestsOf(one)).resolves.toHaveLength(2);
    });
  });

  describe("what the database itself holds", () => {
    const refusedCode = async (id: string, change: string) => {
      await db.query("begin");

      try {
        await db.query(`update ${IMPORTS} set ${change} where id = $1`, [id]);

        return "";
      } catch (error) {
        return codeOf(error);
      } finally {
        await db.query("rollback");
      }
    };

    const EARLY = "finished_at = now(), importing_stopped = 'repeated_failure'";

    it("lets a running import move only by a declared way", async () => {
      const { one } = await running();

      for (const change of [
        "status = 'done', finished_at = now()",
        "status = 'waiting_to_start', started_at = null",
        "status = 'stopping'",
        "status = 'failed', finished_at = now()",
        "status = 'needs_attention', finished_at = now()",
        `status = 'failed', written_count = 1, ${EARLY}`,
        `status = 'needs_attention', written_count = 1, ${EARLY}`,
        "importing_stopped = 'authority_lost'",
        "handed_out_to = -1",
        "no_result_count = 1",
        "partly_saved_count = 1",
        "part_saved = true",
        "status = 'stopping', importing_stopped = 'authority_lost', part_saved = true",
        `status = 'failed', part_saved = true, ${EARLY}`,
      ]) {
        await expect(refusedCode(one, change), change).resolves.toBe("23514");
      }

      for (const change of [
        "status = 'stopping', importing_stopped = 'authority_lost'",
        `status = 'failed', ${EARLY}`,
        `status = 'needs_attention', ${EARLY}`,
        `status = 'needs_attention', part_saved = true, ${EARLY}`,
        "handed_out_to = 100",
      ]) {
        await expect(refusedCode(one, change), change).resolves.toBe("");
      }
    });

    it("keeps every trigger of the imports on in every session", async () => {
      const { rows } = await db.query(
        `select tgname from pg_trigger
          where tgrelid = $1::regclass and not tgisinternal and tgenabled <> 'A'`,
        [IMPORTS],
      );

      expect(rows).toEqual([]);
    });

    it("lets a stopping import only end, and keeps an end", async () => {
      const { one } = await running();

      await db.query(
        `update ${IMPORTS} set handed_out_to = 100 where id = $1`,
        [one],
      );
      await db.query(
        `update ${IMPORTS} set status = 'stopping', importing_stopped = 'stopped_by_person', look_up_requested = true where id = $1`,
        [one],
      );

      for (const change of [
        "status = 'importing', importing_stopped = null",
        "handed_out_to = 200",
        "handed_out_to = 0",
        "importing_stopped = null",
        "look_up_requested = false",
      ]) {
        await expect(refusedCode(one, change), change).resolves.toBe("23514");
      }

      for (const status of ["stopped", "failed", "needs_attention"]) {
        await db.query("begin");
        await db.query(
          `update ${IMPORTS} set status = $2, finished_at = now(), handed_out_to = 0 where id = $1`,
          [one, status],
        );

        for (const change of [
          "status = 'importing', importing_stopped = null, finished_at = null",
          "status = 'stopping', finished_at = null",
          "status = 'done', importing_stopped = null",
          "no_result_count = 1",
          "partly_saved_count = 1",
          "finished_at = finished_at + interval '1 hour'",
        ]) {
          await db.query("savepoint moved");
          await expect(
            db.query(`update ${IMPORTS} set ${change} where id = $1`, [one]),
            `${status}: ${change}`,
          ).rejects.toMatchObject({ code: "23514" });
          await db.query("rollback to savepoint moved");
        }

        await db.query("rollback");
      }
    });

    it("keeps the ministry's one place while an import is stopping", async () => {
      const { one, two } = await running(2);

      await db.query(
        `update ${IMPORTS} set status = 'stopping', importing_stopped = 'stopped_by_person' where id = $1`,
        [one],
      );
      await expect(
        db.query(
          `update ${IMPORTS} set status = 'importing', started_at = now() where id = $1`,
          [two],
        ),
      ).rejects.toMatchObject({
        code: "23505",
        constraint: "imports_migration_imports_one_running",
      });
    });

    it("hands out no more rows once an import is stopping, and stores the hand-out with the rows", async () => {
      const { world, member, one } = await running();
      const { read, held } = await claimed(world, one);

      await db.query("begin");
      await expect(read(db)).resolves.toMatchObject({
        data: { rows: [{}, {}, {}], is_stopping: false },
      });
      await expect(storedImport(one)).resolves.toMatchObject({
        handed_out_to: 100,
      });
      await db.query("rollback");
      await expect(storedImport(one)).resolves.toMatchObject({
        handed_out_to: 0,
      });

      await committed(read);
      await committed(press(member, one, "stop"));
      await expect(
        asService(db, "settle_import_stop", {
          p_expected_tenant_id: world.A,
          ...held,
          p_is_sure: true,
          p_unsure_rows: 0,
          p_part_rows: 0,
        }),
      ).resolves.toMatchObject({ code: "22023" });
      await expect(committed(read)).resolves.toMatchObject({
        data: { rows: [{}, {}, {}], is_stopping: true },
      });
      await expect(
        asService(db, "settle_import_stop", {
          p_expected_tenant_id: world.A,
          ...held,
          p_is_sure: true,
          p_unsure_rows: 0,
          p_part_rows: 0,
        }),
      ).resolves.toMatchObject({
        data: { outcome: "settled", reason: "stopped_by_person" },
      });
      await expect(storedImport(one)).resolves.toMatchObject({
        status: "stopped",
        handed_out_to: 0,
      });
      await expect(asService(db, "read_import_chunk", held)).resolves.toEqual(
        answered("ended"),
      );
    });
  });

  it("cancels, stops and shows an import of 100,000 rows without reading through them", async () => {
    const { world, member, one } = await running();
    const { read } = await claimed(world, one);

    await db.query("begin");
    await db.query(
      `insert into ${ROWS}
       select copied.*
         from ${ROWS} s
        cross join generate_series(1, 100000) n
        cross join lateral jsonb_populate_record(s, jsonb_build_object(
                'row_number', 10 + n, 'position', 10 + n,
                'content', s.content || jsonb_build_object('ordinal', 10 + n))) as copied
        where s.import_id = $1 and s.row_number = $2`,
      [one, FILE_ROWS[0]],
    );
    await db.query(`analyze ${ROWS}`);

    const rowsRead = async () => {
      const { rows } = await db.query(
        `select (seq_tup_read + idx_tup_fetch)::int as n
           from pg_stat_xact_user_tables where relid = $1::regclass`,
        [ROWS],
      );

      return z.object({ n: z.number() }).parse(rows[0]).n;
    };

    const costOf = async (step: Step) => {
      const before = await rowsRead();
      const answer = await step(db);

      return { answer, rows: (await rowsRead()) - before };
    };

    const view: Step = async (client) =>
      await callAs(client, member, "read_data_import", {
        p_tenant_id: member.tenant,
        p_import_id: one,
      });

    await db.query("savepoint before_cancel");

    const canceled = await costOf(press(member, one, "cancel"));

    expect(canceled.answer).toMatchObject(recorded("stopped"));
    await db.query("rollback to savepoint before_cancel");
    await expect(read(db)).resolves.toMatchObject(answered("found"));
    await db.query(
      `update ${IMPORTS} set handed_out_to = 60000 where id = $1`,
      [one],
    );
    await db.query(
      `update ${LEASES} set lease_expires_at = clock_timestamp() where subject_id = $1 and status = 'leased'`,
      [one],
    );

    const stopped = await costOf(press(member, one, "stop"));
    const shown = await costOf(view);

    expect(stopped.answer).toMatchObject(recorded("stopping"));
    expect(shown.answer).toMatchObject({
      data: { import: { status: "stopping" } },
    });

    expect(stopped.rows).toBeGreaterThan(0);

    for (const { rows } of [canceled, stopped, shown]) {
      expect(rows).toBeLessThanOrEqual(100);
    }
  });

  it("says for whom an import ran, and holds the name of a restricted person back", async () => {
    const { world, member, one } = await running();
    const colleague = await world.addColleague(world.A);
    await db.query(
      `update ${IMPORTS} set status = 'needs_attention', finished_at = now(), importing_stopped = 'authority_lost' where id = $1`,
      [one],
    );

    const stoppedFor = async () => {
      const { data } = z
        .object({ data: z.object({ stopped_for: z.string().nullable() }) })
        .parse(
          await callAs(
            db,
            {
              ...member,
              user: colleague.userId,
              assignment: colleague.assignmentId,
            },
            "read_data_import",
            { p_tenant_id: member.tenant, p_import_id: one },
          ),
        );

      return data.stopped_for;
    };

    await db.query("begin");
    await expect(stoppedFor()).resolves.toBeNull();
    await db.query(
      "update public.profiles set display_name = 'Grace Field' where user_id = $1",
      [member.user],
    );
    await expect(stoppedFor()).resolves.toBe("Grace Field");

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
      await expect(stoppedFor(), String(level)).resolves.toBe(name);
    }
  });

  describe("who may call what", () => {
    const NOBODY = { anon: false, authenticated: false, service_role: false };
    const SERVER = { ...NOBODY, service_role: true };
    const PERSON = { ...NOBODY, authenticated: true };

    it("opens End, Resume and their guards to signed-in people, the look-up to the server's own work, and the helpers to nobody", async () => {
      const { rows } = await db.query(
        `select n.nspname || '.' || p.proname as name,
                has_function_privilege('anon', p.oid, 'execute') as anon,
                has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
                has_function_privilege('service_role', p.oid, 'execute') as service_role
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where p.proname = any ($1) order by n.nspname, p.proname`,
        [
          [
            "ask_import_to_stop",
            "end_data_import",
            "end_import",
            "give_up_import",
            "give_up_running_import",
            "import_person_name",
            "paused_import_still_writes",
            "request_import_look_up",
            "resume_data_import",
            "settle_import_stop",
            "stop_import",
            "stop_claimed_import",
            "hold_import_write",
          ],
        ],
      );

      expect(rows).toEqual([
        { name: "public.end_data_import", ...PERSON },
        { name: "public.give_up_import", ...SERVER },
        { name: "public.resume_data_import", ...PERSON },
        { name: "public.settle_import_stop", ...SERVER },
        { name: "public.stop_claimed_import", ...SERVER },
        { name: "tenant_guard.ask_import_to_stop", ...NOBODY },
        { name: "tenant_guard.end_data_import", ...PERSON },
        { name: "tenant_guard.end_import", ...NOBODY },
        { name: "tenant_guard.give_up_import", ...SERVER },
        { name: "tenant_guard.give_up_running_import", ...NOBODY },
        { name: "tenant_guard.hold_import_write", ...NOBODY },
        { name: "tenant_guard.import_person_name", ...NOBODY },
        { name: "tenant_guard.request_import_look_up", ...NOBODY },
        { name: "tenant_guard.resume_data_import", ...PERSON },
        { name: "tenant_guard.settle_import_stop", ...SERVER },
        { name: "tenant_guard.stop_claimed_import", ...SERVER },
      ]);
    });

    it("gives the scan identifiers only, and knows no request that doesn't exist", async () => {
      const { one, world } = await running();
      const request = await requestOf(one);

      await db.query(
        `update ${LEDGER} set status = 'dead_letter', dead_letter_at = now(), lease_expires_at = null where id = $1`,
        [request],
      );

      const listed = await asService(db, "list_given_up_import_starts", {
        p_limit: 100,
      });

      const givenUp = z.object({
        data: z.array(
          z.strictObject({ tenant_id: z.guid(), request_id: z.guid() }),
        ),
      });

      const expected = { tenant_id: world.A, request_id: request };

      expect(givenUp.parse(listed).data).toContainEqual(expected);

      await db.query(
        `update ${LEDGER} set dead_letter_at = now() - interval '31 days' where id = $1`,
        [request],
      );

      const old = await asService(db, "list_given_up_import_starts", {
        p_limit: 100,
      });

      expect(givenUp.parse(old).data).not.toContainEqual(expected);

      for (const [name, more] of [
        ["give_up_import", { p_held_token: null }],
        [
          "stop_claimed_import",
          { p_fencing_token: 1, p_code: "authority_lost" },
        ],
        [
          "settle_import_stop",
          {
            p_fencing_token: 1,
            p_is_sure: true,
            p_unsure_rows: 0,
            p_part_rows: 0,
          },
        ],
      ] as const) {
        await expect(
          asService(db, name, {
            p_expected_tenant_id: world.A,
            p_dispatch_request_id: randomUUID(),
            ...more,
          }),
          name,
        ).resolves.toEqual(answered("unknown_anchor"));
      }
    });
  });
});

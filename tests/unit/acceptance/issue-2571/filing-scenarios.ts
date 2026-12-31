import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { describe, expect, it, vi } from "vitest";

import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { deliver, drain, outbox, recover } from "../issue-2547/harness";
import type { SentEvent } from "../issue-2547/harness";
import { change as changeSwitch, REGISTRY } from "../issue-2552/harness";
import {
  pressConfirm,
  readImport,
  stage,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import { scan } from "../issue-2557/job-scenarios";
import {
  boundSources,
  COLUMNS,
  directory,
  FIELDS,
  fileOf,
} from "../issue-2569/people";
import { exhaustPauses } from "./waiting-deliveries";

export const filingImport = async (
  world: World,
  count = 1,
  bothFile = false,
) => {
  await turnOn(world);
  const bindings = boundSources();
  const s = stage(world, undefined, bindings);
  s.offer(FIELDS);
  const known = directory(s);
  known.add("Benedict", "ben@example.org");

  if (bothFile) {
    known.add("Anastasia", "ana@example.org");
  }

  const review = async (...rows: string[]) =>
    await toReview(s, fileOf(...rows), 1, COLUMNS, { name: "SiteStacker" });

  const first = await review(
    ...Array.from(
      { length: count },
      (_, i) => `Ben,Okoro,ben@example.org,B-${i}`,
    ),
  );

  const second = await review("Ana,Reyes,ana@example.org,A-1");

  const addAsNew = async (importId: string, row: number) => {
    const decided = await s.commands.decideRow(s.caller(), {
      operationId: randomUUID(),
      importId,
      planRevision: 1,
      row,
      seenDecision: null,
      choice: "add_as_new",
    });

    expect(decided.outcome).not.toBe("refused");
  };

  for (let row = 2; row < count + 2; row += 1) {
    await addAsNew(first.id, row);
  }

  if (bothFile) {
    await addAsNew(second.id, 2);
  }

  const answer = await pressConfirm(s, first.id);

  if (answer.outcome === "refused" || !answer.job) {
    throw new Error("First import did not start");
  }

  const box = outbox();
  await sendJob(answer.job, box.dispatcher);

  const job = createPeopleImportJob({
    owners: s.owners,
    sources: bindings.sources,
    access: s.ports.access,
    registry: REGISTRY,
  });

  const oneRow = {
    ...job,
    limits: async () =>
      await Promise.resolve({ chunkSize: 1, leaseSeconds: 60 }),
  };

  const run = async () => await drain(world.work, oneRow, box);
  const status = async () => (await readImport(s, second.id)).status;
  const confirm = async () => await pressConfirm(s, second.id);

  const deliverFor = async (id: string, events: SentEvent[]) => {
    const ids = (await world.work.requests())
      .filter(
        (request) =>
          request.subject_type === "import" && request.subject_id === id,
      )
      .map(({ id: key }) => key);

    const event = events.find(({ data }) =>
      ids.some((key) => key === data.dispatchRequestId),
    );

    if (!event) {
      throw new Error("No delivery for this import");
    }

    return await deliver(world.work, oneRow, box, event, 4);
  };

  const retry = async () => {
    const again = outbox();
    await world.work.expireLeases();
    await recover(world.work, again);

    return again.events;
  };

  return {
    s,
    box,
    oneRow,
    run,
    status,
    confirm,
    deliverFor,
    retry,
    first: first.id,
    second: second.id,
  };
};

export function describeFiling(makeWorld: () => Promise<World>, db: Client) {
  describe("while an import files possible duplicates", () => {
    it.each(["Confirm", "a scan"])(
      "starts once after five paused deliveries from %s",
      async (source) => {
        const world = await makeWorld();

        const { s, box, run, oneRow, confirm, status, second } =
          await filingImport(world);

        const file = s.owners.fileDuplicates;
        const observed: string[] = [];

        if (source === "a scan") {
          await expect(confirm()).resolves.toMatchObject({
            import: { status: "waiting_to_start" },
            job: undefined,
          });
        }

        vi.spyOn(s.owners, "fileDuplicates").mockImplementationOnce(
          async (question) => {
            if (source === "a scan") {
              await scan(world, box);
            } else {
              const answer = await confirm();

              if (answer.outcome === "refused" || !answer.job) {
                throw new Error("No request from Confirm during filing");
              }

              await sendJob(answer.job, box.dispatcher);
            }

            const request = (await world.work.requests()).find(
              (row) =>
                row.subject_id === second && row.subject_type === "import",
            );

            const event = box.events
              .splice(0)
              .find(({ data }) => data.dispatchRequestId === request?.id);

            if (!event) {
              throw new Error("No event was sent for the waiting import");
            }

            await exhaustPauses(world.work, oneRow, box, event);
            observed.push(await status());

            return await file(question);
          },
        );
        const results = await run();

        expect(observed).toEqual(["waiting_to_start"]);
        await expect(status()).resolves.toBe("done");
        expect(results).toMatchObject([
          { outcome: "completed", replayed: false },
          { outcome: "completed", replayed: false },
        ]);
        expect(s.asked).toHaveLength(2);
      },
    );

    it.each(["a lost assignment", "the kind switching off"])(
      "releases the place before a scan after %s during filing",
      async (why) => {
        const world = await makeWorld();
        const lost = why === "a lost assignment";

        const { s, first, run, confirm } = await filingImport(
          world,
          lost ? 1 : 2,
        );

        const file = s.owners.fileDuplicates;

        vi.spyOn(s.owners, "fileDuplicates").mockImplementationOnce(
          async (question) => {
            await (lost
              ? world.endAssignment(world.A)
              : changeSwitch(world, world.A, "people_import", false));

            return await file(question);
          },
        );
        await run();
        await expect(world.duplicates(first)).resolves.toHaveLength(
          lost ? 0 : 2,
        );

        await (lost ? s.handToColleague() : turnOn(world));

        await world.startFirstImporter(world.A);
        await world.endFirstImporter(world.A);
        await expect(confirm()).resolves.toMatchObject({
          import: { status: "importing" },
        });
      },
    );

    it("keeps staging and uploads in use while waiting, running and filing", async () => {
      const world = await makeWorld();

      const { s, first, second, confirm, run } = await filingImport(
        world,
        1,
        true,
      );

      const reasons = async (id: string) => {
        const { rows } = await db.query<{
          staging: string | null;
          upload: string | null;
        }>(
          `select a.kept_because as staging, b.kept_because as upload
             from tenant_guard.list_sweep_artifacts($1, 'imports', null, 1, $2) as a
             join public.imports_migration_uploads as u
               on u.tenant_id = $1 and u.import_id = a.artifact_id
             cross join lateral tenant_guard.list_sweep_artifacts($1, 'uploads', null, 1, u.id) as b`,
          [world.A, id],
        );

        return rows;
      };

      const inUse = [{ staging: "in_use", upload: "in_use" }];
      const finished = [{ staging: null, upload: null }];
      await expect(confirm()).resolves.toMatchObject({
        import: { status: "waiting_to_start" },
      });
      await expect(reasons(first)).resolves.toEqual(inUse);
      await expect(reasons(second)).resolves.toEqual(inUse);

      const file = s.owners.fileDuplicates;
      const during: unknown[] = [];
      vi.spyOn(s.owners, "fileDuplicates").mockImplementation(
        async (question) => {
          during.push([await reasons(first), await reasons(second)]);

          return await file(question);
        },
      );
      await run();
      expect(during).toEqual([
        [inUse, inUse],
        [finished, inUse],
      ]);
      await expect(reasons(first)).resolves.toEqual(finished);
      await expect(reasons(second)).resolves.toEqual(finished);
    });

    it("looks up the environment once across the whole filing", async () => {
      const world = await makeWorld();
      const { first, run } = await filingImport(world, 4);
      await run();
      await expect(world.duplicates(first)).resolves.toHaveLength(4);
      await db.query("begin");

      try {
        await db.query(
          `update public.workflow_dispatch_requests set lease_expires_at = now()
            where tenant_id = $1 and subject_type = 'import' and subject_id = $2`,
          [world.A, first],
        );
        await db.query("set local track_functions = 'pl'");
        await expect(
          db.query(
            "select tenant_guard.import_still_files_duplicates($1) as occupied",
            [world.A],
          ),
        ).resolves.toMatchObject({ rows: [{ occupied: false }] });
        await expect(
          db.query(`select calls::int from pg_stat_xact_user_functions
            where funcid = 'private.imports_environment()'::regprocedure`),
        ).resolves.toMatchObject({ rows: [{ calls: 1 }] });
      } finally {
        await db.query("rollback");
      }
    });

    it.each([
      "one chunk",
      "two chunks",
      "a crash",
      "a lost right",
      "ten lost sends",
    ])(
      "holds the place through %s, then starts the next import",
      async (scenario) => {
        const world = await makeWorld();
        const count = scenario === "two chunks" ? 2 : 1;

        const { s, run, status, confirm, deliverFor, retry, first, second } =
          await filingImport(world, count);

        await expect(confirm()).resolves.toMatchObject({
          import: { status: "waiting_to_start" },
        });
        const file = s.owners.fileDuplicates;
        const observed: string[] = [];

        const interrupted =
          scenario !== "one chunk" && scenario !== "two chunks";

        const during = outbox();
        vi.spyOn(s.owners, "fileDuplicates").mockImplementation(
          async (question) => {
            if (observed.length === 0) {
              await scan(world, during);
            }

            await deliverFor(second, during.events);
            observed.push(await status());

            if (interrupted && observed.length === 1) {
              throw new Error("The worker died");
            }

            return await file(question);
          },
        );
        await (interrupted
          ? expect(run()).rejects.toThrow("unexpected_failure")
          : run());
        expect(observed).toEqual(
          Array.from({ length: count }, () => "waiting_to_start"),
        );

        if (scenario === "ten lost sends") {
          for (let round = 0; round < 11; round += 1) {
            const events = await retry();
            await deliverFor(second, events);

            if ((await status()) === "done") {
              break;
            }
          }

          expect(
            (await world.work.requests()).find(
              (r) => r.subject_id === first && r.subject_type === "import",
            )?.status,
          ).toBe("dead_letter");
        } else if (interrupted) {
          if (scenario === "a lost right") {
            s.take("imports.run");
          }

          const resumed = await deliverFor(first, await retry());

          if (scenario === "a lost right") {
            expect(resumed).toMatchObject({
              outcome: "stopped",
              reason: "authority_lost",
            });
            s.limit("imports.run", new Date("2027-05-02T00:00:00Z"));
            await expect(
              s.queries.readImport(s.caller(), first),
            ).resolves.toMatchObject({
              filing: false,
              notice: expect.stringMatching(
                /possible duplicates wasn't finished because .*lost access/i,
              ) as unknown,
            });
          } else {
            expect(resumed.outcome).toBe("completed");
          }

          await deliverFor(second, await retry());
        }

        await expect(status()).resolves.toBe("done");

        const abandoned =
          scenario === "a lost right" || scenario === "ten lost sends";

        await expect(world.duplicates(first)).resolves.toHaveLength(
          abandoned ? 0 : count,
        );
        expect(s.people.size).toBe(count + 1);
        expect(s.asked).toHaveLength(count + 1);
      },
    );

    it("sends a new Confirm's own request without a recovery scan", async () => {
      const world = await makeWorld();
      const { s, box, run, confirm, status } = await filingImport(world);
      const file = s.owners.fileDuplicates;
      const observed: string[] = [];
      vi.spyOn(s.owners, "fileDuplicates").mockImplementationOnce(
        async (question) => {
          const answer = await confirm();
          observed.push(await status());

          if (answer.outcome !== "refused" && answer.job) {
            await sendJob(answer.job, box.dispatcher);
          }

          return await file(question);
        },
      );
      await run();
      expect(observed).toEqual(["waiting_to_start"]);
      await expect(status()).resolves.toBe("done");
    });

    it("keeps the older importer out until the filing ends", async () => {
      const world = await makeWorld();
      const { s, run } = await filingImport(world);
      const file = s.owners.fileDuplicates;

      const started = vi.fn(
        async () => await world.startFirstImporter(world.A),
      );

      vi.spyOn(s.owners, "fileDuplicates").mockImplementationOnce(
        async (question) => {
          await expect(started()).rejects.toMatchObject({
            code: "55000",
            message: "people_import_running",
          });

          return await file(question);
        },
      );
      await run();
      expect(started).toHaveBeenCalledOnce();
      await world.startFirstImporter(world.A);
    });
  });
}

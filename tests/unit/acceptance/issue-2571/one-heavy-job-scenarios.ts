import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import { createImportQueries } from "../../../../packages/api/src/admin/imports-migration/import-queries";
import { NOT_STARTED_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { deliver, drain, outbox, recover } from "../issue-2547/harness";
import type { SentEvent } from "../issue-2547/harness";
import { selfImportVersion } from "../issue-2551/fixtures";
import { change as changeSwitch, REGISTRY } from "../issue-2552/harness";
import {
  pressConfirm,
  readImport,
  stage,
  target,
  toReview,
  turnOn,
  upload,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { scan } from "../issue-2557/job-scenarios";

const subjectSchema = z.looseObject({
  subject: z.object({ type: z.string() }),
});

const PEOPLE = 3;
const LAST_ATTEMPT = 4;
const RUNNING = { outcome: "refused", code: "other_import_running" };

const AFTER_ANOTHER_PERSON =
  /^Waiting to start, after .+'s people import \(started .+\)\. /iu;

const BY_ITSELF = /^This import starts by itself in a few minutes\. /u;

export function describeOneHeavyJob(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      await turnOn(world, world.B);
    });

    const setting = () => {
      const state = { isPaused: false };
      const base = stage(world);

      const switchPause = async () => await Promise.resolve(state.isPaused);

      const s: Stage = {
        ...base,
        queries: createImportQueries({ ...base.ports, switchPause }),
      };

      const job = createPeopleImportJob({
        owners: s.owners,
        access: s.ports.access,
        registry: REGISTRY,
        switchPause,
      });

      return { s, job, box: outbox(), state };
    };

    type Setting = ReturnType<typeof setting>;

    const inMinistry = (s: Stage, tenantId: string): Stage => ({
      ...s,
      caller: () => s.caller(tenantId),
    });

    const statusOf = async (s: Stage, id: string) => {
      const view = await s.queries.readImport(s.caller(), id);

      if (view.outcome === "refused") {
        throw new Error(view.code);
      }

      return { code: view.status.code, notice: view.notice ?? "" };
    };

    const confirmOne = async (s: Stage) => {
      const { id } = await toReview(s);
      const answer = await pressConfirm(s, id);

      if (answer.outcome === "refused") {
        throw new Error(answer.code);
      }

      return { id, status: answer.import.status, job: answer.job };
    };

    const firstEvent = ({ box }: Setting): SentEvent => {
      const event = box.events.shift();

      if (event === undefined) {
        throw new Error("No event was sent");
      }

      return event;
    };

    const begin = async (all: Setting, count = 2, s = all.s) => {
      const ids: string[] = [];

      for (let index = 0; index < count; index += 1) {
        const { id, job } = await confirmOne(s);
        ids.push(id);

        if (job !== undefined) {
          await sendJob(job, all.box.dispatcher);
        }
      }

      const [one = "", two = "", three = ""] = ids;

      return { one, two, three };
    };

    const run = async ({ job, box }: Setting, event: SentEvent) =>
      await deliver(world.work, job, box, event, LAST_ATTEMPT);

    const runNext = async (all: Setting) => await run(all, firstEvent(all));

    const requestsOf = async (importId: string) => {
      const requests = await world.work.requests();

      return requests.filter(
        ({ subject_type: type, subject_id: subject }) =>
          type === "import" && subject === importId,
      );
    };

    const takeUpAgain = async ({ box }: Setting) => {
      await scan(world, box);
      await world.work.expireLeases();
      await recover(world.work, box);

      const again = box.events.filter(
        ({ data }) => subjectSchema.parse(data).subject.type === "import",
      );

      box.events.splice(0, box.events.length, ...again);
    };

    const nextIsAsked = async () => {
      const all = setting();
      const { one, two } = await begin(all);

      await expect(runNext(all)).resolves.toMatchObject({
        outcome: "completed",
      });
      expect(all.s.asked).toHaveLength(PEOPLE);

      return { all, one, two };
    };

    it("lets the second import wait, says after what, and starts it by itself", async () => {
      const all = setting();
      const { s, job, box } = all;
      const { one, two } = await begin(all);

      await expect(statusOf(s, one)).resolves.toMatchObject({
        code: "importing",
      });

      const waiting = await statusOf(s, two);

      expect(waiting.code).toBe("waiting_to_start");
      expect(waiting.notice).toMatch(AFTER_ANOTHER_PERSON);
      await expect(requestsOf(two)).resolves.toEqual([]);
      expect(box.events).toHaveLength(1);

      const ended = await drain(world.work, job, box);

      expect(ended.map(({ outcome }) => outcome)).toEqual([
        "completed",
        "completed",
      ]);
      await expect(statusOf(s, one)).resolves.toMatchObject({ code: "done" });
      await expect(statusOf(s, two)).resolves.toMatchObject({ code: "done" });
      expect(
        s.asked.map(({ origin }) =>
          origin.kind === "import" ? origin.importId : "",
        ),
      ).toEqual([one, one, one, two, two, two]);
    });

    it("starts waiting imports in the order of their Confirm, one at a time", async () => {
      const all = setting();
      const { one, two, three } = await begin(all, 3);

      await expect(requestsOf(three)).resolves.toEqual([]);
      await runNext(all);
      await expect(requestsOf(three)).resolves.toEqual([]);

      const older = await statusOf(all.s, three);

      expect(older.notice).toMatch(
        /^Waiting to start, after another import\./u,
      );

      await drain(world.work, all.job, all.box);

      const order = all.s.asked.map(({ origin }) =>
        origin.kind === "import" ? origin.importId : "",
      );

      expect([...new Set(order)]).toEqual([one, two, three]);
      expect(order).toHaveLength(PEOPLE * 3);
    });

    it("puts a new Confirm behind an older waiting import when nothing runs", async () => {
      const { all, two } = await nextIsAsked();
      const late = await confirmOne(all.s);

      expect(late).toMatchObject({
        status: "waiting_to_start",
        job: undefined,
      });
      await expect(statusOf(all.s, two)).resolves.toMatchObject({
        code: "waiting_to_start",
      });
      await drain(world.work, all.job, all.box);
      await expect(statusOf(all.s, two)).resolves.toMatchObject({
        code: "done",
      });
      await expect(statusOf(all.s, late.id)).resolves.toMatchObject({
        code: "done",
      });
    });

    it("doesn't hold up another ministry", async () => {
      const all = setting();
      await begin(all);
      const neighbour = await confirmOne(inMinistry(all.s, world.B));

      expect(neighbour.status).toBe("importing");
      expect(neighbour.job).toBeDefined();
    });

    it("refuses the second import when its profile lets nothing wait", async () => {
      const all = setting();
      const { two } = await begin(all, 1);

      const strict = {
        ...all.s,
        commands: createImportCommands({
          ...all.s.ports,
          profiles: { current: () => selfImportVersion },
        }),
      };

      const { id } = await toReview(strict);

      await expect(pressConfirm(strict, id)).resolves.toEqual(RUNNING);
      await expect(statusOf(all.s, id)).resolves.toMatchObject({
        code: "ready_to_review",
      });
      expect(two).toBe("");

      await drain(world.work, all.job, all.box);
      await expect(pressConfirm(strict, id)).resolves.toMatchObject({
        import: { status: "importing" },
      });
    });

    it("keeps a confirmed import as it was confirmed while it waits", async () => {
      const all = setting();
      const { two } = await begin(all);
      const record = await readImport(all.s, two);

      await expect(upload(all.s, record)).resolves.toEqual({
        outcome: "refused",
        code: "changed_elsewhere",
      });
      await expect(
        all.s.commands.buildPlan(all.s.caller(), target(record)),
      ).resolves.toEqual({ outcome: "refused", code: "changed_elsewhere" });
      await expect(pressConfirm(all.s, two)).resolves.toMatchObject({
        import: { status: "waiting_to_start" },
      });
      await expect(readImport(all.s, two)).resolves.toEqual(record);
      await expect(requestsOf(two)).resolves.toEqual([]);
    });

    it("frees the place when the running import is paused", async () => {
      const all = setting();
      const { one, two } = await begin(all);

      await changeSwitch(world, world.A, "people_import", false);
      await expect(runNext(all)).resolves.toEqual({
        outcome: "stopped",
        reason: "not_switched_on",
      });
      expect(all.s.asked).toEqual([]);
      await expect(requestsOf(two)).resolves.toHaveLength(1);

      const waiting = await statusOf(all.s, two);

      expect(waiting.code).toBe("waiting_to_start");
      expect(waiting.notice).toMatch(/^This kind of import is switched off/u);

      await turnOn(world);
      await drain(world.work, all.job, all.box);
      await expect(statusOf(all.s, two)).resolves.toMatchObject({
        code: "done",
      });
      await expect(statusOf(all.s, one)).resolves.toMatchObject({
        code: "importing",
      });
    });

    it("doesn't wait behind an import that was paused before Confirm", async () => {
      const all = setting();
      await begin(all, 1);
      await changeSwitch(world, world.A, "people_import", false);
      await runNext(all);
      await turnOn(world);

      const next = await confirmOne(all.s);

      expect(next.status).toBe("importing");
      expect(next.job).toBeDefined();
    });

    describe("checks again when its turn comes", () => {
      const stops: readonly (readonly [
        string,
        string,
        string,
        (all: Setting, two: string) => Promise<void>,
      ])[] = [
        [
          "the right of the person who confirmed is gone",
          "authority_lost",
          NOT_STARTED_WORDS.happened.authority_lost,
          async ({ s }) => {
            s.take("imports.run");
            await Promise.resolve();
          },
        ],
        [
          "the assignment of the person who confirmed has ended",
          "authority_lost",
          NOT_STARTED_WORDS.happened.authority_lost,
          async ({ s }) => {
            await world.endAssignment(world.A);
            await s.handToColleague();
          },
        ],
        [
          "the check is older than a day",
          "check_out_of_date",
          NOT_STARTED_WORDS.happened.check_out_of_date,
          async (_all, two) => {
            await world.agePlan(two, 25);
          },
        ],
        [
          "the rules changed",
          "check_out_of_date",
          NOT_STARTED_WORDS.happened.check_out_of_date,
          async ({ s }) => {
            s.changePolicy();
            await Promise.resolve();
          },
        ],
        [
          "the fields changed",
          "check_out_of_date",
          NOT_STARTED_WORDS.happened.check_out_of_date,
          async ({ s }) => {
            s.changeCatalog();
            await Promise.resolve();
          },
        ],
        [
          "the file is refused now",
          "file_not_safe",
          OUTCOMES.file_not_safe.reason,
          async ({ s }) => {
            s.say("refused");
            await Promise.resolve();
          },
        ],
      ];

      it.each(stops)(
        "stops for a person when %s",
        async (_change, reason, sentence, alter) => {
          const { all, two } = await nextIsAsked();
          await alter(all, two);

          await expect(runNext(all)).resolves.toMatchObject({
            outcome: "stopped",
            reason,
          });

          expect(all.s.asked).toHaveLength(PEOPLE);
          await expect(world.outcomes(two)).resolves.toEqual([]);

          const record = await readImport(all.s, two);

          expect(record.status).toBe("stopped");
          expect(record.stopped).toBe(reason);

          const { notice } = await statusOf(all.s, two);

          expect(notice).toBe(
            `${sentence} ${NOT_STARTED_WORDS.nothingAdded} ${NOT_STARTED_WORDS.nextStep}`,
          );

          await takeUpAgain(all);
          expect(all.box.events).toEqual([]);
        },
      );

      const waits: readonly (readonly [
        string,
        RegExp,
        (all: Setting) => Promise<() => Promise<void>>,
      ])[] = [
        [
          "the kind is switched off",
          /^This kind of import is switched off/u,
          async () => {
            await changeSwitch(world, world.A, "people_import", false);

            return async () => {
              await turnOn(world);
            };
          },
        ],
        [
          "imports are paused for the move to Asym",
          /^Imports are paused while your ministry moves/u,
          async ({ state }) => {
            state.isPaused = true;

            return await Promise.resolve(async () => {
              state.isPaused = false;
              await Promise.resolve();
            });
          },
        ],
        [
          "the file is being checked",
          BY_ITSELF,
          async ({ s }) => {
            s.say("checking");

            return await Promise.resolve(async () => {
              s.say("clean");
              await Promise.resolve();
            });
          },
        ],
      ];

      it.each(waits)(
        "keeps waiting while %s, and starts afterwards",
        async (_change, sentence, alter) => {
          const { all, two } = await nextIsAsked();
          const undo = await alter(all);

          await expect(runNext(all)).resolves.toEqual({ outcome: "paused" });

          const waiting = await statusOf(all.s, two);

          expect(waiting.code).toBe("waiting_to_start");
          expect(waiting.notice).toMatch(sentence);
          expect(all.s.asked).toHaveLength(PEOPLE);

          await undo();
          await takeUpAgain(all);
          await drain(world.work, all.job, all.box);
          await expect(statusOf(all.s, two)).resolves.toMatchObject({
            code: "done",
          });
        },
      );
    });

    it("gives the place to the next one when a waiting import is stopped", async () => {
      const all = setting();
      const { two, three } = await begin(all, 3);

      await runNext(all);
      await world.agePlan(two, 25);
      await drain(world.work, all.job, all.box);

      await expect(statusOf(all.s, two)).resolves.toMatchObject({
        code: "stopped",
      });
      await expect(statusOf(all.s, three)).resolves.toMatchObject({
        code: "done",
      });
    });

    it("never runs beside the first importer", async () => {
      const { all, two } = await nextIsAsked();
      const { id } = await toReview(all.s);
      await world.startFirstImporter(world.A);

      await expect(pressConfirm(all.s, id)).resolves.toEqual(RUNNING);
      await expect(runNext(all)).resolves.toEqual({ outcome: "paused" });
      expect(all.s.asked).toHaveLength(PEOPLE);

      const waiting = await statusOf(all.s, two);

      expect(waiting.code).toBe("waiting_to_start");
      expect(waiting.notice).toMatch(
        /^Waiting to start, after another import\./u,
      );

      await takeUpAgain(all);
      await expect(runNext(all)).resolves.toEqual({ outcome: "paused" });

      await world.endFirstImporter(world.A);
      await takeUpAgain(all);
      await drain(world.work, all.job, all.box);
      await expect(statusOf(all.s, two)).resolves.toMatchObject({
        code: "done",
      });
    });

    it("asks for the next one also while the first importer runs", async () => {
      const all = setting();
      const { two, three } = await begin(all, 3);

      await runNext(all);
      await world.startFirstImporter(world.A);
      await world.agePlan(two, 25);
      await expect(runNext(all)).resolves.toMatchObject({
        outcome: "stopped",
        reason: "check_out_of_date",
      });
      await expect(runNext(all)).resolves.toEqual({ outcome: "paused" });

      await world.endFirstImporter(world.A);
      await takeUpAgain(all);
      await drain(world.work, all.job, all.box);
      await expect(statusOf(all.s, three)).resolves.toMatchObject({
        code: "done",
      });
    });

    it("starts once when its request is delivered twice", async () => {
      const { all, two } = await nextIsAsked();
      const event = firstEvent(all);

      await expect(run(all, event)).resolves.toMatchObject({
        outcome: "completed",
        replayed: false,
      });

      const { revision } = await readImport(all.s, two);

      await expect(run(all, event)).resolves.toMatchObject({
        outcome: "completed",
        replayed: true,
      });
      expect(all.s.asked).toHaveLength(PEOPLE * 2);
      await expect(readImport(all.s, two)).resolves.toMatchObject({ revision });
    });

    it("goes on after a worker died, and only then starts the next one", async () => {
      const all = setting();
      const { one, two } = await begin(all);

      const dying = {
        ...world.work,
        rpc: async (
          name: string,
          args: Parameters<typeof world.work.rpc>[1],
        ) => {
          if (name === "record_import_outcomes") {
            throw new Error("The worker died");
          }

          return await world.work.rpc(name, args);
        },
      };

      await expect(
        deliver(dying, all.job, all.box, firstEvent(all)),
      ).rejects.toThrow();

      await expect(requestsOf(two)).resolves.toEqual([]);
      await expect(statusOf(all.s, two)).resolves.toMatchObject({
        code: "waiting_to_start",
      });

      await takeUpAgain(all);
      await drain(world.work, all.job, all.box);

      await expect(statusOf(all.s, one)).resolves.toMatchObject({
        code: "done",
      });
      await expect(statusOf(all.s, two)).resolves.toMatchObject({
        code: "done",
      });
      expect(all.s.people.size).toBe(PEOPLE * 2);
    });

    it("asks once for an import that waits, and again when its request was given up", async () => {
      const { all, two } = await nextIsAsked();
      const three = await confirmOne(all.s);

      await expect(requestsOf(two)).resolves.toHaveLength(1);

      for (const { id } of await requestsOf(two)) {
        await world.work.setRequest(id, {
          status: "dead_letter",
          lease_expires_at: null,
        });
      }

      await confirmOne(all.s);
      await expect(requestsOf(two)).resolves.toHaveLength(2);
      await expect(requestsOf(three.id)).resolves.toEqual([]);
    });

    it("tells nobody of another ministry what runs or waits", async () => {
      const all = setting();
      const { two } = await begin(all);

      await expect(
        all.s.queries.readImport(all.s.caller(world.B), two),
      ).resolves.toMatchObject({
        outcome: "refused",
        code: "import_not_found",
      });
      await expect(
        all.s.commands.confirm(all.s.caller(world.B), {
          operationId: randomUUID(),
          importId: two,
          planRevision: 1,
          expectedRevision: 1,
        }),
      ).resolves.toEqual({ outcome: "refused", code: "import_not_found" });
    });
  });
}

import { createHash, randomUUID } from "node:crypto";

import { importProfiles } from "@asym/lib/import/profiles";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { PART_BYTES } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import { createImportQueries } from "../../../../packages/api/src/admin/imports-migration/import-queries";
import {
  IMPORT_WORDS,
  NOT_STARTED_WORDS,
  WAITING_WORDS,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { requestWaitingImports } from "../../../../packages/api/src/workflows/waiting-imports";
import {
  clientOf as serviceClientOf,
  deliver,
  drain,
  outbox,
  recover,
} from "../issue-2547/harness";
import type { SentEvent } from "../issue-2547/harness";
import { selfImportVersion } from "../issue-2551/fixtures";
import {
  change as changeSwitch,
  clientOf,
  REGISTRY,
} from "../issue-2552/harness";
import {
  pressConfirm,
  readImport,
  readSentFile,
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

const BY_ITSELF = /^This import starts by itself when its turn comes\. /u;
const GIVEN_UP_AFTER = 10;
const LEASE_HELD = "workflow_chunk_lease_held";
const NOTHING_ASKED = { requested: 0, failed: 0 };
const ASKED_ONCE = { requested: 1, failed: 0 };

export function describeOneHeavyJob(
  title: string,
  makeWorld: () => Promise<World> | World,
  recoveryWork: (world: World) => World["work"] = (current) => current.work,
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

    const keepImports = ({ box }: Setting) => {
      const again = box.events.filter(
        ({ data }) => subjectSchema.parse(data).subject.type === "import",
      );

      box.events.splice(0, box.events.length, ...again);
    };

    const takeUpAgain = async (all: Setting) => {
      await world.work.expireLeases();
      await Promise.all([
        scan(world, all.box),
        recover(recoveryWork(world), all.box),
      ]);
      keepImports(all);
    };

    const askAgain = async ({ box }: Setting, limit?: number) =>
      await requestWaitingImports(
        { client: serviceClientOf(world.work), dispatcher: box.dispatcher },
        limit,
      );

    const giveUp = async (all: Setting) => {
      await scan(world, all.box);

      for (let sends = 0; sends <= GIVEN_UP_AFTER; sends += 1) {
        await world.work.expireLeases();
        await recover(world.work, all.box);
      }

      keepImports(all);
    };

    const failingAt = (failing: string): typeof world.work => ({
      ...world.work,
      rpc: async (name, args) => {
        if (name === failing) {
          throw new Error("The worker died");
        }

        return await world.work.rpc(name, args);
      },
    });

    const stoppingWhileWriting = async (all: Setting) => {
      const event = firstEvent(all);

      await expect(
        deliver(failingAt("record_import_outcomes"), all.job, all.box, event),
      ).rejects.toThrow();
      await changeSwitch(world, world.A, "people_import", false);
      await expect(run(all, event)).rejects.toThrow(LEASE_HELD);
      await turnOn(world);

      return event;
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

    describe("a file of two parts", () => {
      const NOTE = "n".repeat(64 * 1024);
      const ROWS = Math.ceil(PART_BYTES / NOTE.length);

      const longFile = [
        "First name,Last Name,Email,Shoe size",
        ...Array.from(
          { length: ROWS },
          (_value, row) => `Ana${row},Reyes,ana${row}@example.org,${NOTE}`,
        ),
      ].join("\n");

      const waiting = async () => {
        const all = setting();
        const { one } = await begin(all, 1);
        const { id, file } = await toReview(all.s, longFile, 1);
        const answer = await pressConfirm(all.s, id);

        expect(longFile.length).toBeGreaterThan(PART_BYTES);
        expect(longFile.length).toBeLessThan(2 * PART_BYTES);
        expect(answer).toMatchObject({
          import: { status: "waiting_to_start" },
          job: undefined,
        });

        return { all, one, two: id, fileId: file?.id ?? "" };
      };

      it("waits to start and then brings in every row", async () => {
        const { all, one, two } = await waiting();
        await drain(world.work, all.job, all.box);

        for (const id of [one, two]) {
          await expect(statusOf(all.s, id)).resolves.toMatchObject({
            code: "done",
          });
        }

        await expect(world.outcomes(two)).resolves.toHaveLength(ROWS);
      });

      it("doesn't start when its last part is another one by then", async () => {
        const { all, one, two, fileId } = await waiting();
        const held = all.s.files.get(`${world.A}/${fileId}`);

        if (held?.sealed === undefined) {
          throw new Error("The file is not stored");
        }

        held.bytes = held.bytes.with(held.bytes.length - 1, 0);
        held.sealed = {
          ...held.sealed,
          digest: createHash("sha256").update(held.bytes).digest("hex"),
        };
        await drain(world.work, all.job, all.box);

        await expect(statusOf(all.s, one)).resolves.toMatchObject({
          code: "done",
        });
        await expect(readImport(all.s, two)).resolves.toMatchObject({
          status: "stopped",
          stopped: "file_not_safe",
        });
        await expect(world.outcomes(two)).resolves.toEqual([]);
      });
    });

    it("reads a file again while another import runs, and then lets that one wait", async () => {
      const all = setting();
      const { s } = all;
      const { one } = await begin(all, 1);
      const before = await toReview(s);

      const asked = await s.commands.readAgain(s.caller(), {
        ...target(before),
        readRevision: 1,
        uploadId: before.file?.id ?? "",
      });

      await expect(pressConfirm(s, before.id)).resolves.toEqual({
        outcome: "refused",
        code: "file_being_checked",
      });
      await expect(readSentFile(s, asked)).resolves.toMatchObject([
        { outcome: "completed" },
      ]);
      await expect(statusOf(s, one)).resolves.toMatchObject({
        code: "importing",
      });
      await expect(pressConfirm(s, before.id)).resolves.toMatchObject({
        import: { status: "waiting_to_start" },
      });
      await expect(
        s.commands.readAgain(s.caller(), {
          ...target(await readImport(s, before.id)),
          readRevision: 2,
          uploadId: before.file?.id ?? "",
        }),
      ).resolves.toEqual({ outcome: "refused", code: "changed_elsewhere" });
      await drain(world.work, all.job, all.box);
      await expect(statusOf(s, before.id)).resolves.toMatchObject({
        code: "done",
      });
    });

    it("counts one Confirm when two pages press it while another import runs", async () => {
      const all = setting();
      const { s } = all;
      await begin(all, 1);
      const { id, revision } = await toReview(s);
      const seen = { planRevision: 1, expectedRevision: revision };

      const pressed = await Promise.all([
        pressConfirm(s, id, { ...seen, operationId: randomUUID() }),
        pressConfirm(s, id, { ...seen, operationId: randomUUID() }),
      ]);

      expect(pressed.map(({ outcome }) => outcome).toSorted()).toEqual([
        "existing",
        "recorded",
      ]);
      expect(pressed).toMatchObject([
        { import: { id, status: "waiting_to_start" }, job: undefined },
        { import: { id, status: "waiting_to_start" }, job: undefined },
      ]);
      await drain(world.work, all.job, all.box);
      await expect(requestsOf(id)).resolves.toHaveLength(1);
      await expect(world.outcomes(id)).resolves.toHaveLength(PEOPLE);
      expect(s.asked).toHaveLength(PEOPLE * 2);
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
          profiles: {
            ...importProfiles,
            current: (purpose) => {
              const { id, version } = importProfiles.current(purpose);

              return { ...selfImportVersion, id, version };
            },
          },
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
      await expect(
        pressConfirm(all.s, two, {
          expectedRevision: record.revision - 1,
        }),
      ).resolves.toMatchObject({
        import: { status: "waiting_to_start" },
      });
      await expect(readImport(all.s, two)).resolves.toEqual(record);
      await expect(requestsOf(two)).resolves.toEqual([]);
    });

    it("frees the place when the running import ends because its kind is switched off", async () => {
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
        code: "needs_attention",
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
      it.each(["right", "pause"])(
        "checks the %s again after waiting for the file verdict",
        async (change) => {
          const { all, two } = await nextIsAsked();
          const { custody } = all.s.owners;
          const verdict = custody.verdict;

          vi.spyOn(custody, "verdict").mockImplementationOnce(async (held) => {
            if (change === "right") {
              all.s.take("imports.run");
            } else {
              all.state.isPaused = true;
            }

            return await verdict(held);
          });

          await expect(runNext(all)).resolves.toMatchObject(
            change === "right"
              ? { outcome: "stopped", reason: "authority_lost" }
              : { outcome: "paused" },
          );
          expect(all.s.asked).toHaveLength(PEOPLE);
          await expect(world.outcomes(two)).resolves.toEqual([]);
          await expect(statusOf(all.s, two)).resolves.toMatchObject({
            code: change === "right" ? "stopped" : "waiting_to_start",
          });
        },
      );

      const stops: readonly (readonly [
        string,
        string,
        string,
        string,
        (all: Setting, two: string) => Promise<void>,
      ])[] = [
        [
          "the right of the person who confirmed is gone",
          "authority_lost",
          NOT_STARTED_WORDS.happened.authority_lost,
          NOT_STARTED_WORDS.nextStep,
          async ({ s }) => {
            s.take("imports.run");
            await Promise.resolve();
          },
        ],
        [
          "the assignment of the person who confirmed has ended",
          "authority_lost",
          NOT_STARTED_WORDS.happened.authority_lost,
          NOT_STARTED_WORDS.nextStep,
          async ({ s }) => {
            await world.endAssignment(world.A);
            await s.handToColleague();
          },
        ],
        [
          "the check is older than a day",
          "check_out_of_date",
          NOT_STARTED_WORDS.happened.check_out_of_date,
          NOT_STARTED_WORDS.nextStep,
          async (_all, two) => {
            await world.agePlan(two, 25);
          },
        ],
        [
          "the rules changed",
          "check_out_of_date",
          NOT_STARTED_WORDS.happened.check_out_of_date,
          NOT_STARTED_WORDS.nextStep,
          async ({ s }) => {
            s.changePolicy();
            await Promise.resolve();
          },
        ],
        [
          "the fields changed",
          "check_out_of_date",
          NOT_STARTED_WORDS.happened.check_out_of_date,
          NOT_STARTED_WORDS.nextStep,
          async ({ s }) => {
            s.changeCatalog();
            await Promise.resolve();
          },
        ],
        [
          "the file is refused now",
          "file_not_safe",
          OUTCOMES.file_not_safe.reason,
          "Start a new import with another file.",
          async ({ s }) => {
            s.say("refused");
            await Promise.resolve();
          },
        ],
        [
          "something harmful was found in the file",
          "file_infected",
          OUTCOMES.file_infected.reason,
          "Start a new import with another file.",
          async ({ s }) => {
            s.say("infected");
            await Promise.resolve();
          },
        ],
        [
          "its upload is gone",
          "changed_elsewhere",
          NOT_STARTED_WORDS.happened.changed_elsewhere,
          NOT_STARTED_WORDS.nextStep,
          async (_all, two) => {
            await world.loseUpload(two);
          },
        ],
      ];

      it.each(stops)(
        "stops for a person when %s",
        async (_change, reason, sentence, nextStep, alter) => {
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
            `${sentence} ${NOT_STARTED_WORDS.nothingAdded} ${nextStep}`,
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

    it("starts on the first scan after the older importer ends", async () => {
      const all = setting();
      const { s } = all;
      await world.startFirstImporter(world.A);
      const { id, revision } = await toReview(s);
      const seen = { expectedRevision: revision, operationId: randomUUID() };

      for (const outcome of ["recorded", "existing"]) {
        await expect(pressConfirm(s, id, seen)).resolves.toMatchObject({
          outcome,
          import: { status: "waiting_to_start" },
          job: undefined,
        });
      }

      await expect(requestsOf(id)).resolves.toMatchObject([
        { status: "pending" },
      ]);
      await world.endFirstImporter(world.A);
      await takeUpAgain(all);

      const outcomes = await drain(world.work, all.job, all.box);

      expect(
        outcomes.filter(({ outcome }) => outcome !== "not_acquired"),
      ).toMatchObject([{ outcome: "completed", replayed: false }]);
      await expect(statusOf(s, id)).resolves.toMatchObject({ code: "done" });
      expect(s.asked).toHaveLength(PEOPLE);
    });

    it("queues a fresh staff Confirm behind the first importer", async () => {
      const all = setting();
      await begin(all, 1);
      await expect(runNext(all)).resolves.toMatchObject({
        outcome: "completed",
      });
      await world.startFirstImporter(world.A);
      const { one: two } = await begin(all, 1);
      const { id } = await toReview(all.s);

      await expect(pressConfirm(all.s, id)).resolves.toMatchObject({
        outcome: "recorded",
        import: { status: "waiting_to_start" },
        job: undefined,
      });
      await expect(statusOf(all.s, id)).resolves.toMatchObject({
        code: "waiting_to_start",
        notice: expect.stringMatching(
          /^Waiting to start, after another import\./u,
        ) as unknown,
      });
      await takeUpAgain(all);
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
      await expect(statusOf(all.s, id)).resolves.toMatchObject({
        code: "done",
      });
    });

    it("asks for the next one also while the first importer runs", async () => {
      const all = setting();
      await begin(all, 1);
      await runNext(all);
      await world.startFirstImporter(world.A);
      const { one: two, two: three } = await begin(all, 2);
      await world.agePlan(two, 25);
      await takeUpAgain(all);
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

      await expect(
        deliver(
          failingAt("record_import_outcomes"),
          all.job,
          all.box,
          firstEvent(all),
        ),
      ).rejects.toThrow();

      await expect(requestsOf(two)).resolves.toEqual([]);
      await expect(statusOf(all.s, two)).resolves.toMatchObject({
        code: "waiting_to_start",
      });

      await takeUpAgain(all);
      await expect(requestsOf(one)).resolves.toMatchObject([
        { status: "dispatched" },
      ]);
      expect(all.box.events).toHaveLength(0);
      await expect(requestsOf(two)).resolves.toEqual([]);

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

    it("stops for a check that is too old also while the file is still being checked", async () => {
      const all = setting();
      const { two, three } = await begin(all, 3);

      await runNext(all);
      all.s.say("checking");
      await world.agePlan(two, 25);

      await expect(runNext(all)).resolves.toMatchObject({
        outcome: "stopped",
        reason: "check_out_of_date",
      });
      await expect(statusOf(all.s, two)).resolves.toMatchObject({
        code: "stopped",
      });
      await expect(requestsOf(three)).resolves.toHaveLength(1);
    });

    it("holds an import with an old check while its kind is off or the Switch pauses it", async () => {
      const { all, two } = await nextIsAsked();
      const event = firstEvent(all);
      await world.agePlan(two, 25);

      await changeSwitch(world, world.A, "people_import", false);
      await expect(run(all, event)).resolves.toEqual({ outcome: "paused" });
      await turnOn(world);
      all.state.isPaused = true;
      await expect(run(all, event)).resolves.toEqual({ outcome: "paused" });
      await expect(statusOf(all.s, two)).resolves.toMatchObject({
        code: "waiting_to_start",
      });
    });

    describe("when a start request was given up", () => {
      const givenUp = async (count = 2) => {
        const all = setting();
        const ids = await begin(all, count);
        await runNext(all);
        const events = [...all.box.events];
        await giveUp(all);

        return {
          all,
          ...ids,
          events: [...events, ...all.box.events.splice(0)],
        };
      };

      it("asks for the oldest again, once, and the line goes on", async () => {
        const { all, two, three } = await givenUp(3);

        await expect(requestsOf(two)).resolves.toMatchObject([
          { status: "dead_letter" },
        ]);
        await expect(askAgain(all)).resolves.toEqual(ASKED_ONCE);
        await expect(askAgain(all)).resolves.toEqual(NOTHING_ASKED);
        await expect(requestsOf(two)).resolves.toHaveLength(2);
        await expect(requestsOf(three)).resolves.toEqual([]);
        expect(all.box.events).toHaveLength(1);

        await drain(world.work, all.job, all.box);
        await expect(statusOf(all.s, two)).resolves.toMatchObject({
          code: "done",
        });
        await expect(statusOf(all.s, three)).resolves.toMatchObject({
          code: "done",
        });
        await expect(askAgain(all)).resolves.toEqual(NOTHING_ASKED);
      });

      it("counts a request that can't be sent, and leaves it to the next scan", async () => {
        const { all, two } = await givenUp();
        all.box.state.down = true;

        await expect(askAgain(all)).resolves.toEqual({
          requested: 0,
          failed: 1,
        });
        await expect(requestsOf(two)).resolves.toMatchObject([
          { status: "dead_letter" },
          { status: "failed" },
        ]);
        await expect(askAgain(all)).resolves.toEqual(NOTHING_ASKED);
      });

      it("starts nothing for a late event of that request", async () => {
        const { all, two, events } = await givenUp();

        expect(events.length).toBeGreaterThan(GIVEN_UP_AFTER / 2);

        for (const event of events) {
          await expect(run(all, event)).resolves.toMatchObject({
            outcome: "stopped",
            reason: "job_request_refused",
          });
        }

        expect(all.s.asked).toHaveLength(PEOPLE);
        await expect(statusOf(all.s, two)).resolves.toMatchObject({
          code: "waiting_to_start",
        });

        await expect(askAgain(all)).resolves.toEqual(ASKED_ONCE);
        await drain(world.work, all.job, all.box);
        await expect(statusOf(all.s, two)).resolves.toMatchObject({
          code: "done",
        });
      });

      it("gives the running import one more request before the next one", async () => {
        const all = setting();
        const { one, two } = await begin(all);

        await expect(
          deliver(
            failingAt("record_import_outcomes"),
            all.job,
            all.box,
            firstEvent(all),
          ),
        ).rejects.toThrow();
        await giveUp(all);

        await expect(requestsOf(one)).resolves.toMatchObject([
          { status: "dead_letter" },
        ]);
        await expect(askAgain(all)).resolves.toEqual(ASKED_ONCE);
        await expect(requestsOf(one)).resolves.toHaveLength(2);
        await expect(requestsOf(two)).resolves.toEqual([]);
        await expect(askAgain(all)).resolves.toEqual(NOTHING_ASKED);
        await drain(world.work, all.job, all.box);
        await expect(statusOf(all.s, two)).resolves.toMatchObject({
          code: "done",
        });
      });

      it("asks for no more ministries than the limit, and for the rest next time", async () => {
        const { all, two } = await givenUp();
        const neighbour = inMinistry(all.s, world.B);
        const other = await begin(all, 2, neighbour);
        await runNext(all);
        await giveUp(all);
        all.box.events.splice(0);

        await expect(askAgain(all, 1)).resolves.toEqual(ASKED_ONCE);

        const first = [
          ...(await requestsOf(two)),
          ...(await requestsOf(other.two)),
        ];

        expect(first).toHaveLength(3);
        await expect(askAgain(all, 1)).resolves.toEqual(ASKED_ONCE);
        await expect(requestsOf(two)).resolves.toHaveLength(2);
        await expect(requestsOf(other.two)).resolves.toHaveLength(2);
        await expect(askAgain(all, 1)).resolves.toEqual(NOTHING_ASKED);
      });
    });

    describe("while a stopping import still writes its batch", () => {
      it("sends after the last write outlasts five recovery scans", async () => {
        const all = setting();
        await begin(all, 1);
        const event = firstEvent(all);
        let waiting = "";

        const writing: typeof world.work = {
          ...world.work,
          rpc: async (name, args) => {
            if (name === "record_import_outcomes") {
              await changeSwitch(world, world.A, "people_import", false);
              await expect(run(all, event)).rejects.toThrow(LEASE_HELD);
              await turnOn(world);
              const second = await confirmOne(all.s);
              waiting = second.id;

              expect(second.job).toBeUndefined();
              await expect(requestsOf(waiting)).resolves.toEqual([]);

              for (let attempt = 0; attempt < 5; attempt += 1) {
                await scan(world, outbox());
                await expect(requestsOf(waiting)).resolves.toEqual([]);
              }

              await expect(statusOf(all.s, waiting)).resolves.toMatchObject({
                code: "waiting_to_start",
              });
            }

            return await world.work.rpc(name, args);
          },
        };

        await expect(
          deliver(writing, all.job, all.box, event),
        ).resolves.toMatchObject({
          outcome: "completed",
          replayed: false,
        });
        await expect(
          drain(world.work, all.job, all.box),
        ).resolves.toMatchObject([{ outcome: "completed", replayed: false }]);
        await expect(statusOf(all.s, waiting)).resolves.toMatchObject({
          code: "done",
        });
        await expect(requestsOf(waiting)).resolves.toHaveLength(1);
        expect(all.s.asked).toHaveLength(PEOPLE * 2);
      });

      it("keeps the next one waiting until that batch ends", async () => {
        const all = setting();
        const { one, two } = await begin(all);
        const event = await stoppingWhileWriting(all);

        await expect(statusOf(all.s, one)).resolves.toMatchObject({
          code: "stopping",
        });
        await expect(requestsOf(two)).resolves.toEqual([]);

        const waiting = await statusOf(all.s, two);

        expect(waiting.code).toBe("waiting_to_start");
        expect(waiting.notice).toMatch(AFTER_ANOTHER_PERSON);

        await world.work.expireLeases();
        await run(all, event);
        await expect(requestsOf(two)).resolves.toHaveLength(1);
        await drain(world.work, all.job, all.box);
        await expect(statusOf(all.s, two)).resolves.toMatchObject({
          code: "done",
        });
      });

      it("lets a new Confirm wait", async () => {
        const all = setting();
        await begin(all, 1);
        await stoppingWhileWriting(all);

        const late = await confirmOne(all.s);

        expect(late.status).toBe("waiting_to_start");
        await expect(requestsOf(late.id)).resolves.toEqual([]);

        await scan(world, all.box);
        await takeUpAgain(all);
        await drain(world.work, all.job, all.box);
        await expect(statusOf(all.s, late.id)).resolves.toMatchObject({
          code: "done",
        });
      });
    });

    it("starts the next one also when an import ends with a row that was refused", async () => {
      const all = setting();
      const { one, two } = await begin(all);
      let answered = 0;

      all.s.answers.next = () => {
        answered += 1;

        return answered === 1
          ? { outcome: "refused", code: "changed_since_check" }
          : undefined;
      };

      await drain(world.work, all.job, all.box);
      await expect(statusOf(all.s, one)).resolves.toMatchObject({
        code: "needs_attention",
      });
      await expect(statusOf(all.s, two)).resolves.toMatchObject({
        code: "done",
      });
    });

    it("keeps the first reason of an import that ended, and asks for the next one once", async () => {
      const all = setting();
      const { one, two } = await begin(all);
      const event = firstEvent(all);

      await changeSwitch(world, world.A, "people_import", false);
      await run(all, event);
      await turnOn(world);
      all.s.take("imports.run");

      await expect(run(all, event)).resolves.toMatchObject({
        outcome: "stopped",
        reason: "import_ended",
      });
      await expect(readImport(all.s, one)).resolves.toMatchObject({
        status: "needs_attention",
        stopped: "not_switched_on",
      });
      await expect(requestsOf(two)).resolves.toHaveLength(1);
    });

    it("gives the place to the next one when the owner refuses the person", async () => {
      const all = setting();
      const { one, two } = await begin(all);
      all.s.answers.next = () => ({ outcome: "authority_lost" });

      await expect(runNext(all)).resolves.toMatchObject({
        outcome: "stopped",
        reason: "authority_lost",
      });
      await expect(readImport(all.s, one)).resolves.toMatchObject({
        status: "needs_attention",
        stopped: "authority_lost",
      });
      await expect(requestsOf(two)).resolves.toHaveLength(1);

      all.s.answers.next = undefined;
      await drain(world.work, all.job, all.box);
      await expect(statusOf(all.s, two)).resolves.toMatchObject({
        code: "done",
      });
    });

    it("only waits a moment when the switch of a running import can't be read", async () => {
      const all = setting();
      const { one, two } = await begin(all);
      const event = firstEvent(all);

      const unreadable: typeof world.work = {
        ...world.work,
        rpc: async (name, args) =>
          name === "read_job_imports_switches"
            ? { code: "57014", message: "canceled" }
            : await world.work.rpc(name, args),
      };

      await expect(
        deliver(unreadable, all.job, all.box, event, LAST_ATTEMPT),
      ).resolves.toEqual({ outcome: "paused" });

      const record = await readImport(all.s, one);

      expect(record.status).toBe("importing");
      expect(record.stopped).toBeUndefined();
      await expect(requestsOf(two)).resolves.toEqual([]);

      await expect(run(all, event)).resolves.toMatchObject({
        outcome: "completed",
      });
      await expect(statusOf(all.s, one)).resolves.toMatchObject({
        code: "done",
      });
    });

    describe("stops nothing that runs when a second delivery fails its start check", () => {
      const overtaken = async (
        { job, box }: Setting,
        event: SentEvent,
        change: () => void,
      ) => {
        await expect(
          deliver(failingAt("record_import_outcomes"), job, box, event),
        ).rejects.toThrow();
        change();
      };

      const stillRuns = async ({ s }: Setting, id: string) => {
        const record = await readImport(s, id);

        expect(record.status).toBe("importing");
        expect(record.stopped).toBeUndefined();
      };

      it("because the rules changed", async () => {
        const { all, two } = await nextIsAsked();
        const event = firstEvent(all);
        let isFirst = true;

        const slower = createPeopleImportJob({
          owners: {
            ...all.s.owners,
            peopleFields: async (subject) => {
              if (isFirst) {
                isFirst = false;
                await overtaken(all, event, () => {
                  all.s.changePolicy();
                });
              }

              return await all.s.owners.peopleFields(subject);
            },
          },
          access: all.s.ports.access,
          registry: REGISTRY,
        });

        await expect(
          deliver(world.work, slower, all.box, event, LAST_ATTEMPT),
        ).resolves.toEqual({ outcome: "paused" });
        await stillRuns(all, two);

        await takeUpAgain(all);
        await drain(world.work, all.job, all.box);
        await expect(statusOf(all.s, two)).resolves.toMatchObject({
          code: "done",
        });
      });

      it("because the right is gone, and finds later that everybody was added", async () => {
        const { all, two } = await nextIsAsked();
        const event = firstEvent(all);
        const { access } = all.s.ports;
        let isFirst = true;

        if (access === undefined) {
          throw new Error("The stage has no access");
        }

        const slower = createPeopleImportJob({
          owners: all.s.owners,
          access: {
            ...access,
            readAccess: async (subject) => {
              if (isFirst) {
                isFirst = false;
                await overtaken(all, event, () => {
                  all.s.take("imports.run");
                });
              }

              return await access.readAccess(subject);
            },
          },
          registry: REGISTRY,
        });

        await expect(
          deliver(world.work, slower, all.box, event, LAST_ATTEMPT),
        ).resolves.toEqual({ outcome: "paused" });
        await stillRuns(all, two);

        await expect(run(all, event)).rejects.toThrow(LEASE_HELD);
        await expect(readImport(all.s, two)).resolves.toMatchObject({
          status: "stopping",
          stopped: "authority_lost",
        });
        await world.work.expireLeases();
        await expect(run(all, event)).resolves.toMatchObject({
          outcome: "completed",
          next: "none",
        });
        await expect(readImport(all.s, two)).resolves.toMatchObject({
          status: "done",
        });
      });
    });

    describe("says when it can't tell why an import waits", () => {
      it("can't read the switch of the kind", async () => {
        const { all, two } = await nextIsAsked();
        const { subject, ...caller } = all.s.caller();

        const client = clientOf(
          async (who, name, args) =>
            name.includes("switches")
              ? { code: "57014" }
              : await world.backend(who, name, args),
          { staffOf: world.A },
        );

        await expect(
          all.s.queries.readImport({ ...caller, subject, client }, two),
        ).resolves.toMatchObject({
          notice: `${WAITING_WORDS.kindUnreadable} ${IMPORT_WORDS.canLeave}`,
        });
      });

      it("can't read the right of the person who confirmed", async () => {
        const { all, two } = await nextIsAsked();
        const person = world.personOf(world.A);
        await all.s.handToColleague();
        const { access } = all.s.ports;

        if (access === undefined) {
          throw new Error("The stage has no access");
        }

        const queries = createImportQueries({
          ...all.s.ports,
          access: {
            ...access,
            readAccess: async (subject) => {
              if (subject.personId === person) {
                throw new Error("The permission service is unavailable.");
              }

              return await access.readAccess(subject);
            },
          },
        });

        await expect(
          queries.readImport(all.s.caller(), two),
        ).resolves.toMatchObject({
          notice: `${WAITING_WORDS.rightsUnreadable} ${IMPORT_WORDS.canLeave}`,
        });
      });
    });

    it("sends a person who can't prepare imports to somebody who can", async () => {
      const { all, two } = await nextIsAsked();
      await world.agePlan(two, 25);
      await runNext(all);
      all.s.take("imports.prepare");

      const { notice } = await statusOf(all.s, two);

      expect(notice).toBe(
        `${NOT_STARTED_WORDS.happened.check_out_of_date} ${NOT_STARTED_WORDS.nothingAdded} Ask a person who prepares imports to start a new one.`,
      );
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

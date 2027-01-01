import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import { createImportsList } from "../../../../packages/api/src/admin/imports-migration/import-list";
import { wantedIn } from "../../../../packages/api/src/admin/imports-migration/import-list-answer";
import {
  nameSheetRow,
  readSheet,
  rowsOf,
  uploadWorkbook,
} from "../issue-2564/harness";
import { PERSON_REFUSALS } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type {
  FoundWrite,
  ImportOwners,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { ImportSources } from "../../../../packages/api/src/admin/imports-migration/import-sources";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { workflowChunkEvent } from "../../../../packages/api/src/workflows/events";
import { requestWaitingImports } from "../../../../packages/api/src/workflows/waiting-imports";
import {
  clientOf as serviceClientOf,
  deliver,
  drain,
  outbox,
  recover,
} from "../issue-2547/harness";
import type { SentEvent, World as WorkflowWorld } from "../issue-2547/harness";
import { change as changeSwitch, REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  pressConfirm,
  readImport,
  saved,
  stage,
  target,
  toColumns,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import { scan } from "../issue-2557/job-scenarios";
import { csv, knownPeople } from "../issue-2568/known-people";
import {
  boundSources,
  COLUMNS,
  directory,
  FIELDS,
  fileOf,
  SOURCE_FIELD,
} from "../issue-2569/people";
import { fieldFilled } from "../issue-2586/receipts";
import { PAPER, PAPER_CASES } from "./paper";
import type { PaperCase } from "./paper";

const LAST_ATTEMPT = 4;
const GIVEN_UP_AFTER = 10;
const SMALL = { added: 3, filledIn: 1, same: 0 };

const refused = (code: string) => ({ outcome: "refused", code });

const named = (prefix: string, count: number) =>
  Array.from({ length: count }, (_value, index) => `${prefix}${index + 1}`);

export function describeEveryEnd(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
    });

    const setting = (s = stage(world), sources?: ImportSources) => {
      const people = knownPeople(s);

      const telemetry = {
        captureMessage: vi.fn(),
        captureError: vi.fn(),
        startTrace: () => ({ setAttributes: vi.fn(), end: vi.fn() }),
      };

      const job = createPeopleImportJob({
        telemetry,
        owners: s.owners,
        ...(sources && { sources }),
        access: s.ports.access,
        registry: REGISTRY,
      });

      return { s, people, job, telemetry, box: outbox() };
    };

    type Setting = ReturnType<typeof setting>;

    const inBatchesOf = (all: Setting, chunkSize: number): Setting => ({
      ...all,
      job: {
        ...all.job,
        limits: async () =>
          await Promise.resolve({ chunkSize, leaseSeconds: 60 }),
      },
    });

    const confirmReview = async ({ s, box }: Setting, id: string) => {
      const answer = await pressConfirm(s, id);

      if (answer.outcome === "refused") {
        throw new Error(answer.code);
      }

      if (answer.job !== undefined) {
        await sendJob(answer.job, box.dispatcher);
      }

      return id;
    };

    const confirmFile = async (
      all: Setting,
      { added, filledIn, same }: Readonly<typeof SMALL> = PAPER,
    ) => {
      const { s, people } = all;
      const known = named("Known", filledIn);
      const unchanged = named("Same", same);

      for (const name of known) {
        people.know(name);
      }

      for (const name of unchanged) {
        people.know(name, { employer: "Northside" });
      }

      const { file, columns } = csv(
        [...named("New", added), ...known, ...unchanged].map((name) => ({
          first_name: name,
          employer: "Northside",
        })),
      );

      const mapped = await toColumns(s, file, 1);

      const { id } = await checkRows(
        s,
        target(
          saved(
            await s.commands.confirmColumns(s.caller(), {
              ...target(mapped),
              columns,
            }),
          ),
        ),
      );

      return await confirmReview(all, id);
    };

    const press = async (
      { s, box }: Setting,
      importId: string,
      wish: "cancel" | "stop",
      operationId = randomUUID(),
    ) => {
      const answer = await s.commands.end(s.caller(), {
        operationId,
        importId,
        wish,
      });

      if (answer.outcome !== "refused" && answer.job !== undefined) {
        await sendJob(answer.job, box.dispatcher);
      }

      return answer;
    };

    const firstEvent = ({ box }: Setting): SentEvent => {
      const event = box.events.shift();

      if (event === undefined) {
        throw new Error("No event was sent");
      }

      return event;
    };

    const run = async (
      all: Setting,
      event = firstEvent(all),
      work = world.work,
      attempt = 0,
    ) => await deliver(work, all.job, all.box, event, attempt);

    const drainAll = async ({ job, box }: Setting) =>
      await drain(world.work, job, box);

    const resultsOf = async ({ s }: Setting, id: string) => {
      const view = await s.queries.readImport(s.caller(), id);

      if (view.outcome === "refused") {
        throw new Error(view.code);
      }

      const list = await createImportsList(s.ports).read(
        s.caller(),
        wantedIn(new URLSearchParams()),
      );

      if ("outcome" in list) {
        throw new Error(list.code);
      }

      const listed = list.imports.find((item) => item.id === id);
      expect(view.summary).toEqual(listed?.outcomes);
      expect(listed?.finishedAt).toBe(view.finishedAt);
      expect(listed?.reversalDeadline).toBe(view.reversalDeadline);
      expect(view.summary.reduce((sum, item) => sum + item.count, 0)).toBe(
        view.plan?.rows,
      );

      return {
        counts: Object.fromEntries(
          view.summary.map(({ code, count }) => [code, count]),
        ),
        finishedAt: view.finishedAt,
        deadline: view.reversalDeadline,
      };
    };

    it("keeps one result per corrected, excluded and held workbook row on replay", async () => {
      const all = setting();
      const { s, people } = all;
      people.know("Hidden");
      people.hide("Hidden");

      const rows = rowsOf([
        ["First name", "Employer"],
        [null, "North"],
        [null, "West"],
        ["Hidden", "South"],
      ]);

      const file = await uploadWorkbook(s, {
        sheets: [{ name: "People", rows }],
      });

      const read = saved(await readSheet(s, file, 1));
      const header = saved(await nameSheetRow(s, read, 1, 1));

      const mapped = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(header),
          columns: csv([{ first_name: "", employer: "" }]).columns,
        }),
      );

      const checked = await checkRows(s, target(mapped));

      const fixed = saved(
        await s.commands.editRows(s.caller(), {
          ...target(checked),
          planRevision: 1,
          action: "fix",
          row: 2,
          column: 1,
          seen: "",
          value: "Ana",
        }),
      );

      const excluded = saved(
        await s.commands.editRows(s.caller(), {
          ...target(fixed),
          planRevision: 1,
          action: "exclude",
          row: 3,
        }),
      );

      const { id, plan } = await checkRows(s, target(excluded));
      expect(plan?.groups).toMatchObject({ new: 1, left_out: 1, held: 1 });
      await confirmReview(all, id);
      const event = firstEvent(all);
      await run(all, event);
      await drainAll(all);
      const before = await resultsOf(all, id);
      expect(before.counts).toEqual({
        added: 1,
        not_added: 0,
        left_out: 1,
        held: 1,
      });
      expect(before.finishedAt).toBeTruthy();
      expect(before.deadline).toBeTruthy();
      await run(all, event);
      s.take("imports.prepare");
      s.take("imports.run");
      await expect(resultsOf(all, id)).resolves.toEqual(before);
      expect(s.asked.map(({ origin }) => origin.row)).toEqual([2]);
    });

    it("separates unanswered writes from later batches after a lost receipt", async () => {
      const all = setting();
      const id = await confirmFile(all, { added: 105, filledIn: 0, same: 6 });
      await expect(
        run(
          all,
          firstEvent(all),
          failingAt("record_import_outcomes"),
          LAST_ATTEMPT,
        ),
      ).rejects.toThrow();
      all.s.answers.wrote = () => ({ outcome: "unknown" });
      await drainAll(all);
      const result = await resultsOf(all, id);
      expect(result.counts).toEqual({
        added: 0,
        not_added: 0,
        no_change: 6,
        no_result: 100,
        not_reached: 5,
      });
    });

    const failingAt = (...failing: readonly string[]): WorkflowWorld => ({
      ...world.work,
      rpc: async (name, args) => {
        if (failing.includes(name)) {
          throw new Error("The worker died");
        }

        return await world.work.rpc(name, args);
      },
    });

    const requestsOf = async (importId: string) => {
      const requests = await world.work.requests();

      return requests.filter(
        ({ subject_type: type, subject_id: subject }) =>
          type === "import" && subject === importId,
      );
    };

    const takeUpAgain = async (all: Setting, work = world.work) => {
      await scan(world, all.box);
      await world.work.expireLeases();
      await recover(work, all.box, { jobs: [all.job] });

      const imports = all.box.events.splice(0).filter(({ data }) => {
        const { subject } = workflowChunkEvent.parse(data);

        return subject.type === "import";
      });

      all.box.events.push(...imports);
    };

    describe("a batch that stops part way", () => {
      const FULL = 100;
      const REST = 50;

      const withBatches = async (
        all: Setting,
        first: Readonly<Record<string, string>>,
        next: Readonly<Record<string, string>>,
      ) => {
        const blank = { employer: "", no_mail: "", no_contact: "" };

        const { file, columns } = csv([
          { ...blank, ...first },
          ...named("First", FULL - 1).map((name) => ({
            ...blank,
            first_name: name,
          })),
          { ...blank, ...next },
          ...named("Next", REST - 1).map((name) => ({
            ...blank,
            first_name: name,
          })),
        ]);

        const { id } = await toReview(all.s, file, 1, columns);
        await confirmReview(all, id);
        await run(all);

        return id;
      };

      const dieAndStop = async (all: Setting, id: string) => {
        await expect(run(all)).rejects.toThrow();
        await press(all, id, "stop");
        await takeUpAgain(all);
        await drainAll(all);

        return await resultsOf(all, id);
      };

      const noAdditions = ({ s }: Setting) => {
        const answer = s.answers.next;

        s.answers.next = (person) => {
          if (person.origin.row > FULL + 1) {
            throw new Error("The worker died");
          }

          return answer?.(person);
        };
      };

      it("counts rows proved untouched as not reached after an earlier row was partly saved", async () => {
        const all = setting();
        all.people.know("Part");
        noAdditions(all);
        all.s.crm.hooks.answer = ({ port, request }) =>
          port === "restrictPerson" && request.restriction === "no_contact"
            ? { outcome: "refused", code: "restriction_not_saved" }
            : undefined;

        const id = await withBatches(
          all,
          { first_name: "Part", no_mail: "yes", no_contact: "yes" },
          { first_name: "Next0" },
        );

        const { counts, deadline } = await dieAndStop(all, id);
        expect(counts).toEqual({
          added: FULL - 1,
          not_added: 0,
          not_filled_in: 1,
          not_reached: REST,
        });
        expect(deadline).toBeTruthy();
      });

      it("counts one partly saved row apart from the untouched rows of its batch", async () => {
        const all = setting();
        const part = all.people.know("Part");
        noAdditions(all);
        all.s.crm.hooks.answer = ({ port }) => {
          if (port === "fillInPerson") {
            throw new Error("The worker died");
          }
        };

        const id = await withBatches(
          all,
          { first_name: "First0" },
          { first_name: "Part", employer: "Northside", no_mail: "yes" },
        );

        const { counts, deadline } = await dieAndStop(all, id);
        expect(all.s.crm.personOf(part).restrictions).toContain("no_mail");
        expect(counts).toEqual({
          added: FULL,
          not_added: 0,
          partly_saved: 1,
          not_reached: REST - 1,
        });
        expect(deadline).toBeTruthy();
      });

      it("counts only the row without an answer as no result", async () => {
        const all = setting();
        noAdditions(all);

        const id = await withBatches(
          all,
          { first_name: "First0" },
          { first_name: "Next0" },
        );

        all.s.answers.wrote = (identity) =>
          identity.endsWith(`/row/${FULL + 2}`)
            ? { outcome: "unknown" }
            : undefined;

        const { counts } = await dieAndStop(all, id);
        expect(counts).toEqual({
          added: FULL,
          not_added: 0,
          no_result: 1,
          not_reached: REST - 1,
        });
      });

      it("leaves a row that Confirm left out apart from rows without a result", async () => {
        const all = setting();
        all.people.know("Hidden");

        const { file, columns } = csv(
          ["Hidden", "Ana", "Ben"].map((name) => ({
            first_name: name,
            employer: "Northside",
          })),
        );

        const { id } = await toReview(all.s, file, 1, columns);
        all.people.hide("Hidden");
        await confirmReview(all, id);

        const failing = failingAt(
          "record_import_outcomes",
          "settle_import_stop",
        );

        await expect(
          run(all, firstEvent(all), failing, LAST_ATTEMPT),
        ).rejects.toThrow();
        await expect(
          run(all, firstEvent(all), failing, LAST_ATTEMPT),
        ).rejects.toThrow();

        const { counts } = await resultsOf(all, id);
        expect(counts).toEqual({
          added: 0,
          not_added: 0,
          no_result: 2,
          not_reached: 1,
        });
      });
    });

    const expectSignal = (all: Setting, id: string, outcome: string) => {
      expect(all.telemetry.captureMessage.mock.calls).toEqual([
        [
          "M-Q19-3 for engineering_on_call",
          "warning",
          {
            importId: id,
            tenantId: world.A,
            outcome,
            monitorId: "M-Q19-3",
            owner: "engineering_on_call",
            comparison: "above",
            limit: 0,
            observed: 1,
          },
        ],
      ]);
    };

    const net = async ({ box, telemetry }: Setting) =>
      await requestWaitingImports({
        telemetry,
        client: serviceClientOf(world.work),
        dispatcher: box.dispatcher,
      });

    const writtenOutcomes = new Set(["added", "filled_in", "kept"]);

    const endOf = async ({ s }: Setting, id: string) => {
      const { status, stopped } = await readImport(s, id);
      const outcomes = await world.outcomes(id);

      const written = outcomes.filter(({ outcome }) =>
        writtenOutcomes.has(outcome),
      ).length;

      return {
        status,
        reason: stopped,
        written,
        refused: outcomes.length - written,
        recorded: outcomes.length,
      };
    };

    const goOn = async (
      { s, box }: Setting,
      request: ReturnType<typeof target>,
    ) => {
      const answer = await s.commands.resume(s.caller(), request);

      if (answer.outcome !== "recorded" || !answer.job) {
        throw new Error(
          JSON.stringify(
            answer.outcome === "refused" ? answer.code : answer.outcome,
          ),
        );
      }

      await sendJob(answer.job, box.dispatcher);
    };

    const stopBetweenBatches = async (all: Setting, id: string) => {
      firstEvent(all);
      await press(all, id, "stop");
      await expect(endOf(all, id)).resolves.toMatchObject({
        status: "needs_attention",
        reason: "stopped_by_person",
      });
    };

    const decided = async (
      choice: "use_match" | "add_as_new",
      decidedRow: 2 | 102,
    ) => {
      const all = setting();
      const { s } = all;
      const primary = all.people.know("Ben");
      const other = all.people.know("Benedict");

      s.answers.match = ({ row }) =>
        row === decidedRow
          ? {
              match: "uncertain",
              reason: "uncertain_match",
              record: { id: primary, revision: "r1" },
              fitted: [primary, other].map((id) => ({
                id,
                revision: "r1",
              })),
            }
          : { match: "none" };

      const names = named("Jane", 100);

      if (decidedRow === 2) {
        names.unshift("Ben");
      } else {
        names.push("Ben");
      }

      const { file, columns } = csv(
        names.map((name) => ({
          first_name: name,
          employer: "Northside",
        })),
      );

      const { id } = await toReview(s, file, 1, columns);
      await expect(
        s.commands.decideRow(s.caller(), {
          operationId: randomUUID(),
          importId: id,
          planRevision: 1,
          row: decidedRow,
          seenDecision: null,
          ...(choice === "use_match" && { recordId: primary }),
          choice,
        }),
      ).resolves.toMatchObject({ outcome: "recorded" });
      await confirmReview(all, id);

      return { all, id, other };
    };

    describe("staff resume", () => {
      const stopped = async (all: Setting, filledIn = 0) => {
        const id = await confirmFile(all, { added: 102, filledIn, same: 0 });
        await run(all);
        firstEvent(all);
        await press(all, id, "stop");
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "needs_attention",
          written: 100,
        });

        return target(await readImport(all.s, id));
      };

      it("offers only Stop after a colleague resumes a partly written first batch", async () => {
        const all = setting();
        const { s } = all;
        const id = await confirmFile(all, { added: 5, filledIn: 0, same: 0 });
        s.answers.next = ({ origin }) =>
          origin.row === 5 ? { outcome: "authority_lost" } : undefined;

        await drainAll(all);
        await s.handToColleague();
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "needs_attention",
          written: 3,
        });
        await goOn(all, target(await readImport(s, id)));
        await expect
          .soft(s.queries.readImport(s.caller(), id))
          .resolves.toMatchObject({
            end: { wish: "stop", label: "Stop after this batch" },
          });
        await expect(press(all, id, "cancel")).resolves.toEqual(
          refused("import_has_started_saving"),
        );
        await expect(press(all, id, "stop")).resolves.toMatchObject({
          outcome: "recorded",
          import: { status: "needs_attention" },
        });
        await expect(endOf(all, id)).resolves.toMatchObject({ written: 3 });
      });

      it("refuses the older importer, another run, a stale page and a final result", async () => {
        const all = setting();
        const { s } = all;
        const request = await stopped(all);
        await world.startFirstImporter(world.A);
        await expect(
          s.commands.resume(s.caller(), request),
        ).resolves.toMatchObject(refused("other_import_running"));
        await world.endFirstImporter(world.A);
        const other = await confirmFile(all, SMALL);
        await expect(
          s.commands.resume(s.caller(), request),
        ).resolves.toMatchObject(refused("other_import_running"));
        await drainAll(all);
        await expect(
          s.commands.resume(s.caller(), target(await readImport(s, other))),
        ).resolves.toMatchObject(refused("import_ended"));
        await expect(
          s.commands.resume(s.caller(), {
            ...request,
            expectedRevision: request.expectedRevision - 1,
          }),
        ).resolves.toMatchObject(refused("changed_elsewhere"));
        await goOn(all, request);
        await drainAll(all);
        await expect(endOf(all, request.importId)).resolves.toMatchObject({
          status: "done",
          written: 102,
        });
      });

      it("lets an import go first that waits already, also when nothing runs", async () => {
        const all = setting();
        const { s } = all;
        const request = await stopped(all);
        await world.startFirstImporter(world.A);
        const waiting = await confirmFile(all, SMALL);
        await world.endFirstImporter(world.A);
        await expect(endOf(all, waiting)).resolves.toMatchObject({
          status: "waiting_to_start",
        });
        await expect(
          s.commands.resume(s.caller(), request),
        ).resolves.toMatchObject(refused("other_import_running"));
        await takeUpAgain(all);
        await drainAll(all);
        await expect(endOf(all, waiting)).resolves.toMatchObject({
          status: "done",
        });
        await goOn(all, request);
        await drainAll(all);
        await expect(endOf(all, request.importId)).resolves.toMatchObject({
          status: "done",
          written: 102,
        });
      });

      it("counts only its own rows in the result of a batch that was partly saved before", async () => {
        const all = inBatchesOf(setting(), 4);
        const { s } = all;
        const id = await confirmFile(all, { added: 5, filledIn: 0, same: 0 });
        s.answers.next = ({ origin }) =>
          origin.row === 5 ? { outcome: "authority_lost" } : undefined;

        await drainAll(all);
        await expect(endOf(all, id)).resolves.toMatchObject({ recorded: 3 });
        s.answers.next = undefined;
        await s.handToColleague();
        await goOn(all, target(await readImport(s, id)));
        await expect(run(all)).resolves.toMatchObject({
          outcome: "completed",
          result: { added: 1, notAdded: 0 },
        });
        await expect(run(all)).resolves.toMatchObject({
          outcome: "completed",
          result: { added: 1, notAdded: 0 },
        });
      });

      it.each([
        ["staff resume", true],
        ["worker retry after field loss", true],
        ["staff resume", false],
      ] as const)(
        "keeps only the owner's email omission after an unanswered batch (%s, still held: %s)",
        async (how, held) => {
          const all = setting(stage(world, undefined, boundSources()));
          const { s } = all;
          s.offer(FIELDS);
          const known = directory(s);
          known.add("Mary", "home@example.org");

          const { id } = await toReview(
            s,
            fileOf("John,Reyes,home@example.org,", "Cy,Lind,cy@example.org,"),
            1,
            COLUMNS,
            { name: "SiteStacker" },
          );

          await expect(
            s.commands.decideRow(s.caller(), {
              operationId: randomUUID(),
              importId: id,
              planRevision: 1,
              row: 2,
              seenDecision: null,
              choice: "add_as_new",
            }),
          ).resolves.not.toMatchObject({ outcome: "refused" });
          await confirmReview(all, id);

          if (!held) {
            s.answers.holdersNow = () => [];
          }

          await expect(
            run(all, firstEvent(all), failingAt("record_import_outcomes")),
          ).rejects.toThrow();
          expect(s.asked).toHaveLength(2);
          expect(s.addedWithout.size).toBe(held ? 1 : 0);

          if (how === "staff resume") {
            s.answers.wrote = () => ({ outcome: "unknown" });
            s.take("imports.run");
            await takeUpAgain(all);
            await drainAll(all);
            await expect(endOf(all, id)).resolves.toMatchObject({
              status: "needs_attention",
              reason: "write_not_confirmed",
              recorded: 0,
            });
            await s.handToColleague();
            s.answers.wrote = undefined;
            await goOn(all, target(await readImport(s, id)));
          } else {
            s.answers.mayEdit = (key) => key !== "last_name";
            await takeUpAgain(all);
          }

          await drainAll(all);
          expect(s.asked).toHaveLength(2);
          await expect(world.outcomes(id)).resolves.toMatchObject([
            {
              row_number: 2,
              outcome: "added",
              left_out_fields: held ? ["email"] : null,
            },
            { row_number: 3, outcome: "added", left_out_fields: null },
          ]);
          await expect(
            s.queries.readOutcomes(s.caller(), {
              importId: id,
              outcome: "added",
            }),
          ).resolves.toMatchObject({
            rows: [
              {
                row: 2,
                happened: "Added",
                notes: held
                  ? [
                      "Added without the email address, which belongs to somebody already in Asym.",
                    ]
                  : [],
              },
              { row: 3, happened: "Added", notes: [] },
            ],
          });
        },
      );

      it("checks lost receipts before retrying a resumed batch, including a matched person", async () => {
        const all = setting();
        const request = await stopped(all, 1);
        await all.s.handToColleague();
        await goOn(all, request);
        await expect(
          run(all, firstEvent(all), failingAt("record_import_outcomes")),
        ).rejects.toThrow();
        expect(all.s.asked).toHaveLength(102);
        expect(all.s.crm.asked).toHaveLength(1);
        await takeUpAgain(all);
        await drainAll(all);
        await expect(endOf(all, request.importId)).resolves.toMatchObject({
          status: "done",
          written: 103,
        });
        expect(all.s.asked).toHaveLength(102);
        expect(all.s.crm.asked).toHaveLength(1);
      });

      it("makes no new write until the previous person's unanswered rows are known", async () => {
        const all = setting();
        const { s } = all;
        const id = await confirmFile(all, SMALL);
        await expect(
          run(all, firstEvent(all), failingAt("record_import_outcomes")),
        ).rejects.toThrow();
        s.answers.wrote = () => ({ outcome: "unknown" });
        s.take("imports.run");
        await takeUpAgain(all);
        await drainAll(all);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "needs_attention",
          reason: "write_not_confirmed",
          recorded: 0,
        });
        await s.handToColleague();
        await expect(resultsOf(all, id)).resolves.toMatchObject({
          counts: { no_result: 4 },
        });
        await goOn(all, target(await readImport(s, id)));
        await expect(resultsOf(all, id)).resolves.toMatchObject({
          counts: { waiting: 4 },
          finishedAt: null,
          deadline: null,
        });
        await drainAll(all);
        expect(s.asked).toHaveLength(3);
        expect(s.crm.asked).toHaveLength(1);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "needs_attention",
          reason: "write_not_confirmed",
          recorded: 0,
        });
        s.answers.wrote = undefined;
        await expect(resultsOf(all, id)).resolves.toMatchObject({
          counts: { no_result: 4 },
        });
        await goOn(all, target(await readImport(s, id)));
        await expect(resultsOf(all, id)).resolves.toMatchObject({
          counts: { waiting: 4 },
          finishedAt: null,
          deadline: null,
        });
        await drainAll(all);
        expect(s.asked).toHaveLength(3);
        expect(s.crm.asked).toHaveLength(1);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "done",
          written: 4,
        });
      });

      it("starts only once, identifies the other start and accepts a retry of the winner", async () => {
        const all = setting();
        const { s } = all;
        const start = await stopped(all);
        const other = { ...start, operationId: randomUUID() };
        const asks = [start, other];

        const answers = await Promise.all(
          asks.map(
            async (request) => await s.commands.resume(s.caller(), request),
          ),
        );

        expect(answers).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ outcome: "recorded" }),
            refused("already_running"),
          ]),
        );

        const winner =
          answers.findIndex((answer) => answer.outcome === "recorded") === 0
            ? start
            : other;

        await expect(
          s.commands.resume(s.caller(), winner),
        ).resolves.toMatchObject({ outcome: "existing", job: undefined });
        await expect(requestsOf(start.importId)).resolves.toHaveLength(3);
      });

      it.each([0, 1])(
        "offers and starts a resume without reading review cells (%i remaining matches)",
        async (matches) => {
          const calls: string[] = [];

          const all = setting(
            stage({
              ...world,
              work: {
                ...world.work,
                rpc: async (name, args) => {
                  calls.push(name);

                  return await world.work.rpc(name, args);
                },
              },
            }),
          );

          const { s } = all;
          const request = await stopped(all, matches);
          calls.length = 0;
          await expect(
            s.queries.readImport(s.caller(), request.importId),
          ).resolves.toMatchObject({
            resume: { remaining: 2 + matches },
          });
          await goOn(all, request);
          expect(calls).not.toContain("read_import_review_rows");
        },
      );

      it.each([
        ["use_match", "Ben"],
        ["use_match", "Benedict"],
        ["add_as_new", "Benedict"],
      ] as const)(
        "refuses a resume when the pending decision %s hides %s",
        async (choice, hidden) => {
          const { all, id } = await decided(choice, 102);
          const { s } = all;
          await run(all);
          firstEvent(all);
          await press(all, id, "stop");
          await s.handToColleague();
          const request = target(await readImport(s, id));
          await expect(
            s.queries.readImport(s.caller(), id),
          ).resolves.toMatchObject({
            resume: { remaining: 1 },
          });
          all.people.hide(hidden);
          await expect
            .soft(s.queries.readImport(s.caller(), id))
            .resolves.not.toHaveProperty("resume.remaining");
          await expect(
            s.commands.resume(s.caller(), request),
          ).resolves.toMatchObject(refused("access_refused"));
          await expect(requestsOf(id)).resolves.toHaveLength(2);
        },
      );

      it("rechecks sight even for a match in a later batch and refuses a lost run right", async () => {
        const all = setting();
        const { s } = all;
        const request = await stopped(all, 1);
        await s.handToColleague();
        s.answers.sight = () => ({ sight: "hidden" });
        await expect(
          s.commands.resume(s.caller(), request),
        ).resolves.toMatchObject(refused("access_refused"));
        expect(
          await s.queries.readImport(s.caller(), request.importId),
        ).not.toHaveProperty("resume.remaining");
        s.take("imports.run");
        await expect(
          s.commands.resume(s.caller(), request),
        ).resolves.toMatchObject(refused("access_refused"));
        await expect(requestsOf(request.importId)).resolves.toHaveLength(2);
      });

      it.each([
        ["employer", "Employer"],
        ["no_mail", "No mail"],
      ])(
        "leaves the remaining rows for a colleague who may edit %s",
        async (key, label) => {
          const all = setting();
          const { s } = all;

          const { file, columns } = csv(
            named("New", 105).map((name) => ({
              first_name: name,
              employer: "Northside",
              no_mail: "yes",
            })),
          );

          const { id } = await toReview(s, file, 1, columns);
          await confirmReview(all, id);
          await run(all);
          firstEvent(all);
          await press(all, id, "stop");
          await s.handToColleague();
          s.answers.mayEdit = (field) => field !== key;
          const request = target(await readImport(s, id));
          const view = await s.queries.readImport(s.caller(), id);
          const happened = `You can't edit ${label}, so you can't go on with this import.`;
          const nextStep = "Ask someone who can.";
          expect.soft(view).not.toHaveProperty("resume.remaining");
          expect
            .soft(view)
            .toHaveProperty(
              "notice",
              expect.stringContaining(`${happened} ${nextStep}`),
            );
          await expect(
            s.commands.resume(s.caller(), request),
          ).resolves.toMatchObject({
            ...refused("access_refused"),
            advice: { happened, nextStep },
          });
          await expect(endOf(all, id)).resolves.toMatchObject({
            status: "needs_attention",
            recorded: 100,
          });
          await expect(requestsOf(id)).resolves.toHaveLength(2);
          s.answers.mayEdit = undefined;
          await goOn(all, request);
          await drainAll(all);
          await expect(endOf(all, id)).resolves.toMatchObject({
            status: "done",
            written: 105,
          });
        },
      );

      it.each([true, false])(
        "keeps the field omitted at Confirm when another person goes on (Prepare: %s)",
        async (prepares) => {
          const calls: unknown[] = [];

          const all = setting(
            stage({
              ...world,
              backend: async (who, name, args) => {
                if (name === "resume_data_import") {
                  calls.push(args.p_left_out_fields);
                }

                return await world.backend(who, name, args);
              },
            }),
          );

          const { s } = all;

          const { file, columns } = csv(
            named("New", 102).map((name) => ({
              first_name: name,
              employer: "Northside",
            })),
          );

          const { id } = await toReview(s, file, 1, columns);
          s.answers.mayEdit = (field) => field !== "employer";

          const answer = await pressConfirm(s, id, {
            notWritten: ["employer"],
          });

          if (answer.outcome === "refused" || !answer.job) {
            throw new Error("No work after Confirm");
          }

          await sendJob(answer.job, all.box.dispatcher);
          await run(all);
          firstEvent(all);
          await press(all, id, "stop");
          await s.handToColleague();

          if (!prepares) {
            s.take("imports.prepare");
          }

          const request = target(await readImport(s, id));
          await expect(
            s.queries.readImport(s.caller(), id),
          ).resolves.toMatchObject({
            resume: { remaining: 2 },
          });
          s.answers.mayEdit = undefined;
          await goOn(all, request);
          expect(calls).toEqual([["employer"]]);
          await drainAll(all);
          expect(s.asked).toHaveLength(102);
          expect(JSON.stringify(s.asked)).not.toContain("Northside");
        },
      );

      it("leaves an optional field out if the right ends after the colleague goes on", async () => {
        const all = setting();
        const { s } = all;
        const request = await stopped(all);
        await s.handToColleague();
        await goOn(all, request);
        s.answers.mayEdit = (field) => field !== "employer";
        await drainAll(all);
        expect(s.asked).toHaveLength(102);
        expect(JSON.stringify(s.asked.at(99))).toContain("Northside");
        expect(JSON.stringify(s.asked.at(100))).not.toContain("Northside");
        await expect(
          s.queries.readImport(s.caller(), request.importId),
        ).resolves.toMatchObject({
          notWritten: [
            {
              field: "employer",
              happened:
                "Not written from row 102 on: Employer. The person importing these rows couldn't edit this field.",
            },
          ],
        });
        await expect(endOf(all, request.importId)).resolves.toMatchObject({
          status: "done",
          written: 102,
        });
      });

      const withoutRightFor = ({ s }: Setting, key: string) => {
        s.answers.mayEdit = (field) => field !== key;
      };

      const colleagueGoesOn = async (all: Setting, id: string) => {
        const { s } = all;
        await s.handToColleague();
        s.answers.mayEdit = undefined;
        await goOn(all, target(await readImport(s, id)));
      };

      const rowsWith = ({ s }: Setting, key: string) =>
        s.asked.flatMap(({ origin, values, restrictions }) =>
          values.some(({ field }) => field === key) ||
          restrictions.includes(key)
            ? [origin.row]
            : [],
        );

      const notWrittenIn = async ({ s }: Setting, id: string) => {
        const view = await s.queries.readImport(s.caller(), id);

        if (view.outcome === "refused") {
          throw new Error(view.code);
        }

        return view.notWritten.map(({ happened }) => happened);
      };

      const couldNotEdit =
        "The person importing these rows couldn't edit this field.";

      it.each([
        ["employer", "Employer", "added"],
        ["no_mail", "No mail", "not_added"],
        ["first_name", "First name", "not_added"],
      ])(
        "writes %s again for a colleague who may edit it, after the right ended in the first run",
        async (key, label, without) => {
          const all = inBatchesOf(setting(), 2);
          const { s } = all;

          const { file, columns } = csv(
            named("New", 6).map((name) => ({
              first_name: name,
              employer: "Northside",
              no_mail: "yes",
            })),
          );

          const { id } = await toReview(s, file, 1, columns);
          await confirmReview(all, id);
          await run(all);
          withoutRightFor(all, key);
          await run(all);
          await stopBetweenBatches(all, id);
          await expect(notWrittenIn(all, id)).resolves.toEqual([
            `Not written from row 4 on: ${label}. ${couldNotEdit}`,
          ]);
          await colleagueGoesOn(all, id);
          await drainAll(all);
          await expect(world.outcomes(id)).resolves.toMatchObject([
            { row_number: 2, outcome: "added", reason_code: null },
            { row_number: 3, outcome: "added", reason_code: null },
            { row_number: 4, outcome: without },
            { row_number: 5, outcome: without },
            { row_number: 6, outcome: "added", reason_code: null },
            { row_number: 7, outcome: "added", reason_code: null },
          ]);
          expect(rowsWith(all, key)).toEqual([2, 3, 6, 7]);
          await expect(notWrittenIn(all, id)).resolves.toEqual([
            `Not written from row 4 to row 5: ${label}. ${couldNotEdit}`,
          ]);
        },
      );

      it("keeps a second end of the same right apart from the first", async () => {
        const all = inBatchesOf(setting(), 2);
        const id = await confirmFile(all, { added: 10, filledIn: 0, same: 0 });
        await run(all);
        withoutRightFor(all, "employer");
        await run(all);
        await stopBetweenBatches(all, id);
        await colleagueGoesOn(all, id);
        await run(all);
        withoutRightFor(all, "employer");
        await run(all);
        const first = `Not written from row 4 to row 5: Employer. ${couldNotEdit}`;
        await expect(notWrittenIn(all, id)).resolves.toEqual([
          first,
          `Not written from row 8 on: Employer. ${couldNotEdit}`,
        ]);
        await stopBetweenBatches(all, id);
        await colleagueGoesOn(all, id);
        await drainAll(all);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "done",
          written: 10,
        });
        expect(rowsWith(all, "employer")).toEqual([2, 3, 6, 7, 10, 11]);
        await expect(notWrittenIn(all, id)).resolves.toEqual([
          first,
          `Not written from row 8 to row 9: Employer. ${couldNotEdit}`,
        ]);
      });

      const losingAnswerOf = (all: Setting, row: number): Setting => {
        const { s, job } = all;
        const { addPerson } = s.owners;

        const owners = {
          ...s.owners,
          addPerson: async (person: Parameters<typeof addPerson>[0]) => {
            const answer = await addPerson(person);

            if (person.origin.row === row) {
              throw new Error("The answer was lost");
            }

            return answer;
          },
        };

        return {
          ...all,
          job: {
            ...createPeopleImportJob({
              owners,
              access: s.ports.access,
              registry: REGISTRY,
            }),
            limits: job.limits,
          },
        };
      };

      it.each([
        ["the first row", 6, []],
        [
          "a later row",
          8,
          [`Not written from row 6 to row 7: Employer. ${couldNotEdit}`],
        ],
      ] as const)(
        "says who lacks a field when the answer of %s without it was lost",
        async (_which, lost, sentences) => {
          const all = inBatchesOf(setting(), 4);
          const { s } = all;
          const id = await confirmFile(all, { added: 9, filledIn: 0, same: 0 });
          await run(all);
          withoutRightFor(all, "employer");
          await expect(run(losingAnswerOf(all, lost))).rejects.toThrow(
            "unexpected_failure",
          );
          s.answers.wrote = () => ({ outcome: "unknown" });
          await press(all, id, "stop");
          await takeUpAgain(all);
          await drainAll(all);
          await expect(endOf(all, id)).resolves.toMatchObject({
            status: "needs_attention",
            recorded: lost - 2,
          });
          s.answers.wrote = undefined;
          await colleagueGoesOn(all, id);
          await drainAll(all);
          const outcomes = await world.outcomes(id);
          expect(outcomes.map(({ outcome }) => outcome)).toEqual(
            Array.from({ length: 9 }, () => "added"),
          );
          expect(
            outcomes.flatMap(({ row_number: row, reason_code: reason }) =>
              reason === null ? [] : [[row, reason]],
            ),
          ).toEqual([[lost, "row_unfinished"]]);
          expect(rowsWith(all, "employer")).toEqual(
            [2, 3, 4, 5, 6, 7, 8, 9, 10].filter((row) => row < 6 || row > lost),
          );
          expect(s.asked).toHaveLength(9);
          await expect(notWrittenIn(all, id)).resolves.toEqual(sentences);
          await expect(
            s.queries.readOutcomes(s.caller(), {
              importId: id,
              outcome: "added",
            }),
          ).resolves.toMatchObject({
            rows: outcomes.map(({ row_number: row }) => ({
              row,
              notes:
                row === lost
                  ? [
                      "We couldn't write everything in this row. Check this person in the People list.",
                    ]
                  : [],
            })),
          });
        },
      );

      it("gives the source IDs out again to a colleague who may edit them", async () => {
        const bound = boundSources();

        const all = inBatchesOf(
          setting(stage(world, undefined, bound), bound.sources),
          1,
        );

        const { s } = all;
        s.offer(FIELDS);
        directory(s);

        const { id } = await toReview(
          s,
          fileOf(
            "Ana,Reyes,ana@example.org,D-1",
            "Ben,Cole,ben@example.org,D-2",
            "Cy,Lind,cy@example.org,D-3",
          ),
          1,
          COLUMNS,
          { name: "SiteStacker" },
        );

        await confirmReview(all, id);
        withoutRightFor(all, SOURCE_FIELD);
        await run(all);
        await stopBetweenBatches(all, id);
        await colleagueGoesOn(all, id);
        await drainAll(all);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "done",
          written: 3,
        });
        expect(s.asked.map(({ binding }) => binding?.sourceId)).toEqual([
          undefined,
          "D-2",
          "D-3",
        ]);
        await expect(notWrittenIn(all, id)).resolves.toEqual([
          "Not written in row 2: Donor ID. The person importing this row couldn't edit this field.",
        ]);
      });

      const twoRuns = async (
        key: string,
        lines: readonly string[],
        payers: readonly number[] = [],
      ) => {
        const bound = boundSources();

        const all = inBatchesOf(
          setting(stage(world, undefined, bound), bound.sources),
          2,
        );

        const { s } = all;
        s.offer(FIELDS);
        directory(s);

        const addressClaims: ImportOwners["addressClaims"] = async ({
          people,
        }) =>
          await Promise.resolve(
            people.map(({ row }) => ({
              row,
              claims: payers.includes(row) ? ["legacy_payer"] : [],
            })),
          );

        Object.assign(s.owners, { addressClaims });

        const { id } = await toReview(s, fileOf(...lines), 1, COLUMNS, {
          name: "SiteStacker",
        });

        await confirmReview(all, id);
        withoutRightFor(all, key);
        await run(all);
        await stopBetweenBatches(all, id);
        await colleagueGoesOn(all, id);
        await drainAll(all);

        const page = await s.queries.readRows(s.caller(), {
          importId: id,
          planRevision: 1,
          group: "new",
        });

        const added = await s.queries.readOutcomes(s.caller(), {
          importId: id,
          outcome: "added",
        });

        if (page.outcome === "refused" || added.outcome === "refused") {
          throw new Error("The rows can't be read");
        }

        return { s, id, rows: page.rows, added: added.rows };
      };

      it("keeps a lost right to Email to the rows of its own run", async () => {
        const { s, rows, added } = await twoRuns(
          "email",
          [
            "Ana,Reyes,x@example.org,1",
            "Ben,Cole,b@example.org,2",
            "Cam,Diaz,x@example.org,3",
            "Dan,Egan,y@example.org,4",
            "Eve,Fox,y@example.org,5",
            "Fay,Gray,b@example.org,6",
          ],
          [2, 3, 5],
        );

        expect(
          s.asked.map(({ origin, sharedAddress }) => [
            origin.row,
            sharedAddress?.keeps,
            sharedAddress?.holder.row,
          ]),
        ).toEqual([
          [2, undefined, undefined],
          [3, undefined, undefined],
          [4, false, 2],
          [5, true, 5],
          [6, false, 5],
          [7, false, 3],
        ]);
        expect(
          rows.map(({ row, sharedAddress }) => [row, sharedAddress?.summary]),
        ).toEqual([
          [2, "Email was left out from row 2 to row 3."],
          [3, "Email was left out from row 2 to row 3."],
          [
            4,
            "Comes in without the email address. It belongs to row 2, where Email was left out.",
          ],
          [5, "Keeps the email address shared with row 6."],
          [6, "Comes in without the email address. Row 5 keeps it."],
          [
            7,
            "Comes in without the email address. It belongs to row 3, where Email was left out.",
          ],
        ]);
        expect(
          added.map(({ row, notes }) => [row, notes]).toSpliced(0, 2),
        ).toEqual([
          [4, ["Added without the email address."]],
          [5, []],
          [
            6,
            [
              "Added without the email address, which another row in your file also has.",
            ],
          ],
          [7, ["Added without the email address."]],
        ]);
      });

      it("adds a person once again as soon as a colleague may edit the source ID", async () => {
        const { s, rows } = await twoRuns(SOURCE_FIELD, [
          "Ana,Reyes,ana@example.org,D-1",
          "Ben,Cole,ben@example.org,D-2",
          "Cy,Lind,cy@example.org,D-3",
          "Cyrus,Lind,cyrus@example.org,D-3",
        ]);

        expect(s.asked.map(({ origin }) => origin.row)).toEqual([2, 3, 4]);
        expect(rows.map(({ row, related }) => [row, related?.summary])).toEqual(
          [
            [2, undefined],
            [3, undefined],
            [4, undefined],
            [
              5,
              "Same source ID as row 4. Asym adds or updates this person once.",
            ],
          ],
        );
      });

      it("rehearses #2605 switching off during a run and switching on before continuing", async () => {
        const all = setting();
        const { s } = all;
        const id = await confirmFile(all, { added: 205, filledIn: 0, same: 0 });
        await run(all);
        await changeSwitch(world, world.A, "people_import", false);
        await drainAll(all);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "needs_attention",
          reason: "not_switched_on",
          written: 100,
        });
        const request = target(await readImport(s, id));
        await expect(
          s.queries.readImport(s.caller(), id),
        ).resolves.not.toHaveProperty("resume.remaining");
        await expect(
          s.commands.resume(s.caller(), request),
        ).resolves.toMatchObject(refused("not_switched_on"));
        await changeSwitch(world, world.A, "people_import", true);
        await goOn(all, request);
        await run(all);
        s.take("imports.run");
        await drainAll(all);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "needs_attention",
          reason: "authority_lost",
          written: 200,
        });
        await s.handToColleague();
        await goOn(all, target(await readImport(s, id)));
        await drainAll(all);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "done",
          written: 205,
        });
        expect(s.asked).toHaveLength(205);
      });

      it.each([false, true])(
        "finishes the same 250 rows once after a stop in batch two (another member: %s)",
        async (another) => {
          const all = setting();
          const { s, box } = all;
          const original = s.caller().subject.personId;

          const id = await confirmFile(all, {
            added: 250,
            filledIn: 0,
            same: 0,
          });

          await run(all);
          await run(all);
          const late = firstEvent(all);
          await press(all, id, "stop");
          await expect(endOf(all, id)).resolves.toMatchObject({
            status: "needs_attention",
            written: 200,
          });

          if (another) {
            await s.handToColleague();
          }

          const caller = s.caller();
          const next = caller.subject.personId;
          expect(next === original).toBe(!another);
          await expect(s.queries.readImport(caller, id)).resolves.toMatchObject(
            {
              resume: { remaining: 50 },
            },
          );

          const request = target(await readImport(s, id));
          const answer = await s.commands.resume(caller, request);
          expect(answer).toMatchObject({
            outcome: "recorded",
            import: { id, status: "importing", plan: { revision: 1 } },
          });

          if (answer.outcome === "refused" || answer.job === undefined) {
            throw new Error("The remaining rows need a delivery");
          }

          await sendJob(answer.job, box.dispatcher);
          await run(all, late);
          expect(s.asked).toHaveLength(200);
          await drainAll(all);
          await expect(endOf(all, id)).resolves.toMatchObject({
            status: "done",
            written: 250,
          });
          expect(s.asked).toHaveLength(250);
          expect(new Set(s.asked.map((row) => row.identity)).size).toBe(250);

          for (const row of s.asked) {
            expect(row.origin.importId).toBe(id);
            expect(row.actingPerson.personId).toBe(
              row.origin.row <= 201 ? original : next,
            );
          }
        },
      );
    });

    const expectPaper = async (all: Setting, id: string, paper: PaperCase) => {
      const { status, reason, written, refused: notWritten, left } = paper;

      await expect(endOf(all, id)).resolves.toEqual({
        status,
        reason,
        written,
        refused: notWritten,
        recorded: PAPER.toWrite - left,
      });
    };

    const during = (
      { s }: Setting,
      row: number,
      act: () => Promise<object | undefined>,
    ) => {
      const { addPerson } = s.owners;

      const ports = {
        ...s.owners,
        addPerson: async (person: Parameters<typeof addPerson>[0]) => {
          if (person.origin.row === row) {
            await act();
          }

          return await addPerson(person);
        },
      };

      return createPeopleImportJob({
        owners: ports,
        access: s.ports.access,
        registry: REGISTRY,
      });
    };

    describe("the table on paper", () => {
      it(PAPER_CASES.cancelledWhileWaiting.given, async () => {
        const all = setting();
        await confirmFile(all, SMALL);
        const waiting = setting();
        const second = await confirmFile({ ...waiting, box: all.box });

        await expect(press(all, second, "cancel")).resolves.toMatchObject({
          outcome: "recorded",
          import: { status: "stopped" },
          job: undefined,
        });
        await expectPaper(waiting, second, PAPER_CASES.cancelledWhileWaiting);
        expect(waiting.s.asked).toEqual([]);
      });

      it(PAPER_CASES.cancelledBeforeHandOut.given, async () => {
        const all = setting();
        const id = await confirmFile(all);

        await press(all, id, "cancel");
        await drainAll(all);

        await expectPaper(all, id, PAPER_CASES.cancelledBeforeHandOut);
        expect(all.s.asked).toEqual([]);
        expect(all.s.crm.asked).toEqual([]);
      });

      it(PAPER_CASES.stoppedInFirst.given, async () => {
        const all = setting();
        const id = await confirmFile(all);

        const job = during(all, 50, async () => {
          await expect(press(all, id, "stop")).resolves.toMatchObject({
            outcome: "recorded",
            import: { status: "stopping" },
          });
        });

        await expect(drain(world.work, job, all.box)).resolves.toMatchObject([
          { outcome: "stopped", reason: "stopped_by_person" },
        ]);
        await expectPaper(all, id, PAPER_CASES.stoppedInFirst);
        expect(all.s.asked).toHaveLength(PAPER.batch);
      });

      it(PAPER_CASES.stoppedAllRefused.given, async () => {
        const all = setting();
        const id = await confirmFile(all);

        all.s.answers.next = () => ({
          outcome: "refused",
          code: "owner_refused",
        });

        const job = during(all, 50, async () => {
          await press(all, id, "stop");
        });

        await drain(world.work, job, all.box);
        await expectPaper(all, id, PAPER_CASES.stoppedAllRefused);
      });

      it(PAPER_CASES.stoppedInLast.given, async () => {
        const all = setting();
        const id = await confirmFile(all);

        const job = during(all, 210, async () => {
          await press(all, id, "stop");
        });

        await drain(world.work, job, all.box);
        await expectPaper(all, id, PAPER_CASES.stoppedInLast);
      });

      it(PAPER_CASES.rightGoneBeforeFirst.given, async () => {
        const all = setting();
        const id = await confirmFile(all);
        all.s.take("imports.run");

        await expect(drainAll(all)).resolves.toMatchObject([
          { outcome: "stopped", reason: "authority_lost" },
        ]);
        await expectPaper(all, id, PAPER_CASES.rightGoneBeforeFirst);
        expect(all.s.asked).toEqual([]);
      });

      it(PAPER_CASES.kindOffAfterSecond.given, async () => {
        const all = setting();
        const id = await confirmFile(all);
        await run(all);
        await run(all);
        await changeSwitch(world, world.A, "people_import", false);

        await expect(drainAll(all)).resolves.toEqual([
          { outcome: "stopped", reason: "not_switched_on" },
        ]);
        await expectPaper(all, id, PAPER_CASES.kindOffAfterSecond);
      });

      const dieAfterForty = async (all: Setting) => {
        all.s.answers.next = ({ origin }) => {
          if (origin.row > 41) {
            throw new Error("The worker died");
          }
        };

        await expect(
          run(all, firstEvent(all), failingAt("record_import_outcomes")),
        ).rejects.toThrow();
        expect(all.s.people.size).toBe(40);
      };

      it(PAPER_CASES.workerDiedThenRightGone.given, async () => {
        const all = setting();
        const id = await confirmFile(all);
        await dieAfterForty(all);
        const asked = all.s.asked.length;
        all.s.take("imports.run");
        await takeUpAgain(all);

        await drainAll(all);
        await expectPaper(all, id, PAPER_CASES.workerDiedThenRightGone);
        expect(all.s.asked).toHaveLength(asked);

        const outcomes = await world.outcomes(id);

        expect(outcomes).toHaveLength(all.s.people.size);
        expect(
          new Set(outcomes.map(({ added_record_id: person }) => person)),
        ).toEqual(new Set(all.s.people.values()));
      });

      it(PAPER_CASES.workerDiedOwnerSilent.given, async () => {
        const all = setting();
        const id = await confirmFile(all);
        await dieAfterForty(all);
        all.s.take("imports.run");
        all.s.answers.wrote = () => ({ outcome: "unknown" });
        await takeUpAgain(all);

        await drainAll(all);
        await expectPaper(all, id, PAPER_CASES.workerDiedOwnerSilent);
      });

      const failing = () => {
        throw new Error("The owner can't write");
      };

      it(PAPER_CASES.failsInFirst.given, async () => {
        const all = setting();
        const id = await confirmFile(all);
        all.s.answers.next = failing;

        await expect(
          run(all, firstEvent(all), world.work, LAST_ATTEMPT),
        ).rejects.toThrow();
        await expect(readImport(all.s, id)).resolves.toMatchObject({
          status: "stopping",
        });
        await drainAll(all);
        await expectPaper(all, id, PAPER_CASES.failsInFirst);
      });

      it(PAPER_CASES.failsInSecond.given, async () => {
        const all = setting();
        const id = await confirmFile(all);
        await run(all);
        all.s.answers.next = failing;

        await expect(
          run(all, firstEvent(all), world.work, LAST_ATTEMPT),
        ).rejects.toThrow();
        await drainAll(all);
        await expectPaper(all, id, PAPER_CASES.failsInSecond);
      });
    });

    describe("a person who ends an import", () => {
      it("can't cancel once rows were handed out, and can stop then", async () => {
        const all = setting();
        const id = await confirmFile(all);
        await run(all);

        await expect(press(all, id, "cancel")).resolves.toEqual(
          refused("import_has_started_saving"),
        );
        await expect(readImport(all.s, id)).resolves.toMatchObject({
          status: "importing",
        });
        await expect(press(all, id, "stop")).resolves.toMatchObject({
          outcome: "recorded",
          import: { status: "needs_attention", stopped: "stopped_by_person" },
        });
        await drainAll(all);
        expect(all.s.asked).toHaveLength(PAPER.batch);
      });

      it("gets the first answer again for the same operation, and the same end for another", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        const operation = randomUUID();

        await press(all, id, "cancel", operation);
        const { revision } = await readImport(all.s, id);

        for (const again of [operation, randomUUID()]) {
          await expect(press(all, id, "cancel", again)).resolves.toMatchObject({
            outcome: "existing",
            import: { status: "stopped", revision },
            job: undefined,
          });
        }
      });

      it("can do it while the kind is off and the owners aren't ready", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        await changeSwitch(world, world.A, "people_import", false);

        const commands = createImportCommands({
          ...all.s.ports,
          owners: undefined,
        });

        await expect(
          commands.end(all.s.caller(), {
            operationId: randomUUID(),
            importId: id,
            wish: "cancel",
          }),
        ).resolves.toMatchObject({
          outcome: "recorded",
          import: { status: "stopped" },
        });
      });

      it("needn't be the person who confirmed, and must hold the right", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        all.s.take("imports.run");
        await expect(press(all, id, "cancel")).resolves.toEqual(
          refused("access_refused"),
        );
        await all.s.handToColleague();
        await expect(press(all, id, "cancel")).resolves.toMatchObject({
          outcome: "recorded",
        });
      });

      it("is told that an import has already ended", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        await drainAll(all);

        for (const wish of ["cancel", "stop"] as const) {
          await expect(press(all, id, wish)).resolves.toEqual(
            refused("import_ended"),
          );
        }
      });

      it("can't end an import that waits by a stop, nor one that isn't confirmed", async () => {
        const all = setting();
        await confirmFile(all, SMALL);
        const second = await confirmFile(all, SMALL);

        await expect(press(all, second, "stop")).resolves.toEqual(
          refused("changed_elsewhere"),
        );

        const draft = saved(
          await all.s.commands.start(all.s.caller(), {
            operationId: randomUUID(),
            kind: "people_import",
          }),
        );

        await expect(press(all, draft.id, "cancel")).resolves.toEqual(
          refused("changed_elsewhere"),
        );
      });

      it("finds nothing under the import of another ministry", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        const before = await world.recorded();

        for (const wish of ["cancel", "stop"] as const) {
          await expect(
            all.s.commands.end(all.s.caller(world.B), {
              operationId: randomUUID(),
              importId: id,
              wish,
            }),
          ).resolves.toEqual(refused("import_not_found"));
        }

        await expect(world.recorded()).resolves.toEqual(before);
      });

      it("sends the next import on its way", async () => {
        const all = setting();
        const one = await confirmFile(all, SMALL);
        const two = await confirmFile(all, SMALL);
        const old = firstEvent(all);

        await expect(press(all, one, "cancel")).resolves.toMatchObject({
          job: { subject: { id: two } },
        });
        await expect(requestsOf(two)).resolves.toHaveLength(1);
        await drainAll(all);
        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "done",
        });

        await expect(run(all, old)).resolves.toEqual({
          outcome: "stopped",
          reason: "import_ended",
        });
        await expect(endOf(all, one)).resolves.toMatchObject({
          status: "stopped",
          recorded: 0,
        });
      });

      it("stops an import whose worker died: one look-up, then its end", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        await expect(
          run(all, firstEvent(all), failingAt("record_import_outcomes")),
        ).rejects.toThrow();

        await expect(press(all, id, "stop")).resolves.toMatchObject({
          import: { status: "stopping" },
          job: undefined,
        });
        await expect(press(all, id, "stop")).resolves.toMatchObject({
          outcome: "existing",
          import: { status: "stopping" },
        });
        const asked = all.s.crm.asked.length;
        await takeUpAgain(all);
        await drainAll(all);
        await expect(endOf(all, id)).resolves.toEqual({
          status: "done",
          reason: undefined,
          written: 4,
          refused: 0,
          recorded: 4,
        });
        expect(all.s.asked).toHaveLength(3);
        expect(all.s.crm.asked).toHaveLength(asked);
      });
    });

    describe("an import that can't go on", () => {
      const failLast = async (all: Setting, work = world.work) => {
        await expect(
          run(all, firstEvent(all), work, LAST_ATTEMPT),
        ).rejects.toThrow();
      };

      it("signals the failure found by the look-up just once", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        all.s.answers.next = () => {
          throw new Error("No write");
        };

        await failLast(all);
        expect(all.telemetry.captureMessage).not.toHaveBeenCalled();
        await drainAll(all);
        await net(all);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "failed",
          reason: "repeated_failure",
        });
        expectSignal(all, id, "repeated_failure");
      });

      it.each(["done", "stop", "authority lost"])(
        "raises no failure signal for %s",
        async (path) => {
          const all = setting();
          const id = await confirmFile(all);

          if (path === "stop") {
            await run(all);
            await press(all, id, "stop");
          } else if (path === "authority lost") {
            all.s.take("imports.run");
          }

          await drainAll(all);
          await net(all);
          expect(all.telemetry.captureMessage).not.toHaveBeenCalled();
        },
      );

      it("fails at once when no row was handed out, and lets the next one start", async () => {
        const all = setting();
        const one = await confirmFile(all, SMALL);
        const two = await confirmFile(all, SMALL);
        await failLast(all, failingAt("read_import_chunk"));

        await expect(endOf(all, one)).resolves.toMatchObject({
          status: "failed",
          reason: "repeated_failure",
        });
        await drainAll(all);
        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "done",
        });
        await net(all);
        expectSignal(all, one, "repeated_failure");
      });

      it("ends after two rounds when the look-up fails as well", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        await failLast(all, failingAt("record_import_outcomes"));

        all.s.answers.wrote = () => {
          throw new Error("The owner doesn't answer");
        };

        await failLast(all);

        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "needs_attention",
          reason: "write_not_confirmed",
          recorded: 0,
        });
        await expect(requestsOf(id)).resolves.toHaveLength(2);
        expect(all.box.events).toEqual([]);
        await expect(net(all)).resolves.toEqual({ requested: 0, failed: 0 });
        await net(all);
        expectSignal(all, id, "write_not_confirmed");
      });

      it("isn't given up by a pause", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);

        const unreadable: WorkflowWorld = {
          ...world.work,
          rpc: async (name, args) =>
            name === "read_job_imports_switches"
              ? { code: "57014", message: "canceled" }
              : await world.work.rpc(name, args),
        };

        await expect(
          run(all, firstEvent(all), unreadable, LAST_ATTEMPT),
        ).resolves.toEqual({ outcome: "paused" });
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "importing",
          reason: undefined,
        });
      });

      it("ends when the scan gives its request up", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        await expect(
          run(all, firstEvent(all), failingAt("record_import_outcomes")),
        ).rejects.toThrow();

        for (let sends = 0; sends <= GIVEN_UP_AFTER; sends += 1) {
          await takeUpAgain(all);

          if ((await readImport(all.s, id)).status === "stopping") {
            break;
          }

          all.box.events.splice(0);
        }

        await drainAll(all);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "done",
          recorded: 4,
        });
        expect(all.s.asked).toHaveLength(3);
      });

      it("ends by the net below when the way out failed too", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        const event = firstEvent(all);
        const broken = failingAt("give_up_import", "record_import_outcomes");
        await expect(run(all, event, broken, LAST_ATTEMPT)).rejects.toThrow();

        for (const { id: request } of await requestsOf(id)) {
          await world.work.setRequest(request, {
            status: "dead_letter",
            lease_expires_at: null,
          });
        }

        await world.work.expireLeases();
        await expect(net(all)).resolves.toEqual({ requested: 1, failed: 0 });
        await drainAll(all);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "done",
          recorded: 4,
        });
      });

      it("leaves the lease of another delivery alone when an old one fails for the last time", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        const { next } = all.s.answers;

        all.s.answers.next = () => {
          throw new Error("The owner can't write");
        };

        const job = during(all, 2, async () => {
          await takeUpAgain(all);
        });

        await expect(
          deliver(world.work, job, all.box, firstEvent(all), LAST_ATTEMPT),
        ).rejects.toThrow();
        await expect(readImport(all.s, id)).resolves.toMatchObject({
          status: "importing",
          stopped: undefined,
        });

        all.s.answers.next = next;
        await drainAll(all);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "done",
          recorded: 4,
        });
      });

      it("ends when its start was given up before a worker claimed a batch", async () => {
        const all = setting();
        await confirmFile(all, SMALL);
        const two = await confirmFile(all, SMALL);
        await run(all);
        await expect(
          run(all, firstEvent(all), failingAt("claim_workflow_chunk")),
        ).rejects.toThrow();
        await expect(readImport(all.s, two)).resolves.toMatchObject({
          status: "importing",
        });

        for (const { id: request } of await requestsOf(two)) {
          await world.work.setRequest(request, {
            status: "dead_letter",
            lease_expires_at: null,
          });
        }

        await net(all);
        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "failed",
          reason: "repeated_failure",
        });
        await net(all);
        expectSignal(all, two, "repeated_failure");
      });

      it("ends the import that runs, also when the scan names a request of an earlier one", async () => {
        const all = setting();
        const one = await confirmFile(all, SMALL);
        const two = await confirmFile(all, SMALL);
        await run(all);
        await expect(
          run(all, firstEvent(all), failingAt("claim_workflow_chunk")),
        ).rejects.toThrow();

        const [earlier] = await requestsOf(one);

        for (const { id: request } of await requestsOf(two)) {
          await world.work.setRequest(request, {
            status: "dead_letter",
            lease_expires_at: null,
          });
        }

        await expect(
          world.work.rpc("request_waiting_import", {
            p_expected_tenant_id: world.A,
            p_dispatch_request_id: earlier?.id,
          }),
        ).resolves.toMatchObject({ data: { outcome: "nothing_to_request" } });
        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "failed",
          reason: "repeated_failure",
        });
      });

      it("puts no value of the file and no error text into its events, requests and logs", async () => {
        const logs = (["info", "warn", "error"] as const).map((level) =>
          vi.spyOn(console, level).mockReturnValue(),
        );

        try {
          const all = setting();
          const id = await confirmFile(all, SMALL);
          const sent = [...all.box.events];
          await failLast(all, failingAt("record_import_outcomes"));
          sent.push(...all.box.events);
          await drainAll(all);

          const next = await confirmFile(all, SMALL);
          sent.push(...all.box.events);
          await expect(
            run(all, firstEvent(all), failingAt("complete_workflow_chunk")),
          ).rejects.toThrow();
          await press(all, next, "stop");
          sent.push(...all.box.events);
          await drainAll(all);

          const requests = [
            ...(await requestsOf(id)),
            ...(await requestsOf(next)),
          ].map(({ context }) => context);

          const logged = logs.flatMap(({ mock }) => mock.calls);
          const said = JSON.stringify({ sent, requests, logged });

          expect(sent.length).toBeGreaterThan(2);
          expect(requests.length).toBeGreaterThan(2);
          expect(logged.length).toBeGreaterThan(0);
          expect(said).toContain(id);
          expect(said).not.toMatch(/New\d|Known\d|Northside|worker died/u);
        } finally {
          for (const spy of logs) {
            spy.mockRestore();
          }
        }
      });

      it("keeps the ministry's place while it is stopping, and frees it with its end", async () => {
        const all = setting();
        const one = await confirmFile(all, SMALL);
        await failLast(all, failingAt("record_import_outcomes"));
        await expect(readImport(all.s, one)).resolves.toMatchObject({
          status: "stopping",
          stopped: "repeated_failure",
        });

        const two = await confirmFile(all, SMALL);

        await expect(readImport(all.s, two)).resolves.toMatchObject({
          status: "waiting_to_start",
        });
        await expect(requestsOf(two)).resolves.toEqual([]);
        await drainAll(all);
        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "done",
        });
      });
    });

    describe("the last attempt of a worker", () => {
      const failLast = async (
        all: Setting,
        work = world.work,
        event = firstEvent(all),
      ) => {
        await expect(run(all, event, work, LAST_ATTEMPT)).rejects.toThrow();
      };

      const refuseRow = ({ s }: Setting, row: number) => {
        s.answers.next = ({ origin }) =>
          origin.row === row
            ? { outcome: "refused", code: "owner_refused" }
            : undefined;
      };

      const questionsTo = ({ s }: Setting) => {
        const asked = vi.fn<() => void>();
        const { wrote } = s.answers;

        s.answers.wrote = (identity) => {
          asked();

          return wrote?.(identity);
        };

        return asked;
      };

      const giveUpEverySend = async (all: Setting) => {
        for (let sends = 0; sends <= GIVEN_UP_AFTER; sends += 1) {
          await takeUpAgain(all);
          all.box.events.splice(0);
        }
      };

      it("leaves a waiting import its other sends when its start can't be checked", async () => {
        const all = setting();
        await confirmFile(all, SMALL);
        const two = await confirmFile(all, SMALL);
        await run(all);
        await failLast(all, failingAt("start_waiting_import"));

        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "waiting_to_start",
        });
        expect(all.box.events).toEqual([]);
        await takeUpAgain(all);
        await drainAll(all);
        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "done",
          recorded: 4,
        });
      });

      it("ends a waiting import after workers failed every send, then starts the third", async () => {
        const all = setting();
        await confirmFile(all, SMALL);
        const two = await confirmFile(all, SMALL);
        const three = await confirmFile(all, SMALL);
        await run(all);

        for (let attempt = 0; attempt < GIVEN_UP_AFTER; attempt += 1) {
          await failLast(all, failingAt("start_waiting_import"));
          await expect(endOf(all, two)).resolves.toMatchObject({
            status: "waiting_to_start",
          });
          await takeUpAgain(all);
        }

        await expect(requestsOf(two)).resolves.toMatchObject([
          { status: "dead_letter" },
        ]);
        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "failed",
          reason: "repeated_failure",
          recorded: 0,
        });
        await expect(requestsOf(three)).resolves.toHaveLength(1);
        await net(all);
        await drainAll(all);
        await expect(endOf(all, three)).resolves.toMatchObject({
          status: "done",
        });
        expectSignal(all, two, "repeated_failure");
      });

      it("releases the third import after one more round if giving up the waiting start fails once", async () => {
        const all = setting();
        await confirmFile(all, SMALL);
        const two = await confirmFile(all, SMALL);
        const three = await confirmFile(all, SMALL);
        await run(all);

        const failEverySend = async (lastScan: WorkflowWorld) => {
          for (let attempt = 1; attempt <= GIVEN_UP_AFTER; attempt += 1) {
            await failLast(all, failingAt("start_waiting_import"));
            await takeUpAgain(
              all,
              attempt === GIVEN_UP_AFTER ? lastScan : world.work,
            );
            await net(all);
          }
        };

        await failEverySend(failingAt("give_up_import"));
        await expect(requestsOf(two)).resolves.toMatchObject([
          { status: "dead_letter" },
          { status: "dispatched" },
        ]);
        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "waiting_to_start",
        });
        await expect(requestsOf(three)).resolves.toEqual([]);
        expect(all.telemetry.captureMessage).not.toHaveBeenCalled();

        await failEverySend(world.work);
        await expect(requestsOf(two)).resolves.toMatchObject([
          { status: "dead_letter" },
          { status: "dead_letter" },
        ]);
        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "failed",
          reason: "repeated_failure",
          recorded: 0,
        });
        await expect(requestsOf(three)).resolves.toHaveLength(1);
        await drainAll(all);
        await expect(endOf(all, three)).resolves.toMatchObject({
          status: "done",
        });
        expectSignal(all, two, "repeated_failure");
      });

      it("does not exhaust a waiting start while the kind is paused", async () => {
        const all = setting();
        await confirmFile(all, SMALL);
        const two = await confirmFile(all, SMALL);
        await run(all);
        await changeSwitch(world, world.A, "people_import", false);

        for (let attempt = 0; attempt <= GIVEN_UP_AFTER; attempt += 1) {
          await expect(
            run(all, firstEvent(all), world.work, LAST_ATTEMPT),
          ).resolves.toEqual({ outcome: "paused" });
          await takeUpAgain(all);
        }

        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "waiting_to_start",
        });
        await changeSwitch(world, world.A, "people_import", true);
        await drainAll(all);
        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "done",
        });
        expect(all.telemetry.captureMessage).not.toHaveBeenCalled();
      });

      it("asks for the waiting import again after dispatch alone gave up", async () => {
        const all = setting();
        await confirmFile(all, SMALL);
        const two = await confirmFile(all, SMALL);
        await run(all);
        all.box.events.splice(0);

        for (const { id } of await requestsOf(two)) {
          await world.work.setRequest(id, {
            status: "dead_letter",
            lease_expires_at: null,
          });
        }

        await expect(net(all)).resolves.toEqual({ requested: 1, failed: 0 });
        await drainAll(all);
        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "done",
        });
        expect(all.telemetry.captureMessage).not.toHaveBeenCalled();
      });

      it("asks again for a waiting import whose start used up all its sends", async () => {
        const all = setting();
        await confirmFile(all, SMALL);
        const two = await confirmFile(all, SMALL);
        await run(all);
        await failLast(all, failingAt("start_waiting_import"));
        await giveUpEverySend(all);
        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "waiting_to_start",
        });

        await expect(net(all)).resolves.toEqual({ requested: 1, failed: 0 });
        await drainAll(all);
        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "done",
        });
      });

      it.each(["pending", "dispatched"] as const)(
        "leaves a running import to the scan when the way out fails, with a request that is %s",
        async (status) => {
          const all = setting();
          const id = await confirmFile(all, SMALL);
          const event = firstEvent(all);

          if (status === "dispatched") {
            await scan(world, all.box);
          }

          await expect(requestsOf(id)).resolves.toMatchObject([{ status }]);
          await failLast(
            all,
            failingAt("give_up_import", "record_import_outcomes"),
            event,
          );
          await expect(endOf(all, id)).resolves.toMatchObject({
            status: "importing",
          });
          await takeUpAgain(all);
          await drainAll(all);
          await expect(endOf(all, id)).resolves.toMatchObject({
            status: "done",
            recorded: 4,
          });
          expect(all.s.people.size).toBe(3);
        },
      );

      it.each(["the second batch", "the look-up"])(
        "goes on when the way out of %s fails, and lets the next import have its turn",
        async (failing) => {
          const all = setting();
          const one = await confirmFile(all);

          await (failing === "the second batch"
            ? run(all)
            : failLast(all, failingAt("record_import_outcomes")));

          const two = await confirmFile(all, SMALL);

          await failLast(
            all,
            failingAt("give_up_import", "record_import_outcomes"),
          );
          await expect(endOf(all, two)).resolves.toMatchObject({
            status: "waiting_to_start",
          });
          await takeUpAgain(all);
          await drainAll(all);
          await expect(endOf(all, one)).resolves.toMatchObject(
            failing === "the second batch"
              ? { status: "done", reason: undefined }
              : { status: "needs_attention", reason: "repeated_failure" },
          );
          await expect(endOf(all, two)).resolves.toMatchObject({
            status: "done",
          });
        },
      );

      it("goes on with the look-up when the answer of the way out is lost", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        const broken = failingAt("record_import_outcomes");

        await failLast(all, {
          ...broken,
          rpc: async (name, args) => {
            const answer = await broken.rpc(name, args);

            if (name === "give_up_import") {
              throw new Error("The answer was lost");
            }

            return answer;
          },
        });
        await drainAll(all);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "done",
          recorded: 4,
        });
        await expect(requestsOf(id)).resolves.toHaveLength(2);
      });

      it("leaves the filing after the end its other sends", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        await failLast(all, failingAt("read_import_unfiled_duplicates"));

        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "done",
        });
        expect(all.box.events).toEqual([]);
        await takeUpAgain(all);
        await expect(drainAll(all)).resolves.toMatchObject([
          { outcome: "completed", replayed: false, next: "none" },
        ]);
      });

      it("looks up what it wrote when a person stopped it during that attempt", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        const asked = questionsTo(all);
        refuseRow(all, 3);

        const job = during(all, 2, async () => {
          await press(all, id, "stop");
        });

        await expect(
          deliver(
            failingAt("record_import_outcomes"),
            job,
            all.box,
            firstEvent(all),
            LAST_ATTEMPT,
          ),
        ).rejects.toThrow();
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "stopping",
          reason: "stopped_by_person",
        });
        expect(asked).not.toHaveBeenCalled();
        await drainAll(all);
        expect(asked).toHaveBeenCalledTimes(4);
        await expect(endOf(all, id)).resolves.toEqual({
          status: "needs_attention",
          reason: "stopped_by_person",
          written: 3,
          refused: 0,
          recorded: 3,
        });
        await expect(requestsOf(id)).resolves.toHaveLength(2);
      });

      it("looks up what was written when it finds the right gone in that attempt", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        refuseRow(all, 3);
        await expect(
          run(all, firstEvent(all), failingAt("record_import_outcomes")),
        ).rejects.toThrow();
        all.s.take("imports.run");
        await takeUpAgain(all);
        await failLast(all, failingAt("read_import_chunk"));

        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "stopping",
          reason: "authority_lost",
        });
        await drainAll(all);
        await expect(endOf(all, id)).resolves.toEqual({
          status: "needs_attention",
          reason: "authority_lost",
          written: 3,
          refused: 0,
          recorded: 3,
        });
      });

      it("asks for one look-up only, also when a stopped import fails again and again", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);

        const job = during(all, 2, async () => {
          await press(all, id, "stop");
        });

        await expect(
          deliver(
            failingAt("record_import_outcomes"),
            job,
            all.box,
            firstEvent(all),
            LAST_ATTEMPT,
          ),
        ).rejects.toThrow();
        await failLast(all, failingAt("read_import_chunk"));

        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "needs_attention",
          reason: "write_not_confirmed",
          recorded: 0,
        });
        await expect(requestsOf(id)).resolves.toHaveLength(2);
        await expect(net(all)).resolves.toEqual({ requested: 0, failed: 0 });
      });

      it("ends an import whose look-up used up all its sends", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        await failLast(all, failingAt("record_import_outcomes"));
        all.box.events.splice(0);
        await giveUpEverySend(all);

        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "needs_attention",
          reason: "write_not_confirmed",
        });
        await expect(requestsOf(id)).resolves.toHaveLength(2);
        await net(all);
        expectSignal(all, id, "write_not_confirmed");
      });

      it("closes nothing of a newer delivery, also when that one's lease has ended", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        const old = firstEvent(all);
        await takeUpAgain(all);
        await world.work.expireLeases();
        const before = await requestsOf(id);

        await failLast(all, failingAt("claim_workflow_chunk"), old);

        await expect(requestsOf(id)).resolves.toEqual(before);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "importing",
          reason: undefined,
        });
        await drainAll(all);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "done",
        });
      });

      it("closes nothing under a token that isn't the newest", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        await takeUpAgain(all);
        const [request] = await requestsOf(id);

        const giveUp = async (token: number | null) =>
          await world.work.rpc("give_up_import", {
            p_expected_tenant_id: world.A,
            p_dispatch_request_id: request?.id,
            p_held_token: token,
          });

        const unchanged = { data: { outcome: "unchanged" } };

        await expect(giveUp(null)).resolves.toMatchObject(unchanged);
        await expect(giveUp(7)).resolves.toMatchObject(unchanged);
        await world.work.expireLeases();
        await expect(giveUp(7)).resolves.toMatchObject(unchanged);
        await expect(giveUp(1)).resolves.toMatchObject({
          data: { outcome: "given_up" },
        });
        await expect(giveUp(1)).resolves.toMatchObject(unchanged);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "failed",
        });
      });
    });

    const pageOf = async ({ s }: Setting, id: string) => {
      const view = await s.queries.readImport(s.caller(), id);

      if (view.outcome === "refused") {
        throw new Error(view.code);
      }

      return {
        status: view.status.label,
        notice: view.notice,
        end: view.end?.label,
        rowsUnsure: view.rowsUnsure,
      };
    };

    const endedDaysAgo = async ({ s }: Setting, id: string, days: number) => {
      const now = s.permissions.ports.now().getTime();
      await world.finishAt(id, new Date(now - days * 86_400_000));
    };

    describe("what the page says", () => {
      it("offers Cancel until rows were handed out, then Stop, and says what stays", async () => {
        const all = setting();
        const id = await confirmFile(all);

        await expect(
          all.s.queries.readImport(all.s.caller(), id),
        ).resolves.toMatchObject({
          end: {
            wish: "cancel",
            label: "Cancel import",
            note: "Nothing has been saved yet, and nothing will be.",
          },
        });
        await run(all);
        await expect(
          all.s.queries.readImport(all.s.caller(), id),
        ).resolves.toMatchObject({
          end: {
            wish: "stop",
            label: "Stop after this batch",
            note: "Rows that are already saved stay. Prepare reversal is the way to take them back.",
          },
        });
      });

      it("says when the permission to end an import could not be checked", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        const { s } = all;
        const { access } = s.ports;

        if (access === undefined) {
          throw new Error("The stage has no access module");
        }

        const readAccess = access.readAccess.bind(access);
        let calls = 0;

        const check = vi
          .spyOn(access, "readAccess")
          .mockImplementation(async (who) => {
            calls += 1;

            if (calls === 3) {
              throw new Error("The access module did not answer");
            }

            return await readAccess(who);
          });

        await expect(
          s.queries.readImport(s.caller(), id),
        ).resolves.toMatchObject({
          end: undefined,
          endUnchecked: true,
        });
        check.mockRestore();
        s.take("imports.run");
        await expect(
          s.queries.readImport(s.caller(), id),
        ).resolves.toMatchObject({
          end: undefined,
          endUnchecked: false,
        });
      });

      it("offers it while the kind is off, and to nobody without the right", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        await changeSwitch(world, world.A, "people_import", false);

        await expect(pageOf(all, id)).resolves.toMatchObject({
          end: "Cancel import",
        });
        all.s.take("imports.run");
        await expect(pageOf(all, id)).resolves.toMatchObject({
          end: undefined,
        });
      });

      it("says that nothing was saved after a cancel", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        await press(all, id, "cancel");

        await expect(pageOf(all, id)).resolves.toEqual({
          status: "Stopped",
          notice:
            "This import was canceled before it saved anything. Start a new import with your file.",
          end: undefined,
          rowsUnsure: false,
        });
      });

      it("says that it is stopping, and then that a person stopped it", async () => {
        const all = setting();
        const id = await confirmFile(all);

        let stopping: Awaited<ReturnType<typeof pageOf>> | undefined;

        const job = during(all, 50, async () => {
          await press(all, id, "stop");
          stopping = await pageOf(all, id);
        });

        await drain(world.work, job, all.box);
        expect(stopping).toEqual({
          status: "Stopping",
          notice:
            "This import is stopping. We finish the rows that had started, and start no others.",
          end: undefined,
          rowsUnsure: false,
        });
        await endedDaysAgo(all, id, 0);
        await expect(pageOf(all, id)).resolves.toEqual({
          status: "Needs attention",
          notice:
            "A person stopped this import. Rows that are already saved stay. Prepare reversal is the way to take them back.",
          end: undefined,
          rowsUnsure: false,
        });
      });

      it("names the way back only as long as the import can be reversed", async () => {
        const all = setting();
        const id = await confirmFile(all);
        await run(all);
        await press(all, id, "stop");
        await drainAll(all);

        for (const [days, words] of [
          [
            29,
            "Rows that are already saved stay. Prepare reversal is the way to take them back.",
          ],
          [30, "Rows that are already saved stay."],
        ] as const) {
          await endedDaysAgo(all, id, days);
          await expect(pageOf(all, id)).resolves.toMatchObject({
            notice: `A person stopped this import. ${words}`,
          });
        }
      });

      it("says that the kind was switched off", async () => {
        const all = setting();
        const id = await confirmFile(all);
        await run(all);
        await changeSwitch(world, world.A, "people_import", false);
        await drainAll(all);
        await endedDaysAgo(all, id, 0);

        await expect(pageOf(all, id)).resolves.toMatchObject({
          status: "Needs attention",
          notice:
            "This import stopped, because this kind of import was switched off for your ministry. Rows that are already saved stay. Prepare reversal is the way to take them back.",
        });
      });

      it("says who lost the right and when, and never shows an ID for a name", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        all.s.take("imports.run");
        await drainAll(all);
        const { status, notice } = await pageOf(all, id);

        expect(status).toBe("Needs attention");
        expect(notice).toMatch(
          /^This import stopped because [^()]+ no longer had permission \(\d{1,2} [A-Z][a-z]+ \d{4}, \d{1,2}:\d{2} [AP]M [^()]+\)\.$/u,
        );
        expect(notice).not.toMatch(/[\da-f]{8}-[\da-f]{4}/u);
      });

      it("says Failed when nothing was saved, and what stays unsure when that isn't known", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);

        await expect(
          run(
            all,
            firstEvent(all),
            failingAt("read_import_chunk"),
            LAST_ATTEMPT,
          ),
        ).rejects.toThrow();
        await drainAll(all);
        await expect(pageOf(all, id)).resolves.toMatchObject({
          status: "Failed",
          notice:
            "This import stopped because of a problem on our side. Nothing was saved. Start a new import with your file.",
        });

        const unsure = setting();
        const second = await confirmFile(unsure, SMALL);

        await expect(
          run(
            unsure,
            firstEvent(unsure),
            failingAt("record_import_outcomes"),
            LAST_ATTEMPT,
          ),
        ).rejects.toThrow();
        unsure.s.answers.wrote = () => ({ outcome: "unknown" });
        await drainAll(unsure);
        await expect(pageOf(unsure, second)).resolves.toMatchObject({
          status: "Needs attention",
          notice:
            "We couldn't confirm whether some rows were saved. If this import goes on, no row is added twice. Rows that are already saved stay.",
          rowsUnsure: true,
        });
      });
    });

    describe("the look-up", () => {
      it.each(["stop", "protected on replay"] as const)(
        "keeps a refused email alongside a saved employer after a crash (%s)",
        async (path) => {
          const all = setting();
          const { s } = all;
          const person = all.people.know("Ana");

          const { file, columns } = csv([
            {
              first_name: "Ana",
              employer: "Northside",
              email: "ana@example.org",
            },
          ]);

          const { id } = await toReview(s, file, 1, columns);
          await confirmReview(all, id);
          s.crm.emails.set("ana@example.org", randomUUID());
          await expect(
            run(all, firstEvent(all), failingAt("record_import_outcomes")),
          ).rejects.toThrow();

          if (path === "stop") {
            await press(all, id, "stop");
          } else {
            s.answers.deceased = (idOfPerson) => idOfPerson === person;
          }

          await takeUpAgain(all);
          await drainAll(all);
          expect(s.crm.personOf(person).fields.get("employer")?.value).toBe(
            "Northside",
          );
          expect(s.crm.personOf(person).details).toEqual([]);
          await expect(world.outcomes(id)).resolves.toMatchObject([
            { outcome: "filled_in", reason_code: "email_taken" },
          ]);
          await expect(endOf(all, id)).resolves.toMatchObject({
            status: "needs_attention",
          });
        },
      );

      it.each([false, true])(
        "keeps each refusal after adding people and asking for evidence (interrupted: %s)",
        async (interrupted) => {
          const all = setting();
          const { s } = all;
          const receipts = new Map<string, FoundWrite>();

          const { file, columns } = csv(
            PERSON_REFUSALS.map((_, index) => ({
              first_name: `Ana${index}`,
              opted_in: "2021-04-01",
            })),
          );

          const { id } = await toReview(s, file, 1, columns);
          await confirmReview(all, id);

          s.crm.hooks.answer = ({ port, request }) => {
            if (port !== "keepOptInEvidence") {
              throw new Error("Unexpected follow-up");
            }

            const code = PERSON_REFUSALS[request.origin.row - 2];

            if (code === undefined) {
              throw new Error("Unexpected evidence row");
            }

            receipts.set(request.identity, {
              outcome: "written",
              personId: request.personId,
              requested: 1,
              did: [code],
              effects: [],
            });

            return { outcome: "refused", code };
          };

          s.answers.wrote = (identity) => receipts.get(identity);

          if (interrupted) {
            await expect(
              run(all, firstEvent(all), failingAt("record_import_outcomes")),
            ).rejects.toThrow();
            await press(all, id, "stop");
            await takeUpAgain(all);
          }

          await drainAll(all);
          expect(s.asked).toHaveLength(PERSON_REFUSALS.length);
          await expect(world.outcomes(id)).resolves.toMatchObject(
            PERSON_REFUSALS.map((code) => ({
              outcome: "added",
              reason_code: code,
            })),
          );
          await expect(endOf(all, id)).resolves.toMatchObject({
            status: "needs_attention",
          });
        },
      );

      const wroteThenRightGone = async (
        prepare: (all: Setting) => void = () => undefined,
      ) => {
        const all = setting();
        prepare(all);
        const id = await confirmFile(all, SMALL);
        await expect(
          run(all, firstEvent(all), failingAt("record_import_outcomes")),
        ).rejects.toThrow();
        await world.endAssignment(world.A);
        await all.s.handToColleague();
        await takeUpAgain(all);

        return { all, id };
      };

      it("finds new and matched rows under their identities, and writes nothing", async () => {
        const { all, id } = await wroteThenRightGone();
        const before = [all.s.asked.length, all.s.crm.asked.length];

        await drainAll(all);
        await expect(world.outcomes(id)).resolves.toMatchObject([
          { row_number: 2, outcome: "added" },
          { row_number: 3, outcome: "added" },
          { row_number: 4, outcome: "added" },
          { row_number: 5, outcome: "filled_in", reason_code: null },
        ]);
        expect([all.s.asked.length, all.s.crm.asked.length]).toEqual(before);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "done",
          reason: undefined,
        });
      });

      it("records nothing for a row that was refused", async () => {
        const { all, id } = await wroteThenRightGone(({ s }) => {
          s.answers.next = ({ origin }) =>
            origin.row === 3
              ? { outcome: "refused", code: "owner_refused" }
              : undefined;
        });

        await drainAll(all);
        await expect(endOf(all, id)).resolves.toEqual({
          status: "needs_attention",
          reason: "authority_lost",
          written: 3,
          refused: 0,
          recorded: 3,
        });
      });

      it.each([
        ["failure", "failed", "repeated_failure"],
        ["stop", "stopped", "stopped_by_person"],
      ] as const)(
        "counts no save for a kept employer alone before a %s",
        async (path, status, reason) => {
          const all = setting();
          const { s } = all;
          const ana = all.people.know("Ana");

          const { file, columns } = csv([
            { first_name: "Ana", employer: "Northside" },
            { first_name: "Bo", employer: "West" },
          ]);

          const { id } = await toReview(s, file, 1, columns);
          await confirmReview(all, id);
          s.crm.edit(ana, "employer", "Staff entry");

          s.answers.next = () => {
            throw new Error("The owner could not add Bo");
          };

          await expect(
            run(
              all,
              firstEvent(all),
              world.work,
              path === "stop" ? 0 : LAST_ATTEMPT,
            ),
          ).rejects.toThrow();

          if (path === "stop") {
            await press(all, id, "stop");
            await takeUpAgain(all);
          }

          await drainAll(all);
          expect(s.crm.personOf(ana).fields.get("employer")?.value).toBe(
            "Staff entry",
          );
          await expect(world.outcomes(id)).resolves.toMatchObject([
            { row_number: 2, outcome: "kept" },
          ]);
          await expect(endOf(all, id)).resolves.toMatchObject({
            status,
            reason,
          });
          const { notice } = await pageOf(all, id);
          expect(notice).not.toContain("Prepare reversal");
        },
      );

      it("explains reversal after the only recorded row kept an employer and saved evidence", async () => {
        const all = setting();
        const { s } = all;
        const ana = all.people.know("Ana");

        const { file, columns } = csv([
          {
            first_name: "Ana",
            employer: "Northside",
            opted_in: "2021-04-01",
            household: "H1",
            second: "Bo",
          },
          { first_name: "Bo", employer: "West" },
        ]);

        const mapped = await toColumns(s, file, 1);

        const { id } = await checkRows(
          s,
          target(
            saved(
              await s.commands.confirmColumns(s.caller(), {
                ...target(mapped),
                columns,
              }),
            ),
          ),
        );

        const answer = await pressConfirm(s, id);

        if (answer.outcome !== "refused" && answer.job !== undefined) {
          await sendJob(answer.job, all.box.dispatcher);
        }

        s.crm.edit(ana, "employer", "Staff entry");
        s.answers.next = () => ({ outcome: "authority_lost" });
        await drainAll(all);
        expect(s.crm.personOf(ana).evidence).toHaveLength(1);
        await expect(world.outcomes(id)).resolves.toMatchObject([
          { outcome: "kept" },
        ]);
        const { notice } = await pageOf(all, id);
        expect(notice).toContain("Rows that are already saved stay.");
      });

      const halfSaved = async (
        unknown: boolean,
        firstBatch?: "unchanged" | "added",
      ) => {
        const all = setting();
        const ana = all.people.know("Ana");
        const earlier = firstBatch ? named("Earlier", 100) : [];

        if (firstBatch === "unchanged") {
          for (const name of earlier) {
            all.people.know(name, { employer: "Northside" });
          }
        }

        const { file, columns } = csv([
          ...earlier.map((name) => ({
            first_name: name,
            employer: "Northside",
          })),
          { first_name: "Ana", employer: "Northside", no_mail: "yes" },
        ]);

        const mapped = await toColumns(all.s, file, 1);

        const { id } = await checkRows(
          all.s,
          target(
            saved(
              await all.s.commands.confirmColumns(all.s.caller(), {
                ...target(mapped),
                columns,
              }),
            ),
          ),
        );

        const answer = await pressConfirm(all.s, id);

        if (answer.outcome !== "refused" && answer.job !== undefined) {
          await sendJob(answer.job, all.box.dispatcher);
        }

        if (firstBatch) {
          await run(all);
        }

        if (unknown) {
          all.s.answers.wrote = (identity) =>
            identity.endsWith(`/row/${earlier.length + 2}`)
              ? { outcome: "unknown" }
              : undefined;
        }

        all.s.crm.hooks.answer = ({ port }) => {
          if (port === "fillInPerson") {
            throw new Error("The owner can't write");
          }
        };

        await expect(
          run(all, firstEvent(all), world.work, LAST_ATTEMPT),
        ).rejects.toThrow();
        await drainAll(all);

        expect(all.s.crm.personOf(ana).restrictions).toContain("no_mail");

        return { all, id, ana };
      };

      it.each([false, true])(
        "finishes a known partial row on resume without repeating its restriction (lost answer: %s)",
        async (unknown) => {
          const { all, id, ana } = await halfSaved(unknown);
          const { s } = all;
          s.answers.wrote = undefined;
          await goOn(all, target(await readImport(s, id)));

          if (!unknown) {
            await expect(run(all)).rejects.toThrow();
            await takeUpAgain(all);
          }

          const writes: string[] = [];
          s.crm.hooks.before = ({ port }) => {
            writes.push(port);
          };

          s.crm.hooks.answer = undefined;
          await drainAll(all);
          expect(writes).toEqual(["fillInPerson"]);
          await expect(endOf(all, id)).resolves.toMatchObject({
            status: "done",
            written: 1,
            recorded: 1,
          });
          expect(s.crm.personOf(ana).fields.get("employer")?.value).toBe(
            "Northside",
          );
          expect([...s.crm.personOf(ana).restrictions]).toEqual(["no_mail"]);
          await expect(resultsOf(all, id)).resolves.toMatchObject({
            counts: { filled_in: 1 },
          });
        },
      );

      it("retains a partly saved row and its reversal date through another stop before handout", async () => {
        const { all, id } = await halfSaved(false);
        const { s } = all;

        for (let round = 0; round < 2; round += 1) {
          await goOn(all, target(await readImport(s, id)));
          await expect(press(all, id, "cancel")).resolves.toEqual(
            refused("import_has_started_saving"),
          );
          await press(all, id, "stop");
          await expect(endOf(all, id)).resolves.toMatchObject({
            status: "needs_attention",
            reason: "stopped_by_person",
            recorded: 0,
          });

          const { counts, deadline } = await resultsOf(all, id);
          expect(counts).toEqual({ added: 0, not_added: 0, partly_saved: 1 });
          expect(deadline).toBeTruthy();
          const view = await s.queries.readImport(s.caller(), id);
          expect(view).toHaveProperty(
            "notice",
            expect.stringContaining("A part of at least one row was saved."),
          );
          expect(view).toHaveProperty("resume.remaining", 1);
        }
      });

      it.each([
        ["unchanged", "stop"],
        ["added", "stop"],
        ["unchanged", "assignment ends"],
        ["unchanged", "stop then last attempt fails"],
      ] as const)(
        "retains the partial second batch when the resumed worker dies before reading it (%s, %s)",
        async (firstBatch, interruption) => {
          const { all, id, ana } = await halfSaved(false, firstBatch);
          const { s } = all;
          const before = await resultsOf(all, id);
          expect(before.counts.partly_saved).toBe(1);
          expect(before.deadline).toBeTruthy();

          await goOn(all, target(await readImport(s, id)));
          await expect(
            run(all, firstEvent(all), failingAt("read_import_chunk")),
          ).rejects.toThrow();

          if (interruption === "assignment ends") {
            await world.endAssignment(world.A);
            await s.handToColleague();
          } else {
            await press(all, id, "stop");
          }

          await takeUpAgain(all);

          if (interruption === "stop then last attempt fails") {
            await expect(
              run(
                all,
                firstEvent(all),
                failingAt("read_import_chunk"),
                LAST_ATTEMPT,
              ),
            ).rejects.toThrow();
          }

          await drainAll(all);
          await expect(endOf(all, id)).resolves.toMatchObject({
            status: "needs_attention",
            reason:
              interruption === "assignment ends"
                ? "authority_lost"
                : "stopped_by_person",
          });

          const { counts, deadline } = await resultsOf(all, id);
          expect(counts).toEqual(before.counts);
          expect(deadline).toBeTruthy();
          expect(s.crm.personOf(ana).restrictions).toContain("no_mail");
          const view = await s.queries.readImport(s.caller(), id);
          expect(view).toHaveProperty(
            "notice",
            expect.stringContaining("A part of at least one row was saved."),
          );
          expect(view).toHaveProperty("resume.remaining", 1);
        },
      );

      it.each([false, true])(
        "keeps proof of a saved restriction with an open employer (unknown: %s)",
        async (unknown) => {
          const { all, id } = await halfSaved(unknown);
          await expect(endOf(all, id)).resolves.toEqual({
            status: "needs_attention",
            reason: unknown ? "write_not_confirmed" : "repeated_failure",
            written: 0,
            refused: 0,
            recorded: 0,
          });
          const { notice, rowsUnsure } = await pageOf(all, id);
          expect(notice).toContain(
            "A part of at least one row was saved. Rows that are already saved stay.",
          );
          expect(rowsUnsure).toBe(true);
          await expect(resultsOf(all, id)).resolves.toMatchObject({
            counts: { added: 0, not_added: 0, partly_saved: 1 },
          });
        },
      );

      it.each([
        ["employer", "Northside"],
        ["opted_in", "2021-04-01"],
        ["no_mail", "yes"],
      ] as const)(
        "finds a saved %s after an earlier row loses the field and then the assignment ends",
        async (field, value) => {
          const all = setting();
          const { s, people } = all;
          people.know("Ana", { employer: "" });
          people.know("Ben", { employer: "" });

          const { file, columns } = csv([
            { first_name: "Ana", [field]: value },
            { first_name: "Ben", [field]: value },
          ]);

          const { id } = await toReview(s, file, 1, columns);
          const answer = await pressConfirm(s, id);

          if (answer.outcome === "refused" || answer.job === undefined) {
            throw new Error("Confirmation did not start an import");
          }

          await sendJob(answer.job, all.box.dispatcher);
          s.crm.hooks.answer = ({ request }) =>
            request.origin.row === 2
              ? { outcome: "refused", code: "owner_refused" }
              : undefined;

          await expect(
            run(all, firstEvent(all), failingAt("record_import_outcomes")),
          ).rejects.toThrow();

          await expect(world.outcomes(id)).resolves.toEqual([]);
          await takeUpAgain(all);
          s.answers.mayEdit = (key) => key !== field;
          let recordedLoss = false;

          const interrupted: WorkflowWorld = {
            ...world.work,
            rpc: async (name, args) => {
              const result = await world.work.rpc(name, args);

              if (name === "record_import_lost_fields") {
                recordedLoss = true;
                throw new Error("The worker lost the answer");
              }

              return result;
            },
          };

          await expect(
            run(all, firstEvent(all), interrupted),
          ).rejects.toThrow();
          expect(recordedLoss).toBe(true);
          const before = s.crm.asked.length;
          await world.endAssignment(world.A);
          await s.handToColleague();
          await takeUpAgain(all);
          await drainAll(all);

          expect(s.crm.asked).toHaveLength(before);
          await expect(world.outcomes(id)).resolves.toMatchObject([
            { row_number: 3, outcome: "filled_in", reason_code: null },
          ]);
          await expect(endOf(all, id)).resolves.toMatchObject({
            status: "needs_attention",
            reason: "authority_lost",
            written: 1,
            refused: 0,
          });
        },
      );

      it("ends, and frees the place, when the assignment ends just before a lost field is recorded", async () => {
        const all = setting();
        const { s } = all;

        const id = await confirmFile(all, { added: 3, filledIn: 0, same: 0 });
        const two = await confirmFile(all, SMALL);
        s.answers.mayEdit = (field) =>
          s.asked.length === 0 || field !== "employer";
        let recordedLoss = false;

        const endedFirst: WorkflowWorld = {
          ...world.work,
          rpc: async (name, args) => {
            if (name === "record_import_lost_fields" && !recordedLoss) {
              recordedLoss = true;
              await world.endAssignment(world.A);
            }

            return await world.work.rpc(name, args);
          },
        };

        await expect(
          run(all, firstEvent(all), endedFirst),
        ).resolves.toMatchObject({
          outcome: "stopped",
          reason: "authority_lost",
        });
        expect(recordedLoss).toBe(true);
        await s.handToColleague();
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "needs_attention",
          reason: "authority_lost",
          refused: 0,
        });
        await drainAll(all);
        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "stopped",
          reason: "authority_lost",
        });
      });

      it("ends, and frees the place, when another delivery started the import, died, and the assignment ended", async () => {
        const all = setting();
        await confirmFile(all, SMALL);
        const two = await confirmFile(all, SMALL);
        const three = await confirmFile(all, SMALL);
        await run(all);
        const event = firstEvent(all);
        let overtaken = false;

        const late: WorkflowWorld = {
          ...world.work,
          rpc: async (name, args) => {
            if (name === "start_waiting_import" && !overtaken) {
              overtaken = true;
              await expect(
                run(all, event, failingAt("record_import_outcomes")),
              ).rejects.toThrow();
              await world.work.expireLeases();
              await world.endAssignment(world.A);
            }

            return await world.work.rpc(name, args);
          },
        };

        await expect(run(all, event, late)).resolves.toMatchObject({
          outcome: "stopped",
          reason: "authority_lost",
        });
        expect(overtaken).toBe(true);
        await all.s.handToColleague();
        await expect(endOf(all, two)).resolves.toMatchObject({
          status: "needs_attention",
          reason: "authority_lost",
        });
        await net(all);
        await drainAll(all);
        await expect(endOf(all, three)).resolves.toMatchObject({
          status: "stopped",
          reason: "authority_lost",
        });
      });

      it("does not count a receipt for a different matched person", async () => {
        const other = randomUUID();

        const { all, id } = await wroteThenRightGone(({ s }) => {
          s.answers.wrote = (identity) =>
            identity.endsWith("/row/5")
              ? {
                  outcome: "written",
                  personId: other,
                  requested: 1,
                  did: ["added"],
                  effects: [fieldFilled(other, "phone")],
                }
              : undefined;
        });

        await drainAll(all);
        await expect(world.outcomes(id)).resolves.toMatchObject([
          { row_number: 2, outcome: "added" },
          { row_number: 3, outcome: "added" },
          { row_number: 4, outcome: "added" },
        ]);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "needs_attention",
          reason: "write_not_confirmed",
          recorded: 3,
        });
      });

      it("records what is sure, and leaves open what the owner can't say", async () => {
        const { all, id } = await wroteThenRightGone(({ s }) => {
          s.answers.wrote = (identity) =>
            identity.endsWith("/row/3") ? { outcome: "unknown" } : undefined;
        });

        await drainAll(all);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "needs_attention",
          reason: "write_not_confirmed",
          written: 3,
          recorded: 3,
        });
      });
    });

    it.each([false, true])(
      "losing the lease during the sight check prevents a stale mutation or stop (hidden: %s)",
      async (hidden) => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        const { s } = all;

        const job = createPeopleImportJob({
          owners: {
            ...s.owners,
            sightOf: async (viewer, ids) => {
              if (!hidden) {
                await press(all, id, "stop");
              }

              await takeUpAgain(all);

              if (hidden) {
                return ids.map(() => ({ sight: "hidden" as const }));
              }

              await drainAll(all);

              return await s.owners.sightOf(viewer, ids);
            },
          },
          access: s.ports.access,
          registry: REGISTRY,
        });

        const answer = await deliver(world.work, job, all.box, firstEvent(all));
        expect(s.people.size).toBe(0);
        expect(s.crm.asked).toEqual([]);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: hidden ? "importing" : "stopped",
          recorded: 0,
        });
        expect(answer).toEqual({ outcome: "lease_lost" });

        if (hidden) {
          await drainAll(all);
          await expect(endOf(all, id)).resolves.toMatchObject({
            status: "done",
          });
        }
      },
    );

    it.each([false, true])(
      "stores owner-only authority loss before any refusal (last attempt: %s)",
      async (last) => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        all.s.answers.next = ({ origin }) =>
          origin.row === 2
            ? { outcome: "refused", code: "owner_refused" }
            : { outcome: "authority_lost" };

        await expect(
          run(
            all,
            firstEvent(all),
            last ? failingAt("record_import_outcomes") : world.work,
            last ? LAST_ATTEMPT : 0,
          ),
        ).resolves.toMatchObject({
          outcome: "stopped",
          reason: "authority_lost",
        });
        await drainAll(all);
        await expect(endOf(all, id)).resolves.toEqual({
          status: "needs_attention",
          reason: "authority_lost",
          written: 0,
          refused: 0,
          recorded: 0,
        });
      },
    );

    it("keeps an acknowledged addition when authority is lost and its receipt becomes unreadable", async () => {
      const all = setting();
      const id = await confirmFile(all, SMALL);
      all.s.answers.next = ({ origin }) =>
        origin.row === 3 ? { outcome: "authority_lost" } : undefined;

      const asked: string[] = [];
      all.s.answers.wrote = (identity) => {
        asked.push(identity);

        return identity.endsWith("/row/2") ? { outcome: "unknown" } : undefined;
      };

      await drainAll(all);
      expect(all.s.people.size).toBe(1);
      await all.s.handToColleague();
      await expect(endOf(all, id)).resolves.toEqual({
        status: "needs_attention",
        reason: "authority_lost",
        written: 1,
        refused: 0,
        recorded: 1,
      });
      await expect(world.outcomes(id)).resolves.toMatchObject([
        { row_number: 2, outcome: "added" },
      ]);
      expect(asked).not.toContain(`import/${id}/row/2`);
      expect(asked).toContain(`import/${id}/row/3`);
      const { notice } = await pageOf(all, id);
      expect(notice).toContain("no longer had permission");
    });

    it("keeps the owner stop reason through failure to record a proved write on the last attempt", async () => {
      const all = setting();
      const id = await confirmFile(all, SMALL);

      all.s.answers.next = ({ origin }) => {
        if (origin.row === 3) {
          return { outcome: "refused", code: "owner_refused" };
        }

        return origin.row === 4 ? { outcome: "authority_lost" } : undefined;
      };

      await expect(
        run(
          all,
          firstEvent(all),
          failingAt("record_import_outcomes"),
          LAST_ATTEMPT,
        ),
      ).rejects.toThrow();
      await expect(endOf(all, id)).resolves.toMatchObject({
        status: "stopping",
        reason: "authority_lost",
        recorded: 0,
      });
      await drainAll(all);
      await expect(endOf(all, id)).resolves.toEqual({
        status: "needs_attention",
        reason: "authority_lost",
        written: 1,
        refused: 0,
        recorded: 1,
      });
      expect(all.s.people.size).toBe(1);
    });

    describe("filing after the end", () => {
      const ready = async (count = 101, uncertain = 1, all = setting()) => {
        const { s } = all;
        const other = all.people.know("Benedict");
        const { match } = s.answers;

        s.answers.match = ({ row }) =>
          row <= uncertain + 1
            ? {
                match: "uncertain",
                reason: "uncertain_match",
                record: { id: other, revision: "r1" },
                fitted: [{ id: other, revision: "r1" }],
              }
            : { match: "none" };

        const { file, columns } = csv(
          named("Ben", count).map((name) => ({ first_name: name })),
        );

        const { id } = await toReview(s, file, 1, columns);

        for (let row = 2; row <= uncertain + 1; row += 1) {
          await expect(
            s.commands.decideRow(s.caller(), {
              operationId: randomUUID(),
              importId: id,
              planRevision: 1,
              row,
              seenDecision: null,
              choice: "add_as_new",
            }),
          ).resolves.toMatchObject({ outcome: "recorded" });
        }

        await confirmReview(all, id);
        s.answers.match = match;

        return { all, id, other };
      };

      const deliveryFor = ({ box }: Setting, id: string) => {
        const index = box.events.findIndex(
          ({ data }) => workflowChunkEvent.parse(data).subject.id === id,
        );

        const event = index === -1 ? undefined : box.events.splice(index, 1)[0];

        if (event === undefined) {
          throw new Error("No delivery for this import");
        }

        return event;
      };

      const unfinished = async ({ s }: Setting, id: string) => {
        const page = await s.queries.readImport(s.caller(), id);

        expect(page).toMatchObject({
          filing: false,
          notice: expect.stringContaining(
            "possible duplicates wasn't finished",
          ) as unknown,
        });

        const added = await s.queries.readOutcomes(s.caller(), {
          importId: id,
          outcome: "added",
        });

        if (added.outcome === "refused") {
          throw new Error(added.code);
        }

        expect(added.rows[0]?.notes.join(" ")).toContain("possible duplicate");
        expect(added.rows[1]?.notes.join(" ") ?? "").not.toContain(
          "possible duplicate",
        );
      };

      it.each([
        "finish",
        "stop",
        "kind off",
        "repeated failure",
        "lost answer",
      ])(
        "files one saved identity after %s, even with rows left",
        async (way) => {
          const { all, id, other } = await ready(way === "stop" ? 105 : 101);
          const { s } = all;
          await run(all);
          expect(s.filed).toEqual([]);

          if (way === "kind off") {
            await changeSwitch(world, world.A, "people_import", false);
          } else if (way === "repeated failure") {
            await expect(
              run(
                all,
                firstEvent(all),
                failingAt("read_import_chunk"),
                LAST_ATTEMPT,
              ),
            ).rejects.toThrow();
          } else if (way !== "finish") {
            await press(all, id, "stop");
            await expect(
              s.queries.readImport(s.caller(), id),
            ).resolves.toMatchObject({
              filing: true,
              notice: expect.stringContaining("isn't finished yet") as unknown,
            });
          }

          if (way === "lost answer") {
            await expect(
              run(all, firstEvent(all), failingAt("record_import_duplicates")),
            ).rejects.toThrow();
            const second = await confirmFile(all, SMALL);
            await expect(endOf(all, second)).resolves.toMatchObject({
              status: "waiting_to_start",
            });
            await expect(
              run(all, firstEvent(all), world.work, LAST_ATTEMPT),
            ).resolves.toEqual({ outcome: "paused" });
            await takeUpAgain(all);

            await run(all, deliveryFor(all, id));
            await drainAll(all);
            await expect(endOf(all, second)).resolves.toMatchObject({
              status: "done",
            });
          }

          await drainAll(all);
          await takeUpAgain(all);
          await net(all);
          await drainAll(all);

          const written = way === "finish" ? 101 : 100;
          await expect(endOf(all, id)).resolves.toMatchObject({
            status: way === "finish" ? "done" : "needs_attention",
            recorded: written,
            written,
          });
          expect(s.filed).toHaveLength(way === "lost answer" ? 2 : 1);

          for (const attempt of s.filed) {
            expect(attempt.people).toMatchObject([
              {
                identity: `import/${id}/row/2/duplicate`,
                row: 2,
                personId: s.people.get(`${world.A}/import/${id}/row/2`),
                matchedId: other,
              },
            ]);
          }

          await expect(world.duplicates(id)).resolves.toMatchObject([
            { row_number: 2, other_record_id: other },
          ]);
          await expect(
            s.queries.readImport(s.caller(), id),
          ).resolves.toMatchObject({ filing: false });

          if (way === "repeated failure") {
            expectSignal(all, id, "repeated_failure");
          } else {
            expect(all.telemetry.captureMessage).not.toHaveBeenCalled();
          }
        },
      );

      it("keeps earlier duplicate filings and files only the new ones after staff resume", async () => {
        const { all, id } = await ready(4, 3);
        const { s, box } = all;

        const small = inBatchesOf(all, 2);

        await run(small);
        await press(all, id, "stop");
        await drainAll(small);
        expect(
          s.filed.flatMap(({ people }) => people.map(({ row }) => row)),
        ).toEqual([2, 3]);
        await s.handToColleague();

        const answer = await s.commands.resume(
          s.caller(),
          target(await readImport(s, id)),
        );

        if (answer.outcome !== "recorded" || !answer.job) {
          throw new Error("The remaining rows need a delivery");
        }

        await sendJob(answer.job, box.dispatcher);
        await drainAll(small);
        expect(
          s.filed.flatMap(({ people }) => people.map(({ row }) => row)),
        ).toEqual([2, 3, 4]);
        await expect(world.duplicates(id)).resolves.toHaveLength(3);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "done",
          written: 4,
        });
      });

      it("goes on while it files its own possible duplicates, and files each of them once", async () => {
        const { all, id, other } = await ready(6);
        const { s } = all;
        const small = inBatchesOf(all, 2);
        await run(small);
        await press(all, id, "stop");
        await expect(
          s.queries.readImport(s.caller(), id),
        ).resolves.toMatchObject({ filing: true, resume: { remaining: 4 } });
        const filing = deliveryFor(all, id);
        await goOn(all, target(await readImport(s, id)));
        await run(small, filing);
        expect(s.filed).toEqual([]);
        await drainAll(small);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "done",
          written: 6,
        });
        expect(s.filed).toHaveLength(1);
        await expect(world.duplicates(id)).resolves.toMatchObject([
          { row_number: 2, other_record_id: other },
        ]);
      });

      it("keeps the successor of an old filing apart from the first batch after Go on", async () => {
        const { all, id } = await ready(6, 3);
        const { s, box } = all;
        const small = inBatchesOf(all, 2);
        await run(small);
        await run(small);
        await press(all, id, "stop");

        await run(small, deliveryFor(all, id), {
          ...world.work,
          rpc: async (name, args) => {
            if (name === "complete_workflow_chunk") {
              await goOn(all, target(await readImport(s, id)));
            }

            return await world.work.rpc(name, args);
          },
        });

        expect(
          box.events.map(
            ({ data }) => workflowChunkEvent.parse(data).context.chunk,
          ),
        ).toEqual([5, 4]);
        const [late] = box.events.splice(1, 1);

        if (late === undefined) {
          throw new Error("The old filing sent no successor");
        }

        const rowsFiled = () =>
          s.filed.flatMap(({ people }) => people.map(({ row }) => row));

        await run(small, late);
        expect(rowsFiled()).toEqual([2, 3]);
        expect(s.asked).toHaveLength(4);
        await drainAll(small);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "done",
          written: 6,
        });
        expect(rowsFiled()).toEqual([2, 3, 4]);
        await expect(world.duplicates(id)).resolves.toHaveLength(3);
      });

      it("doesn't go on while another import files its possible duplicates", async () => {
        const all = setting();
        const { s } = all;
        const small = inBatchesOf(all, 2);

        const first = await confirmFile(all, {
          added: 4,
          filledIn: 0,
          same: 0,
        });

        await run(small);
        await stopBetweenBatches(all, first);
        const { id } = await ready(2, 1, all);

        await expect(
          run(small, firstEvent(all), failingAt("record_import_duplicates")),
        ).rejects.toThrow();
        await expect(
          s.queries.readImport(s.caller(), id),
        ).resolves.toMatchObject({ filing: true });
        const request = target(await readImport(s, first));
        await expect(
          s.commands.resume(s.caller(), request),
        ).resolves.toMatchObject(refused("other_import_running"));
        await takeUpAgain(all);
        await drainAll(small);
        await expect(world.duplicates(id)).resolves.toHaveLength(1);
        await goOn(all, request);
        await drainAll(small);
        await expect(endOf(all, first)).resolves.toMatchObject({
          status: "done",
          written: 4,
        });
      });

      it("finishes a stopped batch before filing, then frees the place after the last filing chunk", async () => {
        const { all, id } = await ready(5, 3);
        const { s } = all;

        const small = inBatchesOf(all, 2);

        await run(small);
        await run(small, firstEvent(small), {
          ...world.work,
          rpc: async (name, args) => {
            if (name === "record_import_outcomes") {
              await press(all, id, "stop");
            }

            return await world.work.rpc(name, args);
          },
        });

        expect(s.filed.map(({ people }) => people.length)).toEqual([2]);
        const second = await confirmFile(all, SMALL);

        await expect(endOf(all, second)).resolves.toMatchObject({
          status: "waiting_to_start",
        });
        await drainAll(small);
        expect(s.filed.map(({ people }) => people.length)).toEqual([2, 1]);
        await expect(world.duplicates(id)).resolves.toHaveLength(3);
        await expect(endOf(all, id)).resolves.toMatchObject({
          recorded: 4,
          status: "needs_attention",
        });
        await expect(endOf(all, second)).resolves.toMatchObject({
          status: "done",
        });
      });

      it.each(["between batches", "after the last row"])(
        "ends filing when permission ends %s",
        async (when) => {
          const { all, id } = await ready(when === "between batches" ? 101 : 2);

          if (when === "between batches") {
            await run(all);
            all.s.take("imports.run");
            await drainAll(all);
          } else {
            await run(all, firstEvent(all), {
              ...world.work,
              rpc: async (name, args) => {
                if (name === "read_import_unfiled_duplicates") {
                  await world.endAssignment(world.A);
                }

                return await world.work.rpc(name, args);
              },
            });
          }

          expect(all.s.filed).toEqual([]);
          await all.s.handToColleague();
          await unfinished(all, id);

          if (when === "after the last row") {
            await expect(
              all.s.queries.readImport(all.s.caller(), id),
            ).resolves.toMatchObject({
              notice: expect.stringMatching(
                /possible duplicates wasn't finished because .*lost access/i,
              ) as unknown,
            });
          }

          expect(all.telemetry.captureMessage).not.toHaveBeenCalled();
          const next = await confirmFile(all, SMALL);
          await expect(endOf(all, next)).resolves.toMatchObject({
            status: "importing",
          });
        },
      );

      it("wakes an older waiter as soon as a replacement filing finishes", async () => {
        const { all, id } = await ready();
        const second = await confirmFile(all, SMALL);
        await run(all);
        await expect(
          run(
            all,
            firstEvent(all),
            failingAt("read_import_chunk"),
            LAST_ATTEMPT,
          ),
        ).rejects.toThrow();
        await expect(requestsOf(second)).resolves.toHaveLength(1);
        await expect(
          run(all, deliveryFor(all, second), world.work, LAST_ATTEMPT),
        ).resolves.toEqual({ outcome: "paused" });
        await run(all, deliveryFor(all, id));
        await run(all, deliveryFor(all, second));
        await drainAll(all);
        await expect(world.duplicates(id)).resolves.toHaveLength(1);
        await expect(endOf(all, second)).resolves.toMatchObject({
          status: "done",
        });
      });

      it.each(["works", "fails"])(
        "ends a filing given up by recovery and signals only once when the last callback %s",
        async (result) => {
          const { all, id } = await ready(2);
          const broken = failingAt("record_import_duplicates");

          for (let attempt = 0; attempt < GIVEN_UP_AFTER; attempt += 1) {
            await expect(
              run(all, firstEvent(all), broken, LAST_ATTEMPT),
            ).rejects.toThrow();
            await takeUpAgain(
              all,
              result === "fails" && attempt === GIVEN_UP_AFTER - 1
                ? failingAt("give_up_import")
                : world.work,
            );
          }

          await expect(requestsOf(id)).resolves.toMatchObject([
            { status: "dead_letter" },
          ]);
          await net(all);
          await net(all);
          await unfinished(all, id);
          expectSignal(all, id, "repeated_failure");
          await expect(endOf(all, id)).resolves.toMatchObject({
            status: "done",
            written: 2,
          });
        },
      );
    });

    describe("clearance", () => {
      it.each([
        ["add_as_new", "hidden"],
        ["use_match", "hidden"],
        ["add_as_new", "protected"],
        ["use_match", "protected"],
      ] as const)(
        "checks the other candidate before writing a decision to %s (%s)",
        async (choice, sight) => {
          const { all, id, other } = await decided(choice, 2);
          const { s } = all;

          if (sight === "hidden") {
            all.people.hide("Benedict");
          } else {
            s.answers.staff = (person) => person === other;
          }

          await drainAll(all);
          expect(s.crm.asked).toEqual([]);

          if (sight === "hidden") {
            await expect(endOf(all, id)).resolves.toMatchObject({
              status: "needs_attention",
              reason: "authority_lost",
              recorded: 0,
            });
            expect(s.asked).toEqual([]);
          } else {
            const outcomes = await world.outcomes(id);

            expect(outcomes[0]).toMatchObject({
              row_number: 2,
              reason_code: "changed_since_check",
            });
            expect(outcomes.at(-1)).toMatchObject({
              row_number: 102,
              outcome: "added",
            });
          }
        },
      );

      it("stops before it writes to a matched person who isn't seen any more", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        all.people.hide("Known1");

        await expect(drainAll(all)).resolves.toMatchObject([
          { outcome: "stopped", reason: "authority_lost" },
        ]);
        await expect(endOf(all, id)).resolves.toMatchObject({
          status: "needs_attention",
          reason: "authority_lost",
          recorded: 0,
        });
        expect(all.s.asked).toEqual([]);
        expect(all.s.crm.asked).toEqual([]);
      });

      it("doesn't take an alias for sight", async () => {
        const all = setting();
        const id = await confirmFile(all, SMALL);
        all.s.answers.sight = () => ({ sight: "alias", alias: "Person 7" });

        await drainAll(all);
        await expect(endOf(all, id)).resolves.toMatchObject({
          reason: "authority_lost",
          recorded: 0,
        });
      });
    });

    it("ends as needs attention, and at once, when the owner says that the right is gone", async () => {
      const all = setting();
      const id = await confirmFile(all, SMALL);
      const two = await confirmFile(all, SMALL);

      all.s.answers.next = ({ origin }) =>
        origin.kind === "import" && origin.importId === id && origin.row === 3
          ? { outcome: "authority_lost" }
          : undefined;

      await expect(run(all)).resolves.toMatchObject({
        outcome: "stopped",
        reason: "authority_lost",
      });
      await expect(endOf(all, id)).resolves.toMatchObject({
        status: "needs_attention",
        reason: "authority_lost",
        written: 1,
        recorded: 1,
      });
      await drainAll(all);
      await expect(endOf(all, two)).resolves.toMatchObject({ status: "done" });
    });
  });
}

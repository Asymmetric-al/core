import { randomUUID } from "node:crypto";

import type { JsonObject, RpcFunctionName } from "@asym/database/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import { createImportRecords } from "../../../../packages/api/src/admin/imports-migration/import-records";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import type { ImportReview } from "../../../../packages/api/src/identity/tenant-guard";
import { drain } from "../issue-2547/harness";
import { change as changeSwitch, REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  MATCHES,
  PEOPLE_FIELDS,
  pressConfirm,
  readImport,
  saved,
  stage,
  target,
  toReview,
  turnOn,
  upload,
  confirmHeader,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { fileOf, HEADER, knownPeople, personName } from "../issue-2561/people";
import type { KindName } from "../issue-2561/people";

const refused = (code: OutcomeCode) => ({ outcome: "refused", code });

const CHANGED = refused("changed_elsewhere");
const OUT_OF_DATE = refused("check_out_of_date");

const ENDS = new Date("2027-06-30T10:00:00.000Z");

export const callerAfter = (
  s: Stage,
  name: RpcFunctionName,
  event: () => Promise<void>,
): ReturnType<Stage["caller"]> => {
  const caller = s.caller();
  let waiting = true;

  const client: typeof caller.client = {
    rpc: (called, args) => {
      const call = async () => {
        if (called === name && waiting) {
          waiting = false;
          await event();
        }

        return await caller.client.rpc(called, args);
      };

      return call();
    },
  };

  return { ...caller, client };
};

type HeldFile = ReturnType<ImportReview["fileValues"]>;

export const commandsAroundCheck = (
  s: Stage,
  around: (read: () => HeldFile) => HeldFile,
) =>
  createImportCommands({
    ...s.ports,
    openReview: (person) => {
      const review = s.ports.openReview?.(person);

      if (review === undefined) {
        throw new Error("No review");
      }

      return {
        ...review,
        fileValues: async (...args) => {
          const read = async () => await review.fileValues(...args);

          return args[2] === "check" ? await around(read) : await read();
        },
      };
    },
  });

export function describeConfirm(
  title: string,
  makeWorld: () => Promise<World> | World,
  restrictToRun?: (world: World) => Promise<void>,
) {
  describe(title, () => {
    let world: World;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      await turnOn(world, world.B);
    });

    const reviewed = async (kinds: readonly KindName[]) => {
      const s = stage(world);
      const people = knownPeople(s);
      const record = await toReview(s, fileOf(kinds), 1);

      return { s, people, record, id: record.id };
    };

    const view = async (s: Stage, id: string) => {
      const answer = await s.queries.readImport(s.caller(), id);

      if (answer.outcome === "refused") {
        throw new Error(answer.code);
      }

      return answer;
    };

    const decide = async (
      s: Stage,
      importId: string,
      row: number,
      choice: string,
      seenDecision: number | null = null,
    ) => {
      const { plan } = await readImport(s, importId);

      return await s.commands.decideRow(s.caller(), {
        operationId: randomUUID(),
        importId,
        planRevision: plan?.revision ?? 0,
        row,
        choice,
        seenDecision,
      });
    };

    const started = async (
      s: Stage,
      importId: string,
      changes: JsonObject = {},
    ) => {
      const answer = await pressConfirm(s, importId, changes);

      if (answer.outcome === "refused") {
        throw new Error(answer.code);
      }

      return answer;
    };

    const runImport = async (s: Stage, id: string) => {
      const { job } = await started(s, id);

      if (job === undefined) {
        throw new Error("The import did not start");
      }

      await sendJob(job, s.planBox.dispatcher);
      await drain(
        world.work,
        createPeopleImportJob({
          owners: s.owners,
          access: s.ports.access,
          registry: REGISTRY,
        }),
        s.planBox,
      );
    };

    const checkEnds = async (
      s: Stage,
      { job }: Awaited<ReturnType<typeof started>>,
    ) => {
      if (job === undefined) {
        throw new Error("The check did not start");
      }

      await sendJob(job, s.planBox.dispatcher);
      await drain(world.work, s.planJob, s.planBox);
    };

    const confirmDirectly = async (
      s: Stage,
      press: {
        readonly operationId: string;
        readonly importId: string;
        readonly planRevision: number;
        readonly expectedRevision: number;
      },
    ) => {
      const { client, subject } = s.caller();

      return await createImportRecords(client, subject.tenantId).confirm(
        press,
        press.planRevision,
        true,
        [],
        [],
      );
    };

    const failRead = (s: Stage, failing: number) => {
      const { access } = s.ports;

      if (access === undefined) {
        throw new Error("The stage has no access module");
      }

      const readAccess = access.readAccess.bind(access);
      let calls = 0;

      return vi.spyOn(access, "readAccess").mockImplementation(async (who) => {
        calls += 1;

        if (calls === failing) {
          throw new Error("The access module did not answer");
        }

        return await readAccess(who);
      });
    };

    describe("what was seen is what is confirmed", () => {
      it("starts nothing when a row was decided otherwise since the page was read", async () => {
        const { s, id } = await reviewed(["Mailbox", "Fresh"]);
        saved(await decide(s, id, 2, "leave_out"));

        const seen = await readImport(s, id);
        const { decision } = (await rowsOf(s, id, "left_out"))[0] ?? {};
        saved(await decide(s, id, 2, "add_as_new", decision?.id ?? null));

        const before = await world.recorded();

        await expect(
          pressConfirm(s, id, { expectedRevision: seen.revision }),
        ).resolves.toEqual(CHANGED);
        await expect(world.recorded()).resolves.toEqual(before);

        await expect(view(s, id)).resolves.toMatchObject({
          confirm: "Add 2 people",
          confirmed: false,
        });
        await expect(pressConfirm(s, id)).resolves.toMatchObject({
          outcome: "recorded",
          started: true,
          import: { status: "importing", plan: { new: 2 } },
        });
      });

      it("starts nothing when the file, the columns or the check changed since", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);

        const seen = {
          planRevision: record.plan?.revision ?? 0,
          expectedRevision: record.revision,
        };

        const stale = async () => {
          const before = await world.recorded();

          await expect(pressConfirm(s, id, seen)).resolves.toEqual(CHANGED);
          await expect(world.recorded()).resolves.toEqual(before);
        };

        const again = await checkRows(s, target(record));
        await stale();

        const sent = saved(await upload(s, again, fileOf(["Fresh", "Fresh"])));
        await stale();

        const header = saved(await confirmHeader(s, sent, 1));
        await stale();

        const columns = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(header),
            columns: MATCHES,
          }),
        );

        await stale();
        await checkRows(s, target(columns));
        await stale();

        await expect(view(s, id)).resolves.toMatchObject({
          confirm: "Add 2 people",
        });
      });

      it("takes no plan and no revision that isn't the present one", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);
        const before = await world.recorded();

        for (const wrong of [
          { planRevision: 2 },
          { expectedRevision: record.revision + 1 },
          { expectedRevision: record.revision - 1 },
        ]) {
          await expect(pressConfirm(s, id, wrong)).resolves.toEqual(CHANGED);
        }

        await expect(world.recorded()).resolves.toEqual(before);
      });

      it("answers a request without the seen revision as one it doesn't know", async () => {
        const { s, id } = await reviewed(["Fresh"]);

        await expect(
          s.commands.confirm(s.caller(), {
            operationId: randomUUID(),
            importId: id,
            planRevision: 1,
          }),
        ).resolves.toEqual(refused("request_refused"));
      });

      it("replays the same press or the same view, and refuses a different view", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);

        const press = {
          operationId: randomUUID(),
          expectedRevision: record.revision,
        };

        const first = await started(s, id, press);
        await world.agePlan(id, 48);
        s.changePolicy();

        for (const again of [
          press,
          { ...press, operationId: randomUUID() },
          { ...press, expectedRevision: record.revision + 5 },
        ]) {
          await expect(pressConfirm(s, id, again)).resolves.toMatchObject({
            outcome: "existing",
            started: true,
            import: { id: first.import.id, revision: first.import.revision },
          });
        }

        await expect(
          pressConfirm(s, id, {
            expectedRevision: record.revision + 5,
          }),
        ).resolves.toEqual(CHANGED);
      });

      it("refuses another import's operation even after both were confirmed", async () => {
        const { s, id } = await reviewed(["Fresh"]);
        const second = await toReview(s, fileOf(["Fresh"]), 1);
        const operationId = randomUUID();
        await started(s, id, { operationId });
        await started(s, second.id);

        const before = await world.recorded();

        await expect(
          pressConfirm(s, second.id, {
            operationId,
            expectedRevision: second.revision,
          }),
        ).resolves.toEqual(refused("request_refused"));
        await expect(world.recorded()).resolves.toEqual(before);
      });
    });

    describe("a press that already counted", () => {
      const pressOf = (importId: string, expectedRevision: number) => ({
        operationId: randomUUID(),
        importId,
        planRevision: 1,
        expectedRevision,
      });

      const running = {
        outcome: "existing",
        started: true,
        import: { confirmed: true, status: "importing" },
      };

      it("gets the running import when it is repeated while the first one is still being saved", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);
        const press = pressOf(id, record.revision);
        s.changePolicy();

        const first = async () => {
          saved(await confirmDirectly(s, press));
        };

        await expect(
          s.commands.confirm(
            callerAfter(s, "request_data_import_plan", first),
            press,
          ),
        ).resolves.toMatchObject(running);
        await expect(readImport(s, id)).resolves.toMatchObject({
          confirmed: true,
          check: undefined,
        });
      });

      it("gets the running import also when the person may not ask for a check", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);
        const press = pressOf(id, record.revision);
        s.changePolicy();
        s.take("imports.prepare");

        const first = async () => {
          saved(await confirmDirectly(s, press));
        };

        await expect(
          s.commands.confirm(
            callerAfter(s, "read_data_import_plan", first),
            press,
          ),
        ).resolves.toMatchObject(running);
      });

      it("compares the fields a second person saw with the fields at Confirm", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);
        const first = pressOf(id, record.revision);
        s.answers.mayEdit = (field) => field !== "email";
        saved(
          await s.commands.confirm(s.caller(), {
            ...first,
            notWritten: ["email"],
          }),
        );
        await s.handToColleague();
        const other = () => pressOf(id, record.revision);

        const different = await s.commands.confirm(s.caller(), {
          ...other(),
          notWritten: [],
        });

        expect.soft(different).toEqual(CHANGED);
        await expect(
          s.commands.confirm(s.caller(), { ...other(), notWritten: ["email"] }),
        ).resolves.toMatchObject(running);
        await expect(view(s, id)).resolves.toMatchObject({
          confirmed: true,
          notWritten: [{ field: "email" }],
        });
      });

      it("keeps the second person's fields if a colleague confirms during a required-field refusal", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);

        const first = async () => {
          saved(await confirmDirectly(s, pressOf(id, record.revision)));
        };

        s.answers.mayEdit = (field) => field !== "last_name";

        const answer = await s.commands.confirm(
          callerAfter(s, "read_data_import_plan", first),
          { ...pressOf(id, record.revision), notWritten: ["last_name"] },
        );

        expect(answer).toEqual(CHANGED);
        await expect(view(s, id)).resolves.toMatchObject({
          confirmed: true,
          notWritten: [],
        });
      });

      it("starts nothing when its other half asked for a new check first", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);
        const press = pressOf(id, record.revision);

        const first = async () => {
          const { client, subject } = s.caller();
          saved(
            await createImportRecords(client, subject.tenantId).requestPlan(
              press,
            ),
          );
        };

        await expect(
          s.commands.confirm(
            callerAfter(s, "confirm_data_import", first),
            press,
          ),
        ).resolves.toEqual(CHANGED);
        await expect(readImport(s, id)).resolves.toMatchObject({
          confirmed: false,
          check: { revision: 2 },
        });
        await expect(
          s.commands.confirm(s.caller(), press),
        ).resolves.toMatchObject({
          outcome: "existing",
          started: false,
          import: { confirmed: false, check: { revision: 2 } },
        });
        await expect(world.outcomes(id)).resolves.toEqual([]);
      });

      it("hands out no job once the recovery scan has sent it", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);
        const press = pressOf(id, record.revision);
        const first = await started(s, id, press);
        const { dispatchRequestId } = first.job ?? {};

        expect(dispatchRequestId).toBeDefined();
        await world.work.setRequest(`${dispatchRequestId}`, {
          status: "dispatched",
        });

        await expect(
          s.commands.confirm(s.caller(), press),
        ).resolves.toMatchObject({ ...running, job: undefined });
      });

      it("gets the running import after People import was switched off", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);
        const press = pressOf(id, record.revision);
        const first = saved(await s.commands.confirm(s.caller(), press));
        await changeSwitch(world, world.A, "people_import", false);
        const before = await world.recorded();

        for (const again of [press, { ...press, operationId: randomUUID() }]) {
          await expect(
            s.commands.confirm(s.caller(), again),
          ).resolves.toMatchObject({
            ...running,
            import: { id, revision: first.revision },
          });
        }

        await expect(confirmDirectly(s, press)).resolves.toMatchObject({
          outcome: "existing",
        });
        await expect(world.recorded()).resolves.toEqual(before);
      });

      it("is refused after the switch when it hadn't counted", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);
        const press = pressOf(id, record.revision);
        await changeSwitch(world, world.A, "people_import", false);
        const before = await world.recorded();

        await expect(s.commands.confirm(s.caller(), press)).resolves.toEqual(
          refused("not_switched_on"),
        );
        await expect(confirmDirectly(s, press)).resolves.toEqual(
          refused("not_switched_on"),
        );
        await expect(world.recorded()).resolves.toEqual(before);
      });

      it("doesn't make up for a right that ended or for another plan", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);
        const press = pressOf(id, record.revision);
        saved(await s.commands.confirm(s.caller(), press));

        await expect(
          s.commands.confirm(s.caller(), { ...press, planRevision: 2 }),
        ).resolves.toEqual(CHANGED);
        s.take("imports.run");
        await expect(s.commands.confirm(s.caller(), press)).resolves.toEqual(
          refused("access_refused"),
        );
      });
    });

    describe("the number on the button", () => {
      it("is the number of people added and not added, and each row not added changed in Asym since", async () => {
        const kinds: KindName[] = ["Fresh", "Fresh", "Same", "Fresh", "Filled"];
        const { s, id } = await reviewed(kinds);
        const { confirm } = await view(s, id);

        expect(confirm).toBe("Add 3 people and update 1");

        const since = new Set([personName("Fresh", 3)]);

        s.answers.next = ({ values }) =>
          values.some(({ value }) => since.has(value))
            ? { outcome: "refused", code: "changed_since_check" }
            : undefined;

        await runImport(s, id);

        const { outcomes } = await view(s, id);

        expect(outcomes).toMatchObject({
          written: 2,
          notWritten: 1,
          filledIn: 1,
          notFilledIn: 0,
          kept: 0,
        });
        expect(confirm).toBe(
          `Add ${outcomes.written + outcomes.notWritten} people and update ${outcomes.filledIn}`,
        );
        await expect(world.outcomes(id)).resolves.toMatchObject([
          { row_number: 2, outcome: "added" },
          {
            row_number: 3,
            outcome: "not_added",
            reason_code: "changed_since_check",
          },
          { row_number: 5, outcome: "added" },
          { row_number: 6, outcome: "filled_in" },
        ]);
      });
    });

    describe("the people behind the number on the button", () => {
      const NEW = "Fresh,Reyes,fresh@example.org,38";
      const NAMELESS = "Fresh,Reyes,,38";
      const OLD = "Filled1x,Reyes,filled@example.org,38";
      const OLD_AGAIN = "Filled1x,Okoro,other@example.org,41";
      const OTHER = "Filled2x,Reyes,second@example.org,38";

      it.each([
        ["one new person in two rows", [NEW, NEW], "Add 1 person"],
        [
          "two rows without an email that say the same",
          [NAMELESS, NAMELESS],
          "Add 2 people",
        ],
        ["one person in Asym in two rows", [OLD, OLD_AGAIN], "Update 1 person"],
        [
          "two people in Asym, one of them in two rows",
          [OLD, OLD_AGAIN, OTHER],
          "Update 2 people",
        ],
        [
          "new and known people, each in two rows",
          [NEW, OLD, NEW, OLD_AGAIN],
          "Add 1 person and update 1",
        ],
      ])("counts people, not rows: %s", async (_, rows, button) => {
        const s = stage(world);
        knownPeople(s);
        s.answers.validate = ({ record }) => ({
          outcome: "accepted",
          changes:
            record === undefined
              ? []
              : [{ field: "last_name", kept: false, result: "Okoro" }],
        });

        const { id } = await toReview(s, [HEADER, ...rows].join("\n"), 1);

        const { confirm, plan } = await view(s, id);

        expect(confirm).toBe(button);
        expect(plan?.rows).toBe(rows.length);
      });
    });

    describe("an address that two people want", () => {
      const ACCESSIBLE = "Add or update people you can access";

      it.each([
        [
          "two people in Asym",
          ["Filled1x,Reyes,,38", "Filled2x,Reyes,,41"],
          ACCESSIBLE,
        ],
        [
          "a new person and one in Asym",
          ["Fresh,Reyes,result@asym.example.org,38", "Filled1x,Reyes,,41"],
          ACCESSIBLE,
        ],
        [
          "one person in Asym in two rows",
          ["Filled1x,Reyes,,38", "Filled1x,Okoro,,41"],
          "Update 1 person",
        ],
        [
          "two new people with different first names",
          [
            "Fresh,Reyes,office@example.org,38",
            "Ben,Okoro,OFFICE@example.org ,41",
          ],
          "Add 2 people",
        ],
      ])("promises no number it can't keep: %s", async (_, rows, button) => {
        const s = stage(world);
        knownPeople(s);

        const { id } = await toReview(s, [HEADER, ...rows].join("\n"), 1);

        if (button === "Add 2 people") {
          await expect(view(s, id)).resolves.toMatchObject({
            confirm: undefined,
          });
          const request = { importId: id, planRevision: 1 };

          const page = await s.queries.readRows(s.caller(), {
            ...request,
            group: "needs_decision",
          });

          if (page.outcome === "refused") {
            throw new Error(page.code);
          }

          saved(
            await s.commands.decideHolder(s.caller(), {
              ...request,
              operationId: randomUUID(),
              row: 2,
              seenAddress: page.rows[0]?.sharedAddress?.seen ?? 0,
              keepsAddress: true,
            }),
          );
        }

        await expect(view(s, id)).resolves.toMatchObject({ confirm: button });
      });
    });

    describe("another header row confirmed after a refused Confirm", () => {
      it("needs its own columns and check, and only that plan starts", async () => {
        const { s, id, record } = await reviewed(["Fresh", "Fresh"]);

        const press = {
          operationId: randomUUID(),
          planRevision: 1,
          expectedRevision: record.revision,
        };

        s.say("checking");
        await expect(pressConfirm(s, id, press)).resolves.toEqual(
          refused("file_being_checked"),
        );
        s.say("clean");

        const other = saved(await confirmHeader(s, record, 2));
        const named = saved(await confirmHeader(s, other, 1));

        expect(named.plan).toBeUndefined();
        await expect(pressConfirm(s, id, press)).resolves.toEqual(CHANGED);
        await expect(pressConfirm(s, id, { planRevision: 1 })).resolves.toEqual(
          CHANGED,
        );

        const matched = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(named),
            columns: MATCHES,
          }),
        );

        await checkRows(s, target(matched));
        await expect(pressConfirm(s, id, press)).resolves.toEqual(CHANGED);
        await expect(world.outcomes(id)).resolves.toEqual([]);
        await expect(started(s, id)).resolves.toMatchObject({
          started: true,
          import: { status: "importing", plan: { revision: 2 } },
        });
      });
    });

    describe("a check that is out of date", () => {
      it("is made again when it started more than 24 hours ago", async () => {
        const { s, id } = await reviewed(["Fresh", "Fresh"]);
        await world.agePlan(id, 25);

        const answer = await started(s, id);

        expect(answer).toMatchObject({
          outcome: "recorded",
          started: false,
          import: {
            status: "ready_to_review",
            confirmed: false,
            plan: undefined,
            check: { revision: 2 },
          },
          job: { subject: { type: "import_plan" }, facts: { planRevision: 2 } },
        });
        await expect(world.outcomes(id)).resolves.toEqual([]);
        await checkEnds(s, answer);

        await expect(view(s, id)).resolves.toMatchObject({
          plan: { revision: 2 },
          confirm: "Add 2 people",
        });
        await expect(pressConfirm(s, id)).resolves.toMatchObject({
          outcome: "recorded",
          started: true,
        });
      });

      it("still counts within 24 hours", async () => {
        const { s, id } = await reviewed(["Fresh"]);
        await world.agePlan(id, 23);

        await expect(pressConfirm(s, id)).resolves.toMatchObject({
          outcome: "recorded",
          started: true,
        });
      });

      it("is made again when the fields or the rules changed", async () => {
        const { s, id } = await reviewed(["Fresh"]);

        for (const [revision, change] of [
          [
            2,
            () => {
              s.offer(
                PEOPLE_FIELDS.map((field) => ({ ...field, required: true })),
              );
            },
          ],
          [
            3,
            () => {
              s.changePolicy();
            },
          ],
          [
            4,
            () => {
              s.changeCatalog();
            },
          ],
        ] as const) {
          change();
          const answer = await started(s, id);

          expect(answer).toMatchObject({
            started: false,
            import: { confirmed: false, check: { revision } },
          });
          await checkEnds(s, answer);
        }

        await expect(pressConfirm(s, id)).resolves.toMatchObject({
          started: true,
        });
      });

      it("checks again when a clean file differs from the digest in the reviewed plan", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);

        const commands = commandsAroundCheck(s, async (read) => {
          const reply = await read();

          if (reply.error !== null) {
            return reply;
          }

          const held = z
            .looseObject({ plan_digest: z.string().length(64) })
            .parse(reply.data);

          return { ...reply, data: { ...held, plan_digest: "b".repeat(64) } };
        });

        const answer = await commands.confirm(s.caller(), {
          ...target(record),
          planRevision: 1,
        });

        expect(answer).toMatchObject({
          outcome: "recorded",
          started: false,
          import: { confirmed: false, check: { revision: 2 } },
          job: { subject: { type: "import_plan" }, facts: { planRevision: 2 } },
        });
        await expect(world.outcomes(id)).resolves.toEqual([]);

        if (answer.outcome === "refused") {
          throw new Error(answer.code);
        }

        await checkEnds(s, answer);
        await expect(view(s, id)).resolves.toMatchObject({
          plan: { revision: 2 },
          confirm: "Add 1 person",
        });
      });

      it("is not made again when the stored file has another digest, because those bytes were never checked for safety", async () => {
        const { s, id } = await reviewed(["Fresh"]);
        const { custody } = s.owners;

        vi.spyOn(custody, "verdict").mockResolvedValueOnce({
          state: "clean",
          sizeBytes: Buffer.byteLength(fileOf(["Fresh"])),
          digest: "b".repeat(64),
          generation: "another",
        });

        const before = await world.recorded();

        await expect(pressConfirm(s, id)).resolves.toEqual(
          refused("file_not_safe"),
        );
        await expect(world.recorded()).resolves.toEqual(before);
        await expect(world.outcomes(id)).resolves.toEqual([]);
        await expect(pressConfirm(s, id)).resolves.toMatchObject({
          started: true,
        });
      });

      it("is asked for once when the answer to the press was lost", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);
        await world.agePlan(id, 25);

        const press = {
          operationId: randomUUID(),
          planRevision: 1,
          expectedRevision: record.revision,
        };

        const first = await started(s, id, press);
        const before = await world.recorded();

        await expect(pressConfirm(s, id, press)).resolves.toEqual({
          ...first,
          outcome: "existing",
        });
        await expect(world.recorded()).resolves.toEqual(before);

        await checkEnds(s, first);
        await expect(pressConfirm(s, id, press)).resolves.toMatchObject({
          outcome: "existing",
          started: false,
          import: { confirmed: false, plan: { revision: 2 } },
          job: undefined,
        });
      });

      it("isn't made again by a person who may only start imports", async () => {
        const { s, id } = await reviewed(["Fresh"]);
        s.take("imports.prepare");
        await world.agePlan(id, 25);
        const before = await world.recorded();

        await expect(pressConfirm(s, id)).resolves.toEqual(OUT_OF_DATE);
        s.changePolicy();
        await expect(pressConfirm(s, id)).resolves.toEqual(OUT_OF_DATE);
        await expect(world.recorded()).resolves.toEqual(before);
      });

      it("isn't made again while the right to prepare can't be read", async () => {
        const { s, id } = await reviewed(["Fresh"]);
        await world.agePlan(id, 25);
        const before = await world.recorded();
        const access = failRead(s, 2);

        await expect(pressConfirm(s, id)).resolves.toEqual(
          refused("temporarily_unavailable"),
        );
        expect(access).toHaveBeenCalledTimes(2);
        await expect(world.recorded()).resolves.toEqual(before);
      });

      it("is not made again for a press on another plan or an older page", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);
        await world.agePlan(id, 25);
        s.changePolicy();
        const before = await world.recorded();

        await expect(pressConfirm(s, id, { planRevision: 2 })).resolves.toEqual(
          CHANGED,
        );
        await expect(
          pressConfirm(s, id, { expectedRevision: record.revision - 1 }),
        ).resolves.toEqual(CHANGED);
        await expect(world.recorded()).resolves.toEqual(before);
      });
    });

    describe("what a new check changed", () => {
      it("names only the groups that differ, before and now", async () => {
        const { s, id, record } = await reviewed([
          "Fresh",
          "Fresh",
          "Mailbox",
          "Held",
        ]);

        expect((await view(s, id)).whatChanged).toBeUndefined();

        saved(await decide(s, id, 4, "leave_out"));

        const match = s.answers.match;

        s.answers.match = (person) =>
          person.values.some(({ value }) => value === personName("Fresh", 2))
            ? { match: "left_out" }
            : (match?.(person) ?? { match: "none" });

        const second = await checkRows(
          s,
          target(await readImport(s, record.id)),
        );

        expect(second.plan?.revision).toBe(2);
        await expect(view(s, id)).resolves.toMatchObject({
          whatChanged: [
            { group: "new", label: "New", before: 2, now: 1 },
            { group: "left_out", label: "Left out", before: 1, now: 2 },
          ],
        });
      });

      it("says nothing when the new check found the same", async () => {
        const kinds: readonly KindName[] = [
          "Fresh",
          "Refused",
          "Mailbox",
          "Filled",
          "Same",
          "Edited",
          "Gone",
          "Held",
        ];

        const { s, id, record } = await reviewed(
          kinds.flatMap((kind, index) =>
            Array.from({ length: index + 1 }, () => kind),
          ),
        );

        const { groups } = await view(s, id);

        expect(
          groups
            .map(({ rows }) => rows)
            .toSorted((first, second) => first - second),
        ).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

        await checkRows(s, target(record));

        await expect(view(s, id)).resolves.toMatchObject({
          plan: { revision: 2 },
          whatChanged: undefined,
        });
      });

      it("compares with the plan that was replaced last, also after another file", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);

        const header = saved(
          await confirmHeader(
            s,
            saved(await upload(s, record, fileOf(["Fresh", "Fresh", "Same"]))),
            1,
          ),
        );

        expect((await view(s, id)).whatChanged).toBeUndefined();

        await checkRows(
          s,
          target(
            saved(
              await s.commands.confirmColumns(s.caller(), {
                ...target(header),
                columns: MATCHES,
              }),
            ),
          ),
        );

        expect((await view(s, id)).whatChanged).toEqual([
          { group: "new", label: "New", before: 1, now: 2 },
          { group: "no_change", label: "No change", before: 0, now: 1 },
        ]);

        saved(await pressConfirm(s, id));
        expect((await view(s, id)).whatChanged).toBeUndefined();
      });

      it("tells every reader the same, and names no row of it", async () => {
        const { s, id } = await reviewed(["Fresh", "Fresh"]);
        s.answers.match = ({ values }) =>
          values.some(({ value }) => value === personName("Fresh", 2))
            ? {
                match: "matched",
                by: "owner_rule",
                record: { id: randomUUID(), revision: "r1" },
              }
            : { match: "none" };
        s.answers.staff = () => true;
        await checkRows(s, target(await readImport(s, id)));

        const preparer = await view(s, id);
        s.take("imports.prepare");
        const reader = await view(s, id);

        expect(preparer.whatChanged).toEqual([
          { group: "new", label: "New", before: 2, now: 1 },
          { group: "held", label: "Held for review", before: 0, now: 1 },
        ]);
        expect(reader.whatChanged).toEqual(preparer.whatChanged);
        expect(
          preparer.groups.flatMap(({ group, rows }) =>
            rows === 0 ? [] : [[group, rows]],
          ),
        ).toEqual([
          ["new", 1],
          ["held", 1],
        ]);
      });
    });

    describe("when a person's access ends", () => {
      it("is said to a person who may start this import, in the ministry's own time", async () => {
        const { s, id } = await reviewed(["Fresh"]);

        expect((await view(s, id)).accessEnds).toBeUndefined();

        s.limit("imports.run", ENDS);
        await expect(view(s, id)).resolves.toMatchObject({
          confirm: "Add 1 person",
          accessEnds:
            "Your access to start imports ends on 30 June 2027, 5:00 PM Indochina Time.",
        });

        saved(await pressConfirm(s, id));
        expect((await view(s, id)).accessEnds).toBeUndefined();
      });

      it("is not said where there is nothing to start", async () => {
        const { s, id } = await reviewed(["Mailbox", "Fresh"]);
        s.limit("imports.run", ENDS);

        expect(await view(s, id)).toMatchObject({
          confirm: undefined,
          accessEnds: undefined,
        });
      });

      it("ends the right to confirm at that moment", async () => {
        const { s, id } = await reviewed(["Fresh"]);
        s.limit("imports.run", new Date("2027-05-01T09:00:00.000Z"));

        await expect(pressConfirm(s, id)).resolves.toEqual(
          refused("access_refused"),
        );
        expect(await view(s, id)).toMatchObject({
          confirm: undefined,
          accessEnds: undefined,
        });
      });
    });

    describe("a right to prepare that can't be read", () => {
      const UNREAD = refused("temporarily_unavailable");

      it("is not called missing beside a review that is ready", async () => {
        const { s, id } = await reviewed(["Fresh"]);
        s.permissions.grantLevel(world.personOf(world.A), "manage", {
          tenantId: world.A,
        });
        const access = failRead(s, 2);

        await expect(s.queries.readImport(s.caller(), id)).resolves.toEqual(
          UNREAD,
        );
        expect(access).toHaveBeenCalledTimes(2);
        access.mockRestore();
        await expect(view(s, id)).resolves.toMatchObject({
          confirm: "Add 1 person",
          prepared: { fileName: "people of may.csv" },
        });
      });

      it("hides no row and refuses no search as if it were missing", async () => {
        const { s, id } = await reviewed(["Fresh"]);
        const wanted = { importId: id, planRevision: 1, group: "new" };

        for (const search of [{}, { search: "Fresh" }]) {
          const access = failRead(s, 2);

          await expect(
            s.queries.readRows(s.caller(), { ...wanted, ...search }),
          ).resolves.toEqual(UNREAD);
          access.mockRestore();
        }

        s.take("imports.prepare");
        await expect(
          s.queries.readRows(s.caller(), { ...wanted, search: "Fresh" }),
        ).resolves.toEqual(refused("access_refused"));
      });

      it("offers no empty list of kinds as if none were switched on", async () => {
        const s = stage(world);
        const access = failRead(s, 1);

        await expect(s.queries.offeredKinds(s.caller())).resolves.toEqual(
          UNREAD,
        );
        access.mockRestore();
        await expect(s.queries.offeredKinds(s.caller())).resolves.toEqual([
          { kind: "people_import", label: "People import" },
        ]);
      });
    });

    describe("who may confirm", () => {
      it("checks the right again after waiting for the file verdict", async () => {
        const { s, id } = await reviewed(["Fresh"]);
        const before = await world.recorded();
        const { custody } = s.owners;
        const verdict = custody.verdict;

        vi.spyOn(custody, "verdict").mockImplementationOnce(async (held) => {
          s.take("imports.run");

          return await verdict(held);
        });

        await expect(pressConfirm(s, id)).resolves.toEqual(
          refused("access_refused"),
        );
        await expect(world.recorded()).resolves.toEqual(before);
        expect(s.asked).toEqual([]);
      });

      it("keeps Review while Run is unchecked without Prepare", async () => {
        const { s, id } = await reviewed(["Fresh"]);
        s.take("imports.prepare");
        const access = failRead(s, 4);
        await expect(view(s, id)).resolves.toMatchObject({
          confirmUnchecked: true,
          followOnly: false,
          prepared: undefined,
        });
        access.mockRestore();
      });
      it("is said to be unchecked when the right to start can't be read, not to be missing", async () => {
        const { s, id } = await reviewed(["Fresh"]);

        const manage = s.permissions.grantLevel(
          world.personOf(world.A),
          "manage",
          { tenantId: world.A },
        );

        await expect(view(s, id)).resolves.toMatchObject({
          confirm: "Add 1 person",
          confirmUnchecked: false,
        });

        const access = failRead(s, 3);
        await expect(view(s, id)).resolves.toMatchObject({
          confirm: undefined,
          confirmUnchecked: true,
          prepared: { fileName: "people of may.csv" },
        });
        access.mockRestore();

        manage.revoke();
        s.take("imports.run");
        await expect(view(s, id)).resolves.toMatchObject({
          confirm: undefined,
          confirmUnchecked: false,
        });
      });

      it("needs the right to start imports, and says nothing of another ministry's import", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);
        const before = await world.recorded();

        await expect(
          s.commands.confirm(s.caller(world.B), {
            operationId: randomUUID(),
            importId: id,
            planRevision: 1,
            expectedRevision: record.revision,
          }),
        ).resolves.toEqual(refused("import_not_found"));
        await expect(
          s.queries.readImport(s.caller(world.B), id),
        ).resolves.toEqual(refused("import_not_found"));

        s.take("imports.run");
        await expect(pressConfirm(s, id)).resolves.toEqual(
          refused("access_refused"),
        );
        expect((await view(s, id)).confirm).toBeUndefined();
        await expect(world.recorded()).resolves.toEqual(before);
      });
    });

    const rowsOf = async (s: Stage, importId: string, group: string) => {
      const page = await s.queries.readRows(s.caller(), {
        importId,
        planRevision: 1,
        group,
      });

      if (page.outcome === "refused") {
        throw new Error(page.code);
      }

      return page.rows;
    };

    describe("View and Run without Prepare", () => {
      const runner = async () => {
        const ready = await reviewed(["Fresh"]);
        ready.s.take("imports.prepare");
        await restrictToRun?.(world);

        return ready;
      };

      it("checks the file and agreed fields before starting and can stop", async () => {
        const { s, id } = await runner();

        const labels = new Map([
          ["first_name", "Given name"],
          ["last_name", "Family name"],
          ["email", "Contact address"],
        ]);

        s.offer(
          PEOPLE_FIELDS.map((field) => ({
            ...field,
            label: labels.get(field.key) ?? field.label,
          })),
        );
        s.answers.mayEdit = (field) => field !== "email";
        await expect(pressConfirm(s, id, { planRevision: 2 })).resolves.toEqual(
          CHANGED,
        );
        s.say("checking");
        await expect
          .soft(pressConfirm(s, id))
          .resolves.toEqual(refused("file_being_checked"));
        s.say("clean");
        vi.spyOn(s.owners.custody, "verdict").mockResolvedValueOnce({
          state: "clean",
          sizeBytes: Buffer.byteLength(fileOf(["Fresh"])),
          digest: "b".repeat(64),
          generation: "another",
        });
        await expect
          .soft(pressConfirm(s, id))
          .resolves.toEqual(refused("file_not_safe"));
        await expect(pressConfirm(s, id)).resolves.toEqual(CHANGED);
        const shown = await view(s, id);
        expect(shown).toMatchObject({
          prepared: undefined,
          notWritten: [{ field: "email" }],
        });
        expect(shown.columnModes).toMatchObject([
          { label: "Given name", header: null, mayChoose: false },
          { label: "Family name", header: null, mayChoose: false },
          { label: "Contact address", header: null, mayChoose: false },
        ]);
        expect(JSON.stringify(shown)).not.toMatch(
          /people of may|Shoe size|First name|Last Name|Email|Reyes|Fresh2x|file.example.org/,
        );

        const press = {
          operationId: randomUUID(),
          expectedRevision: shown.revision,
          notWritten: ["email"],
        };

        for (const outcome of ["recorded", "existing"]) {
          await expect(pressConfirm(s, id, press)).resolves.toMatchObject({
            outcome,
            started: true,
            job: {
              subject: { type: "import", id },
              facts: { planRevision: 1, actorId: world.personOf(world.A) },
            },
          });
        }

        await expect.soft(view(s, id)).resolves.toMatchObject({
          confirmed: true,
          prepared: undefined,
          notWritten: [{ field: "email" }],
        });

        const ended = await s.commands.end(s.caller(), {
          importId: id,
          operationId: randomUUID(),
          wish: "stop",
        });

        expect(ended).toMatchObject({ outcome: "recorded" });
      });

      it("refuses a replaced mapping or earlier plan without Prepare", async () => {
        const { s, id, record } = await reviewed(["Fresh"]);
        const later = await checkRows(s, target(record));
        saved(await confirmHeader(s, later, 1));
        s.take("imports.prepare");
        await restrictToRun?.(world);
        await expect(
          pressConfirm(s, id, {
            planRevision: 1,
            expectedRevision: record.revision,
          }),
        ).resolves.toEqual(CHANGED);
      });

      it("refuses a changed catalogue without requesting a check", async () => {
        const { s, id } = await runner();
        s.changeCatalog();
        await expect(pressConfirm(s, id)).resolves.toEqual(OUT_OF_DATE);
      });
    });
  });
}

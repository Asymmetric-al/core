import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import type { RowOutcome } from "../../../../packages/api/src/admin/imports-migration/import-records";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { recordedTelemetry } from "../issue-2545/harness";
import { drain } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  pressConfirm,
  saved,
  stage,
  target,
  toColumns,
  turnOn,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { csv, FIELDS, knownPeople } from "../issue-2568/known-people";

type Row = Readonly<Record<string, string>>;

const EMPLOYER = "Won't be written: you can't edit Employer";

const locking =
  (...locked: readonly string[]) =>
  (field: string) =>
    !locked.includes(field);

export function describeRights(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;
    let s: Stage;
    let people: ReturnType<typeof knownPeople>;
    let telemetry: ReturnType<typeof recordedTelemetry>;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      s = stage(world);
      people = knownPeople(s);
      telemetry = recordedTelemetry();
    });

    const plan = async (rows: readonly Row[], more: JsonObject = {}) => {
      const { file, columns } = csv(rows);

      return await checkRows(
        s,
        target(
          saved(
            await s.commands.confirmColumns(s.caller(), {
              ...target(await toColumns(s, file, 1)),
              columns,
              ...more,
            }),
          ),
        ),
      );
    };

    const confirm = async (id: string, notWritten: readonly string[] = []) =>
      await pressConfirm(s, id, { notWritten: [...notWritten] });

    const run = async (
      id: string,
      notWritten: readonly string[] = [],
      rowsAtOnce?: number,
    ) => {
      const confirmed = await confirm(id, notWritten);

      if (confirmed.outcome === "refused" || confirmed.job === undefined) {
        throw new Error("Confirm gave no job");
      }

      await sendJob(confirmed.job, s.planBox.dispatcher);

      const job = createPeopleImportJob({
        owners: s.owners,
        access: s.ports.access,
        registry: REGISTRY,
        telemetry: telemetry.ports,
      });

      const { limits } = job;

      await drain(
        world.work,
        {
          ...job,
          ...(rowsAtOnce !== undefined &&
            limits !== undefined && {
              limits: async (...asked: Parameters<typeof limits>) => ({
                ...(await limits(...asked)),
                chunkSize: rowsAtOnce,
              }),
            }),
        },
        s.planBox,
      );
    };

    const view = async (id: string) => {
      const found = await s.queries.readImport(s.caller(), id);

      if (found.outcome === "refused") {
        throw new Error(found.code);
      }

      return found;
    };

    const stored = async (id: string) =>
      (await world.outcomes(id)).map(
        ({ row_number: row, outcome, reason_code: reason }) => [
          row,
          outcome,
          reason,
        ],
      );

    const wordsOf = async (id: string, outcome: RowOutcome) => {
      const found = await s.queries.readOutcomes(s.caller(), {
        importId: id,
        outcome,
      });

      if (found.outcome === "refused") {
        throw new Error(found.code);
      }

      return found.rows.map(({ happened }) => happened);
    };

    const written = () =>
      s.asked.map(({ values }) => values.map(({ field }) => field));

    const TWO = [
      { first_name: "Ana", employer: "Northside", tag: "Choir" },
      { first_name: "Ben", employer: "Southside", tag: "" },
    ];

    describe("somebody else who confirms", () => {
      it("sees each field they can't edit before Confirm, and its values are never written", async () => {
        const { id } = await plan(TWO);

        await expect(view(id)).resolves.toMatchObject({
          notWritten: [],
          confirm: "Add 2 people",
        });

        s.answers.mayEdit = locking("employer");

        await expect(view(id)).resolves.toMatchObject({
          notWritten: [{ field: "employer", happened: EMPLOYER }],
          cannotConfirm: undefined,
          confirm: "Add 2 people",
        });

        await run(id, ["employer"]);

        expect(written()).toEqual([["first_name", "tag"], ["first_name"]]);
        expect(JSON.stringify(s.asked)).not.toContain("side");
        await expect(stored(id)).resolves.toEqual([
          [2, "added", null],
          [3, "added", null],
        ]);
        await expect(view(id)).resolves.toMatchObject({
          notWritten: [
            {
              field: "employer",
              happened:
                "Not written: Employer. The person who confirmed this import can't edit it.",
            },
          ],
        });
      });

      it("confirms nothing the page didn't show", async () => {
        const { id } = await plan(TWO);
        s.answers.mayEdit = locking("employer");

        for (const shown of [[], ["tag"], ["employer", "tag"]]) {
          await expect(confirm(id, shown)).resolves.toEqual({
            outcome: "refused",
            code: "changed_elsewhere",
          });
        }

        await expect(view(id)).resolves.toMatchObject({ confirmed: false });
      });

      it("can't start an import without a field every person needs", async () => {
        const { id } = await plan(TWO);
        s.answers.mayEdit = locking("first_name");

        await expect(view(id)).resolves.toMatchObject({
          confirm: undefined,
          cannotConfirm: {
            happened:
              "You can't edit First name, so you can't start this import.",
          },
        });
        await expect(confirm(id, ["first_name"])).resolves.toEqual({
          outcome: "refused",
          code: "required_field_not_editable",
          present: { fields: ["First name"] },
        });
        await expect(view(id)).resolves.toMatchObject({ confirmed: false });
      });

      it("can't start an import of which they can edit no field", async () => {
        s.offer(FIELDS.map((field) => ({ ...field, required: false })));
        const { id } = await plan(TWO);
        s.answers.mayEdit = () => false;

        await expect(
          confirm(id, ["first_name", "employer", "tag"]),
        ).resolves.toMatchObject({ code: "field_not_editable" });
      });

      it("keeps a right that came back out of an import that was confirmed without it", async () => {
        const { id } = await plan(TWO);
        s.answers.mayEdit = locking("employer");
        const confirmed = await confirm(id, ["employer"]);
        s.answers.mayEdit = undefined;

        if (confirmed.outcome === "refused" || confirmed.job === undefined) {
          throw new Error("Confirm gave no job");
        }

        await run(id);

        expect(JSON.stringify(s.asked)).not.toContain("side");
      });
    });

    describe("a right that goes away while the import runs", () => {
      const MANY = [
        { first_name: "Ana", employer: "Northside", tag: "Choir" },
        { first_name: "Ben", employer: "", tag: "Choir" },
        { first_name: "Cy", employer: "Southside", tag: "Choir" },
        { first_name: "Di", employer: "Westside", tag: "Choir" },
      ];

      const endAfter = (people_: number, ...fields: readonly string[]) => {
        s.answers.mayEdit = (field) =>
          s.asked.length < people_ || !fields.includes(field);
      };

      it("is written no more from the next part on, and the import says from which row", async () => {
        const { id } = await plan(MANY);
        endAfter(1, "employer");
        await run(id, [], 1);

        expect(
          s.asked.map(({ values }) => values.map(({ value }) => value)),
        ).toEqual([
          ["Ana", "Northside", "Choir"],
          ["Ben", "Choir"],
          ["Cy", "Choir"],
          ["Di", "Choir"],
        ]);
        await expect(view(id)).resolves.toMatchObject({
          status: { code: "done" },
          notWritten: [
            {
              field: "employer",
              happened:
                "Not written from row 4 on: Employer. The person who confirmed this import can't edit it any more.",
            },
          ],
        });
      });

      it("stays away for the rest of the import when it comes back", async () => {
        const { id } = await plan(MANY);
        s.answers.mayEdit = (field) =>
          s.asked.length !== 2 || field !== "employer";
        await run(id, [], 1);

        expect(JSON.stringify(s.asked)).not.toMatch(/Southside|Westside/u);
      });

      it("adds nobody without a field every person needs, and says why", async () => {
        const { id } = await plan(MANY);
        endAfter(1, "first_name");
        await run(id, [], 1);

        expect(s.asked).toHaveLength(1);
        await expect(stored(id)).resolves.toEqual([
          [2, "added", null],
          [3, "not_added", "fields_not_editable"],
          [4, "not_added", "fields_not_editable"],
          [5, "not_added", "fields_not_editable"],
        ]);
        await expect(wordsOf(id, "not_added")).resolves.toContain(
          "The person who confirmed this import can't edit the fields this row needs, so nothing was written.",
        );
        await expect(view(id)).resolves.toMatchObject({
          status: { code: "needs_attention" },
          outcomes: { written: 1, notWritten: 3 },
        });
      });

      it("writes nothing while nobody can say who may edit what", async () => {
        const { id } = await plan(MANY);

        Object.assign(s.owners, {
          mayEditFields: async (question: {
            readonly fields: readonly string[];
          }) =>
            await Promise.resolve(
              s.asked.length === 0 && question.fields.length === 0
                ? []
                : [true],
            ),
        });

        await expect(run(id)).rejects.toThrow(/./u);
        expect(s.asked).toEqual([]);
      });
    });

    describe("a person who is in Asym already", () => {
      it("gets the other fields of the row", async () => {
        const ana = people.know("Ana", { employer: "" });

        const { id } = await plan([
          { first_name: "Ana", employer: "Northside", tag: "Choir" },
        ]);

        s.answers.mayEdit = locking("employer");
        await run(id, ["employer"]);

        const { fields, details } = s.crm.personOf(ana);

        expect(fields.get("employer")?.value).toBe("");
        expect(details).toMatchObject([{ field: "tag", values: ["Choir"] }]);
        await expect(stored(id)).resolves.toEqual([[2, "filled_in", null]]);
      });

      it("is left as they are when no other field is left, and the row counts as not filled in", async () => {
        const ana = people.know("Ana", { employer: "" });

        const { id } = await plan([
          { first_name: "Ana", employer: "Northside" },
          { first_name: "New", employer: "Southside" },
        ]);

        const before = structuredClone(s.crm.personOf(ana).details);
        s.answers.mayEdit = locking("employer");
        await run(id, ["employer"]);

        expect(s.crm.personOf(ana).details).toEqual(before);
        await expect(stored(id)).resolves.toEqual([
          [2, "not_filled_in", "fields_not_editable"],
          [3, "added", null],
        ]);
      });
    });

    it("adds nobody whose file says not to contact them when that can't be saved", async () => {
      people.know("Ben");

      const { id } = await plan([
        { first_name: "Ana", tag: "Choir", no_mail: "yes" },
        { first_name: "Ben", tag: "Choir", no_mail: "yes" },
        { first_name: "Cy", tag: "Choir", no_mail: "no" },
      ]);

      s.answers.mayEdit = locking("no_mail");
      await run(id, ["no_mail"]);

      await expect(stored(id)).resolves.toEqual([
        [2, "not_added", "restriction_not_saved"],
        [3, "not_filled_in", "restriction_not_saved"],
        [4, "added", null],
      ]);
      expect(written()).toEqual([["first_name", "tag"]]);
    });

    it("tells no log, trace or job a field name or a value", async () => {
      const { id } = await plan(TWO);
      s.answers.mayEdit = locking("employer");
      await run(id, ["employer"]);

      const kept = JSON.stringify([
        telemetry.emitted,
        await world.work.requests(),
      ]);

      expect(kept).toContain(id);
      expect(kept).not.toMatch(/Employer|employer|side|Choir/u);
    });

    it("refuses a list of fields that is no list", async () => {
      const { id } = await plan(TWO);

      await expect(
        s.commands.confirm(s.caller(), {
          operationId: randomUUID(),
          importId: id,
          planRevision: 1,
          expectedRevision: (await view(id)).revision,
          notWritten: "employer",
        }),
      ).resolves.toEqual({ outcome: "refused", code: "request_refused" });
    });
  });
}

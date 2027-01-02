import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FieldChange } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import {
  checkRows,
  confirmHeader,
  pressConfirm,
  readImport,
  saved,
  target,
  toColumns,
  turnOn,
  upload,
} from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import { failingOnce, recoverImport } from "../issue-2557/job-scenarios";
import { shownImport } from "../issue-2559/harness";
import {
  nameSheetRow,
  readSheet,
  rowsOf,
  uploadWorkbook,
} from "../issue-2564/harness";
import { FIELDS, idOf, SINGLE_FIELDS } from "../issue-2568/known-people";
import { fieldCleared } from "../issue-2586/receipts";
import { CLEAR, clearStage, EVERY_RIGHT, ORDINARY } from "./clear-stage";
import type { ClearStage } from "./clear-stage";
import { columnsOf, fileOf, REPLACE } from "./replace-stage";
import type { Row } from "./replace-stage";

const NEXT_CHECK =
  "The next check shows how many stored values will be cleared.";

const NOT_HELD = "You don't have permission to clear stored values.";

const CHOOSE_OR_ASK =
  "Choose “Don't clear” for these columns, or ask a person who may clear values to start this import.";

const ASK = "Ask a person who may clear values to start this import.";

const ASK_TO_GO_ON =
  "Ask a person who may clear values to go on with this import.";

const NOT_CONFIRMED = {
  happened: "A Clear isn't confirmed yet.",
  nextStep: "Confirm the Clear, or choose “Don't clear”.",
};

const CONFIRMED = "This Clear is confirmed.";

const CHANGED =
  "The number changed after this Clear was confirmed. Confirm it again.";

const NOT_YOURS = "You can take this Clear back, but you can't confirm it.";

const UNCHECKED = "We couldn't check if you may clear values.";

const A_CHANGE: unknown = expect.any(Number);

const OFFERED = {
  isOn: false,
  isConfirmed: false,
  values: null,
  since: null,
  words: null,
  note: null,
  may: ["add"],
};

const ALL_MODES = ["fill_empty", "replace", "ignore"];

const valuesChange = (count: number) =>
  count === 1
    ? "1 existing value will change"
    : `${count} existing values will change`;

const valuesCleared = (count: number) =>
  count === 1
    ? "1 stored value will be cleared"
    : `${count} stored values will be cleared`;

export function describeClear(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let r: ClearStage;

    const open = async (options: Parameters<typeof clearStage>[1] = {}) => {
      r = await clearStage(await makeWorld(), options);
    };

    beforeEach(async () => {
      await open();
    });

    const northside: readonly Row[] = [
      { first_name: "Ana", employer: "Northside" },
    ];

    const planTwo = async (more: Row = {}) => {
      r.people.know("Ana", { employer: "Southside" });
      r.people.know("Ben", { employer: "Westside" });

      const { id } = await r.plan([
        { first_name: "Ana", employer: "Northside", ...more },
        { first_name: "Ben", employer: "", ...more },
      ]);

      return id;
    };

    const twoCleared = async (more: Row = {}) => {
      const id = await planTwo(more);
      await r.adding(id, "employer");

      return id;
    };

    const twoConfirmed = async (more: Row = {}) => {
      const id = await twoCleared(more);
      await r.confirming(id, "employer", 2);

      return id;
    };

    const employers = () =>
      ["Ana", "Ben"].map((name) => r.valueOf(name, "employer"));

    const uses = () => r.s.permissions.uses.map(({ key }) => key);

    describe("who is offered a Clear", () => {
      it.each([
        ["may only clear values", [...ORDINARY, CLEAR], OFFERED, false],
        ["may only replace values", [...ORDINARY, REPLACE], null, true],
        ["may do both", EVERY_RIGHT, OFFERED, true],
        ["may do neither", ORDINARY, null, false],
      ] as const)(
        "offers it by its own right to a person who %s",
        async (_, held, clear, replaces) => {
          await open({ held });
          const { id } = await r.plan(northside);
          const shown = await r.shown(id, "employer");

          expect(shown?.clear).toEqual(clear);
          expect(shown?.modes.includes("replace")).toBe(replaces);
        },
      );

      it("offers it until the moment the right ends", async () => {
        const { id } = await r.plan(northside);
        const { ports, moveClockTo } = r.s.permissions;
        const end = new Date(ports.now().getTime() + 60_000);
        r.s.limit(CLEAR, end);
        await expect(r.clearOf(id, "employer")).resolves.toEqual(OFFERED);

        moveClockTo(end);
        await expect(r.clearOf(id, "employer")).resolves.toBeNull();
      });

      it("offers nothing while the right can't be read, and says so", async () => {
        const id = await planTwo();
        const { access } = r.s.ports;

        if (access === undefined) {
          throw new Error("No decision point");
        }

        const readAccess = access.readAccess.bind(access);
        const reads = vi.spyOn(access, "readAccess");

        const seen = async () => {
          await r.view(id);
          const asked = reads.mock.calls.length;
          const unchecked: unknown[] = [];

          for (let failing = 1; failing <= asked; failing += 1) {
            let call = 0;
            reads.mockImplementation(async (subject) => {
              call += 1;

              if (call === failing) {
                throw new Error("The permission service is unavailable.");
              }

              return await readAccess(subject);
            });
            const found = await r.s.queries.readImport(r.s.caller(), id);

            const clear =
              found.outcome === "refused"
                ? undefined
                : found.columnModes.find(({ label }) => label === "Employer")
                    ?.clear;

            if (clear?.note === UNCHECKED) {
              unchecked.push(clear.may);
            }
          }

          reads.mockImplementation(readAccess);
          reads.mockClear();

          return unchecked;
        };

        await expect(seen()).resolves.toEqual([[]]);
        await r.adding(id, "employer");
        reads.mockClear();
        await expect(seen()).resolves.toEqual([["take_back"]]);
      });

      it("shows a person who may only view neither the Clear nor its number", async () => {
        const id = await twoConfirmed();
        r.s.take("imports.prepare");
        r.s.take("imports.run");
        const seen = await r.view(id);

        expect(seen).toMatchObject({
          columnModes: [],
          confirm: undefined,
          cannotConfirm: undefined,
        });
        expect(JSON.stringify(seen)).not.toMatch(/stored value/iu);
      });

      it("shows the same number to a person who may only start imports, without a button", async () => {
        const id = await twoCleared();
        r.s.take("imports.prepare");

        await expect(r.shown(id, "employer")).resolves.toMatchObject({
          header: null,
          clear: {
            isOn: true,
            values: 2,
            words: `${valuesCleared(2)}.`,
            note: null,
            may: [],
          },
        });
      });

      it("keeps the number and closes the buttons while values are hidden", async () => {
        const id = await twoCleared();

        const found = await r.s.queries.readImport(r.s.caller(), id, {
          hidden: true,
        });

        expect(
          found.outcome === "refused"
            ? undefined
            : found.columnModes.find(({ label }) => label === "Employer"),
        ).toMatchObject({
          header: null,
          clear: { isOn: true, values: 2, may: [] },
        });
      });
    });

    describe("the right to clear", () => {
      it.each([
        [
          "the person doesn't hold it",
          () => {
            r.s.take(CLEAR);
          },
          "clear_not_held",
        ],
        [
          "it can't be read",
          () => {
            r.s.permissions.setState("unavailable");
          },
          "temporarily_unavailable",
        ],
      ] as const)(
        "adds and confirms nothing while %s",
        async (_, then, code) => {
          const id = await twoCleared();
          const before = await readImport(r.s, id);
          then();

          for (const [action, changes] of [
            ["add", {}],
            ["confirm", { values: 2 }],
          ] as const) {
            await expect(
              r.pressClear(id, "employer", action, changes),
            ).resolves.toEqual({ outcome: "refused", code });
          }

          await expect(readImport(r.s, id)).resolves.toEqual(before);
        },
      );

      it("lets a person without it take a colleague's Clear back, but not confirm it", async () => {
        const id = await twoCleared();
        r.s.take(CLEAR);

        await expect(r.clearOf(id, "employer")).resolves.toEqual({
          isOn: true,
          isConfirmed: false,
          values: 2,
          since: A_CHANGE,
          words: `${valuesCleared(2)}.`,
          note: NOT_YOURS,
          may: ["take_back"],
        });
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: undefined,
          confirmWarns: false,
          cannotConfirm: { happened: NOT_HELD, nextStep: CHOOSE_OR_ASK },
        });

        await r.act(id, "employer", "take_back");
        await expect(r.kept(id)).resolves.toEqual([]);
        await expect(r.clearOf(id, "employer")).resolves.toBeNull();
        await r.checkAgain(id);
        await expect(pressConfirm(r.s, id)).resolves.toEqual({
          outcome: "refused",
          code: "nothing_to_add",
        });
        expect(uses()).toEqual([]);
      });

      it("takes nothing back for a person who may not prepare the import", async () => {
        const id = await twoCleared();
        r.s.take("imports.prepare");

        await expect(
          r.pressClear(id, "employer", "take_back"),
        ).resolves.toEqual({ outcome: "refused", code: "access_refused" });
        await expect(r.kept(id)).resolves.toHaveLength(1);
      });
    });

    describe("the columns", () => {
      it.each([
        ["first_name", {}],
        ["email", { email: "ana@example.org" }],
        ["phone", { phone: "555-0199" }],
        ["street", { street: "Main Street 1" }],
        ["postcode", { postcode: "12345" }],
        ["tag", { tag: "Choir" }],
        ["list", { list: "News" }],
        ["no_mail", { no_mail: "yes" }],
        ["donor", { donor: "D-1" }],
        ["household", { household: "H-1" }],
        ["second", { second: "Lee" }],
        ["opted_in", { opted_in: "2021-04-01" }],
      ] as const)(
        "never offers, accepts or counts a Clear for %s",
        async (key, cells) => {
          await open({ bound: true });
          r.s.answers.find = () => ({ found: "nobody" });
          r.people.know("Ana", cells);

          const { id } = await r.plan([{ first_name: "Ana", ...cells }], {
            addressService: false,
            ...(key === "donor" && { source: { name: "Sitestacker" } }),
          });

          const before = await readImport(r.s, id);
          await expect(r.clearOf(id, key)).resolves.toBeNull();
          await expect(r.pressClear(id, key, "add")).resolves.toEqual({
            outcome: "refused",
            code: "column_cannot_clear",
          });
          await expect(readImport(r.s, id)).resolves.toEqual(before);

          const found = await r.records().read(id);
          expect(found).toMatchObject({ clears: undefined });
        },
      );

      it.each([
        ["an earlier plan", { planRevision: 7 }, "changed_elsewhere"],
        ["a column the file doesn't have", { column: 9 }, "changed_elsewhere"],
        ["no column", { column: 0 }, "request_refused"],
        ["a number with it", { values: 2 }, "request_refused"],
        ["a step it doesn't know", { action: "clear" }, "request_refused"],
      ])("refuses %s, and changes nothing", async (_, changes, code) => {
        const { id } = await r.plan(northside);
        const before = await readImport(r.s, id);

        await expect(
          r.pressClear(id, "employer", "add", changes),
        ).resolves.toEqual({ outcome: "refused", code });
        await expect(readImport(r.s, id)).resolves.toEqual(before);
      });
    });

    describe("the number", () => {
      it.each([
        ["text", "job", ["Cook", "Teacher", "Baker"]],
        ["option", "region", ["north", "south", "east"]],
        ["date", "joined", ["2020-01-01", "2021-04-01", "2022-05-05"]],
        ["yes_no", "newsletter", ["yes", "no", "n"]],
      ] as const)(
        "counts each stored value of kind %s once and clears exactly that many",
        async (_, key, [old, next, other]) => {
          const stored = ["Ana", "Ben", "Cem", "Eve", "Hal", "Holder", "Ida"];

          for (const name of stored) {
            r.people.know(name, { [key]: old, employer: "Southside" });
          }

          r.people.know("Dee");
          r.s.crm.emails.set("office@example.org", idOf("Holder"));
          r.s.answers.deceased = (recordId) => recordId === idOf("Hal");

          const { id } = await r.plan(
            [
              {
                first_name: "Ana",
                email: "",
                phone: "555-0101",
                employer: "Northside",
                opted_in: "",
                [key]: next,
              },
              { first_name: "Ana", [key]: other },
              { first_name: "Ben", [key]: old },
              { first_name: "Cem", [key]: "" },
              { first_name: "Eve", [key]: "neither of these" },
              { first_name: "Dee", [key]: next },
              { first_name: "New", [key]: next },
              { first_name: "Hal", [key]: next },
              { first_name: "Lou", email: "office@example.org", [key]: next },
              { first_name: "Ida", opted_in: "soon", [key]: next },
            ],
            { addressService: false },
          );

          await r.adding(id, key);
          await expect(r.groupsOf(id)).resolves.toEqual({
            fill_in: 4,
            held: 1,
            kept: 1,
            needs_decision: 1,
            needs_fixing: 1,
            new: 1,
            no_change: 1,
          });
          await expect(r.clearOf(id, key)).resolves.toMatchObject({
            isOn: true,
            values: 4,
            words: `${valuesCleared(4)}.`,
            may: ["confirm", "take_back"],
          });

          await r.decide(id, 10, "leave_out");
          saved(
            await r.s.commands.editRows(r.s.caller(), {
              ...target(await readImport(r.s, id)),
              planRevision: (await readImport(r.s, id)).plan?.revision ?? 1,
              action: "exclude",
              row: 11,
            }),
          );
          await expect(r.clearOf(id, key)).resolves.toMatchObject({
            values: 4,
          });
          await r.confirming(id, key, 4);
          await expect(r.view(id)).resolves.toMatchObject({
            confirm: `Add 1 person and update 4: ${valuesCleared(4)}`,
            confirmWarns: false,
            cannotConfirm: undefined,
          });

          await r.run(id);

          expect(
            [...stored, "Dee"].map((name) => r.valueOf(name, key)),
          ).toEqual(["", "", "", "", old, old, old, undefined]);
          expect(
            [...stored, "Dee"].map((name) => r.valueOf(name, "employer")),
          ).toEqual([...stored.map(() => "Southside"), undefined]);
          expect(r.detailsOf("Ana")).toEqual([["phone", "555-0101"]]);
          expect(r.clearedAsked()).toHaveLength(5);
          expect(
            r.s.asked.flatMap(({ values }) =>
              values.map(({ field }) => field).filter((field) => field === key),
            ),
          ).toEqual([]);
        },
      );

      it("doesn't read the column, also not for a new person", async () => {
        r.people.know("Ana", { joined: "2020-01-01" });

        const { id } = await r.plan([
          { first_name: "Ana", joined: "not a date", phone: "555-0101" },
          { first_name: "New", joined: "2021-04-01", phone: "555-0102" },
        ]);

        await expect(r.groupsOf(id)).resolves.toMatchObject({
          needs_fixing: 1,
        });
        await r.adding(id, "joined");
        await expect(r.groupsOf(id)).resolves.toEqual({ fill_in: 1, new: 1 });
        await expect(r.shown(id, "joined")).resolves.toMatchObject({
          modes: [],
          mayChoose: false,
          changes: null,
          note: null,
        });
        await r.confirming(id, "joined", 1);
        await r.run(id);

        expect(r.valueOf("Ana", "joined")).toBe("");
        expect(
          r.s.asked.flatMap(({ values }) => values.map(({ field }) => field)),
        ).not.toContain("joined");
      });

      it("says in the row that the cell isn't used and the value is removed", async () => {
        const id = await twoCleared({ phone: "555-0199" });
        const [row] = await r.rowsIn(id, "fill_in");

        expect(row?.changes).toEqual([
          {
            label: "Phone",
            now: undefined,
            inYourFile: "555-0199",
            result: "555-0199",
            note: undefined,
          },
          {
            label: "Employer",
            now: "Southside",
            inYourFile: undefined,
            result: undefined,
            note: undefined,
            clears: true,
          },
        ]);
      });

      it("shows no number before the check, keeps the decisions, and brings the old mode back", async () => {
        r.people.know("Ana", { employer: "Southside" });
        r.s.crm.emails.set("office@example.org", idOf("Holder"));

        const { id } = await r.plan([
          { first_name: "Ana", employer: "Northside", email: "" },
          { first_name: "Asks", email: "office@example.org" },
        ]);

        await r.replacing(id, "employer");
        await r.decide(id, 3, "leave_out");
        await r.act(id, "employer", "add");

        await expect(r.shown(id, "employer")).resolves.toMatchObject({
          mode: "fill_empty",
          modes: [],
          mayChoose: false,
          clear: {
            isOn: true,
            values: null,
            words: NEXT_CHECK,
            note: null,
            may: ["take_back"],
          },
        });
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: undefined,
          plan: { needsCheck: true },
        });

        await r.checkAgain(id);
        await expect(r.groupsOf(id)).resolves.toEqual({
          fill_in: 1,
          left_out: 1,
        });
        await expect(r.clearOf(id, "employer")).resolves.toMatchObject({
          values: 1,
        });

        await r.act(id, "employer", "take_back");
        await expect(r.shown(id, "employer")).resolves.toMatchObject({
          mode: "replace",
          modes: ALL_MODES,
          clear: OFFERED,
        });
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: undefined,
          plan: { needsCheck: true },
        });
        await r.checkAgain(id);
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Update 1 person: ${valuesChange(1)}`,
          confirmWarns: true,
        });
      });

      it("lets a Clear rest while another column fills its field", async () => {
        r.people.know("Ana", { employer: "Southside" });

        const { id } = await r.plan([
          { first_name: "Ana", employer: "Northside", job: "Eastside" },
          { first_name: "New", employer: "Northside", job: "Eastside" },
        ]);

        await r.storeField(id, 3, "employer");
        const second = { column: 3 };
        await expect(r.pressClear(id, "employer", "add")).resolves.toEqual({
          outcome: "refused",
          code: "column_cannot_clear",
        });
        await r.press(id, "employer", "ignore", second);
        await expect(r.clearOf(id, "employer")).resolves.toEqual(OFFERED);
        await r.adding(id, "employer");
        await expect(r.clearOf(id, "employer")).resolves.toMatchObject({
          values: 1,
        });

        await r.press(id, "employer", "fill_empty", second);
        await r.checkAgain(id);
        await expect(r.clearOf(id, "employer")).resolves.toEqual({
          isOn: true,
          isConfirmed: false,
          values: null,
          since: null,
          words: null,
          note: "This Clear isn't used, because another column fills Employer.",
          may: ["take_back"],
        });
        await expect(
          r.pressClear(id, "employer", "confirm", { values: 1 }),
        ).resolves.toEqual({
          outcome: "refused",
          code: "column_cannot_clear",
        });
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: "Add 1 person",
          cannotConfirm: undefined,
        });
        await r.run(id);

        expect(r.valueOf("Ana", "employer")).toBe("Southside");
        expect(r.s.asked[0]?.values).toContainEqual({
          field: "employer",
          value: "Eastside",
        });
        expect(uses()).toEqual([]);
      });

      it("isn't brought along by the remembered columns of its source", async () => {
        const { id: first } = await r.plan(northside, {
          source: { name: "South list" },
          rememberSource: true,
        });

        await r.adding(first, "employer");
        await expect(r.kept(first)).resolves.toHaveLength(1);

        const draft = saved(
          await r.s.commands.saveColumns(r.s.caller(), {
            ...target(await toColumns(r.s, fileOf(northside), 1)),
            columns: [],
            source: { name: "South list" },
          }),
        );

        const { mapping } = await shownImport(r.s, draft.id);
        expect(mapping.offer).toBeDefined();

        const { id: next } = await checkRows(
          r.s,
          target(
            saved(
              await r.s.commands.confirmColumns(r.s.caller(), {
                ...target(draft),
                columns: columnsOf(northside, {}),
                source: { name: "South list" },
                rememberSource: true,
                remembered: mapping.offer,
              }),
            ),
          ),
        );

        await expect(r.kept(next)).resolves.toEqual([]);
        await expect(r.clearOf(next, "employer")).resolves.toEqual(OFFERED);
      });

      const marked = (field: string): FieldChange => ({
        field,
        kept: false,
        clears: true,
        result: "",
      });

      it.each([
        ["of a field that nobody asked to clear", "Ana", [marked("job")]],
        [
          "of a field that it names twice",
          "Ana",
          [marked("employer"), marked("employer")],
        ],
        [
          "that also replaces",
          "Ana",
          [{ ...marked("employer"), replaces: true }],
        ],
        [
          "with a value of its own",
          "Ana",
          [{ ...marked("employer"), result: "Northside" }],
        ],
        ["for a new person", "New", [marked("employer")]],
        [
          "as an ordinary value",
          "Ana",
          [{ field: "employer", kept: false, result: "Northside" }],
        ],
        ["as a kept value", "Ana", [{ field: "employer", kept: true }]],
      ] as const)(
        "stages nothing when the owner marks a Clear %s",
        async (_, name, changes) => {
          r.people.know("Ana", { employer: "Southside", job: "Cook" });

          const { id } = await r.plan([
            { first_name: "Ana", employer: "Northside", job: "Teacher" },
            { first_name: "New", employer: "Northside" },
          ]);

          await r.act(id, "employer", "add");
          const { validate } = r.s.answers;

          r.s.answers.validate = (person) =>
            person.values.some(({ value }) => value === name)
              ? { outcome: "accepted", changes }
              : (validate?.(person) ?? { outcome: "accepted", changes: [] });

          await expect(r.checkAgain(id)).rejects.toThrow("unexpected_failure");
          await expect(r.view(id)).resolves.toMatchObject({
            groups: [],
            confirm: undefined,
          });
        },
      );
    });

    describe("a Clear belongs to one mapping of one file", () => {
      const rows = [{ first_name: "Ana", employer: "Northside" }];

      const confirmFields = async (id: string, field = "employer") =>
        await checkRows(
          r.s,
          target(
            saved(
              await r.s.commands.confirmColumns(r.s.caller(), {
                ...target(await readImport(r.s, id)),
                columns: columnsOf(rows, { employer: field }),
              }),
            ),
          ),
        );

      it("forgets a Clear when a column changes fields and then changes back", async () => {
        const { id } = await r.plan(rows);
        await r.adding(id, "employer");
        await confirmFields(id, "job");
        await confirmFields(id);
        await expect(r.clearOf(id, "employer")).resolves.toEqual(OFFERED);
      });

      it("forgets a Clear when a replacement file has the same columns", async () => {
        const { id } = await r.plan(rows);
        await r.adding(id, "employer");

        const uploaded = saved(
          await upload(
            r.s,
            await readImport(r.s, id),
            fileOf([{ first_name: "Ben", employer: "Northside" }]),
          ),
        );

        saved(await confirmHeader(r.s, uploaded, 1));
        await confirmFields(id);
        await expect(r.clearOf(id, "employer")).resolves.toEqual(OFFERED);
      });

      it("forgets a Clear when switching sheets, including on the way back", async () => {
        const sheetOf = (name: string, firstName: string) => ({
          name,
          rows: rowsOf(
            fileOf([{ first_name: firstName, employer: "Northside" }])
              .split("\n")
              .map((line) => line.split(",")),
          ),
        });

        const { id } = await uploadWorkbook(r.s, {
          sheets: [sheetOf("May", "Ana"), sheetOf("June", "Ben")],
        });

        const openSheet = async (sheet: number) => {
          saved(await readSheet(r.s, await readImport(r.s, id), sheet));
          saved(await nameSheetRow(r.s, await readImport(r.s, id), sheet, 1));
          await confirmFields(id);
        };

        await openSheet(1);
        await r.adding(id, "employer");
        await openSheet(2);
        await expect(r.clearOf(id, "employer")).resolves.toEqual(OFFERED);
        await openSheet(1);
        await expect(r.clearOf(id, "employer")).resolves.toEqual(OFFERED);
      });
    });

    describe("its own confirmation", () => {
      it("is asked for on the page and at Confirm, and nobody's use is recorded", async () => {
        const id = await twoCleared();
        const before = await r.world.recorded();

        await expect(r.view(id)).resolves.toMatchObject({
          confirm: undefined,
          confirmWarns: false,
          cannotConfirm: NOT_CONFIRMED,
          accessEnds: undefined,
        });
        await expect(pressConfirm(r.s, id)).resolves.toEqual({
          outcome: "refused",
          code: "clear_not_confirmed",
        });

        r.s.take(CLEAR);
        await expect(pressConfirm(r.s, id)).resolves.toEqual({
          outcome: "refused",
          code: "clear_not_held",
        });
        await expect(r.world.recorded()).resolves.toEqual(before);
        expect(uses()).toEqual([]);

        r.give(CLEAR);
        await r.confirming(id, "employer", 2);
        await expect(r.clearOf(id, "employer")).resolves.toEqual({
          isOn: true,
          isConfirmed: true,
          values: 2,
          since: A_CHANGE,
          words: `${valuesCleared(2)}.`,
          note: CONFIRMED,
          may: ["take_back"],
        });
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Update 2 people: ${valuesCleared(2)}`,
          cannotConfirm: undefined,
        });
        await r.run(id);
        expect(employers()).toEqual(["", ""]);
      });

      it("isn't needed when nothing is stored, but the right is", async () => {
        r.people.know("Ana");

        const { id } = await r.plan([
          { first_name: "Ana", employer: "Northside", phone: "555-0199" },
        ]);

        await r.adding(id, "employer");
        await expect(r.clearOf(id, "employer")).resolves.toMatchObject({
          values: 0,
          words: `${valuesCleared(0)}.`,
          note: null,
          may: ["take_back"],
        });
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Update 1 person: ${valuesCleared(0)}`,
        });

        r.s.take(CLEAR);
        await expect(pressConfirm(r.s, id)).resolves.toEqual({
          outcome: "refused",
          code: "clear_not_held",
        });
        r.give(CLEAR);
        await r.run(id);
        expect(r.valueOf("Ana", "employer")).toBeUndefined();
        expect(r.detailsOf("Ana")).toEqual([["phone", "555-0199"]]);
      });

      it("takes only the number of the last check, for the plan and the import the person saw", async () => {
        const id = await twoCleared();
        const { revision, plan } = await readImport(r.s, id);

        for (const changes of [
          { values: 1 },
          { values: 3 },
          { values: 2, planRevision: (plan?.revision ?? 0) - 1 },
          { values: 2, expectedRevision: revision - 1 },
        ]) {
          await expect(
            r.pressClear(id, "employer", "confirm", changes),
          ).resolves.toEqual({
            outcome: "refused",
            code: "changed_elsewhere",
          });
        }

        await expect(
          r.pressClear(id, "employer", "confirm", { values: 0 }),
        ).resolves.toEqual({ outcome: "refused", code: "request_refused" });
        await expect(readImport(r.s, id)).resolves.toMatchObject({ revision });

        await r.act(id, "employer", "take_back");
        await r.act(id, "employer", "add");
        await expect(
          r.pressClear(id, "employer", "confirm", { values: 2 }),
        ).resolves.toEqual({ outcome: "refused", code: "changed_elsewhere" });
      });

      it("asks again after a decision that changes the number, and only then", async () => {
        r.people.know("Ana", { employer: "Southside" });
        r.people.know("Holder", { employer: "Westside" });
        r.s.crm.emails.set("office@example.org", idOf("Holder"));
        r.s.crm.emails.set("other@example.org", idOf("Other"));

        const { id } = await r.plan([
          { first_name: "Ana", email: "", employer: "" },
          { first_name: "Asks", email: "office@example.org", employer: "" },
          { first_name: "Also", email: "other@example.org", employer: "" },
        ]);

        await r.adding(id, "employer");
        await r.confirming(id, "employer", 1);
        await r.decide(id, 4, "leave_out");
        await expect(r.clearOf(id, "employer")).resolves.toMatchObject({
          isConfirmed: true,
          values: 1,
        });

        await r.decide(id, 3, "use_match");
        await expect(r.clearOf(id, "employer")).resolves.toEqual({
          isOn: true,
          isConfirmed: false,
          values: 2,
          since: A_CHANGE,
          words: `${valuesCleared(2)}.`,
          note: CHANGED,
          may: ["confirm", "take_back"],
        });
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: undefined,
          cannotConfirm: NOT_CONFIRMED,
        });
        await expect(pressConfirm(r.s, id)).resolves.toEqual({
          outcome: "refused",
          code: "clear_not_confirmed",
        });

        await r.confirming(id, "employer", 2);
        await r.run(id);
        expect(
          ["Ana", "Holder"].map((name) => r.valueOf(name, "employer")),
        ).toEqual(["", ""]);
      });

      it.each(["use a match", "choose a holder", "leave out a row"])(
        "never revives an earlier Clear for a different person when the count returns to one (%s)",
        async (action) => {
          r.people.know("Ana", { employer: "Southside" });
          r.people.know("Ben", { employer: "Westside" });
          r.s.crm.emails.set("ana@example.org", idOf("Ana"));
          r.s.crm.emails.set("ben@example.org", idOf("Ben"));

          const office = { email: "office@example.org", employer: "" };

          if (action === "leave out a row") {
            r.s.crm.emails.set(office.email, r.people.know("Dan"));
          }

          const { id } = await r.plan([
            { first_name: "Asks", email: "ana@example.org", employer: "" },
            ...(action === "use a match"
              ? [{ first_name: "Also", email: "ben@example.org", employer: "" }]
              : [
                  { first_name: "Ben", ...office },
                  { first_name: "Cat", ...office },
                ]),
          ]);

          await r.adding(id, "employer");

          const other =
            action === "leave out a row"
              ? await r.decide(id, 4, "use_match")
              : null;

          const chosen = await r.decide(id, 2, "use_match");

          await r.confirming(id, "employer", 1);

          const confirmed = await r.clearOf(id, "employer");

          if (action === "use a match") {
            await r.decide(id, 3, "use_match");
          } else if (action === "leave out a row") {
            await r.decide(id, 4, "leave_out", other);
          } else {
            const request = {
              importId: id,
              planRevision: (await readImport(r.s, id)).plan?.revision ?? 1,
            };

            const view = await r.s.queries.readRows(r.s.caller(), {
              ...request,
              group: "needs_decision",
            });

            if (view.outcome === "refused") {
              throw new Error(view.code);
            }

            saved(
              await r.s.commands.decideHolder(r.s.caller(), {
                ...request,
                row: 4,
                operationId: randomUUID(),
                keepsAddress: true,
                seenAddress:
                  view.rows.find(({ row }) => row === 4)?.sharedAddress?.seen ??
                  0,
              }),
            );
          }

          await expect(r.clearOf(id, "employer")).resolves.toMatchObject({
            isConfirmed: false,
            values: 2,
          });

          await r.decide(id, 2, "leave_out", chosen);
          const changed = await r.clearOf(id, "employer");

          expect(changed).toMatchObject({
            isConfirmed: false,
            values: 1,
            note: "Your match choices changed after this Clear was confirmed. Confirm it again.",
          });
          expect(changed?.since).toBeGreaterThan(confirmed?.since ?? 0);
          await expect(r.view(id)).resolves.toMatchObject({
            confirm: undefined,
            cannotConfirm: NOT_CONFIRMED,
          });
          await expect(pressConfirm(r.s, id)).resolves.toEqual({
            outcome: "refused",
            code: "clear_not_confirmed",
          });

          await r.confirming(id, "employer", 1);
          await r.run(id);
          expect(r.valueOf("Ana", "employer")).toBe("Southside");
          expect(r.valueOf("Ben", "employer")).toBe("");
        },
      );

      it("keeps a Clear when another row matches the same person", async () => {
        r.people.know("Ana", { employer: "Southside" });
        r.s.crm.emails.set("ana@example.org", idOf("Ana"));

        const { id } = await r.plan([
          { first_name: "Ana", email: "", employer: "" },
          { first_name: "Asks", email: "ana@example.org", employer: "" },
        ]);

        await r.adding(id, "employer");
        const added = await r.clearOf(id, "employer");
        expect(added?.since).toBeGreaterThan(0);
        await r.confirming(id, "employer", 1);
        await r.decide(id, 3, "use_match");
        await expect(r.clearOf(id, "employer")).resolves.toMatchObject({
          isConfirmed: true,
          values: 1,
          since: added?.since,
          note: CONFIRMED,
        });
        await r.run(id);
        expect(r.valueOf("Ana", "employer")).toBe("");
      });

      it("keeps a Clear unconfirmed after the original people return", async () => {
        r.people.know("Ana", { employer: "Southside", job: "Tutor" });
        r.people.know("Ben", { employer: "Westside" });
        r.s.crm.emails.set("ben@example.org", idOf("Ben"));

        const { id } = await r.plan([
          { first_name: "Ana", email: "", employer: "", job: "" },
          {
            first_name: "Also",
            email: "ben@example.org",
            employer: "",
            job: "",
          },
        ]);

        await r.adding(id, "employer", "job");
        await r.confirming(id, "employer", 1);
        await r.confirming(id, "job", 1);

        const chosen = await r.decide(id, 3, "use_match");
        await expect(r.clearOf(id, "employer")).resolves.toMatchObject({
          isConfirmed: false,
          values: 2,
        });
        await expect(r.clearOf(id, "job")).resolves.toMatchObject({
          isConfirmed: true,
          values: 1,
        });
        await r.decide(id, 3, "leave_out", chosen);
        await expect(r.clearOf(id, "employer")).resolves.toMatchObject({
          isConfirmed: false,
          values: 1,
        });
        await expect(r.clearOf(id, "job")).resolves.toMatchObject({
          isConfirmed: true,
          values: 1,
        });
        await expect(pressConfirm(r.s, id)).resolves.toEqual({
          outcome: "refused",
          code: "clear_not_confirmed",
        });
        await r.confirming(id, "employer", 1);
        await r.run(id);
        expect(r.valueOf("Ana", "employer")).toBe("");
        expect(r.valueOf("Ana", "job")).toBe("");
        expect(r.valueOf("Ben", "employer")).toBe("Westside");
      });

      it("ends with a new check, with taking it back, and with columns that are confirmed again", async () => {
        const rows = [
          { first_name: "Ana", employer: "Northside", phone: "555-0101" },
        ];

        r.people.know("Ana", { employer: "Southside" });
        const { id } = await r.plan(rows);
        await r.adding(id, "employer");

        const confirmAgain = async () => {
          const asks = { isOn: true, isConfirmed: false, values: 1 };
          await expect(r.clearOf(id, "employer")).resolves.toMatchObject({
            ...asks,
            note: null,
          });
          await expect(pressConfirm(r.s, id)).resolves.toEqual({
            outcome: "refused",
            code: "clear_not_confirmed",
          });
          await r.confirming(id, "employer", 1);
          await expect(r.clearOf(id, "employer")).resolves.toMatchObject({
            ...asks,
            isConfirmed: true,
          });
        };

        await confirmAgain();
        await r.checkAgain(id);
        await confirmAgain();

        await r.act(id, "employer", "take_back");
        await r.act(id, "employer", "add");
        await r.checkAgain(id);
        await confirmAgain();

        const confirmColumns = async (
          fields: Readonly<Record<string, string>>,
        ) =>
          await checkRows(
            r.s,
            target(
              saved(
                await r.s.commands.confirmColumns(r.s.caller(), {
                  ...target(await readImport(r.s, id)),
                  columns: columnsOf(rows, fields),
                }),
              ),
            ),
          );

        await confirmColumns({});
        await confirmAgain();
        await confirmColumns({ employer: "job" });
        await expect(r.clearOf(id, "job")).resolves.toEqual(OFFERED);
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: "Update 1 person",
        });

        await r.world.agePlan(id, 25);
        await expect(pressConfirm(r.s, id)).resolves.toMatchObject({
          outcome: "recorded",
          started: false,
        });
      });

      it("shows how the Clear total changed on a stale check even when the row groups stayed the same", async () => {
        r.people.know("Ana", { employer: "Southside" });
        r.people.know("Ben");

        const { id } = await r.plan([
          { first_name: "Ana", employer: "", phone: "555-0101" },
          { first_name: "Ben", employer: "", phone: "555-0102" },
        ]);

        await r.adding(id, "employer");
        await r.confirming(id, "employer", 1);
        r.people.know("Ben", { employer: "Westside" });
        await r.world.agePlan(id, 25);
        await expect(pressConfirm(r.s, id)).resolves.toMatchObject({
          outcome: "recorded",
          started: false,
        });
        await r.checkAgain(id);
        await expect(r.clearOf(id, "employer")).resolves.toMatchObject({
          isConfirmed: false,
          values: 2,
        });
        await expect(r.view(id)).resolves.toMatchObject({
          whatChanged: undefined,
          valuesChanged: [
            {
              column: 2,
              label: "Stored values that will be cleared in Employer",
              before: 1,
              now: 2,
            },
          ],
        });
        r.s.answers.mayEdit = (field) => field !== "employer";
        await expect(r.view(id)).resolves.toMatchObject({
          valuesChanged: undefined,
        });
      });

      it("ends when a day passed and the rows were checked again", async () => {
        const id = await twoConfirmed();
        await r.world.agePlan(id, 25);
        await expect(pressConfirm(r.s, id)).resolves.toMatchObject({
          outcome: "recorded",
          started: false,
        });
        const before = uses();
        await r.checkAgain(id);
        await expect(r.clearOf(id, "employer")).resolves.toMatchObject({
          isConfirmed: false,
          values: 2,
          note: null,
        });
        await expect(pressConfirm(r.s, id)).resolves.toEqual({
          outcome: "refused",
          code: "clear_not_confirmed",
        });
        expect(uses()).toEqual(before);
      });

      it("is given once for a double press, and nobody else's late press changes it", async () => {
        const id = await twoCleared();
        const { revision: expectedRevision } = await readImport(r.s, id);
        const operationId = randomUUID();
        const same = { values: 2, operationId, expectedRevision };

        for (const outcome of ["recorded", "existing"]) {
          await expect(
            r.pressClear(id, "employer", "confirm", same),
          ).resolves.toMatchObject({ outcome });
        }

        await expect(
          r.pressClear(id, "employer", "confirm", { values: 2 }),
        ).resolves.toMatchObject({ outcome: "existing" });
        await expect(
          r.pressClear(id, "employer", "take_back", { expectedRevision }),
        ).resolves.toEqual({ outcome: "refused", code: "changed_elsewhere" });
        await expect(readImport(r.s, id)).resolves.toMatchObject({
          revision: expectedRevision + 1,
        });
        await expect(r.clearOf(id, "employer")).resolves.toMatchObject({
          isConfirmed: true,
        });
      });

      it("is asked for each field on its own", async () => {
        r.people.know("Ana", { employer: "Southside", job: "Cook" });

        const { id } = await r.plan([
          { first_name: "Ana", employer: "Northside", job: "Teacher" },
        ]);

        await r.adding(id, "employer", "job");
        await r.confirming(id, "employer", 1);
        await expect(r.view(id)).resolves.toMatchObject({
          cannotConfirm: NOT_CONFIRMED,
        });
        await expect(pressConfirm(r.s, id)).resolves.toMatchObject({
          code: "clear_not_confirmed",
        });
        await r.confirming(id, "job", 1);
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Update 1 person: ${valuesCleared(2)}`,
        });
        await r.run(id);
        expect([r.valueOf("Ana", "employer"), r.valueOf("Ana", "job")]).toEqual(
          ["", ""],
        );
      });
    });

    describe("the import's own Confirm", () => {
      it("names what is cleared beside what is replaced, and warns only for Replace", async () => {
        const id = await twoConfirmed({ job: "Teacher" });
        r.people.know("Ana", { job: "Cook" });
        await r.replacing(id, "job");
        await r.confirming(id, "employer", 2);

        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Update 2 people: ${valuesChange(1)}, ${valuesCleared(2)}`,
          confirmWarns: true,
        });

        await r.choose(id, "job", "fill_empty");
        await r.checkAgain(id);
        await r.confirming(id, "employer", 2);
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Update 2 people: ${valuesCleared(2)}`,
          confirmWarns: false,
        });

        await r.act(id, "employer", "take_back");
        await r.checkAgain(id);
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: "Update 1 person",
          confirmWarns: false,
        });
      });

      it("says up to how many when the confirmer can't see some of the people, and clears no more", async () => {
        const id = await twoConfirmed();
        r.people.hide("Ben");

        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Add or update people you can access: up to ${valuesCleared(2)}`,
          confirmWarns: false,
        });
        await r.start(id);

        for (const answer of [
          await r.view(id),
          await r.records().read(id),
          await r.records().countWritable(id, ["phone"]),
        ]) {
          expect(JSON.stringify(answer)).not.toMatch(
            /stored values?|"clears(?:_confirmed)?":\{/u,
          );
        }

        await r.work();
        expect(employers()).toEqual(["", "Westside"]);
      });

      it("shows after Confirm that the Clear is on, without a number or a button", async () => {
        const id = await twoConfirmed();
        await r.start(id);

        await expect(r.clearOf(id, "employer")).resolves.toEqual({
          isOn: true,
          isConfirmed: false,
          values: null,
          since: null,
          words: null,
          note: null,
          may: [],
        });
        await expect(
          r.pressClear(id, "employer", "take_back"),
        ).resolves.toMatchObject({ code: "changed_elsewhere" });
      });

      it("leaves out a field the confirmer can't edit, without a confirmation, and still asks for the right", async () => {
        const id = await twoCleared({ phone: "555-0199" });
        r.s.answers.mayEdit = (field) => field !== "employer";

        await expect(r.view(id)).resolves.toMatchObject({
          confirm: "Update 2 people: 0 stored values will be cleared",
          notWritten: [
            {
              field: "employer",
              happened: "Won't be written: you can't edit Employer",
            },
          ],
        });
        await expect(r.clearOf(id, "employer")).resolves.toMatchObject({
          isOn: true,
          values: null,
          words: null,
          may: [],
        });
        await expect(
          r.pressClear(id, "employer", "take_back"),
        ).resolves.toEqual({ outcome: "refused", code: "access_refused" });

        const [row] = await r.rowsIn(id, "fill_in");
        expect(row?.changes?.at(-1)).toMatchObject({
          label: "Employer",
          result: "Southside",
          note: "Won't be written: you can't edit Employer",
        });

        r.s.take(CLEAR);
        await expect(
          pressConfirm(r.s, id, { notWritten: ["employer"] }),
        ).resolves.toEqual({ outcome: "refused", code: "clear_not_held" });
        r.give(CLEAR);
        await r.run(id, ["employer"]);

        expect(employers()).toEqual(["Southside", "Westside"]);
        expect(r.clearedAsked()).toEqual([]);
        await expect(r.world.outcomes(id)).resolves.toMatchObject([
          { outcome: "filled_in" },
          { outcome: "filled_in" },
        ]);
      });

      it("writes no row that only clears a field the confirmer can't edit", async () => {
        r.people.know("Ana", { employer: "Southside" });
        r.people.know("Ben", { employer: "Westside", phone: "555-0102" });

        const { id } = await r.plan([
          { first_name: "Ana", employer: "", phone: "555-0101" },
          { first_name: "Ben", employer: "", phone: "555-0102" },
        ]);

        await r.adding(id, "employer");
        r.s.answers.mayEdit = (field) => field !== "employer";
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: "Update 1 person: 0 stored values will be cleared",
          confirmNote:
            "1 row won't be written, because you can't edit a field it needs.",
        });
        await r.run(id, ["employer"]);
        await expect(r.world.outcomes(id)).resolves.toMatchObject([
          { row_number: 2, outcome: "filled_in" },
          {
            row_number: 3,
            outcome: "not_filled_in",
            reason_code: "fields_not_editable",
          },
        ]);

        r.s.answers.mayEdit = undefined;

        const { id: only } = await r.plan([
          { first_name: "Ben", employer: "", phone: "555-0102" },
        ]);

        await r.adding(only, "employer");
        r.s.answers.mayEdit = (field) => field !== "employer";
        const seen = await r.view(only);
        expect(seen.confirm).toBeUndefined();
        expect(seen.cannotConfirm).toBeDefined();
        await expect(
          pressConfirm(r.s, only, { notWritten: ["employer"] }),
        ).resolves.toMatchObject({ outcome: "refused" });
      });
    });

    describe("a right that ends", () => {
      it("refuses Confirm: it writes nothing and records no use", async () => {
        const id = await twoConfirmed();
        r.s.take(CLEAR);
        const before = await r.world.recorded();

        await expect(r.view(id)).resolves.toMatchObject({
          confirm: undefined,
          cannotConfirm: { happened: NOT_HELD, nextStep: CHOOSE_OR_ASK },
        });
        await expect(pressConfirm(r.s, id)).resolves.toEqual({
          outcome: "refused",
          code: "clear_not_held",
        });
        r.s.take("imports.prepare");
        await expect(r.view(id)).resolves.toMatchObject({
          cannotConfirm: { happened: NOT_HELD, nextStep: ASK },
        });
        await expect(r.world.recorded()).resolves.toEqual(before);
        expect(uses()).toEqual([]);
      });

      it("says when the access that ends first ends", async () => {
        const id = await twoConfirmed();
        const { ports } = r.s.permissions;
        r.s.limit(CLEAR, new Date(ports.now().getTime() + 3_600_000));

        await expect(r.view(id)).resolves.toMatchObject({
          accessEnds: expect.stringMatching(
            /^Your access to clear stored values ends on /u,
          ) as unknown,
        });
      });

      it("stops between two parts, and goes on only for a person who may clear", async () => {
        const id = await twoConfirmed();
        await r.start(id);
        await r.writeOneRow();
        r.s.take(CLEAR);
        await r.writeRowByRow();

        expect(employers()).toEqual(["", "Westside"]);
        await expect(readImport(r.s, id)).resolves.toMatchObject({
          status: "needs_attention",
        });

        const stopped = await r.view(id);
        expect(stopped.resume).toBeUndefined();
        expect(stopped.notice).toMatch(new RegExp(`${ASK_TO_GO_ON}$`, "u"));
        await expect(
          r.s.commands.resume(r.s.caller(), target(await readImport(r.s, id))),
        ).resolves.toEqual({ outcome: "refused", code: "clear_not_held" });
        expect(employers()).toEqual(["", "Westside"]);

        await r.s.handToColleague();
        await r.goOn(id);
        await r.writeRowByRow();
        expect(employers()).toEqual(["", ""]);
        await expect(readImport(r.s, id)).resolves.toMatchObject({
          status: "done",
        });
      });

      it.each(["locked", "required", "removed"] as const)(
        "keeps the value if the field becomes %s at the owner call",
        async (change) => {
          const id = await twoConfirmed();
          await r.start(id);

          r.s.crm.hooks.before = ({ port }) => {
            if (port !== "clearPersonField") {
              return;
            }

            if (change === "locked") {
              r.s.answers.mayEdit = (field) => field !== "employer";

              return;
            }

            const fields = [...FIELDS, ...SINGLE_FIELDS];

            r.s.offer(
              change === "removed"
                ? fields.filter(({ key }) => key !== "employer")
                : fields.map((field) =>
                    field.key === "employer"
                      ? { ...field, required: true }
                      : field,
                  ),
            );
          };

          await expect(r.work()).resolves.toMatchObject([
            { outcome: "stopped", reason: "authority_lost" },
          ]);
          expect(r.clearedAsked()).toHaveLength(1);
          expect(employers()).toEqual(["Southside", "Westside"]);
          await expect(r.world.outcomes(id)).resolves.toEqual([]);
        },
      );

      it("clears nobody else in the same part", async () => {
        const id = await twoConfirmed();
        await r.start(id);
        r.s.crm.hooks.after = () => {
          r.s.take(CLEAR);
        };

        await expect(r.work()).resolves.toMatchObject([
          { outcome: "stopped", reason: "authority_lost" },
        ]);
        expect(employers()).toEqual(["", "Westside"]);
        await expect(r.world.outcomes(id)).resolves.toMatchObject([
          { row_number: 2, outcome: "filled_in" },
        ]);
      });

      it("clears no further value once the field is locked, and goes on without it", async () => {
        const id = await twoConfirmed({ phone: "555-0199" });
        await r.start(id);
        await r.writeOneRow();
        r.s.answers.mayEdit = (field) => field !== "employer";
        await r.writeRowByRow();

        expect(employers()).toEqual(["", "Westside"]);
        expect(r.detailsOf("Ben")).toEqual([["phone", "555-0199"]]);
        await expect(r.world.outcomes(id)).resolves.toMatchObject([
          { row_number: 2, outcome: "filled_in" },
          { row_number: 3, outcome: "filled_in" },
        ]);
        const { notWritten } = await r.view(id);
        expect(notWritten).toHaveLength(1);
        expect(notWritten[0]).toMatchObject({ field: "employer" });
      });
    });

    describe("the record of it", () => {
      it("records one use of each right at Confirm and when somebody goes on, and none for the Clear itself", async () => {
        const id = await twoCleared({ job: "Teacher" });
        r.people.know("Ana", { job: "Cook" });
        await r.replacing(id, "job");
        await r.confirming(id, "employer", 2);
        expect(uses()).toEqual([]);

        const operationId = randomUUID();
        const { revision: expectedRevision } = await readImport(r.s, id);

        for (const outcome of ["recorded", "existing"]) {
          await expect(
            pressConfirm(r.s, id, { operationId, expectedRevision }),
          ).resolves.toMatchObject({ outcome });
          expect(uses()).toEqual([REPLACE, CLEAR]);
        }

        await recoverImport(r.world, r.s.planBox);
        await r.writeOneRow();
        r.s.take(CLEAR);
        await r.writeRowByRow();
        r.give(CLEAR);
        await r.goOn(id);

        expect(uses()).toEqual([REPLACE, CLEAR, REPLACE, CLEAR]);
        expect(r.s.permissions.uses[1]).toMatchObject({
          personId: r.world.personOf(r.world.A),
          about: { importId: id, operationId },
        });
      });

      it("names in the history who did what with the Clear, without the number", async () => {
        await r.s.seat("Kim Clears");
        const id = await twoCleared();
        await r.act(id, "employer", "take_back");
        await r.adding(id, "employer");
        await r.confirming(id, "employer", 2);
        await r.s.seat("Lee Confirms");
        await r.start(id);
        await r.writeOneRow();
        r.s.take(CLEAR);
        await r.writeRowByRow();
        await r.s.seat("Max Continues");
        await r.goOn(id);

        const { history, rebuilt } = await r.view(id);
        const told = history.map(({ who, did }) => `${who}: ${did}`);

        expect(told).toEqual(
          expect.arrayContaining([
            "Kim Clears: Added a Clear",
            "Kim Clears: Took a Clear back",
            "Kim Clears: Confirmed a Clear",
            "Lee Confirms: Confirmed the import with Clear",
            "Max Continues: Continued the import with Clear",
          ]),
        );
        expect(told.join(" ")).not.toMatch(/\d/u);
        expect(rebuilt).toBe(
          "Asym built this review again because the columns changed.",
        );
      });

      it("says when an import both replaces and clears", async () => {
        const id = await twoConfirmed({ job: "Teacher" });
        await r.replacing(id, "job");
        await r.confirming(id, "employer", 2);
        await r.start(id);

        const { history } = await r.view(id);
        expect(history.map(({ did }) => did)).toContain(
          "Confirmed the import with Replace and Clear",
        );
      });
    });

    describe("what is cleared", () => {
      it("keeps a value that was changed in Asym since the check, and one that is gone", async () => {
        r.people.know("Cem", { employer: "Eastside" });
        const id = await planTwo({ phone: "555-0199" });

        const { id: third } = await r.plan(
          ["Ana", "Ben", "Cem"].map((name) => ({
            first_name: name,
            employer: "",
          })),
        );

        await r.adding(third, "employer");
        await r.confirming(third, "employer", 3);
        r.s.crm.edit(idOf("Ana"), "employer", "Newer place");
        r.s.crm.edit(idOf("Ben"), "employer", "");
        r.s.crm.edit(idOf("Cem"), "job", "Cook");
        await r.run(third);

        expect(
          ["Ana", "Ben", "Cem"].map((name) => r.valueOf(name, "employer")),
        ).toEqual(["Newer place", "", ""]);
        await expect(r.world.outcomes(third)).resolves.toMatchObject([
          { row_number: 2, outcome: "kept" },
          { row_number: 3, outcome: "kept" },
          { row_number: 4, outcome: "filled_in" },
        ]);
        await expect(readImport(r.s, id)).resolves.toMatchObject({
          confirmed: false,
        });
      });

      it("fills in and clears in one row, with one outcome", async () => {
        const id = await twoConfirmed({ job: "Teacher", phone: "555-0199" });
        await expect(r.groupsOf(id)).resolves.toEqual({ fill_in: 2 });
        await r.run(id);

        expect(employers()).toEqual(["", ""]);
        expect(["Ana", "Ben"].map((name) => r.valueOf(name, "job"))).toEqual([
          "Teacher",
          "Teacher",
        ]);
        expect(r.s.crm.asked.map(({ port }) => port)).toEqual([
          "fillInPerson",
          "clearPersonField",
          "fillInPerson",
          "clearPersonField",
        ]);
        await expect(r.world.outcomes(id)).resolves.toMatchObject([
          { row_number: 2, outcome: "filled_in" },
          { row_number: 3, outcome: "filled_in" },
        ]);
      });

      it("sends the checked version and the confirmation, says that an import wrote it, and sends no message", async () => {
        const id = await twoCleared();
        const operationId = randomUUID();
        await r.act(id, "employer", "confirm", { values: 2, operationId });
        await r.run(id);

        const [first, second] = r.clearedAsked();
        expect(first).toMatchObject({
          personId: idOf("Ana"),
          field: "employer",
          revision: "r1",
          identity: expect.stringMatching(
            /\/plan\/\d+\/row\/2\/clear\/employer$/u,
          ) as unknown,
          origin: { kind: "import", importId: id, row: 2 },
          confirmation: { operationId, values: 2 },
        });
        expect(second?.personId).toBe(idOf("Ben"));
        expect(r.s.crm.outbox).toEqual([]);
      });

      it("finds a lost answer again, and clears nothing twice", async () => {
        const id = await twoConfirmed();
        await r.start(id);
        await expect(
          r.work(failingOnce(r.world.work, "record_import_outcomes", "before")),
        ).rejects.toThrow("unexpected_failure");
        await expect(r.world.outcomes(id)).resolves.toEqual([]);
        r.s.crm.edit(idOf("Ana"), "employer", "Typed since");

        await recoverImport(r.world, r.s.planBox);
        await r.work();

        expect(employers()).toEqual(["Typed since", ""]);
        await expect(r.world.outcomes(id)).resolves.toMatchObject([
          { row_number: 2, outcome: "filled_in" },
          { row_number: 3, outcome: "filled_in" },
        ]);
      });

      const once = { requested: 1, fieldKeys: ["employer"] };

      it.each([
        ["cleared", { ...once, did: ["cleared"] }, "filled_in"],
        ["kept", { ...once, did: ["kept"] }, "kept"],
        [
          "cleared, without its field",
          { requested: 1, did: ["cleared"] },
          "filled_in",
        ],
        ["replaced", { ...once, did: ["replaced"] }, undefined],
        ["added", { ...once, did: ["added"] }, undefined],
        [
          "cleared twice",
          {
            requested: 2,
            fieldKeys: ["employer", "employer"],
            did: ["cleared", "cleared"],
          },
          undefined,
        ],
        [
          "cleared for another field",
          { requested: 1, fieldKeys: ["job"], did: ["cleared"] },
          undefined,
        ],
      ] as const)(
        "after the field became locked, takes from the receipt %s only what fits",
        async (_, receipt, outcome) => {
          r.people.know("Ana", { employer: "Southside" });

          const { id } = await r.plan([
            { first_name: "Ana", employer: "Northside" },
          ]);

          await r.adding(id, "employer");
          await r.confirming(id, "employer", 1);
          await r.start(id);
          await expect(
            r.work(
              failingOnce(r.world.work, "record_import_outcomes", "before"),
            ),
          ).rejects.toThrow("unexpected_failure");

          const lost = r.clearedAsked()[0]?.identity;
          const personId = idOf("Ana");
          r.s.answers.mayEdit = (field) => field !== "employer";
          r.s.answers.wrote = (identity) =>
            identity === lost
              ? {
                  outcome: "written",
                  personId,
                  ...receipt,
                  effects: receipt.did.flatMap((did) =>
                    did === "kept" ? [] : [fieldCleared(personId, "employer")],
                  ),
                }
              : undefined;
          await recoverImport(r.world, r.s.planBox);
          const again = r.work();
          await (outcome === undefined
            ? expect(again).rejects.toThrow()
            : again);

          await expect(r.world.outcomes(id)).resolves.toMatchObject(
            outcome === undefined ? [] : [{ row_number: 2, outcome }],
          );
          expect(r.clearedAsked()).toHaveLength(1);
        },
      );

      it("counts no fill-in receipt that says it cleared something", async () => {
        const id = await twoConfirmed({ job: "Teacher" });
        await r.start(id);
        await expect(
          r.work(failingOnce(r.world.work, "record_import_outcomes", "before")),
        ).rejects.toThrow("unexpected_failure");

        const filled = r.s.crm.asked.find(
          ({ port }) => port === "fillInPerson",
        );

        r.s.answers.mayEdit = (field) => field !== "job";
        r.s.answers.wrote = (identity) =>
          identity === filled?.request.identity
            ? {
                outcome: "written",
                personId: idOf("Ana"),
                requested: 1,
                fieldKeys: ["job"],
                did: ["cleared"],
                effects: [fieldCleared(idOf("Ana"), "job")],
              }
            : undefined;
        await recoverImport(r.world, r.s.planBox);
        await expect(r.work()).rejects.toThrow();
        await expect(r.world.outcomes(id)).resolves.toEqual([]);
      });

      it.each([
        ["Fill empty only", []],
        ["Replace", ["employer", "job"]],
      ] as const)(
        "never clears a value for a blank cell on %s",
        async (_, replaced) => {
          r.people.know("Ana", { employer: "Southside", job: "Cook" });

          const { id } = await r.plan([
            { first_name: "Ana", employer: "", job: "  ", phone: "555-0199" },
          ]);

          await r.replacing(id, ...replaced);
          await r.run(id);

          expect(r.valueOf("Ana", "employer")).toBe("Southside");
          expect(r.valueOf("Ana", "job")).toBe("Cook");
          expect(r.clearedAsked()).toEqual([]);
        },
      );

      it("never clears a value of somebody whose row is held", async () => {
        const id = await planTwo();
        r.s.answers.deceased = (recordId) => recordId === idOf("Ben");
        await r.adding(id, "employer");
        await expect(r.clearOf(id, "employer")).resolves.toMatchObject({
          values: 1,
        });
        await r.confirming(id, "employer", 1);
        await r.run(id);

        expect(employers()).toEqual(["", "Westside"]);
        expect(r.clearedAsked()).toHaveLength(1);
      });

      it("answers the same for an unknown import and for one of another organization", async () => {
        const id = await planTwo();
        await turnOn(r.world, r.world.B);

        for (const answer of [
          await r.pressClear(id, "employer", "add", { importId: randomUUID() }),
          await r.pressClear(id, "employer", "add", {}, r.s.caller(r.world.B)),
        ]) {
          expect(answer).toEqual({
            outcome: "refused",
            code: "import_not_found",
          });
        }

        await expect(r.kept(id)).resolves.toEqual([]);
      });
    });
  });
}

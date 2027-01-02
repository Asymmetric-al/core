import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  IMPORT_WORDS,
  WAITING_WORDS,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import {
  checkRows,
  confirmHeader,
  pressConfirm,
  readImport,
  saved,
  target,
  upload,
} from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import { failingOnce, recoverImport } from "../issue-2557/job-scenarios";
import {
  nameSheetRow,
  readSheet,
  rowsOf,
  uploadWorkbook,
} from "../issue-2564/harness";
import { FIELDS, idOf, SINGLE_FIELDS } from "../issue-2568/known-people";
import { filledOrReplaced } from "../issue-2586/receipts";
import {
  columnsOf,
  fileOf,
  REPLACE,
  replaceStage,
  WITHOUT_REPLACE,
} from "./replace-stage";
import type { ReplaceStage, Row } from "./replace-stage";

const NEXT_CHECK = "The next check shows how many existing values will change.";

const UNCHECKED = "We couldn't check if you may choose Replace.";

const NOT_HELD = "You don't have permission to replace existing values.";

const CHOOSE_OR_ASK =
  "Choose Fill empty only or Ignore for these columns, or ask a person who may replace values to start this import.";

const ASK = "Ask a person who may replace values to start this import.";

const ASK_TO_GO_ON =
  "Ask a person who may replace values to go on with this import.";

const SET_TO_REPLACE = "This column is set to Replace.";

const ALL_MODES = ["fill_empty", "replace", "ignore"];

const LOWER_MODES = ["fill_empty", "ignore"];

const valuesChange = (count: number) =>
  count === 1
    ? "1 existing value will change"
    : `${count} existing values will change`;

export function describeReplace(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let r: ReplaceStage;

    const open = async (options: Parameters<typeof replaceStage>[1] = {}) => {
      r = await replaceStage(await makeWorld(), options);
    };

    beforeEach(async () => {
      await open();
    });

    const unreadable = () => {
      const { access } = r.s.ports;

      if (access === undefined) {
        throw new Error("No decision point");
      }

      const readAccess = access.readAccess.bind(access);
      const reads = vi.spyOn(access, "readAccess");

      return {
        reads,
        failAt: (failing: number, person?: string) => {
          let call = 0;
          reads.mockImplementation(async (subject) => {
            const isCounted =
              person === undefined || subject.personId === person;

            call += isCounted ? 1 : 0;

            if (isCounted && call === failing) {
              throw new Error("The permission service is unavailable.");
            }

            return await readAccess(subject);
          });
        },
      };
    };

    const northside: readonly Row[] = [
      { first_name: "Ana", employer: "Northside" },
    ];

    const twoReplaced = async (more: Row = {}) => {
      r.people.know("Ana", { employer: "Southside" });
      r.people.know("Ben", { employer: "Westside" });

      const { id } = await r.plan([
        { first_name: "Ana", employer: "Northside", ...more },
        { first_name: "Ben", employer: "Northside", ...more },
      ]);

      await r.replacing(id, "employer");

      return id;
    };

    const employers = () =>
      ["Ana", "Ben"].map((name) => r.valueOf(name, "employer"));

    const requestsOf = async (importId: string) => {
      const requests = await r.world.work.requests();

      return requests.filter(
        ({ subject_type: type, subject_id: subject }) =>
          type === "import" && subject === importId,
      );
    };

    describe("the choice", () => {
      it("starts every column on Fill empty only, also for a person who may replace", async () => {
        r.people.know("Ana", { employer: "Southside" });

        const { id } = await r.plan([
          { first_name: "Ana", employer: "Northside", job: "Cook" },
        ]);

        const { columnModes, confirmWarns } = await r.view(id);

        expect(
          columnModes.map(({ label, mode, changes }) => [label, mode, changes]),
        ).toEqual([
          ["First name", "fill_empty", null],
          ["Employer", "fill_empty", null],
          ["Job title", "fill_empty", null],
        ]);
        expect(confirmWarns).toBe(false);

        await r.run(id);

        expect(r.valueOf("Ana", "employer")).toBe("Southside");
        expect(r.valueOf("Ana", "job")).toBe("Cook");
      });

      it.each([
        ["holds it", [...WITHOUT_REPLACE, REPLACE], ALL_MODES],
        [
          "may only clear values",
          [...WITHOUT_REPLACE, "imports.clear_values"],
          LOWER_MODES,
        ],
        ["holds neither", WITHOUT_REPLACE, LOWER_MODES],
      ] as const)(
        "offers what a person may choose who %s",
        async (_, held, modes) => {
          await open({ held });
          const { id } = await r.plan(northside);

          await expect(r.shown(id, "employer")).resolves.toMatchObject({
            mode: "fill_empty",
            modes,
            mayChoose: true,
            note: null,
          });
        },
      );

      it("offers Replace until the moment the right ends", async () => {
        const { id } = await r.plan(northside);
        const { ports, moveClockTo } = r.s.permissions;
        const end = new Date(ports.now().getTime() + 60_000);
        r.s.limit(REPLACE, end);

        await expect(r.shown(id, "employer")).resolves.toMatchObject({
          modes: ALL_MODES,
        });

        moveClockTo(end);
        await expect(r.shown(id, "employer")).resolves.toMatchObject({
          modes: LOWER_MODES,
          note: null,
        });
      });

      it("lets a required field be replaced, but not ignored", async () => {
        const { id } = await r.plan(northside);

        await expect(r.shown(id, "first_name")).resolves.toMatchObject({
          modes: ["fill_empty", "replace"],
          mayChoose: true,
        });
        await r.choose(id, "first_name");
        await expect(r.shown(id, "first_name")).resolves.toMatchObject({
          mode: "replace",
        });
      });

      it("offers no Replace while the right can't be read, and says so", async () => {
        const { id } = await r.plan(northside);
        const { reads, failAt } = unreadable();
        await r.view(id);
        const asked = reads.mock.calls.length;
        const unchecked: unknown[] = [];

        for (let failing = 1; failing <= asked; failing += 1) {
          failAt(failing);
          const found = await r.s.queries.readImport(r.s.caller(), id);

          const shown =
            found.outcome === "refused"
              ? undefined
              : found.columnModes.find(({ label }) => label === "Employer");

          if (shown?.note === UNCHECKED) {
            unchecked.push(shown.modes);
          }
        }

        expect(unchecked).toEqual([LOWER_MODES]);
      });

      it.each([
        [
          "the person doesn't hold the right",
          () => {
            r.s.take(REPLACE);
          },
          "replace_not_held",
        ],
        [
          "the right can't be read",
          () => {
            r.s.permissions.setState("unavailable");
          },
          "temporarily_unavailable",
        ],
      ] as const)(
        "refuses the choice while %s, and changes nothing",
        async (_, then, code) => {
          const { id } = await r.plan(northside);
          const before = await readImport(r.s, id);
          then();

          await expect(
            r.press(id, "employer", "replace"),
          ).resolves.toMatchObject({ outcome: "refused", code });
          await expect(readImport(r.s, id)).resolves.toEqual(before);
        },
      );

      it("lets a person without Replace check and confirm with Fill empty only and Ignore", async () => {
        await open({ held: WITHOUT_REPLACE });
        r.people.know("Ana", { employer: "Southside" });

        const { id } = await r.plan([
          {
            first_name: "Ana",
            employer: "Northside",
            phone: "555-0199",
            job: "Cook",
          },
        ]);

        await r.choose(id, "job", "ignore");
        await r.checkAgain(id);

        await expect(r.view(id)).resolves.toMatchObject({
          confirm: "Update 1 person",
          confirmWarns: false,
          cannotConfirm: undefined,
        });

        await r.run(id);

        expect(r.valueOf("Ana", "employer")).toBe("Southside");
        expect(r.valueOf("Ana", "job")).toBeUndefined();
        expect(r.detailsOf("Ana")).toEqual([["phone", "555-0199"]]);
        expect(r.s.permissions.uses).toEqual([]);
      });

      it.each([
        ["email", { email: "ana@example.org" }],
        ["phone", { phone: "555-0199" }],
        ["street", { street: "Main Street 1" }],
        ["postcode", { postcode: "12345" }],
        ["tag", { tag: "Choir" }],
        ["list", { list: "News" }],
        ["no_mail", { no_mail: "yes" }],
        ["donor", { donor: "D-1" }],
        ["household", { household: "H-1" }],
        ["opted_in", { opted_in: "2021-04-01" }],
      ] as const)(
        "never offers or accepts Replace for %s",
        async (key, cells) => {
          await open({ bound: true });
          r.s.answers.find = () => ({ found: "nobody" });

          const { id } = await r.plan([{ first_name: "Ana", ...cells }], {
            addressService: false,
            ...(key === "donor" && { source: { name: "Sitestacker" } }),
          });

          const before = await readImport(r.s, id);
          const shown = await r.shown(id, key);

          expect(shown?.mode).toBe("fill_empty");
          expect(shown?.modes).not.toContain("replace");
          await expect(r.press(id, key, "replace")).resolves.toMatchObject({
            outcome: "refused",
            code: "column_cannot_replace",
          });
          await expect(readImport(r.s, id)).resolves.toEqual(before);
        },
      );
    });

    describe("the number", () => {
      it.each([
        ["text", "job", ["Cook", "Teacher", "Baker"]],
        ["option", "region", ["north", "south", "east"]],
        ["date", "joined", ["2020-01-01", "2021-04-01", "2022-05-05"]],
        ["yes_no", "newsletter", ["yes", "no", "n"]],
      ] as const)(
        "counts each existing value of kind %s once and changes exactly that many",
        async (kind, key, [old, next, other]) => {
          for (const name of ["Ana", "Ben", "Cem", "Eve", "Hal", "Holder"]) {
            r.people.know(name, { [key]: old });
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
                street: "Main Street 1",
                tag: "Choir",
                [key]: next,
              },
              { first_name: "Ana", [key]: other },
              { first_name: "Eve", [key]: next },
              { first_name: "Ben", [key]: old },
              { first_name: "Cem", [key]: "" },
              { first_name: "Dee", [key]: next },
              { first_name: "New", [key]: next },
              { first_name: "Hal", [key]: next },
              { first_name: "Lou", email: "office@example.org", [key]: next },
            ],
            { addressService: false },
          );

          if (kind === "option") {
            await r.settleValues(id, key, {
              north: old,
              south: next,
              east: other,
            });
          }

          await r.decide(id, 10, "leave_out");
          await r.replacing(id, key);

          await expect(r.groupsOf(id)).resolves.toEqual({
            fill_in: 4,
            held: 1,
            left_out: 1,
            new: 1,
            no_change: 2,
          });
          await expect(r.shown(id, key)).resolves.toMatchObject({
            mode: "replace",
            changes: valuesChange(2),
          });
          await expect(r.view(id)).resolves.toMatchObject({
            confirm: `Add 1 person and update 3: ${valuesChange(2)}`,
            confirmWarns: true,
          });

          await r.run(id);

          expect(
            ["Ana", "Eve", "Ben", "Cem", "Dee", "Hal", "Holder"].map((name) =>
              r.valueOf(name, key),
            ),
          ).toEqual([next, next, old, old, next, old, old]);
          expect(r.detailsOf("Ana")).toEqual([
            ["phone", "555-0101"],
            ["tag", "Choir"],
            ["address", "Main Street 1"],
          ]);
        },
      );

      it("counts again when an undecided row is decided", async () => {
        r.people.know("Holder", { employer: "Southside" });
        r.s.crm.emails.set("office@example.org", idOf("Holder"));

        const { id } = await r.plan([
          {
            first_name: "Asks",
            employer: "Northside",
            email: "office@example.org",
          },
        ]);

        await r.replacing(id, "employer");

        const now = async () => {
          const { confirm, columnModes } = await r.view(id);

          return [
            columnModes.find(({ label }) => label === "Employer")?.changes,
            confirm,
          ];
        };

        await expect(now()).resolves.toEqual([valuesChange(0), undefined]);

        const matched = await r.decide(id, 2, "use_match");
        await expect(now()).resolves.toEqual([
          valuesChange(1),
          `Update 1 person: ${valuesChange(1)}`,
        ]);

        const added = await r.decide(id, 2, "add_as_new", matched);
        await expect(now()).resolves.toEqual([
          valuesChange(0),
          `Add 1 person: ${valuesChange(0)}`,
        ]);

        await r.decide(id, 2, "leave_out", added);
        await expect(now()).resolves.toEqual([valuesChange(0), undefined]);
      });

      const marked = (field: string) =>
        ({ field, kept: false, replaces: true, result: "Teacher" }) as const;

      it.each([
        ["of a field that nobody asked to replace", "Ana", [marked("job")]],
        [
          "of a field that it names twice",
          "Ana",
          [marked("employer"), marked("employer")],
        ],
        ["for a blank cell", "Ben", [marked("employer")]],
        ["for a new person", "New", [marked("employer")]],
      ] as const)(
        "stages nothing when the owner marks a replacement %s",
        async (_, name, changes) => {
          r.people.know("Ana", { employer: "Southside", job: "Cook" });
          r.people.know("Ben", { employer: "Westside" });

          const { id } = await r.plan([
            { first_name: "Ana", employer: "Northside", job: "Teacher" },
            { first_name: "Ben", employer: "", job: "Teacher" },
            { first_name: "New", employer: "Northside" },
          ]);

          await r.choose(id, "employer");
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

      it("says in the row that the value replaces the one in Asym", async () => {
        const id = await twoReplaced({ phone: "555-0199" });
        const [row] = await r.rowsIn(id, "fill_in");

        expect(row?.changes).toEqual([
          {
            label: "Employer",
            now: "Southside",
            inYourFile: "Northside",
            result: "Northside",
            note: "Replaces what is in Asym now.",
          },
          {
            label: "Phone",
            now: undefined,
            inYourFile: "555-0199",
            result: "555-0199",
            note: undefined,
          },
        ]);
      });

      it("changes nothing for a blank cell", async () => {
        r.people.know("Ana", { employer: "Southside", job: "Cook" });

        const { id } = await r.plan([
          { first_name: "Ana", employer: "", phone: "555-0199", job: "  " },
        ]);

        await r.replacing(id, "employer", "job");
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Update 1 person: ${valuesChange(0)}`,
        });
        await r.run(id);

        expect(r.valueOf("Ana", "employer")).toBe("Southside");
        expect(r.valueOf("Ana", "job")).toBe("Cook");
        expect(r.detailsOf("Ana")).toEqual([["phone", "555-0199"]]);
      });

      it("changes nothing for a value left out on Values", async () => {
        r.people.know("Ana", { region: "north" });
        r.people.know("Ben", { region: "north" });

        const { id } = await r.plan([
          { first_name: "Ana", phone: "555-0199", region: "Somewhere" },
          { first_name: "Ben", phone: "555-0198", region: "Down south" },
        ]);

        await r.settleValues(id, "region", {
          Somewhere: null,
          "Down south": "south",
        });
        await r.replacing(id, "region");
        await expect(r.shown(id, "region")).resolves.toMatchObject({
          changes: valuesChange(1),
        });
        await r.run(id);

        expect(r.valueOf("Ana", "region")).toBe("north");
        expect(r.valueOf("Ben", "region")).toBe("south");
        expect(r.detailsOf("Ana")).toEqual([["phone", "555-0199"]]);
      });

      it("names the total of two columns on a Confirm that warns, also at 0", async () => {
        r.people.know("Ana", { employer: "Southside", job: "Cook" });
        r.people.know("Ben", { employer: "Westside", job: "Teacher" });

        const { id } = await r.plan([
          { first_name: "Ana", employer: "Northside", job: "Teacher" },
          { first_name: "Ben", employer: "Northside", job: "Teacher" },
        ]);

        await expect(r.view(id)).resolves.toMatchObject({
          confirm: undefined,
          confirmWarns: false,
        });

        await r.replacing(id, "employer", "job");
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Update 2 people: ${valuesChange(3)}`,
          confirmWarns: true,
        });

        await r.choose(id, "employer", "fill_empty");
        await r.choose(id, "job", "ignore");
        await r.checkAgain(id);
        await expect(r.view(id)).resolves.toMatchObject({
          confirmWarns: false,
        });

        const { id: same } = await r.plan([
          { first_name: "Ana", employer: "Southside", phone: "555-0199" },
        ]);

        await expect(r.view(same)).resolves.toMatchObject({
          confirm: "Update 1 person",
          confirmWarns: false,
        });
        await r.replacing(same, "employer");
        await expect(r.view(same)).resolves.toMatchObject({
          confirm: `Update 1 person: ${valuesChange(0)}`,
          confirmWarns: true,
        });
      });

      it("shows no number until the rows are checked again, and keeps the decisions", async () => {
        r.people.know("Ana", { employer: "Southside", job: "Cook" });
        r.s.crm.emails.set("office@example.org", idOf("Holder"));

        const { id } = await r.plan([
          {
            first_name: "Ana",
            employer: "Northside",
            email: "",
            job: "Teacher",
          },
          { first_name: "Asks", email: "office@example.org" },
        ]);

        await r.decide(id, 3, "leave_out");
        await r.choose(id, "employer");

        await expect(r.shown(id, "employer")).resolves.toMatchObject({
          mode: "replace",
          changes: NEXT_CHECK,
        });
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: undefined,
          confirmWarns: false,
          plan: { needsCheck: true },
        });

        await r.checkAgain(id);
        await expect(r.shown(id, "employer")).resolves.toMatchObject({
          changes: valuesChange(1),
        });
        await expect(r.groupsOf(id)).resolves.toEqual({
          kept: 1,
          left_out: 1,
        });

        await r.choose(id, "job");
        await expect(r.shown(id, "employer")).resolves.toMatchObject({
          changes: NEXT_CHECK,
        });
        await expect(r.shown(id, "job")).resolves.toMatchObject({
          changes: NEXT_CHECK,
        });
      });

      it("leaves a field the confirmer can't edit out of the total, and still warns when no other field is left", async () => {
        r.people.know("Ana", { employer: "Southside", job: "Cook" });
        r.people.know("Ben", { employer: "Westside", job: "Cook" });

        const { id } = await r.plan([
          {
            first_name: "Ana",
            employer: "Northside",
            phone: "555-0101",
            job: "Teacher",
          },
          {
            first_name: "Ben",
            employer: "Northside",
            phone: "555-0102",
            job: "Cook",
          },
        ]);

        await r.replacing(id, "employer", "job");
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Update 2 people: ${valuesChange(3)}`,
        });

        r.s.answers.mayEdit = (field) => field !== "employer";
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Update 2 people: ${valuesChange(1)}`,
          confirmWarns: true,
        });
        await expect(r.shown(id, "employer")).resolves.toMatchObject({
          mode: "replace",
          modes: [],
          mayChoose: false,
          changes: null,
        });

        r.s.answers.mayEdit = (field) =>
          field !== "employer" && field !== "job";
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Update 2 people: ${valuesChange(0)}`,
          confirmWarns: true,
        });

        r.s.take(REPLACE);
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: undefined,
          confirmWarns: false,
          cannotConfirm: { happened: NOT_HELD, nextStep: ASK },
        });
        await expect(
          pressConfirm(r.s, id, { notWritten: ["employer", "job"] }),
        ).resolves.toEqual({ outcome: "refused", code: "replace_not_held" });

        r.giveReplace();
        await r.run(id, ["employer", "job"]);

        expect(employers()).toEqual(["Southside", "Westside"]);
        expect(r.valueOf("Ana", "job")).toBe("Cook");
        expect(r.detailsOf("Ana")).toEqual([["phone", "555-0101"]]);
        expect(r.detailsOf("Ben")).toEqual([["phone", "555-0102"]]);
      });

      it("says up to how many when the confirmer can't see some of the people, and names no smaller number after it", async () => {
        const id = await twoReplaced();
        r.people.hide("Ben");

        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Add or update people you can access: up to ${valuesChange(2)}`,
          confirmWarns: true,
        });
        await expect(r.shown(id, "employer")).resolves.toMatchObject({
          changes: valuesChange(2),
        });

        for (const answer of [
          await r.start(id),
          await r.view(id),
          await r.records().read(id),
          await r.records().countWritable(id, ["phone"]),
        ]) {
          expect(JSON.stringify(answer)).not.toMatch(
            /existing values?|"replaces"/u,
          );
        }

        await r.work();
        expect(employers()).toEqual(["Northside", "Westside"]);
      });
    });

    describe("what a new check changed", () => {
      const changedIn = (label: string, before: number, now: number) => ({
        label: `Existing values that will change in ${label}`,
        before,
        now,
      });

      const three = async () => {
        r.people.know("Ana", { employer: "Southside", job: "Cook" });
        r.people.know("Ben");
        r.people.know("Cleo");

        const { id } = await r.plan(
          ["Ana", "Ben", "Cleo"].map((name, index) => ({
            first_name: name,
            employer: "Northside",
            job: "Baker",
            phone: `555-010${index}`,
          })),
        );

        return id;
      };

      const employTwo = () => {
        r.people.know("Ben", { employer: "Eastside" });
        r.people.know("Cleo", { employer: "Eastside" });
      };

      it("says for a replaced column how many values will change now, although no group changed", async () => {
        const id = await three();
        await r.replacing(id, "employer", "job");
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Update 3 people: ${valuesChange(2)}`,
          valuesChanged: undefined,
        });

        employTwo();
        await r.world.agePlan(id, 25);
        await expect(pressConfirm(r.s, id)).resolves.toMatchObject({
          outcome: "recorded",
          started: false,
        });
        await r.checkAgain(id);

        const { columnModes, ...seen } = await r.view(id);
        expect(seen).toMatchObject({
          confirm: `Update 3 people: ${valuesChange(4)}`,
          whatChanged: undefined,
        });
        expect(seen.valuesChanged).toEqual([
          {
            column: columnModes.find(({ label }) => label === "Employer")
              ?.column,
            ...changedIn("Employer", 1, 3),
          },
        ]);

        r.s.answers.mayEdit = (field) => field !== "employer";
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Update 3 people: ${valuesChange(1)}`,
          valuesChanged: undefined,
        });
        r.s.answers.mayEdit = () => true;

        await r.choose(id, "job", "fill_empty");
        await expect(r.view(id)).resolves.toMatchObject({
          valuesChanged: undefined,
        });
        await r.checkAgain(id);
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Update 3 people: ${valuesChange(3)}`,
          valuesChanged: undefined,
        });

        await r.start(id);
        await expect(r.view(id)).resolves.toMatchObject({
          valuesChanged: undefined,
        });
      });

      it("names no number for Fill empty only, and none for a column that starts to replace", async () => {
        const id = await three();
        employTwo();
        await r.checkAgain(id);
        await expect(r.view(id)).resolves.toMatchObject({
          whatChanged: [
            { group: "fill_in", before: 2, now: 0 },
            { group: "kept", before: 1, now: 3 },
          ],
          valuesChanged: undefined,
        });

        await r.replacing(id, "employer");
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: `Update 3 people: ${valuesChange(3)}`,
          valuesChanged: undefined,
        });
      });

      it("compares with the last check also when the columns were saved in between", async () => {
        const id = await three();
        await r.replacing(id, "employer");
        employTwo();

        saved(
          await r.s.commands.confirmColumns(r.s.caller(), {
            ...target(await readImport(r.s, id)),
            columns: columnsOf(
              [{ first_name: "", employer: "", job: "", phone: "" }],
              { job: "tag" },
            ),
          }),
        );
        await r.checkAgain(id);

        const { valuesChanged } = await r.view(id);
        expect(valuesChanged).toMatchObject([changedIn("Employer", 1, 3)]);
      });
    });

    describe("the right to replace", () => {
      it("refuses Confirm after the right ended: it writes nothing and asks for nothing", async () => {
        const id = await twoReplaced();
        r.s.take(REPLACE);
        const before = await r.world.recorded();

        await expect(r.view(id)).resolves.toMatchObject({
          confirm: undefined,
          confirmWarns: false,
          confirmUnchecked: false,
          cannotConfirm: { happened: NOT_HELD, nextStep: CHOOSE_OR_ASK },
        });
        await expect(pressConfirm(r.s, id)).resolves.toEqual({
          outcome: "refused",
          code: "replace_not_held",
        });
        await expect(r.world.recorded()).resolves.toEqual(before);
        await expect(requestsOf(id)).resolves.toEqual([]);
        expect(r.s.permissions.uses).toEqual([]);

        r.s.take("imports.prepare");
        await expect(r.view(id)).resolves.toMatchObject({
          cannotConfirm: { happened: NOT_HELD, nextStep: ASK },
        });
      });

      it("starts nothing while a right can't be read, whichever it is", async () => {
        const id = await twoReplaced();
        const { failAt } = unreadable();
        const before = await r.world.recorded();
        const refused: unknown[] = [];

        for (let failing = 1; failing < 20; failing += 1) {
          failAt(failing);
          const answer = await pressConfirm(r.s, id);

          if (answer.outcome !== "refused") {
            break;
          }

          refused.push(answer.code);
          await expect(r.world.recorded()).resolves.toEqual(before);
        }

        expect(refused.length).toBeGreaterThanOrEqual(2);
        expect(new Set(refused)).toEqual(new Set(["temporarily_unavailable"]));
        await expect(requestsOf(id)).resolves.toHaveLength(1);
      });

      it("says when the access that ends first ends", async () => {
        const id = await twoReplaced();
        const { ports } = r.s.permissions;
        r.s.limit(REPLACE, new Date(ports.now().getTime() + 3_600_000));

        await expect(r.view(id)).resolves.toMatchObject({
          accessEnds: expect.stringMatching(
            /^Your access to replace existing values ends on /u,
          ) as unknown,
        });

        r.s.limit("imports.run", new Date(ports.now().getTime() + 1_800_000));
        await expect(r.view(id)).resolves.toMatchObject({
          accessEnds: expect.stringMatching(
            /^Your access to start imports ends on /u,
          ) as unknown,
        });
      });

      it("records one use of the right for each start, with the import and the request", async () => {
        const id = await twoReplaced();
        const operationId = randomUUID();
        const { revision } = await readImport(r.s, id);
        const { permissions } = r.s;

        const use = (about: string) => ({
          tenantId: r.world.A,
          personId: r.world.personOf(r.world.A),
          key: REPLACE,
          usedAt: permissions.ports.now(),
          about: { importId: id, operationId: about },
        });

        for (const outcome of ["recorded", "existing"]) {
          await expect(
            pressConfirm(r.s, id, { operationId, expectedRevision: revision }),
          ).resolves.toMatchObject({ outcome });
          expect(permissions.uses).toEqual([use(operationId)]);
        }

        await recoverImport(r.world, r.s.planBox);
        await r.writeOneRow();
        r.s.take(REPLACE);
        await r.writeRowByRow();
        r.giveReplace();

        const again = target(await readImport(r.s, id));
        await expect(
          r.s.commands.resume(r.s.caller(), again),
        ).resolves.toMatchObject({ outcome: "recorded" });
        expect(permissions.uses).toEqual([
          use(operationId),
          use(again.operationId),
        ]);
      });

      it("records one use when the same start is sent twice at the same time", async () => {
        const id = await twoReplaced();
        const { permissions, commands } = r.s;

        const sentTwice = async (
          send: () => Promise<{ readonly outcome: string }>,
        ) => {
          const answers = await Promise.all([send(), send()]);

          return answers.map(({ outcome }) => outcome).toSorted();
        };

        const { revision: expectedRevision } = await readImport(r.s, id);
        const confirming = { operationId: randomUUID(), expectedRevision };

        await expect(
          sentTwice(async () => await pressConfirm(r.s, id, confirming)),
        ).resolves.toEqual(["existing", "recorded"]);
        expect(permissions.uses).toHaveLength(1);

        await recoverImport(r.world, r.s.planBox);
        await r.writeOneRow();
        r.s.take(REPLACE);
        await r.writeRowByRow();
        r.giveReplace();

        const again = target(await readImport(r.s, id));

        await expect(
          sentTwice(async () => await commands.resume(r.s.caller(), again)),
        ).resolves.toEqual(["existing", "recorded"]);
        expect(permissions.uses.map(({ about }) => about)).toEqual([
          { importId: id, operationId: confirming.operationId },
          { importId: id, operationId: again.operationId },
        ]);
      });

      it("writes nothing when the use can't be recorded", async () => {
        const id = await twoReplaced();
        const before = await r.world.recorded();
        r.s.permissions.breakAudit();

        await expect(pressConfirm(r.s, id)).resolves.toEqual({
          outcome: "refused",
          code: "temporarily_unavailable",
        });
        await expect(r.world.recorded()).resolves.toEqual(before);
        await expect(requestsOf(id)).resolves.toEqual([]);
      });

      it("says in the history who confirmed with Replace, and who continued it", async () => {
        await r.s.seat("Kim Confirms");
        const id = await twoReplaced();
        await r.start(id);
        await r.writeOneRow();
        r.s.take(REPLACE);
        await r.writeRowByRow();
        await r.s.seat("Lee Continues");
        await r.goOn(id);
        await r.writeRowByRow();

        const { history } = await r.view(id);
        const told = history.map(({ who, did }) => `${who}: ${did}`);

        expect(told).toContain(
          "Kim Confirms: Confirmed the import with Replace",
        );
        expect(told).toContain(
          "Lee Continues: Continued the import with Replace",
        );
        expect(told.join(" ")).not.toMatch(/existing value/u);

        const { id: plain } = await r.plan([
          { first_name: "Ana", phone: "555-0199" },
        ]);

        await r.start(plain);
        const { history: other } = await r.view(plain);
        expect(other.map(({ did }) => did)).toContain("Confirmed the import");
      });

      it("stops between two parts when the right ends, and goes on only for a person who holds it", async () => {
        const id = await twoReplaced();
        await r.start(id);
        await r.writeOneRow();
        r.s.take(REPLACE);
        await r.writeRowByRow();

        expect(employers()).toEqual(["Northside", "Westside"]);
        await expect(readImport(r.s, id)).resolves.toMatchObject({
          status: "needs_attention",
        });

        r.s.take("imports.prepare");
        const stopped = await r.view(id);
        expect(stopped.resume).toBeUndefined();
        expect(stopped.notice).toMatch(
          /^This import stopped because [^()]+ no longer had permission \([^()]+\)\./u,
        );
        expect(stopped.notice).toMatch(new RegExp(`${ASK_TO_GO_ON}$`, "u"));

        const requests = await requestsOf(id);
        await expect(
          r.s.commands.resume(r.s.caller(), target(await readImport(r.s, id))),
        ).resolves.toEqual({ outcome: "refused", code: "replace_not_held" });
        await expect(requestsOf(id)).resolves.toEqual(requests);

        await r.s.handToColleague();
        const taken = await r.view(id);
        expect(taken).toMatchObject({ resume: { remaining: 1 } });
        expect(taken.notice).not.toContain(ASK_TO_GO_ON);

        await r.goOn(id);
        await r.writeRowByRow();
        expect(employers()).toEqual(["Northside", "Northside"]);
        await expect(readImport(r.s, id)).resolves.toMatchObject({
          status: "done",
        });
      });

      it.each([
        ["holds several values", "Employer", { cardinality: "multiple" }],
        ["became a date", "Employer", { kind: "date" }],
        ["is gone", "one of its fields", undefined],
      ] as const)(
        "doesn't go on when a replaced field %s, and says why",
        async (_, named, changed) => {
          const id = await twoReplaced();
          await r.start(id);
          await r.writeOneRow();
          r.s.take(REPLACE);
          await r.writeRowByRow();
          r.giveReplace();

          await expect(r.view(id)).resolves.toMatchObject({
            resume: { remaining: 1 },
          });

          const catalog = [...FIELDS, ...SINGLE_FIELDS];

          r.s.offer(
            catalog.flatMap((field) => {
              if (field.key !== "employer") {
                return [field];
              }

              return changed === undefined ? [] : [{ ...field, ...changed }];
            }),
          );

          const happened = `You can't go on with this import, because we can no longer replace values in ${named}.`;

          const nextStep = "Start a new import with the rows that are left.";

          const { resume, notice } = await r.view(id);
          expect(resume).toBeUndefined();
          expect(notice).toMatch(new RegExp(`${happened} ${nextStep}$`, "u"));

          const requests = await requestsOf(id);
          const request = target(await readImport(r.s, id));
          await expect(
            r.s.commands.resume(r.s.caller(), request),
          ).resolves.toMatchObject({
            outcome: "refused",
            code: "access_refused",
            advice: { happened, nextStep },
          });
          await expect(requestsOf(id)).resolves.toEqual(requests);

          r.s.offer(catalog);
          await r.goOn(id);
          await r.writeRowByRow();
          expect(employers()).toEqual(["Northside", "Northside"]);
        },
      );

      it.each([
        ["Replace", ["employer"], [false, true]],
        ["Fill empty only", [], [true, false]],
      ] as const)(
        "asks nobody to go on with an import on %s whose rows are gone",
        async (_, replaced, goesOn) => {
          r.people.know("Ana", { employer: "Southside" });
          r.people.know("Ben", { employer: "Westside" });

          const { id } = await r.plan([
            { first_name: "Ana", employer: "Northside", phone: "555-0101" },
            { first_name: "Ben", employer: "Northside", phone: "555-0102" },
          ]);

          await r.replacing(id, ...replaced);
          await r.start(id);
          await r.writeOneRow();
          r.s.take("imports.run");
          await r.writeRowByRow();
          r.s.permissions.grant(r.world.personOf(r.world.A), "imports.run", {
            tenantId: r.world.A,
          });

          const seen = async () => {
            const { notice, resume } = await r.view(id);

            return [resume !== undefined, notice?.includes(ASK_TO_GO_ON)];
          };

          await expect(seen()).resolves.toEqual([true, false]);
          r.s.take(REPLACE);
          await expect(seen()).resolves.toEqual(goesOn);

          await r.world.loseRows(id);
          await expect(seen()).resolves.toEqual([false, false]);
          r.giveReplace();
          await expect(seen()).resolves.toEqual([false, false]);
          await expect(
            r.s.commands.resume(
              r.s.caller(),
              target(await readImport(r.s, id)),
            ),
          ).resolves.toEqual({
            outcome: "refused",
            code: "rows_no_longer_kept",
          });
        },
      );

      it("writes no further row of the same part once the right ends", async () => {
        const id = await twoReplaced();
        await r.start(id);
        r.s.crm.hooks.after = () => {
          r.s.take(REPLACE);
        };

        await expect(r.work()).resolves.toMatchObject([
          { outcome: "stopped", reason: "authority_lost" },
        ]);

        expect(employers()).toEqual(["Northside", "Westside"]);
        await expect(r.world.outcomes(id)).resolves.toMatchObject([
          { row_number: 2, outcome: "filled_in" },
        ]);
        await expect(readImport(r.s, id)).resolves.toMatchObject({
          status: "needs_attention",
        });
      });

      const waiting = async () => {
        const id = await twoReplaced();
        await r.world.startFirstImporter(r.world.A);
        await expect(pressConfirm(r.s, id)).resolves.toMatchObject({
          outcome: "recorded",
          import: { status: "waiting_to_start" },
        });
        await r.world.endFirstImporter(r.world.A);

        return id;
      };

      it("says why it waits while one of the rights of the person who confirmed can't be read", async () => {
        const id = await waiting();
        const person = r.world.personOf(r.world.A);
        await r.s.handToColleague();
        const { failAt } = unreadable();

        await expect(r.view(id)).resolves.toMatchObject({
          notice: `${WAITING_WORDS.soon} ${IMPORT_WORDS.canLeave}`,
        });

        for (const failing of [1, 2]) {
          failAt(failing, person);
          await expect(r.view(id)).resolves.toMatchObject({
            notice: `${WAITING_WORDS.rightsUnreadable} ${IMPORT_WORDS.canLeave}`,
          });
        }
      });

      it("never starts an import whose right ended while it waited", async () => {
        const id = await waiting();
        r.s.take(REPLACE);
        await recoverImport(r.world, r.s.planBox);
        await r.work();

        expect(employers()).toEqual(["Southside", "Westside"]);
        await expect(readImport(r.s, id)).resolves.toMatchObject({
          status: "stopped",
        });
      });

      it("shows a colleague's Replace to a person without the right, who can take it back but not choose it", async () => {
        await open({ held: WITHOUT_REPLACE });
        r.giveReplace();
        const id = await twoReplaced({ phone: "555-0199" });
        await r.s.handToColleague();

        await expect(r.shown(id, "employer")).resolves.toMatchObject({
          mode: "replace",
          modes: LOWER_MODES,
          mayChoose: true,
          changes: valuesChange(2),
          note: `${SET_TO_REPLACE} You can change that, but you can't choose Replace yourself.`,
        });
        await expect(r.view(id)).resolves.toMatchObject({
          confirm: undefined,
          cannotConfirm: { happened: NOT_HELD, nextStep: CHOOSE_OR_ASK },
        });

        r.s.answers.mayEdit = (field) => field !== "employer";
        await expect(r.shown(id, "employer")).resolves.toMatchObject({
          mode: "replace",
          modes: [],
          mayChoose: false,
          changes: null,
          note: SET_TO_REPLACE,
        });
        await expect(r.press(id, "employer", "fill_empty")).resolves.toEqual({
          outcome: "refused",
          code: "access_refused",
        });
        await expect(r.view(id)).resolves.toMatchObject({
          cannotConfirm: { happened: NOT_HELD, nextStep: ASK },
        });

        r.s.answers.mayEdit = undefined;
        await r.choose(id, "employer", "fill_empty");
        await expect(r.press(id, "employer", "replace")).resolves.toEqual({
          outcome: "refused",
          code: "replace_not_held",
        });
        await r.checkAgain(id);
        await r.run(id);
        expect(employers()).toEqual(["Southside", "Westside"]);
      });

      it("gives a person who may only view no number and no mode", async () => {
        const id = await twoReplaced();
        r.s.take("imports.prepare");
        r.s.take("imports.run");
        const seen = await r.view(id);

        expect(seen).toMatchObject({
          columnModes: [],
          confirm: undefined,
          confirmWarns: false,
          cannotConfirm: undefined,
        });
        expect(JSON.stringify(seen)).not.toMatch(/existing value|replace/iu);
      });
    });

    describe("two people and two columns", () => {
      it("refuses a late choice and keeps the colleague's", async () => {
        const { id } = await r.plan(northside);
        const { revision } = await readImport(r.s, id);

        await expect(r.press(id, "employer", "replace")).resolves.toMatchObject(
          { outcome: "recorded" },
        );
        await expect(
          r.press(id, "employer", "ignore", { expectedRevision: revision }),
        ).resolves.toMatchObject({
          outcome: "refused",
          code: "changed_elsewhere",
        });
        await expect(r.shown(id, "employer")).resolves.toMatchObject({
          mode: "replace",
        });
      });

      it("ends Replace when a second column gives the same field, and never brings it back", async () => {
        const { id } = await r.plan([
          { first_name: "Ana", employer: "Northside", job: "Eastside" },
        ]);

        await r.storeField(id, 3, "employer");

        const both = async () => {
          const { columnModes } = await r.view(id);

          return columnModes.flatMap(({ column, mode, modes, note }) =>
            column === 1 ? [] : [[mode, modes.includes("replace"), note]],
          );
        };

        const second = { column: 3 };

        const waits = [
          "fill_empty",
          false,
          "Two columns give values for this field. Ignore one of them to choose Replace for the other.",
        ];

        const alone = ["fill_empty", true, null];
        const ignored = ["ignore", false, null];

        await expect(both()).resolves.toEqual([waits, waits]);
        await expect(r.press(id, "employer", "replace")).resolves.toEqual({
          outcome: "refused",
          code: "column_cannot_replace",
        });

        await r.press(id, "employer", "ignore", second);
        await expect(both()).resolves.toEqual([alone, ignored]);
        await r.choose(id, "employer");
        await expect(both()).resolves.toEqual([
          ["replace", true, null],
          ignored,
        ]);

        await r.press(id, "employer", "fill_empty", second);
        await expect(both()).resolves.toEqual([waits, waits]);
        await r.press(id, "employer", "ignore", second);
        await expect(both()).resolves.toEqual([alone, ignored]);
      });

      it("starts one import when Confirm is pressed twice", async () => {
        const id = await twoReplaced();
        const { revision: expectedRevision } = await readImport(r.s, id);
        const operationId = randomUUID();

        for (const [outcome, changes] of [
          ["recorded", { operationId }],
          ["existing", { operationId }],
          ["existing", { operationId: randomUUID() }],
        ] as const) {
          await expect(
            pressConfirm(r.s, id, { ...changes, expectedRevision }),
          ).resolves.toMatchObject({ outcome });
        }

        await expect(requestsOf(id)).resolves.toHaveLength(1);
        expect(r.s.permissions.uses).toHaveLength(1);
        await recoverImport(r.world, r.s.planBox);
        await r.work();
        expect(employers()).toEqual(["Northside", "Northside"]);
        await expect(r.world.outcomes(id)).resolves.toHaveLength(2);
      });
    });

    describe("the columns the choice was made for", () => {
      const rows: readonly Row[] = [
        { first_name: "Ana", employer: "Northside", job: "Baker" },
      ];

      const modesOf = async (importId: string) => {
        const { columnModes } = await r.view(importId);

        return columnModes.map(({ label, mode }) => [label, mode]);
      };

      const confirmFields = async (
        importId: string,
        given = rows,
        fields: Readonly<Record<string, string>> = {},
      ) =>
        await checkRows(
          r.s,
          target(
            saved(
              await r.s.commands.confirmColumns(r.s.caller(), {
                ...target(await readImport(r.s, importId)),
                columns: columnsOf(given, fields),
              }),
            ),
          ),
        );

      const replacingAndIgnoring = async (importId: string) => {
        await r.choose(importId, "employer");
        await r.choose(importId, "job", "ignore");
        await r.checkAgain(importId);
      };

      const NONE = [
        ["First name", "fill_empty"],
        ["Employer", "fill_empty"],
        ["Job title", "fill_empty"],
      ];

      const CHOSEN = [
        ["First name", "fill_empty"],
        ["Employer", "replace"],
        ["Job title", "ignore"],
      ];

      it("keeps every choice when the same columns are confirmed again", async () => {
        const { id } = await r.plan(rows);
        await replacingAndIgnoring(id);
        await confirmFields(id);

        await expect(modesOf(id)).resolves.toEqual(CHOSEN);
      });

      it("keeps the choice of a column that stays while another one changes", async () => {
        const { id } = await r.plan(rows);
        await replacingAndIgnoring(id);
        await confirmFields(id, rows, { job: "phone" });

        await expect(modesOf(id)).resolves.toEqual([
          ["First name", "fill_empty"],
          ["Employer", "replace"],
          ["Phone", "fill_empty"],
        ]);
      });

      it("forgets every choice with another file, also when its columns are the same", async () => {
        const { id } = await r.plan(rows);
        await replacingAndIgnoring(id);

        const uploaded = saved(
          await upload(
            r.s,
            await readImport(r.s, id),
            fileOf([
              { first_name: "Ana", employer: "Eastside", job: "Cook" },
              { first_name: "Ben", employer: "Eastside", job: "Cook" },
            ]),
          ),
        );

        saved(await confirmHeader(r.s, uploaded, 1));
        await confirmFields(id);

        await expect(modesOf(id)).resolves.toEqual(NONE);
      });

      it("forgets every choice with another sheet of the same file", async () => {
        const sheetOf = (name: string) => ({
          name,
          rows: rowsOf(
            fileOf(rows)
              .split("\n")
              .map((line) => line.split(",")),
          ),
        });

        const { id } = await uploadWorkbook(r.s, {
          sheets: [sheetOf("May"), sheetOf("June")],
        });

        const openSheet = async (sheet: number) => {
          saved(await readSheet(r.s, await readImport(r.s, id), sheet));
          saved(await nameSheetRow(r.s, await readImport(r.s, id), sheet, 1));

          await confirmFields(id);
        };

        await openSheet(1);
        await replacingAndIgnoring(id);
        await expect(modesOf(id)).resolves.toEqual(CHOSEN);
        await openSheet(2);
        await expect(modesOf(id)).resolves.toEqual(NONE);
        await openSheet(1);
        await expect(modesOf(id)).resolves.toEqual(NONE);
      });

      it("never brings a choice back after the column went to another field", async () => {
        const { id } = await r.plan(rows);
        await replacingAndIgnoring(id);
        await confirmFields(id, rows, { employer: "job", job: "employer" });
        await expect(modesOf(id)).resolves.toEqual([
          ["First name", "fill_empty"],
          ["Job title", "fill_empty"],
          ["Employer", "fill_empty"],
        ]);
        await confirmFields(id);

        await expect(modesOf(id)).resolves.toEqual(NONE);
      });

      it("never brings a choice back after a saved draft gave the column to another field", async () => {
        const { id } = await r.plan(rows);
        await replacingAndIgnoring(id);

        saved(
          await r.s.commands.saveColumns(r.s.caller(), {
            ...target(await readImport(r.s, id)),
            columns: columnsOf(rows, { employer: "tag", job: "phone" }),
          }),
        );
        await confirmFields(id);

        await expect(modesOf(id)).resolves.toEqual(NONE);
      });
    });

    describe("what is written", () => {
      it("keeps a value that was changed in Asym since the check", async () => {
        const id = await twoReplaced();
        r.s.crm.edit(idOf("Ana"), "employer", "Eastside");
        await r.run(id);

        expect(employers()).toEqual(["Eastside", "Northside"]);
        await expect(r.world.outcomes(id)).resolves.toMatchObject([
          { row_number: 2, outcome: "kept" },
          { row_number: 3, outcome: "filled_in" },
        ]);
      });

      const once = { requested: 1, fieldKeys: ["employer"] };

      it.each([
        ["a replacement", "Southside", true, { ...once, did: ["replaced"] }],
        ["a replacement", "Southside", false, { ...once, did: ["added"] }],
        ["an added value", "", true, { ...once, did: ["added"] }],
        ["an added value", "", false, { ...once, did: ["replaced"] }],
        ["a replacement", "Southside", false, { requested: 1, did: ["added"] }],
        [
          "a replacement",
          "Southside",
          false,
          {
            requested: 2,
            fieldKeys: ["employer", "employer"],
            did: ["replaced", "replaced"],
          },
        ],
        [
          "a replacement",
          "Southside",
          false,
          { ...once, requested: 2, did: ["replaced"] },
        ],
      ] as const)(
        "after the field became locked, recovers a lost reply about %s (now %j): %s for the receipt %j",
        async (_, employer, counts, receipt) => {
          r.people.know("Ana", { employer });

          const { id } = await r.plan([
            { first_name: "New", employer: "Northside" },
            { first_name: "Ana", employer: "Northside" },
          ]);

          await r.replacing(id, "employer");
          await r.start(id);
          r.s.answers.next = () => ({
            outcome: "refused",
            code: "email_taken",
          });
          await expect(
            r.work(
              failingOnce(r.world.work, "record_import_outcomes", "before"),
            ),
          ).rejects.toThrow("unexpected_failure");
          await expect(r.world.outcomes(id)).resolves.toEqual([]);

          const lost = r.s.crm.asked[0]?.request.identity;
          r.s.answers.next = undefined;
          r.s.answers.mayEdit = (field) => field !== "employer";
          r.s.answers.wrote = (identity) =>
            identity === lost
              ? {
                  outcome: "written",
                  personId: idOf("Ana"),
                  ...receipt,
                  effects: filledOrReplaced(
                    idOf("Ana"),
                    receipt.did,
                    () => "employer",
                  ),
                }
              : undefined;
          await recoverImport(r.world, r.s.planBox);
          const again = r.work();
          await (counts ? again : expect(again).rejects.toThrow());

          const outcomes = await r.world.outcomes(id);

          expect(
            outcomes.filter(({ row_number: row }) => row === 3),
          ).toMatchObject(counts ? [{ outcome: "filled_in" }] : []);
          expect(r.s.crm.asked).toHaveLength(1);
        },
      );

      it("says that an import wrote it, and sends nothing", async () => {
        const id = await twoReplaced({ phone: "555-0199" });
        await r.run(id);

        const written = r.s.crm.asked.map(({ request }) => request);
        expect(written.length).toBeGreaterThan(0);

        for (const { origin } of written) {
          expect(origin).toMatchObject({ kind: "import", importId: id });
        }

        expect(r.s.crm.outbox).toEqual([]);
      });

      it("files possible duplicates after the end although the right ended since", async () => {
        r.people.know("Ana", { employer: "Southside" });
        r.s.crm.emails.set("office@example.org", idOf("Holder"));

        const { id } = await r.plan([
          { first_name: "Ana", employer: "Northside", email: "" },
          {
            first_name: "New",
            employer: "Northside",
            email: "office@example.org",
          },
        ]);

        await r.decide(id, 3, "add_as_new");
        await r.replacing(id, "employer");
        await r.start(id);

        const file = vi.spyOn(r.s.owners, "fileDuplicates");
        file.mockImplementationOnce(async () => {
          r.s.take(REPLACE);
          await Promise.resolve();

          throw new Error("The review of duplicates is unavailable.");
        });

        await expect(r.work()).rejects.toThrow();
        await expect(r.world.duplicates(id)).resolves.toEqual([]);

        await recoverImport(r.world, r.s.planBox);
        await r.work();
        await expect(r.world.duplicates(id)).resolves.toMatchObject([
          { row_number: 3, duplicate_kind: "possible_duplicate" },
        ]);
        expect(r.valueOf("Ana", "employer")).toBe("Northside");
      });
    });
  });
}

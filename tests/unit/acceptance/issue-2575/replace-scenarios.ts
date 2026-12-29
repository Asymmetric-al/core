import { beforeEach, describe, expect, it, vi } from "vitest";

import { readImport } from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import { idOf } from "../issue-2568/known-people";
import { REPLACE, replaceStage, WITHOUT_REPLACE } from "./replace-stage";
import type { ReplaceStage, Row } from "./replace-stage";

const NEXT_CHECK = "The next check shows how many existing values will change.";

const UNCHECKED = "We couldn't check if you may choose Replace.";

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

    const northside: readonly Row[] = [
      { first_name: "Ana", employer: "Northside" },
    ];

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
        const { access } = r.s.ports;

        if (access === undefined) {
          throw new Error("No decision point");
        }

        const readAccess = access.readAccess.bind(access);
        const reads = vi.spyOn(access, "readAccess");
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
    });
  });
}

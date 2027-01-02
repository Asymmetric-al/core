import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import type { FillInAnswer } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import type { Json, JsonObject } from "@asym/database/types";

import { recordedTelemetry } from "../issue-2545/harness";
import { drain } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import { readImport } from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import { failingOnce, recoverImport } from "../issue-2557/job-scenarios";
import { idOf } from "../issue-2568/known-people";
import type { Row } from "../issue-2575/replace-stage";
import { captureStage } from "./harness";
import type { CaptureStage } from "./harness";

const NOTHING = { type: null, value: null };

const jsonRows = z.array(z.record(z.string(), z.json()));

export function describeCapture(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let r: CaptureStage;

    const open = async (options: Parameters<typeof captureStage>[1] = {}) => {
      r = await captureStage(await makeWorld(), options);
    };

    beforeEach(async () => {
      await open();
    });

    const imported = async (rows: readonly Row[], more: JsonObject = {}) => {
      const { id } = await r.plan(rows, more);
      await r.run(id);

      return id;
    };

    describe("a person that the import adds", () => {
      it("is stored as created, with each list, restriction and the opt-in evidence, and with none of the values", async () => {
        const id = await imported([
          {
            first_name: "Ana",
            employer: "Northside",
            phone: "555-0101",
            tag: "Choir",
            list: "News",
            no_mail: "yes",
            no_contact: "yes",
            opted_in: "2026-01-05",
          },
        ]);

        const ana = r.added("Ana");
        const { counts, effects } = await r.captured(id);

        expect(counts).toEqual([{ row_number: 2, captured_effects: 5 }]);
        expect(effects).toMatchObject([
          { part: "person", kind: "person_created", stays: false },
          {
            part: "person",
            kind: "restriction_added",
            field_key: "no_mail",
            stays: true,
          },
          {
            part: "person",
            kind: "restriction_added",
            field_key: "no_contact",
            stays: true,
          },
          {
            part: "person",
            kind: "list_joined",
            field_key: "list",
            parent_id: r.s.crm.known.get("list/News"),
            stays: false,
          },
          {
            part: "opt_in",
            kind: "evidence_kept",
            field_key: "opted_in",
            stays: true,
          },
        ]);

        for (const effect of effects) {
          expect(effect).toMatchObject({
            row_number: 2,
            record_id: ana,
            written_in: "import",
            before: null,
          });
        }
      });

      it("is stored with the household that the import made, and with each member it linked", async () => {
        const id = await imported([
          { first_name: "Ana", household: "H1", second: "Dee" },
          { first_name: "Ben", household: "H1" },
        ]);

        const [ana, ben] = [r.added("Ana"), r.added("Ben")];
        const { counts, effects } = await r.captured(id);
        const [, second, home] = effects;

        expect(counts).toEqual([
          { row_number: 2, captured_effects: 5 },
          { row_number: 3, captured_effects: 2 },
        ]);
        expect(second?.record_id).not.toBe(ana);
        expect(effects).toMatchObject([
          { part: "person", kind: "person_created", record_id: ana },
          { part: "household", kind: "person_created" },
          { part: "household", kind: "household_created", record_id: ana },
          {
            part: "household",
            kind: "household_linked",
            record_id: ana,
            parent_id: home?.item_id,
          },
          {
            part: "household",
            kind: "household_linked",
            record_id: second?.record_id,
            parent_id: home?.item_id,
          },
          { part: "person", kind: "person_created", record_id: ben },
          {
            part: "household",
            kind: "household_linked",
            record_id: ben,
            parent_id: home?.item_id,
          },
        ]);
      });
    });

    describe("a field of a person who was there", () => {
      it("is stored with the state before: never set, left blank, or empty", async () => {
        r.people.know("Ana");
        r.people.know("Ben", { employer: "Southside" });
        r.people.know("Cem", { custom_note: "Sings" });
        r.s.crm.edit(idOf("Ben"), "employer", "");
        r.s.crm.edit(idOf("Cem"), "custom_note", "");

        const blank = r.writeOf("Ben", "field/employer");
        const empty = r.writeOf("Cem", "field/custom_note");

        const id = await imported([
          { first_name: "Ana", employer: "Northside" },
          { first_name: "Ben", employer: "Westside" },
          { first_name: "Cem", custom_note: "Plays" },
        ]);

        const { effects } = await r.captured(id);

        expect(blank).toBeDefined();
        expect(empty).toBeDefined();
        expect(effects).toMatchObject([
          {
            row_number: 2,
            part: "fill_in",
            kind: "field_filled",
            record_id: idOf("Ana"),
            field_key: "employer",
            before: { state: "absent", ...NOTHING, write_id: null },
          },
          {
            row_number: 3,
            kind: "field_filled",
            record_id: idOf("Ben"),
            field_key: "employer",
            before: { state: "null", ...NOTHING, write_id: blank },
          },
          {
            row_number: 4,
            kind: "field_filled",
            record_id: idOf("Cem"),
            field_key: "custom_note",
            before: { state: "empty", ...NOTHING, write_id: empty },
          },
        ]);
      });

      it.each([
        ["text", "job", "Cook", "Teacher"],
        ["date", "joined", "2020-01-01", "2021-04-01"],
        ["option", "region", "north", "south"],
        ["yes_no", "newsletter", "yes", "no"],
      ] as const)(
        "keeps the %s that is replaced, with its type and the write it came from",
        async (type, key, value, next) => {
          r.people.know("Ana");
          r.s.crm.edit(idOf("Ana"), key, value);
          const write = r.writeOf("Ana", `field/${key}`);
          const { id } = await r.plan([{ first_name: "Ana", [key]: next }]);

          if (type === "option") {
            await r.settleValues(id, key, { [next]: next });
          }

          await r.replacing(id, key);
          await r.run(id);

          expect(r.valueOf("Ana", key)).toBe(next);
          expect(write).toBeDefined();

          const { effects } = await r.captured(id);

          expect(effects).toMatchObject([
            {
              part: "fill_in",
              kind: "field_replaced",
              record_id: idOf("Ana"),
              field_key: key,
              before: { state: "value", type, value, write_id: write },
            },
          ]);
        },
      );

      it("keeps the value that is cleared, with the write it came from", async () => {
        r.people.know("Ana");
        r.s.crm.edit(idOf("Ana"), "employer", "Southside");
        const write = r.writeOf("Ana", "field/employer");

        const { id } = await r.plan([{ first_name: "Ana", employer: "" }]);
        await r.adding(id, "employer");
        await r.confirming(id, "employer", 1);
        await r.run(id);

        expect(r.valueOf("Ana", "employer")).toBe("");

        const { effects } = await r.captured(id);

        expect(effects).toMatchObject([
          {
            part: "fill_in",
            kind: "field_cleared",
            field_key: "employer",
            before: {
              state: "value",
              type: "text",
              value: "Southside",
              write_id: write,
            },
          },
        ]);
      });

      it("is stored once when two rows name it, also under Replace", async () => {
        r.people.know("Ana");
        r.people.know("Ben", { employer: "Southside" });

        const { id } = await r.plan([
          { first_name: "Ana", employer: "Northside" },
          { first_name: "Ana", employer: "Westside" },
          { first_name: "Ben", employer: "Northside" },
          { first_name: "Ben", employer: "Westside" },
        ]);

        await r.replacing(id, "employer");
        await r.run(id);

        const { counts, effects } = await r.captured(id);

        expect(counts.map(({ captured_effects: count }) => count)).toEqual([
          1, 0, 1, 0,
        ]);
        expect(effects).toMatchObject([
          { row_number: 2, kind: "field_filled" },
          {
            row_number: 4,
            kind: "field_replaced",
            before: { value: "Southside" },
          },
        ]);
      });
    });

    describe("what an import adds beside what a person has", () => {
      it("names the phone that was the main one before, and only when the new one takes its place", async () => {
        r.people.know("Ana", { phone: "555-0100" });
        r.people.know("Ben");
        r.people.know("Cem", { phone: "555-0100" });
        r.people.know("Dee", { phone: "555-0100" });

        const { id } = await r.plan([
          { first_name: "Ana", phone: "555-0199", phone_first: "yes" },
          { first_name: "Ben", phone: "555-0198", phone_first: "yes" },
          { first_name: "Cem", phone: "555-0197", phone_first: "no" },
          { first_name: "Dee", phone: "555-0196", phone_first: "yes" },
        ]);

        r.s.crm.staffSets(idOf("Dee"), "main", "phone", "555-0150");
        await r.run(id);

        const { effects } = await r.captured(id);
        const made = r.itemOf("Ana", "phone", "555-0199");

        expect(effects).toMatchObject([
          {
            row_number: 2,
            kind: "contact_added",
            field_key: "phone",
            item_id: made,
            before: null,
          },
          {
            row_number: 2,
            kind: "contact_made_main",
            field_key: "phone",
            item_id: made,
            before: {
              state: "value",
              type: "detail",
              value: r.itemOf("Ana", "phone", "555-0100"),
            },
          },
          { row_number: 3, kind: "contact_added" },
          {
            row_number: 3,
            kind: "contact_made_main",
            before: { state: "absent", ...NOTHING, write_id: null },
          },
          { row_number: 4, kind: "contact_added", field_key: "phone" },
          { row_number: 5, kind: "contact_added", field_key: "phone" },
        ]);
      });

      it("names the address that ended, and only when the new one became the current one", async () => {
        r.people.know("Ana", { street: "Old Road 9" });
        r.people.know("Ben", { street: "Old Road 8" });
        r.people.know("Cem", { street: "Old Road 7" });

        const { id } = await r.plan(
          [
            { first_name: "Ana", street: "New Street 1", current: "yes" },
            { first_name: "Ben", street: "New Street 2", current: "no" },
            { first_name: "Cem", street: "New Street 3", current: "yes" },
          ],
          { addressService: false },
        );

        r.s.crm.staffSets(idOf("Cem"), "current", "address", "Staff Road 3");
        await r.run(id);

        const { effects } = await r.captured(id);
        const made = r.itemOf("Ana", "address", "New Street 1");

        expect(effects).toMatchObject([
          {
            row_number: 2,
            kind: "address_added",
            field_key: "address",
            item_id: made,
            before: null,
          },
          {
            row_number: 2,
            kind: "address_ended",
            field_key: "address",
            item_id: r.itemOf("Ana", "address", "Old Road 9"),
            parent_id: made,
            before: { state: "null", ...NOTHING },
          },
          { row_number: 3, kind: "address_added" },
          { row_number: 4, kind: "address_added" },
        ]);
        expect(effects[1]?.before?.write_id).not.toBeNull();
      });

      it("keeps the whole set of tags as it was before each row", async () => {
        r.people.know("Ana", { tag: "Choir" });
        r.people.know("Ben");

        const id = await imported([
          { first_name: "Ana", tag: "Youth", interest: "Band" },
          { first_name: "Ana", tag: "Tea" },
          { first_name: "Ben", interest: "Youth" },
        ]);

        const { counts, effects } = await r.captured(id);

        const setOf = (...tags: readonly string[]) =>
          JSON.stringify(
            tags.map((tag) => r.s.crm.known.get(`tag/${tag}`) ?? "").sort(),
          );

        expect(counts.map(({ captured_effects: count }) => count)).toEqual([
          1, 1, 1,
        ]);
        expect(effects).toMatchObject([
          {
            row_number: 2,
            kind: "tags_changed",
            field_key: "tag",
            before: { state: "value", type: "tag_set", value: setOf("Choir") },
          },
          {
            row_number: 3,
            kind: "tags_changed",
            before: {
              state: "value",
              type: "tag_set",
              value: setOf("Choir", "Youth", "Band"),
              write_id: effects[0]?.write_id,
            },
          },
          {
            row_number: 4,
            kind: "tags_changed",
            field_key: "interest",
            before: { state: "absent", ...NOTHING, write_id: null },
          },
        ]);
      });

      it("names a list with its membership, and a restriction as something that stays", async () => {
        r.people.know("Ana");

        const id = await imported([
          { first_name: "Ana", list: "News", no_mail: "yes" },
        ]);

        const { effects } = await r.captured(id);

        expect(effects).toMatchObject([
          {
            part: "restriction",
            kind: "restriction_added",
            record_id: idOf("Ana"),
            field_key: "no_mail",
            stays: true,
            before: null,
          },
          {
            part: "fill_in",
            kind: "list_joined",
            record_id: idOf("Ana"),
            field_key: "list",
            item_id: r.itemOf("Ana", "list", "News"),
            parent_id: r.s.crm.known.get("list/News"),
            stays: false,
            before: null,
          },
        ]);
      });
    });

    describe("a row that saves less than it holds", () => {
      it("stores nothing for what was kept or already there", async () => {
        r.people.know("Ana");
        r.people.know("Ben");

        const { id } = await r.plan([
          { first_name: "Ana", employer: "Northside" },
          { first_name: "Ben", tag: "Choir" },
        ]);

        r.s.crm.edit(idOf("Ana"), "employer", "Southside");
        r.people.know("Ben", { tag: "Choir" });
        await r.run(id);

        await expect(r.world.outcomes(id)).resolves.toMatchObject([
          { row_number: 2, outcome: "kept" },
          { row_number: 3, outcome: "not_filled_in" },
        ]);
        await expect(r.captured(id)).resolves.toEqual({
          counts: [
            { row_number: 2, captured_effects: 0 },
            { row_number: 3, captured_effects: 0 },
          ],
          effects: [],
        });
      });

      it("stores just the restriction when the rest is refused", async () => {
        r.people.know("Ana");
        r.people.know("Ben");

        r.s.crm.hooks.answer = ({ port, request }) =>
          port === "fillInPerson" ||
          ("restriction" in request && request.restriction === "no_contact")
            ? { outcome: "refused", code: "changed_since_check" }
            : undefined;

        const id = await imported([
          { first_name: "Ana", employer: "Northside", no_mail: "yes" },
          { first_name: "Ben", no_mail: "yes", no_contact: "yes" },
        ]);

        const { counts, effects } = await r.captured(id);

        await expect(r.world.outcomes(id)).resolves.toMatchObject([
          {
            row_number: 2,
            outcome: "filled_in",
            reason_code: "changed_since_check",
          },
          {
            row_number: 3,
            outcome: "not_filled_in",
            reason_code: "restriction_partly_saved",
          },
        ]);
        expect(counts.map(({ captured_effects: count }) => count)).toEqual([
          1, 1,
        ]);
        expect(effects).toMatchObject([
          { row_number: 2, kind: "restriction_added", field_key: "no_mail" },
          { row_number: 3, kind: "restriction_added", field_key: "no_mail" },
        ]);
      });
    });

    describe("what a person had before the row was written", () => {
      it("is stored once when more than one row names the same restriction and opt-in", async () => {
        r.people.know("Ana");

        const same = {
          first_name: "Ana",
          no_mail: "yes",
          opted_in: "2026-01-05",
        };

        const id = await imported([same, { ...same, tag: "Choir" }, same]);
        const { counts, effects } = await r.captured(id);

        await expect(r.world.outcomes(id)).resolves.toMatchObject([
          { row_number: 2, outcome: "filled_in", reason_code: null },
          { row_number: 3, outcome: "filled_in", reason_code: null },
          {
            row_number: 4,
            outcome: "not_filled_in",
            reason_code: "nothing_written",
          },
        ]);
        expect(counts.map(({ captured_effects: count }) => count)).toEqual([
          2, 1, 0,
        ]);
        expect(effects.map(({ row_number: row, kind }) => [row, kind])).toEqual(
          [
            [2, "restriction_added"],
            [2, "evidence_kept"],
            [3, "tags_changed"],
          ],
        );
      });

      it("is not the import's when staff saved the restriction after the check", async () => {
        r.people.know("Ana");

        const { id } = await r.plan([
          { first_name: "Ana", no_mail: "yes", tag: "Choir" },
        ]);

        r.s.crm.personOf(idOf("Ana")).restrictions.add("no_mail");
        await r.run(id);

        await expect(r.world.outcomes(id)).resolves.toMatchObject([
          { outcome: "filled_in", reason_code: null },
        ]);
        expect((await r.captured(id)).effects.map(({ kind }) => kind)).toEqual([
          "tags_changed",
        ]);
      });
    });

    describe("an answer that leaves out a change", () => {
      const planned = async () => {
        r.people.know("Ana");

        const { id } = await r.plan([
          {
            first_name: "Ana",
            tag: "Choir",
            employer: "Northside",
            list: "News",
          },
        ]);

        await r.start(id);

        return id;
      };

      it("stops the import, because a tag says nothing about another field", async () => {
        const id = await planned();

        const incomplete: FillInAnswer = {
          outcome: "answered",
          bindingSaved: false,
          fields: [
            { field: "tag", did: "added" },
            { field: "employer", did: "added" },
            { field: "list", did: "already_there" },
          ],
          effects: [
            {
              kind: "tags_changed",
              personId: idOf("Ana"),
              write: randomUUID(),
              field: "tag",
              before: { state: "absent" },
            },
          ],
        };

        Object.assign(r.s.owners, {
          fillInPerson: async () => await Promise.resolve(incomplete),
        });

        await expect(r.work()).rejects.toThrow("unexpected_failure");
        await expect(r.world.outcomes(id)).resolves.toEqual([]);
      });

      it("stops the import, also when it is the list of a new person", async () => {
        const { id } = await r.plan([{ first_name: "Ana", list: "News" }]);

        r.s.answers.next = () => {
          const personId = randomUUID();
          const write = randomUUID();

          return {
            outcome: "added",
            personId,
            effects: [{ kind: "person_created", personId, write }],
          };
        };

        await r.start(id);

        await expect(r.work()).rejects.toThrow("unexpected_failure");
        await expect(r.world.outcomes(id)).resolves.toEqual([]);
      });

      it("is not believed either when it is found after a right was lost", async () => {
        const id = await planned();

        r.s.crm.hooks.after = ({ port }) => {
          if (port === "fillInPerson") {
            throw new Error("The answer was lost");
          }
        };

        await expect(r.work()).rejects.toThrow("unexpected_failure");
        r.s.crm.hooks.after = undefined;
        r.s.answers.mayEdit = (field) => field !== "list";

        r.s.answers.wrote = (identity) => {
          const found = r.s.crm.wrote(`${r.world.A}/${identity}`);

          return found.outcome === "written"
            ? {
                ...found,
                effects: found.effects.filter(
                  ({ kind }) => kind !== "field_filled",
                ),
              }
            : found;
        };

        await recoverImport(r.s.world, r.s.planBox);
        await expect(r.work()).rejects.toThrow("unexpected_failure");
        await expect(r.world.outcomes(id)).resolves.toEqual([]);

        r.s.answers.wrote = undefined;
        await recoverImport(r.s.world, r.s.planBox);
        await r.work();

        await expect(r.world.outcomes(id)).resolves.toMatchObject([
          { outcome: "filled_in" },
        ]);
        expect((await r.captured(id)).effects.map(({ kind }) => kind)).toEqual([
          "field_filled",
          "tags_changed",
          "list_joined",
        ]);
      });
    });

    describe("a whole import", () => {
      it("stores something for every row that wrote, and nothing for a refused row", async () => {
        for (const name of ["Ben", "Cem", "Dee"]) {
          r.people.know(name);
        }

        const { id } = await r.plan([
          { first_name: "Ana", employer: "Northside" },
          { first_name: "Ben", employer: "Northside" },
          { first_name: "Cem", employer: "Northside" },
          { first_name: "Dee", employer: "Northside" },
        ]);

        r.s.crm.edit(idOf("Cem"), "employer", "Southside");
        r.s.crm.gone.add(idOf("Dee"));
        await r.run(id);

        const outcomes = await r.world.outcomes(id);
        const { counts } = await r.captured(id);

        expect(outcomes.map(({ outcome }) => outcome)).toEqual([
          "added",
          "filled_in",
          "kept",
          "not_filled_in",
        ]);
        expect(counts.map(({ captured_effects: count }) => count)).toEqual([
          1, 1, 0, 0,
        ]);
      });

      it("keeps the order of the file, also when it goes on after a stop", async () => {
        const names = ["Ana", "Ben", "Cem", "Dee"];

        for (const name of names) {
          r.people.know(name, { employer: "Southside" });
        }

        const { id } = await r.plan(
          names.map((name) => ({ first_name: name, employer: "Northside" })),
        );

        await r.replacing(id, "employer");
        await r.start(id);
        await r.writeOneRow();
        r.s.take("imports.replace_values");
        await r.writeRowByRow();

        const before = await r.captured(id);
        r.giveReplace();
        await r.goOn(id);
        await r.writeRowByRow();
        const after = await r.captured(id);

        expect(before.effects.map(({ row_number: row }) => row)).toEqual([2]);
        expect(after.effects.map(({ row_number: row }) => row)).toEqual([
          2, 3, 4, 5,
        ]);
        expect(after.effects[0]).toEqual(before.effects[0]);
      });
    });

    describe("a write and its record", () => {
      const BEFORE = { employer: "Southside" };

      beforeEach(async () => {
        await open({ transactional: true, bound: true });
        r.people.know("Ben", BEFORE);
        r.people.know("Cem");
      });

      const planned = async () => {
        const { id } = await r.plan(
          [
            { first_name: "Ana", no_mail: "yes", donor: "D-1" },
            {
              first_name: "Ben",
              employer: "Northside",
              no_mail: "yes",
              donor: "D-2",
            },
            { first_name: "Cem", tag: "Choir" },
          ],
          { source: { name: "Old CRM" } },
        );

        await r.replacing(id, "employer");
        await r.start(id);

        return id;
      };

      const people = () => ({
        added: r.s.people.size,
        bound: r.bindings?.saved().length,
        employer: r.valueOf("Ben", "employer"),
        restricted: [...r.s.crm.personOf(idOf("Ben")).restrictions],
        tags: r.detailsOf("Cem"),
      });

      const NOBODY = {
        added: 0,
        bound: 0,
        employer: "Southside",
        restricted: [],
        tags: [],
      };

      const EVERYBODY = {
        added: 1,
        bound: 2,
        employer: "Northside",
        restricted: ["no_mail"],
        tags: [["tag", "Choir"]],
      };

      const KINDS = [
        "person_created",
        "restriction_added",
        "restriction_added",
        "field_replaced",
        "tags_changed",
      ];

      const takeUpAgain = async () => {
        await recoverImport(r.s.world, r.s.planBox);
        await r.work();
      };

      const kinds = async (id: string) =>
        (await r.captured(id)).effects.map(({ kind }) => kind);

      it("are kept together or not at all when the record can't be stored", async () => {
        const id = await planned();
        await r.world.failEffects(true);

        await expect(r.work()).rejects.toThrow();
        expect(r.s.asked).toHaveLength(1);
        expect(people()).toEqual(NOBODY);
        await expect(r.world.outcomes(id)).resolves.toEqual([]);
        await expect(r.captured(id)).resolves.toEqual({
          counts: [],
          effects: [],
        });

        await r.world.failEffects(false);
        await takeUpAgain();

        expect(people()).toEqual(EVERYBODY);
        await expect(kinds(id)).resolves.toEqual(KINDS);
        await expect(r.world.outcomes(id)).resolves.toHaveLength(3);
      });

      it("are kept once when the answer to the record is lost", async () => {
        const id = await planned();

        await expect(
          r.work(
            failingOnce(r.s.world.work, "record_import_outcomes", "after"),
          ),
        ).rejects.toThrow();
        expect(people()).toEqual(EVERYBODY);

        const before = await r.captured(id);
        expect(before.effects.map(({ kind }) => kind)).toEqual(KINDS);

        await takeUpAgain();
        expect(people()).toEqual(EVERYBODY);
        await expect(r.captured(id)).resolves.toEqual(before);
      });

      it("are gone when the record never arrives, and written once by the next attempt", async () => {
        const id = await planned();

        await expect(
          r.work(
            failingOnce(r.s.world.work, "record_import_outcomes", "before"),
          ),
        ).rejects.toThrow();
        expect(people()).toEqual(NOBODY);
        await expect(kinds(id)).resolves.toEqual([]);

        await takeUpAgain();
        expect(people()).toEqual(EVERYBODY);
        await expect(kinds(id)).resolves.toEqual(KINDS);
      });

      it("stay as they are when each record arrives twice", async () => {
        const id = await planned();
        const { work } = r.s.world;
        const repeated: boolean[] = [];

        await r.writeRowByRow({
          ...work,
          rpc: async (name, args) => {
            const answer = await work.rpc(name, args);

            if (name === "record_import_outcomes") {
              const before = await r.captured(id);
              repeated.push("data" in (await work.rpc(name, args)));
              await expect(r.captured(id)).resolves.toEqual(before);
            }

            return answer;
          },
        });

        expect(repeated).toEqual([true, true, false]);
        expect(people()).toEqual(EVERYBODY);
        await expect(kinds(id)).resolves.toEqual(KINDS);
      });

      it("stands in the stored record alone, and in no payload, log, trace or error", async () => {
        const marker = `m${randomUUID()}`;
        const telemetry = recordedTelemetry();
        const thrown: unknown[] = [];
        const { world, planBox: box, owners, ports } = r.s;

        r.people.know("Dee", { employer: `${marker}-before` });

        const { id } = await r.plan([
          { first_name: "Dee", employer: `${marker}-after` },
        ]);

        await r.replacing(id, "employer");
        await r.start(id);
        const sent = structuredClone(box.events);

        const job = createPeopleImportJob({
          owners,
          access: ports.access,
          registry: REGISTRY,
          telemetry: telemetry.ports,
        });

        const deliverAll = async () => {
          try {
            return await drain(world.work, job, box);
          } catch (error) {
            thrown.push(error);

            return [];
          } finally {
            await r.s.settle();
          }
        };

        await world.failEffects(true);
        await deliverAll();
        await world.failEffects(false);
        await recoverImport(world, box);
        sent.push(...structuredClone(box.events));
        const answers = await deliverAll();
        const { effects } = await r.captured(id);

        expect(effects.map(({ before }) => before?.value)).toEqual([
          `${marker}-before`,
        ]);
        expect(thrown).toHaveLength(1);
        expect(telemetry.lines()).not.toEqual([]);

        const told = JSON.stringify([
          sent,
          answers,
          telemetry.emitted,
          thrown.map((error) =>
            error instanceof Error
              ? [error.name, error.message, error.stack, String(error.cause)]
              : error,
          ),
          await world.work.requests(),
          await world.work.leases(),
          await world.outcomes(id),
        ]);

        expect(told).toContain(id);
        expect(told).not.toContain(marker);
      });
    });

    describe("a record that was sent", () => {
      const sending = (
        change: (effects: readonly JsonObject[]) => Json | undefined,
      ) => {
        const { work } = r.s.world;

        const changed = (args: JsonObject) => ({
          ...args,
          p_outcomes: jsonRows
            .parse(args.p_outcomes)
            .map(({ effects, ...row }) => {
              const next = change(jsonRows.parse(effects));

              return next === undefined ? row : { ...row, effects: next };
            }),
        });

        return {
          ...work,
          rpc: async (name: string, args: JsonObject) =>
            await work.rpc(
              name,
              name === "record_import_outcomes" ? changed(args) : args,
            ),
        };
      };

      const but = (more: JsonObject) => (effects: readonly JsonObject[]) =>
        effects.map((effect) => ({ ...effect, ...more }));

      const filled = async () => {
        r.people.know("Dee");

        const { id } = await r.plan([
          { first_name: "Dee", employer: "Northside" },
        ]);

        await r.start(id);

        return id;
      };

      beforeEach(async () => {
        await open({ transactional: true });
      });

      it.each<readonly [string, (effects: readonly JsonObject[]) => Json]>([
        ["is no list", () => ({})],
        ["is empty although a field was filled", () => []],
        ["names a change that nobody knows", but({ kind: "field_painted" })],
        ["names a part that nobody knows", but({ part: "gift" })],
        ["puts the change into another part", but({ part: "person" })],
        ["leaves out the field", but({ field_key: null })],
        ["names a field that is blank", but({ field_key: " " })],
        ["names a field that the row leaves alone", but({ field_key: "job" })],
        ["names an item beside a field", but({ item_id: randomUUID() })],
        ["names a parent beside a field", but({ parent_id: randomUUID() })],
        ["leaves out the write", but({ write_id: null })],
        ["names somebody else", but({ record_id: randomUUID() })],
        ["leaves out what was there before", but({ before: null })],
        [
          "had a value although the field was empty",
          but({
            before: {
              state: "value",
              type: "text",
              value: "Southside",
              write_id: randomUUID(),
            },
          }),
        ],
        [
          "was left blank by no write",
          but({ before: { state: "null", write_id: null } }),
        ],
        [
          "has a value without a state for it",
          but({
            before: { state: "absent", type: "text", value: "Southside" },
          }),
        ],
        [
          "creates a person who was there",
          (effects) =>
            effects.map(({ record_id, write_id }) => ({
              part: "person",
              kind: "person_created",
              record_id: record_id ?? null,
              write_id: write_id ?? null,
            })),
        ],
        ["knows more than it may say", but({ note: "Southside" })],
      ])("is refused with its row when it %s", async (_problem, change) => {
        const id = await filled();

        await expect(r.work(sending(change))).rejects.toThrow(
          "unexpected_failure",
        );
        expect(r.valueOf("Dee", "employer")).toBeUndefined();
        await expect(r.world.outcomes(id)).resolves.toEqual([]);
        await expect(r.captured(id)).resolves.toEqual({
          counts: [],
          effects: [],
        });
      });

      it("has no number when the sender said nothing about it", async () => {
        const id = await filled();
        await r.work(sending(() => undefined));

        await expect(r.world.outcomes(id)).resolves.toMatchObject([
          { row_number: 2, outcome: "filled_in" },
        ]);
        await expect(r.world.captured(id)).resolves.toEqual({
          counts: [{ row_number: 2, captured_effects: null }],
          effects: [],
        });
      });
    });

    describe("a row that ends in the middle", () => {
      const losingAt = (port: string) => {
        r.s.crm.hooks.before = (asked) => {
          if (asked.port === port) {
            r.s.take("imports.run");
          }
        };
      };

      const stopped = async (row: Row) => {
        const id = await imported([row, { first_name: "Zoe", tag: "Choir" }]);

        await expect(readImport(r.s, id)).resolves.toMatchObject({
          stopped: "authority_lost",
        });

        return id;
      };

      beforeEach(async () => {
        await open({ transactional: true });
      });

      it("keeps what an added person has when the authority is lost", async () => {
        losingAt("keepOptInEvidence");

        const id = await stopped({
          first_name: "Ana",
          no_mail: "yes",
          opted_in: "2026-01-05",
        });

        await expect(r.world.outcomes(id)).resolves.toMatchObject([
          { row_number: 2, outcome: "added", reason_code: "row_unfinished" },
        ]);

        const { effects } = await r.captured(id);

        expect(effects).toMatchObject([
          { kind: "person_created", record_id: r.added("Ana") },
          { kind: "restriction_added", field_key: "no_mail" },
        ]);
      });

      it("keeps a saved field of a person who was there", async () => {
        r.people.know("Ben");
        losingAt("addToHousehold");

        const id = await stopped({
          first_name: "Ben",
          employer: "Northside",
          household: "H1",
          second: "Dee",
        });

        await expect(r.world.outcomes(id)).resolves.toMatchObject([
          {
            row_number: 2,
            outcome: "filled_in",
            reason_code: "row_unfinished",
          },
        ]);
        expect(r.valueOf("Ben", "employer")).toBe("Northside");

        const { effects } = await r.captured(id);

        expect(effects).toMatchObject([
          { kind: "field_filled", field_key: "employer" },
        ]);
      });

      it("keeps nothing of a row whose restriction alone was written", async () => {
        r.people.know("Ben");
        losingAt("fillInPerson");

        const id = await stopped({
          first_name: "Ben",
          employer: "Northside",
          no_mail: "yes",
        });

        expect(r.s.crm.asked.map(({ port }) => port)).toEqual([
          "restrictPerson",
          "fillInPerson",
        ]);
        expect([...r.s.crm.personOf(idOf("Ben")).restrictions]).toEqual([]);
        await expect(r.world.outcomes(id)).resolves.toEqual([]);
        await expect(r.captured(id)).resolves.toEqual({
          counts: [],
          effects: [],
        });
        await expect(readImport(r.s, id)).resolves.toMatchObject({
          partSaved: false,
        });
      });

      it("writes the row again without a field that the person may no longer edit", async () => {
        r.people.know("Ben");

        r.s.crm.hooks.after = ({ port }) => {
          if (port === "restrictPerson") {
            r.s.answers.mayEdit = (field) => field !== "employer";
          }
        };

        const id = await imported([
          {
            first_name: "Ben",
            employer: "Northside",
            job: "Teacher",
            no_mail: "yes",
          },
        ]);

        expect(r.s.crm.asked.map(({ port }) => port)).toEqual([
          "restrictPerson",
          "restrictPerson",
          "fillInPerson",
        ]);
        expect(r.valueOf("Ben", "employer")).toBeUndefined();
        expect(r.valueOf("Ben", "job")).toBe("Teacher");

        const { effects } = await r.captured(id);

        expect(effects).toMatchObject([
          { kind: "restriction_added", field_key: "no_mail" },
          { kind: "field_filled", field_key: "job" },
        ]);
      });
    });
  });
}

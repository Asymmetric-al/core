import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { beforeEach, describe, expect, it } from "vitest";

import type { RowOutcome } from "../../../../packages/api/src/admin/imports-migration/import-records";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { recordedTelemetry } from "../issue-2545/harness";
import { drain } from "../issue-2547/harness";
import type { World as WorkflowWorld } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  readImport,
  saved,
  stage,
  target,
  toColumns,
  turnOn,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { recoverImport } from "../issue-2557/job-scenarios";
import { csv, idOf, knownPeople } from "./known-people";

type Row = Readonly<Record<string, string>>;

const refused = (code: string) => ({ outcome: "refused", code });

const failingOnce = (
  work: WorkflowWorld,
  name: string,
  when: "after" | "before",
): WorkflowWorld => {
  let failed = false;

  return {
    ...work,
    rpc: async (called: string, args: JsonObject) => {
      const fails = called === name && !failed;
      failed ||= fails;

      if (fails && when === "before") {
        throw new Error("connection lost");
      }

      const answer = await work.rpc(called, args);

      if (fails) {
        throw new Error("connection lost");
      }

      return answer;
    },
  };
};

export function describeAddOnly(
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

    const confirmColumns = async (
      rows: readonly Row[],
      addressService?: boolean,
    ) => {
      const { file, columns } = csv(rows);
      const mapped = await toColumns(s, file, 1);

      return {
        mapped,
        answer: await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns,
          addressService,
        }),
      };
    };

    const plan = async (rows: readonly Row[], addressService?: boolean) => {
      const { answer } = await confirmColumns(rows, addressService);

      return await checkRows(s, target(saved(answer)));
    };

    const confirm = async (importId: string, planRevision = 1) =>
      await s.commands.confirm(s.caller(), {
        operationId: randomUUID(),
        importId,
        planRevision,
      });

    const jobOf = () =>
      createPeopleImportJob({
        owners: s.owners,
        access: s.ports.access,
        registry: REGISTRY,
        telemetry: telemetry.ports,
      });

    const run = async (importId: string, work = world.work) => {
      const confirmed = await confirm(importId);

      if (confirmed.outcome === "refused" || confirmed.job === undefined) {
        throw new Error("Confirm gave no job");
      }

      await sendJob(confirmed.job, s.planBox.dispatcher);

      return await drain(work, jobOf(), s.planBox);
    };

    const imported = async (rows: readonly Row[], addressService?: boolean) => {
      const { id } = await plan(rows, addressService);
      await run(id);

      return id;
    };

    const view = async (importId: string) => {
      const found = await s.queries.readImport(s.caller(), importId);

      if (found.outcome === "refused") {
        throw new Error(found.code);
      }

      return found;
    };

    const rowsIn = async (importId: string, group: string) => {
      const found = await s.queries.readRows(s.caller(), {
        importId,
        planRevision: 1,
        group,
      });

      if (found.outcome === "refused") {
        throw new Error(found.code);
      }

      return found;
    };

    const outcomesOf = async (importId: string, outcome: RowOutcome) => {
      const found = await s.queries.readOutcomes(s.caller(), {
        importId,
        outcome,
      });

      if (found.outcome === "refused") {
        throw new Error(found.code);
      }

      return found;
    };

    const stored = async (importId: string) =>
      (await world.outcomes(importId)).map(
        ({ row_number: row, outcome, reason_code: reason }) => [
          row,
          outcome,
          reason,
        ],
      );

    const groupsOf = async (importId: string) => {
      const { groups, plan: counted } = await view(importId);

      expect(groups.reduce((sum, { rows }) => sum + rows, 0)).toBe(
        counted?.rows,
      );

      return Object.fromEntries(
        groups.flatMap(({ group, rows }) => (rows > 0 ? [[group, rows]] : [])),
      );
    };

    const detailsOf = (name: string) => s.crm.personOf(idOf(name)).details;

    describe("a matched person", () => {
      it("keeps their phone, gets the new one beside it, and has the empty employer filled in", async () => {
        const ana = people.know("Ana", { phone: "555-0100", employer: "" });

        const id = await imported([
          { first_name: "Ana", employer: "Northside", phone: "555-0199" },
        ]);

        expect(s.crm.personOf(ana).fields.get("employer")?.value).toBe(
          "Northside",
        );
        expect(detailsOf("Ana")).toEqual([
          { field: "phone", values: ["555-0100"], isPrimary: true },
          { field: "phone", values: ["555-0199"], isPrimary: false },
        ]);
        expect(s.asked).toEqual([]);
        await expect(stored(id)).resolves.toEqual([[2, "filled_in", null]]);
        await expect(view(id)).resolves.toMatchObject({
          status: { code: "done" },
          outcomes: { filledIn: 1, notFilledIn: 0, kept: 0, written: 0 },
        });
      });

      it("gets a new main phone only when the row says so", async () => {
        people.know("Ana", { phone: "555-0100" });
        people.know("Ben", { phone: "555-0101" });

        await imported([
          { first_name: "Ana", phone: "555-0199", phone_first: "yes" },
          { first_name: "Ben", phone: "555-0198", phone_first: "no" },
        ]);

        expect(detailsOf("Ana").at(-1)).toMatchObject({ isPrimary: true });
        expect(detailsOf("Ben").at(-1)).toMatchObject({ isPrimary: false });
      });

      it("keeps a field that has a value, and is not written to for it", async () => {
        const ana = people.know("Ana", { employer: "Southside" });

        const { id } = await plan(
          [
            { first_name: "Ana", employer: "Northside" },
            { first_name: "New" },
          ].map((row) => ({ employer: "", ...row })),
        );

        await expect(groupsOf(id)).resolves.toEqual({ kept: 1, new: 1 });
        await run(id);

        expect(s.crm.personOf(ana).fields.get("employer")?.value).toBe(
          "Southside",
        );
        expect(s.crm.asked).toEqual([]);
        await expect(stored(id)).resolves.toEqual([[3, "added", null]]);
      });

      it("gets the rest of a row of which one field is kept already at the check", async () => {
        people.know("Ana", { employer: "Southside" });

        const { id } = await plan([
          { first_name: "Ana", employer: "Northside", phone: "555-0199" },
        ]);

        const before = await groupsOf(id);
        await run(id);

        expect(detailsOf("Ana")).toHaveLength(1);
        expect(s.crm.asked).toMatchObject([
          { request: { additions: [{ add: "contact", field: "phone" }] } },
        ]);
        await expect(groupsOf(id)).resolves.toEqual(before);
        await expect(stored(id)).resolves.toHaveLength(1);
      });

      it("gets tags and lists beside those they have, and nothing is taken off", async () => {
        people.know("Ana", { tag: "Choir", list: "Prayer letter" });

        await imported([
          { first_name: "Ana", tag: "Volunteer", list: "Newsletter" },
        ]);

        expect(detailsOf("Ana").map(({ values }) => values[0])).toEqual([
          "Choir",
          "Prayer letter",
          "Volunteer",
          "Newsletter",
        ]);
      });

      it("makes a plan that can be started without a new person, and the button says what happens", async () => {
        people.know("Ana");
        people.know("Ben");

        const { id } = await plan([
          { first_name: "Ana", phone: "555-0199" },
          { first_name: "Ben", phone: "555-0198" },
        ]);

        await expect(view(id)).resolves.toMatchObject({
          confirm: "Update 2 people",
        });
        await expect(confirm(id)).resolves.toMatchObject({
          outcome: "recorded",
        });
      });

      it("sees in the review what is added beside, apart from what is filled in", async () => {
        people.know("Ana", { phone: "555-0100" });

        const { id } = await plan([
          { first_name: "Ana", employer: "Northside", phone: "555-0199" },
        ]);

        const { rows } = await rowsIn(id, "fill_in");

        expect(rows[0]?.changes).toEqual([
          {
            label: "Employer",
            now: undefined,
            inYourFile: "Northside",
            result: "Northside",
            note: undefined,
          },
          {
            label: "Phone",
            now: "555-0100",
            inYourFile: "555-0199",
            result: "555-0199",
            note: "Will be added beside what is in Asym now.",
          },
        ]);
      });
    });

    describe("an address", () => {
      const row = (name: string, more: Row = {}) => ({
        first_name: name,
        street: `${name} Street 1`,
        postcode: "10115",
        ...more,
      });

      it("that the row makes current ends the one before with a date, and deletes nothing", async () => {
        people.know("Ana", { street: "Old Road 9" });
        people.know("Ben", { street: "Old Road 8" });

        const id = await imported(
          [row("Ana", { current: "yes" }), row("Ben", { current: "no" })],
          false,
        );

        expect(detailsOf("Ana")).toEqual([
          {
            field: "address",
            values: ["Old Road 9"],
            isPrimary: true,
            endsOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
          },
          { field: "address", values: ["Ana Street 1", "10115"] },
        ]);
        expect(detailsOf("Ben")[0]).not.toHaveProperty("endsOn");
        expect(detailsOf("Ben")).toHaveLength(2);
        await expect(stored(id)).resolves.toHaveLength(2);
      });

      it("goes to the person of its row and to no other member of the household", async () => {
        const ana = people.know("Ana");
        const ben = people.know("Ben", { street: "Old Road 8" });

        await imported(
          [
            row("Ana", { household: "H1", current: "yes" }),
            { first_name: "Ben", household: "H1" },
          ],
          false,
        );

        expect(
          s.crm.asked.flatMap(({ port, request }) =>
            port === "fillInPerson" ? [request.record.id] : [],
          ),
        ).toEqual([ana]);
        expect(s.crm.personOf(ben).details).toEqual([
          { field: "address", values: ["Old Road 8"], isPrimary: true },
        ]);
      });

      it("asks one question about its source, with no answer chosen", async () => {
        const { mapped, answer } = await confirmColumns([row("Ana")]);
        expect(answer).toEqual(refused("address_source_needed"));
        await expect(readImport(s, mapped.id)).resolves.toMatchObject({
          revision: mapped.revision,
        });

        const without = await confirmColumns([{ first_name: "Ana" }]);
        expect(without.answer).toMatchObject({ outcome: "recorded" });
      });

      it("from a change-of-address service always waits for a person's decision", async () => {
        people.know("Ana", { street: "Old Road 9" });

        const { id } = await plan(
          [row("Ana"), row("New"), { first_name: "Plain" }],
          true,
        );

        await expect(groupsOf(id)).resolves.toEqual({
          needs_decision: 2,
          new: 1,
        });
        await expect(confirm(id)).resolves.toEqual(
          refused("rows_need_decision"),
        );

        const { rows } = await rowsIn(id, "needs_decision");

        expect(
          rows.map(({ reason, choices, notPossible }) => [
            reason?.code,
            choices?.map(({ choice }) => choice),
            notPossible,
          ]),
        ).toEqual([
          ["address_from_service", ["use_match", "leave_out"], []],
          ["address_from_service", ["add_as_new", "leave_out"], []],
        ]);

        for (const [number, choice] of [
          [2, "use_match"],
          [3, "leave_out"],
        ] as const) {
          saved(
            await s.commands.decideRow(s.caller(), {
              operationId: randomUUID(),
              importId: id,
              planRevision: 1,
              row: number,
              choice,
              seenDecision: null,
            }),
          );
        }

        await run(id);
        expect(detailsOf("Ana")).toHaveLength(2);
        await expect(stored(id)).resolves.toEqual([
          [2, "filled_in", null],
          [4, "added", null],
        ]);
      });

      it("needs a new check when the answer about its source changes", async () => {
        const first = await plan([row("New")], false);
        const { columns } = csv([row("New")]);

        const changed = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(first),
            columns,
            addressService: true,
          }),
        );

        expect(changed.plan).toBeUndefined();
        await expect(confirm(first.id)).resolves.toEqual(
          refused("changed_elsewhere"),
        );

        const again = await checkRows(s, target(changed));
        expect(again.plan?.groups.needs_decision).toBe(1);
      });
    });

    describe("newer work in Asym", () => {
      const ROW = {
        first_name: "Ana",
        employer: "Northside",
        phone: "555-0199",
      };

      const expectKept = async (id: string) => {
        const ana = s.crm.personOf(idOf("Ana"));

        expect(ana.fields.get("employer")?.value).toBe("Staff entry");
        expect(ana.details).toEqual([
          { field: "phone", values: ["555-0199"], isPrimary: false },
        ]);
        await expect(stored(id)).resolves.toEqual([
          [2, "kept", null],
          [3, "added", null],
        ]);
        await expect(groupsOf(id)).resolves.toEqual({ kept: 1, new: 1 });
        await expect(view(id)).resolves.toMatchObject({
          status: { code: "done" },
          outcomes: { kept: 1, filledIn: 0, written: 1 },
        });

        const { rows } = await rowsIn(id, "kept");
        expect(rows.map(({ row }) => row)).toEqual([2]);
        await expect(rowsIn(id, "fill_in")).resolves.toMatchObject({
          rows: [],
        });

        const kept = await outcomesOf(id, "kept");
        expect(kept.rows).toMatchObject([
          { row: 2, happened: "Changed in Asym since: kept" },
        ]);
      };

      it("wins when it came between the check and the part", async () => {
        people.know("Ana", { employer: "" });
        const { id } = await plan([ROW, { first_name: "New" }]);
        await expect(groupsOf(id)).resolves.toEqual({ fill_in: 1, new: 1 });

        s.crm.edit(idOf("Ana"), "employer", "Staff entry");
        await run(id);
        await expectKept(id);
      });

      it("wins when it came between the read before the write and the write", async () => {
        people.know("Ana", { employer: "" });
        const { id } = await plan([ROW, { first_name: "New" }]);

        s.crm.hooks.before = ({ port }) => {
          if (port === "fillInPerson") {
            s.crm.edit(idOf("Ana"), "employer", "Staff entry");
          }
        };

        await run(id);
        await expectKept(id);
      });

      it("also wins when somebody emptied the field", async () => {
        const ana = people.know("Ana", { employer: "" });
        const { id } = await plan([{ first_name: "Ana", employer: "North" }]);

        s.crm.edit(ana, "employer", "");
        await run(id);

        expect(s.crm.personOf(ana).fields.get("employer")?.value).toBe("");
        await expect(stored(id)).resolves.toEqual([[2, "kept", null]]);
      });

      it("is judged by the owner, on the revision the check saw", async () => {
        const ana = people.know("Ana", { employer: "" });
        const { id } = await plan([ROW]);
        s.crm.edit(ana, "street", "elsewhere");
        await run(id);

        expect(s.crm.asked).toMatchObject([
          { request: { record: { id: ana, revision: "r1" } } },
        ]);
        await expect(stored(id)).resolves.toEqual([[2, "filled_in", null]]);
      });
    });

    describe("an email somebody else has", () => {
      it("waits for a decision when the check finds it", async () => {
        s.crm.emails.set("ana@example.org", randomUUID());

        const { id } = await plan([
          { first_name: "New", email: "ana@example.org" },
        ]);

        await expect(groupsOf(id)).resolves.toEqual({ needs_decision: 1 });
      });

      it("that was taken after the check is recorded on its row, and the import goes on", async () => {
        people.know("Ana");
        people.know("Ben");

        const { id } = await plan([
          { first_name: "Ana", email: "ana@example.org" },
          { first_name: "Ben", email: "ben@example.org", phone: "555-0101" },
          { first_name: "Cy", email: "cy@example.org" },
          { first_name: "Di", email: "di@example.org" },
        ]);

        for (const name of ["ana", "ben", "cy"]) {
          s.crm.emails.set(`${name}@example.org`, randomUUID());
        }

        s.answers.next = ({ origin }) =>
          origin.row === 4
            ? { outcome: "refused", code: "email_taken" }
            : undefined;

        await run(id);
        await expect(stored(id)).resolves.toEqual([
          [2, "not_filled_in", "email_taken"],
          [3, "filled_in", "email_taken"],
          [4, "not_added", "email_taken"],
          [5, "added", null],
        ]);
        await expect(view(id)).resolves.toMatchObject({
          status: { code: "needs_attention" },
          outcomes: { written: 1, notWritten: 1, filledIn: 1, notFilledIn: 1 },
        });
        await expect(outcomesOf(id, "not_filled_in")).resolves.toMatchObject({
          rows: [
            {
              row: 2,
              happened: "Another person in Asym now uses this email address.",
              nextStep: "Check both people in the People list.",
            },
          ],
        });
        await expect(outcomesOf(id, "filled_in")).resolves.toMatchObject({
          rows: [
            {
              row: 3,
              happened: "Filled in",
              notes: [
                "Another person in Asym now uses this email address. Check both people in the People list.",
              ],
            },
          ],
        });
      });
    });

    describe("a household", () => {
      const households = () =>
        s.crm.asked.flatMap(({ port, request }) =>
          port === "addToHousehold"
            ? [[request.origin.row, request.household]]
            : [],
        );

      it("comes from a household ID that two people of the file share", async () => {
        people.know("Ana");

        await imported([
          { first_name: "Ana", household: "H1" },
          { first_name: "New", household: " H1 " },
        ]);

        expect(households()).toEqual([
          [2, { sourceId: "H1" }],
          [3, { sourceId: "H1" }],
        ]);
      });

      it("is never of one, and the results say so", async () => {
        people.know("Ana");

        const id = await imported([
          { first_name: "Ana", household: "H1", phone: "555-0199" },
          { first_name: "New", household: "H2" },
        ]);

        expect(households()).toEqual([]);

        for (const outcome of ["filled_in", "added"] as const) {
          const { rows } = await outcomesOf(id, outcome);
          expect(rows.map(({ notes }) => notes)).toEqual([
            [
              "This import brings no second person with this household ID, so it makes no household.",
            ],
          ]);
        }
      });

      it("counts two rows for the same person as one person", async () => {
        const ana = people.know("Ana");
        people.know("Annie");
        const { match } = s.answers;

        s.answers.match = (person) => {
          const answer = match?.(person) ?? { match: "none" };

          return answer.match === "matched"
            ? { ...answer, record: { id: ana, revision: "r1" } }
            : answer;
        };

        await imported([
          { first_name: "Ana", household: "H1", phone: "555-0199" },
          { first_name: "Annie", household: "H1", phone: "555-0198" },
        ]);
        expect(households()).toEqual([]);
      });

      it("comes from the Person 2 column", async () => {
        await imported([{ first_name: "New", second: "Bo" }]);
        expect(households()).toEqual([[2, { secondPerson: "Bo" }]]);
      });

      it("never comes from a shared address, email or name", async () => {
        const shared = {
          street: "Same Street 1",
          email: "family@example.org",
          employer: "Lindqvist",
        };

        await imported(
          [
            { first_name: "Bo", ...shared },
            { first_name: "Cy", ...shared },
          ],
          false,
        );
        expect(households()).toEqual([]);
      });
    });

    describe("restrictions and consent", () => {
      it("a restriction column only adds, for new and matched people", async () => {
        const ana = people.know("Ana");
        s.crm.personOf(ana).restrictions.add("earlier");

        await imported([
          { first_name: "Ana", no_mail: "yes" },
          { first_name: "Ben", no_mail: "no" },
          { first_name: "Cy", no_mail: "yes" },
        ]);

        expect([...s.crm.personOf(ana).restrictions]).toEqual([
          "earlier",
          "no_mail",
        ]);
        expect(
          s.crm.asked.map(({ port, request }) => [port, request.origin.row]),
        ).toEqual([
          ["restrictPerson", 2],
          ["restrictPerson", 4],
        ]);
      });

      it("a restriction that was refused shows on the row of the person who was added", async () => {
        s.crm.hooks.answer = ({ port }) =>
          port === "restrictPerson"
            ? { outcome: "refused", code: "owner_refused" }
            : undefined;

        const id = await imported([{ first_name: "New", no_mail: "yes" }]);

        await expect(stored(id)).resolves.toEqual([
          [2, "added", "owner_refused"],
        ]);
        await expect(view(id)).resolves.toMatchObject({
          status: { code: "needs_attention" },
        });
        await expect(outcomesOf(id, "added")).resolves.toMatchObject({
          rows: [
            {
              row: 2,
              happened: "Added",
              notes: [
                "We couldn't write everything in this row. Check this person in the People list.",
              ],
            },
          ],
        });
      });

      it("a restriction that is neither yes nor no needs fixing, and is never dropped", async () => {
        const { id } = await plan([
          { first_name: "Ana", no_mail: "maybe" },
          { first_name: "Ben", no_mail: "" },
        ]);

        await expect(groupsOf(id)).resolves.toEqual({
          needs_fixing: 1,
          new: 1,
        });
      });

      it("a do-not-contact person is written like anyone else, and flagged only for who may see them", async () => {
        const rows = [
          { first_name: "Ana", phone: "555-0199" },
          { first_name: "Ben", phone: "555-0198" },
        ];

        for (const { first_name: name } of rows) {
          people.know(name);
          people.askNoContact(name);
        }

        const id = await imported(rows);
        const counts = await view(id);
        people.hide("Ben");

        expect(detailsOf("Ana")).toHaveLength(1);
        await expect(outcomesOf(id, "filled_in")).resolves.toEqual({
          outcome: "found",
          rows: [
            {
              row: 2,
              happened: "Filled in",
              notes: [
                "This person asked not to be contacted. That stays as it is.",
              ],
            },
          ],
          nextAfterRow: undefined,
          notOpen: {
            rows: 1,
            label: "1 more row is about a person you can't open.",
          },
        });
        await expect(view(id)).resolves.toEqual(counts);
      });

      it("a dated opt-in is kept as evidence only, and nothing is sent", async () => {
        people.know("Ana");

        await imported([
          { first_name: "Ana", opted_in: "2021-04-01", list: "Newsletter" },
          { first_name: "New", opted_in: "2022-05-02", list: "Newsletter" },
        ]);

        expect(
          s.crm.asked.flatMap(({ port, request }) =>
            port === "keepOptInEvidence" ? [request.given] : [],
          ),
        ).toEqual([
          { field: "opted_in", value: "2021-04-01" },
          { field: "opted_in", value: "2022-05-02" },
        ]);
        expect(JSON.stringify(s.asked)).not.toContain("opted_in");
        expect(
          JSON.stringify(
            s.crm.asked.filter(({ port }) => port !== "keepOptInEvidence"),
          ),
        ).not.toContain("2021-04-01");
        expect(s.crm.outbox).toEqual([]);

        for (const { origin } of [
          ...s.asked,
          ...s.crm.asked.map(({ request }) => request),
        ]) {
          expect(origin.kind).toBe("import");
        }
      });

      it("a new person gets only what the row gives, and no default", async () => {
        await imported([
          { first_name: "New", employer: "", phone: "", list: "", no_mail: "" },
        ]);

        expect(s.asked.map(({ values }) => values)).toEqual([
          [{ field: "first_name", value: "New" }],
        ]);
        expect(s.crm.asked).toEqual([]);
      });
    });

    describe("a part that is done again", () => {
      const ROWS: readonly Row[] = [
        {
          first_name: "Ana",
          phone: "555-0199",
          street: "New Street 1",
          tag: "Volunteer",
          household: "H1",
          no_mail: "yes",
          opted_in: "2021-04-01",
        },
        { first_name: "New", household: "H1" },
      ];

      it("adds nothing twice when the people were written and the outcome wasn't recorded", async () => {
        const ana = people.know("Ana");
        const { id } = await plan(ROWS, false);

        await expect(
          run(id, failingOnce(world.work, "record_import_outcomes", "before")),
        ).rejects.toThrow(/./);
        await expect(stored(id)).resolves.toEqual([]);

        const written = structuredClone(s.crm.personOf(ana));
        expect(written.details).toHaveLength(3);
        const calls = s.crm.asked.length;

        await recoverImport(world, s.planBox);
        await drain(world.work, jobOf(), s.planBox);

        expect(s.crm.personOf(ana)).toEqual(written);
        expect(s.crm.asked.slice(calls)).toEqual(s.crm.asked.slice(0, calls));
        await expect(stored(id)).resolves.toEqual([
          [2, "filled_in", null],
          [3, "added", null],
        ]);
      });

      it("gives each write of a row its own identity from the import, the plan and the row", async () => {
        people.know("Ana");
        const id = await imported(ROWS, false);
        const identities = s.crm.asked.map(({ request }) => request.identity);

        expect(new Set(identities).size).toBe(identities.length);

        for (const identity of identities) {
          expect(identity).toMatch(
            new RegExp(`^import/${id}/plan/1/row/[23](/|$)`),
          );
        }
      });
    });

    describe("without the right", () => {
      it("records what was written, and leaves the row that was refused undecided", async () => {
        people.know("Ana");
        people.know("Ben");

        const { id } = await plan([
          { first_name: "Ana", phone: "555-0199", opted_in: "2021-04-01" },
          { first_name: "Ben", phone: "555-0198" },
        ]);

        s.crm.hooks.answer = ({ port }) =>
          port === "keepOptInEvidence"
            ? { outcome: "authority_lost" }
            : undefined;

        await expect(run(id)).resolves.toMatchObject([
          { outcome: "stopped", reason: "authority_lost" },
        ]);
        await expect(stored(id)).resolves.toEqual([
          [2, "filled_in", "row_unfinished"],
        ]);
        expect(detailsOf("Ben")).toEqual([]);
      });

      it("keeps the filled-in row when the assignment ends before its outcome is recorded", async () => {
        people.know("Ana");

        const { id } = await plan([
          { first_name: "Ana", phone: "555-0199" },
          { first_name: "Ben" },
        ]);

        s.answers.next = () => ({ outcome: "refused", code: "owner_refused" });

        const work: WorkflowWorld = {
          ...world.work,
          rpc: async (name, args) => {
            if (name === "record_import_outcomes") {
              await world.endAssignment(world.A);
            }

            return await world.work.rpc(name, args);
          },
        };

        await run(id, work);
        await expect(stored(id)).resolves.toEqual([[2, "filled_in", null]]);
      });
    });

    it("says nothing of a person in what it reports", async () => {
      people.know("Ana");
      await imported([
        { first_name: "Ana", phone: "555-0199", tag: "Volunteer" },
      ]);

      const reported = JSON.stringify([telemetry, s.planBox.events]);

      for (const value of ["Ana", "555-0199", "Volunteer", idOf("Ana")]) {
        expect(reported).not.toContain(value);
      }
    });
  });
}

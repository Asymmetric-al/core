import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import type { RowOutcome } from "../../../../packages/api/src/admin/imports-migration/import-records";
import { PEOPLE_FIELD_KINDS } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { PeopleFieldKind } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { recordedTelemetry } from "../issue-2545/harness";
import { drain } from "../issue-2547/harness";
import type { World as WorkflowWorld } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  confirmHeader,
  readImport,
  saved,
  stage,
  target,
  toColumns,
  turnOn,
  pressConfirm,
  upload,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { recoverImport } from "../issue-2557/job-scenarios";
import { fieldFilled } from "../issue-2586/receipts";
import { csv, FIELDS, idOf, knownPeople, PHONE_RULES } from "./known-people";

const A_DAY: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/);

const answerSchema = z.record(z.string(), z.json());

const chunkSchema = z
  .object({
    rows: z.array(
      z
        .object({
          changes: z.array(z.object({ field: z.string() }).catchall(z.json())),
        })
        .catchall(z.json()),
    ),
  })
  .catchall(z.json());

type Row = Readonly<Record<string, string>>;

const another = <Known extends object>(known: Known, other: Row): Known => ({
  ...known,
  ...other,
});

const ANOTHER_REFUSAL = another(
  { outcome: "refused", code: "owner_refused" } as const,
  { code: "person_erased" },
);

const ANOTHER_ANSWER = another({ did: "owner_refused" } as const, {
  did: "person_erased",
});

const SAYS_YES_OR_NO: ReadonlySet<PeopleFieldKind> = new Set([
  "makes_current",
  "makes_primary",
  "restriction",
  "yes_no",
]);

const HOLDS_NUMBERS: ReadonlySet<PeopleFieldKind> = new Set([
  "date",
  "household_id",
  "opt_in_date",
  "phone",
  "postal_code",
  "source_id",
]);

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
      await pressConfirm(s, importId, { planRevision });

    const jobOf = (owners = s.owners) =>
      createPeopleImportJob({
        owners,
        access: s.ports.access,
        registry: REGISTRY,
        telemetry: telemetry.ports,
      });

    const run = async (
      importId: string,
      work = world.work,
      owners = s.owners,
      planRevision = 1,
    ) => {
      const confirmed = await confirm(importId, planRevision);

      if (confirmed.outcome === "refused" || confirmed.job === undefined) {
        throw new Error("Confirm gave no job");
      }

      await sendJob(confirmed.job, s.planBox.dispatcher);

      return await drain(work, jobOf(owners), s.planBox);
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

      it("is never stored as left without an email that nobody else in the file has", async () => {
        people.know("Ana");

        const { id } = await plan([
          { first_name: "Ana", email: "ana@example.org", phone: "555-0199" },
        ]);

        const answers: unknown[] = [];

        await run(id, {
          ...world.work,
          rpc: async (name, args) => {
            if (name === "record_import_outcomes") {
              const outcomes = z.array(answerSchema).parse(args.p_outcomes);

              answers.push(
                await world.work.rpc(name, {
                  ...args,
                  p_outcomes: outcomes.map((row) => ({
                    ...row,
                    left_out_fields: ["email"],
                  })),
                }),
              );
            }

            return await world.work.rpc(name, args);
          },
        });

        expect(answers).toMatchObject([{ code: "22023" }]);
        await expect(stored(id)).resolves.toEqual([[2, "filled_in", null]]);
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

      it.each([
        [
          "both are new",
          ["phone", "phone_2"],
          [
            ["phone", true],
            ["phone_2", false],
          ],
          [
            "Becomes the main one. What is in Asym now stays beside it.",
            undefined,
          ],
        ],
        [
          "the first is there already",
          ["phone_2"],
          [["phone_2", false]],
          [undefined],
        ],
      ])(
        "gets only the first phone of the row as the new main phone when %s",
        async (_, wanted, expected, notes) => {
          people.know("Ana", { phone: "555-0100" });
          s.offer([
            ...FIELDS,
            {
              key: "phone_2",
              label: "Phone 2",
              kind: "phone",
              partOf: "phone",
              cardinality: "multiple",
              required: false,
            },
          ]);

          s.answers.validate = ({ values }) => ({
            outcome: "accepted",
            changes: values.flatMap(({ field, value }) =>
              wanted.includes(field)
                ? [{ field, kept: false, result: value }]
                : [],
            ),
          });

          const { file, columns } = csv([
            { first_name: "Ana", phone: "555-0199", phone_first: "yes" },
          ]);

          const { id } = await checkRows(
            s,
            target(
              saved(
                await s.commands.confirmColumns(s.caller(), {
                  ...target(
                    await toColumns(
                      s,
                      file
                        .split("\n")
                        .map((line, index) =>
                          [line, index === 0 ? "Phone 2" : "555-0198"].join(
                            ",",
                          ),
                        )
                        .join("\n"),
                      1,
                    ),
                  ),
                  columns: [
                    ...columns,
                    {
                      column: columns.length + 1,
                      field: "phone_2",
                      ...PHONE_RULES,
                    },
                  ],
                }),
              ),
            ),
          );

          const { rows } = await rowsIn(id, "fill_in");

          expect(rows[0]?.changes?.map(({ note }) => note)).toEqual(notes);

          await run(id);
          expect(
            detailsOf("Ana")
              .slice(1)
              .map(({ field, isPrimary }) => [field, isPrimary]),
          ).toEqual(expected);
        },
      );

      it("isn't recorded when the owner answers about other fields than it was asked", async () => {
        people.know("Ana");
        const { id } = await plan([{ first_name: "Ana", phone: "555-0199" }]);
        const { fillInPerson } = s.owners;

        const owners = {
          ...s.owners,
          fillInPerson: async (request: Parameters<typeof fillInPerson>[0]) => {
            await fillInPerson(request);

            return {
              outcome: "answered" as const,
              bindingSaved: false,
              fields: [{ field: "employer", did: "added" as const }],
              effects: [fieldFilled(request.record.id, "employer")],
            };
          },
        };

        await expect(run(id, world.work, owners)).rejects.toThrow(/./);
        await expect(stored(id)).resolves.toEqual([]);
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

      it("sees in the review which new detail becomes the main one", async () => {
        for (const name of ["Ana", "Ben", "Cy"]) {
          people.know(name, {
            phone: "555-0100",
            email: `${name}@example.org`,
          });
        }

        const { id } = await plan([
          { first_name: "Ana", phone: "555-0199", phone_first: "yes" },
          { first_name: "Ben", phone: "555-0198", phone_first: "no" },
          { first_name: "Cy", email: "cy@new.example.org", phone_first: "yes" },
        ]);

        const { rows } = await rowsIn(id, "fill_in");

        expect(
          rows.map(({ changes }) => changes?.map(({ note }) => note)),
        ).toEqual([
          ["Becomes the main one. What is in Asym now stays beside it."],
          ["Will be added beside what is in Asym now."],
          ["Will be added beside what is in Asym now."],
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
            endsOn: A_DAY,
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

      const checkAgain = async (
        rows: readonly Row[],
        first: Parameters<typeof target>[0],
        addressService: boolean,
      ) => {
        const { columns } = csv(rows);

        return await checkRows(
          s,
          target(
            saved(
              await s.commands.confirmColumns(s.caller(), {
                ...target(first),
                columns,
                addressService,
              }),
            ),
          ),
        );
      };

      const holdEmail = () => {
        const holder = people.know("Holder");
        s.crm.emails.set("ana@example.org", holder);
      };

      const decide = async (
        importId: string,
        planRevision: number,
        choice: string,
      ) =>
        saved(
          await s.commands.decideRow(s.caller(), {
            operationId: randomUUID(),
            importId,
            planRevision,
            row: 2,
            choice,
            seenDecision: null,
          }),
        );

      it("asks again about a row that was already decided when the answer about its source changes", async () => {
        holdEmail();

        const rows = [
          row("New", { email: "ana@example.org" }),
          { first_name: "Plain", email: "plain@example.org" },
        ];

        const first = await plan(rows, false);
        const decided = await decide(first.id, 1, "use_match");
        expect(decided.plan?.groups.needs_decision).toBe(0);

        const again = await checkAgain(rows, decided, true);
        expect(again.plan?.groups.needs_decision).toBe(1);
        await expect(confirm(first.id, 2)).resolves.toEqual(
          refused("rows_need_decision"),
        );
        await decide(first.id, 2, "use_match");
        await expect(confirm(first.id, 2)).resolves.toMatchObject({
          outcome: "recorded",
        });
      });

      it("keeps a decision about a row without an address when the answer changes", async () => {
        holdEmail();

        const rows = [
          { first_name: "New", email: "ana@example.org" },
          row("Bo"),
        ];

        const first = await plan(rows, true);
        const decided = await decide(first.id, 1, "use_match");
        const again = await checkAgain(rows, decided, false);
        expect(again.plan?.groups).toMatchObject({
          needs_decision: 0,
          new: 1,
        });
      });

      it("shows both reasons when its row also waits for another one", async () => {
        holdEmail();

        const { id } = await plan(
          [
            row("New", { email: "ana@example.org" }),
            { first_name: "Plain", email: "ana@example.org" },
            row("Bo"),
          ],
          true,
        );

        const found = await rowsIn(id, "needs_decision");

        expect(
          found.rows.map(({ reason, address }) => [
            reason?.code,
            address?.happened,
          ]),
        ).toEqual([
          [
            "email_in_use",
            "This address comes from a change-of-address service.",
          ],
          ["email_in_use", undefined],
          ["address_from_service", undefined],
        ]);
        expect(
          found.reasons?.map(({ code, rows, address }) => [
            code,
            rows,
            address,
          ]),
        ).toEqual([
          [
            "email_in_use",
            2,
            "1 of these rows also has an address from a change-of-address service.",
          ],
          ["address_from_service", 1, undefined],
        ]);
      });

      it("is written whole when only a part of it changed", async () => {
        const ana = people.know("Ana");
        const { validate } = s.answers;

        s.answers.validate = (person) =>
          person.record === undefined
            ? (validate?.(person) ?? { outcome: "accepted", changes: [] })
            : {
                outcome: "accepted",
                changes: [{ field: "street", kept: false, result: "New" }],
              };

        await imported([row("Ana")], false);
        expect(s.crm.personOf(ana).details).toEqual([
          { field: "address", values: ["Ana Street 1", "10115"] },
        ]);
      });

      it("needs fixing when the row doesn't say clearly if it is the current one", async () => {
        people.know("Ana");

        const { id } = await plan(
          [row("Ana", { current: "perhaps" }), row("Bo", { current: "yes" })],
          false,
        );

        await expect(groupsOf(id)).resolves.toEqual({
          needs_fixing: 1,
          new: 1,
        });
      });

      it("ends the one before on the day of Confirm, also when the part runs later", async () => {
        people.know("Ana", { street: "Old Road 9" });
        const { id } = await plan([row("Ana", { current: "yes" })], false);

        const work: WorkflowWorld = {
          ...world.work,
          rpc: async (name, args) => {
            const answer = await world.work.rpc(name, args);

            return name === "read_import_chunk" && "data" in answer
              ? {
                  ...answer,
                  data: {
                    ...answerSchema.parse(answer.data),
                    confirmed_on: "2020-02-03",
                  },
                }
              : answer;
          },
        };

        await run(id, work);
        expect(detailsOf("Ana")[0]).toMatchObject({ endsOn: "2020-02-03" });
      });

      it("isn't checked while the question about its source has no answer", async () => {
        const { file, columns } = csv([{ first_name: "Ana", tag: "Choir" }]);
        const mapped = await toColumns(s, file, 1);

        const confirmed = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(mapped),
            columns,
          }),
        );

        s.offer(
          FIELDS.map((field) =>
            field.key === "tag" ? { ...field, kind: "address" } : field,
          ),
        );

        const checked = await checkRows(s, target(confirmed));
        expect(checked.plan).toBeUndefined();
        await expect(view(mapped.id)).resolves.toMatchObject({
          check: { state: "stopped" },
        });
        expect(s.crm.asked).toEqual([]);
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
        await expect(run(id)).resolves.toMatchObject([
          { result: { added: 1, notAdded: 0, filledIn: 0, kept: 1 } },
        ]);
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

    describe("what staff made main or current, or moved, since the check", () => {
      it("stays the main phone, and the new one is added beside it", async () => {
        const ana = people.know("Ana", { phone: "555-0100" });

        const { id } = await plan([
          { first_name: "Ana", phone: "555-0199", phone_first: "yes" },
        ]);

        s.crm.staffSets(ana, "main", "phone", "555-0150");
        await run(id);

        expect(
          detailsOf("Ana").map(({ values, isPrimary }) => [
            values[0],
            isPrimary,
          ]),
        ).toEqual([
          ["555-0100", false],
          ["555-0150", true],
          ["555-0199", false],
        ]);
        await expect(stored(id)).resolves.toEqual([[2, "kept", null]]);
        await expect(outcomesOf(id, "kept")).resolves.toMatchObject({
          rows: [{ row: 2, happened: "Changed in Asym since: kept" }],
        });
      });

      it("stays the current address, and the new one is added beside it", async () => {
        const ana = people.know("Ana");

        const { id } = await plan(
          [{ first_name: "Ana", street: "New Street 1", current: "yes" }],
          false,
        );

        s.crm.staffSets(ana, "current", "address", "Staff Road 3");
        await run(id);

        expect(detailsOf("Ana")).toEqual([
          { field: "address", values: ["Staff Road 3"], isPrimary: false },
          { field: "address", values: ["New Street 1"] },
        ]);
        await expect(stored(id)).resolves.toEqual([[2, "kept", null]]);
      });

      it("stays the household they were moved to", async () => {
        const ana = people.know("Ana");
        people.know("Ben");

        const { id } = await plan([
          { first_name: "Ana", household: "H1" },
          { first_name: "Ben", household: "H1" },
        ]);

        s.crm.staffSets(ana, "household", "", "by staff");
        await run(id);

        expect([...s.crm.personOf(ana).households]).toEqual(["by staff"]);
        await expect(stored(id)).resolves.toEqual([
          [2, "kept", null],
          [3, "filled_in", null],
        ]);
        expect(
          s.crm.asked.map(({ request }) =>
            "revision" in request ? request.revision : undefined,
          ),
        ).toEqual(["r1", "r1"]);
      });

      it("counts and lists a row once", async () => {
        people.know("Ana", { employer: "Southside" });
        people.know("Ben", { employer: "Southside" });
        people.know("Cy", { employer: "Southside" });

        const { id } = await plan([
          { first_name: "Ana", employer: "North", email: "ana@example.org" },
          { first_name: "Ben", employer: "North", email: "" },
          { first_name: "Cy", employer: "North", email: "cy@example.org" },
        ]);

        await expect(view(id)).resolves.toMatchObject({
          plan: { groups: { kept: 3 } },
          outcomes: { allKept: 1 },
        });
        await expect(outcomesOf(id, "kept")).resolves.toMatchObject({
          rows: [{ row: 3 }],
        });

        s.crm.emails.set("ana@example.org", randomUUID());
        await run(id);

        await expect(stored(id)).resolves.toEqual([
          [2, "not_filled_in", "email_taken"],
          [4, "kept", null],
        ]);
        await expect(view(id)).resolves.toMatchObject({
          outcomes: { notFilledIn: 1, kept: 1, allKept: 2 },
        });

        const kept = await outcomesOf(id, "kept");
        expect(kept.rows.map(({ row }) => row)).toEqual([3, 4]);
        expect(kept.notOpen).toBeUndefined();

        people.hide("Ana");
        await expect(outcomesOf(id, "kept")).resolves.toMatchObject({
          rows: [{ row: 3 }, { row: 4 }],
          notOpen: undefined,
        });
        await expect(outcomesOf(id, "not_filled_in")).resolves.toMatchObject({
          rows: [],
          notOpen: { rows: 1 },
        });
      });
    });

    describe("a row that brings nothing new", () => {
      it("has nothing to fill in when only its main phone is marked", async () => {
        people.know("Ana", { phone: "555-0199" });

        s.answers.validate = () => ({
          outcome: "accepted",
          changes: [{ field: "phone_first", kept: false, result: "yes" }],
        });

        const { id } = await plan([
          { first_name: "Ana", phone: "555-0199", phone_first: "yes" },
        ]);

        await expect(groupsOf(id)).resolves.toEqual({ no_change: 1 });
      });

      it("has nothing to fill in when nobody shares its household ID", async () => {
        people.know("Ana");

        const { id } = await plan([
          { first_name: "Ana", household: "H1" },
          { first_name: "New", household: "H2" },
        ]);

        await expect(groupsOf(id)).resolves.toEqual({ no_change: 1, new: 1 });
        const { rows } = await rowsIn(id, "no_change");
        expect(rows[0]?.notice).toBe(
          "This import brings no second person with this household ID, so it makes no household.",
        );
      });

      it("gets the same detail once from two rows, and the second row says why", async () => {
        people.know("Ana");
        const same = { first_name: "Ana", phone: "555-0199" };
        const id = await imported([same, same]);

        expect(detailsOf("Ana")).toHaveLength(1);
        await expect(stored(id)).resolves.toEqual([
          [2, "filled_in", null],
          [3, "not_filled_in", "nothing_written"],
        ]);
        await expect(view(id)).resolves.toMatchObject({
          status: { code: "needs_attention" },
        });
        await expect(outcomesOf(id, "not_filled_in")).resolves.toMatchObject({
          rows: [{ row: 3, happened: "Nothing to fill in." }],
        });
      });

      it("does not treat a receipt for an unchanged detail as a partial save on retry", async () => {
        people.know("Ana");
        const same = { first_name: "Ana", phone: "555-0199" };
        const { id } = await plan([same, same, { first_name: "Ben" }]);
        await expect(
          run(id, failingOnce(world.work, "read_import_chunk", "after")),
        ).rejects.toThrow();
        await recoverImport(world, s.planBox);
        await drain(world.work, jobOf(), s.planBox);

        await expect(stored(id)).resolves.toEqual([
          [2, "filled_in", null],
          [3, "not_filled_in", "nothing_written"],
          [4, "added", null],
        ]);
        expect(detailsOf("Ana")).toHaveLength(1);
      });

      it("says so when the other member of its household is left out before Confirm", async () => {
        people.know("Ana");
        s.crm.emails.set("bo@example.org", people.know("Holder"));

        const { id } = await plan([
          { first_name: "Ana", household: "H1" },
          { first_name: "Bo", household: "H1", email: "bo@example.org" },
        ]);

        saved(
          await s.commands.decideRow(s.caller(), {
            operationId: randomUUID(),
            importId: id,
            planRevision: 1,
            row: 3,
            choice: "leave_out",
            seenDecision: null,
          }),
        );
        await run(id);

        expect(s.crm.asked).toEqual([]);
        await expect(stored(id)).resolves.toEqual([
          [2, "not_filled_in", "nothing_written"],
        ]);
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

      const takenAfterCheck = async () => {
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

        return id;
      };

      const expectImportContinued = async (id: string) => {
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
      };

      it("that was taken after the check is recorded on its row, and the import goes on", async () => {
        const id = await takenAfterCheck();
        await expect(run(id)).resolves.toMatchObject([
          { result: { added: 1, notAdded: 2, filledIn: 1, kept: 0 } },
        ]);
        await expectImportContinued(id);
      });

      it("records a refusal on retry after a lost handout and continues through the file", async () => {
        const id = await takenAfterCheck();
        await expect(
          run(id, failingOnce(world.work, "read_import_chunk", "after")),
        ).rejects.toThrow();
        expect(s.crm.asked).toEqual([]);
        expect(s.asked).toEqual([]);

        await recoverImport(world, s.planBox);
        await drain(world.work, jobOf(), s.planBox);
        await expectImportContinued(id);
        await expect(readImport(s, id)).resolves.toMatchObject({
          partSaved: false,
          stopped: undefined,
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

      it("is no news for somebody who may not see what the file says", async () => {
        const id = await imported([{ first_name: "New", household: "H2" }]);
        s.take("imports.prepare");
        s.take("imports.run");

        await expect(outcomesOf(id, "added")).resolves.toMatchObject({
          rows: [{ row: 2, happened: "Added", notes: [] }],
        });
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

      it.each([
        ["nothing else that is new", [], "no_change"],
        [
          "a value that stays as it is",
          [{ field: "employer", kept: true }],
          "kept",
        ],
      ] as const)(
        "counts a person whose own row has %s",
        async (_, changes, group) => {
          const ana = people.know("Ana");
          const { validate } = s.answers;

          s.answers.validate = (person) =>
            person.record?.id === ana
              ? { outcome: "accepted", changes }
              : (validate?.(person) ?? { outcome: "accepted", changes: [] });

          const { id } = await plan([
            { first_name: "Ana", employer: "North", household: "H1" },
            { first_name: "New", employer: "", household: "H1" },
          ]);

          await expect(groupsOf(id)).resolves.toEqual({ [group]: 1, new: 1 });
          await run(id);
          expect(households()).toEqual([[3, { sourceId: "H1" }]]);
        },
      );

      it("counts nobody who was only in an earlier file of the import", async () => {
        const first = await plan([
          { first_name: "Bo", household: "H1" },
          { first_name: "Cy", household: "H1" },
        ]);

        const { file, columns } = csv([{ first_name: "Bo", household: "H1" }]);

        const replaced = saved(
          await upload(s, await readImport(s, first.id), file),
        );

        const mapped = saved(await confirmHeader(s, replaced, 1));

        const confirmed = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(mapped),
            columns,
          }),
        );

        await checkRows(s, target(confirmed));
        await run(first.id, world.work, s.owners, 2);
        expect(s.people.size).toBe(1);
        expect(households()).toEqual([]);
      });

      it("doesn't count a row that was left out or is held", async () => {
        people.know("Ana");
        const held = people.know("Heldy");
        s.crm.emails.set("bo@example.org", people.know("Holder"));

        s.answers.staff = (id) => id === held;

        const { id } = await plan([
          { first_name: "Ana", household: "H1", phone: "555-0199" },
          { first_name: "Heldy", household: "H1", phone: "555-0198" },
          { first_name: "Bo", household: "H1", email: "bo@example.org" },
        ]);

        saved(
          await s.commands.decideRow(s.caller(), {
            operationId: randomUUID(),
            importId: id,
            planRevision: 1,
            row: 4,
            choice: "leave_out",
            seenDecision: null,
          }),
        );
        await run(id);
        expect(households()).toEqual([]);
        await expect(groupsOf(id)).resolves.toMatchObject({
          held: 1,
          left_out: 1,
        });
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

        const { id } = await plan(
          [
            { first_name: "Bo", ...shared },
            { first_name: "Cy", ...shared },
          ],
          false,
        );

        const waiting = await rowsIn(id, "needs_decision");
        saved(
          await s.commands.decideHolder(s.caller(), {
            importId: id,
            planRevision: 1,
            row: 2,
            operationId: randomUUID(),
            seenAddress: waiting.rows[0]?.sharedAddress?.seen ?? 0,
            keepsAddress: true,
          }),
        );
        await run(id);
        expect(s.people.size).toBe(2);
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
        ).toEqual([["restrictPerson", 2]]);
        expect(
          s.asked.map(({ origin, restrictions }) => [origin.row, restrictions]),
        ).toEqual([
          [3, []],
          [4, ["no_mail"]],
        ]);
      });

      it("a restriction of a matched person comes first, and without the right nothing follows it", async () => {
        people.know("Ana");
        people.know("Ben");

        const { id } = await plan([
          { first_name: "Ana", phone: "555-0199", no_mail: "yes" },
          { first_name: "Ben", phone: "555-0198", no_mail: "yes" },
        ]);

        s.crm.hooks.answer = ({ port, request }) =>
          port === "restrictPerson" && request.origin.row === 3
            ? { outcome: "authority_lost" }
            : undefined;

        await expect(run(id)).resolves.toMatchObject([
          { outcome: "stopped", reason: "authority_lost" },
        ]);
        expect(
          s.crm.asked.map(({ port, request }) => [port, request.origin.row]),
        ).toEqual([
          ["restrictPerson", 2],
          ["fillInPerson", 2],
          ["restrictPerson", 3],
        ]);
        expect(detailsOf("Ben")).toEqual([]);
        await expect(stored(id)).resolves.toEqual([[2, "filled_in", null]]);
      });

      it.each([
        ["says nothing about it", []],
        [
          "says it would stay as it is",
          [{ field: "no_mail", kept: true as const }],
        ],
      ])(
        "a restriction of a matched person is sent when the check %s",
        async (_, changes) => {
          const ana = people.know("Ana");
          s.answers.validate = () => ({ outcome: "accepted", changes });

          const id = await imported([{ first_name: "Ana", no_mail: "yes" }]);

          expect([...s.crm.personOf(ana).restrictions]).toEqual(["no_mail"]);
          await expect(stored(id)).resolves.toEqual([[2, "filled_in", null]]);
        },
      );

      it("a new person isn't added when their restriction can't be saved, and the row says so", async () => {
        s.answers.next = ({ restrictions }) =>
          restrictions.length > 0
            ? { outcome: "refused", code: "restriction_not_saved" }
            : undefined;

        const id = await imported([{ first_name: "New", no_mail: "yes" }]);

        await expect(stored(id)).resolves.toEqual([
          [2, "not_added", "restriction_not_saved"],
        ]);
        await expect(view(id)).resolves.toMatchObject({
          status: { code: "needs_attention" },
        });
        await expect(outcomesOf(id, "not_added")).resolves.toMatchObject({
          rows: [
            {
              row: 2,
              happened:
                "We didn't add this person, because we couldn't save that they don't want to be contacted.",
            },
          ],
        });
      });

      it("a new person never waits for their restriction in another call", async () => {
        const id = await imported([
          { first_name: "New", no_mail: "yes", opted_in: "2021-04-01" },
        ]);

        expect(s.asked.map(({ restrictions }) => restrictions)).toEqual([
          ["no_mail"],
        ]);
        expect(s.crm.asked.map(({ port }) => port)).toEqual([
          "keepOptInEvidence",
        ]);
        await expect(stored(id)).resolves.toEqual([[2, "added", null]]);
      });

      it("nothing else of a matched person's row is written when their restriction can't be saved", async () => {
        people.know("Ana");
        people.know("Ben", { employer: "Southside" });
        s.crm.hooks.answer = ({ port }) =>
          port === "restrictPerson"
            ? { outcome: "refused", code: "owner_refused" }
            : undefined;

        const row = {
          phone: "555-0199",
          list: "Newsletter",
          household: "H1",
          opted_in: "2021-04-01",
          no_mail: "yes",
        };

        const id = await imported([
          { first_name: "Ana", ...row },
          { first_name: "Ben", employer: "Northside", ...row },
        ]);

        expect(s.crm.asked.map(({ port }) => port)).toEqual([
          "restrictPerson",
          "restrictPerson",
        ]);
        expect(detailsOf("Ana")).toEqual([]);
        await expect(stored(id)).resolves.toEqual([
          [2, "not_filled_in", "restriction_not_saved"],
          [3, "not_filled_in", "restriction_not_saved"],
        ]);
        await expect(view(id)).resolves.toMatchObject({
          status: { code: "needs_attention" },
          outcomes: { filledIn: 0, notFilledIn: 2 },
        });

        const words = {
          happened:
            "We couldn't save that this person doesn't want to be contacted, so we changed nothing.",
          nextStep: "Save it on their record in the People list.",
        };

        await expect(outcomesOf(id, "not_filled_in")).resolves.toMatchObject({
          rows: [
            { row: 2, ...words },
            { row: 3, ...words },
          ],
        });
      });

      it.each([
        ["no_mail", "no_contact"],
        ["no_contact", "no_mail"],
      ])(
        "says what was saved when only one of two restrictions was: %s refused",
        async (refusedOne, savedOne) => {
          const ana = people.know("Ana");
          s.crm.hooks.answer = ({ port, request }) =>
            port === "restrictPerson" && request.restriction === refusedOne
              ? { outcome: "refused", code: "restriction_not_saved" }
              : undefined;

          const id = await imported([
            {
              first_name: "Ana",
              phone: "555-0199",
              no_mail: "yes",
              no_contact: "yes",
            },
          ]);

          expect([...s.crm.personOf(ana).restrictions]).toEqual([savedOne]);
          expect(detailsOf("Ana")).toEqual([]);
          await expect(stored(id)).resolves.toEqual([
            [2, "not_filled_in", "restriction_partly_saved"],
          ]);
          expect((await view(id)).reversalDeadline).toBeTruthy();
          await expect(outcomesOf(id, "not_filled_in")).resolves.toMatchObject({
            rows: [
              {
                row: 2,
                happened:
                  "We could save only a part of how this person doesn't want to be contacted. We changed nothing else.",
                nextStep: "Save the rest on their record in the People list.",
              },
            ],
          });
        },
      );

      it("a person who was merged or archived since the check is refused, and gets nothing", async () => {
        const ana = people.know("Ana");

        const { id } = await plan([
          { first_name: "Ana", phone: "555-0199", no_mail: "yes" },
        ]);

        s.crm.gone.add(ana);
        await run(id);

        expect(s.crm.personOf(ana)).toMatchObject({
          details: [],
          restrictions: new Set(),
        });
        await expect(stored(id)).resolves.toEqual([
          [2, "not_filled_in", "changed_since_check"],
        ]);
        await expect(outcomesOf(id, "not_filled_in")).resolves.toMatchObject({
          rows: [
            {
              notes: ["Your file says yes under No mail. We didn't save that."],
            },
          ],
        });
      });

      it.each([
        ["restrictPerson", { no_mail: "yes" }],
        ["fillInPerson", { phone: "555-0199" }],
        ["keepOptInEvidence", {}],
      ] as const)(
        "an answer of %s we don't know reads as a change since the check, and nothing else is written",
        async (port, cells) => {
          const ana = people.know("Ana");

          s.crm.hooks.answer = (asked) =>
            asked.port === port ? ANOTHER_REFUSAL : undefined;

          const id = await imported([
            {
              first_name: "Ana",
              opted_in: "2021-04-01",
              household: "H1",
              second: "Bo",
              ...cells,
            },
          ]);

          expect(s.crm.asked.map((asked) => asked.port)).toEqual([port]);
          expect(s.crm.personOf(ana)).toMatchObject({
            details: [],
            evidence: [],
            restrictions: new Set(),
            households: new Set(),
          });
          await expect(stored(id)).resolves.toEqual([
            [2, "not_filled_in", "changed_since_check"],
          ]);
        },
      );

      it("an answer of addToHousehold we don't know reads as a change since the check", async () => {
        people.know("Ana");

        s.crm.hooks.answer = ({ port }) =>
          port === "addToHousehold" ? ANOTHER_REFUSAL : undefined;

        const id = await imported([
          { first_name: "Ana", household: "H1", second: "Bo" },
        ]);

        await expect(stored(id)).resolves.toEqual([
          [2, "not_filled_in", "changed_since_check"],
        ]);
      });

      it("a new person whose opt-in evidence is refused as a change since the check gets no household", async () => {
        s.crm.hooks.answer = ({ port }) =>
          port === "keepOptInEvidence" ? ANOTHER_REFUSAL : undefined;

        const id = await imported([
          {
            first_name: "New",
            opted_in: "2021-04-01",
            household: "H1",
            second: "Bo",
          },
        ]);

        expect(s.crm.asked.map(({ port }) => port)).toEqual([
          "keepOptInEvidence",
        ]);
        await expect(stored(id)).resolves.toEqual([
          [2, "added", "changed_since_check"],
        ]);
      });

      it("a change since the check ends the row after a field that was refused for another reason", async () => {
        people.know("Ana");

        s.crm.hooks.answer = ({ port }) =>
          port === "keepOptInEvidence" ? ANOTHER_REFUSAL : undefined;

        const { id } = await plan([
          {
            first_name: "Ana",
            phone: "555-0199",
            opted_in: "2021-04-01",
            household: "H1",
            second: "Bo",
          },
        ]);

        await run(id, world.work, {
          ...s.owners,
          fillInPerson: async () =>
            await Promise.resolve({
              outcome: "answered",
              bindingSaved: false,
              fields: [{ field: "phone", did: "value_not_accepted" }],
              effects: [],
            }),
        });

        expect(s.crm.asked.map(({ port }) => port)).toEqual([
          "keepOptInEvidence",
        ]);
        await expect(stored(id)).resolves.toEqual([
          [2, "not_filled_in", "value_not_accepted"],
        ]);
      });

      it("a field that is kept doesn't hold back the rest of the row", async () => {
        const ana = people.know("Ana");

        const { id } = await plan([
          {
            first_name: "Ana",
            employer: "Northside",
            opted_in: "2021-04-01",
            household: "H1",
            second: "Bo",
          },
        ]);

        s.crm.edit(ana, "employer", "Staff entry");
        await run(id);

        expect(s.crm.asked.map(({ port }) => port)).toEqual([
          "fillInPerson",
          "keepOptInEvidence",
          "addToHousehold",
        ]);
        await expect(stored(id)).resolves.toEqual([[2, "kept", null]]);
      });

      it("an answer about one field we don't know reads as a change since the check, and nothing follows it", async () => {
        people.know("Ana");

        const { id } = await plan([
          {
            first_name: "Ana",
            phone: "555-0199",
            opted_in: "2021-04-01",
            household: "H1",
            second: "Bo",
          },
        ]);

        await run(id, world.work, {
          ...s.owners,
          fillInPerson: async () =>
            await Promise.resolve({
              outcome: "answered",
              bindingSaved: false,
              fields: [{ field: "phone", ...ANOTHER_ANSWER }],
              effects: [],
            }),
        });

        expect(s.crm.asked).toEqual([]);

        await expect(stored(id)).resolves.toEqual([
          [2, "not_filled_in", "changed_since_check"],
        ]);
      });

      it.each(["changed_since_check", "email_taken"] as const)(
        "a new person refused as %s has a note about their restriction, only for who may see the file",
        async (code) => {
          s.answers.next = () => ({ outcome: "refused", code });

          const id = await imported([
            { first_name: "Bo", no_mail: "yes", no_contact: "x" },
            { first_name: "Cy", no_mail: "yes", no_contact: "no" },
            { first_name: "Di", no_mail: "no" },
          ]);

          const notes = async () => {
            const { rows } = await outcomesOf(id, "not_added");

            return rows.map((row) => row.notes);
          };

          await expect(notes()).resolves.toEqual([
            [
              "Your file says yes under No mail and No contact. We didn't save that.",
            ],
            ["Your file says yes under No mail. We didn't save that."],
            [],
          ]);

          s.take("imports.prepare");
          await expect(notes()).resolves.toEqual([[], [], []]);
        },
      );

      it("each of two restrictions of a row is sent, with an identity of its own", async () => {
        const ana = people.know("Ana");
        const both = { no_mail: "yes", no_contact: "yes" };

        await imported([
          { first_name: "Ana", ...both },
          { first_name: "New", ...both },
        ]);

        expect([...s.crm.personOf(ana).restrictions]).toEqual([
          "no_mail",
          "no_contact",
        ]);
        expect(
          new Set(s.crm.asked.map(({ request }) => request.identity)).size,
        ).toBe(2);
        expect(s.asked.map(({ restrictions }) => restrictions)).toEqual([
          ["no_mail", "no_contact"],
        ]);
      });

      it("every word for yes restricts, and every word for no doesn't", async () => {
        const yes = ["yes", "y", "true", "1", "x", " YES "];
        const no = ["no", "n", "false", "0", " NO "];

        for (const word of [...yes, ...no]) {
          people.know(`Known ${word.trim()}`);
        }

        await imported(
          [...yes, ...no].flatMap((word) => [
            { first_name: `Known ${word.trim()}`, no_mail: word },
            { first_name: `New ${word.trim()}`, no_mail: word },
          ]),
        );

        const restrictedKnown = s.crm.asked.map(
          ({ request }) => request.origin.row,
        );

        const newPeople = s.asked.map(({ origin, restrictions }) => [
          origin.row,
          restrictions,
        ]);

        expect(restrictedKnown).toEqual(yes.map((_, index) => 2 + index * 2));
        expect(newPeople).toEqual(
          [...yes, ...no].map((_, index) => [
            3 + index * 2,
            index < yes.length ? ["no_mail"] : [],
          ]),
        );
      });

      it("a restriction of a matched person is sent when the plan doesn't list it", async () => {
        const ana = people.know("Ana");

        const { id } = await plan([
          { first_name: "Ana", phone: "555-0199", no_mail: "yes" },
        ]);

        const work: WorkflowWorld = {
          ...world.work,
          rpc: async (name, args) => {
            const answer = await world.work.rpc(name, args);

            if (name !== "read_import_chunk" || !("data" in answer)) {
              return answer;
            }

            const chunk = chunkSchema.parse(answer.data);

            return {
              ...answer,
              data: {
                ...chunk,
                rows: chunk.rows.map((staged) => ({
                  ...staged,
                  changes: staged.changes.filter(
                    ({ field }) => field !== "no_mail",
                  ),
                })),
              },
            };
          },
        };

        await run(id, work);
        expect([...s.crm.personOf(ana).restrictions]).toEqual(["no_mail"]);
        expect(detailsOf("Ana")).toHaveLength(1);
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
          { field: "opted_in", value: "2021-04-01", date: "2021-04-01" },
          { field: "opted_in", value: "2022-05-02", date: "2022-05-02" },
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
        const repeated = s.crm.asked.slice(calls);
        const current = repeated[0]?.request.fence.fencingToken ?? 0;

        expect(current).toBeGreaterThan(
          s.crm.asked[0]?.request.fence.fencingToken ?? 0,
        );
        expect(repeated).toEqual(
          s.crm.asked.slice(0, calls).map(({ port, request }) => ({
            port,
            request: {
              ...request,
              fence: { ...request.fence, fencingToken: current },
            },
          })),
        );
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
      it.each([
        ["between two restrictions", "restrictPerson"],
        ["after the restrictions", "fillInPerson"],
      ] as const)(
        "leaves a row undecided when it ends %s, so that a resume sends all of it",
        async (_, endsAt) => {
          const ana = people.know("Ana");

          const { id } = await plan([
            {
              first_name: "Ana",
              phone: "555-0199",
              no_mail: "yes",
              no_contact: "yes",
            },
          ]);

          s.crm.hooks.answer = ({ port, request }) =>
            port === endsAt &&
            (port !== "restrictPerson" || request.restriction === "no_contact")
              ? { outcome: "authority_lost" }
              : undefined;

          await expect(run(id)).resolves.toMatchObject([
            { outcome: "stopped", reason: "authority_lost" },
          ]);
          expect(s.crm.personOf(ana).restrictions).toContain("no_mail");
          expect(detailsOf("Ana")).toEqual([]);
          await expect(stored(id)).resolves.toEqual([]);
          await expect(view(id)).resolves.toMatchObject({
            status: { code: "needs_attention" },
            outcomes: { filledIn: 0, notFilledIn: 0, kept: 0 },
          });
        },
      );

      it("leaves a row undecided when one restriction was refused before it ended", async () => {
        people.know("Ana");

        const { id } = await plan([
          { first_name: "Ana", no_mail: "yes", no_contact: "yes" },
        ]);

        s.crm.hooks.answer = ({ request }) =>
          "restriction" in request && request.restriction === "no_contact"
            ? { outcome: "authority_lost" }
            : { outcome: "refused", code: "restriction_not_saved" };

        await expect(run(id)).resolves.toMatchObject([
          { outcome: "stopped", reason: "authority_lost" },
        ]);
        await expect(stored(id)).resolves.toEqual([]);
      });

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

      it("doesn't record a row that wasn't filled in", async () => {
        people.know("Ana");
        people.know("Ben");

        const { id } = await plan([
          { first_name: "Ana", email: "ana@example.org" },
          { first_name: "Ben", phone: "555-0198" },
        ]);

        s.crm.emails.set("ana@example.org", randomUUID());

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
        await expect(stored(id)).resolves.toEqual([[3, "filled_in", null]]);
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

    describe("a date and a yes or no", () => {
      const CARD = "4111 1111 1111 1111";

      const columnsWith = async (
        rows: readonly Row[],
        rules: Readonly<Record<string, JsonObject>> = {},
      ) => {
        const { file, columns } = csv(rows);
        const mapped = await toColumns(s, file, 1);

        const answer = await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: columns.map(({ column, field }) => ({
            column,
            field,
            ...(field in rules && { rules: rules[field] ?? {} }),
          })),
        });

        return { mapped, answer };
      };

      const BOTH_WAYS = [
        { first_name: "Ana", opted_in: "03/04/2021" },
        { first_name: "New", opted_in: "05/04/2021" },
      ];

      it("an opt-in date that can be read both ways waits for one format", async () => {
        const { mapped, answer } = await columnsWith(BOTH_WAYS);

        expect(answer).toMatchObject(refused("date_format_needed"));

        const { prepared } = await view(mapped.id);

        expect(prepared?.mapping?.columns[1]?.dates).toMatchObject({
          choices: [{ format: "day_first" }, { format: "month_first" }],
        });
      });

      it("the evidence says the day in the format of the column", async () => {
        const ana = people.know("Ana");

        const { answer } = await columnsWith(BOTH_WAYS, {
          opted_in: { dateFormat: "day_first" },
        });

        const { id } = await checkRows(s, target(saved(answer)));
        await run(id);

        expect(s.crm.personOf(ana).evidence).toEqual([
          { field: "opted_in", value: "03/04/2021", date: "2021-04-03" },
        ]);
      });

      it("an opt-in date in another format needs fixing", async () => {
        const { answer } = await columnsWith(
          [...BOTH_WAYS, { first_name: "Bo", opted_in: "04/25/2021" }],
          { opted_in: { dateFormat: "day_first" } },
        );

        const { plan: counted } = await checkRows(s, target(saved(answer)));

        expect(counted).toMatchObject({ rows: 3, new: 2, needsFixing: 1 });
      });

      it.each(["no_mail", "phone_first", "current"])(
        "a yes or no column that holds a card number stops the check: %s",
        async (field) => {
          const { answer } = await columnsWith([
            { first_name: "Ana", [field]: "yes" },
            { first_name: "Bo", [field]: CARD },
          ]);

          expect(answer).toMatchObject(refused("column_doubtful"));
        },
      );

      it("a No can be told to mean blank, and then nothing is said about it", async () => {
        const rows = [
          { first_name: "Ana", no_mail: "No" },
          { first_name: "Bo", no_mail: "yes" },
        ];

        const { mapped, answer } = await columnsWith(rows, {
          no_mail: { blankTokens: ["No"] },
        });

        const { prepared } = await view(mapped.id);

        expect(
          prepared?.fields.find(({ key }) => key === "no_mail")?.blankTokens,
        ).toContain("No");

        const { id } = await checkRows(s, target(saved(answer)));
        await run(id);
        expect(s.asked.map(({ restrictions }) => restrictions)).toEqual([
          [],
          ["no_mail"],
        ]);
      });

      const offerOne = (kind: PeopleFieldKind) => {
        s.offer([
          ...FIELDS.slice(0, 1),
          {
            key: "tested",
            label: "Tested",
            kind,
            cardinality: "single",
            required: false,
          },
        ]);
      };

      it.each(PEOPLE_FIELD_KINDS)(
        "No is offered as blank for a yes or no column only: %s",
        async (kind) => {
          offerOne(kind);

          const { id } = await toColumns(
            s,
            "First name,Tested\nAna,No\nBo,yes",
            1,
          );

          const { prepared } = await view(id);

          expect(
            prepared?.fields
              .find(({ key }) => key === "tested")
              ?.blankTokens.includes("No"),
          ).toBe(SAYS_YES_OR_NO.has(kind));
        },
      );

      it.each(PEOPLE_FIELD_KINDS.filter((kind) => !HOLDS_NUMBERS.has(kind)))(
        "a number that moved out of a protected column needs fixing in a column of kind %s",
        async (kind) => {
          offerOne(kind);

          const mapped = await toColumns(
            s,
            "First name,SSN,Tested\nAna,x,\nBo,,900456789",
            1,
          );

          const confirmWith = async (rules: JsonObject = {}) =>
            await s.commands.confirmColumns(s.caller(), {
              ...target(mapped),
              columns: [
                { column: 1, field: "first_name" },
                { column: 2, field: null, reason: "not_needed" },
                { column: 3, field: "tested", rules },
              ],
              ...(kind === "address" && { addressService: false }),
            });

          const first = await confirmWith();

          const answer =
            first.outcome === "refused"
              ? await confirmWith({
                  override: { reason: "Somebody typed one cell too far" },
                })
              : first;

          const checked = await checkRows(s, target(saved(answer)));
          expect(checked.plan).toMatchObject({ new: 1, needsFixing: 1 });

          const problems = await s.queries.readProblems(s.caller(), {
            importId: checked.id,
          });

          expect(JSON.stringify(problems)).not.toContain("900456789");
          expect(problems).toMatchObject({ rows: [{ row: 3 }] });
        },
      );

      it("two email addresses in one cell need fixing", async () => {
        const checked = await plan([
          { first_name: "Ana", email: "ana@example.org ana@example.com" },
          { first_name: "Bo", email: "bo@example.org" },
        ]);

        expect(checked.plan).toMatchObject({ new: 1, needsFixing: 1 });
      });

      it("a Social Security number that moved into the tags is never written", async () => {
        const mapped = await toColumns(
          s,
          "First name,SSN,Tag,Street\nKim, Na,900456789,1 Main St\nBo,,Choir,2 Main St",
          1,
        );

        const answer = await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: [
            { column: 1, field: "first_name" },
            { column: 2, field: null, reason: "not_needed" },
            { column: 3, field: "tag" },
            { column: 4, field: "street" },
          ],
          addressService: false,
        });

        const checked = await checkRows(s, target(saved(answer)));
        expect(checked.plan).toMatchObject({ new: 1, needsFixing: 1 });
        await expect(view(checked.id)).resolves.toMatchObject({
          confirm: undefined,
        });
      });

      it.each([
        ["shortened", "1.23E+05", "1.23E+05"],
        ["without its zeros", "123", "00123"],
        ["with a decimal", "1001.0", "1002.0"],
      ])(
        "a household ID %s needs fixing, and the Columns step names its row",
        async (_, first, second) => {
          const { file, columns } = csv([
            { first_name: "Ana", household: first },
            { first_name: "Bo", household: second },
          ]);

          const mapped = await toColumns(s, file, 1);

          const report = async () =>
            (await view(mapped.id)).prepared?.idReport.map(
              ({ column }) => column,
            );

          await expect(report()).resolves.toEqual([2]);

          const confirmed = saved(
            await s.commands.confirmColumns(s.caller(), {
              ...target(mapped),
              columns,
            }),
          );

          await expect(report()).resolves.toEqual([2]);
          const { plan: counted } = await checkRows(s, target(confirmed));
          expect(counted?.needsFixing).toBeGreaterThan(0);
        },
      );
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

import type { JsonObject } from "@asym/database/types";
import { beforeEach, describe, expect, it } from "vitest";

import { PART_BYTES } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { PEOPLE_FIELD_KINDS } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { PeopleFieldKind } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { drain } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  saved,
  stage,
  target,
  toColumns,
  turnOn,
  pressConfirm,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import {
  FIELDS,
  idOf,
  knownPeople,
  PHONE_RULES,
} from "../issue-2568/known-people";
import { boundSources } from "../issue-2569/people";

const CARD = "4111 1111 1111 1111";
const FILLERS = 150;
const LAST = FILLERS + 4;
const LONG_NOTE = 30_000;

const HOLDS_NUMBERS: ReadonlySet<PeopleFieldKind> = new Set([
  "date",
  "household_id",
  "opt_in_date",
  "phone",
  "postal_code",
  "source_id",
]);

const GOOD: Readonly<Record<PeopleFieldKind, string>> = {
  address: "1 Main St",
  date: "2021-04-03",
  email: "ana@example.org",
  household_id: "H-1",
  household_person: "Ben Reyes",
  list: "Newsletter",
  makes_current: "yes",
  makes_primary: "yes",
  opt_in_date: "2021-04-03",
  option: "",
  phone: "202-555-0101",
  postal_code: "02134",
  restriction: "yes",
  source_id: "D-1",
  tag: "Choir",
  text: "North",
  yes_no: "yes",
};

const file = (
  names: string,
  first: string,
  last: string,
  noteBytes: number,
) => {
  const blanks = ",".repeat(names.split(",").length - 1);
  const note = "n".repeat(noteBytes);

  return [
    `Export of May${blanks},`,
    `${names},Note`,
    `${first},${note}`,
    ...Array.from(
      { length: FILLERS },
      (_value, index) => `Filler ${index}${blanks},${note}`,
    ),
    `${last},${note}`,
  ].join("\n");
};

export function describeTogether(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
    });

    const answersFor = async (
      kind: PeopleFieldKind,
      last: string,
      noteBytes: number,
    ) => {
      const s = stage(world);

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

      const content = file(
        "First name,SSN,Tested",
        `Ana,,${GOOD[kind]}`,
        last,
        noteBytes,
      );

      const mapped = await toColumns(s, content, 2);
      const view = await s.queries.readImport(s.caller(), mapped.id);

      if (view.outcome === "refused") {
        throw new Error(view.code);
      }

      const confirm = async (given: JsonObject) =>
        await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: [
            { column: 1, field: "first_name" },
            { column: 2, field: null, reason: "not_needed" },
            {
              column: 3,
              field: "tested",
              rules: {
                ...(kind === "phone" && PHONE_RULES.rules),
                ...(["date", "opt_in_date"].includes(kind) && {
                  dateFormat: "year_first",
                }),
                ...given,
              },
            },
            { column: 4, field: null, reason: "not_needed" },
          ],
          ...(kind === "source_id" && { source: { name: "Sitestacker" } }),
          ...(["address", "postal_code"].includes(kind) && {
            addressService: false,
          }),
        });

      const first = await confirm({});

      const confirmed =
        first.outcome === "refused"
          ? await confirm({ override: { reason: "Our own order numbers" } })
          : first;

      const { id, plan } = await checkRows(s, target(saved(confirmed)));

      return {
        parts: Math.ceil(content.length / PART_BYTES),
        columns: view.prepared?.mapping?.columns.map((column) =>
          column.header === "Note" ? { ...column, examples: [] } : column,
        ),
        waits: first.outcome === "refused" ? first.code : null,
        plan,
        problems: await s.queries.readProblems(s.caller(), { importId: id }),
      };
    };

    const sameAnswers = async (kind: PeopleFieldKind, last: string) => {
      const { parts: one, ...short } = await answersFor(kind, last, 1);
      const { parts: many, ...long } = await answersFor(kind, last, LONG_NOTE);

      expect([one, many]).toEqual([1, 2]);
      expect(long).toEqual(short);

      return long;
    };

    it.each(PEOPLE_FIELD_KINDS)(
      "a column of kind %s gets one answer from a file of one part and of many, with a card number in the last one",
      async (kind) => {
        const answers = await sameAnswers(kind, `Zed,,${CARD}`);

        expect(answers).toMatchObject({
          waits: "column_doubtful",
          plan: { rows: FILLERS + 2 },
        });
        expect(answers.columns?.[2]?.doubt?.happened).toBe(
          `Row ${LAST} holds a value that looks like a card number.`,
        );
        expect(JSON.stringify(answers)).not.toContain(CARD);
      },
    );

    it.each(PEOPLE_FIELD_KINDS.filter((kind) => !HOLDS_NUMBERS.has(kind)))(
      "a number that moved out of a protected column in the last part needs fixing in a column of kind %s",
      async (kind) => {
        const answers = await sameAnswers(kind, "Zed,,900456789");

        expect(answers).toMatchObject({
          waits: null,
          plan: { rows: FILLERS + 2, new: FILLERS + 1, needsFixing: 1 },
          problems: { rows: [{ row: LAST }] },
        });
        expect(JSON.stringify(answers)).not.toContain("900456789");
      },
    );

    describe("the source IDs of a file of many parts", () => {
      let bindings: ReturnType<typeof boundSources>;
      let s: Stage;
      let people: ReturnType<typeof knownPeople>;

      beforeEach(() => {
        bindings = boundSources();
        s = stage(world, undefined, bindings);
        people = knownPeople(s);
        s.answers.find = ({ values }) => {
          const name =
            values.find(({ field }) => field === "first_name")?.value ?? "";

          return people.knows(name)
            ? {
                found: "one_person",
                record: {
                  id: idOf(name),
                  revision: `r${s.crm.personOf(idOf(name)).version}`,
                  firstName: "agrees",
                },
              }
            : { found: "nobody" };
        };
      });

      const imported = async (first: string, last: string) => {
        const content = file(
          "First name,Donor ID,Phone,No mail,Opt-in date",
          first,
          last,
          LONG_NOTE,
        );

        expect(content.length).toBeGreaterThan(PART_BYTES);

        const confirmed = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(await toColumns(s, content, 2)),
            columns: [
              { column: 1, field: "first_name" },
              { column: 2, field: "donor" },
              { column: 3, field: "phone", ...PHONE_RULES },
              { column: 4, field: "no_mail" },
              {
                column: 5,
                field: "opted_in",
                rules: { dateFormat: "year_first" },
              },
              { column: 6, field: null, reason: "not_needed" },
            ],
            source: { name: "Sitestacker" },
          }),
        );

        const { id } = await checkRows(s, target(confirmed));

        const sent = await pressConfirm(s, id, { planRevision: 1 });

        if (sent.outcome === "refused" || sent.job === undefined) {
          throw new Error("Confirm gave no job");
        }

        await sendJob(sent.job, s.planBox.dispatcher);
        await drain(
          world.work,
          createPeopleImportJob({
            owners: s.owners,
            sources: bindings.sources,
            access: s.ports.access,
            registry: REGISTRY,
          }),
          s.planBox,
        );

        const outcomes = await world.outcomes(id);

        return [outcomes[0], outcomes.at(-1)].map((row) => [
          row?.row_number,
          row?.outcome,
          row?.reason_code,
        ]);
      };

      const boundIds = () =>
        Object.fromEntries(
          bindings
            .saved()
            .map(({ sourceId, target: { id } }) => [sourceId, id]),
        );

      it("bind no second ID of one person without a decision, and write nothing else of that row", async () => {
        const ana = people.know("Ana");

        await expect(
          imported(
            "Ana,D-1,202-555-0101,,",
            "Ana,D-2,202-555-0102,,2021-04-03",
          ),
        ).resolves.toEqual([
          [3, "filled_in", null],
          [LAST, "not_filled_in", "changed_since_check"],
        ]);

        const { details, evidence } = s.crm.personOf(ana);

        expect(boundIds()).toEqual({ "D-1": ana });
        expect(details.flatMap(({ values }) => values)).toEqual([
          "202-555-0101",
        ]);
        expect(evidence).toEqual([]);
      });

      it("end the row of a person whom the owner of People refuses to fill in", async () => {
        const ana = people.know("Ana");
        const zed = people.know("Zed");

        s.crm.hooks.answer = ({ port, request }) =>
          port === "fillInPerson" && request.record.id === zed
            ? { outcome: "refused", code: "owner_refused" }
            : undefined;

        await expect(
          imported(
            "Ana,D-1,202-555-0101,,",
            "Zed,D-2,202-555-0102,,2021-04-03",
          ),
        ).resolves.toEqual([
          [3, "filled_in", null],
          [LAST, "not_filled_in", "owner_refused"],
        ]);

        const { details, evidence } = s.crm.personOf(zed);

        expect(boundIds()).toEqual({ "D-1": ana });
        expect([details, evidence]).toEqual([[], []]);
      });

      it("bind nothing for a new person whom the owner of People refuses", async () => {
        const ana = people.know("Ana");
        s.breakNextRestriction();

        await expect(
          imported(
            "Ana,D-1,202-555-0101,,",
            "Zed,D-2,202-555-0102,yes,2021-04-03",
          ),
        ).resolves.toEqual([
          [3, "filled_in", null],
          [LAST, "not_added", "restriction_not_saved"],
        ]);
        expect(boundIds()).toEqual({ "D-1": ana });
      });
    });
  });
}

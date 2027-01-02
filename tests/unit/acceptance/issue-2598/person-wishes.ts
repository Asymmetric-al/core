import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { array, constantFrom, nat, record, sample, subarray } from "fast-check";
import type * as pg from "pg";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { World } from "../issue-2557/harness";
import { askedOfNew, askedOfPeople } from "../issue-2557/memory-wishes";
import type { AskingRow } from "../issue-2557/memory-wishes";
import { IMPORTS } from "../issue-2586/stored-reversals";
import { ARCHIVED, importsAgain } from "./importing-again";

const STAGED = "public.imports_migration_staged_rows";
const PLANS = "public.imports_migration_plan_revisions";

const FIRST_ROW = 100;

const KINDS = [
  "added",
  "added",
  "added_instead",
  "found",
  "found",
  "chosen",
  "chosen",
  "confirmed",
  "restored",
  "restored",
  "left_out",
  "left_archived",
  "undecided",
  "needs_fixing",
  "held",
] as const;

const FILES = sample(
  array(
    record({
      kind: constantFrom(...KINDS),
      planned: constantFrom("fill_in", "no_change", "kept"),
      person: nat(2),
      group: nat(2),
      asks: subarray(["no_contact", "no_mail"]),
    }),
    { minLength: 2, maxLength: 9 },
  ),
  { numRuns: 400, seed: 2598 },
);

type Item = (typeof FILES)[number][number];

const match = (
  reason: string,
  decision: string | null,
  planned: string,
  person: string,
  more: JsonObject = {},
) => ({
  reason_code: reason,
  decision,
  planned,
  match_planned: ["fill_in", "no_change", "kept"].includes(planned)
    ? planned
    : "fill_in",
  changes: [],
  record_id: person,
  record_revision: "r1",
  fitted_record_ids: [person],
  ...more,
});

const ONLY_MATCH = { refused_choice: "add_as_new", refused_fields: [] };

const stateOf = ({ kind, planned }: Item, person: string): JsonObject => {
  const states: Record<(typeof KINDS)[number], JsonObject> = {
    added: { planned: "new" },
    added_instead: match("uncertain_match", "add_as_new", "new", person),
    found: {
      planned,
      match_planned: planned,
      matched_by: "owner_rule",
      changes: [],
      record_id: person,
      record_revision: "r1",
    },
    chosen: match("uncertain_match", "use_match", planned, person),
    confirmed: match(
      "address_from_service",
      "use_match",
      planned,
      person,
      ONLY_MATCH,
    ),
    restored: match(ARCHIVED, "use_match", "fill_in", person, ONLY_MATCH),
    left_out: match("uncertain_match", "leave_out", "left_out", person),
    left_archived: match(ARCHIVED, "leave_out", "left_out", person, ONLY_MATCH),
    undecided: match("uncertain_match", null, "needs_decision", person),
    needs_fixing: { planned: "needs_fixing" },
    held: { planned: "held" },
  };

  return states[kind];
};

const askingRow = z
  .object({
    planned: z.string(),
    reason_code: z.string().nullable().default(null),
    decision: z.string().nullable().default(null),
    record_id: z.string().nullable().default(null),
    person_row: z.number().nullable(),
    content: z.looseObject({
      ordinal: z.number(),
      effects: z.array(z.object({ field: z.string(), value: z.string() })),
    }),
  })
  .transform(({ person_row: personRow, ...row }): AskingRow => ({
    ...row,
    personRow: personRow ?? undefined,
  }));

const rowsOf = (people: readonly (readonly string[])[]) => {
  const firstRows = new Map<string, number>();
  let row = FIRST_ROW;

  return FILES.flatMap((items, file) =>
    items.map((item): JsonObject => {
      const number = row;
      row += 1;

      const state = stateOf(item, people[file]?.[item.person] ?? "");
      const group = `${file}/${item.group}`;
      const isNobody = item.kind === "needs_fixing" || item.kind === "held";
      const first = isNobody ? undefined : firstRows.get(group);

      if (!isNobody && first === undefined) {
        firstRows.set(group, number);
      }

      return {
        ...state,
        row_number: number,
        position: number,
        person_row: first ?? null,
        content: {
          ordinal: number,
          disposition:
            item.kind === "needs_fixing" ? "needs_correction" : "proposed",
          effects: [],
          restrictions: item.asks,
        },
      };
    }),
  );
};

const answers = z.array(
  z.object({
    row_number: z.number(),
    record_id: z.string().nullable(),
    fields: z.array(z.string()),
  }),
);

const ASKED = `from ${IMPORTS} i cross join lateral`;

export function describeWishes(
  title: string,
  makeWorld: () => Promise<World>,
  db: pg.Client,
) {
  describe(title, () => {
    it("asks for each person what the rule says, for many at once and for one alone", async () => {
      const { file } = await importsAgain(await makeWorld());
      const { id } = await file.plan([{ first_name: "Zoe", no_mail: "yes" }]);

      const people = FILES.map((): readonly string[] =>
        Array.from({ length: 3 }, randomUUID),
      );

      const everybody = people.flat();
      const rows = rowsOf(people);
      const asking = z.array(askingRow).parse(rows);

      const { rows: plans } = await db.query<{ content: string }>(
        `select content::text from ${PLANS} where import_id = $1`,
        [id],
      );

      const plan = {
        content: plans[0]?.content ?? "",
        rows: new Map(asking.map((row) => [row.content.ordinal, row])),
      };

      await db.query("begin");
      await db.query(
        `insert into ${STAGED} select r.* from ${STAGED} s
          cross join lateral jsonb_array_elements($2::jsonb) as each (item)
          cross join lateral jsonb_populate_record(s, each.item) as r
          where s.import_id = $1`,
        [id, JSON.stringify(rows)],
      );

      const told = async (functions: string, asked: readonly unknown[]) =>
        answers.parse(
          (
            await db.query(
              `select 0 as row_number, w.* ${ASKED} ${functions} w where i.id = $1`,
              [id, asked],
            )
          ).rows,
        );

      const toldPeople = async (functions: string, asked: readonly string[]) =>
        new Map(
          (await told(functions, asked)).map(
            ({ record_id: person, fields }) => [person, fields],
          ),
        );

      const wanted = askedOfPeople(plan);
      const some = everybody.slice(0, 240);

      await expect(
        toldPeople("tenant_guard.import_person_restrictions(i, $2)", everybody),
      ).resolves.toEqual(wanted);
      await expect(
        toldPeople(
          "unnest($2::uuid[]) as each (person) cross join lateral tenant_guard.import_person_restrictions(i, array[each.person])",
          some,
        ),
      ).resolves.toEqual(
        new Map([...wanted].filter(([person]) => some.includes(person))),
      );

      const ofNew = askedOfNew(plan);

      const wantedOfNew = asking.flatMap((row) => {
        const fields = ofNew(row);

        return fields.length === 0
          ? []
          : [{ row_number: row.content.ordinal, record_id: null, fields }];
      });

      const toldRows = await told(
        "tenant_guard.import_new_person_restrictions(i, $2)",
        asking.map(({ content }) => content.ordinal),
      );

      expect(
        toldRows
          .filter(({ record_id: person }) => person === null)
          .toSorted((one, other) => one.row_number - other.row_number),
      ).toEqual(wantedOfNew);

      expect(wanted.size).toBeGreaterThan(400);
      expect(wantedOfNew.length).toBeGreaterThan(250);
    });
  });
}

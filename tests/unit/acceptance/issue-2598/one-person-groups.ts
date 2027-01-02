import { randomUUID } from "node:crypto";

import { array, constantFrom, record, sample } from "fast-check";
import type * as pg from "pg";
import { describe, expect, it } from "vitest";

import { stage, toReview, turnOn } from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import {
  boundSources,
  COLUMNS,
  directory,
  FIELDS,
  fileOf,
} from "../issue-2569/people";

const STAGED = "public.imports_migration_staged_rows";

const FIRST_NAMES = [
  "Ana",
  "ANA",
  "Ana  María",
  "Ana Maria",
  "Ana María".normalize("NFD"),
  "Ana María Lee",
  "Ann",
  "李",
  "\u200B",
  "",
] as const;

const LAST_NAMES = [
  "Lee",
  "LEE",
  "Liu",
  "Ann",
  "Ann Lee",
  "Ana Lee",
  "María",
  "",
] as const;

const somebody = (first: string, last: string, id = "") => ({
  first,
  last,
  mailbox: "one",
  id,
  found: "nobody" as const,
});

const CHOSEN = [
  [
    somebody("Ana", ""),
    somebody("Ana", "Ann Lee"),
    somebody("Ana", "Lee", "1"),
  ],
  [
    somebody("A", "B C D"),
    somebody("A B", "C E"),
    somebody("A B C", "X Y", "1"),
  ],
  [
    somebody("Ana Ann", "", "1"),
    somebody("Ana", "Ann Lee", "2"),
    somebody("Ana", "Ann Liu"),
    somebody("Ana Liu", ""),
  ],
  [somebody("\u200B", "Ana Lee"), somebody("Ana", "Lee", "1")],
  [somebody("\u200B", "Ana Lee"), somebody("\u200B", "Ana Lee", "1")],
  [
    somebody("\u200B", "Lee"),
    somebody("\u200B", "Lee", "1"),
    somebody("Lee", "", "2"),
  ],
  [
    somebody("Lee", "", "1"),
    somebody("\u200B", "Lee"),
    somebody("\u200B", "Lee"),
    somebody("Lee", "", "2"),
  ],
];

const RANDOM = sample(
  array(
    record({
      first: constantFrom(...FIRST_NAMES),
      last: constantFrom(...LAST_NAMES),
      mailbox: constantFrom("", "one", "one", "one", "two", "two", "two"),
      id: constantFrom("", "", "1", "2"),
      found: constantFrom(
        "nobody",
        "nobody",
        "nobody",
        "nobody",
        "differs",
        "agrees",
        "hidden",
      ),
    }),
    { minLength: 3, maxLength: 9 },
  ),
  { numRuns: 600, seed: 2598 },
);

const ROWS = [...CHOSEN, ...RANDOM].flatMap((rows, person) =>
  rows.flatMap(({ first, last, mailbox, id, found }) => {
    const isEmpty = [first, last, mailbox, id].join("") === "";

    const line = [
      first,
      last,
      mailbox && `${mailbox}${person}@example.org`,
      id && `N-${person}-${id}`,
    ].join(",");

    return isEmpty ? [] : [{ found, line }];
  }),
);

const OF_ONE_PERSON = `
  with recursive somebody as materialized (
    select s.row_number, s.file_source_id, s.address_key, n.first, n.last, concat_ws(' ', n.first, n.last) as whole
      from ${STAGED} s
     cross join lateral (
       select max(e ->> 'value') filter (where e ->> 'field' = 'first_name') as first,
              max(e ->> 'value') filter (where e ->> 'field' = 'last_name') as last
         from jsonb_array_elements(s.content -> 'effects') e) n
     where s.import_id = $1 and (s.planned not in ('needs_fixing', 'held') or s.reason_code is not null)
  ), same as materialized (
    select a.row_number as one, b.row_number as other from somebody a join somebody b using (file_source_id)
     union
    select a.row_number, b.row_number from somebody a join somebody b using (address_key)
     where (a.file_source_id is null or b.file_source_id is null)
       and (private.crm_first_name_agrees('person', a.whole, b.first, b.last)
            or private.crm_first_name_agrees('person', b.whole, a.first, a.last))
  ), reached (one, other) as (
    select row_number, row_number from somebody
     union
    select r.one, s.other from reached r join same s on s.one = r.other
  )
  select other as row_number, nullif(min(one), other) as person_row from reached group by other`;

export function describeGroups(
  title: string,
  makeWorld: () => Promise<World>,
  db: pg.Client,
) {
  describe(title, () => {
    it("puts those together that the rule joins, also over several addresses and source IDs", async () => {
      const world = await makeWorld();
      await turnOn(world);
      const s = stage(world, undefined, boundSources());
      s.offer(
        FIELDS.map((field) =>
          field.key === "last_name" ? { ...field, required: false } : field,
        ),
      );
      directory(s);

      const hidden = new Set<string>();
      const { sight } = s.answers;

      s.answers.sight = (id, viewer) =>
        hidden.has(id)
          ? { sight: "hidden" }
          : (sight?.(id, viewer) ?? { sight: "hidden" });

      s.answers.find = ({ row }) => {
        const found = ROWS[row - 2]?.found ?? "nobody";

        if (found === "nobody") {
          return { found };
        }

        const id = randomUUID();

        if (found === "hidden") {
          hidden.add(id);
        }

        return {
          found: "one_person",
          record: {
            id,
            revision: "r1",
            firstName: found === "differs" ? "differs" : "agrees",
          },
        };
      };

      const { id } = await toReview(
        s,
        fileOf(...ROWS.map(({ line }) => line)),
        1,
        COLUMNS,
        { name: "SiteStacker" },
      );

      const { rows } = await db.query(
        `with wanted as materialized (${OF_ONE_PERSON})
         select count(*) filter (where s.person_row is distinct from w.person_row)::int as wrong,
                count(*)::int as rows,
                count(s.person_row)::int as named,
                count(*) filter (where s.planned = 'needs_fixing')::int as to_fix,
                count(*) filter (where s.planned = 'held')::int as held,
                count(*) filter (where s.person_row is not null and s.related_row is null)::int as without_relation,
                count(*) filter (where s.person_row < s.related_row)::int as over_another_row
           from ${STAGED} s left join wanted w using (row_number) where s.import_id = $1`,
        [id],
      );

      expect(rows).toEqual([
        {
          wrong: 0,
          rows: ROWS.length,
          named: expect.toSatisfy((count: number) => count > 400) as unknown,
          to_fix: expect.toSatisfy((count: number) => count > 200) as unknown,
          held: expect.toSatisfy((count: number) => count > 200) as unknown,
          without_relation: expect.toSatisfy(
            (count: number) => count > 20,
          ) as unknown,
          over_another_row: expect.toSatisfy(
            (count: number) => count > 20,
          ) as unknown,
        },
      ]);
    }, 90_000);
  });
}

import { randomUUID } from "node:crypto";

import { expect, test } from "vitest";

import {
  planForRow,
  validated,
} from "../../../../packages/api/src/admin/imports-migration/matched-plan";
import { matchedGroup } from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import { readSights } from "../../../../packages/api/src/admin/imports-migration/record-sight";
import { changesOf } from "../../../../packages/api/src/admin/imports-migration/row-changes";
import { stage } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { FIELDS, knownPeople } from "../issue-2568/known-people";

test("a fresh plan shows a replacement without counting or showing a restriction already in place", async () => {
  const s = stage(memoryWorld());
  const actingPerson = s.caller().subject;
  const id = knownPeople(s).know("Ana", { employer: "Southside" });
  s.crm.personOf(id).restrictions.add("no_mail");

  const effects = [
    { field: "no_mail", value: "yes" },
    { field: "employer", value: "Northside" },
  ];

  const use = {
    fields: [...FIELDS],
    fromAddressService: false,
    replace: ["employer"],
  };

  const answers = await validated(s.owners, {
    actingPerson,
    importId: randomUUID(),
    people: [
      {
        row: 2,
        record: { id, revision: "r1" },
        values: effects,
        replace: use.replace,
      },
    ],
  });

  const planned = planForRow(use, { effects, householdRows: 0 }).asMatch(
    answers.get(2),
  );

  if (planned?.outcome !== "accepted") {
    throw new Error("Expected an accepted match");
  }

  const row = {
    record_id: id,
    cells: effects,
    household_rows: 0,
    changes: planned.changes,
  };

  const sights = await readSights(s.owners, actingPerson, [row]);
  const fields = new Map(FIELDS.map((field) => [field.key, field]));

  expect(matchedGroup(row.changes)).toBe("fill_in");
  expect(changesOf(row, sights, fields, new Set(), false, new Set())).toEqual([
    {
      label: "Employer",
      now: "Southside",
      inYourFile: "Northside",
      result: "Northside",
      note: "Replaces what is in Asym now.",
    },
  ]);
});

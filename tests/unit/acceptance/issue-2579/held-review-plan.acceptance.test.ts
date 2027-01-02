import { randomUUID } from "node:crypto";

import { expect, test } from "vitest";

import { planHeldRows } from "../../../../packages/api/src/admin/imports-migration/held-review-plan";
import type {
  HeldPlanRow,
  HeldReviewPage,
} from "../../../../packages/api/src/admin/imports-migration/held-review-plan";
import { readSights } from "../../../../packages/api/src/admin/imports-migration/record-sight";
import { stage } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { FIELDS, knownPeople, SINGLE_FIELDS } from "../issue-2568/known-people";
import { directory } from "../issue-2569/people";

const fields = [...FIELDS, ...SINGLE_FIELDS];

function review() {
  const s = stage(memoryWorld());
  const people = knownPeople(s, SINGLE_FIELDS);

  const page = {
    actingPerson: s.caller().subject,
    importId: randomUUID(),
    planRevision: 3,
    fields: new Map(fields.map((field) => [field.key, field])),
    closed: new Set<number>(),
    locked: new Set<string>(),
    use: { fields, fromAddressService: false, replace: ["job"] },
    required_fields: ["first_name"],
    left_out_fields: [],
  };

  const read = async (rows: HeldPlanRow[]) => ({
    ...page,
    rows,
    sights: await readSights(s.owners, page.actingPerson, rows),
  });

  return { s, people, page, read };
}

function held(
  row: number,
  id: string,
  given: Record<string, string>,
): HeldPlanRow {
  const effects = Object.entries(given).map(([field, value]) => ({
    field,
    value,
  }));

  return {
    row,
    record_id: id,
    record_revision: "r1",
    prior_request_id: null,
    cells: effects.map((value, index) => ({ ...value, column: index + 1 })),
    effects,
    household_rows: 0,
    has_source_id: "donor" in given,
    withheld: [],
    withheld_restrictions: [],
    address_from_service: false,
  };
}

test("a reviewer sees what stays, what changes and the actual number of replacements", async () => {
  const { s, people, read } = review();
  const id = people.know("Ana", { employer: "Southside", job: "Teacher" });
  s.crm.personOf(id).restrictions.add("no_mail");
  s.answers.revision = () => "r2";

  const row = held(7, id, {
    employer: "Northside",
    job: "Coach",
    no_mail: "yes",
    no_contact: "no",
  });

  const plans = await planHeldRows(s.owners, await read([row]));

  expect(s.validated).toEqual([
    {
      row: 7,
      record: { id, revision: "r1" },
      values: row.effects,
      replace: ["job"],
    },
  ]);
  const result = plans.get(7);

  if (!result?.eligible) {
    throw new Error("Expected an eligible row");
  }

  const { previewId, ...details } = result;

  expect(previewId).toMatch(/^[a-f0-9]{64}$/u);
  expect(details).toEqual({
    eligible: true,
    changes: [
      {
        label: "Employer",
        now: "Southside",
        inYourFile: "Northside",
        result: "Southside",
        note: "The value in Asym stays.",
      },
      {
        label: "Job title",
        now: "Teacher",
        inYourFile: "Coach",
        result: "Coach",
        note: "Replaces what is in Asym now.",
      },
    ],
    notes: [],
    pending: [
      { field: "no_mail", kept: true, alreadyRestricted: true },
      { field: "employer", kept: true },
      { field: "job", kept: false, replaces: true, result: "Coach" },
    ],
    replaces: 1,
  });
  expect(s.crm.asked).toEqual([]);
  expect(s.asked).toEqual([]);
});

const closedColumn = { eligible: false, code: "held_row_has_closed_column" };
const unavailable = { eligible: false, code: "held_row_cannot_be_used" };

test("closed used columns refuse the entire row without disclosing a field, including the source and household", async () => {
  const { s, people, page, read } = review();
  const id = people.know("Ana");
  page.closed.add(2);
  page.locked.add("household");

  const rows = [
    held(2, id, { job: "Coach", donor: "D-1" }),
    held(3, id, { household: "H1" }),
    held(4, id, { job: "Coach", no_contact: "yes" }),
    {
      ...held(5, id, { job: "Coach" }),
      withheld: ["no_mail"],
      withheld_restrictions: ["no_mail"],
    },
    held(6, id, { job: "Coach" }),
  ];

  const plans = await planHeldRows(s.owners, {
    ...(await read(rows)),
    left_out_fields: ["no_mail"],
  });

  for (const row of [2, 3, 4, 5]) {
    expect(plans.get(row)).toEqual(closedColumn);
  }

  expect(plans.get(6)).toMatchObject({
    eligible: true,
    replaces: 0,
    pending: [{ field: "job", kept: false, result: "Coach" }],
  });
  expect(s.validated.map(({ row }) => row)).toEqual([6]);
});

test("blank, ignored, cleared and omitted values stay out of validation and the preview", async () => {
  const { s, people, page, read } = review();
  const id = people.know("Ana", { employer: "Southside", job: "Teacher" });
  page.closed.add(2);
  page.closed.add(3);
  page.closed.add(5);

  const row = held(2, id, {
    tag: "New",
    job: "   ",
    employer: "Elsewhere",
    list: "Skipped",
  });

  row.cells.push({ column: 5, field: "phone", value: "Ignored" });

  const plans = await planHeldRows(s.owners, {
    ...(await read([{ ...row, withheld: ["list"] }])),
    use: { ...page.use, clear: ["employer"] },
    left_out_fields: ["list"],
  });

  expect(s.validated).toEqual([
    {
      row: 2,
      record: { id, revision: "r1" },
      values: [{ field: "tag", value: "New" }],
    },
  ]);
  expect(plans.get(2)).toMatchObject({
    eligible: true,
    replaces: 0,
    notes: ["1 column is left out."],
    pending: [{ field: "tag", kept: false, result: "New" }],
    changes: [{ label: "Tag", inYourFile: "New", result: "New" }],
  });
});

test("a withdrawn restriction, a lost required value or a missing source ID cannot turn into a partial save", async () => {
  const { s, people, read } = review();
  const id = people.know("Ana");

  const plans = await planHeldRows(s.owners, {
    ...(await read([
      { ...held(2, id, { tag: "New" }), withheld: ["first_name"] },
      { ...held(3, id, { tag: "New" }), has_source_id: true },
      { ...held(4, id, { tag: "New" }), withheld_restrictions: ["no_mail"] },
    ])),
    left_out_fields: ["first_name", "no_mail"],
  });

  expect(plans.get(2)).toEqual(closedColumn);
  expect(plans.get(3)).toEqual(unavailable);
  expect(plans.get(4)).toEqual(closedColumn);
  expect(s.validated).toEqual([]);
});

test("a visible page keeps unavailable targets separate, never follows a merge, and skips aliases", async () => {
  const { s, people, read } = review();
  const lost = people.know("Ana");
  const visible = people.know("Bea");
  const hidden = people.know("Cal");
  const sight = s.answers.sight;
  s.answers.sight = (id, viewer) =>
    id === hidden
      ? { sight: "alias", alias: "Alias" }
      : (sight?.(id, viewer) ?? { sight: "hidden" });
  s.answers.revision = (id) => (id === lost ? null : "r3");

  const plans = await planHeldRows(
    s.owners,
    await read([
      held(2, lost, { employer: "Lost" }),
      held(3, visible, { employer: "Current" }),
      held(4, hidden, { employer: "Hidden" }),
    ]),
  );

  expect(plans.get(2)).toEqual(unavailable);
  expect(plans.get(3)).toMatchObject({ eligible: true });
  expect(plans.has(4)).toBe(false);
  expect(s.validated.map(({ record }) => record)).toEqual([
    { id: visible, revision: "r1" },
  ]);
});

test("press compares the same row independently of its neighbours, including after another review returned it", async () => {
  const { s, people, read } = review();
  const id = people.know("Ana");
  const row = held(7, id, { job: "Teacher", first_name: "Ana" });
  const other = held(8, id, { list: "North" });
  const page = await read([row]);

  const preview = async (given: HeldReviewPage) => {
    const answer = (await planHeldRows(s.owners, given)).get(7);

    if (!answer?.eligible) {
      throw new Error("Expected a preview");
    }

    return answer.previewId;
  };

  const listed = await preview(await read([other, row]));

  await expect(preview(page)).resolves.toBe(listed);

  for (const changed of [
    { rows: [{ ...row, prior_request_id: randomUUID() }] },
    { rows: [{ ...row, record_revision: "r0" }] },
    { rows: [{ ...row, household_rows: 2 }] },
    { rows: [held(7, id, { job: "Teacher", first_name: "Anita" })] },
    { importId: randomUUID() },
    { planRevision: 4 },
    { use: { ...page.use, replace: [] } },
    {
      sights: new Map([
        [id, { sight: "seen", label: "Another label", now: [] } as const],
      ]),
    },
  ]) {
    await expect(preview({ ...page, ...changed })).resolves.not.toBe(listed);
  }

  await expect(
    preview(await read([{ ...row, record_id: people.know("Bea") }])),
  ).resolves.not.toBe(listed);
  s.answers.revision = () => "r2";
  await expect(preview(page)).resolves.not.toBe(listed);
});

test("service address, household and add-only instructions use the corrected effects and existing notes", async () => {
  const { s, people, page, read } = review();
  const id = people.know("Ana", { phone: "111" });

  const row = held(2, id, {
    street: "New Street",
    household: "H-2",
    phone: "222",
    phone_first: "yes",
    no_mail: "yes",
    opted_in: "2026-10-10",
  });

  const plans = await planHeldRows(s.owners, {
    ...(await read([
      { ...row, household_rows: 1, address_from_service: true },
    ])),
    use: { ...page.use, fromAddressService: true },
  });

  expect(plans.get(2)).toMatchObject({
    eligible: true,
    notes: [
      "This address comes from a change-of-address service.",
      "This import brings no second person with this household ID, so it makes no household.",
    ],
    changes: [
      { label: "No mail", result: "yes" },
      { label: "Street", result: "New Street" },
      {
        label: "Phone",
        now: "111",
        result: "222",
        note: "Becomes the main one. What is in Asym now stays beside it.",
      },
      { label: "Opt-in date", result: "2026-10-10" },
    ],
    replaces: 0,
  });
});

test("a refused or unclear value and a change outside the submitted row never offer a partial plan", async () => {
  const { s, people, read } = review();
  const id = people.know("Ana");
  const validate = s.answers.validate;

  s.answers.validate = (person) => {
    if (person.row === 2) {
      return { outcome: "refused", fields: ["job"] };
    }

    if (person.row === 3) {
      return {
        outcome: "accepted",
        changes: [
          { field: "no_longer_allowed", kept: false, result: "Not on row" },
        ],
      };
    }

    return validate?.(person) ?? { outcome: "refused", fields: [] };
  };

  const plans = await planHeldRows(
    s.owners,
    await read([
      held(2, id, { job: "Coach" }),
      held(3, id, { job: "Coach" }),
      held(4, id, { no_mail: "unclear", job: "Coach" }),
      held(5, id, { no_mail: "no" }),
    ]),
  );

  expect(plans.get(2)).toEqual(unavailable);
  expect(plans.get(3)).toEqual(unavailable);
  expect(plans.get(4)).toEqual(unavailable);
  expect(plans.get(5)).toMatchObject({
    eligible: true,
    changes: [],
    pending: [],
    replaces: 0,
  });
});

test("each look at a shared address checks every candidate and the marker for the original person", async () => {
  const { s, read } = review();
  const known = directory(s);
  const email = "shared@example.org";
  const id = known.add("Ana", email);
  const row = held(3, id, { first_name: "Ana", email, donor: "A-1" });
  const page = await read([row]);

  const preview = async () => {
    const plan = (await planHeldRows(s.owners, page)).get(3);

    if (!plan?.eligible) {
      throw new Error("Expected the stored person");
    }

    return plan;
  };

  const before = await preview();
  known.share(email);
  const shared = await preview();
  const peer = known.add("Bea", email);
  const together = await preview();

  expect(before.emailMatch).toEqual({ ids: [id], marked: false });
  expect(shared.emailMatch).toEqual({ ids: [id], marked: true });
  expect(shared.previewId).not.toBe(before.previewId);
  expect(together.previewId).not.toBe(shared.previewId);
  expect(together.emailMatch).toEqual({
    ids: [id, peer].toSorted(),
    marked: true,
  });
  expect(s.searched).toHaveLength(3);
  expect(s.validated.at(-1)).toEqual({
    row: 3,
    record: { id, revision: "r1" },
    values: row.effects,
    emailMatch: together.emailMatch,
  });
  expect(together.changes).toEqual([]);
  expect(together.notes).toEqual([]);
  expect(together.pending).toEqual([]);
});

test("a different holder, a marker without a candidate, or an unproven email addition never transfers an address", async () => {
  const { s, people, read } = review();
  const id = people.know("Ana");
  const peer = people.know("Bea");
  const target = { id, revision: "r1", firstName: "agrees" } as const;

  s.answers.find = ({ row }) => {
    if (row === 2) {
      return { found: "one_person", record: { ...target, id: peer } };
    }

    if (row === 3) {
      return { found: "shared_mailbox", records: [] };
    }

    return row === 4
      ? { found: "shared_mailbox", records: [target, { ...target, id: peer }] }
      : { found: "nobody" };
  };

  const plans = await planHeldRows(
    s.owners,
    await read(
      [2, 3, 4, 5].map((row) =>
        held(row, id, { email: "shared@example.org", tag: "Group" }),
      ),
    ),
  );

  for (const row of [2, 3, 4]) {
    expect(plans.get(row)).toEqual(unavailable);
  }

  expect(plans.get(5)).toMatchObject({
    eligible: true,
    emailMatch: { ids: [], marked: false },
    pending: [
      { field: "email", kept: false, result: "shared@example.org" },
      { field: "tag", kept: false, result: "Group" },
    ],
  });
  expect(s.validated.every(({ record }) => record?.id === id)).toBe(true);
});

test("a mailbox that changed during validation leaves just that row for fresh review", async () => {
  const { s, people, read } = review();
  const id = people.know("Ana");
  const validate = s.answers.validate;

  s.answers.validate = (person) => {
    if (person.row === 4) {
      throw new Error("crm_people_moved");
    }

    return validate?.(person) ?? { outcome: "refused", fields: [] };
  };

  const plans = await planHeldRows(
    s.owners,
    await read([
      held(3, id, { tag: "Group" }),
      held(4, id, { email: "previous@example.org" }),
      held(5, id, { email: "next@example.org" }),
    ]),
  );

  expect(plans.get(3)).toMatchObject({ eligible: true });
  expect(plans.get(4)).toEqual(unavailable);
  expect(plans.get(5)).toMatchObject({ eligible: true });
  expect(s.searched.map(({ row }) => row)).toEqual([4, 5]);
});

test("the file side shows the reviewed cell and the owner gets its confirmed typed value", async () => {
  const { s, people, read } = review();
  const id = people.know("Ana");
  const row = held(2, id, { region: "north" });

  const page = await read([
    { ...row, cells: [{ column: 1, field: "region", value: "North" }] },
  ]);

  const listed = (await planHeldRows(s.owners, page)).get(2);
  const next = (await planHeldRows(s.owners, await read([row]))).get(2);

  if (!listed?.eligible || !next?.eligible) {
    throw new Error("Expected two visible plans");
  }

  expect(s.validated[0]?.values).toEqual([{ field: "region", value: "north" }]);
  expect(listed.changes).toMatchObject([
    { label: "Region", inYourFile: "North", result: "north" },
  ]);
  expect(listed.previewId).not.toBe(next.previewId);
});

test("omission notes and the preview key reveal nothing about a closed, unused column", async () => {
  const { s, people, page, read } = review();
  const id = people.know("Ana");
  page.closed.add(2);
  const row = held(3, id, { tag: "New" });

  const preview = async (value: string) =>
    await planHeldRows(s.owners, {
      ...(await read([
        {
          ...row,
          withheld: ["employer"],
          cells: [...row.cells, { field: "employer", column: 2, value }],
        },
      ])),
      left_out_fields: ["employer"],
    });

  const first = (await preview("Private")).get(3);
  expect(first).toMatchObject({ eligible: true, notes: [] });
  expect((await preview("Different")).get(3)).toEqual(first);
});

test("a positive restriction omitted at import cannot disappear even if the row also has a usable value", async () => {
  const { s, people, read } = review();
  const row = held(2, people.know("Ana"), { tag: "New", no_mail: "yes" });

  const plans = await planHeldRows(s.owners, {
    ...(await read([row])),
    left_out_fields: ["no_mail"],
  });

  expect(plans.get(2)).toEqual(closedColumn);
  expect(s.validated).toEqual([]);
});

test("only the reviewer and the parent import ask for email proof and validation", async () => {
  const { s, people, read } = review();
  const id = people.know("Ana");
  const row = held(2, id, { email: "new@example.org" });
  const page = await read([row]);
  const { actingPerson, importId } = page;

  const owners = {
    ...s.owners,
    findPeople: async (question: Parameters<typeof s.owners.findPeople>[0]) => {
      expect(question).toMatchObject({ actingPerson, importId });

      return await s.owners.findPeople(question);
    },
    validate: async (question: Parameters<typeof s.owners.validate>[0]) => {
      expect(question).toMatchObject({ actingPerson, importId });

      return await s.owners.validate(question);
    },
  };

  const plans = await planHeldRows(owners, page);

  expect(plans.get(2)).toMatchObject({ eligible: true });
  expect(s.searched).toHaveLength(1);
  expect(s.validated).toHaveLength(1);
  expect(s.crm.outbox).toEqual([]);
});

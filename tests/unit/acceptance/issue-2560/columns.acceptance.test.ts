import type { JsonObject } from "@asym/database/types";
import { describe, expect, it } from "vitest";

import type { PeopleField } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { recordedTelemetry } from "../issue-2545/harness";
import { drain } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  confirmHeader,
  pressConfirm,
  saved,
  target,
} from "../issue-2557/harness";
import { failingOnce, recoverImport } from "../issue-2557/job-scenarios";
import {
  columnsStage,
  checked,
  DATE_FILE,
  OMIT_DATE,
  confirmWith,
  labelsOf,
  LEAVE_OUT,
  named,
  OTHER_COLUMNS,
  OTHER_FILE,
  PERSON,
  preparedOf,
  TEMPLATE,
} from "./harness";

const replaced = (column: number, next: JsonObject) =>
  OTHER_COLUMNS.with(column - 1, { column, ...next });

describe("the proposals", () => {
  it("matches a template by its keys, custom fields too, and never as Suggested", async () => {
    const world = await columnsStage();
    const { id } = await named(world, TEMPLATE);

    expect(labelsOf((await preparedOf(world, id)).columns)).toEqual([
      ["first_name", "same_name"],
      ["last_name", "same_name"],
      ["email", "same_name"],
      ["birth_date", "same_name"],
      ["cf_blood_type", "same_name"],
    ]);
  });

  it("suggests for other files, and leaves a column nobody knows open", async () => {
    const world = await columnsStage();
    const { id } = await named(world);

    expect(labelsOf((await preparedOf(world, id)).columns)).toEqual([
      ["first_name", "same_name"],
      ["last_name", "suggested"],
      ["email", "suggested"],
      ["cf_blood_type", "suggested"],
      null,
      null,
    ]);
  });

  it("keeps no suggestion for a heading it hides", async () => {
    const world = await columnsStage();

    const { id } = await named(
      world,
      "First name,Last name,Blood type 55501\nAna,Reyes,A",
    );

    const { columns } = await preparedOf(world, id);

    expect(columns[2]).toMatchObject({ header: "Column 3", proposed: null });
  });
});

describe("an identified restriction column", () => {
  const names = OTHER_COLUMNS.slice(0, 2);

  const content = (header: string, cell = "yes") =>
    `first_name,last_name,${header}\nAna,Reyes,${cell}`;

  const keep = [...names, { column: 3, field: "no_mail" }];
  const omitted = [...names, { column: 3, ...LEAVE_OUT }];

  const refused = {
    outcome: "refused",
    code: "restriction_required",
    present: { columns: [3] },
  };

  const blanks = (field: string, ...blankTokens: string[]) => [
    ...names,
    { column: 3, field, chosen: true, rules: { blankTokens } },
  ];

  it.each([
    "yes",
    " Y ",
    "TrUe",
    "1",
    "\u00A0X\u3000",
    "ja",
    "oui",
    "dnc",
    "✓",
  ])(
    "refuses %s as a blank on both a template and a newly chosen restriction",
    async (token) => {
      const world = await columnsStage();

      for (const heading of ["no_mail", "Preference"]) {
        const record = await named(world, content(heading, token));
        await expect(
          confirmWith(world, record, blanks("no_mail", "No", token)),
        ).resolves.toEqual({ ...refused, code: "restriction_blank" });
        expect((await preparedOf(world, record.id)).view.revision).toBe(
          record.revision,
        );
      }
    },
  );

  it("offers only the fixed restriction blanks even for a newly chosen field", async () => {
    const world = await columnsStage();
    const { id } = await named(world, content("Preference", "ja"));
    const { fields } = await preparedOf(world, id);
    expect(fields.find(({ key }) => key === "no_mail")).toMatchObject({
      kind: "restriction",
      blankTokens: ["N/A", "?", "-", "No"],
    });
  });

  it("keeps an unknown restriction for review and accepts offered blanks and no values", async () => {
    const world = await columnsStage();
    const unknown = await checked(world, content("no_mail", "ja"), keep);
    expect(unknown.plan).toMatchObject({ needsFixing: 1, new: 0 });

    const allowed = ["n/a", "-", "?", "no", "N", "FALSE", "0"];

    const result = await checked(
      world,
      [
        "first_name,last_name,no_mail",
        ...allowed.map((token, i) => `Ana${i},Reyes,${token}`),
      ].join("\n"),
      blanks("no_mail", ...allowed),
    );

    expect(result.plan).toMatchObject({ needsFixing: 0, new: allowed.length });
  });

  it("checks blanks again when a column moves from an ordinary field to a restriction", async () => {
    const world = await columnsStage();

    const ordinary = await checked(
      world,
      content("Preference"),
      blanks("cf_blood_type", "YES"),
    );

    expect(ordinary.plan?.new).toBe(1);
    expect(world.matched[0]?.values.map(({ field }) => field)).toEqual([
      "first_name",
      "last_name",
    ]);
    await expect(
      confirmWith(world, ordinary, blanks("no_mail", "YES")),
    ).resolves.toEqual({ ...refused, code: "restriction_blank" });
  });

  it.each(["x", "ja", "oui", "dnc", "✓"])(
    "stops before staging if a saved blank %s would discard a restriction",
    async (token) => {
      const world = await columnsStage();
      world.offer(
        PERSON.map((field) =>
          field.key === "no_mail" ? { ...field, kind: "yes_no" } : field,
        ),
      );
      const record = await named(world, content("Preference", "X"));

      const confirmed = saved(
        await confirmWith(world, record, blanks("no_mail", token)),
      );

      world.offer(PERSON);
      world.changeCatalog();
      const result = await checkRows(world, target(confirmed));

      expect(result.check?.stopped).toBe("restriction_blank");
      expect(result.plan).toBeUndefined();
      expect(world.matched).toEqual([]);

      const corrected = saved(
        await confirmWith(world, result, blanks("no_mail", "No")),
      );

      const recovered = await checkRows(world, target(corrected));

      expect(recovered.plan?.new).toBe(1);
      expect(world.matched[0]?.values).toContainEqual({
        field: "no_mail",
        value: "X",
      });
    },
  );

  const denied = (field: string) => field !== "no_mail";

  const handedOff = async (withheld: boolean) => {
    const s = await columnsStage();

    const { id } = await checked(
      s,
      [
        "first_name,last_name,Preference",
        "Ana,Reyes,yes",
        "Ben,Okoro,Y",
        "Cy,Lee,True",
        "Di,Moss,1",
        "Eli,Tran, X ",
        "Fran,Diaz,No",
        "Gus,Smith,N/A",
      ].join("\n"),
      blanks("no_mail", "No", "n/a"),
    );

    await s.handToColleague();

    if (withheld) {
      s.answers.mayEdit = denied;
    }

    const confirmed = await pressConfirm(s, id, {
      notWritten: withheld ? ["no_mail"] : [],
    });

    if (confirmed.outcome === "refused" || confirmed.job === undefined) {
      throw new Error("Confirm gave no job");
    }

    await sendJob(confirmed.job, s.planBox.dispatcher);

    const job = createPeopleImportJob({
      owners: s.owners,
      access: s.ports.access,
      registry: REGISTRY,
      telemetry: recordedTelemetry().ports,
    });

    return { s, id, job };
  };

  it.each(["at handoff", "before writing"])(
    "keeps all five yes values distinct from blanks when edit access ends %s",
    async (when) => {
      const { s, id, job } = await handedOff(when === "at handoff");
      s.answers.mayEdit = denied;
      await drain(s.world.work, job, s.planBox);
      const outcomes = await s.world.outcomes(id);

      expect(
        outcomes.map(({ outcome, reason_code }) => [outcome, reason_code]),
      ).toEqual([
        ...Array.from({ length: 5 }, () => [
          "not_added",
          "restriction_not_saved",
        ]),
        ["added", null],
        ["added", null],
      ]);
      expect(s.asked.map(({ origin }) => origin.row)).toEqual([7, 8]);
    },
  );

  it("recovers each recorded restriction if edit access ends after the owner wrote", async () => {
    const { s, id, job } = await handedOff(false);
    const { work } = s.world;
    const broken = failingOnce(work, "record_import_outcomes", "before");
    await expect(drain(broken, job, s.planBox)).rejects.toThrow(/./u);
    await expect(s.world.outcomes(id)).resolves.toEqual([]);
    s.answers.mayEdit = denied;
    await recoverImport(s.world, s.planBox);
    await drain(work, job, s.planBox);
    const outcomes = await s.world.outcomes(id);

    expect(s.people.size).toBe(7);
    expect(
      outcomes.map(({ added_record_id: person }) =>
        person === null ? null : [...s.crm.personOf(person).restrictions],
      ),
    ).toEqual([...Array.from({ length: 5 }, () => ["no_mail"]), [], []]);
  });

  it.each([
    ["leave out", LEAVE_OUT],
    ["choose an ordinary field", { field: "cf_blood_type", chosen: true }],
    ["choose a different restriction", { field: "no_contact" }],
  ] as const)("refuses to %s for an exact template key", async (_, choice) => {
    const world = await columnsStage();
    world.offer([
      ...PERSON,
      {
        key: "no_contact",
        label: "No contact",
        kind: "restriction",
        required: false,
        cardinality: "single",
      },
    ]);
    const record = await named(world, content("no_mail"));

    await expect(
      confirmWith(world, record, [...names, { column: 3, ...choice }]),
    ).resolves.toEqual(refused);
    expect((await preparedOf(world, record.id)).view.revision).toBe(
      record.revision,
    );
  });

  it.each([
    "NO_MAIL",
    "no_\u200Bmail",
    "\u200Bno_mail",
    "NO_MAİL",
    "no_maıl",
    "ｎｏ＿ｍａｉｌ",
    "ＮＯ＿ＭＡＩＬ",
    "no_mail\uFE0E",
    "n\u{E0100}o_mail",
  ])(
    "keeps an exact restriction key through case and format changes in %s",
    async (header) => {
      const world = await columnsStage();
      const record = await named(world, content(header));

      expect
        .soft((await preparedOf(world, record.id)).columns[2])
        .toMatchObject({
          proposed: "no_mail",
          proposedAs: "same_name",
          restriction: "no_mail",
        });
      await expect(confirmWith(world, record, omitted)).resolves.toEqual(
        refused,
      );
    },
  );

  it("requires confirmation, then lets the existing check decide an unknown value", async () => {
    const world = await columnsStage();
    const record = await named(world, content("no_mail", "XQ"));
    const { columns } = await preparedOf(world, record.id);

    expect(columns[2]).toMatchObject({
      restriction: "no_mail",
      proposed: "no_mail",
      field: null,
    });
    await expect(confirmWith(world, record, names)).resolves.toEqual(refused);
    const confirmed = saved(await confirmWith(world, record, keep));
    const result = await checkRows(world, target(confirmed));

    expect(result.plan?.needsFixing).toBe(1);
  });

  it.each([
    ["an unrelated heading", "Shoes", null],
    ["a similar heading", "No mails", "suggested"],
    ["a display name", "No mail", "same_name"],
  ] as const)(
    "does not infer a restriction from %s or its value",
    async (_, header, as) => {
      const world = await columnsStage();
      const record = await named(world, content(header));
      const { columns } = await preparedOf(world, record.id);

      expect(columns[2]?.proposedAs ?? null).toBe(as);
      expect(columns[2]?.proposed).toBe(as === null ? null : "no_mail");
      expect(columns[2]?.restriction).toBeUndefined();
      await expect(confirmWith(world, record, omitted)).resolves.toMatchObject({
        outcome: "recorded",
      });
    },
  );

  it.each([LEAVE_OUT, { field: "no_mail" }])(
    "requires a corrected file for two nonempty columns locked to the same restriction (%j)",
    async (choice) => {
      const world = await columnsStage();

      const record = await named(
        world,
        "first_name,last_name,no_mail,no_mail\nAna,Reyes,yes,no",
      );

      await expect(
        confirmWith(world, record, [...keep, { column: 4, ...choice }]),
      ).resolves.toEqual({
        outcome: "refused",
        code: "restriction_repeated",
        present: { columns: [3, 4] },
      });
    },
  );

  it("names every nonempty column that holds the same restriction", async () => {
    const world = await columnsStage();

    const record = await named(
      world,
      "first_name,last_name,no_mail,NO_MAIL,no_mail\nAna,Reyes,yes,no,yes",
    );

    await expect(confirmWith(world, record, keep)).resolves.toEqual({
      outcome: "refused",
      code: "restriction_repeated",
      present: { columns: [3, 4, 5] },
    });
  });

  it("ignores an empty second column locked to the same restriction", async () => {
    const world = await columnsStage();

    const record = await named(
      world,
      "first_name,last_name,no_mail,no_mail\nAna,Reyes,yes,",
    );

    await expect(confirmWith(world, record, keep)).resolves.toMatchObject({
      outcome: "recorded",
    });
  });

  it("leaves an empty template column alone", async () => {
    const world = await columnsStage();
    const record = await named(world, content("no_mail", ""));

    await expect(confirmWith(world, record, names)).resolves.toMatchObject({
      outcome: "recorded",
    });
  });

  it("keeps a chosen restriction even when the same names are read from another row", async () => {
    const world = await columnsStage();
    const header = "first_name,last_name,Email";

    const record = await named(
      world,
      [header, header, "Ana,Reyes,yes"].join("\n"),
    );

    const confirmed = saved(await confirmWith(world, record, keep));

    await expect(confirmWith(world, confirmed, omitted)).resolves.toEqual(
      refused,
    );
    await expect(
      confirmWith(world, confirmed, [...names, { column: 3, field: "email" }]),
    ).resolves.toEqual(refused);

    const again = await confirmHeader(world, confirmed, 1);
    expect(again.outcome).toBe("existing");
    expect((await preparedOf(world, record.id)).columns[2]).toMatchObject({
      field: "no_mail",
      restriction: "no_mail",
    });

    const reread = saved(await confirmHeader(world, confirmed, 2));

    expect((await preparedOf(world, record.id)).columns[2]).toMatchObject({
      field: null,
      proposed: null,
      restriction: "no_mail",
    });
    await expect(confirmWith(world, reread, omitted)).resolves.toEqual(refused);
    await expect(confirmWith(world, reread, keep)).resolves.toMatchObject({
      outcome: "recorded",
    });
  });

  it("does not turn a saved restriction into ordinary text when the catalog changes", async () => {
    const world = await columnsStage();
    const record = await named(world, content("Preference"));
    const confirmed = saved(await confirmWith(world, record, keep));
    world.offer(
      PERSON.map((field) =>
        field.key === "no_mail" ? { ...field, kind: "text" } : field,
      ),
    );
    world.changeCatalog();

    await expect(confirmWith(world, confirmed, keep)).resolves.toEqual(refused);
    const result = await checkRows(world, target(confirmed));

    expect(result.check?.stopped).toBe("restriction_required");
    expect(result.plan).toBeUndefined();
  });
});

describe("the example values", () => {
  it("shows the first three cells that hold something", async () => {
    const world = await columnsStage();
    const { id } = await named(world);

    expect(
      (await preparedOf(world, id)).columns.map(({ examples }) => examples),
    ).toEqual([
      ["Ana", "Ben", "Cy"],
      ["Reyes", "Okoro", "Lindqvist"],
      ["ana@example.org", "cy@example.org", "di@example.org"],
      ["A", "O", "B"],
      ["38", "41", "44"],
      ["Sings"],
    ]);
  });

  it("finds them far below the row of names too", async () => {
    const world = await columnsStage();
    const blank = Array.from({ length: 40 }, (_, row) => `Ana${row},Reyes,`);

    const { id } = await named(
      world,
      ["First name,Last name,Notes", ...blank, "Ben,Okoro,Late"].join("\n"),
    );

    expect((await preparedOf(world, id)).columns[2]?.examples).toEqual([
      "Late",
    ]);
  });

  it("cuts a long one off where everybody can see it", async () => {
    const world = await columnsStage();

    const { id } = await named(
      world,
      `First name,Last name,Notes\nAna,Reyes,${"long ".repeat(40)}`,
    );

    const example = (await preparedOf(world, id)).columns[2]?.examples?.[0];

    expect(example).toMatch(/^long .*…$/u);
    expect(example?.length).toBeLessThanOrEqual(61);
  });

  it("shows none of a column Asym refuses or doubts", async () => {
    const world = await columnsStage();

    const { id } = await named(
      world,
      [
        "First name,Last name,SSN,Order",
        "Ana,Reyes,secret,open",
        "Ben,Okoro,secret,4111 1111 1111 1111",
        "Cy,Moss,secret,4111 1111 1111 1111",
        "Di,Lind,secret,4111 1111 1111 1111",
      ].join("\n"),
    );

    const { columns } = await preparedOf(world, id);

    expect(columns.map(({ examples }) => examples)).toEqual([
      ["Ana", "Ben", "Cy"],
      ["Reyes", "Okoro", "Moss"],
      [],
      [],
    ]);
    expect(JSON.stringify(columns)).not.toMatch(/secret|open|4111/u);
  });

  it("shows no number beside a protected column that may have moved out of it", async () => {
    const world = await columnsStage();

    const { id } = await named(
      world,
      [
        "First name,SSN,Notes,Order",
        "Ana,,900456789,17",
        "Ben,secret,900456780,18",
        "Cy,secret,Sings,19",
      ].join("\n"),
    );

    const { columns } = await preparedOf(world, id);

    expect(columns.map(({ examples }) => examples)).toEqual([
      ["Ana", "Ben", "Cy"],
      [],
      ["Sings"],
      ["17", "18", "19"],
    ]);
  });
});

describe("the decisions", () => {
  it("keeps the label a confirmed match had, and says who picked another field", async () => {
    const world = await columnsStage();
    const record = await named(world);

    const { id } = saved(
      await confirmWith(world, record, [
        { column: 1, field: "first_name" },
        { column: 2, field: "last_name", chosen: true },
        { column: 3, field: "email" },
        { column: 4, field: "no_mail" },
        { column: 5, ...LEAVE_OUT },
        { column: 6, field: null, reason: "not_sure" },
      ]),
    );

    const { columns } = await preparedOf(world, id);

    expect(
      columns.map(({ field, chosen, proposedAs, reason }) => [
        field,
        chosen === true ? "chosen" : proposedAs,
        reason,
      ]),
    ).toEqual([
      ["first_name", "same_name", undefined],
      ["last_name", "chosen", undefined],
      ["email", "suggested", undefined],
      ["no_mail", "chosen", undefined],
      [null, undefined, "not_needed"],
      [null, undefined, "not_sure"],
    ]);
  });

  it("uses no suggestion before somebody confirms it", async () => {
    const world = await columnsStage();
    const { id } = await named(world);

    expect(
      (await preparedOf(world, id)).columns.map(({ field }) => field),
    ).toEqual(Array.from({ length: 6 }, () => null));
  });

  it("names every column nobody decided about, and never an empty one", async () => {
    const world = await columnsStage();
    const record = await named(world);

    await expect(
      confirmWith(world, record, [
        ...OTHER_COLUMNS.slice(0, 3),
        { column: 5, field: null },
      ]),
    ).resolves.toEqual({
      outcome: "refused",
      code: "columns_not_confirmed",
      present: { columns: [4, 5, 6] },
    });
    await expect(confirmWith(world, record)).resolves.toMatchObject({
      outcome: "recorded",
    });
  });

  it("names both columns on one field", async () => {
    const world = await columnsStage();

    await expect(
      confirmWith(
        world,
        await named(world),
        replaced(5, { field: "email", chosen: true }),
      ),
    ).resolves.toEqual({
      outcome: "refused",
      code: "columns_not_confirmed",
      present: { columns: [3, 5], fields: ["Email"] },
    });
  });

  it("names each required field without a column", async () => {
    const world = await columnsStage();

    await expect(
      confirmWith(world, await named(world), replaced(2, LEAVE_OUT)),
    ).resolves.toEqual({
      outcome: "refused",
      code: "required_columns_missing",
      present: { fields: ["Last name"] },
    });
  });

  it("takes no field Asym doesn't have", async () => {
    const world = await columnsStage();

    await expect(
      confirmWith(
        world,
        await named(world),
        replaced(5, { field: "shoe_size", chosen: true }),
      ),
    ).resolves.toEqual({
      outcome: "refused",
      code: "columns_not_confirmed",
      present: { columns: [5] },
    });
  });

  it("takes no reason it doesn't know", async () => {
    const world = await columnsStage();

    await expect(
      confirmWith(
        world,
        await named(world),
        replaced(5, { field: null, reason: "Shoes of Ana" }),
      ),
    ).resolves.toEqual({ outcome: "refused", code: "request_refused" });
  });
});

describe("the fields a person may edit", () => {
  it("offers and proposes no other field, and the column can still be left out", async () => {
    const world = await columnsStage();
    world.answers.mayEdit = (field) => field !== "cf_blood_type";

    const record = await named(world);
    const { columns, fields } = await preparedOf(world, record.id);

    expect(columns[3]).toMatchObject({ proposed: null });
    expect(fields.map(({ key }) => key)).toEqual(
      PERSON.map(({ key }) => key).filter((key) => key !== "cf_blood_type"),
    );
    await expect(confirmWith(world, record)).resolves.toEqual({
      outcome: "refused",
      code: "field_not_editable",
      present: { columns: [4], fields: ["Blood type"] },
    });
    await expect(
      confirmWith(world, record, replaced(4, LEAVE_OUT)),
    ).resolves.toMatchObject({ outcome: "recorded" });
  });

  it("names a required field the person can't edit", async () => {
    const world = await columnsStage();
    world.answers.mayEdit = (field) => field !== "last_name";

    const record = await named(world);

    expect((await preparedOf(world, record.id)).lockedFields).toEqual([
      "Last name",
    ]);
    await expect(
      confirmWith(world, record, replaced(2, LEAVE_OUT)),
    ).resolves.toEqual({
      outcome: "refused",
      code: "required_field_not_editable",
      present: { fields: ["Last name"] },
    });
  });

  it("trusts no answer that isn't a clear yes for each field", async () => {
    const world = await columnsStage();
    const record = await named(world);

    Object.assign(world.owners, {
      mayEditFields: async () => await Promise.resolve([true]),
    });

    await expect(preparedOf(world, record.id)).rejects.toThrow(
      "unexpected_failure",
    );
    await expect(confirmWith(world, record)).rejects.toThrow(
      "unexpected_failure",
    );
  });

  it("asks for the person who is looking", async () => {
    const world = await columnsStage();
    const people = new Set<string>();

    world.answers.mayEdit = (_, person) => {
      people.add(person);

      return true;
    };

    await preparedOf(world, (await named(world, OTHER_FILE)).id);

    expect([...people]).toEqual([world.caller().subject.personId]);
  });
});

describe("a match with a field the person can't edit", () => {
  const proposedFor = async (
    content: string,
    locked: readonly string[],
    offered: readonly PeopleField[] = PERSON,
  ) => {
    const world = await columnsStage();
    world.offer(offered);
    world.answers.mayEdit = (field) => !locked.includes(field);

    return labelsOf(
      (await preparedOf(world, (await named(world, content)).id)).columns,
    );
  };

  const NAMES = ["First name,Last name", "Ana,Reyes"];

  const withColumn = (header: string, value = "x") =>
    NAMES.map((line, row) => `${line},${row === 0 ? header : value}`).join(
      "\n",
    );

  const workEmail = {
    key: "work_email",
    label: "Email work",
    kind: "text",
    required: false,
    cardinality: "single",
  } as const;

  it.each([
    ["the name of a field", "Email"],
    ["the key of a field, as in our template", "email"],
    ["a common name", "E-mail Address"],
    ["a similar name", "Emails"],
  ])("offers nothing in its place for %s", async (_, header) => {
    const offered = [...PERSON, { ...workEmail, label: "Emaill" }];

    await expect(proposedFor(withColumn(header), [], offered)).resolves.toEqual(
      [
        ["first_name", "same_name"],
        ["last_name", "same_name"],
        ["email", expect.any(String)],
      ],
    );
    await expect(
      proposedFor(withColumn(header), ["email"], offered),
    ).resolves.toEqual([
      ["first_name", "same_name"],
      ["last_name", "same_name"],
      null,
    ]);
  });

  it("offers neither of two equal fields when the person can edit one of them", async () => {
    const offered = [...PERSON, { ...workEmail, label: "Blood type" }];

    await expect(
      proposedFor(withColumn("Blood type"), ["cf_blood_type"], offered),
    ).resolves.toEqual([
      ["first_name", "same_name"],
      ["last_name", "same_name"],
      null,
    ]);
  });

  it("keeps no field for a column that is empty or refused", async () => {
    await expect(
      proposedFor(
        "First name,Given name,Last name,Email,E-mail Address\n,Ana,Reyes,,ana@example.org",
        [],
      ),
    ).resolves.toEqual([
      null,
      ["first_name", "suggested"],
      ["last_name", "same_name"],
      null,
      ["email", "suggested"],
    ]);
  });
});

describe("columns after they were confirmed or read again", () => {
  it("keeps no example of a column that is left out, and changes no earlier version", async () => {
    const world = await columnsStage();
    const record = await named(world);

    const examples = async () =>
      (await preparedOf(world, record.id)).columns.map(
        ({ examples: shown }) => shown?.length ?? 0,
      );

    await expect(examples()).resolves.toEqual([3, 3, 3, 3, 3, 1]);
    saved(await confirmWith(world, record));
    await expect(examples()).resolves.toEqual([3, 3, 3, 3, 0, 0]);
  });

  it("keeps date counts but no date examples on reread after omission", async () => {
    const world = await columnsStage();
    const record = await named(world, DATE_FILE);

    const date = async () =>
      (await preparedOf(world, record.id)).columns[2]?.dates;

    expect(JSON.stringify(await date())).toContain("03/04/2019");
    saved(await confirmWith(world, record, OMIT_DATE));
    const reread = await date();
    expect(reread).toMatchObject({ readable: 1, differs: true });
    expect(reread?.choices.map(({ cell, reads }) => [cell, reads])).toEqual([
      [null, null],
      [null, null],
    ]);
  });

  it("takes no decision about columns that were read again meanwhile", async () => {
    const world = await columnsStage();
    const record = await named(world);

    const again = await world.commands.confirmHeader(world.caller(), {
      ...target(record),
      headerRow: 2,
      separator: ",",
    });

    expect(again.outcome).toBe("recorded");
    await expect(confirmWith(world, record)).resolves.toMatchObject({
      outcome: "refused",
      code: "changed_elsewhere",
    });
  });
});

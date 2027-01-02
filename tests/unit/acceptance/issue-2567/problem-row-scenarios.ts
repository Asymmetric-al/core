import { randomUUID } from "node:crypto";

import { expect, test } from "vitest";

import { row as sheetRow, text } from "../issue-2087/harness";
import { inspect } from "../issue-2550/harness";
import {
  checkRows,
  confirmHeader,
  MATCHES,
  readImport,
  saved,
  stage,
  target,
  toReview,
  turnOn,
  upload,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { HEADER } from "../issue-2561/people";
import { readSheet, uploadWorkbook } from "../issue-2564/harness";

const CARD = "4111 1111 1111 1111";

const downloaded = async (s: Stage, importId: string, planRevision = 1) => {
  const result = await s.commands.downloadRows(
    s.caller(),
    { importId, planRevision },
    { record: async () => await Promise.resolve() },
  );

  if (result.outcome === "refused") {
    throw new Error(result.code);
  }

  return inspect(
    Buffer.from(await new Response(result.stream).arrayBuffer()),
  ).cells();
};

export function problemRowScenarios(open: () => Promise<World>) {
  const setup = async () => {
    const world = await open();
    await turnOn(world);

    return stage(world);
  };

  const fixLastName = async (
    s: Stage,
    record: Awaited<ReturnType<typeof toReview>>,
    value: string,
  ) =>
    saved(
      await s.commands.editRows(s.caller(), {
        ...target(record),
        planRevision: 1,
        action: "fix",
        row: 2,
        column: 2,
        seen: "",
        value,
      }),
    );

  test("each downloaded row says what is wrong with it, by the heading of its column", async () => {
    const s = await setup();

    const record = await toReview(
      s,
      [
        HEADER,
        "Ana,,a@file,",
        "Bea,Reyes,b@file; bea@file,",
        "Total,,,1234",
        ",,d@file,",
        "Eve,Reyes,e@file,",
      ].join("\n"),
      1,
    );

    const cells = await downloaded(s, record.id);

    const reasons = [2, 3, 4, 5].map((row) => cells.get(`E${row}`)?.value);

    expect(reasons).toEqual([
      "Last Name: A required value is missing.",
      "Email: One cell holds more than one email or phone number.",
      "First name: This row looks like a total, not a person.",
      "First name: A required value is missing. Last Name: A required value is missing.",
    ]);
  });

  test.each(["catalog", "policy"] as const)(
    "a fixed row and a left-out row survive a check after the %s changes",
    async (changed) => {
      const s = await setup();

      const record = await toReview(
        s,
        [HEADER, "Ana,,a@file,", "Bea,,b@file,", "Cal,Reyes,c@file,"].join(
          "\n",
        ),
        1,
      );

      const fixed = await fixLastName(s, record, "Chen");

      const left = saved(
        await s.commands.editRows(s.caller(), {
          ...target(fixed),
          planRevision: 1,
          action: "exclude",
          row: 3,
        }),
      );

      if (changed === "catalog") {
        s.changeCatalog();
      } else {
        s.changePolicy();
      }

      const again = await checkRows(s, target(left));

      expect(again.plan?.groups).toMatchObject({
        new: 2,
        left_out: 1,
        needs_fixing: 0,
      });
    },
  );

  test("Review and the download keep a value beyond the last heading and a column the person accepted", async () => {
    const s = await setup();
    const { fields } = await s.owners.peopleFields(s.caller().subject);

    s.offer([
      ...fields,
      {
        key: "member_number",
        label: "Member number",
        kind: "text",
        cardinality: "single",
        required: false,
      },
    ]);

    const record = await toReview(
      s,
      [
        HEADER,
        `Ana,Reyes,a@file,${CARD},EXTRA`,
        `Bea,,b@file,${CARD}`,
        `Cal,Reyes,c@file,${CARD}`,
      ].join("\n"),
      1,
      [
        ...MATCHES.slice(0, 3),
        {
          column: 4,
          field: "member_number",
          rules: { override: { reason: "Membership numbers" } },
        },
      ],
    );

    const read = async (group: string, search?: string) =>
      await s.queries.readRows(s.caller(), {
        importId: record.id,
        planRevision: 1,
        group,
        afterRow: 0,
        ...(search && { search }),
      });

    const accepted = { column: 4, value: CARD };

    await expect(read("needs_fixing")).resolves.toMatchObject({
      rows: [
        {
          row: 2,
          cells: [{}, {}, {}, accepted, { column: 5, value: "EXTRA" }],
        },
        { row: 3, cells: [{}, {}, accepted] },
      ],
    });
    await expect(read("new")).resolves.toMatchObject({
      rows: [{ row: 4, cells: [{}, {}, {}, accepted] }],
    });
    await expect(read("needs_fixing", "extra")).resolves.toMatchObject({
      rows: [{ row: 2 }],
    });

    const cells = await downloaded(s, record.id);

    expect(cells.get("D2")?.value).toBe(CARD);
    expect(cells.get("D3")?.value).toBe(CARD);
    expect(cells.get("E1")?.value).toBe("Column 5");
    expect(cells.get("E2")?.value).toBe("EXTRA");
    expect(cells.get("E3")?.value ?? "").toBe("");
    expect(cells.get("F1")?.value).toBe("Reason");
    expect(cells.get("F2")?.value).toBe(
      "Column 5: This row has more values than there are columns.",
    );
  });

  test("a date fixed in a column without one readable date is read by its year first", async () => {
    const s = await setup();
    const { fields } = await s.owners.peopleFields(s.caller().subject);

    s.offer([
      ...fields,
      {
        key: "born",
        label: "Date of birth",
        kind: "date",
        cardinality: "single",
        required: false,
      },
    ]);

    const record = await toReview(
      s,
      [HEADER, "Ana,Reyes,a@file,not known", "Bea,Lee,b@file,"].join("\n"),
      1,
      [...MATCHES.slice(0, 3), { column: 4, field: "born" }],
    );

    expect(record.plan?.groups).toMatchObject({ needs_fixing: 1, new: 1 });

    const fixAs = async (
      from: typeof record,
      planRevision: number,
      seen: string,
      value: string,
    ) =>
      await checkRows(
        s,
        target(
          saved(
            await s.commands.editRows(s.caller(), {
              ...target(from),
              planRevision,
              action: "fix",
              row: 2,
              column: 4,
              seen,
              value,
            }),
          ),
        ),
      );

    const unclear = await fixAs(record, 1, "not known", "03/12/1980");

    expect(unclear.plan?.groups).toMatchObject({ needs_fixing: 1, new: 1 });
    s.matched.length = 0;

    const clear = await fixAs(unclear, 2, "03/12/1980", "1980-03-12");

    expect(clear.plan?.groups).toMatchObject({ needs_fixing: 0, new: 2 });
    expect(s.matched[0]?.values).toContainEqual({
      field: "born",
      value: "1980-03-12",
      date: "1980-03-12",
    });
  });

  test("fixes set aside for the original file stay away from the next upload", async () => {
    const s = await setup();
    const content = [HEADER, "Ana,,a@file,", "Bea,Lee,b@file,"].join("\n");
    const record = await toReview(s, content, 1);
    const fixed = await fixLastName(s, record, "Wrong");

    const aside = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(fixed),
        columns: MATCHES,
        resetEdits: true,
      }),
    );

    const file = saved(
      await upload(s, await readImport(s, aside.id), `${content}\n`),
    );

    const columns = saved(await confirmHeader(s, file, 1));

    const mapped = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(columns),
        columns: MATCHES,
      }),
    );

    const again = await checkRows(s, target(mapped));
    expect(again.plan?.groups).toMatchObject({ needs_fixing: 1, new: 1 });

    const fixedAgain = saved(
      await s.commands.editRows(s.caller(), {
        ...target(again),
        planRevision: again.plan?.revision ?? 0,
        action: "fix",
        row: 2,
        column: 2,
        seen: "",
        value: "Right",
      }),
    );

    const last = await checkRows(s, target(fixedAgain));
    expect(last.plan?.groups).toMatchObject({ needs_fixing: 0, new: 2 });
  });

  const PRIVATE = "yes - legal";

  const restricted = async () => {
    const world = await open();
    await turnOn(world);
    const s = stage(world);
    const { fields } = await s.owners.peopleFields(s.caller().subject);

    s.offer([
      ...fields,
      {
        key: "no_mail",
        label: "No mail",
        kind: "restriction",
        cardinality: "single",
        required: false,
      },
    ]);

    const record = await toReview(
      s,
      [
        "First name,Last name,Email,Preference",
        `Ana,Reyes,a@file,${PRIVATE}`,
        "Bea,,b@file,yes",
        "Cal,Reyes,c@file,yes",
      ].join("\n"),
      1,
      [...MATCHES.slice(0, 3), { column: 4, field: "no_mail", chosen: true }],
    );

    const rows = async (group: string, search?: string) =>
      await s.queries.readRows(s.caller(), {
        importId: record.id,
        planRevision: 1,
        group,
        afterRow: 0,
        ...(search && { search }),
      });

    const fix = async (
      row: number,
      column: number,
      seen: string,
      value: string,
    ) =>
      await s.commands.editRows(s.caller(), {
        ...target(await readImport(s, record.id)),
        planRevision: 1,
        action: "fix",
        row,
        column,
        seen,
        value,
      });

    return { s, record, recorded: world.recorded, rows, fix };
  };

  test("a person who can't use a restriction neither sees its values nor changes them", async () => {
    const { s, record, recorded, rows, fix } = await restricted();

    await expect(rows("needs_fixing", PRIVATE)).resolves.toMatchObject({
      rows: [{ row: 2 }],
    });

    s.answers.mayEdit = (field) => field !== "no_mail";
    const found = await rows("needs_fixing");

    expect(found).toMatchObject({
      rows: [
        {
          row: 2,
          cells: [{ column: 1 }, { column: 2 }, { column: 3 }],
          repairs: [{ column: 4, label: "Column 4", value: null }],
          problems: [{ label: "Column 4" }],
        },
        { row: 3, repairs: [{ column: 2, value: "" }] },
      ],
    });
    expect(JSON.stringify(found)).not.toContain("legal");
    expect(JSON.stringify(found)).not.toContain("Preference");
    await expect(rows("needs_fixing", PRIVATE)).resolves.toMatchObject({
      rows: [],
    });
    await expect(rows("needs_fixing", "Ana")).resolves.toMatchObject({
      rows: [{ row: 2 }],
    });

    const before = await recorded();

    await expect(fix(2, 4, PRIVATE, "")).resolves.toMatchObject({
      code: "access_refused",
    });
    await expect(
      s.commands.editRows(s.caller(), {
        ...target(await readImport(s, record.id)),
        planRevision: 1,
        action: "replace",
        column: 4,
        find: "legal",
        replacement: "",
        whole: false,
        matchCase: false,
        preview: true,
      }),
    ).resolves.toMatchObject({ code: "access_refused" });
    await expect(recorded()).resolves.toEqual(before);

    const cells = await downloaded(s, record.id);

    expect(cells.get("D1")?.value).toBe("Column 4");
    expect(cells.get("D2")?.value ?? "").toBe("");
    expect(cells.get("D3")?.value ?? "").toBe("");
    expect(cells.get("E2")?.value).toMatch(/^Column 4: /u);
    expect(cells.get("A2")?.value).toBe("Ana");

    s.answers.mayEdit = () => true;
    await expect(fix(2, 4, PRIVATE, "yes")).resolves.toMatchObject({
      outcome: "recorded",
    });
  });

  test("a search finds a corrected cell by its new value and no longer by the old one", async () => {
    const { rows, fix } = await restricted();

    await expect(fix(3, 2, "", "Okonkwo")).resolves.toMatchObject({
      outcome: "recorded",
    });
    await expect(rows("needs_fixing", "okonkwo")).resolves.toMatchObject({
      rows: [{ row: 3 }],
    });
    await expect(fix(2, 4, PRIVATE, "yes")).resolves.toMatchObject({
      outcome: "recorded",
    });
    await expect(rows("needs_fixing", PRIVATE)).resolves.toMatchObject({
      rows: [],
    });
  });

  test("a person sees a field they can't edit but can't fix it", async () => {
    const { s, record, rows, fix } = await restricted();
    s.answers.mayEdit = (field) => field !== "last_name";

    await expect(rows("needs_fixing")).resolves.toMatchObject({
      rows: [
        { row: 2, cells: [{}, { column: 2, value: "Reyes" }, {}, {}] },
        { row: 3, repairs: [{ column: 2, value: null }] },
      ],
    });
    await expect(fix(3, 2, "", "Smith")).resolves.toMatchObject({
      code: "access_refused",
    });

    const cells = await downloaded(s, record.id);

    expect(cells.get("B2")?.value).toBe("Reyes");
    expect(cells.get("D2")?.value).toBe(PRIVATE);
  });

  test("a person can't take back a fix in a field that is closed to them now", async () => {
    const { s, record, recorded } = await restricted();
    const fixed = { ...target(record), planRevision: 1 };

    saved(
      await s.commands.editRows(s.caller(), {
        ...fixed,
        action: "fix",
        row: 2,
        column: 4,
        seen: PRIVATE,
        value: "yes",
      }),
    );

    const undo = async () =>
      await s.commands.editRows(s.caller(), {
        ...target(await readImport(s, record.id)),
        planRevision: 1,
        action: "undo",
        undoOperationId: fixed.operationId,
      });

    s.answers.mayEdit = (field) => field !== "no_mail";
    const before = await recorded();

    await expect(undo()).resolves.toMatchObject({ code: "access_refused" });
    await expect(recorded()).resolves.toEqual(before);

    s.answers.mayEdit = () => true;
    await expect(undo()).resolves.toMatchObject({ outcome: "recorded" });
  });

  test.each(["łegal", "LÉGAL", "legal"])(
    "a search for %s finds a restriction only for a person who can use it",
    async (search) => {
      const { s, rows } = await restricted();

      await expect(rows("needs_fixing", search)).resolves.toMatchObject({
        rows: [{ row: 2 }],
      });

      s.answers.mayEdit = (field) => field !== "no_mail";

      await expect(rows("needs_fixing", search)).resolves.toMatchObject({
        rows: [],
      });
    },
  );

  test("the widest row downloads, and its reason names the value that has no column left", async () => {
    const s = await setup();

    const record = await toReview(
      s,
      [
        HEADER,
        `Ana,Lee,a@file,x${",x".repeat(16_379)},last`,
        "Bea,,b@file,",
      ].join("\n"),
      1,
    );

    const cells = await downloaded(s, record.id);

    expect(cells.get("XFD1")?.value).toBe("Reason");
    expect(cells.get("XFC2")?.value).toBe("x");
    expect(cells.get("XFD2")?.value).toContain(
      "Column 16,384: This value doesn't fit in a spreadsheet, so it isn't in this file.",
    );
    expect(cells.get("XFD3")?.value).not.toContain("doesn't fit");
  }, 60_000);

  test("a very long heading doesn't crowd out what else is missing from its row", async () => {
    const s = await setup();
    const heading = "H".repeat(32_767);

    const record = await toReview(
      s,
      [
        `${heading},Last name,Email,Employer`,
        `${"a".repeat(32_768)},Lee,a@file,x${",x".repeat(16_379)},last`,
        "Bea,,b@file,",
      ].join("\n"),
      1,
    );

    const cells = await downloaded(s, record.id);
    const reason = cells.get("XFD2")?.value;

    expect(cells.get("A1")?.value).toBe(heading);
    expect(reason).toContain("Column 1: This value doesn't fit");
    expect(reason).toContain("Column 16,384: This value doesn't fit");
  }, 60_000);

  test("a value too long for a spreadsheet cell stays out of the download, and its row says so", async () => {
    const s = await setup();
    const long = "x".repeat(32_768);

    const record = await toReview(
      s,
      [HEADER, `${long},,a@file,`, "Bea,,b@file,"].join("\n"),
      1,
    );

    const cells = await downloaded(s, record.id);

    expect(cells.get("A2")?.value ?? "").toBe("");
    expect(cells.get("C2")?.value).toBe("a@file");
    expect(cells.get("E2")?.value).toBe(
      "First name: This value doesn't fit in a spreadsheet, so it isn't in this file. You can see it in Review. Last Name: A required value is missing.",
    );
    expect(cells.get("A3")?.value).toBe("Bea");
  });

  test("a spreadsheet error stays a problem after its fix is taken back", async () => {
    const s = await setup();

    const file = await uploadWorkbook(s, {
      sheets: [
        {
          name: "People",
          rows:
            sheetRow(1, text("A1", "First name"), text("B1", "Last name")) +
            sheetRow(2, text("A2", "Ana"), '<c r="B2" t="e"><v>#REF!</v></c>') +
            sheetRow(3, text("A3", "Bea"), text("B3", "Lee")),
        },
      ],
    });

    const read = saved(await readSheet(s, file, 1));

    const headed = saved(
      await s.commands.confirmHeader(s.caller(), {
        ...target(read),
        sheet: 1,
        headerRow: 1,
      }),
    );

    const mapped = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(headed),
        columns: MATCHES.slice(0, 2),
      }),
    );

    const record = await checkRows(s, target(mapped));
    expect(record.plan?.groups).toMatchObject({ needs_fixing: 1, new: 1 });

    const operationId = randomUUID();

    const fixed = saved(
      await s.commands.editRows(s.caller(), {
        ...target(record),
        operationId,
        planRevision: 1,
        action: "fix",
        row: 2,
        column: 2,
        seen: "#REF!",
        value: "Reyes",
      }),
    );

    const back = saved(
      await s.commands.editRows(s.caller(), {
        ...target(fixed),
        planRevision: 1,
        action: "undo",
        undoOperationId: operationId,
      }),
    );

    const again = await checkRows(s, target(back));
    expect(again.plan?.groups).toMatchObject({ needs_fixing: 1, new: 1 });
  });
}

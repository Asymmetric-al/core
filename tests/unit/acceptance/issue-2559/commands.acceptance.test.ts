import { describe, expect, it } from "vitest";

import {
  saved,
  startCheck,
  target,
  confirmHeader,
  start,
  upload,
} from "../issue-2557/harness";
import {
  CARD,
  cellWorld,
  checkedWith,
  columnsOf,
  confirmWith,
  FILE,
  matchedWith,
  problemsOf,
  READY,
  shownImport,
  STAMPED,
  stagedImport,
} from "./harness";
import { NEVER_ISSUED_SSN } from "./values";

const swap = (from: string, to: string) => FILE.replace(from, to);

const refusedWith = (code: string) => ({ outcome: "refused", code });

describe("the columns step", () => {
  it("shows each format of a date column with a real cell, in words, and proposes none that another one contradicts", async () => {
    const world = await stagedImport();
    const { id } = await columnsOf(world);
    const { mapping } = await shownImport(world, id);

    expect(mapping.columns[2]?.dates).toEqual({
      proposed: null,
      readable: 2,
      differs: true,
      choices: [
        {
          format: "day_first",
          label: "Day first",
          cell: "03/04/2019",
          reads: "3 April 2019",
          unread: 0,
        },
        {
          format: "month_first",
          label: "Month first",
          cell: "03/04/2019",
          reads: "4 March 2019",
          unread: 1,
        },
      ],
    });
    expect(mapping.columns[0]?.dates).toBeUndefined();
  });

  it("asks for a format when a column can be read both ways, and never guesses", async () => {
    const world = await stagedImport();
    const record = await columnsOf(world, swap("25/12/1999", "05/12/1999"));
    const { mapping } = await shownImport(world, record.id);

    expect(mapping.columns[2]?.dates?.proposed).toBeNull();
    expect(mapping.columns[2]?.dates?.choices).toHaveLength(2);

    await expect(
      confirmWith(world, record, matchedWith({ 4: { country: "US" } })),
    ).resolves.toMatchObject(refusedWith("date_format_needed"));
    await expect(
      confirmWith(
        world,
        record,
        matchedWith({
          3: { dateFormat: "year_first" },
          4: { country: "US" },
        }),
      ),
    ).resolves.toMatchObject(refusedWith("request_refused"));
    await expect(confirmWith(world, record)).resolves.toMatchObject({
      outcome: "recorded",
    });
  });

  it("asks for the country of a phone column", async () => {
    const world = await stagedImport();
    const record = await columnsOf(world);

    await expect(
      confirmWith(
        world,
        record,
        matchedWith({ 3: { dateFormat: "day_first" } }),
      ),
    ).resolves.toMatchObject(refusedWith("phone_country_needed"));

    for (const country of ["us", "ZZ", ""]) {
      await expect(
        confirmWith(world, record, matchedWith({ ...READY, 4: { country } })),
      ).resolves.toMatchObject(refusedWith("request_refused"));
    }
  });

  it("starts with the ministry's own country when Core knows it", async () => {
    const world = await stagedImport();
    const { id } = await columnsOf(world);

    expect((await shownImport(world, id)).country).toBeUndefined();

    Object.assign(world.owners, {
      ministryCountry: async () => await Promise.resolve("CA"),
    });

    expect((await shownImport(world, id)).country).toBe("CA");
  });

  it("offers No as a blank token for a yes/no column only", async () => {
    const world = await stagedImport();
    const { id } = await columnsOf(world);
    const { mapping } = await shownImport(world, id);

    expect(mapping.columns.map(({ blankTokens }) => blankTokens)).toEqual([
      ["N/A", "?", "-"],
      ["N/A", "?", "-"],
      ["N/A", "?", "-"],
      ["N/A", "?", "-"],
      ["N/A", "?", "-"],
      ["N/A", "?", "-", "No"],
      ["N/A", "?", "-"],
    ]);
  });

  it("refuses tokens that are blank, too long, too many or an identifier", async () => {
    const world = await stagedImport();
    const record = await columnsOf(world);

    for (const blankTokens of [
      [""],
      ["x".repeat(101)],
      Array.from({ length: 21 }, (_, index) => `t${index}`),
      [CARD],
    ]) {
      await expect(
        confirmWith(
          world,
          record,
          matchedWith({ ...READY, 7: { blankTokens } }),
        ),
      ).resolves.toMatchObject(refusedWith("request_refused"));
    }
  });
});

describe("the report about IDs", () => {
  const MANGLED = [
    "Donor number,Contact ID,Name,Birthday,Phone",
    "1.23E+05,00123,Ana,25/12/1999,+15550100199",
    "77,456,Ben,26/12/1999,+15550100142",
  ].join("\n");

  it("names row, column and repair before and after the match", async () => {
    const world = await stagedImport();
    const record = await columnsOf(world, MANGLED);
    const before = await shownImport(world, record.id);

    expect(before.idReport).toEqual([
      {
        column: 1,
        header: "Donor number",
        problems: [
          {
            happened:
              "Row 2 holds an ID that a spreadsheet program shortened, like 1.23E+05.",
            nextStep:
              "Format this column as text in the original file before you save it.",
          },
        ],
      },
      {
        column: 2,
        header: "Contact ID",
        problems: [
          {
            happened:
              "Row 3 holds an ID that lost its leading zeros: the full IDs have 5 digits.",
            nextStep: "Put the zeros back in your file.",
          },
        ],
      },
    ]);

    const matches = [null, "source_id", "name", null, null];

    saved(await confirmWith(world, record, matchedWith({}, matches)));

    const after = await shownImport(world, record.id);

    expect(after.idReport.map(({ column }) => column)).toEqual([2]);
  });

  it("refuses those rows in the check, and plans the others", async () => {
    const world = await stagedImport();

    const record = await checkedWith(
      world,
      MANGLED,
      matchedWith({}, [null, "source_id", "name", null, null]),
    );

    expect(record.plan).toMatchObject({ rows: 2, new: 1, needsFixing: 1 });
    await expect(problemsOf(world, record.id)).resolves.toEqual([
      {
        row: 3,
        problems: [
          {
            column: 2,
            field: "source_id",
            happened: "This ID lost its leading zeros.",
            nextStep: "Put the zeros back in your file.",
          },
        ],
      },
    ]);
  });
});

describe("the check", () => {
  it("hands each owner the unchanged cells with their date and country", async () => {
    const world = await stagedImport();
    const { plan } = await checkedWith(world);

    expect(plan).toMatchObject({ new: 2, needsFixing: 0 });
    expect(world.matched[0]).toEqual({
      row: 2,
      sourceId: "00123",
      values: [
        { field: "source_id", value: "00123" },
        { field: "name", value: "Ana Reyes" },
        { field: "born", value: "25/12/1999", date: "1999-12-25" },
        { field: "phone", value: "555 010 0199", country: "US" },
        { field: "zip", value: "02134-1000" },
        { field: "mail", value: "Yes" },
        { field: "reference", value: "A-1" },
      ],
    });
    expect(world.matched[1]?.values).toContainEqual({
      field: "phone",
      value: "+44 20 7946 0018",
    });
  });

  it("plans a cell that holds a declared token as blank", async () => {
    const world = await stagedImport();

    await checkedWith(
      world,
      swap("Ben Okoro,03/04/2019", "Ben Okoro,n/a"),
      matchedWith({
        ...READY,
        3: { dateFormat: "day_first", blankTokens: ["N/A"] },
        6: { blankTokens: ["No"] },
      }),
    );

    expect(world.matched[1]?.values.map(({ field }) => field)).toEqual([
      "source_id",
      "name",
      "phone",
      "zip",
      "reference",
    ]);
  });

  it("says what is wrong with a partial date, with one next step", async () => {
    const world = await stagedImport();
    const record = await checkedWith(world, swap("03/04/2019", "May 2003"));

    await expect(problemsOf(world, record.id)).resolves.toEqual([
      {
        row: 3,
        problems: [
          {
            column: 3,
            field: "born",
            happened: "This date has no day or no month.",
            nextStep: "Write the full date in your file.",
          },
        ],
      },
    ]);
  });
});

describe("refused columns", () => {
  const REFUSED = [
    "Name,SSN,Note",
    `Ana,${NEVER_ISSUED_SSN},x`,
    `,secret-1234,x`,
  ].join("\n");

  it("offers no match, and takes none, with or without a reason", async () => {
    const world = await stagedImport();
    const record = await columnsOf(world, REFUSED);
    const { mapping } = await shownImport(world, record.id);

    expect(mapping.columns[1]).toMatchObject({
      header: "SSN",
      proposed: null,
      refused: {
        happened: "This column's name says it holds Social Security numbers.",
        nextStep: "Leave it out: Asym never takes these.",
      },
    });

    for (const rules of [{}, { override: { reason: "These are fine" } }]) {
      await expect(
        confirmWith(world, record, [
          { column: 1, field: "name" },
          { column: 2, field: "ssn", rules },
          { column: 3, field: null },
        ]),
      ).resolves.toMatchObject(refusedWith("column_refused"));
    }
  });

  it("lets no value of it out of the plan, the review or a problem", async () => {
    const world = await stagedImport();

    const { id, plan } = await checkedWith(
      world,
      REFUSED,
      matchedWith({}, ["name", null, null]),
    );

    expect(plan).toMatchObject({ new: 1, needsFixing: 1 });

    const rows = await world.queries.readRows(world.caller(), {
      importId: id,
      planRevision: 1,
      group: "needs_fixing",
    });

    expect(rows).toMatchObject({
      rows: [{ row: 3, cells: [{ column: 3, value: "x" }] }],
    });

    const kept = JSON.stringify([
      rows,
      await problemsOf(world, id),
      await shownImport(world, id),
      world.matched,
      await world.world.recorded(),
    ]);

    expect(kept).not.toMatch(/secret|900-00/u);
  });

  it("refuses a header row that holds such values", async () => {
    const world = await stagedImport();

    const record = saved(
      await upload(world, await start(world), `Ana,${NEVER_ISSUED_SSN}\nBen,x`),
    );

    await expect(confirmHeader(world, record, 1)).resolves.toMatchObject(
      refusedWith("header_row_not_usable"),
    );
  });

  it("shows none of these values among the first rows", async () => {
    const world = await stagedImport();

    const record = saved(
      await upload(world, await start(world), `${REFUSED}\nCy,y,${CARD}`),
    );

    await expect(
      world.queries.readFileStart(world.caller(), {
        importId: record.id,
      }),
    ).resolves.toMatchObject({
      rows: [
        { cells: ["Name", "Not shown", "Not shown"] },
        { cells: ["Ana", "Not shown", "Not shown"] },
        { cells: ["", "Not shown", "Not shown"] },
        { cells: ["Cy", "Not shown", "Not shown"] },
      ],
    });
  });
});

describe("doubtful columns", () => {
  const DOUBTFUL = swap("A-2", CARD);
  const REASON = "These are order numbers";

  const overriddenWith = (reason: string) =>
    matchedWith({ ...READY, 7: { override: { reason } } });

  it("wait until somebody leaves them out or gives a reason", async () => {
    const world = await stagedImport();
    const record = await columnsOf(world, DOUBTFUL);
    const { mapping } = await shownImport(world, record.id);

    expect(mapping.columns[6]?.doubt).toEqual({
      happened: "Row 3 holds a value that looks like a card number.",
      nextStep: "Leave this column out unless you know it's something else.",
    });
    expect(JSON.stringify(mapping)).not.toContain("1111");
    await expect(confirmWith(world, record)).resolves.toMatchObject(
      refusedWith("column_doubtful"),
    );

    const leftOut = matchedWith(READY).with(6, { column: 7, field: null });

    await expect(confirmWith(world, record, leftOut)).resolves.toMatchObject({
      outcome: "recorded",
    });
  });

  it("records the reason with its author and time, and shows it with the plan", async () => {
    const world = await stagedImport();

    const { id, plan } = await checkedWith(
      world,
      DOUBTFUL,
      overriddenWith(` ${REASON} `),
    );

    expect(plan).toMatchObject({ new: 2 });
    expect(world.matched[1]?.values).toContainEqual({
      field: "reference",
      value: CARD,
    });

    const { mapping } = await shownImport(world, id);

    expect(mapping.columns[6]?.doubt).toBeDefined();
    expect(mapping.columns[6]?.rules?.override).toEqual({
      reason: REASON,
      at: STAMPED,
      yours: true,
    });
  });

  it("keeps the stored reason with its author and time when asked to, and nothing else for it", async () => {
    const cells = cellWorld();
    const world = await stagedImport(cells);
    const record = await columnsOf(world, DOUBTFUL);
    const kept = matchedWith({ ...READY, 7: { override: { kept: true } } });

    await expect(confirmWith(world, record, kept)).resolves.toMatchObject(
      refusedWith("column_doubtful"),
    );

    const first = saved(
      await confirmWith(world, record, overriddenWith(REASON)),
    );

    saved(await confirmWith(world, first, kept));

    expect(cells.sentColumns.at(-1)).toContainEqual(
      expect.objectContaining({
        column: 7,
        rules: { override: { reason: REASON } },
      }),
    );

    const { mapping } = await shownImport(world, record.id);

    expect(mapping.columns[6]?.rules?.override).toEqual({
      reason: REASON,
      at: STAMPED,
      yours: true,
    });
  });

  it("takes no author and no time from the person who asks", async () => {
    const cells = cellWorld();
    const world = await stagedImport(cells);
    const record = await columnsOf(world, DOUBTFUL);

    await expect(
      confirmWith(
        world,
        record,
        matchedWith({
          ...READY,
          7: { override: { reason: REASON, by: "someone", at: "earlier" } },
        }),
      ),
    ).resolves.toMatchObject(refusedWith("request_refused"));

    saved(await confirmWith(world, record, overriddenWith(REASON)));

    expect(cells.sentColumns.at(-1)).toContainEqual(
      expect.objectContaining({
        column: 7,
        rules: { override: { reason: REASON } },
      }),
    );
  });

  it("refuses a reason that is blank, too long or holds such a number", async () => {
    const world = await stagedImport();
    const record = await columnsOf(world, DOUBTFUL);

    for (const [reason, code] of [
      ["  ", "request_refused"],
      ["x".repeat(501), "request_refused"],
      [`It is only ${CARD}`, "reason_not_usable"],
      [`Like ${NEVER_ISSUED_SSN}`, "reason_not_usable"],
    ] as const) {
      await expect(
        confirmWith(world, record, overriddenWith(reason)),
      ).resolves.toMatchObject(refusedWith(code));
    }
  });

  it("keeps no reason for a column that is not in doubt", async () => {
    const world = await stagedImport();
    const record = await columnsOf(world);

    saved(await confirmWith(world, record, overriddenWith(REASON)));

    const { mapping } = await shownImport(world, record.id);

    expect(mapping.columns[6]?.rules).toBeUndefined();
  });
});

describe("a rule that changes", () => {
  it("makes the plan out of date until the rows are checked again", async () => {
    const world = await stagedImport();
    const record = await checkedWith(world);

    const confirm = async () =>
      await world.commands.confirm(world.caller(), {
        operationId: crypto.randomUUID(),
        importId: record.id,
        planRevision: 1,
      });

    const changed = saved(
      await confirmWith(
        world,
        record,
        matchedWith({ ...READY, 4: { country: "CA" } }),
      ),
    );

    expect(changed.plan).toBeUndefined();
    await expect(confirm()).resolves.toMatchObject(
      refusedWith("changed_elsewhere"),
    );

    await startCheck(world, target(changed));
  });

  it("needs no new reading of the file to confirm the columns", async () => {
    const world = await stagedImport();
    const record = await columnsOf(world);
    world.calls.length = 0;

    saved(await confirmWith(world, record));

    expect(world.calls.filter((call) => call === "read")).toEqual([]);
  });
});

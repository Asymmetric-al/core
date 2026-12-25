import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  confirmHeader,
  saved,
  start,
  toColumns,
  upload,
} from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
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

const REASON = "These are order numbers";
const DOUBTFUL = FILE.replace("A-2", CARD);

const firstRows = async (
  world: Stage,
  content: string,
  options: { readonly separator?: string } = {},
) => {
  const record = saved(await upload(world, await start(world), content));

  const read = await world.queries.readFileStart(world.caller(), {
    importId: record.id,
    ...options,
  });

  if ("outcome" in read) {
    throw new Error(read.code);
  }

  return read.rows.map(({ cells }) => cells);
};

describe("a row that does not line up with the others", () => {
  const SHIFTED = [
    "Contact ID,Name,SSN,Birthday",
    `00123,Ana Reyes,${NEVER_ISSUED_SSN},25/12/1999`,
    `00456,Okoro, Ben,hidden-0007,26/12/1999`,
    "00789,Cora Lindqvist",
  ].join("\n");

  const matches = matchedWith({ 4: { dateFormat: "day_first" } }, [
    "source_id",
    "name",
    null,
    "born",
  ]);

  it("needs fixing, shows no cell and says what to do", async () => {
    const world = await stagedImport();
    const { id, plan } = await checkedWith(world, SHIFTED, matches);

    expect(plan).toMatchObject({ rows: 3, new: 1, needsFixing: 2 });

    const problems = await problemsOf(world, id);

    expect(problems.map(({ row }) => row)).toEqual([3, 4]);
    expect(problems[0]?.problems).toEqual([
      expect.objectContaining({
        happened: "The values in this row don't line up with the column names.",
        nextStep:
          "Take the protected column out of your file and choose the file again.",
      }),
    ]);

    const rows = await world.queries.readRows(world.caller(), {
      importId: id,
      planRevision: 1,
      group: "needs_fixing",
    });

    expect(rows).toMatchObject({ rows: [{ cells: [] }, { cells: [] }] });
    expect(JSON.stringify([rows, problems, world.matched])).not.toMatch(
      /hidden-0007|Okoro|Lindqvist/u,
    );
  });

  it("gives no example of a date while a value can lie under another name", async () => {
    const cells = cellWorld();
    const world = await stagedImport(cells);

    await columnsOf(world, SHIFTED);
    expect(JSON.stringify(cells.sentColumns)).not.toContain("1999");
    await columnsOf(world, SHIFTED.split("\n").slice(0, 2).join("\n"));
    expect(JSON.stringify(cells.sentColumns)).toContain("25/12/1999");
  });
});

describe("the examples of dates", () => {
  it.each([
    ["refused", "Name,SSN\nAna,25/12/1999\nBen,26/12/1999"],
    ["doubtful", `Name,Birthday\nAna,25/12/1999\nBen,${CARD}`],
  ])("keep no cell of a %s column", async (_, content) => {
    const cells = cellWorld();

    await columnsOf(await stagedImport(cells), content);

    const kept = JSON.stringify(cells.sentColumns);

    expect(kept).toContain("day_first");
    expect(kept).not.toMatch(/1999|1111/u);
  });
});

describe("the first rows on the File step", () => {
  it("show no cell of a column with one doubtful value", async () => {
    await expect(
      firstRows(await stagedImport(), `Name,Note\nAna,x\nBen,${CARD}`),
    ).resolves.toEqual([
      ["Name", "Not shown"],
      ["Ana", "Not shown"],
      ["Ben", "Not shown"],
    ]);
  });

  it("show nothing below a refused name that the wrong separator joined to others", async () => {
    await expect(
      firstRows(
        await stagedImport(),
        "Name,SSN,Note\nAna,hidden-0007,x\nBen,y,z",
        {
          separator: ";",
        },
      ),
    ).resolves.toEqual([["Name,SSN,Note"], ["Not shown"], ["Not shown"]]);
  });
});

describe("a refused name above the row that names the columns", () => {
  const ABOVE = [
    "People of May,,",
    ",SSN,",
    "Name,Reference,Private words",
    "Ana,hidden-0007,x",
    "Ben,hidden-0008,y",
  ].join("\n");

  const matches = (rules = {}) =>
    matchedWith({ 2: rules }, ["name", "reference", null]);

  it("puts the column in doubt with words of its own, and keeps its header out", async () => {
    const cells = cellWorld();
    const world = await stagedImport(cells);
    const record = await toColumns(world, ABOVE, 3);
    const { mapping } = await shownImport(world, record.id);

    expect(mapping.columns[1]).toMatchObject({
      header: "",
      proposed: "reference",
      doubt: {
        happened: 'A row above calls this column "SSN".',
        nextStep: "Leave this column out unless you know it's something else.",
      },
    });
    expect(mapping.columns[2]?.header).toBe("Private words");
    expect(JSON.stringify([cells.sentColumns, mapping])).not.toMatch(
      /Reference|hidden/u,
    );
    await expect(confirmWith(world, record, matches())).resolves.toMatchObject({
      outcome: "refused",
      code: "column_doubtful",
    });
  });

  it("lets a person go on with a reason, and only then uses the column", async () => {
    const world = await stagedImport();
    const record = await toColumns(world, ABOVE, 3);

    saved(
      await confirmWith(
        world,
        record,
        matches({ override: { reason: REASON } }),
      ),
    );

    const { mapping } = await shownImport(world, record.id);

    expect(mapping.columns[1]?.rules?.override).toMatchObject({
      reason: REASON,
    });
  });

  it("says both when the column also holds such a value", async () => {
    const world = await stagedImport();

    const record = await toColumns(
      world,
      ABOVE.replace("hidden-0008", CARD),
      3,
    );

    const { mapping } = await shownImport(world, record.id);

    expect(mapping.columns[1]?.doubt?.happened).toBe(
      'A row above calls this column "SSN". Row 5 holds a value that looks like a card number.',
    );
  });

  it("does not repeat a name above that could hold a value", async () => {
    const world = await stagedImport();

    const record = await toColumns(
      world,
      ABOVE.replace(",SSN,", ",SSN 12345678,"),
      3,
    );

    const { mapping } = await shownImport(world, record.id);

    expect(mapping.columns[1]?.doubt?.happened).toBe(
      "A row above says this column holds Social Security numbers.",
    );
  });
});

describe("the row that names the columns", () => {
  const PADDING = Array.from({ length: 10 }, (_, row) => `Note ${row + 1},,`);

  it("is one of the rows that the page offers", async () => {
    const world = await stagedImport();

    const atRow = async (content: string, row: number) => {
      const record = saved(await upload(world, await start(world), content));

      return await confirmHeader(world, record, row);
    };

    const names = "Name,Reference,City";
    const rest = [names, "Ann,x,Rome"];

    await expect(
      atRow(["Name,SSN,City", ...PADDING, ...rest].join("\n"), 12),
    ).resolves.toMatchObject({
      outcome: "refused",
      code: "header_row_not_usable",
    });
    await expect(
      atRow([...PADDING.slice(1), ...rest].join("\n"), 10),
    ).resolves.toMatchObject({ outcome: "recorded" });
  });

  it("finds a refused name below any number of blank rows", async () => {
    const world = await stagedImport();
    const blank = Array.from({ length: 60 }, () => ",,");

    const { id } = await toColumns(
      world,
      [...blank, ",SSN,", "Name,Reference,City", "Ann,x,Rome"].join("\n"),
      62,
    );

    const { mapping } = await shownImport(world, id);

    expect(mapping.columns[1]?.doubt).toBeDefined();
  });

  it("gives no heading when the row above that holds a refused name has another width", async () => {
    const cells = cellWorld();
    const world = await stagedImport(cells);

    const { id } = await toColumns(
      world,
      ["Name,SSN,City", "Smith, Ann,123456789,Rome", "Bo,123456788,Oslo"].join(
        "\n",
      ),
      2,
    );

    const { mapping } = await shownImport(world, id);

    expect(mapping.columns.map(({ header }) => header)).toEqual([
      "",
      "",
      "",
      "",
    ]);
    expect(JSON.stringify([cells.sentColumns, mapping])).not.toMatch(
      /Smith|12345678|Rome/u,
    );
  });

  it("neither stores nor shows a refused heading that holds a number", async () => {
    const cells = cellWorld();
    const world = await stagedImport(cells);
    const content = "Name,Bank account 123 456 78,City\nAnn,12345678,Rome";
    const record = await toColumns(world, content, 1);
    const { mapping } = await shownImport(world, record.id);

    expect(mapping.columns[1]?.refused?.happened).toBe(
      "This column's name says it holds bank account numbers.",
    );
    expect(JSON.stringify([cells.sentColumns, mapping])).not.toMatch(/456/u);
    await expect(
      confirmWith(world, record, matchedWith({}, ["name", "reference", null])),
    ).resolves.toMatchObject({ code: "column_refused" });
    await expect(firstRows(world, content)).resolves.toEqual([
      ["Name", "Not shown", "City"],
      ["Ann", "Not shown", "Rome"],
    ]);
  });
});

describe("a refused name below the row that names the columns", () => {
  const BELOW = [
    "Donor list 2026,,",
    "Name,Bank account,City",
    "Ann,12345678,Rome",
  ].join("\n");

  const MATCHING = BELOW.replace("Donor list 2026,,", "Name,Reference,x");

  it("puts the column in doubt with words of its own", async () => {
    const cells = cellWorld();
    const world = await stagedImport(cells);
    const { id } = await toColumns(world, BELOW, 1);
    const { mapping } = await shownImport(world, id);

    expect(mapping.columns.map(({ doubt }) => doubt)).toEqual([
      undefined,
      {
        happened: 'A row below calls this column "Bank account".',
        nextStep: "Leave this column out unless you know it's something else.",
      },
      undefined,
    ]);
    expect(JSON.stringify(cells.sentColumns)).not.toContain("12345678");
  });

  it("holds the row of names among the data", async () => {
    const world = await stagedImport();

    const { id, plan } = await checkedWith(
      world,
      MATCHING,
      matchedWith({}, ["name", null, null]),
    );

    expect(plan).toMatchObject({ rows: 2, new: 1, needsFixing: 1 });
    await expect(problemsOf(world, id)).resolves.toMatchObject([{ row: 2 }]);
    expect(JSON.stringify(world.matched)).not.toContain("12345678");
  });

  it("lets a person go on with a reason, and only then", async () => {
    const world = await stagedImport();
    const record = await toColumns(world, MATCHING, 1);

    const using = async (rules = {}) =>
      await confirmWith(
        world,
        record,
        matchedWith({ 2: rules }, ["name", "reference", null]),
      );

    await expect(using()).resolves.toMatchObject({ code: "column_doubtful" });
    await expect(
      using({ override: { reason: REASON } }),
    ).resolves.toMatchObject({ outcome: "recorded" });
  });

  it("does not repeat a name that holds a number", async () => {
    const world = await stagedImport();

    const { id } = await toColumns(
      world,
      BELOW.replace("Bank account", "Bank account 123 456 789"),
      1,
    );

    const shown = await shownImport(world, id);

    expect(shown.mapping.columns[1]?.doubt?.happened).toBe(
      "A row below says this column holds bank account numbers.",
    );
  });

  it("holds the rows when the chosen row has fewer cells than the row of names", async () => {
    const world = await stagedImport();

    const { id } = await checkedWith(
      world,
      MATCHING.replace("Name,Reference,x", "Name"),
      matchedWith({}, ["name"]),
    );

    await expect(problemsOf(world, id)).resolves.toMatchObject([
      { row: 2 },
      { row: 3 },
    ]);
    await expect(
      world.queries.readRows(world.caller(), {
        importId: id,
        planRevision: 1,
        group: "needs_fixing",
      }),
    ).resolves.toMatchObject({ rows: [{ cells: [] }, { cells: [] }] });
    expect(JSON.stringify(world.matched)).not.toMatch(/Ann|12345678/u);
  });

  it("looks at the first ten rows only", async () => {
    const world = await stagedImport();
    const rows = Array.from({ length: 10 }, (_, row) => `Person ${row},x,Rome`);

    const { id } = await toColumns(
      world,
      ["Name,Reference,City", ...rows, "Bo,passport is new,Oslo"].join("\n"),
      1,
    );

    const { mapping } = await shownImport(world, id);

    expect(mapping.columns[1]?.doubt).toBeUndefined();
  });
});

describe("who sees the reason for a doubtful column", () => {
  const overridden = matchedWith({
    ...READY,
    7: { override: { reason: REASON } },
  });

  const overridesOf = async (world: Stage, id: string) => {
    const view = await world.queries.readImport(world.caller(), id);

    if (view.outcome === "refused") {
      throw new Error(view.code);
    }

    return view.overrides;
  };

  it("gives it to somebody who may see the cells of the file", async () => {
    const world = await stagedImport();
    const { id } = await checkedWith(world, DOUBTFUL, overridden);

    await expect(overridesOf(world, id)).resolves.toEqual([
      {
        column: 7,
        header: "Reference",
        reason: REASON,
        at: STAMPED,
        yours: true,
      },
    ]);
  });

  it("tells everybody else that there is one, by whom and when", async () => {
    const world = await stagedImport();
    const { id } = await checkedWith(world, DOUBTFUL, overridden);

    world.take("imports.prepare");

    await expect(overridesOf(world, id)).resolves.toEqual([
      { column: 7, header: null, reason: null, at: STAMPED, yours: true },
    ]);
  });

  it("says that a colleague gave it", async () => {
    const world = await stagedImport();
    const { id } = await checkedWith(world, DOUBTFUL, overridden);

    await world.handToColleague();

    await expect(overridesOf(world, id)).resolves.toMatchObject([
      { yours: false },
    ]);
  });

  it("tells of none before the columns are confirmed", async () => {
    const world = await stagedImport();
    const { id } = await columnsOf(world, DOUBTFUL);

    await expect(overridesOf(world, id)).resolves.toEqual([]);
  });

  it("withholds a kept reason that holds such a number", async () => {
    const cells = cellWorld();

    const world = await stagedImport({
      ...cells,
      backend: async (caller, name, args) =>
        await cells.backend(
          caller,
          name,
          z
            .record(z.string(), z.json())
            .parse(
              JSON.parse(JSON.stringify(args).replaceAll(REASON, `Is ${CARD}`)),
            ),
        ),
    });

    const { id } = await checkedWith(world, DOUBTFUL, overridden);

    await expect(overridesOf(world, id)).resolves.toMatchObject([
      { column: 7, reason: null },
    ]);
    expect(JSON.stringify(await shownImport(world, id))).not.toContain(CARD);
  });
});

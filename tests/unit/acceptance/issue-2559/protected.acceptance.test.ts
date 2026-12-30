import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { Json } from "@asym/database/types";

import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";

import type { Backend } from "../issue-2552/harness";
import {
  checkRows,
  confirmHeader,
  previewOf,
  saved,
  start,
  target,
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
  STAMPED_DAY,
  stagedImport,
} from "./harness";
import type { Rules } from "./harness";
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
    ...previewOf(record),
    ...options,
  });

  if ("outcome" in read) {
    throw new Error(read.code);
  }

  return read.rows.map(({ cells }) => cells);
};

describe("a row that does not line up with the others", () => {
  const SHIFTED = [
    "Contact ID,Name,SSN,Birthday,Reference",
    `00123,Ana Reyes,${NEVER_ISSUED_SSN},25/12/1999,A-1`,
    `00456,Okoro, Ben,hidden-0007,26/12/1999,x`,
    "00789,Cora Lindqvist",
    "00790,Smith, Nan,,900000007",
  ].join("\n");

  const matches = matchedWith({ 4: { dateFormat: "day_first" } }, [
    "source_id",
    "name",
    null,
    "born",
    "reference",
  ]);

  it("needs fixing, shows no cell and says what to do", async () => {
    const world = await stagedImport();
    const { id, plan } = await checkedWith(world, SHIFTED, matches);

    expect(plan).toMatchObject({ rows: 4, new: 1, needsFixing: 3 });

    const read = await world.queries.readRows(world.caller(), {
      importId: id,
      planRevision: 1,
      group: "needs_fixing",
    });

    const nextStep =
      "Take SSN out of your file, or put text that holds a separator in quotation marks.";

    expect(read).toMatchObject({
      rows: [
        {
          cells: [],
          problems: [
            {
              happened: "This row has 6 cells and the row of names has 5.",
              nextStep,
            },
          ],
        },
        {
          cells: [],
          problems: [
            {
              happened: "This row has 2 cells and the row of names has 5.",
              nextStep,
            },
          ],
        },
        {
          cells: [],
          problems: [
            {
              happened: "A number stands where Reference should be.",
              nextStep,
            },
          ],
        },
      ],
    });

    const problems = await problemsOf(world, id);

    expect(problems.map(({ row }) => row)).toEqual([3, 4, 5]);
    expect(JSON.stringify([read, problems, world.matched])).not.toMatch(
      /hidden-0007|Okoro|Lindqvist|900000007/u,
    );
  });

  it.each([
    [
      "all of them",
      "Name,SSN,Passport no\nAna",
      1,
      "Take SSN and Passport no out of your file, or",
    ],
    [
      "one with a doubtful value",
      `Name,Order\nAna,${CARD}\nBen`,
      1,
      "Take Order out of your file, or",
    ],
    [
      "one refused for the names near it",
      "Name,Bank name,Account number\nAna",
      1,
      "Rename Account number in your file, or",
    ],
    [
      "one refused for the name above it",
      "Who,SSN\nName,Reference\nAna",
      2,
      "Rename the heading above Reference in your file, or",
    ],
    [
      "each in its own way",
      "Name,IBAN,CVV,Account number,\nAna,1,2,3,4\nBen",
      1,
      "Take IBAN and CVV out of your file and rename Account number and Column 5, or",
    ],
  ])("names the protected columns: %s", async (_, content, row, wayOn) => {
    const world = await stagedImport();
    const record = await toColumns(world, content, row);
    const { mapping } = await shownImport(world, record.id);

    const confirmed = saved(
      await confirmWith(
        world,
        record,
        matchedWith(
          {},
          mapping.columns.map(({ header }) =>
            header === "Name" ? "name" : null,
          ),
        ),
      ),
    );

    const { id } = await checkRows(world, target(confirmed));

    const read = await world.queries.readRows(world.caller(), {
      importId: id,
      planRevision: 1,
      group: "needs_fixing",
    });

    const nextStep = `${wayOn} put text that holds a separator in quotation marks.`;

    expect(read).toMatchObject({ rows: [{ problems: [{ nextStep }] }] });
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

describe("rule 3: the first rows on the File step", () => {
  it("hide each long number and nothing else", async () => {
    const world = await stagedImport();

    await expect(
      firstRows(world, `Name,Note\nAnn Lee,123456789,Rome\nBen,${CARD}`),
    ).resolves.toEqual([
      ["Name", "Note"],
      ["Ann Lee", "•••••••••", "Rome"],
      ["Ben", "•••• •••• •••• ••••"],
    ]);
  });

  it("hide them also when the wrong separator joined the cells", async () => {
    await expect(
      firstRows(await stagedImport(), "Name,CVV,Note\nAna,123,x\nBen,y,12", {
        separator: ";",
      }),
    ).resolves.toEqual([["Name,CVV,Note"], ["Ana,•••,x"], ["Ben,y,12"]]);
  });
});

describe("a row of names with one filled cell", () => {
  const atRow = async (content: string) => {
    const world = await stagedImport();
    const record = saved(await upload(world, await start(world), content));

    return await confirmHeader(world, record, 1);
  };

  it("is refused when a row below fills more cells", async () => {
    await expect(
      atRow("Donor list 2026,,\nName,Bank account,City\nAnn,1,Rome"),
    ).resolves.toEqual({
      outcome: "refused",
      code: "header_row_names_one_column",
    });
    expect(OUTCOMES.header_row_names_one_column).toMatchObject({
      reason: "This row names only one column.",
      nextStep: "Choose the row that names your columns.",
    });
  });

  it("is taken when no row below does", async () => {
    await expect(atRow("Name,,\nAnn,,\nBen,,")).resolves.toMatchObject({
      outcome: "recorded",
    });
  });
});

describe("a confirmed import that newer rules read in another way", () => {
  const columnsSchema = z.array(
    z
      .looseObject({
        proposed: z.string().nullable(),
        header: z.string(),
        found: z.looseObject({}),
      })
      .transform(({ refused: _, found, header, proposed, ...column }) => ({
        ...column,
        header,
        proposed: header === "Reference" ? "reference" : proposed,
        found: { ...found, doubt: null },
      })),
  );

  const withOlderRules = (columns: Json | undefined) =>
    z.json().parse(columnsSchema.parse(columns));

  it.each([
    ["refused", "Name,SSN,City\nName,Reference,Town\nAna,x,Rome", 2],
    ["doubtful", `Name,Reference,City\nAna,${CARD},Rome`, 1],
  ])("says to choose the row again: %s", async (_, content, row) => {
    const cells = cellWorld();

    const world = await stagedImport({
      ...cells,
      backend: async (caller, name, args) =>
        await cells.backend(
          caller,
          name,
          name === "record_data_import_columns"
            ? { ...args, p_columns: withOlderRules(args.p_columns) }
            : args,
        ),
    });

    const confirmed = saved(
      await confirmWith(
        world,
        await toColumns(world, content, row),
        matchedWith({}, ["name", "reference", null]),
      ),
    );

    const { check } = await checkRows(world, target(confirmed));

    expect(check?.stopped).toBe("files_read_in_another_way");
    expect(OUTCOMES.files_read_in_another_way).toMatchObject({
      reason: "Asym reads files in another way now.",
      nextStep: "Choose the row that names your columns again.",
    });
  });
});

describe("rule 1: a column that the headings around it refuse", () => {
  const LEAVE = "Leave it out: Asym never takes these.";

  it.each([
    [
      "around",
      "Reference,Bank name,Account number\nA-1,First,12345678",
      1,
      3,
      "Names near this column say that it holds bank account numbers.",
      "If it holds something else, give the column another name in your file.",
    ],
    [
      "above",
      "Name,SSN,City\nWho,Reference,Town\nAna,hidden-0007,Rome",
      2,
      2,
      "A row above says that this column holds Social Security numbers.",
      "Choose that row if it names your columns, or take it out of your file.",
    ],
    [
      "name",
      "Name,Reference,SSN\nAna,x,hidden-0007",
      1,
      3,
      "This column's name says it holds Social Security numbers.",
      LEAVE,
    ],
  ])(
    "is refused %s it, with words of its own and no way round",
    async (_, content, row, column, happened, nextStep) => {
      const cells = cellWorld();
      const world = await stagedImport(cells);
      const record = await toColumns(world, content, row);
      const { mapping } = await shownImport(world, record.id);

      expect(mapping.columns[column - 1]).toMatchObject({
        proposed: null,
        refused: { happened, nextStep },
      });
      expect(mapping.columns[column - 1]?.doubt).toBeUndefined();
      expect(mapping.columns.filter(({ refused }) => refused)).toHaveLength(1);
      const { fileId, ...shown } = mapping;
      expect(fileId).toBe(record.file?.id);
      expect(JSON.stringify([cells.sentColumns, shown])).not.toMatch(
        /hidden|12345678/u,
      );

      const attempts: readonly Rules[] = [{}, { override: { reason: REASON } }];

      for (const rules of attempts) {
        await expect(
          confirmWith(world, record, [
            ...matchedWith(
              { [column]: rules },
              [1, 2, 3].map((place) => (place === column ? "reference" : null)),
            ),
          ]),
        ).resolves.toMatchObject({ code: "column_refused" });
      }
    },
  );

  it("stays refused when its heading held a number, which nobody sees", async () => {
    const cells = cellWorld();
    const world = await stagedImport(cells);
    const content = "Name,Bank account 123 456 78,Gift 2025\nAnn,1,Rome";
    const record = await toColumns(world, content, 1);
    const { mapping } = await shownImport(world, record.id);

    expect(mapping.columns.map(({ header }) => header)).toEqual([
      "Name",
      "Column 2",
      "Column 3",
    ]);
    const { fileId, ...shown } = mapping;
    expect(fileId).toBe(record.file?.id);
    expect(JSON.stringify([cells.sentColumns, shown])).not.toMatch(/456|2025/u);
    await expect(
      confirmWith(world, record, matchedWith({}, ["name", "reference", null])),
    ).resolves.toMatchObject({ code: "column_refused" });
  });

  it("counts names above that hide a number in the chosen row", async () => {
    const world = await stagedImport();
    const { id } = await toColumns(world, "Name,CVV\nAna,739\nBen,740", 2);
    const { mapping } = await shownImport(world, id);

    expect(mapping.columns.map(({ header }) => header)).toEqual([
      "Ana",
      "Column 2",
    ]);
  });

  it.each([0, 4])("counts a name above, after %i other rows", async (rows) => {
    const world = await stagedImport();

    const above = ["a,b", "c,d", "e,f", "g,h"].toSpliced(rows, 0, "Who,SSN");

    const { id } = await toColumns(
      world,
      [...above, "Name,Reference", "Ann,x"].join("\n"),
      6,
    );

    const { mapping } = await shownImport(world, id);

    expect(mapping.columns[1]?.refused).toBeDefined();
  });

  it("is one of the rows that the page offers", async () => {
    const world = await stagedImport();

    const PADDING = Array.from({ length: 10 }, (_, row) => `Note ${row + 1},,`);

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
      [...blank, "Who,SSN,", "Name,Reference,City", "Ann,x,Rome"].join("\n"),
      62,
    );

    const { mapping } = await shownImport(world, id);

    expect(mapping.columns[1]?.refused).toBeDefined();
  });
});

const choicesSchema = z.object({
  data: z
    .object({
      mapping: z.object({
        confirmed: z.boolean(),
        columns: z.array(
          z.object({
            column: z.number(),
            field: z.string().nullable(),
            rules: z
              .object({ override: z.object({ at: z.string() }).optional() })
              .optional(),
          }),
        ),
      }),
    })
    .catchall(z.json()),
});

const withoutFile = (answer: Awaited<ReturnType<Backend>>) => {
  const { data } = choicesSchema.parse(answer);

  return {
    data: {
      ...data,
      mapping: {
        confirmed: data.mapping.confirmed,
        columns: data.mapping.columns.map(({ column, field, rules }) => ({
          field,
          ...(rules?.override && {
            override: { column, at: rules.override.at, yours: true },
          }),
        })),
      },
    },
  };
};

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
        day: STAMPED_DAY,
        yours: true,
      },
    ]);
  });

  it("tells everybody else that there is one, by whom and when", async () => {
    const world = await stagedImport();
    const { id } = await checkedWith(world, DOUBTFUL, overridden);

    world.take("imports.prepare");

    await expect(overridesOf(world, id)).resolves.toEqual([
      {
        column: 7,
        header: null,
        reason: null,
        at: STAMPED,
        day: STAMPED_DAY,
        yours: true,
      },
    ]);
  });

  it("tells the same to somebody whose answer holds the choices and no column of the file", async () => {
    const cells = cellWorld();
    let holdsFile = true;

    const world = await stagedImport({
      ...cells,
      backend: async (caller, name, args) => {
        const answer = await cells.backend(caller, name, args);

        return name === "read_data_import" && !holdsFile
          ? withoutFile(answer)
          : answer;
      },
    });

    const { id } = await checkedWith(world, DOUBTFUL, overridden);

    world.take("imports.prepare");
    holdsFile = false;

    await expect(overridesOf(world, id)).resolves.toEqual([
      {
        column: 7,
        header: null,
        reason: null,
        at: STAMPED,
        day: STAMPED_DAY,
        yours: true,
      },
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

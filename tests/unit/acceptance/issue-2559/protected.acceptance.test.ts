import { describe, expect, it } from "vitest";
import { z } from "zod";

import { saved, start, toColumns, upload } from "../issue-2557/harness";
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
    `00456,Okoro, Ben,hidden-7,26/12/1999`,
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
        happened: "This row has more or fewer values than the other rows.",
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
      /hidden-7|Okoro|Lindqvist/u,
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
        "Name,SSN,Note\nAna,hidden-7,x\nBen,y,z",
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
    "Ana,hidden-7,x",
    "Ben,hidden-8,y",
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

    const record = await toColumns(world, ABOVE.replace("hidden-8", CARD), 3);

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

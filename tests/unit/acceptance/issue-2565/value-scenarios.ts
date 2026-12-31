import type { Json } from "@asym/database/types";

import { beforeEach, describe, expect, it } from "vitest";

import type { PeopleField } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import {
  checkRows,
  confirmHeader,
  readWith,
  saved,
  stage,
  target,
  turnOn,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { columnsOf, FIELDS, shownImport } from "../issue-2559/harness";

type Import = Awaited<ReturnType<typeof columnsOf>>;

const option = (
  key: string,
  label: string,
  choices: readonly (readonly [id: string, label: string])[],
): PeopleField => ({
  key,
  label,
  kind: "option",
  required: false,
  cardinality: "single",
  options: {
    allowsOpenValues: false,
    choices: choices.map(([id, name]) => ({ id, label: name })),
  },
});

const OFFERED: readonly PeopleField[] = [
  ...FIELDS,
  option("frequency", "Frequency", [
    ["freq_m", "Monthly"],
    ["freq_q", "Quarterly"],
  ]),
  option("letters", "Letters", [
    ["letter_m", "Monthly"],
    ["letter_y", "Yearly"],
  ]),
  {
    key: "no_mail",
    label: "No mail",
    kind: "restriction",
    required: false,
    cardinality: "single",
  },
];

const HEADINGS = "Known as,Name,How often,Remark";

const fileOf = (...rows: readonly string[]) => [HEADINGS, ...rows].join("\n");

const FILE = fileOf(
  "a,Ana,Every month,A-1",
  "b,Ben,every-MONTH,A-2",
  "c,Cy,Once,A-3",
);

const NORTH = { name: "North list" };
const REMEMBERED = { source: NORTH, rememberSource: true };

const leftOut = (column: number, reason = "not_needed") => ({
  column,
  field: null,
  reason,
});

const COLUMNS: readonly Json[] = [
  leftOut(1),
  { column: 2, field: "name" },
  { column: 3, field: "frequency" },
  { column: 4, field: "reference" },
];

const withColumn = (changed: { readonly column: number } & Json): Json[] =>
  COLUMNS.map((given, index) =>
    index + 1 === changed.column ? changed : given,
  );

const locking = (locked: string) => (key: string) => key !== locked;

export function valueScenarios(openWorld: () => Promise<World>) {
  let s: Stage;

  beforeEach(async () => {
    const world = await openWorld();
    await turnOn(world);
    s = stage(world);
    s.offer(OFFERED);
  });

  const confirming = async (
    record: Import,
    columns: readonly Json[] = COLUMNS,
    extra: Readonly<Record<string, Json>> = REMEMBERED,
  ) =>
    await s.commands.confirmColumns(s.caller(), {
      ...target(record),
      columns: [...columns],
      ...extra,
    });

  const confirm = async (...given: Parameters<typeof confirming>) =>
    saved(await confirming(...given));

  const check = async (record: Import) => await checkRows(s, target(record));

  const choosing = async (
    record: Import,
    row: number,
    optionId: string | null,
    column = 3,
  ) =>
    await s.commands.chooseValue(s.caller(), {
      ...target(record),
      column,
      row,
      optionId,
    });

  const choose = async (...given: Parameters<typeof choosing>) =>
    saved(await choosing(...given));

  const readingValues = async (
    record: Import,
    column = 3,
    search?: string,
    extra: Readonly<Record<string, Json>> = {},
  ) =>
    await s.queries.readValues(s.caller(), {
      importId: record.id,
      column,
      ...(search !== undefined && { search }),
      ...extra,
    });

  const valuesOf = async (
    record: Import,
    column = 3,
    search?: string,
    extra?: Readonly<Record<string, Json>>,
  ) => {
    const found = await readingValues(record, column, search, extra);

    if (found.outcome === "refused") {
      throw new Error(found.code);
    }

    return found.values;
  };

  const decisions = async (record: Import) =>
    (await valuesOf(record)).map(({ source, decided, optionId }) => [
      source,
      decided ? optionId : "open",
    ]);

  const matched = async (content = FILE, extra?: Record<string, Json>) => {
    const reviewed = await check(
      await confirm(await columnsOf(s, content), COLUMNS, extra),
    );

    return await choose(await choose(reviewed, 2, "freq_m"), 4, null);
  };

  const offeredFor = async (content: string) => {
    const mapped = await columnsOf(s, content);

    const draft = saved(
      await s.commands.saveColumns(s.caller(), {
        ...target(mapped),
        columns: [],
        source: NORTH,
      }),
    );

    const { mapping } = await shownImport(s, draft.id);

    return { draft, mapping, offer: mapping.offer };
  };

  const accept = async (
    { draft, offer }: Awaited<ReturnType<typeof offeredFor>>,
    columns: readonly Json[] = COLUMNS,
  ) =>
    await confirming(draft, columns, {
      ...REMEMBERED,
      ...(offer !== undefined && { remembered: { ...offer } }),
    });

  const accepted = async (
    content: string,
    columns: readonly Json[] = COLUMNS,
  ) => saved(await accept(await offeredFor(content), columns));

  const DONE = [
    ["Every month", "freq_m"],
    ["Once", null],
  ];

  describe.each([
    ["a remembered source", undefined],
    ["no source", {}],
  ])("in an import with %s", (_, extra) => {
    it("keeps the matches when another column gets another rule", async () => {
      const before = await matched(FILE, extra);

      const again = await check(
        await confirm(
          before,
          withColumn({
            column: 4,
            field: "reference",
            rules: { blankTokens: ["N/A"] },
          }),
          extra,
        ),
      );

      await expect(decisions(again)).resolves.toEqual(DONE);
      expect(again.plan).toMatchObject({ new: 3, needsFixing: 0 });
    });

    it("keeps the matches of a column that was left out for a while", async () => {
      const before = await matched(FILE, extra);
      const without = await confirm(before, withColumn(leftOut(3)), extra);
      const checked = await check(without);
      expect(checked.plan).toMatchObject({ new: 3, needsFixing: 0 });

      await expect(readingValues(checked)).resolves.toMatchObject({
        code: "columns_not_confirmed",
      });

      const again = await check(await confirm(checked, COLUMNS, extra));
      await expect(decisions(again)).resolves.toEqual(DONE);
    });

    it("keeps the matches when the columns were saved without Confirm in between", async () => {
      const before = await matched(FILE, extra);

      const draft = saved(
        await s.commands.saveColumns(s.caller(), {
          ...target(before),
          columns: [{ column: 4, field: "phone" }],
        }),
      );

      const again = await check(await confirm(draft, COLUMNS, extra));
      await expect(decisions(again)).resolves.toEqual(DONE);
    });

    it("keeps the matches when the rows start again from the original file", async () => {
      const checked = await check(await matched(`${FILE}\nd,,Once,A-4`, extra));

      const without = saved(
        await s.commands.editRows(s.caller(), {
          ...target(checked),
          planRevision: checked.plan?.revision ?? 0,
          action: "exclude",
          row: 5,
        }),
      );

      const reset = saved(
        await s.commands.confirmHeader(s.caller(), {
          ...target(without),
          headerRow: 1,
          separator: ",",
          resetEdits: true,
        }),
      );

      const again = await check(await confirm(reset, COLUMNS, extra));
      await expect(decisions(again)).resolves.toEqual(DONE);
      expect(again.plan?.groups).toMatchObject({
        new: 3,
        needs_fixing: 1,
        left_out: 0,
      });
    });

    it("asks again for the values of a column that gets another field, and knows the first ones when it comes back", async () => {
      const before = await matched(FILE, extra);

      const letters = await check(
        await confirm(
          before,
          withColumn({ column: 3, field: "letters" }),
          extra,
        ),
      );

      await expect(decisions(letters)).resolves.toEqual([
        ["Every month", "open"],
        ["Once", "open"],
      ]);

      const other = await choose(letters, 2, "letter_m");
      const back = await check(await confirm(other, COLUMNS, extra));
      await expect(decisions(back)).resolves.toEqual(DONE);
    });

    it("asks again when another heading row is used", async () => {
      const twice = `${HEADINGS}\n${FILE}`;
      const first = await check(await confirm(await columnsOf(s, twice)));
      const chosen = await choose(first, 3, "freq_m");

      const below = saved(await confirmHeader(s, chosen, 2));
      const second = await check(await confirm(below, COLUMNS, extra));

      await expect(decisions(second)).resolves.toEqual([
        ["Every month", "open"],
        ["Once", "open"],
      ]);
    });

    it("asks again while the file is read with another separator", async () => {
      const file = [
        "Known as,Name,How often,Remark;Name;How often",
        "a,Ana,Every month,A-1;Bea;Every month",
      ].join("\n");

      const first = await check(await confirm(await columnsOf(s, file)));
      const chosen = await choose(first, 2, "freq_m");

      const reread = saved(await readWith(s, chosen, ";"));

      const named = saved(
        await s.commands.confirmHeader(s.caller(), {
          ...target(reread),
          headerRow: 1,
          separator: ";",
        }),
      );

      const other = await check(
        await confirm(named, COLUMNS.slice(0, 3), extra),
      );

      await expect(decisions(other)).resolves.toEqual([
        ["Every month", "open"],
      ]);

      const back = saved(await readWith(s, other, ","));
      const again = saved(await confirmHeader(s, back, 1));
      await expect(
        decisions(await check(await confirm(again, COLUMNS, extra))),
      ).resolves.toEqual([["Every month", "freq_m"]]);
    });

    it("carries corrected cells and left out rows through a match", async () => {
      const first = await check(
        await confirm(
          await columnsOf(s, `${FILE}\nd,,Once,A-4\ne,Eve,Once,A-5`),
          COLUMNS,
          extra,
        ),
      );

      const edit = async (record: Import, action: Record<string, Json>) =>
        saved(
          await s.commands.editRows(s.caller(), {
            ...target(record),
            planRevision: record.plan?.revision ?? 1,
            ...action,
          }),
        );

      const fixed = await edit(first, {
        action: "fix",
        row: 5,
        column: 2,
        seen: "",
        value: "Dee",
      });

      const planRevision = first.plan?.revision ?? 0;

      const left = await edit(fixed, {
        planRevision,
        action: "exclude",
        row: 6,
      });

      const chosen = await choose(await choose(left, 2, "freq_m"), 4, null);
      const again = await check(chosen);
      expect(again.plan?.groups).toMatchObject({
        new: 4,
        needs_fixing: 0,
        left_out: 1,
      });
      await expect(decisions(again)).resolves.toEqual(DONE);
      expect((await shownImport(s, again.id)).mapping).toMatchObject({
        hasEdits: true,
      });

      const another = withColumn(leftOut(4));
      await expect(confirming(again, another, extra)).resolves.toMatchObject({
        code: "request_refused",
      });

      const later = await choose(again, 4, "freq_q");
      await expect(confirming(later, another, extra)).resolves.toMatchObject({
        code: "request_refused",
      });

      const last = await check(later);
      expect(last.plan?.groups).toMatchObject({ new: 4, left_out: 1 });
    });
  });

  it("shows how else a value is written, and takes the choice from any of its rows", async () => {
    const reviewed = await check(
      await confirm(
        await columnsOf(
          s,
          fileOf(
            "a,Ana,1.5,A",
            "b,Ben,15,A",
            "c,Cy,1.5,A",
            "d,Di,A-,A",
            "e,Eve,A,A",
            ...[".15", "1-5", "(15)", "1_5"].map((value) => `f,Flo,${value},A`),
            "g,Gil,-15,A",
          ),
        ),
      ),
    );

    await expect(valuesOf(reviewed)).resolves.toMatchObject([
      {
        row: 2,
        source: "1.5",
        rows: 8,
        spellings: ["15", ".15", "1-5", "(15)", "1_5", "-15"],
        otherSpellings: 6,
      },
      { row: 5, source: "A-", rows: 2, spellings: ["A"], otherSpellings: 1 },
    ]);

    const searched = await valuesOf(reviewed, 3, "-15");
    expect(searched).toHaveLength(1);
    expect(searched[0]?.spellings[0]).toBe("-15");

    const chosen = await choose(reviewed, 3, "freq_m");
    await expect(choosing(chosen, 4, "freq_m")).resolves.toMatchObject({
      outcome: "existing",
    });
    expect((await valuesOf(chosen))[0]).toMatchObject({
      row: 2,
      decided: true,
      optionId: "freq_m",
    });
  });

  it("pages spellings past one hundred and puts exact search matches first", async () => {
    const many = [
      "a,Ana,1.5,A",
      ...Array.from(
        { length: 100 },
        (_value, index) => `b${index},Ben,15${"!".repeat(index + 1)},A`,
      ),
      "c,Cy,15,A",
    ];

    const reviewed = await check(
      await confirm(await columnsOf(s, fileOf(...many))),
    );

    const firstPage = await valuesOf(reviewed);
    expect(firstPage).toHaveLength(1);
    expect(firstPage[0]).toMatchObject({
      row: 2,
      source: "1.5",
      rows: 102,
      otherSpellings: 101,
    });
    expect(firstPage[0]?.spellings).toHaveLength(100);
    expect(firstPage[0]?.spellings).not.toContain("15");

    const nextSpellings = await valuesOf(reviewed, 3, undefined, {
      afterRow: 1,
      spellingAfter: 100,
    });

    expect(nextSpellings).toHaveLength(1);
    expect(nextSpellings[0]?.spellings).toEqual(["15"]);

    const exact = await valuesOf(reviewed, 3, "15");
    expect(exact).toHaveLength(1);
    expect(exact[0]?.spellings[0]).toBe("15");

    const partialNext = await valuesOf(reviewed, 3, "1", {
      afterRow: 1,
      spellingAfter: 100,
    });

    expect(partialNext).toHaveLength(1);
    expect(partialNext[0]?.spellings).toEqual(["15"]);
  });

  it("brings the matches of every earlier import to the next file, also when one of them was matched by hand", async () => {
    const first = await matched();

    const byHand = await check(
      await confirm(await columnsOf(s, fileOf("a,Ana,Every quarter,A-1"))),
    );

    await expect(decisions(byHand)).resolves.toEqual([
      ["Every quarter", "open"],
    ]);
    await choose(byHand, 2, "freq_q");

    const next = await check(
      await accepted(fileOf("a,Ana,Every month,1", "b,Ben,Every quarter,2")),
    );

    await expect(decisions(next)).resolves.toEqual([
      ["Every month", "freq_m"],
      ["Every quarter", "freq_q"],
    ]);

    await choose(await check(first), 2, "freq_q");
    await expect(decisions(next)).resolves.toMatchObject([
      ["Every month", "freq_m"],
      ["Every quarter", "freq_q"],
    ]);
  });

  it("keeps what a draft took over when its columns are confirmed again", async () => {
    await matched();
    const next = await check(await accepted(FILE));
    await expect(decisions(next)).resolves.toEqual([
      ["Every month", "freq_m"],
      ["Once", "open"],
    ]);

    const again = await check(
      await confirm(
        next,
        withColumn({
          column: 4,
          field: "reference",
          rules: { blankTokens: ["N/A"] },
        }),
      ),
    );

    await expect(decisions(again)).resolves.toEqual([
      ["Every month", "freq_m"],
      ["Once", "open"],
    ]);
  });

  it("does not carry an accepted offer into a manual confirmation after reading the file differently", async () => {
    await matched();

    const twoHeaders = [
      HEADINGS,
      HEADINGS,
      "a,Ana,Every month,A-1",
      "b,Ben,Once,A-2",
    ].join("\n");

    const next = await check(await accepted(twoHeaders));
    await expect(decisions(next)).resolves.toEqual([
      ["How often", "open"],
      ["Every month", "freq_m"],
      ["Once", "open"],
    ]);

    const reread = saved(await confirmHeader(s, next, 2));
    const manual = await check(await confirm(reread));
    await expect(decisions(manual)).resolves.toEqual([
      ["Every month", "open"],
      ["Once", "open"],
    ]);
  });

  it("offers the matches of a draft that was discarded", async () => {
    const draft = await matched();
    saved(await s.commands.discard(s.caller(), target(draft)));

    const next = await check(await accepted(FILE));
    await expect(decisions(next)).resolves.toEqual([
      ["Every month", "freq_m"],
      ["Once", "open"],
    ]);
  });

  it("asks again for a value that was left out, and forgets what it was matched to before", async () => {
    const first = await matched();
    await choose(first, 4, "freq_q");

    const second = await check(await accepted(FILE));
    await expect(decisions(second)).resolves.toEqual([
      ["Every month", "freq_m"],
      ["Once", "freq_q"],
    ]);
    await choose(second, 4, null);

    const third = await check(await accepted(FILE));
    await expect(decisions(third)).resolves.toEqual([
      ["Every month", "freq_m"],
      ["Once", "open"],
    ]);
  });

  it("remembers no match of a text too long for a code", async () => {
    const long = "word ".repeat(60).trim();
    const file = fileOf(`a,Ana,${long},A-1`);

    const chosen = await choose(
      await check(await confirm(await columnsOf(s, file))),
      2,
      "freq_m",
    );

    await expect(decisions(chosen)).resolves.toEqual([[long, "freq_m"]]);

    const next = await check(await accepted(file));
    await expect(decisions(next)).resolves.toEqual([[long, "open"]]);
  });

  it("takes the offer for a file without values in a column, and still knows the column for the next file", async () => {
    await matched();

    const empty = await accepted(fileOf("a,Ana,,1", "b,Ben,,2"), [
      leftOut(1),
      { column: 2, field: "name" },
      { column: 4, field: "reference" },
    ]);

    expect((await shownImport(s, empty.id)).mapping.columns[2]).toMatchObject({
      field: null,
    });

    const { mapping, ...offered } = await offeredFor(FILE);
    expect(mapping.columns[2]).toMatchObject({
      proposed: "frequency",
      proposedAs: "remembered",
    });

    const next = await check(saved(await accept({ mapping, ...offered })));
    await expect(decisions(next)).resolves.toEqual([
      ["Every month", "freq_m"],
      ["Once", "open"],
    ]);
  });

  it("takes the offer from a person who can't write one of its fields, and still knows it for the next person", async () => {
    await matched();
    s.answers.mayEdit = locking("reference");

    const { mapping, ...offered } = await offeredFor(FILE);
    expect(mapping.columns[3]?.proposed).toBeNull();

    const without = await check(
      saved(
        await accept(
          { mapping, ...offered },
          withColumn(leftOut(4, "cannot_edit")),
        ),
      ),
    );

    await expect(decisions(without)).resolves.toEqual([
      ["Every month", "freq_m"],
      ["Once", "open"],
    ]);

    s.answers.mayEdit = undefined;
    const next = await offeredFor(FILE);
    expect(next.mapping.columns[3]).toMatchObject({
      proposed: "reference",
      proposedAs: "remembered",
    });
  });

  it("stops offering a column that somebody left out on purpose", async () => {
    await matched();
    const next = await accepted(FILE, withColumn(leftOut(4)));
    expect((await shownImport(s, next.id)).mapping.columns[3]).toMatchObject({
      field: null,
    });

    const { mapping } = await offeredFor(FILE);
    expect(mapping.columns[3]?.proposed).toBeNull();
    expect(mapping.columns[2]?.proposed).toBe("frequency");
  });

  it("refuses the offer together with another field than it names", async () => {
    await matched();
    const offered = await offeredFor(FILE);

    await expect(
      accept(offered, withColumn({ column: 4, field: "letters" })),
    ).resolves.toMatchObject({ code: "changed_elsewhere" });
    expect(saved(await accept(offered)).revision).toBe(
      offered.draft.revision + 1,
    );
  });

  it.each(["heading row", "separator"] as const)(
    "shows and takes no value of a column that held a locked restriction under another %s",
    async (change) => {
      const record = await columnsOf(
        s,
        [
          "Known as,Name,No mail,Remark",
          HEADINGS,
          "a,Ana,Secret A,A-1",
          "b,Ben,Secret B,A-2",
        ].join("\n"),
      );

      const first = await confirm(
        record,
        withColumn({ column: 3, field: "no_mail", chosen: true }),
        {},
      );

      const again =
        change === "heading row"
          ? first
          : saved(await readWith(s, saved(await readWith(s, first, ";")), ","));

      const named = saved(await confirmHeader(s, again, 2));
      const reviewed = await check(await confirm(named, COLUMNS, {}));

      await expect(valuesOf(reviewed)).resolves.toMatchObject([
        { source: "Secret A" },
        { source: "Secret B" },
      ]);

      s.answers.mayEdit = locking("no_mail");
      const refused = { outcome: "refused", code: "access_refused" };
      await expect(readingValues(reviewed)).resolves.toEqual(refused);
      await expect(choosing(reviewed, 3, "freq_m")).resolves.toEqual(refused);

      s.answers.mayEdit = undefined;
      await expect(decisions(reviewed)).resolves.toEqual([
        ["Secret A", "open"],
        ["Secret B", "open"],
      ]);
    },
  );
}

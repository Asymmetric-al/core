import { describe, expect, it } from "vitest";

import {
  checkRows,
  readImport,
  saved,
  target,
  toColumns,
} from "../issue-2557/harness";
import {
  confirmWith,
  matchedWith,
  problemsOf,
  shownImport,
  stagedImport,
} from "./harness";
import type { Rules } from "./harness";

const NAMES = [
  "Ana Reyes",
  "Ben Okoro",
  "Cora Lindqvist",
  "Smith, Ann",
  "O'Neil Pan",
  "Na Kim",
  "Peter Bank",
];

const ORDER_NUMBER = "1000145";

const VALUES = {
  "Contact ID": ["00123", "00456", "00789", "01001"],
  Birthday: ["25/12/1999", "03/04/2019", "", "31/01/1980"],
  Phone: ["555 010 0199", "+44 20 7946 0018", "4915112345678", "555-0142"],
  ZIP: ["02134-1000", "00501", "SW1A 1AA", "10115"],
  "Gets mail": ["Yes", "No", "", "N/A"],
  Reference: ["A-1", "Order 20190403", "since 2019", "05/2003", ORDER_NUMBER],
  Notes: [
    "Renew passport before the trip",
    "Paid by credit card, no receipt",
    'Said "call 555 010 0142"',
    "Met on 03/04/2019",
    "20190403",
  ],
  Country: ["SS", "US", "Nigeria", "South Sudan"],
  Parish: ["SS Peter & Paul", "St. Mary", "Aba Central", ""],
  "Payment method": ["Bank account", "Card", "Check", "Iban"],
  Title: ["Rtn", "Dr.", "Mrs.", "Pan"],
  "Legacy ID": ["1001.0", "1001.1", "1002.0", "CID 7"],
  "SS class": ["Young adults", "Kids", "", "Group 3"],
  "Account number": ["12", "13", "1000145", "1000146"],
  "Child security code": ["A7K", "B2M", "123", ""],
  "Passport expiry": ["04/03/2031", "", "01/02/2030", "2032"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

const PROTECTED = {
  SSN: ["900-12-3456", "900456789", "12345678", "on file", ""],
  "Passport number": ["AB7654321", "CFGHJK1T2", "applied for", ""],
  CVV: ["123", "12", "1234", ""],
  "Bank account": ["12345678", "General Checking", "none", ""],
  "SSN last 4": ["123", "3456", "", "n/a"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

const FIELDS = new Map<string, { readonly field: string; rules?: Rules }>([
  ["Contact ID", { field: "source_id" }],
  ["Name", { field: "name" }],
  ["Birthday", { field: "born", rules: { dateFormat: "day_first" } }],
  ["Phone", { field: "phone", rules: { country: "US" } }],
  ["ZIP", { field: "zip" }],
  ["Gets mail", { field: "mail" }],
  ["Reference", { field: "reference" }],
]);

function dice(seed: number) {
  let state = seed * 2_654_435_761 + 1;

  return (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;

    return Math.floor((state / 2 ** 32) * below);
  };
}

const quoted = (cell: string) =>
  /[",]/u.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;

interface MadeFile {
  readonly content: string;
  readonly header: readonly string[];
  readonly headerRow: number;
  readonly uneven: readonly number[];
  readonly numbered: readonly number[];
}

function madeFile(seed: number, isProtected: boolean): MadeFile {
  const roll = dice(seed);

  const pick = <Value>(values: readonly Value[]) => {
    const value = values[roll(values.length)];

    if (value === undefined) {
      throw new Error("Nothing to pick");
    }

    return value;
  };

  const values = new Map<string, readonly string[]>(
    Object.entries({ ...VALUES, ...PROTECTED, Name: NAMES }),
  );

  const free = Object.keys(VALUES).filter(
    (name) => (!isProtected || name !== "Account number") && roll(3) > 0,
  );

  const header = isProtected
    ? free.toSpliced(roll(free.length + 1), 0, pick(Object.keys(PROTECTED)))
    : free;

  header.splice(roll(2), 0, "Name");

  const title =
    roll(3) === 0 ? ["People of our parish", "Exported in May"] : [];

  const uneven: number[] = [];
  const numbered: number[] = [];

  const rows = Array.from({ length: 12 }, (_, place) => {
    const cells = header.map((name) => quoted(pick(values.get(name) ?? [""])));

    if (isProtected && roll(8) === 0) {
      uneven.push(title.length + place + 2);

      return roll(2) === 0 ? cells.slice(0, -1) : [...cells, ""];
    }

    if (isProtected && cells[header.indexOf("Reference")] === ORDER_NUMBER) {
      numbered.push(title.length + place + 2);
    }

    return cells;
  });

  return {
    content: [title, [header], rows]
      .flat()
      .map((line) => (Array.isArray(line) ? line.join(",") : line))
      .join("\n"),
    header,
    headerRow: title.length + 1,
    uneven,
    numbered,
  };
}

async function imported({
  content,
  header,
  headerRow,
}: Pick<MadeFile, "content" | "header" | "headerRow">) {
  const world = await stagedImport();
  const record = await toColumns(world, content, headerRow);
  const { mapping } = await shownImport(world, record.id);

  const refused = mapping.columns.flatMap(({ column, refused: advice }) =>
    advice === undefined ? [] : [header[column - 1]],
  );

  const doubtful = mapping.columns.filter(({ doubt }) => doubt !== undefined);
  const fields = header.map((name) => FIELDS.get(name)?.field ?? null);

  const rules = Object.fromEntries(
    header.flatMap((name, index) => {
      const own = FIELDS.get(name)?.rules;

      return own === undefined ? [] : [[index + 1, own]];
    }),
  );

  const confirmed = saved(
    await confirmWith(world, record, matchedWith(rules, fields)),
  );

  await checkRows(world, target(confirmed));

  const { plan, check } = await readImport(world, record.id);

  return {
    refused,
    doubtful,
    stopped: check?.stopped,
    rows: plan?.rows,
    problems: await problemsOf(world, record.id),
  };
}

const seeds = Array.from({ length: 30 }, (_, seed) => seed + 1);

describe("ordinary files of people, made up", () => {
  it.each([
    [
      "a note that names a passport and a prison",
      ["Name", "City", "Notes"],
      1,
      [
        "Name,City,Notes",
        "Ann,Rome,Lost her passport - husband Karl in prison",
        "Ben,Oslo,",
      ],
    ],
    [
      "a title that says what is not in the file",
      ["Prefix", "Name", "City"],
      2,
      ["Donor list without SSN,,", "Prefix,Name,City", "Dr.,Ann,Rome", ",Ben,"],
    ],
  ])("import whole with %s", async (_, header, headerRow, lines) => {
    const file = { content: lines.join("\n"), header, headerRow };

    await expect(imported(file)).resolves.toEqual({
      refused: [],
      doubtful: [],
      stopped: undefined,
      rows: 2,
      problems: [],
    });
  });

  it("import whole without a refused column", async () => {
    for (const seed of seeds) {
      const file = madeFile(seed, false);

      await expect(imported(file), file.content).resolves.toEqual({
        refused: [],
        doubtful: [],
        stopped: undefined,
        rows: 12,
        problems: [],
      });
    }
  });

  it("stop with a refused column only where a row has another number of cells, or a number for words", async () => {
    for (const seed of seeds) {
      const file = madeFile(seed, true);
      const { problems, ...found } = await imported(file);

      const rowsWith = (words: string) =>
        problems.flatMap(({ row, problems: [first] }) =>
          first?.happened.startsWith(words) === true ? [row] : [],
        );

      expect(found, file.content).toMatchObject({
        doubtful: [],
        stopped: undefined,
        rows: 12,
      });
      expect(found.refused, file.content).toHaveLength(1);
      expect(rowsWith("This row has"), file.content).toEqual(file.uneven);
      expect(rowsWith("A number stands"), file.content).toEqual(file.numbered);
      expect(problems, file.content).toHaveLength(
        file.uneven.length + file.numbered.length,
      );
    }
  });
});

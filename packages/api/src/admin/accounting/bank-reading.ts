import { createHash } from "node:crypto";

import { startsFormula } from "@asym/lib/csv";
import { checkImportFile } from "@asym/lib/import/profiles";
import {
  buildPlan,
  proposeSeparator,
  readRowsInOrder,
  readText,
} from "@asym/lib/import/text";

import { minorUnitExponent, parseMoneyToMinorUnits } from "../../money";
import {
  BANK_AMOUNT_LIMIT,
  BANK_STATEMENT_PROFILE,
  BANK_WORDS,
  columnsOf,
  rangesOf,
} from "./bank-answer";

import type {
  ImportPlanRow,
  ImportTargetField,
  ImportTargetProfile,
  ImportText,
  ImportTextErrorCode,
  ImportTextRow,
} from "@asym/lib/import/text";
import type {
  BankDirection,
  BankFields,
  BankFileColumns,
  BankFileLayout,
  BankFileProblem,
  BankReadBack,
  BankReading,
  BankRowProblemCode,
  BankRowProblems,
} from "./bank-answer";

const FIELDS: readonly BankFields[] = [
  "amount",
  "bank_account",
  "currency",
  "date",
  "description",
  "direction",
  "money_in",
  "money_out",
  "reference",
  "status",
];

const TARGET_FIELDS: readonly ImportTargetField[] = FIELDS.map((key) => ({
  key,
  cardinality: "single",
  kind: "text",
}));

const MONEY_FIELDS: readonly BankFields[] = ["amount", "money_in", "money_out"];

const READER_PROBLEMS: Record<ImportTextErrorCode, BankFileProblem> = {
  encoding_unknown: "encoding_unknown",
  rows_exceeded: "rows_exceeded",
  slots_exceeded: "file_too_large",
  cell_exceeded: "cell_exceeded",
  columns_exceeded: "columns_exceeded",
  row_exceeded: "cell_exceeded",
  columns_unresolved: "columns_unresolved",
  review_stale: "columns_unresolved",
};

const DESCRIPTION_LIMIT = 1000;

const REFERENCE_LIMIT = 200;

const FIRST_ROWS = 10;

const EXAMPLES = 3;

const DAYS_AHEAD = 7;

const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];

const DATE =
  /^(?<first>\d{1,4}|[a-z]{3,9})[\s./-]+(?<second>\d{1,2}|[a-z]{3,9})[\s,./-]+(?<third>\d{1,4})(?:[ t]\d{1,2}:\d{2}(?::\d{2})?)?$/iu;

const DASHES = /^[\s\p{Pd}\u2212]*$/u;

const COMPACT_DATE = /^(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})$/u;

export interface BankFile {
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

export interface BankAccountFacts {
  readonly last4: string | null;
  readonly currency: string;
}

export interface BankStatementRow {
  readonly row: number;
  readonly date: string;
  readonly direction: BankDirection;
  readonly amount: number;
  readonly status: "posted" | "pending";
  readonly description: string | null;
  readonly reference: string | null;
  readonly sha256: string;
  readonly place: number;
}

type Unreadable = {
  readonly state: "unreadable";
  readonly problem: BankFileProblem;
};

export type BankFileRead =
  | Unreadable
  | { readonly state: "problems"; readonly problems: BankRowProblems[] }
  | {
      readonly state: "read";
      readonly rows: readonly BankStatementRow[];
      readonly leftOut: readonly number[];
      readonly readBack: BankReadBack;
    };

const unreadable = (problem: BankFileProblem): Unreadable => ({
  state: "unreadable",
  problem,
});

const sourceOf = ({ bytes, sha256 }: BankFile) => ({
  sourceRef: "bank-statement",
  sourceDigest: sha256,
  bytes,
});

const factsOf = ({ bytes }: BankFile) => ({
  type: "csv" as const,
  sizeBytes: bytes.byteLength,
});

function textOf(
  file: BankFile,
  layout: BankFileLayout,
): Unreadable | { state: "text"; text: ImportText } {
  const check = checkImportFile(
    BANK_STATEMENT_PROFILE,
    factsOf(file),
    TARGET_FIELDS,
  );

  if (!check.ok) {
    return unreadable("file_too_large");
  }

  const text = readText(sourceOf(file), layout, check.target);

  if (!text.ok) {
    return unreadable(READER_PROBLEMS[text.code]);
  }

  return text.value.rows.length === 0
    ? unreadable("no_rows")
    : { state: "text", text: text.value };
}

function rowsFromTheTop(
  file: BankFile,
  layout: BankFileLayout,
  target: ImportTargetProfile,
  goesOn: (row: ImportTextRow, taken: number) => boolean,
) {
  const rows: ImportTextRow[] = [];

  for (const row of readRowsInOrder(file, layout, target)) {
    if (!row.ok || !goesOn(row.value, rows.length)) {
      break;
    }

    if (row.value.cells.some((cell) => cell.trim() !== "")) {
      rows.push(row.value);
    }
  }

  return rows;
}

const wordKey = (word: string) => word.trim().toLowerCase();

function wordsOf(rows: readonly ImportTextRow[], index: number) {
  const found = new Map<string, string>();
  let blank = false;

  for (const { cells } of rows) {
    const cell = cells[index]?.trim() ?? "";

    if (cell === "") {
      blank = true;
    } else {
      found.set(wordKey(cell), found.get(wordKey(cell)) ?? cell);
    }

    if (found.size > BANK_WORDS.most || cell.length > BANK_WORDS.longest) {
      return null;
    }
  }

  return found.size === 0
    ? null
    : [...[...found.values()].sort(), ...(blank ? [""] : [])];
}

export function readBankColumns(
  file: BankFile,
  asked: Partial<BankFileLayout>,
): Unreadable | { readonly state: "read"; readonly file: BankFileColumns } {
  const check = checkImportFile(
    BANK_STATEMENT_PROFILE,
    factsOf(file),
    TARGET_FIELDS,
  );

  if (!check.ok) {
    return unreadable("file_too_large");
  }

  let { separator } = asked;

  if (separator === undefined) {
    const proposed = proposeSeparator(sourceOf(file), {
      fileType: check.type,
      encoding: asked.encoding,
    });

    if (!proposed.ok) {
      return unreadable(READER_PROBLEMS[proposed.code]);
    }

    if (proposed.value === null) {
      return unreadable("separator_unknown");
    }

    separator = proposed.value;
  }

  const { encoding, headerRow = 1 } = asked;

  const layout: BankFileLayout = { separator, headerRow, encoding };

  const read = textOf(file, layout);

  if (read.state === "unreadable") {
    return read;
  }

  const { rows, columns } = read.text;

  return {
    state: "read",
    file: {
      layout,
      rowCount: rows.length,
      columns: columns
        .filter(({ empty }) => !empty)
        .map(({ ordinal, header }) => ({
          column: ordinal,
          name: header.trim(),
          examples: rows
            .slice(0, EXAMPLES)
            .map(({ cells }) => cells[ordinal - 1]?.trim() ?? ""),
          words: wordsOf(rows, ordinal - 1),
        })),
      firstRows: rowsFromTheTop(
        file,
        layout,
        check.target,
        (_, taken) => taken < FIRST_ROWS,
      ).map(({ ordinal, cells }) => ({ row: ordinal, cells: [...cells] })),
    },
  };
}

function monthOf(part: string) {
  const named = MONTHS.indexOf(part.slice(0, 3).toLowerCase());

  return named === -1 ? Number(part) : named + 1;
}

const ORDERS = {
  ymd: ([year = "", month = "", day = ""]: readonly string[]) => ({
    year,
    month,
    day,
  }),
  mdy: ([month = "", day = "", year = ""]: readonly string[]) => ({
    year,
    month,
    day,
  }),
  dmy: ([day = "", month = "", year = ""]: readonly string[]) => ({
    year,
    month,
    day,
  }),
} as const;

export function readBankDate(
  text: string,
  order: BankReading["dateOrder"],
): string | null {
  const cell = text.trim();
  const compact = order === "ymd" ? COMPACT_DATE.exec(cell)?.groups : undefined;
  const loose = DATE.exec(cell)?.groups;

  const parts =
    compact === undefined
      ? ORDERS[order]([
          loose?.first ?? "",
          loose?.second ?? "",
          loose?.third ?? "",
        ])
      : {
          year: compact.year ?? "",
          month: compact.month ?? "",
          day: compact.day ?? "",
        };

  if (!/^(?:\d{2}|\d{4})$/u.test(parts.year) || !/^\d{1,2}$/u.test(parts.day)) {
    return null;
  }

  const year =
    parts.year.length === 2 ? 2000 + Number(parts.year) : Number(parts.year);

  const month = monthOf(parts.month);
  const day = Number(parts.day);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);

  return year >= 1900 &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date.toISOString().slice(0, 10)
    : null;
}

const symbolsOf = (currency: string) =>
  (["symbol", "narrowSymbol", "code"] as const).flatMap((currencyDisplay) =>
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      currencyDisplay,
    })
      .formatToParts(1)
      .flatMap(({ type, value }) => (type === "currency" ? [value] : [])),
  );

type Amount =
  | { readonly ok: true; readonly minor: number; readonly minus: boolean }
  | {
      readonly ok: false;
      readonly code: "amount_unreadable" | "amount_too_large";
    };

function amountReader(currency: string, decimalMark: "." | ",") {
  const symbols = [...new Set(symbolsOf(currency))].sort(
    (left, right) => right.length - left.length,
  );

  const grouping = decimalMark === "." ? "," : ".";
  const digits = /^\d+$/u;

  const grouped = new RegExp(
    `^\\d{1,3}(?:(?:[${grouping}]\\d{3})+|(?: \\d{3})+|(?:'\\d{3})+)$`,
    "u",
  );

  const exponent = minorUnitExponent(currency);

  return (text: string): Amount => {
    let body = text
      .replaceAll(/[\u00A0\u202F\u2009]/gu, " ")
      .replaceAll("\u2212", "-")
      .replaceAll("\u2019", "'")
      .trim();

    let signs = 0;

    if (/^\(.*\)$/u.test(body)) {
      signs += 1;
      body = body.slice(1, -1).trim();
    }

    let plus = 0;

    const takeSigns = () => {
      if (/^[+-]/u.test(body)) {
        signs += body.startsWith("-") ? 1 : 0;
        plus += body.startsWith("+") ? 1 : 0;
        body = body.slice(1).trim();
      } else if (/[+-]$/u.test(body)) {
        signs += body.endsWith("-") ? 1 : 0;
        plus += body.endsWith("+") ? 1 : 0;
        body = body.slice(0, -1).trim();
      }
    };

    takeSigns();

    const symbol = symbols.find(
      (one) =>
        body.toUpperCase().startsWith(one.toUpperCase()) ||
        body.toUpperCase().endsWith(one.toUpperCase()),
    );

    if (symbol !== undefined) {
      body = body.toUpperCase().startsWith(symbol.toUpperCase())
        ? body.slice(symbol.length).trim()
        : body.slice(0, -symbol.length).trim();
      takeSigns();
    }

    const [whole = "", fraction, ...rest] = body.split(decimalMark);

    if (
      rest.length > 0 ||
      signs + plus > 1 ||
      !(digits.test(whole) || grouped.test(whole)) ||
      (fraction !== undefined &&
        (!digits.test(fraction) ||
          (fraction.length === 3 && exponent < 3) ||
          /[1-9]/u.test(fraction.slice(exponent))))
    ) {
      return { ok: false, code: "amount_unreadable" };
    }

    const plain = whole.replaceAll(/\D/gu, "").replace(/^0+(?=\d)/u, "");

    if (plain.length > String(BANK_AMOUNT_LIMIT).length - exponent) {
      return { ok: false, code: "amount_too_large" };
    }

    return {
      ok: true,
      minor: parseMoneyToMinorUnits(
        fraction === undefined ? plain : `${plain}.${fraction}`,
        currency,
      ),
      minus: signs === 1,
    };
  };
}

const plainText = (cell: string) => {
  const text = cell.replaceAll(/[\s\p{Cc}]+/gu, " ").trim();

  return text === "" ? null : text;
};

const placesOf = (words: readonly string[]) =>
  new Set(words.map((word) => wordKey(word)));

function createProblems() {
  const found = new Map<
    string,
    { code: BankRowProblemCode; column: number; rows: [number, number][] }
  >();

  return {
    add(code: BankRowProblemCode, column: number, row: number) {
      const key = `${code}:${column}`;
      const group = found.get(key) ?? { code, column, rows: [] };
      const last = group.rows.at(-1);
      found.set(key, group);

      if (last !== undefined && row <= last[1] + 1) {
        last[1] = Math.max(last[1], row);
      } else {
        group.rows.push([row, row]);
      }
    },
    list: () =>
      [...found.values()].sort(
        (left, right) =>
          (left.rows[0]?.[0] ?? 0) - (right.rows[0]?.[0] ?? 0) ||
          left.column - right.column,
      ),
  };
}

type Report = (code: BankRowProblemCode, field: BankFields) => null;

type Cells = (field: BankFields) => string;

type ReadAmount = ReturnType<typeof amountReader>;

function moneyFrom(
  cells: Cells,
  { amount }: BankReading,
  readAmount: ReadAmount,
  report: Report,
): { direction: BankDirection; minor: number } | "none_moved" | null {
  const nothing = amount.kind === "two_columns" ? DASHES : /^\s*$/u;

  const read = (field: BankFields) => {
    const cell = cells(field);

    if (nothing.test(cell)) {
      return "missing";
    }

    const value = readAmount(cell);

    return value.ok ? value : report(value.code, field);
  };

  if (amount.kind === "two_columns") {
    const moneyIn = read("money_in");
    const moneyOut = read("money_out");

    if (moneyIn === null || moneyOut === null) {
      return null;
    }

    const into = moneyIn === "missing" ? null : moneyIn;
    const out = moneyOut === "missing" ? null : moneyOut;

    if (into === null && out === null) {
      return report("amount_missing", "money_in");
    }

    if ((into?.minor ?? 0) > 0 && (out?.minor ?? 0) > 0) {
      return report("amount_twice", "money_out");
    }

    if (into !== null && into.minor > 0) {
      return into.minus
        ? report("sign_unexpected", "money_in")
        : { direction: "money_in", minor: into.minor };
    }

    if (out !== null && out.minor > 0) {
      return out.minus === (amount.moneyOut === "minus")
        ? { direction: "money_out", minor: out.minor }
        : report("sign_unexpected", "money_out");
    }

    return "none_moved";
  }

  const value = read("amount");

  if (value === null) {
    return null;
  }

  if (value === "missing") {
    return report("amount_missing", "amount");
  }

  if (value.minor === 0) {
    return "none_moved";
  }

  if (amount.kind === "signed") {
    return {
      direction:
        value.minus === (amount.moneyOut === "minus")
          ? "money_out"
          : "money_in",
      minor: value.minor,
    };
  }

  if (value.minus) {
    return report("sign_unexpected", "amount");
  }

  const word = wordKey(cells("direction"));

  if (placesOf(amount.moneyIn).has(word)) {
    return { direction: "money_in", minor: value.minor };
  }

  return placesOf(amount.moneyOut).has(word)
    ? { direction: "money_out", minor: value.minor }
    : report("direction_unknown", "direction");
}

function statusFrom(cells: Cells, { status }: BankReading, report: Report) {
  if (status.kind === "all_posted") {
    return "posted" as const;
  }

  const word = wordKey(cells("status"));

  if (placesOf(status.posted).has(word)) {
    return "posted" as const;
  }

  return placesOf(status.pending).has(word)
    ? ("pending" as const)
    : report("status_unknown", "status");
}

function dateFrom(
  cells: Cells,
  { dateOrder }: BankReading,
  latest: string,
  report: Report,
) {
  const cell = cells("date");

  if (cell.trim() === "") {
    return report("date_missing", "date");
  }

  const date = readBankDate(cell, dateOrder);

  if (date === null) {
    return report("date_unreadable", "date");
  }

  return date > latest ? report("date_in_future", "date") : date;
}

function textFrom(
  cells: Cells,
  field: BankFields,
  limit: number,
  report: Report,
) {
  const text = plainText(cells(field));

  return text !== null && (text.match(/./gsu) ?? []).length > limit
    ? report("text_too_long", field)
    : text;
}

function accountReader({ last4 }: BankAccountFacts) {
  let first: string | undefined;

  return (cell: string) => {
    if (cell.trim() === "") {
      return true;
    }

    if (last4 !== null && cell.replaceAll(/\D/gu, "").slice(-4) !== last4) {
      return false;
    }

    const name = cell
      .normalize("NFKC")
      .toLowerCase()
      .replaceAll(/[^\p{L}\p{N}]/gu, "");

    first ??= name;

    return name === first;
  };
}

function readBackOf(
  rows: readonly BankStatementRow[],
  leftOut: readonly number[],
): BankReadBack {
  const sums = { money_in: 0n, money_out: 0n };
  const counts = { money_in: 0, money_out: 0 };

  for (const { direction, amount } of rows) {
    sums[direction] += BigInt(amount);
    counts[direction] += 1;
  }

  return {
    rowCount: rows.length,
    pendingCount: rows.filter(({ status }) => status === "pending").length,
    moneyInCount: counts.money_in,
    moneyInMinor: String(sums.money_in),
    moneyOutCount: counts.money_out,
    moneyOutMinor: String(sums.money_out),
    leftOutCount: leftOut.length,
    leftOutRanges: rangesOf(leftOut),
    firstRows: rows.slice(0, FIRST_ROWS).map((row) => ({
      row: row.row,
      bankDate: row.date,
      direction: row.direction,
      amountMinor: row.amount,
      bookingStatus: row.status,
      description: row.description,
    })),
  };
}

function digestsOf(text: ImportText) {
  const seen = new Map<string, number>();

  return new Map(
    text.rows.map(({ ordinal, cells }) => {
      const whole = text.columns.map((_, index) => cells[index] ?? "");

      const sha256 = createHash("sha256")
        .update(JSON.stringify(whole))
        .digest("hex");

      const place = (seen.get(sha256) ?? 0) + 1;
      seen.set(sha256, place);

      return [ordinal, { sha256, place }];
    }),
  );
}

function daysAfter(today: string, days: number) {
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);

  return date.toISOString().slice(0, 10);
}

function widthOf({ rows, columns, headerRow }: ImportText) {
  let narrowest = Number.POSITIVE_INFINITY;

  for (const { cells } of rows) {
    narrowest = Math.min(narrowest, cells.length);
  }

  return headerRow === 0 ? narrowest : Math.max(narrowest, columns.length);
}

const cellsOf = ({ effects }: ImportPlanRow): Cells => {
  const values = new Map(effects.map(({ field, value }) => [field, value]));

  return (field) => values.get(field) ?? "";
};

export function readBankStatement(
  file: BankFile,
  reading: BankReading,
  account: BankAccountFacts,
  today: string,
): BankFileRead {
  const opened = textOf(file, reading.layout);

  if (opened.state === "unreadable") {
    return opened;
  }

  const { text } = opened;
  const columns = columnsOf(reading);

  const fields = new Map(
    [...columns].map(([field, chosen]) => [chosen, field]),
  );

  const known = new Set(text.columns.map(({ ordinal }) => ordinal));

  if ([...columns.values()].some((chosen) => !known.has(chosen))) {
    return unreadable("columns_unresolved");
  }

  const plan = buildPlan(text, {
    mapping: {
      version: "1",
      columns: text.columns.map(({ ordinal }) => ({
        column: ordinal,
        field: fields.get(ordinal) ?? null,
      })),
    },
    excludedRows: [],
    revisions: { catalog: "1", policy: "1" },
  });

  if (!plan.ok) {
    return unreadable(READER_PROBLEMS[plan.code]);
  }

  const problems = createProblems();
  const digests = digestsOf(text);
  const width = widthOf(text);
  const readAmount = amountReader(account.currency, reading.decimalMark);
  const isThisAccount = accountReader(account);
  const currency = account.currency.toLowerCase();
  const latest = daysAfter(today, DAYS_AHEAD);
  const references = new Map<string, number[]>();
  const rows: BankStatementRow[] = [];
  const leftOut: number[] = [];

  const amounts = MONEY_FIELDS.flatMap((field) => columns.get(field) ?? []);

  for (const { ordinal, cells } of rowsFromTheTop(
    file,
    reading.layout,
    text.target,
    (row) => row.ordinal <= reading.layout.headerRow,
  )) {
    if (
      readBankDate(cells[reading.dateColumn - 1] ?? "", reading.dateOrder) !==
        null &&
      amounts.some((column) => readAmount(cells[column - 1] ?? "").ok)
    ) {
      problems.add("row_skipped", reading.dateColumn, ordinal);
    }
  }

  for (const [index, row] of plan.value.rows.entries()) {
    const { ordinal } = row;

    for (const { code, column } of row.problems) {
      problems.add(
        code === "malformed_quote" ? "malformed_quote" : "extra_cell",
        column,
        ordinal,
      );
    }

    for (const [at, cell] of (text.rows[index]?.cells ?? []).entries()) {
      if (
        startsFormula(cell) &&
        !amounts.includes(at + 1) &&
        !DASHES.test(cell) &&
        !readAmount(cell).ok
      ) {
        problems.add("formula_cell", at + 1, ordinal);
      }
    }

    const wide = (text.rows[index]?.cells.length ?? 0) > width;

    if (wide && row.problems.length === 0) {
      problems.add("extra_cell", width + 1, ordinal);
    }

    if (wide || row.problems.length > 0) {
      continue;
    }

    const cells = cellsOf(row);

    const report: Report = (code, field) => {
      problems.add(code, columns.get(field) ?? 1, ordinal);

      return null;
    };

    const date = dateFrom(cells, reading, latest, report);
    const money = moneyFrom(cells, reading, readAmount, report);
    const status = statusFrom(cells, reading, report);

    const description = textFrom(
      cells,
      "description",
      DESCRIPTION_LIMIT,
      report,
    );

    const reference = textFrom(cells, "reference", REFERENCE_LIMIT, report);

    if (!isThisAccount(cells("bank_account"))) {
      report("account_differs", "bank_account");
    }

    if (![currency, ""].includes(wordKey(cells("currency")))) {
      report("currency_differs", "currency");
    }

    if (money === "none_moved") {
      if (date !== null && status !== null) {
        leftOut.push(ordinal);
      }

      continue;
    }

    if (reference !== null) {
      const same = references.get(reference) ?? [];
      same.push(ordinal);
      references.set(reference, same);
    }

    const digest = digests.get(ordinal);

    if (
      date !== null &&
      money !== null &&
      status !== null &&
      digest !== undefined
    ) {
      rows.push({
        row: ordinal,
        date,
        direction: money.direction,
        amount: money.minor,
        status,
        description,
        reference,
        ...digest,
      });
    }
  }

  const repeated = [...references.values()]
    .filter((same) => same.length > 1)
    .flat()
    .sort((left, right) => left - right);

  for (const ordinal of repeated) {
    problems.add("reference_repeated", columns.get("reference") ?? 1, ordinal);
  }

  const found = problems.list();

  if (found.length > 0) {
    return { state: "problems", problems: found };
  }

  return rows.length === 0
    ? unreadable("no_money_moved")
    : { state: "read", rows, leftOut, readBack: readBackOf(rows, leftOut) };
}

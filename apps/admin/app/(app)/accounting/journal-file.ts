import {
  amountReader,
  readBankDate,
} from "@asym/api/admin/accounting/file-values";
import { activityRegionSchema } from "@asym/api/admin/accounting/expense-answers";
import {
  donorRestrictionSchema,
  ENTRY_CENTS_LIMIT,
} from "@asym/api/admin/accounting/entries-answer";
import { JOURNAL_COLUMNS } from "@asym/api/admin/accounting/journal-answer";
import type {
  Journal,
  JournalColumn,
  JournalLine,
  JournalMapping,
} from "@asym/api/admin/accounting/journal-answer";
import { startsFormula } from "@asym/lib/csv";
import { checkImportFile, importProfiles } from "@asym/lib/import/profiles";
import { proposeSeparator, readText } from "@asym/lib/import/text";
import type { ImportTextRow } from "@asym/lib/import/text";

const profile = importProfiles.current("bank-statement");
export const MAX_BYTES = profile.maxFileBytes.csv;

export const JOURNAL_LABELS: Record<JournalColumn, string> = {
  date: "Date",
  reference: "Reference",
  account: "Account",
  fund: "Fund",
  purpose: "Function",
  region: "Region",
  amount: "Signed amount",
  debit: "Debit",
  credit: "Credit",
  currency: "Currency",
  restriction: "Donor restriction",
};

export interface Sheet {
  state: "read";
  headings: string[];
  rows: readonly ImportTextRow[];
}

function decode(
  bytes: Uint8Array,
  encoding?: "windows-1252",
): Sheet | { state: "error"; message: string } {
  const check = checkImportFile(
    profile,
    { type: "csv", sizeBytes: bytes.byteLength },
    [],
  );

  const error = (message: string) => ({ state: "error" as const, message });

  if (!check.ok) {
    return error("Choose a CSV file up to 15 MB.");
  }

  const source = { sourceRef: "journal", sourceDigest: "", bytes };
  const proposed = proposeSeparator(source, { fileType: check.type, encoding });

  const text = proposed.ok
    ? readText(
        source,
        { separator: proposed.value ?? ",", headerRow: 1, encoding },
        check.target,
      )
    : proposed;

  if (!text.ok) {
    if (text.code === "encoding_unknown" && !encoding) {
      return decode(bytes, "windows-1252");
    }

    if (text.code === "rows_exceeded" || text.code === "slots_exceeded") {
      return error(FILE_WORDS.limit);
    }

    return error(
      "Save the file as CSV with UTF-8 and one heading per column, then try again.",
    );
  }

  const { columns, rows } = text.value;
  const headings = columns.map(({ header }) => header.trim());

  if (rows.length > 2000) {
    return error(FILE_WORDS.limit);
  }

  if (headings.length < 4 || headings.some((h) => !h)) {
    return error(
      "Put headings in the first row. Remove any title above them and any empty columns.",
    );
  }

  if (!rows.length) {
    return error("Include at least one journal below the headings.");
  }

  if (
    new Set(headings).size !== headings.length ||
    headings.some((h) => h.length > 150 || startsFormula(h))
  ) {
    return error(
      "Give each column a different, plain heading of up to 150 characters.",
    );
  }

  return { state: "read", headings, rows };
}

export const readJournalFile = (bytes: Uint8Array) => decode(bytes);

export function suggestedMapping(
  sheet: Sheet,
  saved: JournalMapping | null,
): JournalMapping {
  const columns: JournalMapping["columns"] = {};

  for (const field of JOURNAL_COLUMNS) {
    const last = saved?.columns[field];

    const title = sheet.headings.find((h) =>
      [field, JOURNAL_LABELS[field].toLowerCase()].includes(h.toLowerCase()),
    );

    const choice = saved ? last : title;

    if (choice && sheet.headings.includes(choice)) {
      columns[field] = choice;
    }
  }

  return {
    ...(saved ?? {
      accounts: {},
      funds: {},
      functions: {},
      dateOrder: "ymd",
      decimal: ".",
      negativeDebit: false,
    }),
    columns,
  };
}

export const FILE_WORDS = {
  columns:
    "Choose a date, account and fund. Use either a signed amount or both debit and credit. Choose each column once.",
  formula: "Replace the formula with its value.",
  total: "Remove the total row. Asym adds the lines for you.",
  date: "Check the date and the order of its parts. Each pay run needs its own reference. Leave out the reference column to group by day.",
  amount:
    "Give one amount other than zero, with no more than two decimal places. Use only one side.",
  currency: "Only amounts in US dollars can go into these books.",
  code: "Enter a reference, account and fund code. Keep references to 100 characters and codes to 150.",
  malformed: "Check the quotation marks and the number of columns.",
  region: "Use a Schedule F region or United States for an expense.",
  fact: "Leave out gifts and processor activity. Each goes through its own release.",
  restriction: "Check the restriction class and key against the books.",
  limit:
    "Split the file into at most 2,000 lines and 60 journals, including offsets.",
};

export interface FileProblem {
  row: number;
  reason: keyof typeof FILE_WORDS;
}

const normalized = (text: string) =>
  text.toLowerCase().replaceAll(/[ -]+/gu, "_");

function readAmount(
  value: string,
  reader: ReturnType<typeof amountReader>,
  decimal: string,
) {
  if (!value) {
    return 0;
  }

  if ((value.split(decimal)[1]?.match(/^\d+/u)?.[0].length ?? 0) > 2) {
    return null;
  }

  const amount = reader(value);

  return amount.ok && amount.minor <= ENTRY_CENTS_LIMIT
    ? amount.minor * (amount.minus ? -1 : 1)
    : null;
}

function cellsOf(sheet: Sheet, mapping: JournalMapping, row: ImportTextRow) {
  return (field: JournalColumn) =>
    row.cells[sheet.headings.indexOf(mapping.columns[field] ?? "")]?.trim() ??
    "";
}

interface Group {
  journal: Journal;
  totals: Map<string, JournalLine>;
}

function addLine(group: Group, mapping: JournalMapping, line: JournalLine) {
  const key = JSON.stringify([
    mapping.accounts[line.account] ?? line.account,
    mapping.funds[line.fund] ?? line.fund,
    mapping.functions[line.purpose] ?? line.purpose,
    line.region,
    line.cents > 0,
    line.restriction,
    line.restrictionKey,
    line.fact,
    line.factId,
  ]);

  const held = group.totals.get(key);

  if (!held || line.fact) {
    group.journal.lines.push(line);
    group.totals.set(key, line);

    return;
  }

  held.cents += line.cents;
}

export type JournalSelection = Pick<
  JournalLine,
  "fact" | "factId" | "restriction" | "restrictionKey"
>;

export function journalRows(
  sheet: Sheet,
  mapping: JournalMapping,
  choices?: {
    isExpense: (id: string) => boolean;
    omitted: ReadonlySet<string>;
    ask: (id: string) => boolean;
    selections: ReadonlyMap<number, { choice: JournalSelection }>;
  },
) {
  const { columns } = mapping;
  const problems: FileProblem[] = [];
  const groups = new Map<string, Group>();
  const reader = amountReader("USD", mapping.decimal);
  const fields = Object.values(columns);

  const codes = {
    account: new Set<string>(),
    fund: new Set<string>(),
    purpose: new Set<string>(),
  };

  const questions: { line: JournalLine; date: string; accountId: string }[] =
    [];

  if (
    !columns.date ||
    !columns.account ||
    !columns.fund ||
    new Set(fields).size !== fields.length ||
    (columns.amount
      ? Boolean(columns.debit || columns.credit)
      : !columns.debit || !columns.credit)
  ) {
    return {
      codes,
      questions,
      problems: [{ row: 1, reason: "columns" as const }],
      journals: [],
    };
  }

  const knownFact = sheet.headings.some((h) =>
    /^(?:posted[ _])?(?:gift|refund|payout|contribution)[ _]?id$/iu.test(h),
  );

  if (knownFact) {
    problems.push({ row: 1, reason: "fact" });
  }

  for (const row of sheet.rows) {
    const read = cellsOf(sheet, mapping, row);
    const accountId = mapping.accounts[read("account")] ?? "";
    const expense = !choices || choices.isExpense(accountId);

    const cell = (field: JournalColumn) =>
      !expense && (field === "purpose" || field === "region")
        ? ""
        : read(field);

    const warn = (reason: FileProblem["reason"]) => {
      problems.push({ row: row.ordinal, reason });
    };

    if (
      row.malformedColumns.length ||
      row.cells.slice(sheet.headings.length).some((c) => c.trim())
    ) {
      warn("malformed");
    }

    if (
      JOURNAL_COLUMNS.some(
        (field) =>
          cell(field).startsWith("=") ||
          (!["amount", "debit", "credit"].includes(field) &&
            startsFormula(cell(field))),
      )
    ) {
      warn("formula");
    }

    if (
      [
        cell("date"),
        cell("account"),
        cell("reference"),
        row.cells[0]?.trim(),
      ].some((value) => /^(?:grand )?totals?:?$/iu.test(value ?? ""))
    ) {
      warn("total");
      continue;
    }

    const date = readBankDate(cell("date"), mapping.dateOrder);
    const ref = cell("reference");

    const reference =
      date &&
      (!columns.reference || readBankDate(ref, mapping.dateOrder) === date)
        ? date
        : ref;

    const account = cell("account");
    const fund = cell("fund");
    const purpose = cell("purpose");

    if (
      (columns.reference && !ref) ||
      reference.length > 100 ||
      !account ||
      !fund ||
      [account, fund, purpose].some(
        (v) => v.length > 150 || /[\p{Cc}]/u.test(v),
      )
    ) {
      warn("code");
    }

    const earlier = groups.get(reference);

    if (!date || (earlier && earlier.journal.date !== date)) {
      warn("date");
    }

    if (columns.currency && cell("currency").toUpperCase() !== "USD") {
      warn("currency");
    }

    const money = (field: JournalColumn) =>
      readAmount(cell(field), reader, mapping.decimal);

    const debit = money("debit");
    const credit = money("credit");
    const signed = money("amount");

    const cents = columns.amount
      ? (signed ?? 0) * (mapping.negativeDebit ? -1 : 1)
      : (debit ?? 0) - (credit ?? 0);

    if (
      !cents ||
      debit === null ||
      credit === null ||
      debit < 0 ||
      credit < 0 ||
      (debit && credit)
    ) {
      warn("amount");
    }

    const region = activityRegionSchema.safeParse(
      normalized(cell("region")) || (purpose ? "united_states" : ""),
    );

    if (cell("region") && !region.success) {
      warn("region");
    }

    const item: JournalLine = {
      row: row.ordinal,
      account,
      fund,
      purpose,
      cents,
      region: region.data ?? "",
    };

    if (cell("restriction")) {
      const restriction = donorRestrictionSchema.safeParse(
        normalized(cell("restriction")),
      );

      if (restriction.success) {
        item.restriction = restriction.data;
      } else {
        warn("restriction");
      }
    }

    const group: Group = earlier ?? {
      journal: {
        reference,
        date: date ?? "",
        reverse: false,
        reason: "",
        lines: [],
      },
      totals: new Map(),
    };

    const selection = choices?.selections.get(item.row)?.choice;

    if (selection) {
      Object.assign(item, selection);
    }

    if (!choices?.omitted.has(reference)) {
      for (const field of ["account", "fund", "purpose"] as const) {
        if (item[field] && !startsFormula(item[field])) {
          codes[field].add(item[field]);
        }
      }

      if (choices?.ask(accountId) && date) {
        questions.push({ line: item, date, accountId });
      }
    }

    addLine(group, mapping, { ...item });
    groups.set(reference, group);
  }

  if (groups.size > 60) {
    problems.push({ row: 1, reason: "limit" });
  }

  for (const { journal } of groups.values()) {
    for (const item of journal.lines) {
      if (Math.abs(item.cents) > ENTRY_CENTS_LIMIT) {
        problems.push({ row: item.row, reason: "amount" });
      }
    }
  }

  return {
    codes,
    questions,
    problems,
    journals: problems.length
      ? []
      : [...groups.values()].map((group) => group.journal),
  };
}

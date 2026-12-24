import {
  BANK_ROW_PROBLEMS,
  bankReadingSchema,
  columnsOf,
} from "@asym/api/admin/accounting/bank-answer";
import type {
  BankFields,
  BankFileColumns,
  BankReading,
  BankRowProblems,
} from "@asym/api/admin/accounting/bank-answer";

import { rowsInWords } from "./bank-words";

import type { ShownProblem } from "./books-form";
import type { Choice } from "./choice-field";

export type WordMeaning = "money_in" | "money_out" | "posted" | "pending";

export interface ReadingDraft {
  dateColumn: string;
  dateOrder: "" | BankReading["dateOrder"];
  descriptionColumn: string;
  referenceColumn: string;
  amountKind: "" | BankReading["amount"]["kind"];
  amountColumn: string;
  moneyInColumn: string;
  moneyOutColumn: string;
  wordsColumn: string;
  moneyOut: "" | "minus" | "plus";
  decimalMark: "" | BankReading["decimalMark"];
  statusKind: "" | BankReading["status"]["kind"];
  statusColumn: string;
  accountColumn: string;
  currencyColumn: string;
  directionWords: Readonly<Record<string, string>>;
  statusWords: Readonly<Record<string, string>>;
}

export type ReadingField = keyof ReadingDraft;

export type ColumnField = Extract<ReadingField, `${string}Column`>;

export const EMPTY_DRAFT: ReadingDraft = {
  dateColumn: "",
  dateOrder: "",
  descriptionColumn: "",
  referenceColumn: "",
  amountKind: "",
  amountColumn: "",
  moneyInColumn: "",
  moneyOutColumn: "",
  wordsColumn: "",
  moneyOut: "",
  decimalMark: "",
  statusKind: "",
  statusColumn: "",
  accountColumn: "",
  currencyColumn: "",
  directionWords: {},
  statusWords: {},
};

export const NO_COLUMN = "none";

export const DATE_ORDERS: readonly Choice[] = [
  { value: "mdy", label: "Month, day, year" },
  { value: "dmy", label: "Day, month, year" },
  { value: "ymd", label: "Year, month, day" },
];

export const DECIMAL_MARKS: readonly Choice[] = [
  { value: ".", label: "A point, as in 1,234.50" },
  { value: ",", label: "A comma, as in 1.234,50" },
];

export const SEPARATORS: readonly Choice[] = [
  { value: ",", label: "Comma" },
  { value: ";", label: "Semicolon" },
  { value: "\t", label: "Tab" },
];

export const LETTERS: readonly Choice[] = [
  { value: "utf-8", label: "Unicode (UTF-8)" },
  { value: "windows-1252", label: "Windows, Western European" },
];

export const AMOUNT_KINDS = [
  { value: "signed", title: "One column, with plus and minus" },
  {
    value: "two_columns",
    title: "Two columns, one for money in and one for money out",
  },
  { value: "words", title: "One column, and another says in or out" },
] as const;

export const SIGNED_OUT = [
  { value: "minus", title: "With a minus or in brackets" },
  { value: "plus", title: "Without a minus; money in has the minus" },
] as const;

export const COLUMN_OUT = [
  { value: "plus", title: "Without a minus" },
  { value: "minus", title: "With a minus or in brackets" },
] as const;

export const STATUS_KINDS = [
  { value: "all_posted", title: "No, every row is posted" },
  { value: "words", title: "Yes, a column says which rows are pending" },
] as const;

export const DIRECTION_WORDS: readonly Choice[] = [
  { value: "money_in", label: "Money in" },
  { value: "money_out", label: "Money out" },
];

export const STATUS_WORDS: readonly Choice[] = [
  { value: "posted", label: "Posted" },
  { value: "pending", label: "Pending" },
];

const EXAMPLE_LENGTH = 30;

function shortened(text: string) {
  const letters = text.match(/./gsu) ?? [];

  return letters.length > EXAMPLE_LENGTH
    ? `${letters.slice(0, EXAMPLE_LENGTH).join("")}…`
    : text;
}

export function columnName(
  { columns }: Pick<BankFileColumns, "columns">,
  column: number,
) {
  const name = columns.find((one) => one.column === column)?.name;

  return name ? shortened(name) : `Column ${column}`;
}

export const columnChoices = ({ columns }: BankFileColumns): Choice[] =>
  columns.map(({ column, name, examples }) => {
    const example = examples.find((one) => one !== "");
    const title = name ? shortened(name) : `Column ${column}`;

    return {
      value: String(column),
      label: example ? `${title} (${shortened(example)})` : title,
    };
  });

export const wordsIn = (file: BankFileColumns, column: string) =>
  file.columns.find((one) => String(one.column) === column)?.words ?? null;

export const wordId = (field: ReadingField, index: number) =>
  `${field}-${index}`;

type AskedField = Exclude<ReadingField, "directionWords" | "statusWords">;

const ASKED: Record<AskedField, string> = {
  dateColumn: "Choose the column with the date.",
  descriptionColumn: "Choose the column with the description.",
  referenceColumn: "Choose the column with the bank’s own reference.",
  amountColumn: "Choose the column with the amount.",
  moneyInColumn: "Choose the column with money in.",
  moneyOutColumn: "Choose the column with money out.",
  wordsColumn: "Choose the column that says in or out.",
  statusColumn: "Choose the column that says which rows are pending.",
  accountColumn: "Choose the column with the account number.",
  currencyColumn: "Choose the column with the currency.",
  dateOrder: "Say how the dates are written.",
  decimalMark: "Say what marks the decimals.",
  amountKind: "Say how the file shows amounts.",
  moneyOut: "Say how the file shows money out.",
  statusKind: "Say whether the file marks pending rows.",
};

interface FieldProblem {
  field: string;
  message: string;
}

function usedColumns(draft: ReadingDraft): [ColumnField, string][] {
  const used: ColumnField[] = ["dateColumn"];

  if (draft.amountKind === "two_columns") {
    used.push("moneyInColumn", "moneyOutColumn");
  } else if (draft.amountKind !== "") {
    used.push("amountColumn");
  }

  if (draft.amountKind === "words") {
    used.push("wordsColumn");
  }

  if (draft.statusKind === "words") {
    used.push("statusColumn");
  }

  const optional: ColumnField[] = [
    "descriptionColumn",
    "referenceColumn",
    "accountColumn",
    "currencyColumn",
  ];

  return [
    ...used.map((field): [ColumnField, string] => [field, draft[field]]),
    ...optional.flatMap((field): [ColumnField, string][] =>
      ["", NO_COLUMN].includes(draft[field]) ? [] : [[field, draft[field]]],
    ),
  ];
}

function wordProblems(
  file: BankFileColumns,
  field: "wordsColumn" | "statusColumn",
  draft: ReadingDraft,
): FieldProblem[] {
  const words = wordsIn(file, draft[field]);

  const chosen =
    field === "wordsColumn" ? draft.directionWords : draft.statusWords;

  if (!file.columns.some((one) => String(one.column) === draft[field])) {
    return [];
  }

  if (words === null) {
    return [
      {
        field,
        message:
          "This column is empty or has too many different words. Choose another column.",
      },
    ];
  }

  return words.flatMap((word, index) =>
    chosen[word]
      ? []
      : [
          {
            field: wordId(field, index),
            message:
              word === ""
                ? "Say what a blank cell means."
                : `Say what “${shortened(word)}” means.`,
          },
        ],
  );
}

export function draftProblems(
  file: BankFileColumns,
  draft: ReadingDraft,
): FieldProblem[] {
  const known = new Set(file.columns.map(({ column }) => String(column)));
  const taken = new Set<string>();
  const problems: FieldProblem[] = [];

  for (const [field, column] of usedColumns(draft)) {
    if (!known.has(column)) {
      problems.push({ field, message: ASKED[field] });
    } else if (taken.has(column)) {
      problems.push({
        field,
        message: `You already use “${columnName(file, Number(column))}” for something else.`,
      });
    }

    taken.add(column);
  }

  const answers: AskedField[] = ["dateOrder", "decimalMark"];

  if (draft.amountKind === "") {
    answers.push("amountKind");
  } else if (draft.amountKind !== "words") {
    answers.push("moneyOut");
  }

  if (draft.statusKind === "") {
    answers.push("statusKind");
  }

  for (const field of answers) {
    if (draft[field] === "") {
      problems.push({ field, message: ASKED[field] });
    }
  }

  return [
    ...problems,
    ...(draft.amountKind === "words"
      ? wordProblems(file, "wordsColumn", draft)
      : []),
    ...(draft.statusKind === "words"
      ? wordProblems(file, "statusColumn", draft)
      : []),
  ];
}

const optionalColumn = (column: string) =>
  ["", NO_COLUMN].includes(column) ? null : Number(column);

const wordsFor = (
  words: readonly string[] | null,
  chosen: Readonly<Record<string, string>>,
  meaning: WordMeaning,
) => (words ?? []).filter((word) => chosen[word] === meaning);

export function readingOf(
  file: BankFileColumns,
  draft: ReadingDraft,
): BankReading | null {
  const directions = wordsIn(file, draft.wordsColumn);
  const statuses = wordsIn(file, draft.statusColumn);

  const amounts = {
    "": null,
    signed: {
      kind: "signed",
      column: Number(draft.amountColumn),
      moneyOut: draft.moneyOut,
    },
    two_columns: {
      kind: "two_columns",
      moneyInColumn: Number(draft.moneyInColumn),
      moneyOutColumn: Number(draft.moneyOutColumn),
      moneyOut: draft.moneyOut,
    },
    words: {
      kind: "words",
      column: Number(draft.amountColumn),
      wordsColumn: Number(draft.wordsColumn),
      moneyIn: wordsFor(directions, draft.directionWords, "money_in"),
      moneyOut: wordsFor(directions, draft.directionWords, "money_out"),
    },
  };

  const status =
    draft.statusKind === "words"
      ? {
          kind: "words",
          column: Number(draft.statusColumn),
          posted: wordsFor(statuses, draft.statusWords, "posted"),
          pending: wordsFor(statuses, draft.statusWords, "pending"),
        }
      : { kind: draft.statusKind };

  const reading = bankReadingSchema.safeParse({
    layout: file.layout,
    dateColumn: Number(draft.dateColumn),
    dateOrder: draft.dateOrder,
    decimalMark: draft.decimalMark,
    amount: amounts[draft.amountKind],
    status,
    descriptionColumn: optionalColumn(draft.descriptionColumn),
    referenceColumn: optionalColumn(draft.referenceColumn),
    accountColumn: optionalColumn(draft.accountColumn),
    currencyColumn: optionalColumn(draft.currencyColumn),
  });

  return reading.success ? reading.data : null;
}

const FIELD_OF: Record<BankFields, ReadingField> = {
  amount: "amountColumn",
  bank_account: "accountColumn",
  currency: "currencyColumn",
  date: "dateColumn",
  description: "descriptionColumn",
  direction: "wordsColumn",
  money_in: "moneyInColumn",
  money_out: "moneyOutColumn",
  reference: "referenceColumn",
  status: "statusColumn",
};

export const LAYOUT_FIELD = "separator";

export const HEADER_FIELD = "headerRow";

export function rowProblemsShown(
  id: string,
  file: BankFileColumns,
  reading: BankReading,
  problems: readonly BankRowProblems[],
): ShownProblem[] {
  const fields = new Map(
    [...columnsOf(reading)].map(([field, column]) => [column, FIELD_OF[field]]),
  );

  return problems.map(({ code, column, rows }) => {
    const field =
      code === "row_skipped"
        ? HEADER_FIELD
        : (fields.get(column) ?? LAYOUT_FIELD);

    return {
      id: `${id}-${field}`,
      message: `${rowsInWords(rows)}, column “${columnName(file, column)}”: ${BANK_ROW_PROBLEMS[code]}`,
    };
  });
}

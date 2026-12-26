import {
  BOOKS_REFUSED,
  BOOKS_REASON_LIMIT,
} from "@asym/api/admin/accounting/answer";
import type {
  AccountingBooks,
  BooksAnswers,
  BooksRefusal,
} from "@asym/api/admin/accounting/answer";
import type { ConnectionRefusal } from "@asym/api/admin/accounting/connection-answer";

export type Question = Exclude<
  keyof BooksAnswers,
  "fiscalYearFirstMonth" | "openingDate" | "chart" | "openingPackage"
>;

export type Answers = Partial<Record<Question, string>>;

interface Option {
  value: string;
  title: string;
  stops?: BooksRefusal;
}

export const QUESTIONS: Record<
  Question,
  { term: string; question: string; description?: string; options: Option[] }
> = {
  outsideBooks: {
    term: "Existing books",
    question: "Does this legal entity already have books?",
    description:
      "Count any accounting software, spreadsheet or paper books, even if nobody uses them now.",
    options: [
      { value: "none", title: "No, it never kept books" },
      { value: "exist", title: "Yes", stops: "existing_books" },
    ],
  },
  basis: {
    term: "Basis",
    question: "Which accounting basis will the books use?",
    options: [
      { value: "accrual", title: "Accrual" },
      {
        value: "other",
        title: "Another one, such as cash",
        stops: "basis_not_accrual",
      },
    ],
  },
  currency: {
    term: "Currency",
    question: "Which currency will the books use?",
    options: [
      { value: "usd", title: "U.S. dollars" },
      { value: "other", title: "Another currency", stops: "currency_not_usd" },
    ],
  },
  foreignItems: {
    term: "Money in another currency",
    question: "Does it hold, owe or expect money in another currency?",
    description: "Bank accounts, bills, loans and money owed to it all count.",
    options: [
      { value: "none", title: "No" },
      { value: "exist", title: "Yes", stops: "foreign_items" },
    ],
  },
  fieldOffices: {
    term: "Field offices",
    question: "Does it have field offices?",
    options: [
      { value: "none", title: "No field offices" },
      {
        value: "all_usd",
        title: "Yes, and each one keeps its money in U.S. dollars only",
      },
      {
        value: "not_confirmed",
        title: "Yes, but we haven’t confirmed that for each one",
        stops: "field_office_not_confirmed",
      },
    ],
  },
};

export const QUESTION_ORDER = [
  "outsideBooks",
  "basis",
  "currency",
  "foreignItems",
  "fieldOffices",
] as const satisfies readonly Question[];

export const optionOf = (question: Question, value: string | undefined) =>
  QUESTIONS[question].options.find((option) => option.value === value);

export const stopOf = (
  question: Question,
  value: string | undefined,
  withBalances: boolean,
) => {
  const stops = optionOf(question, value)?.stops;

  return withBalances && stops === "existing_books" ? undefined : stops;
};

export const NOT_ALLOWED =
  "Your active assignment can’t do this. Ask an administrator of this organization.";

export const NOT_MANAGED = "Not managed in Asym";

export type BooksInAsym = Extract<
  ConnectionRefusal,
  "books_exist" | "books_in_preparation"
>;

export function booksInAsym({
  state,
  preparations,
}: AccountingBooks): BooksInAsym | null {
  if (state === "native") {
    return "books_exist";
  }

  return state === "not_managed" &&
    preparations.some(({ decision }) => decision === null)
    ? "books_in_preparation"
    : null;
}

export const stateWords = (
  books: Pick<AccountingBooks, "state" | "kind"> | null,
) => {
  if (books?.state === "native") {
    return "Kept in Asym";
  }

  if (books?.state === "external") {
    return books.kind === "xero" ? "Kept in Xero" : "Kept in QuickBooks Online";
  }

  return NOT_MANAGED;
};

export const LIMITS = [
  "Once Asym keeps these books, they can’t move to other accounting software yet.",
  "If this legal entity receives gifts by cash, check, wire, bank transfer straight to its own account, church remittance or stock, Asym can’t close a year for it until Asym can record them.",
];

export const EARLIER_RECORDS: readonly {
  title: string;
  activity: AccountingBooks["earlierActivity"][number] | null;
}[] = [
  { title: "Gifts", activity: "gifts" },
  { title: "Deposits", activity: null },
  { title: "Field account activity", activity: "field_accounts" },
  { title: "Accounting releases", activity: "releases" },
  { title: "Earlier books", activity: "books" },
];

const pad = (value: number) => String(value).padStart(2, "0");

export function openingDates(today: string, firstMonth: number) {
  const year = Number(today.slice(0, 4));
  const begun = Number(today.slice(5, 7)) >= firstMonth ? year : year - 1;

  return [begun, begun + 1].map((start) => `${start}-${pad(firstMonth)}-01`);
}

export function reasonProblem(reason: string) {
  if (!reason) {
    return BOOKS_REFUSED.reason_missing;
  }

  return (reason.match(/./gsu) ?? []).length > BOOKS_REASON_LIMIT
    ? BOOKS_REFUSED.reason_too_long
    : undefined;
}

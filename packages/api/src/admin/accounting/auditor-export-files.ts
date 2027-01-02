import { bookOf, inOrder, keyOf, restrictedAt } from "./auditor-export-book";
import { amount, count, csvFile, flag, text } from "./auditor-export-csv";
import { flatPolicy } from "./auditor-export-policy";

import type { Book, NamedAccount, TrialRow } from "./auditor-export-book";
import type { ExportFile } from "./auditor-export-csv";
import type {
  BankDecision,
  EntryRow,
  ExportedYear,
  LineRow,
  OpenItem,
} from "./auditor-export-rows";

export interface YearPages {
  readonly entries: () => AsyncIterable<readonly EntryRow[]>;
  readonly lines: () => AsyncIterable<readonly LineRow[]>;
  readonly openItems: () => AsyncIterable<readonly OpenItem[]>;
  readonly bankDecisions: () => AsyncIterable<readonly BankDecision[]>;
}

type AccountRow = ExportedYear["accounts"][number];

type AccountChange = ExportedYear["accountChanges"][number];

type FundRow = ExportedYear["funds"][number];

type Statement = ExportedYear["statements"][number];

type PeriodRow = ExportedYear["periods"][number];

type PeriodException = ExportedYear["periodExceptions"][number];

type EvidenceFile = ExportedYear["files"][number];

type Restriction = ExportedYear["restrictions"][number];

type OpeningLine = NonNullable<ExportedYear["opening"]>["lines"][number];

const WITHHELD = "withheld";

const accountColumns = <Row>(of: (row: Row) => NamedAccount) => [
  text<Row>("account_number", (row) => of(row).number),
  text<Row>("account_name", (row) => of(row).name),
  text<Row>("account_id", (row) => of(row).account_id),
];

const fundColumns = <Row>(book: Book, of: (row: Row) => string) => [
  text<Row>("fund_code", (row) => {
    const fund = book.fundOf(of(row));

    return fund.one_worker ? WITHHELD : fund.code;
  }),
  text<Row>("fund_name", (row) => {
    const fund = book.fundOf(of(row));

    return fund.one_worker ? WITHHELD : fund.name;
  }),
  text<Row>("fund_id", of),
];

const personColumns = <Row>(
  book: Book,
  name: string,
  of: (row: Row) => string | null,
) => [
  text<Row>(`${name}_id`, of),
  text<Row>(`${name}_name`, (row) => {
    const person = of(row);

    return person === null ? null : book.nameOf(person);
  }),
];

const monthOf = (periodStart: string) => periodStart.slice(0, 7);

function numbering<Row>(idOf: (row: Row) => string) {
  let number = 0;
  let last: string | null = null;

  return (row: Row) => {
    const id = idOf(row);
    number += id === last ? 0 : 1;
    last = id;

    return { number, row };
  };
}

async function* numbered<Row>(
  pages: AsyncIterable<readonly Row[]>,
  idOf: (row: Row) => string,
) {
  const withNumber = numbering(idOf);

  for await (const rows of pages) {
    yield rows.map((row) => withNumber(row));
  }
}

interface Numbered<Row> {
  readonly number: number;
  readonly row: Row;
}

function moneyFiles(book: Book, pages: YearPages): ExportFile[] {
  return [
    csvFile<TrialRow>(
      "trial-balance.csv",
      "What each account held in each fund. Debits are positive and credits are negative in opening and end. Income and expense accounts start the year at zero. What they held before is in the rows “Results of earlier years”.",
      [
        ...accountColumns<TrialRow>(({ account }) => account),
        text("account_role", ({ account }) => account.role),
        text("account_class", ({ account }) => account.accountClass),
        ...fundColumns<TrialRow>(book, ({ fund_id }) => fund_id),
        text("donor_restriction", (row) => row.donor_restriction),
        amount("opening", (row) => row.opening),
        amount("debits", (row) => row.debits),
        amount("credits", (row) => row.credits),
        amount("end", (row) => row.opening + row.debits - row.credits),
      ],
      () => [book.trialBalance()],
    ),
    csvFile<Numbered<EntryRow>>(
      "entries.csv",
      "Every entry dated in the year. The number is its place in the year by day, time of posting and ID. The amount is the sum of its debits. Asym posts entries that come from a gift, a payout or a fee, after the person in approved_by released them. Asym asks for no second person for an entry made by hand, so approved_by is empty there. returns_entry_id is the entry that this one gives back: a refund that failed, a dispute that was won or called off, a payout that came back, a step that was taken back or a fee that was given back. returned_by_entry_id says the same from the other side, with a space between two IDs.",
      [
        count("entry_number", ({ number }) => number),
        text("entry_id", ({ row }) => row.id),
        text("entry_date", ({ row }) => row.entry_date),
        text("posted_at", ({ row }) => row.posted_at),
        text("origin", ({ row }) => row.origin),
        text("kind", ({ row }) => row.entry_kind),
        amount("amount", ({ row }) => row.amount),
        text("reason", ({ row }) => row.reason),
        text("reference", ({ row }) => row.reference),
        text("source_family", ({ row }) => row.source_family),
        text("source_event", ({ row }) => row.source_event),
        text("source_kind", ({ row }) => row.source_kind),
        text("source_id", ({ row }) => row.source_id),
        count("release_number", ({ row }) => row.release_sequence),
        text("posted_by_id", ({ row }) => row.posted_by),
        text("posted_by_name", ({ row }) =>
          row.posted_by === null ? "Asym" : book.nameOf(row.posted_by),
        ),
        ...personColumns<Numbered<EntryRow>>(
          book,
          "approved_by",
          ({ row }) => row.approved_by,
        ),
        text("correction", ({ row }) => row.correction),
        text("corrects_entry_id", ({ row }) => row.corrects_entry_id),
        text("corrected_by_entry_id", ({ row }) => row.corrected_by_entry_id),
        text("corrected_as", ({ row }) => row.corrected_as),
        text("corrected_on", ({ row }) => row.corrected_on),
        text("returns_entry_id", ({ row }) => row.returns_entry_id),
        text("returned_by_entry_id", ({ row }) => row.returned_by_entry_id),
        count("policy_version", ({ row }) => row.policy_version),
      ],
      () => numbered(pages.entries(), ({ id }) => id),
    ),
    csvFile<Numbered<LineRow>>(
      "lines.csv",
      "Every line of every entry, in the order of entries.csv. Region is where an activity took place. It says “withheld” in a fund that stands for one worker, because it would tell where that person lives. Totals by region are available separately.",
      [
        count("entry_number", ({ number }) => number),
        text("entry_id", ({ row }) => row.entry_id),
        count("line", ({ row }) => row.ordinal),
        text("entry_date", ({ row }) => row.entry_date),
        ...accountColumns<Numbered<LineRow>>(({ row }) =>
          book.accountOf(row.account_id),
        ),
        ...fundColumns<Numbered<LineRow>>(book, ({ row }) => row.fund_id),
        text("donor_restriction", ({ row }) => row.donor_restriction),
        text("restriction_id", ({ row }) => row.restriction_key),
        text("function", ({ row }) => row.expense_function),
        text("region", ({ row }) => row.region),
        amount("debit", ({ row }) => row.debit),
        amount("credit", ({ row }) => row.credit),
      ],
      () => numbered(pages.lines(), ({ entry_id }) => entry_id),
    ),
  ];
}

export const regionFileName = ({ year, close }: ExportedYear) =>
  `regions-${year.starts_on}-to-${year.ends_on}-close-${close.sequence}.csv`;

export const regionFile = (exported: ExportedYear) =>
  csvFile<ExportedYear["regions"][number]>(
    regionFileName(exported),
    "What each region received and spent in the year, for the whole legal entity. No amount is withheld here.",
    [
      text("year_start", () => exported.year.starts_on),
      text("year_end", () => exported.year.ends_on),
      text("region", ({ region }) => region),
      amount("debits", ({ debits }) => debits),
      amount("credits", ({ credits }) => credits),
    ],
    () => [inOrder(exported.regions, ({ region }) => region)],
  );

const FUND_FACTS = [
  "code",
  "name",
  "kind",
  "restriction_class",
  "is_active",
  "one_worker",
] as const;

type FundChange = ExportedYear["fundChanges"][number];

interface FundDifference {
  readonly period_start: string;
  readonly fund_id: string;
  readonly what: "new_fund" | (typeof FUND_FACTS)[number];
  readonly before: string | null;
  readonly after: string | null;
}

const factIn = (
  seen: FundChange["before"] | undefined,
  fact: (typeof FUND_FACTS)[number],
) => {
  const value = seen?.[fact];

  if (value === undefined || value === null) {
    return null;
  }

  if (value === true) {
    return "yes";
  }

  return value === false ? "no" : value;
};

const changesOf = ({ before, after, ...place }: FundChange): FundDifference[] =>
  before === null
    ? [{ ...place, what: "new_fund", before: null, after: null }]
    : FUND_FACTS.flatMap((what) => {
        const was = factIn(before, what);
        const is = factIn(after, what);

        return was === is ? [] : { ...place, what, before: was, after: is };
      });

function listFiles(exported: ExportedYear, book: Book): ExportFile[] {
  const byAccount = <Row extends { account_id: string }>(
    rows: readonly Row[],
    then: (row: Row) => string = () => "",
  ) =>
    inOrder(rows, (row) =>
      keyOf(book.accountOf(row.account_id).number, row.account_id, then(row)),
    );

  return [
    csvFile<AccountRow>(
      "accounts.csv",
      "The chart of accounts when the year was closed.",
      [
        ...accountColumns<AccountRow>((row) => book.accountOf(row.account_id)),
        text("account_role", ({ role }) => role),
        text(
          "account_class",
          (row) => book.accountOf(row.account_id).accountClass,
        ),
        text("retired_at", (row) => row.retired_at),
      ],
      () => [byAccount(exported.accounts)],
    ),
    csvFile<AccountChange>(
      "account-changes.csv",
      "Every change of an account from the start of the year until it was closed. Each row says what the account was after the change. The row of an account that was retired shows it as it was when the year was closed.",
      [
        text("account_id", (row) => row.account_id),
        count("revision", ({ revision }) => revision),
        text("action", ({ action }) => action),
        text("account_number", (row) => row.number),
        text("account_name", ({ name }) => name),
        text("account_role", ({ role }) => role),
        text("reason", ({ reason }) => reason),
        text("applied_at", (row) => row.applied_at),
        ...personColumns<AccountChange>(
          book,
          "applied_by",
          (row) => row.applied_by,
        ),
      ],
      () => [
        byAccount(exported.accountChanges, ({ revision }) =>
          String(revision).padStart(10, "0"),
        ),
      ],
    ),
    csvFile<FundRow>(
      "funds.csv",
      "The funds when the year was closed. Name and code of a fund that stands for one worker are withheld.",
      [
        ...fundColumns<FundRow>(book, (row) => row.fund_id),
        text("fund_type", ({ kind }) => kind),
        text("restriction_class", (row) => row.restriction_class),
        flag("is_active", (row) => row.is_active),
        flag("stands_for_one_worker", (row) => row.one_worker),
      ],
      () => [inOrder(exported.funds, (row) => book.fundPlace(row.fund_id))],
    ),
    csvFile<FundDifference>(
      "fund-changes.csv",
      "What was different about a fund from one closed month to the next.",
      [
        text("month", (row) => monthOf(row.period_start)),
        ...fundColumns<FundDifference>(book, (row) => row.fund_id),
        text("what", ({ what }) => what),
        text("before", ({ before }) => before),
        text("after", ({ after }) => after),
      ],
      () => [
        inOrder(exported.fundChanges.flatMap(changesOf), (row) =>
          keyOf(row.period_start, book.fundPlace(row.fund_id), row.what),
        ),
      ],
    ),
    csvFile<Restriction>(
      "restrictions.csv",
      "What donors restricted, by fund and restriction. Amounts still to be used are positive, and what left is negative, so each row adds up to its end. opened_with_books is what the books started with in this year. purpose says “withheld” for a restriction that was ever in a fund that stands for one worker, in every fund that holds it. Where the ID of such a restriction would give its words away, restriction_id names the first line of the books that has it instead: “line:”, the entry ID and the number of the line.",
      [
        ...fundColumns<Restriction>(book, (row) => row.fund_id),
        text("restriction_id", (row) => row.restriction_key),
        text("purpose", ({ purpose }) => purpose),
        text("ends_by", (row) => row.ends_by),
        text("ends_on", (row) => row.ends_on),
        count("terms_version", (row) => row.terms_version),
        amount("opening", ({ before }) => before),
        amount("opened_with_books", ({ opened }) => opened),
        amount("added", ({ added }) => added),
        amount("released", ({ released }) => released),
        amount("refunded", ({ refunded }) => refunded),
        amount("moved", ({ moved }) => moved),
        amount("other", ({ other }) => other),
        amount("end", restrictedAt),
      ],
      () => [
        inOrder(exported.restrictions, (row) =>
          keyOf(book.fundPlace(row.fund_id), row.restriction_key),
        ),
      ],
    ),
  ];
}

function bankFiles(
  exported: ExportedYear,
  book: Book,
  pages: YearPages,
): ExportFile[] {
  const statements = new Map(
    exported.statements.map((one) => [one.reconciliation_id, one]),
  );

  const statementOf = ({ reconciliation_id }: OpenItem) => {
    const found = statements.get(reconciliation_id);

    if (found === undefined) {
      throw new Error(
        `The year doesn’t hold this statement: ${reconciliation_id}`,
      );
    }

    return found;
  };

  return [
    csvFile<Statement>(
      "bank-statements.csv",
      "Every bank statement of the year that was compared with the books and finished. The balance of the books is the end balance plus what the bank had not shown yet. Asym lets nobody finish a statement while a row of the bank is still open, so open_bank_rows is always 0.",
      [
        text("bank_account", ({ label }) => label),
        text("bank_account_id", (row) => row.bank_account_id),
        ...accountColumns<Statement>((row) => book.accountOf(row.account_id)),
        count("statement_number", ({ number }) => number),
        text("starts_on", ({ figures }) => figures.starts_on),
        text("ends_on", ({ figures }) => figures.end_date),
        amount("start_balance", ({ figures }) => figures.balance_before),
        amount("end_balance", ({ figures }) => figures.closing_balance),
        amount("books_balance", ({ figures }) => figures.book_balance),
        count("open_book_items", ({ figures }) => figures.lines_open),
        amount("open_book_money_in", ({ figures }) => figures.lines_open_in),
        amount("open_book_money_out", ({ figures }) => figures.lines_open_out),
        count("open_bank_rows", ({ figures }) => figures.rows_open),
        amount("open_bank_amount", ({ figures }) => figures.rows_open_total),
        text("finished_at", (row) => row.finished_at),
        ...personColumns<Statement>(
          book,
          "finished_by",
          (row) => row.finished_by,
        ),
        text("reason", ({ reason }) => reason),
        text("reconciliation_id", (row) => row.reconciliation_id),
        text("record_sha256", (row) => row.record_sha256),
      ],
      () => [exported.statements],
    ),
    csvFile<OpenItem>(
      "bank-open-items.csv",
      "What the books held and the bank had not shown yet at the end of each statement. Money in is positive. An item without an entry comes from before the books started.",
      [
        text("bank_account_id", (item) => statementOf(item).bank_account_id),
        count("statement_number", (item) => statementOf(item).number),
        text("item_date", ({ date }) => date),
        text("entry_id", (item) => item.entry_id),
        count("line", ({ ordinal }) => ordinal),
        text("earlier_item_id", (item) => item.open_item_id),
        text("reference", ({ reference }) => reference),
        amount("amount", (item) => item.amount),
      ],
      () => pages.openItems(),
    ),
    csvFile<BankDecision>(
      "bank-decisions.csv",
      "What a person accepted when the bank sent or took back rows of a statement that was already finished, one line for each row of the bank. change says whether the row was added or is gone. statement_id is the bank_statement_id of its file in evidence-files.csv, and row_number is its row in that file, counted from the top. A decision about a statement of an earlier year is in the year it was made in. A statement that was opened and finished again since holds those rows itself, so its earlier decisions are not here.",
      [
        text("bank_account", ({ label }) => label),
        text("bank_account_id", (row) => row.bank_account_id),
        count("statement_number", ({ number }) => number),
        text("reconciliation_id", (row) => row.reconciliation_id),
        count("decision_number", ({ sequence }) => sequence),
        text("change", ({ change }) => change),
        text("statement_id", (row) => row.statement_id),
        count("row_number", (row) => row.row_number),
        text("bank_row_date", (row) => row.bank_date),
        amount("bank_row_amount", (row) => row.amount),
        text("reason", ({ reason }) => reason),
        text("accepted_at", (row) => row.accepted_at),
        ...personColumns<BankDecision>(
          book,
          "accepted_by",
          (row) => row.accepted_by,
        ),
      ],
      () => pages.bankDecisions(),
    ),
  ];
}

function decisionFiles(exported: ExportedYear, book: Book): ExportFile[] {
  const { files } = exported;
  const fileOf = new Map(files.map((file) => [file.file_id, file]));

  const statements = exported.periods.flatMap(
    ({ sequence, period_start, statements: said, cards_text: cards }) =>
      [
        ...said,
        ...(cards === null ? [] : [{ code: "cards", text: cards }]),
      ].map((one) => ({ sequence, period_start, ...one })),
  );

  const policy = exported.policies.flatMap(({ content, ...version }) =>
    flatPolicy(content).map((choice) => ({ ...version, ...choice })),
  );

  return [
    csvFile<PeriodRow>(
      "periods.csv",
      "Every time a month of the year was closed or reopened. The digests are those Asym keeps with a hard close.",
      [
        count("number", ({ sequence }) => sequence),
        text("month", (row) => monthOf(row.period_start)),
        text("from_state", (row) => row.from_state),
        text("to_state", (row) => row.to_state),
        text("changed_at", (row) => row.changed_at),
        ...personColumns<PeriodRow>(
          book,
          "changed_by",
          (row) => row.changed_by,
        ),
        text("reason", ({ reason }) => reason),
        count("entries", (row) => row.entry_count),
        text("entries_sha256", (row) => row.entries_sha256),
        text("chain_sha256", (row) => row.chain_sha256),
        text("record_sha256", (row) => row.record_sha256),
      ],
      () => [exported.periods],
    ),
    csvFile<(typeof statements)[number]>(
      "period-statements.csv",
      "What the person who hard closed a month confirmed. The number is the one in periods.csv.",
      [
        count("number", ({ sequence }) => sequence),
        text("month", (row) => monthOf(row.period_start)),
        text("about", ({ code }) => code),
        text("statement", (row) => row.text),
      ],
      () => [statements],
    ),
    csvFile<PeriodException>(
      "period-exceptions.csv",
      "Bank accounts that were not finished when a month was hard closed, and the reason a person gave. The number is the one in periods.csv.",
      [
        count("number", ({ sequence }) => sequence),
        text("month", (row) => monthOf(row.period_start)),
        ...accountColumns<PeriodException>((row) =>
          book.accountOf(row.account_id),
        ),
        text("status", ({ status }) => status),
        text("reconciled_through", (row) => row.reconciled_through),
        amount("difference", ({ difference }) =>
          difference === "unknown" ? null : difference,
        ),
        flag(
          "difference_is_known",
          ({ difference }) => difference !== "unknown",
        ),
        text("reason", ({ reason }) => reason),
        count("policy_version", (row) => row.policy_version),
      ],
      () => [exported.periodExceptions],
    ),
    csvFile<OpeningLine>(
      "opening.csv",
      "What the books started with, if they started in this year, and what each balance rests on. Debits are positive. purpose says “withheld” for a restriction that was ever in a fund that stands for one worker. closing_balance is what the earlier books said.",
      [
        count("line", ({ line }) => line),
        text("account_number", (row) => row.account_number),
        text("account_name", (row) => row.account_name),
        text("account_role", (row) => row.account_role),
        ...fundColumns<OpeningLine>(book, (row) => row.fund_id),
        amount("closing_balance", (row) => row.closing_balance),
        amount("balance", ({ balance }) => balance),
        text("reason_for_difference", ({ reason }) => reason),
        text("source", ({ source }) => source),
        text("purpose", ({ purpose }) => purpose),
        text("ends_on", (row) => row.ends_on),
        flag("perpetual", ({ perpetual }) => perpetual),
        text("gift_id", (row) => row.gift_id),
        text("gift_reference", (row) => row.gift_reference),
        text("file_id", (row) => row.file_id),
        text("file_name", (row) =>
          row.file_id === null ? null : fileOf.get(row.file_id)?.file_name,
        ),
        text("file_sha256", (row) =>
          row.file_id === null ? null : fileOf.get(row.file_id)?.sha256,
        ),
      ],
      () => [exported.opening?.lines ?? []],
    ),
    csvFile<(typeof policy)[number]>(
      "policy.csv",
      "The accounting policy your organization confirmed, each version in force from the start of the year until it was closed, one choice in each row.",
      [
        text("family", ({ family }) => family),
        count("version", ({ version }) => version),
        text("effective_from", (row) => row.effective_from),
        text("confirmed_at", (row) => row.confirmed_at),
        ...personColumns<(typeof policy)[number]>(
          book,
          "confirmed_by",
          (row) => row.confirmed_by,
        ),
        text("reason", ({ reason }) => reason),
        text("choice", ({ choice }) => choice),
        text("answer", ({ answer }) => answer),
      ],
      () => [policy],
    ),
    csvFile<EvidenceFile>(
      "evidence-files.csv",
      "The files that the books rest on: the evidence of the opening, the bank statements of the year and every bank file that bank-decisions.csv names, whatever its dates. Any other bank file that was withdrawn or replaced before the year was closed is no evidence, so it is not here. The files themselves are in Asym. Compare a file with its SHA-256 to see that it is the same one.",
      [
        text("file_id", (file) => file.file_id),
        text("file_name", (file) => file.file_name),
        text("sha256", (file) => file.sha256),
        text("used_for", (file) => file.used_for),
        text("label", ({ label }) => label),
        text("shows", ({ shows }) => shows),
        text("bank_account_id", (file) => file.bank_account_id),
        text("bank_statement_id", (file) => file.statement_id),
        text("first_date", (file) => file.first_date),
        text("last_date", (file) => file.last_date),
      ],
      () => [files],
    ),
  ];
}

export function exportFiles(
  exported: ExportedYear,
  pages: YearPages,
): ExportFile[] {
  const book = bookOf(exported);

  return [
    ...moneyFiles(book, pages),
    ...listFiles(exported, book),
    ...bankFiles(exported, book, pages),
    ...decisionFiles(exported, book),
  ];
}

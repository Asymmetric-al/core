import { z } from "zod";

import { jsonAmount, jsonList, jsonRecord, jsonText } from "./journal-amounts";
import { checkAccount } from "./journal-books";
import { compileJournals } from "./journal-compiler";
import { journalReleaseSchema, quickBooksMappingSchema } from "./journal-input";
import { QUICKBOOKS_LIMITS } from "./journal-limits";
import { centsSchema, readingOf } from "./journal-reading";

import type { Json } from "@asym/database/types";
import type { DraftJournal, DraftLine, ProviderRules } from "./journal-draft";
import type { JournalOutcome, JournalReading } from "./journal-entry";
import type {
  JournalRelease,
  ProviderAccount,
  QuickBooksMapping,
} from "./journal-input";

const BANK = "Bank";

const NOT_IN_JOURNALS: ReadonlySet<string> = new Set([
  BANK,
  "Accounts Receivable",
  "Accounts Payable",
]);

const UNITED_STATES: ReadonlySet<string> = new Set(["US", "USA"]);

const isAllowed = ({ type }: ProviderAccount) => !NOT_IN_JOURNALS.has(type);

const jsonReference = (value: string) => jsonRecord({ value: jsonText(value) });

const lineBody = ({
  account,
  cents,
  description,
  dimensions,
  side,
}: DraftLine) => {
  const [fundClass] = dimensions;

  return jsonRecord({
    Description: jsonText(description),
    Amount: jsonAmount(cents),
    DetailType: jsonText("JournalEntryLineDetail"),
    JournalEntryLineDetail: jsonRecord({
      PostingType: jsonText(side === "debit" ? "Debit" : "Credit"),
      AccountRef: jsonReference(account.id),
      ClassRef: fundClass === undefined ? null : jsonReference(fundClass.id),
    }),
  });
};

const writerFor =
  ({ currency, multicurrency }: QuickBooksMapping) =>
  ({ date, lines, link, reference, sequence, title }: DraftJournal) => ({
    lookup: reference,
    body: jsonRecord({
      TxnDate: jsonText(date),
      DocNumber: jsonText(reference),
      PrivateNote: jsonText(`${title}. Asym release ${sequence}. ${link}`),
      CurrencyRef: multicurrency ? jsonReference(currency.toUpperCase()) : null,
      Line: jsonList(lines.map((line) => lineBody(line))),
    }),
  });

const rulesFor = (mapping: QuickBooksMapping): ProviderRules => ({
  provider: "quickbooks",
  linesPerJournal: QUICKBOOKS_LIMITS.lines.max,
  descriptionLength: QUICKBOOKS_LIMITS.description.max,
  dimensionsPerLine: 1,
  stripeBalanceByFund: false,
  currencyStated: mapping.multicurrency,
  linesAddedByProvider: null,
  isAllowed,
  checkSetup: (report) => {
    if (!UNITED_STATES.has(mapping.country.toUpperCase())) {
      report("country_not_supported");
    }
  },
  bankFor: (destinationId, report) => {
    const subject = destinationId === null ? {} : { destinationId };

    const banks = mapping.banks.filter(
      (bank) => bank.destinationId === destinationId,
    );

    const [bank] = banks;

    if (bank === undefined || banks.length > 1) {
      report("bank_account_missing", subject);

      return null;
    }

    if (bank.account.type !== BANK) {
      report("bank_account_expected", {
        ...subject,
        accountId: bank.account.id,
      });
    }

    checkAccount(bank.account, mapping.currency, report);

    return bank.account;
  },
  dimensionKey: ({ id }) => `class:${id}`.toLowerCase(),
  write: writerFor(mapping),
});

export const compileQuickBooksJournals = (
  release: JournalRelease,
  mapping: QuickBooksMapping,
): JournalOutcome => {
  const chosen = quickBooksMappingSchema.parse(mapping);

  return compileJournals(
    journalReleaseSchema.parse(release),
    chosen,
    rulesFor(chosen),
  );
};

const reference = z.object({ value: z.string() });

const lineRow = z
  .object({
    Amount: centsSchema,
    JournalEntryLineDetail: z.object({
      PostingType: z.enum(["Debit", "Credit"]),
      AccountRef: reference.nullish(),
      ClassRef: reference.nullish(),
      DepartmentRef: reference.nullish(),
    }),
  })
  .transform(({ Amount: cents, JournalEntryLineDetail: detail }) => ({
    side:
      detail.PostingType === "Debit" ? ("debit" as const) : ("credit" as const),
    accountId: detail.AccountRef?.value.toLowerCase() ?? null,
    dimensions: [
      ...(detail.ClassRef ? [`class:${detail.ClassRef.value}`] : []),
      ...(detail.DepartmentRef
        ? [`location:${detail.DepartmentRef.value}`]
        : []),
    ].map((key) => key.toLowerCase()),
    cents,
  }));

const journalRow = z
  .object({
    Id: z.string(),
    SyncToken: z.string(),
    TxnDate: z.iso.date(),
    DocNumber: z.string().nullish(),
    CurrencyRef: reference.nullish(),
    TxnTaxDetail: z.object({ TotalTax: centsSchema.nullish() }).nullish(),
    status: z.string().nullish(),
    Line: z.array(lineRow),
  })
  .transform((row) => ({
    id: row.Id,
    revision: row.SyncToken,
    reference: row.DocNumber ?? null,
    date: row.TxnDate,
    currency: row.CurrencyRef?.value ?? null,
    status: row.status?.toLowerCase() === "deleted" ? "deleted" : "posted",
    taxCents: Math.abs(row.TxnTaxDetail?.TotalTax ?? 0),
    lines: row.Line,
  }));

export const readQuickBooksJournal = (answer: Json): JournalReading =>
  readingOf(journalRow.safeParse(answer));

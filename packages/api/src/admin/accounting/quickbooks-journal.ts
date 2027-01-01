import { z } from "zod";

import { jsonAmount, jsonList, jsonRecord, jsonText } from "./journal-amounts";
import { checkAccount } from "./journal-books";
import { compileJournals } from "./journal-compiler";
import {
  STRIPE_BALANCE,
  journalReleaseSchema,
  quickBooksMappingSchema,
} from "./journal-input";
import { QUICKBOOKS_LIMITS } from "./journal-limits";
import { NO_TAX, centsSchema, readingOf, textIn } from "./journal-reading";
import { movedWords } from "./journal-words";

import type { Json } from "@asym/database/types";
import type { DraftJournal, DraftLine, ProviderRules } from "./journal-draft";
import type { JournalOutcome, JournalReading } from "./journal-entry";
import type { JournalRelease, QuickBooksMapping } from "./journal-input";

const BANK = "Bank";

const NOT_IN_JOURNALS: ReadonlySet<string> = new Set([
  BANK,
  "Accounts Receivable",
  "Accounts Payable",
]);

const accountProblems: ProviderRules["accountProblems"] = ({ type }, role) => {
  if (NOT_IN_JOURNALS.has(type)) {
    return ["account_not_allowed"];
  }

  return role === STRIPE_BALANCE && type !== "Other Current Asset"
    ? ["stripe_balance_not_current_asset"]
    : [];
};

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
  ({ date, lines, link, reference, sequence, title, moved }: DraftJournal) => {
    const note = `${title}. Asym release ${sequence}. `;

    const words = movedWords(
      moved,
      QUICKBOOKS_LIMITS.note.max - note.length - link.length - 2,
    );

    return {
      lookup: reference,
      body: jsonRecord({
        TxnDate: jsonText(date),
        DocNumber: jsonText(reference),
        PrivateNote: jsonText(
          `${note}${words === null ? "" : `${words}. `}${link}`,
        ),
        CurrencyRef: multicurrency
          ? jsonReference(currency.toUpperCase())
          : null,
        Line: jsonList(lines.map((line) => lineBody(line))),
      }),
    };
  };

const rulesFor = (mapping: QuickBooksMapping): ProviderRules => ({
  provider: "quickbooks",
  linesPerJournal: QUICKBOOKS_LIMITS.lines.max,
  descriptionLength: QUICKBOOKS_LIMITS.description.max,
  dimensionsPerLine: 1,
  stripeBalanceByFund: false,
  currencyStated: mapping.multicurrency,
  linesAddedByProvider: null,
  accountProblems,
  isNamed: () => true,
  bankAccounts: mapping.banks.map(({ account }) => account),
  countryProblem: (country) =>
    country === "US" ? null : "country_not_supported",
  bankFor: ({ destinationId, factId }, report) => {
    if (destinationId === null) {
      report("payout_without_destination", { factId });

      return null;
    }

    const subject = { destinationId };

    const banks = mapping.banks.filter(
      (bank) => bank.destinationId === destinationId,
    );

    const [bank] = banks;

    if (bank === undefined || banks.length > 1) {
      report(
        bank === undefined ? "bank_account_missing" : "bank_account_ambiguous",
        subject,
      );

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

const moneyRow = z
  .object({
    DetailType: z.literal("JournalEntryLineDetail"),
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

const textRow = z
  .object({ DetailType: z.literal("DescriptionOnly") })
  .transform(() => null);

const lineRow = z.discriminatedUnion("DetailType", [moneyRow, textRow]);

const deletedRow = z.object({ Id: z.string(), status: z.literal("Deleted") });

const journalRow = z
  .object({
    Id: z.string(),
    SyncToken: z.string(),
    TxnDate: z.iso.date(),
    DocNumber: z.string().nullish(),
    PrivateNote: z.string().nullish(),
    CurrencyRef: reference.nullish(),
    TxnTaxDetail: z.object({ TotalTax: centsSchema.nullish() }).nullish(),
    Line: z.array(lineRow),
  })
  .transform((row) => ({
    id: row.Id,
    revision: row.SyncToken,
    reference: row.DocNumber ?? null,
    link: row.PrivateNote ?? null,
    date: row.TxnDate,
    currency: row.CurrencyRef?.value ?? null,
    status: "posted",
    taxCents: Math.abs(row.TxnTaxDetail?.TotalTax ?? 0),
    cashBasis: "shown" as const,
    lineAmounts: NO_TAX,
    lines: row.Line.filter((line) => line !== null),
  }));

export const readQuickBooksJournal = (answer: Json): JournalReading => {
  const deleted = deletedRow.safeParse(answer);

  return deleted.success
    ? { state: "deleted", id: deleted.data.Id }
    : readingOf(journalRow.safeParse(answer), {
        id: textIn(answer, "Id"),
        reference: textIn(answer, "DocNumber"),
        link: textIn(answer, "PrivateNote"),
        revision: textIn(answer, "SyncToken"),
      });
};

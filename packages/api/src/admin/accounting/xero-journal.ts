import { z } from "zod";

import { jsonAmount, jsonList, jsonRecord, jsonText } from "./journal-amounts";
import { compileJournals } from "./journal-compiler";
import { journalReleaseSchema, xeroMappingSchema } from "./journal-input";
import { XERO_LIMITS } from "./journal-limits";
import { centsSchema, readingOf } from "./journal-reading";

import type { Json } from "@asym/database/types";
import type { DraftJournal, DraftLine, ProviderRules } from "./journal-draft";
import type { JournalOutcome, JournalReading } from "./journal-entry";
import type {
  JournalRelease,
  ProviderAccount,
  XeroMapping,
} from "./journal-input";

const NOT_IN_JOURNALS: ReadonlySet<string> = new Set([
  "DEBTORS",
  "CREDITORS",
  "RETAINEDEARNINGS",
  "TRACKINGTRANSFERS",
]);

const isAllowed = ({ systemAccount, type }: ProviderAccount) =>
  type !== "BANK" && !NOT_IN_JOURNALS.has(systemAccount ?? "");

const trackingBody = ({ categoryId, id }: DraftLine["dimensions"][number]) =>
  jsonRecord({
    TrackingCategoryID: categoryId === null ? null : jsonText(categoryId),
    TrackingOptionID: jsonText(id),
  });

const lineBody = ({
  account,
  cents,
  description,
  dimensions,
  side,
}: DraftLine) =>
  jsonRecord({
    LineAmount: jsonAmount(side === "debit" ? cents : -cents),
    AccountCode: jsonText(account.code ?? ""),
    Description: jsonText(description),
    TaxType: jsonText("NONE"),
    Tracking:
      dimensions.length === 0
        ? null
        : jsonList(dimensions.map((dimension) => trackingBody(dimension))),
  });

const write = ({
  date,
  lines,
  link,
  reference,
  sequence,
  title,
}: DraftJournal) => {
  const narration = `${reference} ${title}. Asym release ${sequence}`;

  return {
    lookup: narration,
    body: jsonRecord({
      ManualJournals: jsonList([
        jsonRecord({
          Narration: jsonText(narration),
          Date: jsonText(date),
          Status: jsonText("POSTED"),
          LineAmountTypes: jsonText("NoTax"),
          ShowOnCashBasisReports: jsonText(true),
          Url: jsonText(link),
          JournalLines: jsonList(lines.map((line) => lineBody(line))),
        }),
      ]),
    }),
  };
};

const trackingKey = (categoryId: string | null, optionId: string) =>
  `${categoryId ?? ""}:${optionId}`.toLowerCase();

const rulesFor = (mapping: XeroMapping): ProviderRules => ({
  provider: "xero",
  linesPerJournal: XERO_LIMITS.lines.max,
  descriptionLength: XERO_LIMITS.description.max,
  dimensionsPerLine: XERO_LIMITS.trackingPerLine.max,
  stripeBalanceByFund: mapping.fundsAre === "dimensions",
  currencyStated: true,
  linesAddedByProvider:
    mapping.trackingTransfersAccountId?.toLowerCase() ?? null,
  isAllowed,
  checkSetup: (report) => {
    for (const { account, role } of mapping.accounts) {
      if (account.code === null || account.code.trim() === "") {
        report("account_code_missing", { role, accountId: account.id });
      }
    }
  },
  bankFor: null,
  dimensionKey: ({ categoryId, id }) => trackingKey(categoryId, id),
  write,
});

export const compileXeroJournals = (
  release: JournalRelease,
  mapping: XeroMapping,
): JournalOutcome => {
  const chosen = xeroMappingSchema.parse(mapping);

  return compileJournals(
    journalReleaseSchema.parse(release),
    chosen,
    rulesFor(chosen),
  );
};

const MICROSOFT_DATE = /^\/Date\((?<since>-?\d{1,15})(?:[+-]\d{4})?\)\/$/u;

const PLAIN_DATE = /^(?<day>\d{4}-\d{2}-\d{2})(?:T00:00:00)?$/u;

const daySchema = z
  .string()
  .transform((text) => {
    const since = MICROSOFT_DATE.exec(text)?.groups?.since;

    return since === undefined
      ? PLAIN_DATE.exec(text)?.groups?.day
      : new Date(Number(since)).toISOString().slice(0, 10);
  })
  .pipe(z.iso.date());

const trackingRow = z
  .object({ TrackingCategoryID: z.string(), TrackingOptionID: z.string() })
  .transform((row) =>
    trackingKey(row.TrackingCategoryID, row.TrackingOptionID),
  );

const lineRow = z
  .object({
    LineAmount: centsSchema,
    AccountID: z.string(),
    TaxAmount: centsSchema.nullish(),
    Tracking: z.array(trackingRow).nullish(),
  })
  .transform((row) => ({
    taxCents: Math.abs(row.TaxAmount ?? 0),
    line: {
      side: row.LineAmount < 0 ? ("credit" as const) : ("debit" as const),
      accountId: row.AccountID.toLowerCase(),
      dimensions: (row.Tracking ?? []).sort(),
      cents: Math.abs(row.LineAmount),
    },
  }));

const journalRow = z.object({
  ManualJournalID: z.string(),
  UpdatedDateUTC: z.string().nullish(),
  Narration: z.string().nullish(),
  Date: daySchema,
  Status: z.string(),
  JournalLines: z.array(lineRow),
});

export const readXeroJournal = (
  answer: Json,
  { currency }: { readonly currency: string },
): JournalReading =>
  readingOf(
    journalRow
      .transform((row) => ({
        id: row.ManualJournalID.toLowerCase(),
        revision: row.UpdatedDateUTC ?? null,
        reference: row.Narration ?? null,
        date: row.Date,
        currency,
        status: row.Status.toLowerCase(),
        taxCents: row.JournalLines.reduce(
          (sum, { taxCents }) => sum + taxCents,
          0,
        ),
        lines: row.JournalLines.map(({ line }) => line),
      }))
      .safeParse(answer),
  );

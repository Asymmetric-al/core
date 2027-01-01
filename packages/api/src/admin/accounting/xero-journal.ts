import { z } from "zod";

import { jsonAmount, jsonList, jsonRecord, jsonText } from "./journal-amounts";
import { compileJournals } from "./journal-compiler";
import {
  STRIPE_BALANCE,
  journalReleaseSchema,
  xeroMappingSchema,
} from "./journal-input";
import { XERO_LIMITS } from "./journal-limits";
import { centsSchema, readingOf, textIn } from "./journal-reading";
import { movedWords } from "./journal-words";

import type { Json } from "@asym/database/types";
import type { DraftJournal, DraftLine, ProviderRules } from "./journal-draft";
import type { JournalOutcome, JournalReading } from "./journal-entry";
import type { JournalRelease, XeroMapping } from "./journal-input";

const NOT_IN_JOURNALS: ReadonlySet<string> = new Set([
  "DEBTORS",
  "CREDITORS",
  "RETAINEDEARNINGS",
  "TRACKINGTRANSFERS",
]);

const accountProblems: ProviderRules["accountProblems"] = (
  { code, systemAccount, type },
  role,
) => {
  if (type === "BANK" || NOT_IN_JOURNALS.has(systemAccount ?? "")) {
    return ["account_not_allowed"];
  }

  return [
    ...(role === STRIPE_BALANCE && type !== "CURRENT"
      ? ["stripe_balance_not_current_asset" as const]
      : []),
    ...(code === null || code.trim() === ""
      ? ["account_code_missing" as const]
      : []),
  ];
};

const isGiven = (text: string | null) => text !== null && text.trim() !== "";

const trackingBody = ({
  categoryName,
  name,
}: DraftLine["dimensions"][number]) =>
  jsonRecord({
    Name: jsonText(categoryName ?? ""),
    Option: jsonText(name ?? ""),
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
  moved,
}: DraftJournal) => {
  const text = `${reference} ${title}. Asym release ${sequence}`;

  const words = movedWords(moved, XERO_LIMITS.narration.max - text.length - 2);

  const narration = words === null ? text : `${text}. ${words}`;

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
  accountProblems,
  isNamed: ({ categoryId, categoryName, name }) =>
    [categoryId, categoryName, name].every((text) => isGiven(text)),
  bankAccounts: [],
  countryProblem: (country) => (country === "AU" ? "country_not_tried" : null),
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

const NO_JOURNAL = /^[0-]*$/u;

const WITHOUT_LINES: ReadonlySet<string> = new Set(["VOIDED", "DELETED"]);

const LEAST_LINES = 2;

const journalRow = z
  .object({
    ManualJournalID: z.string().refine((given) => !NO_JOURNAL.test(given)),
    StatusAttributeString: z
      .string()
      .nullish()
      .refine((given) => given?.toUpperCase() !== "ERROR"),
    ValidationErrors: z.array(z.json()).max(0).nullish(),
    ShowOnCashBasisReports: z.boolean().nullish(),
    LineAmountTypes: z.string().nullish(),
    UpdatedDateUTC: z.string().nullish(),
    Narration: z.string().nullish(),
    Url: z.string().nullish(),
    Date: daySchema,
    Status: z.string(),
    JournalLines: z
      .array(lineRow)
      .nullish()
      .transform((lines) => lines ?? []),
  })
  .refine(
    ({ JournalLines, Status }) =>
      JournalLines.length >= LEAST_LINES ||
      WITHOUT_LINES.has(Status.toUpperCase()),
    { path: ["JournalLines"] },
  );

export const readXeroJournal = (
  answer: Json,
  { currency }: { readonly currency: string },
): JournalReading => {
  const id = textIn(answer, "ManualJournalID");

  return readingOf(
    journalRow
      .transform((row) => ({
        id: row.ManualJournalID.toLowerCase(),
        revision: row.UpdatedDateUTC ?? null,
        reference: row.Narration ?? null,
        link: row.Url ?? null,
        date: row.Date,
        currency,
        status: row.Status.toLowerCase(),
        taxCents: row.JournalLines.reduce(
          (sum, { taxCents }) => sum + taxCents,
          0,
        ),
        cashBasis:
          row.ShowOnCashBasisReports === false
            ? ("hidden" as const)
            : ("shown" as const),
        lineAmounts: row.LineAmountTypes?.toLowerCase() ?? "",
        lines: row.JournalLines.map(({ line }) => line),
      }))
      .safeParse(answer),
    {
      id: id === null || NO_JOURNAL.test(id) ? null : id.toLowerCase(),
      reference: textIn(answer, "Narration"),
      link: textIn(answer, "Url"),
      revision: textIn(answer, "UpdatedDateUTC"),
    },
  );
};

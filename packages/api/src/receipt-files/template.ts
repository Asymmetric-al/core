import { z } from "zod";

import {
  RECEIPT_DISCLOSURE_WORDING,
  isInKind,
  receiptLineStatementSchema,
  receiptStatementSentences,
} from "./disclosure-wording";
import { HIDDEN_WORKER_FUND_NAME } from "../admin/contribution-operations/worker-public-names";
import { SHARED_NO_FUND_LABEL } from "../admin/contribution-shared/fund-display";
import { PROCESSING_FEE_NAME } from "../donate/fee-policy";
import { formatMoney } from "../money";

import type { Json } from "@asym/database/types";

export const receiptFileLineSchema = z.object({
  line_number: z.number().int(),
  amount_cents: z.number().int(),
  kind: z.enum(["worker", "organization", "fee"]),
  name: z.string().nullable(),
  restriction_class: z.string().nullable(),
  statement: receiptLineStatementSchema.optional(),
});

export const receiptFileFactsSchema = z.object({
  receipt_number: z.number().int().positive(),
  facts_version: z.number().int().positive(),
  fact_reason: z.string().min(1),
  donor_legal_name: z.string().min(1),
  donor_address: z.record(z.string(), z.json()).nullable(),
  issuer_legal_name: z.string().min(1),
  issuer_country_code: z.string().min(1),
  issuer_tax_id: z.string().min(1),
  currency: z.string().regex(/^[a-z]{3}$/),
  gift_date: z.string().min(1),
  total_amount_cents: z.number().int(),
  tax_deductible_amount_cents: z.number().int(),
  issued_at: z.string().min(1),
});

export const receiptFileInputSchema = z.object({
  facts: receiptFileFactsSchema,
  lines: z.array(receiptFileLineSchema),
  replacesPrior: z.boolean().optional(),
  followsReceipt: z.boolean().optional(),
});

export type ReceiptFileLine = z.infer<typeof receiptFileLineSchema>;

export type ReceiptFileInput = z.infer<typeof receiptFileInputSchema>;

export interface ReceiptFileHtml {
  html: string;
  title: string;
}

export type ReceiptFileTemplate = (input: ReceiptFileInput) => ReceiptFileHtml;

export const RESTRICTION_PHRASES = {
  unrestricted: "For the organization's general work",
  purpose_restricted: "Restricted to this purpose",
} as const;

function restrictionPhrase(value: string | null): string | undefined {
  if (value === null) {
    return undefined;
  }

  switch (value) {
    case "unrestricted": {
      return RESTRICTION_PHRASES.unrestricted;
    }

    case "purpose_restricted": {
      return RESTRICTION_PHRASES.purpose_restricted;
    }

    default: {
      return undefined;
    }
  }
}

function reasonHeading(reason: string): string {
  switch (reason) {
    case "correction": {
      return "Corrected receipt";
    }

    case "refund": {
      return "Receipt after a refund";
    }

    case "dispute": {
      return "Receipt after a dispute";
    }

    case "void": {
      return "Voided receipt";
    }

    default: {
      return "Gift receipt";
    }
  }
}

const REPLACES_PRIOR_SENTENCE =
  "This receipt replaces any earlier receipt for this gift.";

const ADDRESS_KEYS = [
  ["line1", "address_line1", "street", "street1"],
  ["line2", "address_line2", "street2"],
  ["city", "locality"],
  ["state", "region", "province"],
  ["postal_code", "postalCode", "zip"],
  ["country", "country_code"],
] as const;

function isString(value: Json | undefined): value is string {
  return typeof value === "string";
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatDate(value: string) {
  const parsed = new Date(value);

  if (Number.isNaN(parsed.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(parsed);
}

function addressText(address: Record<string, Json> | null): string[] {
  if (!address) {
    return [];
  }

  const pick = (keys: readonly string[]) => {
    for (const key of keys) {
      const value = address[key];

      if (isString(value) && value.trim()) {
        return value.trim();
      }
    }

    return null;
  };

  const [line1, line2, city, state, postal, country] = ADDRESS_KEYS.map(pick);

  const locality = [city, [state, postal].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");

  return [line1, line2, locality, country].filter(
    (part): part is string => typeof part === "string" && part.length > 0,
  );
}

export function receiptFileLineName(line: ReceiptFileLine): string {
  const name = line.name?.trim() ? line.name.trim() : null;

  if (line.kind === "worker") {
    return name ?? HIDDEN_WORKER_FUND_NAME;
  }

  if (line.kind === "fee") {
    return PROCESSING_FEE_NAME;
  }

  return name ?? SHARED_NO_FUND_LABEL;
}

interface ReceiptAmounts {
  line: (line: ReceiptFileLine) => string;
  gift: string;
  deductible: string;
  disclosure: string;
}

function plainAmounts({ facts }: ReceiptFileInput): ReceiptAmounts {
  const money = (cents: number) => formatMoney(cents, facts.currency, "en-US");

  return {
    line: (line) => money(line.amount_cents),
    gift: money(facts.total_amount_cents),
    deductible: money(facts.tax_deductible_amount_cents),
    disclosure: "",
  };
}

function receiptHtml(
  input: ReceiptFileInput,
  heading: string,
  subtitle: string,
  amounts = plainAmounts(input),
): ReceiptFileHtml {
  const { facts } = input;
  const title = `${heading} ${facts.receipt_number}`;

  const address = addressText(facts.donor_address)
    .map((part) => `<br />${escapeHtml(part)}`)
    .join("");

  const rows = [...input.lines]
    .sort((a, b) => a.line_number - b.line_number)
    .map((line) => {
      const phrase =
        line.kind === "organization"
          ? restrictionPhrase(line.restriction_class)
          : undefined;

      const note = phrase
        ? `<div class="phrase">${escapeHtml(phrase)}</div>`
        : "";

      return `<tr><td>${escapeHtml(receiptFileLineName(line))}${note}</td><td class="amount">${escapeHtml(amounts.line(line))}</td></tr>`;
    })
    .join("\n        ");

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(title)}</title>
    <style>
      @page { size: letter; margin: 1in; }
      body { font-family: Helvetica, Arial, sans-serif; color: #111111; font-size: 12pt; }
      h1 { font-size: 20pt; margin: 0 0 4pt; }
      .subtitle { color: #444444; margin: 0 0 16pt; }
      dl { margin: 0 0 16pt; }
      dt { font-weight: bold; }
      dd { margin: 0 0 8pt; }
      table { width: 100%; border-collapse: collapse; margin: 0 0 16pt; }
      th, td { border: 1pt solid #cccccc; padding: 6pt 8pt; text-align: left; vertical-align: top; }
      th { background: #f3f3f3; }
      td.amount, th.amount { text-align: right; }
      .phrase { color: #444444; font-size: 10pt; }
    </style>
  </head>
  <body>
    <h1>${escapeHtml(heading)}</h1>
    ${subtitle}
    <dl>
      <dt>Issued by</dt>
      <dd>${escapeHtml(facts.issuer_legal_name)}<br />Tax ID ${escapeHtml(facts.issuer_tax_id)}</dd>
      <dt>Receipt number</dt>
      <dd>${escapeHtml(String(facts.receipt_number))}</dd>
      <dt>Donor</dt>
      <dd>${escapeHtml(facts.donor_legal_name)}${address}</dd>
      <dt>Gift date</dt>
      <dd>${escapeHtml(formatDate(facts.gift_date))}</dd>
      <dt>Issued</dt>
      <dd>${escapeHtml(formatDate(facts.issued_at))}</dd>
    </dl>
    <table>
      <thead>
        <tr><th>Designation</th><th class="amount">Amount</th></tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>
    <dl>
      <dt>Gift amount</dt>
      <dd>${escapeHtml(amounts.gift)}</dd>
      <dt>Tax-deductible amount</dt>
      <dd>${escapeHtml(amounts.deductible)}</dd>
    </dl>${amounts.disclosure}
  </body>
</html>`;

  return { html, title };
}

function buildReceiptFileV1(input: ReceiptFileInput): ReceiptFileHtml {
  const { facts } = input;

  return receiptHtml(
    input,
    reasonHeading(facts.fact_reason),
    facts.facts_version > 1
      ? `<p class="subtitle">Version ${facts.facts_version}. ${REPLACES_PRIOR_SENTENCE}</p>`
      : "",
  );
}

function statedAmounts(input: ReceiptFileInput): ReceiptAmounts {
  const { facts } = input;
  const plain = plainAmounts(input);
  const money = (cents: number) => formatMoney(cents, facts.currency, "en-US");

  const stated = [...input.lines]
    .sort((a, b) => a.line_number - b.line_number)
    .map((line) => {
      if (!line.statement) {
        throw new Error("This receipt layout needs the answer of every line.");
      }

      return {
        name: receiptFileLineName(line),
        amountCents: line.amount_cents,
        statement: line.statement,
      };
    });

  const valued = stated.filter((line) => !isInKind(line.statement));

  const hasInKind = valued.length < stated.length;

  const isOnlyInKind =
    hasInKind && !valued.some((line) => line.amountCents > 0);

  const sentences = receiptStatementSentences(stated, money).map(
    (sentence) => `<dd>${escapeHtml(sentence)}</dd>`,
  );

  if (isOnlyInKind) {
    plain.gift = RECEIPT_DISCLOSURE_WORDING.notValued;
    plain.deductible = RECEIPT_DISCLOSURE_WORDING.notValued;
  } else if (hasInKind) {
    plain.gift = money(valued.reduce((sum, line) => sum + line.amountCents, 0));
  }

  return {
    line: (line) =>
      line.statement && isInKind(line.statement)
        ? RECEIPT_DISCLOSURE_WORDING.notValued
        : plain.line(line),
    gift: plain.gift,
    deductible: plain.deductible,
    disclosure:
      sentences.length > 0
        ? `
    <dl>
      <dt>${escapeHtml(RECEIPT_DISCLOSURE_WORDING.heading)}</dt>
      ${sentences.join("\n      ")}
    </dl>`
        : "",
  };
}

function reissuedReceiptHtml(
  input: ReceiptFileInput,
  heading: string,
  amounts?: ReceiptAmounts,
): ReceiptFileHtml {
  const { facts } = input;

  if (facts.fact_reason === "void") {
    throw new Error("A reissue layout never renders a void receipt version.");
  }

  const number = `<p class="subtitle">Receipt #${escapeHtml(String(facts.receipt_number))} · Version ${escapeHtml(String(facts.facts_version))}</p>`;

  const replaces = input.replacesPrior
    ? `\n    <p class="subtitle">${REPLACES_PRIOR_SENTENCE}</p>`
    : "";

  return receiptHtml(input, heading, `${number}${replaces}`, amounts);
}

function buildReceiptFileV2(input: ReceiptFileInput): ReceiptFileHtml {
  return reissuedReceiptHtml(input, reasonHeading(input.facts.fact_reason));
}

function buildReceiptFileV3(input: ReceiptFileInput): ReceiptFileHtml {
  return receiptHtml(input, "Gift receipt", "", statedAmounts(input));
}

function buildReceiptFileV4(input: ReceiptFileInput): ReceiptFileHtml {
  const { fact_reason: reason } = input.facts;

  return reissuedReceiptHtml(
    input,
    reason === "correction" && !input.followsReceipt
      ? "Gift receipt"
      : reasonHeading(reason),
    statedAmounts(input),
  );
}

const TEMPLATES: ReadonlyMap<number, ReceiptFileTemplate> = new Map([
  [1, buildReceiptFileV1],
  [2, buildReceiptFileV2],
  [3, buildReceiptFileV3],
  [4, buildReceiptFileV4],
]);

export const RECEIPT_FILE_HIGHEST_TEMPLATE = Math.max(...TEMPLATES.keys());

export function receiptFileTemplate(
  version: number,
): ReceiptFileTemplate | null {
  return TEMPLATES.get(version) ?? null;
}

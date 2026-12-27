import type { Json } from "@asym/database/types";
import { z } from "zod";

const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  .toLowerCase();

const digest = z.string().regex(/^[0-9a-f]{64}$/);

const HIDDEN_CHARACTER = /[^\P{Cc}\t\r\n]|[\p{Bidi_Control}\u2028\u2029]/u;

const words = (max: number) =>
  z
    .string()
    .max(max)
    .refine((text) => text.trim() !== "" && !HIDDEN_CHARACTER.test(text));

const savedTerms = z
  .object({ fund_id: uuid, name: words(300), text: words(2000), digest })
  .transform(({ fund_id: fundId, name, text, digest: of }) => ({
    fundId,
    name,
    text,
    digest: of,
  }));

export type FundTerms = z.output<typeof savedTerms>;

const savedList = z.array(savedTerms).catch([]);

export const fundTermsOf = (value: Json | undefined): FundTerms[] =>
  savedList.parse(value);

const savedText = z
  .string()
  .transform((text, context) => {
    try {
      return z.json().parse(JSON.parse(text));
    } catch {
      context.addIssue("not_json");

      return z.NEVER;
    }
  })
  .catch([])
  .pipe(savedList);

export const termsChanged = (details: string | null | undefined) =>
  Response.json(
    { error: "terms_changed", fundTerms: savedText.parse(details) },
    { status: 409 },
  );

export const shownFundTermsSchema = z
  .array(z.object({ fundId: uuid, digest }))
  .max(99)
  .optional()
  .catch(undefined);

export const shownTermsContact = (
  shown: z.output<typeof shownFundTermsSchema>,
) =>
  shown !== undefined && shown.length > 0
    ? {
        shown_terms: Object.fromEntries(
          shown.map((terms) => [terms.fundId, terms.digest]),
        ),
      }
    : {};

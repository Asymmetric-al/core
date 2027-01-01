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

const savedFundTerms = z
  .object({ fund_id: uuid, name: words(300), text: words(2000), digest })
  .transform(({ fund_id: fundId, name, text, digest: of }) => ({
    fundId,
    name,
    text,
    digest: of,
  }));

const lines = z.array(z.int().min(1).max(99)).min(1).max(99);

const savedMissionaryTerms = z.object({
  missionary: z.literal(true),
  text: words(2000),
  digest,
  lines,
});

const savedTerms = z.union([savedFundTerms, savedMissionaryTerms]);

export type CheckoutTerms = z.output<typeof savedTerms>;

const savedList = z.array(savedTerms).catch([]);

export const fundTermsOf = (value: Json | undefined): CheckoutTerms[] =>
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

export const shownTermsFields = {
  fundTerms: z
    .array(z.object({ fundId: uuid, digest }))
    .max(99)
    .optional()
    .catch(undefined),
  missionaryTerms: z.object({ digest, lines }).optional().catch(undefined),
};

export type ShownTerms = {
  [Name in keyof typeof shownTermsFields]?: z.output<
    (typeof shownTermsFields)[Name]
  >;
};

export const shownTermsContact = ({
  fundTerms = [],
  missionaryTerms,
}: ShownTerms) =>
  fundTerms.length > 0 || missionaryTerms
    ? {
        shown_terms: {
          ...Object.fromEntries(
            fundTerms.map((terms) => [terms.fundId, terms.digest]),
          ),
          ...(missionaryTerms && { missionary: missionaryTerms }),
        },
      }
    : {};

import type { Json } from "@asym/database/types";
import { z } from "zod";

const ONE_SENTENCE = /^[A-Z][^.!?\n;]*[.!?]$/;
const CHOICE_OR_SEQUENCE = /\b(?:or|then)\b/i;

const sentence = z.string().regex(ONE_SENTENCE);

const outcomeEntry = z.strictObject({
  status: z.int().min(400).max(599),
  reason: sentence,
  nextStep: sentence.refine((step) => !CHOICE_OR_SEQUENCE.test(step)),
});

export function outcomeProblems(
  catalogue: Readonly<Record<string, Json>>,
): string[] {
  return Object.entries(catalogue).flatMap(([code, entry]) =>
    (outcomeEntry.safeParse(entry).error?.issues ?? []).map(
      (issue) => `${code}: ${issue.path.join(".")} ${issue.message}`,
    ),
  );
}

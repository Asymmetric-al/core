import type { Json } from "@asym/database/types";
import { z } from "zod";

import { RATIFIED_COPY } from "./copy-allowlist";

const ONE_SENTENCE = /^[A-Z](?:[^.!?\n;]|(?<= )\.(?=[a-z]))*[.!?]$/;
const CHOICE_OR_SEQUENCE = /,|\b(?:and|or|then)\b/i;
const RATIFIED_LABELS = Object.values(RATIFIED_COPY).flat();

function withoutLabels(step: string): string {
  let left = step;

  for (const label of RATIFIED_LABELS) {
    left = left.replaceAll(label, "");
  }

  return left;
}

const sentence = z.string().regex(ONE_SENTENCE);

const outcomeEntry = z.strictObject({
  status: z.int().min(400).max(599),
  reason: sentence,
  nextStep: sentence.refine(
    (step) => !CHOICE_OR_SEQUENCE.test(withoutLabels(step)),
  ),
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

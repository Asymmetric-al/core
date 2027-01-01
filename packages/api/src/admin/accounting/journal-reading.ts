import { z } from "zod";

import { centsOf } from "./journal-amounts";

import type { JournalReading, ObservedJournal } from "./journal-entry";

export const NO_TAX = "notax";

export const centsSchema = z
  .union([z.number(), z.string()])
  .transform((amount, context) => {
    const cents = centsOf(amount);

    if (cents === null) {
      context.addIssue({ code: "custom", message: "not whole cents" });

      return z.NEVER;
    }

    return cents;
  });

export const readingOf = (
  parsed: z.ZodSafeParseResult<ObservedJournal>,
): JournalReading =>
  parsed.success
    ? { state: "read", journal: parsed.data }
    : {
        state: "unreadable",
        at: [...new Set(parsed.error.issues.map(({ path }) => path.join(".")))],
      };

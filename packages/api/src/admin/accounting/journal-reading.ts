import { z } from "zod";

import { centsOf } from "./journal-amounts";

import type { Json } from "@asym/database/types";
import type {
  JournalReading,
  ObservedJournal,
  UnreadableJournal,
} from "./journal-entry";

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

export const textIn = (answer: Json, name: string): string | null => {
  const found = z.looseObject({ [name]: z.string().min(1) }).safeParse(answer);

  return found.success ? (found.data[name] ?? null) : null;
};

export const readingOf = (
  parsed: z.ZodSafeParseResult<ObservedJournal>,
  known: Omit<UnreadableJournal, "at">,
): JournalReading =>
  parsed.success
    ? { state: "read", journal: parsed.data }
    : {
        state: "unreadable",
        ...known,
        at: [...new Set(parsed.error.issues.map(({ path }) => path.join(".")))],
      };

import type { Json } from "@asym/database/types";
import { z } from "zod";

const SIGNAL_LABELS = new Map<string, string>([
  ["same_mailbox", "Same email"],
  ["same_name", "Same name"],
  ["same_phone", "Same phone"],
  ["same_address", "Same address"],
  ["similar_name", "Similar name"],
  ["account_claim_other_party", "Login claimed for another person"],
  ["first_name_differs", "Import: different first name"],
  ["shared_mailbox", "Import: shared email address"],
  ["email_in_use", "Import: email already in use"],
  ["uncertain_match", "Import: uncertain match"],
  ["address_from_service", "Import: address from change-of-address service"],
  ["likely_spouses", "Likely spouses"],
  ["name_phone", "Same name and phone"],
]);

const signalStringSchema = z.string();
const signalObjectSchema = z.object({ signal: z.string() });

const OTHER_REASON = "Other reason";
const IMPORT_FALLBACK = "Matched during import";

function extractKey(entry: Json): string | null {
  const stringEntry = signalStringSchema.safeParse(entry);

  if (stringEntry.success) {
    return stringEntry.data.trim() || null;
  }

  const objectEntry = signalObjectSchema.safeParse(entry);

  if (objectEntry.success) {
    return objectEntry.data.signal.trim() || null;
  }

  return null;
}

export function translateDuplicateSignals(signals: Json | undefined): string[] {
  if (signals === null || signals === undefined) {
    return [];
  }

  if (!Array.isArray(signals)) {
    return [OTHER_REASON];
  }

  if (signals.length === 0) {
    return [];
  }

  const reasons: string[] = [];
  const seen = new Set<string>();
  let sawPeopleImport = false;

  const push = (label: string) => {
    if (!seen.has(label)) {
      seen.add(label);
      reasons.push(label);
    }
  };

  for (const entry of signals) {
    const key = extractKey(entry);

    if (key === "people_search") {
      continue;
    }

    if (key === "people_import") {
      sawPeopleImport = true;
      continue;
    }

    const mapped = key === null ? undefined : SIGNAL_LABELS.get(key);
    push(mapped ?? OTHER_REASON);
  }

  if (reasons.length === 0 && sawPeopleImport) {
    push(IMPORT_FALLBACK);
  }

  return reasons;
}

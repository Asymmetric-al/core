import { z } from "zod";

const FUNCTION_NOT_FOUND = "PGRST202";

export const POSTED_ONLY_GIFT_COLUMNS = "posted_only, recorded_outside_asym";

export const postedOnlyGiftColumnsSchema = z.object({
  posted_only: z.boolean().nullish(),
  recorded_outside_asym: z.boolean().nullish(),
});

export function isGiftListMissing(
  error: { code?: string | null } | null,
): boolean {
  return error?.code === FUNCTION_NOT_FOUND;
}

import {
  adoptLegacyRefundForReview,
  listLegacyRefundsForReview,
  REFUND_CLAIM_SWEEP_MIN_AGE_MS,
} from "./store";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export async function sweepAgedPendingContributionRefunds(input: {
  supabaseAdmin: AdminSupabaseClient;
}) {
  const cutoff = new Date(
    Date.now() - REFUND_CLAIM_SWEEP_MIN_AGE_MS,
  ).toISOString();
  const totals = { scanned: 0, adopted: 0, failed: 0 };
  let afterId: string | null = null;
  for (;;) {
    let page: Awaited<ReturnType<typeof listLegacyRefundsForReview>>;
    try {
      page = await listLegacyRefundsForReview({ ...input, afterId, cutoff });
    } catch {
      console.error("[refunds] legacy_refund_scan_failed");
      return { ...totals, scanFailed: true };
    }
    if (!page.length) return totals;
    for (const attempt of page) {
      totals.scanned++;
      try {
        if (await adoptLegacyRefundForReview({ ...input, attempt }))
          totals.adopted++;
      } catch {
        console.error("[refunds] legacy_refund_adoption_failed");
        totals.failed++;
      }
    }
    afterId = page[page.length - 1]!.id;
  }
}

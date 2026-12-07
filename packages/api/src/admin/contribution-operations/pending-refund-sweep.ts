import {
  adoptLegacyRefundForReview,
  listLegacyRefundsForReview,
  REFUND_CLAIM_SWEEP_MIN_AGE_MS,
} from "./store";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export const REFUND_SWEEP_MAX_PAGES = 8;
export const REFUND_SWEEP_BUDGET_MS = 20_000;
const REFUND_SWEEP_PAGE_SIZE = 25;

export async function sweepAgedPendingContributionRefunds(input: {
  supabaseAdmin: AdminSupabaseClient;
  maxPages?: number;
  budgetMs?: number;
}) {
  const started = Date.now();
  const maxPages = input.maxPages ?? REFUND_SWEEP_MAX_PAGES;
  const budgetMs = input.budgetMs ?? REFUND_SWEEP_BUDGET_MS;
  const cutoff = new Date(
    started - REFUND_CLAIM_SWEEP_MIN_AGE_MS,
  ).toISOString();
  const totals = { scanned: 0, adopted: 0, failed: 0 };
  let afterId: string | null = null;
  for (let pages = 1; ; pages += 1) {
    let page: Awaited<ReturnType<typeof listLegacyRefundsForReview>>;
    try {
      page = await listLegacyRefundsForReview({
        supabaseAdmin: input.supabaseAdmin,
        afterId,
        cutoff,
      });
    } catch {
      console.error("[refunds] legacy_refund_scan_failed");
      return { ...totals, scanFailed: true };
    }
    if (!page.length) return totals;
    for (const attempt of page) {
      totals.scanned++;
      try {
        if (
          await adoptLegacyRefundForReview({
            supabaseAdmin: input.supabaseAdmin,
            attempt,
          })
        )
          totals.adopted++;
      } catch {
        console.error("[refunds] legacy_refund_adoption_failed");
        totals.failed++;
      }
    }
    afterId = page[page.length - 1]!.id;
    if (pages >= maxPages || Date.now() - started >= budgetMs)
      return page.length === REFUND_SWEEP_PAGE_SIZE
        ? { ...totals, capped: true }
        : totals;
  }
}

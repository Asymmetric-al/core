import {
  adoptLegacyRefundForReview,
  listLegacyRefundsForReview,
  REFUND_CLAIM_SWEEP_MIN_AGE_MS,
} from "./store";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export const REFUND_SWEEP_MAX_PAGES = 8;
export const REFUND_SWEEP_BUDGET_MS = 20_000;
const REFUND_SWEEP_PAGE_SIZE = 25;

const refundStore = { listLegacyRefundsForReview, adoptLegacyRefundForReview };

export async function sweepAgedPendingContributionRefunds(
  input: {
    supabaseAdmin: AdminSupabaseClient;
    maxPages?: number;
    budgetMs?: number;
    startAfter?: string | null;
  },
  store = refundStore,
) {
  const started = Date.now();
  const maxPages = input.maxPages ?? REFUND_SWEEP_MAX_PAGES;
  const budgetMs = input.budgetMs ?? REFUND_SWEEP_BUDGET_MS;

  const startAfter =
    input.startAfter === undefined ? crypto.randomUUID() : input.startAfter;

  const cutoff = new Date(
    started - REFUND_CLAIM_SWEEP_MIN_AGE_MS,
  ).toISOString();

  const totals = { scanned: 0, adopted: 0, failed: 0 };
  const spent = () => Date.now() - started >= budgetMs;
  let afterId = startAfter;
  let wrapped = startAfter === null;

  for (let pages = 0; ; pages += 1) {
    if (pages >= maxPages || spent()) {
      return { ...totals, capped: true };
    }

    let page: Awaited<ReturnType<typeof listLegacyRefundsForReview>>;

    try {
      page = await store.listLegacyRefundsForReview({
        supabaseAdmin: input.supabaseAdmin,
        afterId,
        cutoff,
      });
    } catch {
      console.error("[refunds] legacy_refund_scan_failed");

      return { ...totals, scanFailed: true };
    }

    const rows =
      wrapped && startAfter !== null
        ? page.filter(
            (attempt) => attempt.id === null || attempt.id <= startAfter,
          )
        : page;

    for (const attempt of rows) {
      if (spent()) {
        return { ...totals, capped: true };
      }

      totals.scanned++;

      try {
        if (
          await store.adoptLegacyRefundForReview({
            supabaseAdmin: input.supabaseAdmin,
            attempt,
          })
        ) {
          totals.adopted++;
        }
      } catch {
        console.error("[refunds] legacy_refund_adoption_failed");
        totals.failed++;
      }
    }

    if (page.length === REFUND_SWEEP_PAGE_SIZE && rows.length === page.length) {
      const nextId = page.at(-1)?.id;

      if (!nextId) {
        console.error("[refunds] legacy_refund_scan_failed");

        return { ...totals, scanFailed: true };
      }

      afterId = nextId;
      continue;
    }

    if (wrapped) {
      return totals;
    }

    wrapped = true;
    afterId = null;
  }
}

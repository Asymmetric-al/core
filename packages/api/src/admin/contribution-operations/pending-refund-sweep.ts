import {
  advanceContributionRefundAttempt,
  listAgedClaimedContributionRefundAttempts,
  listAgedPendingContributionRefundAttempts,
} from "./store";
import {
  reconcileAgedClaimedContributionRefundAttempt,
  reconcileStripeRefundByProviderId,
} from "../../stripe/refunds";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export interface PendingRefundSweepOutcome {
  action: string;
  handled?: boolean;
  providerRefundId?: string;
  donationId?: string;
}

export interface PendingRefundSweepResult {
  scanned: number;
  outcomes: PendingRefundSweepOutcome[];
}

export async function sweepAgedPendingContributionRefunds(input: {
  supabaseAdmin: AdminSupabaseClient;
}): Promise<PendingRefundSweepResult> {
  let attempts: Awaited<
    ReturnType<typeof listAgedPendingContributionRefundAttempts>
  > = [];
  let claimedAttempts: Awaited<
    ReturnType<typeof listAgedClaimedContributionRefundAttempts>
  > = [];
  try {
    attempts = await listAgedPendingContributionRefundAttempts({
      supabaseAdmin: input.supabaseAdmin,
    });
  } catch {
    console.error("[refunds] pending_refund_scan_failed");
    return { scanned: 0, outcomes: [] };
  }

  try {
    claimedAttempts = await listAgedClaimedContributionRefundAttempts({
      supabaseAdmin: input.supabaseAdmin,
    });
  } catch {
    console.error("[refunds] claimed_refund_scan_failed");
    claimedAttempts = [];
  }

  const outcomes: PendingRefundSweepOutcome[] = [];
  for (const attempt of attempts) {
    if (!attempt.providerReferenceId) continue;
    try {
      if (
        !(await advanceContributionRefundAttempt({
          supabaseAdmin: input.supabaseAdmin,
          attempt,
        }))
      )
        continue;
      outcomes.push(
        await reconcileStripeRefundByProviderId({
          supabaseAdmin: input.supabaseAdmin,
          tenantId: attempt.tenantId,
          providerRefundId: attempt.providerReferenceId,
        }),
      );
    } catch {
      console.error("[refunds] pending_refund_reconciliation_failed");
      outcomes.push({
        action: "refund_reconciliation_failed",
        handled: true,
        providerRefundId: attempt.providerReferenceId,
      });
    }
  }

  for (const attempt of claimedAttempts) {
    try {
      outcomes.push(
        await reconcileAgedClaimedContributionRefundAttempt({
          supabaseAdmin: input.supabaseAdmin,
          attempt,
        }),
      );
    } catch {
      console.error("[refunds] claimed_refund_reconciliation_failed");
      outcomes.push({
        action: "refund_claim_reconciliation_failed",
        handled: true,
        donationId: attempt.donationId,
      });
    }
  }

  return { scanned: attempts.length + claimedAttempts.length, outcomes };
}

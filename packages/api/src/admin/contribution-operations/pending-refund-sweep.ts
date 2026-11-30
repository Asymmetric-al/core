import { listAgedPendingContributionRefundAttempts } from "./store";
import { reconcileStripeRefundByProviderId } from "../../stripe/refunds";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export interface PendingRefundSweepOutcome {
  action: string;
  handled?: boolean;
  providerRefundId?: string;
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
  >;
  try {
    attempts = await listAgedPendingContributionRefundAttempts({
      supabaseAdmin: input.supabaseAdmin,
    });
  } catch {
    console.error("[refunds] pending_refund_scan_failed");
    return { scanned: 0, outcomes: [] };
  }

  const outcomes: PendingRefundSweepOutcome[] = [];
  for (const attempt of attempts) {
    if (!attempt.providerReferenceId) continue;
    try {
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

  return { scanned: attempts.length, outcomes };
}

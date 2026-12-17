import {
  appendContributionOperationAuditEvent,
  createContributionCorrectionRecord,
  loadContributionDetailFromSupabase,
} from "./store";
import { sendStagedGiftReceipt } from "../../giving/receipts";

import type { ContributionDetail } from "./detail-read-model";
import type { ContributionActionDependencies } from "./types";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export function createContributionActionDependencies(
  supabaseAdmin: AdminSupabaseClient,
) {
  return {
    sendReceipt: ({ stagedGiftId, tenantId, resendOf }) =>
      sendStagedGiftReceipt({
        supabaseAdmin,
        stagedGiftId,
        tenantId,
        resendOf,
      }),
    appendAuditEvent: (event) =>
      appendContributionOperationAuditEvent({ supabaseAdmin, event }),
    createCorrectionRecord: (correction) =>
      createContributionCorrectionRecord({ supabaseAdmin, correction }),
    loadContributionDetail: ({ contributionId, tenantId }) =>
      loadContributionDetailFromSupabase({
        supabaseAdmin,
        tenantId,
        contributionId,
      }),
  } satisfies ContributionActionDependencies<ContributionDetail>;
}

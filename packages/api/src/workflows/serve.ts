import { serve } from "inngest/next";
import type { RequestHandler } from "inngest/next";
import { NextRequest } from "next/server";

import { checkInCleanup } from "./functions/check-in-cleanup";
import {
  chunkContinuation,
  dispatchRecoveryScan,
} from "./functions/dispatch-recovery-scan";
import { duplicateScan } from "./functions/duplicate-scan";
import { fileCleanup } from "./functions/file-cleanup";
import { givingContractCheck } from "./functions/giving-contract-check";
import { importSchedule } from "./functions/import-schedule";
import { inboundEmailProcessing } from "./functions/inbound-email-processing";
import { mailSchedule, receiptResendDispatch } from "./functions/mail-schedule";
import { mediaPurge } from "./functions/media-purge";
import { memberInvitationDispatch } from "./functions/member-invitation";
import { moneySchedule } from "./functions/money-schedule";
import { receiptFileSchedule } from "./functions/receipt-file-schedule";
import { settlementSchedule } from "./functions/settlement-schedule";
import { websiteRecheck } from "./functions/website-recheck";
import { workflowSmoke } from "./functions/workflow-smoke";
import { inngest } from "./inngest/client";
import {
  carriesReleaseProof,
  jobServePath,
  jobSyncConfigured,
  jobSyncOrigin,
} from "./sync-proof";

/**
 * Workflow function serving for the staff operations surface. The app route
 * (`apps/admin/app/api/inngest/route.ts`) re-exports these handlers and stays
 * thin per docs/guides/architecture/data-access-boundary.md.
 */
export const functions = [
  workflowSmoke,
  websiteRecheck,
  dispatchRecoveryScan,
  chunkContinuation,
  importSchedule,
  duplicateScan,
  inboundEmailProcessing,
  moneySchedule,
  mailSchedule,
  receiptResendDispatch,
  memberInvitationDispatch,
  receiptFileSchedule,
  mediaPurge,
  fileCleanup,
  checkInCleanup,
  settlementSchedule,
  givingContractCheck,
];

const servePath = jobServePath();
const serveOrigin = jobSyncOrigin(process.env);
const originRefused = jobSyncConfigured(process.env) && !serveOrigin;

const signedOptions: Parameters<typeof serve>[0] = {
  client: inngest,
  functions,
  servePath,
  enableUnauthedSync: false,
};

if (serveOrigin) {
  signedOptions.serveOrigin = serveOrigin;
}

const signed = serve(signedOptions);

const released = serveOrigin
  ? serve({
      client: inngest,
      functions,
      servePath,
      serveOrigin,
      enableUnauthedSync: true,
    })
  : null;

export const { GET, POST } = signed;

const unavailable = (code: string) =>
  Response.json(
    { code },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );

export const PUT: RequestHandler = async (request, context) => {
  if (originRefused) {
    return unavailable("job_sync_origin_invalid");
  }

  if (
    request.headers.has("x-inngest-signature") ||
    !carriesReleaseProof(request, process.env.VERCEL_AUTOMATION_BYPASS_SECRET)
  ) {
    return await signed.PUT(request, context);
  }

  if (!released || !serveOrigin) {
    return unavailable("job_sync_origin_unset");
  }

  return await released.PUT(
    new NextRequest(new URL(servePath, serveOrigin), { method: "PUT" }),
    context,
  );
};

import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { readAllAfterId } from "../shared/read-all-pages";
import { acquireWorkClaim } from "./claims";
import { EMAIL_INBOUND_PROCESS_EVENT } from "./events";
import { releaseHeldClaim, workflowDispatchRequestRowSchema } from "./ledger";

import type { AcquireWorkClaimResult } from "./claims";
import type { ClaimReleaseFailure, WorkflowDispatchRequestRow } from "./ledger";
import type { WorkflowRecoveryClient } from "./ledger-client";

const DEAD_RETRIES_PER_LOOKUP = 1000;
const EMAILS_PER_LOOKUP = 25;

type RetryDispatch = Pick<
  WorkflowDispatchRequestRow,
  "tenant_id" | "subject_id" | "idempotency_key"
>;

function attachmentRetryKey(emailId: string, attempt: number) {
  return `inbound-email-retry/${emailId}/attachments/attempt-${attempt}`;
}

const attachmentRetryAttempt = (request: RetryDispatch) =>
  Number(/\/attempt-(\d+)$/.exec(request.idempotency_key)?.[1]);

export function isAttachmentRetry(request: RetryDispatch) {
  return (
    request.idempotency_key ===
    attachmentRetryKey(request.subject_id, attachmentRetryAttempt(request))
  );
}

export async function endUndeliveredAttachmentRetry(
  client: WorkflowRecoveryClient,
  request: RetryDispatch,
): Promise<void> {
  const { error } = await client.rpc(
    "inbound_email_record_attachments",
    rpcArgs("inbound_email_record_attachments", {
      p_expected_tenant_id: request.tenant_id,
      p_inbound_email_id: request.subject_id,
      p_status: "failed",
      p_attempts: attachmentRetryAttempt(request) + 1,
      p_count: null,
      p_error: "inbound_attachments_retry_failed",
    }),
  );

  if (error && error.message !== "inbound_email_anchor_not_found") {
    throw new Error(`inbound_attachment_retry_end_failed: ${error.message}`);
  }
}

interface ParkedAttachmentRetry {
  outcome?: "held" | "dead_letter";
  ended: boolean;
  claimReleaseFailed?: ClaimReleaseFailure;
}

async function yieldQueuePosition(
  client: WorkflowRecoveryClient,
  request: WorkflowDispatchRequestRow,
  now: Date,
) {
  const { error } = await client
    .from("workflow_dispatch_requests")
    .update({ next_attempt_at: now.toISOString() })
    .eq("tenant_id", request.tenant_id)
    .eq("id", request.id)
    .eq("status", request.status)
    .eq("dispatch_attempts", request.dispatch_attempts)
    .eq("next_attempt_at", request.next_attempt_at);

  if (error) {
    throw new Error("inbound_attachment_retry_reschedule_failed");
  }
}

export async function parkAttachmentRetry(
  client: WorkflowRecoveryClient,
  request: WorkflowDispatchRequestRow,
  now: Date,
  claimedBy: string,
): Promise<ParkedAttachmentRetry> {
  let claim: AcquireWorkClaimResult;

  try {
    claim = await acquireWorkClaim(client, {
      tenantId: request.tenant_id,
      subject: {
        type: "inbound_email_attachments_retry",
        id: request.subject_id,
      },
      claimedBy,
    });
  } catch (error) {
    await yieldQueuePosition(client, request, now);
    throw error;
  }

  if (!claim.acquired || !claim.claimId) {
    await yieldQueuePosition(client, request, now);

    return { outcome: "held", ended: true };
  }

  const result: ParkedAttachmentRetry = { ended: true };

  try {
    const parked = await client
      .from("workflow_dispatch_requests")
      .update({ status: "dead_letter", dead_letter_at: now.toISOString() })
      .eq("id", request.id)
      .in("status", ["pending", "failed"])
      .select("id")
      .maybeSingle();

    if (parked.error) {
      throw new Error(
        `inbound_attachment_retry_park_failed: ${parked.error.message}`,
      );
    }

    if (parked.data) {
      result.outcome = "dead_letter";
      await endUndeliveredAttachmentRetry(client, request);
    }
  } catch {
    result.ended = false;

    if (!result.outcome) {
      await yieldQueuePosition(client, request, now).catch(() => undefined);
    }
  }

  result.claimReleaseFailed = await releaseHeldClaim(
    client,
    request.tenant_id,
    claim.claimId,
  );

  return result;
}

export async function findDeadLetteredAttachmentRetries(
  client: WorkflowRecoveryClient,
): Promise<WorkflowDispatchRequestRow[]> {
  const emails = await readAllAfterId((afterId, pageSize) => {
    const page = client
      .from("email_inbound_messages")
      .select("id, tenant_id, attachment_retrieval_attempts")
      .eq("attachment_retrieval_status", "retrying")
      .order("id")
      .limit(pageSize);

    return afterId ? page.gt("id", afterId) : page;
  });

  const found: WorkflowDispatchRequestRow[] = [];

  for (let from = 0; from < emails.length; from += EMAILS_PER_LOOKUP) {
    const page = emails.slice(from, from + EMAILS_PER_LOOKUP);

    const keys = page.map((email) =>
      attachmentRetryKey(email.id, email.attachment_retrieval_attempts),
    );

    const expected = new Map(
      page.map((email, index) => [
        `${email.tenant_id}/${keys[index]}`,
        email.id,
      ]),
    );

    const dead = await client
      .from("workflow_dispatch_requests")
      .select("*")
      .eq("workflow_name", EMAIL_INBOUND_PROCESS_EVENT)
      .eq("status", "dead_letter")
      .in("idempotency_key", keys)
      .in("tenant_id", [...new Set(page.map((email) => email.tenant_id))])
      .eq("subject_type", "email_inbound_message")
      .in(
        "subject_id",
        page.map((email) => email.id),
      )
      .order("created_at", { ascending: false })
      .limit(DEAD_RETRIES_PER_LOOKUP);

    if (dead.error) {
      throw new Error(
        `inbound_attachment_retry_scan_failed: ${dead.error.message}`,
      );
    }

    found.push(
      ...z
        .array(workflowDispatchRequestRowSchema)
        .parse(dead.data ?? [])
        .filter(
          (row) =>
            expected.get(`${row.tenant_id}/${row.idempotency_key}`) ===
            row.subject_id,
        ),
    );
  }

  return found;
}

import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { EMAIL_INBOUND_PROCESS_EVENT } from "./events";
import { workflowDispatchRequestRowSchema } from "./ledger";

import type { WorkflowDispatchRequestRow } from "./ledger";
import type { WorkflowRecoveryClient } from "./ledger-client";

const STUCK_RETRIES_PER_SCAN = 1000;
const EMAILS_PER_LOOKUP = 100;

type RetryDispatch = Pick<
  WorkflowDispatchRequestRow,
  | "tenant_id"
  | "workflow_name"
  | "subject_type"
  | "subject_id"
  | "idempotency_key"
>;

function attachmentRetryKey(emailId: string, attempt: number) {
  return `inbound-email-retry/${emailId}/attachments/attempt-${attempt}`;
}

function attachmentRetryAttempt(request: RetryDispatch) {
  if (
    request.workflow_name !== EMAIL_INBOUND_PROCESS_EVENT ||
    request.subject_type !== "email_inbound_message"
  ) {
    return null;
  }

  const attempt = Number(/\/attempt-(\d+)$/.exec(request.idempotency_key)?.[1]);

  return request.idempotency_key ===
    attachmentRetryKey(request.subject_id, attempt)
    ? attempt
    : null;
}

export async function endUndeliveredAttachmentRetry(
  client: WorkflowRecoveryClient,
  request: RetryDispatch,
): Promise<void> {
  const attempt = attachmentRetryAttempt(request);

  if (attempt === null) {
    return;
  }

  const { error } = await client.rpc(
    "inbound_email_record_attachments",
    rpcArgs("inbound_email_record_attachments", {
      p_expected_tenant_id: request.tenant_id,
      p_inbound_email_id: request.subject_id,
      p_status: "failed",
      p_attempts: attempt + 1,
      p_count: null,
      p_error: "inbound_attachments_retry_failed",
    }),
  );

  if (error && error.message !== "inbound_email_anchor_not_found") {
    throw new Error(`inbound_attachment_retry_end_failed: ${error.message}`);
  }
}

export async function findDeadLetteredAttachmentRetries(
  client: WorkflowRecoveryClient,
): Promise<WorkflowDispatchRequestRow[]> {
  const waiting = await client
    .from("email_inbound_messages")
    .select("id, tenant_id, attachment_retrieval_attempts")
    .eq("attachment_retrieval_status", "retrying")
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(STUCK_RETRIES_PER_SCAN);

  if (waiting.error) {
    throw new Error(
      `inbound_attachment_retry_scan_failed: ${waiting.error.message}`,
    );
  }

  const emails = waiting.data ?? [];
  const found: WorkflowDispatchRequestRow[] = [];

  for (let from = 0; from < emails.length; from += EMAILS_PER_LOOKUP) {
    const page = emails.slice(from, from + EMAILS_PER_LOOKUP);

    const keys = new Set(
      page.map(
        (email) =>
          `${email.tenant_id}/${attachmentRetryKey(email.id, email.attachment_retrieval_attempts)}`,
      ),
    );

    const dead = await client
      .from("workflow_dispatch_requests")
      .select("*")
      .eq("workflow_name", EMAIL_INBOUND_PROCESS_EVENT)
      .eq("status", "dead_letter")
      .in("tenant_id", [...new Set(page.map((email) => email.tenant_id))])
      .eq("subject_type", "email_inbound_message")
      .in(
        "subject_id",
        page.map((email) => email.id),
      )
      .order("created_at", { ascending: false })
      .limit(STUCK_RETRIES_PER_SCAN);

    if (dead.error) {
      throw new Error(
        `inbound_attachment_retry_scan_failed: ${dead.error.message}`,
      );
    }

    found.push(
      ...z
        .array(workflowDispatchRequestRowSchema)
        .parse(dead.data ?? [])
        .filter((row) => keys.has(`${row.tenant_id}/${row.idempotency_key}`)),
    );
  }

  return found;
}

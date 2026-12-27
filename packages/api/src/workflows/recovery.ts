import { z } from "zod";

import {
  dispatchInboundMessage,
  findInboundMessagesWithoutDispatch,
} from "../email/inbound-delivery";
import {
  DeferredRecoveryError,
  releaseFailure,
  resumeDeferredInboundRecovery,
} from "../email/inbound-recovery";
import type { DeferredRecoveryFailure } from "../email/inbound-recovery";

import {
  endUndeliveredAttachmentRetry,
  findDeadLetteredAttachmentRetries,
  isAttachmentRetry,
  parkAttachmentRetry,
} from "./attachment-retry-recovery";
import { dispatchWorkflowEvent } from "./dispatch";
import type { WorkflowDispatchInput, WorkflowDispatchResult } from "./dispatch";
import { EMAIL_INBOUND_PROCESS_EVENT } from "./events";
import {
  HandoffAndReleaseError,
  dispatchWithWorkClaim,
  mapWorkflowDispatchRequestRow,
  workflowDispatchRequestRowSchema,
} from "./ledger";

import type { WorkflowRecoveryClient } from "./ledger-client";

const LEDGER_TABLE = "workflow_dispatch_requests";

/** Handoffs that keep failing become dead letters for staff review. */
const MAX_DISPATCH_ATTEMPTS = 10;

const RECOVERY_CLAIMED_BY = "dispatch-recovery-scan";

export interface DispatchRecoveryScanDeps {
  client: WorkflowRecoveryClient;
  dispatcher?: (
    input: WorkflowDispatchInput,
  ) => Promise<WorkflowDispatchResult>;
  inboundRecovery?: Parameters<typeof resumeDeferredInboundRecovery>[3];
}

export interface DispatchRecoveryScanOptions {
  limit?: number;
  now?: Date;
  maxAttempts?: number;
}

export interface DispatchRecoveryScanSummary {
  scanned: number;
  dispatched: number;
  failed: number;
  skippedClaimed: number;
  deadLettered: number;
}

type RecoveryFailure =
  | DeferredRecoveryFailure
  | {
      operation:
        | "resume-inbound"
        | "scan-inbox"
        | "scan-ledger"
        | "scan-attachment-retries"
        | "dead-letter";
    }
  | {
      operation: "dispatch-request" | "end-attachment-retry";
      requestId: string;
    };

const LISTED_FAILURES = 10;

const RECORD_ID_LENGTH = 36;

function describeFailure(failure: RecoveryFailure) {
  let record: string | null = null;

  if ("requestId" in failure) {
    record = failure.requestId;
  } else if ("messageId" in failure) {
    record = failure.messageId;
  } else if ("settingsId" in failure) {
    record = failure.settingsId;
  }

  if (record === null) {
    return failure.operation;
  }

  const held =
    "claimNoLongerHeld" in failure && failure.claimNoLongerHeld
      ? " (claim no longer held)"
      : "";

  return `${failure.operation} ${record.slice(0, RECORD_ID_LENGTH)}${held}`;
}

function describeFailures(failures: readonly RecoveryFailure[]) {
  const listed = failures.slice(0, LISTED_FAILURES).map(describeFailure);
  const unlisted = failures.length - listed.length;

  if (unlisted > 0) {
    listed.push(`and ${unlisted} more`);
  }

  return listed.join("; ");
}

export class DispatchRecoveryRunError extends Error {
  readonly summary: DispatchRecoveryScanSummary;

  readonly failures: readonly RecoveryFailure[];

  constructor(
    summary: DispatchRecoveryScanSummary,
    failures: RecoveryFailure[],
    options?: ErrorOptions,
  ) {
    super(
      `workflow_recovery_run_failed: ${failures.length} step(s) failed for a cause that is not a row's own: ${describeFailures(failures)}`,
      options,
    );
    this.name = "DispatchRecoveryRunError";
    this.summary = summary;
    this.failures = failures;
  }
}

function subMillisecondMicros(time: string) {
  return Number((/\.\d{3}(\d{1,3})/.exec(time)?.[1] ?? "").padEnd(3, "0"));
}

/**
 * The dispatch recovery scan finds workflow dispatch requests that were
 * stored but not successfully handed to workflow orchestration, claims each
 * work item, and retries the handoff. It repairs handoffs only; product
 * records and Stripe/Resend webhooks remain the authority for business
 * outcomes.
 */
export async function runDispatchRecoveryScan(
  deps: DispatchRecoveryScanDeps,
  options: DispatchRecoveryScanOptions = {},
): Promise<DispatchRecoveryScanSummary> {
  const dispatcher = deps.dispatcher ?? dispatchWorkflowEvent;
  const limit = options.limit ?? 25;
  const now = options.now ?? new Date();
  const maxAttempts = options.maxAttempts ?? MAX_DISPATCH_ATTEMPTS;

  const summary: DispatchRecoveryScanSummary = {
    scanned: 0,
    dispatched: 0,
    failed: 0,
    skippedClaimed: 0,
    deadLettered: 0,
  };

  const failures: RecoveryFailure[] = [];

  try {
    await resumeDeferredInboundRecovery(
      deps.client,
      now,
      limit,
      deps.inboundRecovery,
    );
  } catch (error) {
    if (error instanceof DeferredRecoveryError) {
      failures.push(...error.failures);
    } else {
      failures.push({ operation: "resume-inbound" });
    }

    console.error("[workflows] inbound_recovery_resume_failed");
  }

  const missing = await findInboundMessagesWithoutDispatch(
    deps.client,
    limit,
  ).catch(() => {
    summary.failed++;
    failures.push({ operation: "scan-inbox" });
    console.error("[workflows] inbound_dispatch_scan_failed");

    return [];
  });

  summary.scanned += missing.length;

  for (const row of missing) {
    try {
      const result = await dispatchInboundMessage(
        deps.client,
        row.tenant_id,
        row.id,
        row.resend_email_id,
        dispatcher,
      );

      if ("claimReleaseFailed" in result && result.claimReleaseFailed) {
        failures.push(
          releaseFailure(result.request.id, result.claimReleaseFailed),
        );
      }

      if (result.outcome === "pending") {
        summary.skippedClaimed++;
      } else if (result.outcome === "dispatched") {
        summary.dispatched++;
      } else if (result.outcome === "failed") {
        summary.failed++;
      }
    } catch (error) {
      summary.failed++;
      failures.push({ operation: "dispatch-message", messageId: row.id });

      if (error instanceof HandoffAndReleaseError) {
        failures.push(releaseFailure(error.requestId, error.release));
      }

      console.error("[workflows] inbound_message_dispatch_failed", {
        messageId: row.id,
      });
    }
  }

  const dueQuery = (columns: "*" | "*, tenants!inner(status)") =>
    deps.client
      .from(LEDGER_TABLE)
      .select(columns)
      .in("status", ["pending", "failed"])
      .lte("next_attempt_at", now.toISOString());

  const [others, inbound] = await Promise.all([
    dueQuery("*")
      .neq("workflow_name", EMAIL_INBOUND_PROCESS_EVENT)
      .order("next_attempt_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(limit),
    dueQuery("*, tenants!inner(status)")
      .eq("workflow_name", EMAIL_INBOUND_PROCESS_EVENT)
      .eq("tenants.status", "active")
      .order("next_attempt_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(limit),
  ]);

  const failure = others.error ?? inbound.error;

  if (failure) {
    summary.failed++;
    failures.push({ operation: "scan-ledger" });
    console.error("[workflows] recovery_scan_failed");
    throw new DispatchRecoveryRunError(summary, failures, {
      cause: new Error(`workflow_recovery_scan_failed: ${failure.message}`),
    });
  }

  const rows = [
    ...z.array(workflowDispatchRequestRowSchema).parse(others.data ?? []),
    ...z.array(workflowDispatchRequestRowSchema).parse(inbound.data ?? []),
  ]
    .sort(
      (a, b) =>
        Date.parse(a.next_attempt_at) - Date.parse(b.next_attempt_at) ||
        subMillisecondMicros(a.next_attempt_at) -
          subMillisecondMicros(b.next_attempt_at) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, limit);

  summary.scanned += rows.length;

  for (const row of rows) {
    if (row.dispatch_attempts >= maxAttempts) {
      continue;
    }

    try {
      const request = mapWorkflowDispatchRequestRow(row);

      const result = await dispatchWithWorkClaim(
        deps,
        request,
        RECOVERY_CLAIMED_BY,
      );

      if (result.claimReleaseFailed) {
        failures.push(releaseFailure(row.id, result.claimReleaseFailed));
      }

      if (result.outcome === "pending") {
        summary.skippedClaimed++;
      } else if (result.outcome === "dispatched") {
        summary.dispatched++;
      } else if (result.outcome === "failed") {
        summary.failed++;
      }
    } catch (error) {
      summary.failed++;
      failures.push({ operation: "dispatch-request", requestId: row.id });

      if (error instanceof HandoffAndReleaseError) {
        failures.push(releaseFailure(error.requestId, error.release));
      }

      console.error("[workflows] recovery_request_failed", {
        requestId: row.id,
      });
    }
  }

  const exhausted = rows.filter((row) => row.dispatch_attempts >= maxAttempts);

  const reportUnended = (requestId: string) => {
    summary.failed++;
    failures.push({ operation: "end-attachment-retry", requestId });
    console.error("[workflows] attachment_retry_end_failed", { requestId });
  };

  const stranded = await findDeadLetteredAttachmentRetries(deps.client).catch(
    () => {
      summary.failed++;
      failures.push({ operation: "scan-attachment-retries" });
      console.error("[workflows] attachment_retry_scan_failed");

      return [];
    },
  );

  for (const row of stranded) {
    try {
      await endUndeliveredAttachmentRetry(deps.client, row);
    } catch {
      reportUnended(row.id);
    }
  }

  for (const row of exhausted.filter(isAttachmentRetry)) {
    try {
      const parked = await parkAttachmentRetry(
        deps.client,
        row,
        now,
        RECOVERY_CLAIMED_BY,
      );

      if (parked.outcome === "held") {
        summary.skippedClaimed++;
      } else if (parked.outcome === "dead_letter") {
        summary.deadLettered++;
      }

      if (!parked.ended) {
        reportUnended(row.id);
      }

      if (parked.claimReleaseFailed) {
        failures.push(releaseFailure(row.id, parked.claimReleaseFailed));
      }
    } catch {
      reportUnended(row.id);
    }
  }

  const exhaustedIds = exhausted
    .filter((row) => !isAttachmentRetry(row))
    .map((row) => row.id);

  if (exhaustedIds.length > 0) {
    try {
      const { count, error } = await deps.client
        .from(LEDGER_TABLE)
        .update(
          { status: "dead_letter", dead_letter_at: now.toISOString() },
          { count: "exact" },
        )
        .in("id", exhaustedIds)
        .in("status", ["pending", "failed"]);

      if (error || count === null || count === undefined) {
        throw new Error(
          `workflow_recovery_dead_letter_failed: ${error?.message ?? "missing affected row count"}`,
        );
      }

      summary.deadLettered += count;
    } catch (error) {
      summary.failed++;
      failures.push({ operation: "dead-letter" });
      throw new DispatchRecoveryRunError(summary, failures, { cause: error });
    }
  }

  if (failures.length > 0) {
    throw new DispatchRecoveryRunError(summary, failures);
  }

  return summary;
}

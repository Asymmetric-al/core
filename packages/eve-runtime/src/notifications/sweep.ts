import { executeEveRuntimePolicyConsult } from "@asym/api/eve/approval-budget";
import { createServiceEveAuditIdentity } from "@asym/api/eve/audit";
import { loadEveGovernanceSnapshot } from "@asym/api/eve/governance";
import {
  EveNotificationDeferralUnrecorded,
  EveNotificationDeliveredUnrecorded,
  EveNotificationReportRefusal,
  claimDueEveNotificationRecords,
  completeEveNotificationAttempt,
  deliverEveNotificationRecord,
  loadEveNotificationWorkerContext,
  resolveEveNotificationAttemptState,
} from "@asym/api/eve/notifications";
import {
  claimEveSessionOwnership,
  createServiceEveSessionIdentity,
} from "@asym/api/eve/session-ownership";

import type { EveNotificationChannelConfig } from "@asym/api/eve/notifications";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function requireSweepSwitch(): void {
  const tenantId = process.env.EVE_GITHUB_TENANT_ID?.trim();

  if (!tenantId || !UUID_PATTERN.test(tenantId)) {
    throw new Error("Eve notification tenant configuration is unavailable.");
  }
}

async function notificationAdmin() {
  const { getAdminClient } = await import("@asym/database/supabase/admin");

  return getAdminClient();
}

const notificationOperations = {
  notificationAdmin,
  claimDueEveNotificationRecords,
  loadEveNotificationWorkerContext,
  deliverEveNotificationRecord,
  resolveEveNotificationAttemptState,
  completeEveNotificationAttempt,
};

export async function runEveNotificationSweep(
  operations = notificationOperations,
) {
  requireSweepSwitch();
  const admin = await operations.notificationAdmin();

  if (!admin.client) {
    throw new Error("Eve notification store is unavailable.");
  }

  const {
    failed: claimFailures,
    records,
    refusal,
  } = await operations.claimDueEveNotificationRecords({
    limit: 50,
    supabaseAdmin: admin.client,
  });

  if (claimFailures.length > 0) {
    console.warn(
      `[eve/notifications] ${claimFailures.length} notification claims failed: ${claimFailures
        .map((failure) => failure.notificationId)
        .join(", ")}`,
    );
  }

  let delivered = 0;
  let runtimeFailures = 0;

  for (const record of records) {
    const tenantId = record.tenantId;
    let config: EveNotificationChannelConfig | undefined;
    const sessionId = `notification:${record.id}:${record.attemptCount + 1}`;

    const sessionIdentity = createServiceEveSessionIdentity({
      initiatorId: record.id,
      initiatorType: "schedule",
      serviceId: "eve-notification-delivery",
      tenantId,
    });

    try {
      await claimEveSessionOwnership({
        identity: sessionIdentity,
        sessionId,
        supabaseAdmin: admin.client,
      });

      const [governance, workerCtx] = await Promise.all([
        loadEveGovernanceSnapshot({
          supabaseAdmin: admin.client,
          workerMode: true,
        }),
        operations.loadEveNotificationWorkerContext({
          supabaseAdmin: admin.client,
          notificationId: record.id,
        }),
      ]);

      config = workerCtx?.channelConfig ?? undefined;

      if (!governance) {
        throw new Error("Eve governance state is unavailable.");
      }

      if (!config) {
        throw new Error("Eve notification channel is unavailable.");
      }

      await operations.deliverEveNotificationRecord({
        config,
        consultPolicy: (targetKey) =>
          executeEveRuntimePolicyConsult({
            actionId: "engineering.notification.deliver",
            identity: sessionIdentity,
            sessionId,
            supabaseAdmin: admin.client,
            targetKey,
          }),
        governance,
        identity: createServiceEveAuditIdentity({
          initiatorId: record.id,
          initiatorType: "schedule",
          serviceId: "eve-notification-delivery",
          tenantId,
        }),
        recipientEligible: workerCtx?.recipientEligible ?? null,
        record,
        supabaseAdmin: admin.client,
      });
      delivered += 1;
    } catch (error) {
      runtimeFailures += 1;

      if (
        error instanceof EveNotificationDeliveredUnrecorded ||
        error instanceof EveNotificationDeferralUnrecorded ||
        error instanceof EveNotificationReportRefusal
      ) {
        continue;
      }

      if (!config) {
        const workerCtx = await operations
          .loadEveNotificationWorkerContext({
            supabaseAdmin: admin.client,
            notificationId: record.id,
          })
          .catch(() => null);

        config = workerCtx?.channelConfig ?? undefined;
      }

      const attempt = config
        ? operations.resolveEveNotificationAttemptState({
            attemptCount: record.attemptCount,
            maxAttempts: config.maxAttempts,
            outcome: { retryable: true, success: false },
            retryBaseSeconds: config.retryBaseSeconds,
          })
        : { retryDelaySeconds: undefined, status: "terminal_failed" as const };

      await operations
        .completeEveNotificationAttempt({
          errorCode: "notification_runtime_error",
          providerResponseClass: "runtime_error",
          record,
          retryDelaySeconds: attempt.retryDelaySeconds,
          status: attempt.status,
          supabaseAdmin: admin.client,
        })
        .catch(() => undefined);
    }
  }

  if (refusal) {
    throw new Error(`Eve notification sweep stopped: ${refusal}`);
  }

  return {
    claimed: records.length,
    completed: delivered,
    failed: claimFailures.length + runtimeFailures,
  };
}

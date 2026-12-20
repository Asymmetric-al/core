import { sendEmail } from "@asym/email";
import { z } from "zod";

import { evaluateEmailConsentRecord } from "../../email/consent";
import { decryptResendApiKey } from "../../email/crypto";
import { deliverMail, mailClient } from "../../email/gateway";
import type { MailOutcome, MailSender } from "../../email/gateway";
import {
  createEveAuditStore,
  createServiceEveAuditIdentity,
  traceEveAuditEvent,
} from "../audit";
import { loadEveGovernanceSnapshot } from "../governance";
import { assertNever, isNumber } from "../value-guards";
import { evaluateEveNotificationGate } from "./control";
import { EveNotificationDeferralUnrecordedError } from "./deferral-unrecorded-error";
import { EveNotificationDeliveredUnrecordedError } from "./delivered-unrecorded-error";
import {
  createEveNotificationDedupeKey,
  prepareEveNotificationEnvelope,
  renderEveDiscordNotification,
  renderEveEmailNotification,
} from "./envelope";
import {
  EveNotificationReportRefusalError,
  completeEveNotificationAttempt,
  deferEveNotificationAttempt,
  enqueueEveNotificationRecord,
  ensureEveNotificationChannelsForFinding,
  listEveNotificationRecipients,
  loadEveNotificationChannels,
} from "./store";

import type {
  EveNotificationChannelConfig,
  EveNotificationRecipient,
  EveNotificationRecord,
  EveNotificationRequest,
} from "./types";
import type { EvePolicyConsultResult } from "../approval-budget/types";
import type { EveVerifiedAuditIdentity } from "../audit/types";
import type { EveGovernanceSnapshot } from "../governance/types";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { JsonObject } from "@asym/database/types";

export {
  EveNotificationDeferralUnrecordedError,
  EveNotificationDeferralUnrecordedError as EveNotificationDeferralUnrecorded,
} from "./deferral-unrecorded-error";

export {
  EveNotificationDeliveredUnrecordedError,
  EveNotificationDeliveredUnrecordedError as EveNotificationDeliveredUnrecorded,
} from "./delivered-unrecorded-error";

interface ProviderOutcome {
  success: boolean;
  retryable: boolean;
  responseClass: string;
  messageId?: string;
  errorCode?: string;
  suppressed?: true;
  deferred?: true;
  waitSeconds?: number;
}

const MAIL_TAKE_UP_WAIT_SECONDS = 660;

const MIN_DELAY_SECONDS = 1;
const MAX_DELAY_SECONDS = 86_400;
const DEADLINE_RECHECK_SECONDS = MIN_DELAY_SECONDS;
const DISCORD_TIMEOUT_MS = 10_000;
const LEASE_REPORT_MARGIN_MS = 20_000;

function boundedDelaySeconds(seconds: number) {
  return Math.min(
    MAX_DELAY_SECONDS,
    Math.max(MIN_DELAY_SECONDS, Math.ceil(seconds)),
  );
}

type DeliveryWindow = NonNullable<EveNotificationRecord["deliveryWindow"]>;

function deliveryMsLeft(window: DeliveryWindow, nowMs = performance.now()) {
  return window.secondsLeft * 1000 - (nowMs - window.measuredFromMs);
}

function leaseMsSurelyLeft(window: DeliveryWindow, nowMs = performance.now()) {
  return window.leaseSeconds * 1000 - (nowMs - window.measuredFromMs);
}

function msUntilSurelyClosed(
  window: DeliveryWindow,
  nowMs = performance.now(),
) {
  return window.secondsLeft * 1000 - (nowMs - window.answeredAtMs);
}

async function recordDeferred(defer: () => Promise<void>) {
  try {
    await defer();
  } catch (error) {
    if (error instanceof EveNotificationReportRefusalError) {
      throw error;
    }

    throw new EveNotificationDeferralUnrecordedError();
  }
}

async function recordDelivered(complete: () => Promise<void>) {
  try {
    await complete();
  } catch (error) {
    if (error instanceof EveNotificationReportRefusalError) {
      throw error;
    }

    try {
      await complete();
    } catch (retryError) {
      if (retryError instanceof EveNotificationReportRefusalError) {
        throw retryError;
      }

      throw new EveNotificationDeliveredUnrecordedError();
    }
  }
}

export interface EveNotificationAttemptState {
  retryDelaySeconds?: number;
  retryable: boolean;
  status: "delivered" | "retryable_failed" | "terminal_failed";
}

export function resolveEveNotificationAttemptState(input: {
  attemptCount: number;
  maxAttempts: number;
  outcome: Pick<ProviderOutcome, "retryable" | "success" | "waitSeconds">;
  retryBaseSeconds: number;
}): EveNotificationAttemptState {
  const attemptsAfter = input.attemptCount + 1;

  const retryable =
    input.outcome.retryable && attemptsAfter < input.maxAttempts;

  let status: EveNotificationAttemptState["status"] = "terminal_failed";

  if (input.outcome.success) {
    status = "delivered";
  } else if (retryable) {
    status = "retryable_failed";
  }

  if (!retryable) {
    return { retryable, status };
  }

  const waitSeconds = Math.max(
    input.retryBaseSeconds * 2 ** input.attemptCount,
    input.outcome.waitSeconds ?? 0,
  );

  return {
    retryDelaySeconds: boundedDelaySeconds(waitSeconds),
    retryable,
    status,
  };
}

export interface EveNotificationDeliveryDependencies {
  sendEmail?: typeof sendEmail;
  fetchDiscord?: typeof fetch;
  now?: () => Date;
}

function notificationIdentity(input: {
  sourceTrigger: string;
  tenantId: string;
}): EveVerifiedAuditIdentity {
  return createServiceEveAuditIdentity({
    initiatorId: input.sourceTrigger,
    initiatorType: "schedule",
    serviceId: "eve-notification-delivery",
    tenantId: input.tenantId,
  });
}

async function auditNotification(input: {
  action: string;
  evidence: JsonObject;
  identity: EveVerifiedAuditIdentity;
  recordId: string;
  result: "blocked" | "failed" | "skipped" | "started" | "succeeded";
  supabaseAdmin: AdminSupabaseClient;
}) {
  await traceEveAuditEvent({
    store: createEveAuditStore(input.supabaseAdmin),
    event: {
      action: input.action,
      change: { notificationRecord: input.recordId },
      decision: {
        rationale: "App-owned Eve notification policy was evaluated.",
        risk: "External operator notification",
        reversalOrFollowUp:
          "Pause the notification channel in Mission Control.",
      },
      evidence: input.evidence,
      identity: input.identity,
      modelRole: "not_used",
      policy: {
        id: "eve-email-discord-notifications-v1",
        status: input.result,
      },
      result: input.result,
      target: `notification:${input.recordId}`,
      toolName: "eve_notification_delivery",
    },
  });
}

function destinationClasses(input: {
  channel: EveNotificationChannelConfig;
  recipients: EveNotificationRecipient[];
}) {
  if (input.channel.channel === "discord") {
    return [
      {
        destinationClass: input.channel.destinationKey,
        recipientProfileId: undefined,
      },
    ];
  }

  return input.recipients
    .filter((recipient) => recipient.enabled && !recipient.optedOut)
    .map((recipient) => ({
      destinationClass: `platform-owner:${recipient.profileId}`,
      recipientProfileId: recipient.profileId,
    }));
}

export async function enqueueEveEngineeringFindingNotifications(input: {
  request: EveNotificationRequest;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<{ created: number; deduplicated: number; suppressed: number }> {
  const governance = await loadEveGovernanceSnapshot({
    supabaseAdmin: input.supabaseAdmin,
  });

  if (!governance) {
    throw new Error("Eve governance state is unavailable.");
  }

  await ensureEveNotificationChannelsForFinding({
    findingId: input.request.finding.id,
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.request.finding.tenantId,
  });

  const [channels, recipients] = await Promise.all([
    loadEveNotificationChannels({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.request.finding.tenantId,
    }),
    listEveNotificationRecipients({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.request.finding.tenantId,
    }),
  ]);

  const preparedAt = new Date().toISOString();

  const envelope = prepareEveNotificationEnvelope({
    finding: input.request.finding,
    now: preparedAt,
  });

  const deliverySeconds = Math.round(
    (Date.parse(envelope.expiresAt) - Date.parse(preparedAt)) / 1000,
  );

  const identity = notificationIdentity({
    sourceTrigger: input.request.sourceTrigger,
    tenantId: input.request.finding.tenantId,
  });

  const result = { created: 0, deduplicated: 0, suppressed: 0 };

  for (const channel of channels) {
    const gate = evaluateEveNotificationGate({
      config: channel,
      expiresAt: envelope.expiresAt,
      governance,
      now: new Date().toISOString(),
      severity: envelope.severity,
      sourcePolicyVersion: envelope.policyVersion,
    });

    if (!gate.allowed) {
      result.suppressed += 1;
      await auditNotification({
        action: "notification.enqueue_suppressed",
        evidence: { channel: channel.channel, reason: gate.reason },
        identity,
        recordId: envelope.eventId,
        result: "skipped",
        supabaseAdmin: input.supabaseAdmin,
      });
      continue;
    }

    const destinations = destinationClasses({ channel, recipients });

    if (destinations.length === 0) {
      result.suppressed += 1;
      await auditNotification({
        action: "notification.enqueue_suppressed",
        evidence: {
          channel: channel.channel,
          reason: "no_eligible_destination",
        },
        identity,
        recordId: envelope.eventId,
        result: "skipped",
        supabaseAdmin: input.supabaseAdmin,
      });
      continue;
    }

    for (const destination of destinations) {
      const dedupeKey = createEveNotificationDedupeKey({
        channel: channel.channel,
        dedupeWindowSeconds: channel.dedupeWindowSeconds,
        destinationClass: destination.destinationClass,
        envelope,
      });

      const saved = await enqueueEveNotificationRecord({
        channel: channel.channel,
        dedupeKey,
        deliverySeconds,
        destinationClass: destination.destinationClass,
        envelope,
        findingId: input.request.finding.id,
        idempotencyKey: `eve-notification/${dedupeKey}`,
        recipientProfileId: destination.recipientProfileId,
        supabaseAdmin: input.supabaseAdmin,
        tenantId: input.request.finding.tenantId,
      });

      if (saved.created) {
        result.created += 1;
      } else {
        result.deduplicated += 1;
      }

      await auditNotification({
        action: saved.created
          ? "notification.enqueued"
          : "notification.deduplicated",
        evidence: {
          channel: channel.channel,
          destinationClass: destination.destinationClass,
          redactionVersion: envelope.redactionVersion,
        },
        identity,
        recordId: saved.notificationId,
        result: saved.created ? "succeeded" : "skipped",
        supabaseAdmin: input.supabaseAdmin,
      });
    }
  }

  return result;
}

function validDiscordWebhook(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }

  let parsed: URL;

  try {
    parsed = new URL(value);
  } catch {
    return undefined;
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== "discord.com" ||
    !/^\/api\/webhooks\/\d+\/[A-Za-z0-9._-]+$/u.test(parsed.pathname)
  ) {
    return undefined;
  }

  parsed.search = "?wait=true";
  parsed.hash = "";

  return parsed.toString();
}

const discordWebhookResponseSchema = z.object({
  id: z.string().optional(),
});

async function sendDiscordProvider(input: {
  config: EveNotificationChannelConfig;
  fetchDiscord: typeof fetch;
  record: EveNotificationRecord;
}): Promise<ProviderOutcome> {
  const webhook = validDiscordWebhook(process.env.EVE_DISCORD_WEBHOOK_URL);

  if (!webhook) {
    return {
      success: false,
      retryable: false,
      responseClass: "configuration_error",
      errorCode: "discord_webhook_unavailable",
    };
  }

  const rendered = renderEveDiscordNotification({
    envelope: input.record.envelope,
    richDetailEnabled: input.config.richDetailEnabled,
  });

  const response = await input.fetchDiscord(webhook, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      content: rendered.text,
      allowed_mentions: { parse: [] },
    }),
    signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS),
  });

  if (response.ok) {
    let messageId: string | undefined;

    try {
      const parsed = discordWebhookResponseSchema.safeParse(
        await response.json(),
      );

      if (parsed.success) {
        messageId = parsed.data.id;
      }
    } catch {
      messageId = undefined;
    }

    return {
      success: true,
      retryable: false,
      responseClass: "accepted",
      messageId,
    };
  }

  const retryable = response.status === 429 || response.status >= 500;

  return {
    success: false,
    retryable,
    responseClass: retryable ? "transient_provider_error" : "provider_rejected",
    errorCode: `discord_http_${response.status}`,
  };
}

function providerOutcomeOf(outcome: MailOutcome): ProviderOutcome {
  const errorCode = outcome.errorCode ?? undefined;

  switch (outcome.status) {
    case "sent":
    case "bounced":
    case "complained": {
      return {
        success: true,
        retryable: false,
        responseClass: "accepted",
        messageId: outcome.messageId ?? undefined,
      };
    }

    case "suppressed": {
      return {
        success: false,
        retryable: false,
        suppressed: true,
        responseClass: "consent_suppressed",
        errorCode: errorCode ?? "consent_refused",
      };
    }

    case "pending":
    case "submitting": {
      if (outcome.status === "submitting" && !outcome.called) {
        return {
          success: false,
          retryable: true,
          deferred: true,
          responseClass: "provider_call_in_window",
          errorCode: "provider_call_in_window",
          waitSeconds: MAIL_TAKE_UP_WAIT_SECONDS,
        };
      }

      return {
        success: false,
        retryable: true,
        responseClass: "provider_unanswered",
        errorCode: errorCode ?? "provider_unanswered",
        waitSeconds: MAIL_TAKE_UP_WAIT_SECONDS,
      };
    }

    case "failed": {
      return {
        success: false,
        retryable: false,
        responseClass: "provider_rejected",
        errorCode: errorCode ?? "resend_send_failed",
      };
    }

    case "unknown": {
      return {
        success: false,
        retryable: false,
        responseClass: "outcome_unknown",
        errorCode: errorCode ?? "outcome_unknown",
      };
    }

    case "not_sent": {
      return {
        success: false,
        retryable: false,
        responseClass: "not_sent",
        errorCode: errorCode ?? "not_sent",
      };
    }

    default: {
      return assertNever(outcome.status);
    }
  }
}

export async function sendEveNotificationEmail(input: {
  record: EveNotificationRecord;
  recipient: EveNotificationRecipient;
  send: typeof sendEmail;
  sender: MailSender;
  supabaseAdmin: AdminSupabaseClient;
  now?: () => Date;
}): Promise<ProviderOutcome> {
  const rendered = renderEveEmailNotification(input.record.envelope);
  let consentUnread = false;
  let outcome: MailOutcome | null = null;

  try {
    outcome = await deliverMail(
      mailClient(input.supabaseAdmin),
      {
        tenantId: input.record.tenantId,
        purpose: "operator_notification",
        source: { kind: "operator_notification", id: input.record.id },
        stagedGiftId: null,
        recipient: {
          kind: "profile",
          id: input.recipient.profileId,
          email: input.recipient.email,
          name: input.recipient.displayName ?? null,
          donorId: null,
        },
        submissionKey: input.record.idempotencyKey,
        followUp: false,
        metadata: {
          source: "eve_operator_notification",
          notificationId: input.record.id,
        },
        content: () => ({
          subject: rendered.subject ?? "Eve operator notification",
          html: rendered.html ?? `<p>${rendered.text}</p>`,
          text: rendered.text,
        }),
      },
      {
        sendEmail: input.send,
        readSender: async () => input.sender,
        evaluateConsent: async (consent) => {
          try {
            return await evaluateEmailConsentRecord({
              supabaseAdmin: input.supabaseAdmin,
              tenantId: consent.tenantId,
              email: consent.email,
              donorId: consent.donorId,
              hardSuppressionsOnly: true,
              messageType: "transactional",
            });
          } catch (error) {
            consentUnread = true;
            throw error;
          }
        },
        now: input.now,
      },
    );
  } catch (error) {
    if (!consentUnread) {
      throw error;
    }
  }

  if (outcome === null) {
    return {
      success: false,
      retryable: true,
      responseClass: "consent_unavailable",
      errorCode: "consent_read_failed",
    };
  }

  return providerOutcomeOf(outcome);
}

async function sendEmailProvider(input: {
  record: EveNotificationRecord;
  recipient: EveNotificationRecipient;
  send: typeof sendEmail;
  supabaseAdmin: AdminSupabaseClient;
  now: () => Date;
}): Promise<ProviderOutcome> {
  const { data: settings, error } = await input.supabaseAdmin
    .from("tenant_email_settings")
    .select(
      "is_connected, default_from_email, default_from_name, reply_to_email, resend_api_key_encrypted",
    )
    .eq("tenant_id", input.record.tenantId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  if (
    !settings?.is_connected ||
    !settings.default_from_email ||
    !settings.resend_api_key_encrypted
  ) {
    return {
      success: false,
      retryable: false,
      responseClass: "configuration_error",
      errorCode: "resend_unavailable",
    };
  }

  return await sendEveNotificationEmail({
    record: input.record,
    recipient: input.recipient,
    send: input.send,
    sender: {
      apiKey: decryptResendApiKey(settings.resend_api_key_encrypted),
      fromEmail: settings.default_from_email,
      fromName: settings.default_from_name ?? "Asymmetric",
      replyToEmail: settings.reply_to_email ?? null,
    },
    supabaseAdmin: input.supabaseAdmin,
    now: input.now,
  });
}

export async function deliverEveNotificationRecord(input: {
  config: EveNotificationChannelConfig;
  consultPolicy: (targetKey: string) => Promise<EvePolicyConsultResult>;
  governance: EveGovernanceSnapshot;
  identity: EveVerifiedAuditIdentity;
  record: EveNotificationRecord;
  supabaseAdmin: AdminSupabaseClient;
  dependencies?: EveNotificationDeliveryDependencies;
}): Promise<void> {
  const clock = input.dependencies?.now ?? (() => new Date());

  if (
    input.record.channel === "discord" &&
    input.record.tenantId.toLowerCase() !==
      process.env.EVE_GITHUB_TENANT_ID?.trim().toLowerCase()
  ) {
    await completeEveNotificationAttempt({
      errorCode: "discord_channel_of_another_organization",
      providerResponseClass: "configuration_error",
      record: input.record,
      status: "terminal_failed",
      supabaseAdmin: input.supabaseAdmin,
    });
    await auditNotification({
      action: "notification.delivery_failed",
      evidence: {
        attempt: input.record.attemptCount + 1,
        channel: input.record.channel,
        providerResponseClass: "configuration_error",
        retryable: false,
      },
      identity: input.identity,
      recordId: input.record.id,
      result: "failed",
      supabaseAdmin: input.supabaseAdmin,
    });

    return;
  }

  const window = input.record.deliveryWindow;

  if (!window) {
    throw new Error(
      "Notification delivery window is unknown: only a claim's answer gives it.",
    );
  }

  const endSuppressed = async (reason: string) => {
    await completeEveNotificationAttempt({
      providerResponseClass: "policy_suppressed",
      record: input.record,
      status: reason === "notification_expired" ? "cancelled" : "suppressed",
      supabaseAdmin: input.supabaseAdmin,
    });
    await auditNotification({
      action: "notification.delivery_suppressed",
      evidence: { channel: input.record.channel, reason },
      identity: input.identity,
      recordId: input.record.id,
      result: "skipped",
      supabaseAdmin: input.supabaseAdmin,
    });
  };

  const deferForRecheck = async (
    providerResponseClass: "deadline_unconfirmed" | "lease_unconfirmed",
  ) => {
    await recordDeferred(() =>
      deferEveNotificationAttempt({
        delaySeconds: DEADLINE_RECHECK_SECONDS,
        providerResponseClass,
        record: input.record,
        supabaseAdmin: input.supabaseAdmin,
      }),
    );
    await auditNotification({
      action: "notification.delivery_deferred",
      evidence: {
        attempt: input.record.attemptCount + 1,
        channel: input.record.channel,
        providerResponseClass,
      },
      identity: input.identity,
      recordId: input.record.id,
      result: "skipped",
      supabaseAdmin: input.supabaseAdmin,
    });
  };

  const leaseTooShortForDiscord = (nowMs: number) =>
    input.record.channel === "discord" &&
    leaseMsSurelyLeft(window, nowMs) <=
      DISCORD_TIMEOUT_MS + LEASE_REPORT_MARGIN_MS;

  const gateSampleMs = performance.now();
  const gateNowMs = performance.timeOrigin + gateSampleMs;

  const gate = evaluateEveNotificationGate({
    config: input.config,
    expiresAt: new Date(
      gateNowMs + deliveryMsLeft(window, gateSampleMs),
    ).toISOString(),
    governance: input.governance,
    now: new Date(gateNowMs).toISOString(),
    severity: input.record.envelope.severity,
    sourcePolicyVersion: input.record.envelope.policyVersion,
  });

  if (
    !gate.allowed &&
    gate.reason === "notification_expired" &&
    msUntilSurelyClosed(window, gateSampleMs) > 0
  ) {
    await deferForRecheck("deadline_unconfirmed");

    return;
  }

  if (!gate.allowed) {
    await endSuppressed(gate.reason);

    return;
  }

  let recipient: EveNotificationRecipient | undefined;

  if (input.record.channel === "email") {
    recipient = (
      await listEveNotificationRecipients({
        supabaseAdmin: input.supabaseAdmin,
        tenantId: input.record.tenantId,
      })
    ).find(
      (value) =>
        value.profileId === input.record.recipientProfileId &&
        value.enabled &&
        !value.optedOut,
    );

    if (!recipient) {
      await completeEveNotificationAttempt({
        providerResponseClass: "recipient_ineligible",
        record: input.record,
        status: "cancelled",
        supabaseAdmin: input.supabaseAdmin,
      });

      return;
    }
  }

  if (leaseTooShortForDiscord(performance.now())) {
    await deferForRecheck("lease_unconfirmed");

    return;
  }

  const policy = await input.consultPolicy(
    `eve_notification:${input.record.id}:${input.record.attemptCount + 1}`,
  );

  if (
    policy.reason === "budget_exhausted" &&
    isNumber(policy.retryAfterSeconds) &&
    Number.isFinite(policy.retryAfterSeconds)
  ) {
    const retryAfterSeconds = policy.retryAfterSeconds;
    await recordDeferred(() =>
      deferEveNotificationAttempt({
        delaySeconds: boundedDelaySeconds(retryAfterSeconds),
        providerResponseClass: "budget_exhausted",
        record: input.record,
        supabaseAdmin: input.supabaseAdmin,
      }),
    );

    return;
  }

  if (policy.decision !== "allow") {
    await completeEveNotificationAttempt({
      errorCode: policy.reason,
      providerResponseClass: "policy_denied",
      record: input.record,
      status: "suppressed",
      supabaseAdmin: input.supabaseAdmin,
    });

    return;
  }

  await auditNotification({
    action: "notification.delivery_started",
    evidence: {
      attempt: input.record.attemptCount + 1,
      channel: input.record.channel,
      destinationClass: input.record.destinationClass,
    },
    identity: input.identity,
    recordId: input.record.id,
    result: "started",
    supabaseAdmin: input.supabaseAdmin,
  });
  const deadlineCheckNowMs = performance.now();

  if (deliveryMsLeft(window, deadlineCheckNowMs) <= 0) {
    if (msUntilSurelyClosed(window, deadlineCheckNowMs) > 0) {
      await deferForRecheck("deadline_unconfirmed");

      return;
    }

    await endSuppressed("notification_expired");

    return;
  }

  if (leaseTooShortForDiscord(deadlineCheckNowMs)) {
    await deferForRecheck("lease_unconfirmed");

    return;
  }

  let outcome: ProviderOutcome;

  if (input.record.channel === "discord") {
    try {
      outcome = await sendDiscordProvider({
        config: input.config,
        fetchDiscord: input.dependencies?.fetchDiscord ?? fetch,
        record: input.record,
      });
    } catch {
      outcome = {
        success: false,
        retryable: true,
        responseClass: "network_error",
        errorCode: "provider_network_error",
      };
    }
  } else {
    if (!recipient) {
      throw new Error("Email notification recipient is unavailable.");
    }

    try {
      outcome = await sendEmailProvider({
        record: input.record,
        recipient,
        send: input.dependencies?.sendEmail ?? sendEmail,
        supabaseAdmin: input.supabaseAdmin,
        now: clock,
      });
    } catch {
      outcome = {
        success: false,
        retryable: true,
        responseClass: "network_error",
        errorCode: "provider_network_error",
        waitSeconds: MAIL_TAKE_UP_WAIT_SECONDS,
      };
    }
  }

  if (outcome.suppressed) {
    await completeEveNotificationAttempt({
      errorCode: outcome.errorCode,
      providerResponseClass: outcome.responseClass,
      record: input.record,
      status: "suppressed",
      supabaseAdmin: input.supabaseAdmin,
    });
    await auditNotification({
      action: "notification.delivery_suppressed",
      evidence: {
        channel: input.record.channel,
        reason: outcome.errorCode,
        providerResponseClass: outcome.responseClass,
      },
      identity: input.identity,
      recordId: input.record.id,
      result: "skipped",
      supabaseAdmin: input.supabaseAdmin,
    });

    return;
  }

  if (outcome.deferred) {
    await recordDeferred(() =>
      deferEveNotificationAttempt({
        delaySeconds: boundedDelaySeconds(outcome.waitSeconds ?? 0),
        providerResponseClass: outcome.responseClass,
        record: input.record,
        supabaseAdmin: input.supabaseAdmin,
      }),
    );
    await auditNotification({
      action: "notification.delivery_deferred",
      evidence: {
        attempt: input.record.attemptCount + 1,
        channel: input.record.channel,
        providerResponseClass: outcome.responseClass,
      },
      identity: input.identity,
      recordId: input.record.id,
      result: "skipped",
      supabaseAdmin: input.supabaseAdmin,
    });

    return;
  }

  const attemptsAfter = input.record.attemptCount + 1;

  const attempt = resolveEveNotificationAttemptState({
    attemptCount: input.record.attemptCount,
    maxAttempts: input.config.maxAttempts,
    outcome,
    retryBaseSeconds: input.config.retryBaseSeconds,
  });

  const complete = () =>
    completeEveNotificationAttempt({
      errorCode: outcome.errorCode,
      providerMessageId: outcome.messageId,
      providerResponseClass: outcome.responseClass,
      record: input.record,
      retryDelaySeconds: attempt.retryDelaySeconds,
      status: attempt.status,
      supabaseAdmin: input.supabaseAdmin,
    });

  await (outcome.success ? recordDelivered(complete) : complete());
  await auditNotification({
    action: outcome.success
      ? "notification.delivery_succeeded"
      : "notification.delivery_failed",
    evidence: {
      attempt: attemptsAfter,
      channel: input.record.channel,
      providerResponseClass: outcome.responseClass,
      retryable: attempt.retryable,
    },
    identity: input.identity,
    recordId: input.record.id,
    result: outcome.success ? "succeeded" : "failed",
    supabaseAdmin: input.supabaseAdmin,
  });
}

import { sendEmail } from "@asym/email";
import {
  renderMergeTags,
  renderTemplateForRecipient,
} from "@asym/email/merge-tag-render";

import { getContributionNotificationPolicy } from "./policy";
import type {
  ContributionNotificationDecision,
  ContributionNotificationMode,
} from "./policy";
import { validateContributionCorrectionTemplate } from "./templates";
import {
  deliverMail,
  suppressionAudit,
  withoutAddress,
} from "../../../email/gateway";
import type {
  MailDependencies,
  MailOutcome,
  MailRpcClient,
} from "../../../email/gateway";
import { coreSurfaceOrigin } from "../../../shared/core-surface-origin";

import type { EmailConsentRecord } from "../../../email/consent";
import type { ContributionActionType } from "../types";
import type {
  ContributionCorrectionTemplateFamily,
  ContributionCorrectionTemplateVariant,
} from "@asym/email/contribution-correction-tags";

export interface ContributionCorrectionNotificationTemplate {
  id: string;
  versionId: string;
  version: number;
  family: ContributionCorrectionTemplateFamily;
  variant: ContributionCorrectionTemplateVariant;
  active: boolean;
  subject: string;
  html: string;
  text: string;
}

export interface ContributionCorrectionNotificationSettings {
  apiKey: string;
  fromEmail: string;
  fromName: string;
  replyToEmail?: string | null;
  taskAssignmentMode?: "actor_only" | "queue_only" | "actor_and_queue";
}

export function donorHistoryLinks() {
  const origin = coreSurfaceOrigin("donor");
  const history = origin ? `${origin}/donor-dashboard/history` : null;

  return {
    donor_portal_link: history,
    receipt_link: history,
    statement_link: history,
  };
}

export interface ContributionCorrectionNotificationInput {
  tenantId: string;
  actionType: ContributionActionType;
  tenantModeOverride?: ContributionNotificationMode | null;
  suppressionReasonRequiredOverride?: boolean | null;
  taskAssignmentMode?: "actor_only" | "queue_only" | "actor_and_queue";
  contributionId?: string | null;
  correctionId: string | null;
  operationAuditEventId: string;
  actorProfileId: string | null;
  recipient: {
    donorId: string | null;
    email: string;
    name: string;
  };
  mergeValues: Record<string, unknown>;
  personalNote?: string | null;
  suppressionReason?: string | null;
  decisionOverride?: ContributionNotificationDecision | null;
  template: ContributionCorrectionNotificationTemplate | null;
  settings: ContributionCorrectionNotificationSettings | null;
  dependencies?: {
    sendEmail?: typeof sendEmail;
    mail?: {
      client: MailRpcClient;
      evaluateConsent: MailDependencies["evaluateConsent"];
    };
    logNotificationEvent?: (
      event: ContributionCorrectionNotificationEvent,
    ) => Promise<ContributionCorrectionNotificationLogResult>;
    recordNotificationTaskIds?: (
      input: ContributionCorrectionNotificationTaskLinkInput,
    ) => Promise<void>;
    createFollowUpTask?: (
      input: ContributionCorrectionNotificationTaskInput,
    ) => Promise<string[]>;
  };
}

export interface ContributionCorrectionNotificationEvent {
  tenantId: string;
  idempotencyKey: string;
  operationAuditEventId: string;
  correctionId: string | null;
  actionType: ContributionActionType;
  decision: ContributionNotificationDecision;
  templateId?: string | null;
  templateVersionId?: string | null;
  templateFamily?: string | null;
  templateVariant?: string | null;
  templateVersion?: number | null;
  recipientDonorId: string | null;
  emailSendLogId?: string | null;
  policySnapshot?: Record<string, unknown>;
  suppressionReason?: string | null;
  personalNotePresent: boolean;
  errorCode?: string | null;
  errorMessage?: string | null;
  taskIds?: string[];
}

export interface ContributionCorrectionNotificationLogResult {
  eventId: string;
  taskIds?: string[];
}

export interface ContributionCorrectionNotificationTaskInput {
  tenantId: string;
  actorProfileId: string | null;
  notificationEventId: string | null;
  operationAuditEventId: string;
  correctionId: string | null;
  contributionId?: string | null;
  actionType: ContributionActionType;
  recipientDonorId: string | null;
  assignmentMode: "actor_only" | "queue_only" | "actor_and_queue";
  reason: string;
}

export interface ContributionCorrectionNotificationTaskLinkInput {
  notificationEventId: string;
  taskIds: string[];
}

function buildProviderIdempotencyKey(input: {
  tenantId: string;
  operationAuditEventId: string;
  donorId: string;
  family: string;
  variant: string;
}) {
  return [
    "correction-notification",
    input.tenantId,
    input.operationAuditEventId,
    input.donorId,
    input.family,
    input.variant,
  ].join("/");
}

function buildDecisionIdempotencyKey(input: {
  tenantId: string;
  operationAuditEventId: string;
  donorId: string;
  actionType: ContributionActionType;
  decision: ContributionNotificationDecision;
  reason?: string;
}) {
  return [
    "correction-notification",
    input.tenantId,
    input.operationAuditEventId,
    input.donorId,
    input.actionType,
    input.decision,
    input.reason ?? "default",
  ].join("/");
}

function normalizeTaskIds(taskIds: string[] | null | undefined): string[] {
  return Array.isArray(taskIds)
    ? taskIds.filter((taskId) => taskId.trim().length > 0)
    : [];
}

function errorMessageFromUnknown(error: unknown, fallback: string) {
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : fallback;
}

async function logEvent(
  input: ContributionCorrectionNotificationInput,
  event: Omit<ContributionCorrectionNotificationEvent, "tenantId">,
): Promise<ContributionCorrectionNotificationLogResult | null> {
  const result = await input.dependencies?.logNotificationEvent?.({
    tenantId: input.tenantId,
    ...event,
  });

  return result
    ? {
        eventId: result.eventId,
        taskIds: normalizeTaskIds(result.taskIds),
      }
    : null;
}

async function createTaskIntent(
  input: ContributionCorrectionNotificationInput,
  reason: string,
  notificationEventId: string | null,
): Promise<string[]> {
  const assignmentMode =
    input.taskAssignmentMode ??
    input.settings?.taskAssignmentMode ??
    "actor_and_queue";

  return (
    (await input.dependencies?.createFollowUpTask?.({
      tenantId: input.tenantId,
      actorProfileId: input.actorProfileId,
      notificationEventId,
      operationAuditEventId: input.operationAuditEventId,
      correctionId: input.correctionId,
      contributionId: input.contributionId,
      actionType: input.actionType,
      recipientDonorId: input.recipient.donorId,
      assignmentMode,
      reason,
    })) ?? []
  );
}

async function createOrReuseTaskIntent(input: {
  notificationInput: ContributionCorrectionNotificationInput;
  logResult: ContributionCorrectionNotificationLogResult | null;
  reason: string;
}) {
  const existingTaskIds = normalizeTaskIds(input.logResult?.taskIds);

  if (existingTaskIds.length > 0) {
    return existingTaskIds;
  }

  const taskIds = await createTaskIntent(
    input.notificationInput,
    input.reason,
    input.logResult?.eventId ?? null,
  );

  if (input.logResult?.eventId && taskIds.length > 0) {
    await input.notificationInput.dependencies?.recordNotificationTaskIds?.({
      notificationEventId: input.logResult.eventId,
      taskIds,
    });
  }

  return taskIds;
}

async function blockNotification(
  input: ContributionCorrectionNotificationInput,
  message: string,
  errorCode: string,
) {
  const policy = getContributionNotificationPolicy({
    actionType: input.actionType,
    tenantModeOverride: input.tenantModeOverride,
    suppressionReasonRequiredOverride: input.suppressionReasonRequiredOverride,
  });

  const policySnapshot = {
    mode: policy.mode,
    suppressionReasonRequired: policy.suppressionReasonRequired,
  };

  const logResult = await logEvent(input, {
    idempotencyKey: buildDecisionIdempotencyKey({
      tenantId: input.tenantId,
      operationAuditEventId: input.operationAuditEventId,
      donorId: input.recipient.donorId ?? "unknown-donor",
      actionType: input.actionType,
      decision: "blocked",
      reason: errorCode,
    }),
    operationAuditEventId: input.operationAuditEventId,
    correctionId: input.correctionId,
    actionType: input.actionType,
    decision: "blocked",
    policySnapshot,
    recipientDonorId: input.recipient.donorId,
    personalNotePresent: Boolean(input.personalNote?.trim()),
    errorCode,
    errorMessage: message,
    taskIds: [],
  });

  const taskIds = await createOrReuseTaskIntent({
    notificationInput: input,
    logResult,
    reason: message,
  });

  return {
    decision: "blocked" as const,
    taskIds,
    error: {
      code: errorCode,
      message,
    },
  };
}

function consentBlockMessage(consent: EmailConsentRecord): string {
  switch (consent.reason) {
    case "do_not_contact": {
      return "The donor has opted out of all outbound contact (do_not_contact), so the correction notice was not emailed.";
    }

    case "do_not_email": {
      return "The donor has opted out of email (do_not_email), so the correction notice was not emailed.";
    }

    case "suppressed": {
      return `The donor address is on the email suppression list (${
        consent.suppression_type ?? "suppressed"
      }), so the correction notice was not emailed.`;
    }

    default: {
      return "The consent check refused this address, so the correction notice was not emailed.";
    }
  }
}

/**
 * The consent gate forbade this transactional correction notice. Record the
 * decision and raise a follow-up task so staff know
 * a money-change notice could not be delivered and can reach the donor another
 * way. Never sends.
 */
async function suppressForConsent(
  input: ContributionCorrectionNotificationInput,
  consent: EmailConsentRecord,
  policySnapshot: Record<string, unknown>,
  emailSendLogId: string | null,
) {
  const errorCode = `consent_${consent.reason ?? "refused"}`;
  const message = consentBlockMessage(consent);

  const idempotencyKey = buildDecisionIdempotencyKey({
    tenantId: input.tenantId,
    operationAuditEventId: input.operationAuditEventId,
    donorId: input.recipient.donorId ?? "unknown-donor",
    actionType: input.actionType,
    decision: "suppressed",
    reason: errorCode,
  });

  const logResult = await logEvent(input, {
    idempotencyKey,
    operationAuditEventId: input.operationAuditEventId,
    correctionId: input.correctionId,
    actionType: input.actionType,
    decision: "suppressed",
    templateId: input.template?.id ?? null,
    templateVersionId: input.template?.versionId ?? null,
    templateFamily: input.template?.family ?? null,
    templateVariant: input.template?.variant ?? null,
    templateVersion: input.template?.version ?? null,
    recipientDonorId: input.recipient.donorId,
    policySnapshot,
    suppressionReason: message,
    emailSendLogId,
    personalNotePresent: Boolean(input.personalNote?.trim()),
    errorCode,
    errorMessage: message,
    taskIds: [],
  });

  const taskIds = await createOrReuseTaskIntent({
    notificationInput: input,
    logResult,
    reason: message,
  });

  return { decision: "suppressed" as const, taskIds };
}

export async function sendContributionCorrectionNotification(
  input: ContributionCorrectionNotificationInput,
) {
  const policy = getContributionNotificationPolicy({
    actionType: input.actionType,
    tenantModeOverride: input.tenantModeOverride,
    suppressionReasonRequiredOverride: input.suppressionReasonRequiredOverride,
  });

  const policySnapshot = {
    mode: policy.mode,
    suppressionReasonRequired: policy.suppressionReasonRequired,
  };

  if (input.decisionOverride === "suppressed") {
    if (policy.suppressionReasonRequired && !input.suppressionReason?.trim()) {
      throw new Error("A suppression reason is required.");
    }

    await logEvent(input, {
      idempotencyKey: buildDecisionIdempotencyKey({
        tenantId: input.tenantId,
        operationAuditEventId: input.operationAuditEventId,
        donorId: input.recipient.donorId ?? "unknown-donor",
        actionType: input.actionType,
        decision: "suppressed",
      }),
      operationAuditEventId: input.operationAuditEventId,
      correctionId: input.correctionId,
      actionType: input.actionType,
      decision: "suppressed",
      policySnapshot,
      recipientDonorId: input.recipient.donorId,
      suppressionReason: input.suppressionReason ?? null,
      personalNotePresent: Boolean(input.personalNote?.trim()),
    });

    return { decision: "suppressed" as const, taskIds: [] };
  }

  if (
    (policy.mode === "staff_chooses" || policy.mode === "always_ask") &&
    !input.decisionOverride
  ) {
    await logEvent(input, {
      idempotencyKey: buildDecisionIdempotencyKey({
        tenantId: input.tenantId,
        operationAuditEventId: input.operationAuditEventId,
        donorId: input.recipient.donorId ?? "unknown-donor",
        actionType: input.actionType,
        decision: "not_required",
      }),
      operationAuditEventId: input.operationAuditEventId,
      correctionId: input.correctionId,
      actionType: input.actionType,
      decision: "not_required",
      policySnapshot,
      recipientDonorId: input.recipient.donorId,
      personalNotePresent: Boolean(input.personalNote?.trim()),
    });

    return { decision: "not_required" as const, taskIds: [] };
  }

  if (!input.recipient.email.trim()) {
    return await blockNotification(
      input,
      "Missing donor email address for contribution correction notification.",
      "missing_recipient_email",
    );
  }

  if (!input.template) {
    return await blockNotification(
      input,
      "Missing active contribution correction template.",
      "missing_template",
    );
  }

  if (!input.settings) {
    return await blockNotification(
      input,
      "Tenant email sending is not connected for contribution correction notifications.",
      "missing_email_settings",
    );
  }

  if (!input.template.active) {
    return await blockNotification(
      input,
      "Contribution correction template is inactive.",
      "inactive_template",
    );
  }

  const validation = validateContributionCorrectionTemplate({
    family: input.template.family,
    variant: input.template.variant,
    html: input.template.html,
    text: input.template.text,
    active: true,
  });

  if (!validation.valid) {
    return await blockNotification(
      input,
      validation.errors.join("; "),
      "invalid_template",
    );
  }

  const historyLinks = donorHistoryLinks();

  if (
    !historyLinks.donor_portal_link ||
    Object.entries(historyLinks).some(
      ([key, url]) =>
        Object.hasOwn(input.mergeValues, key) && input.mergeValues[key] !== url,
    )
  ) {
    return await blockNotification(
      input,
      "A verified Core donor history link is required.",
      "invalid_donor_history_link",
    );
  }

  const mergeValues = {
    ...input.mergeValues,
    ...historyLinks,
    personal_note: input.personalNote?.trim() ?? "",
  };

  const rendered = (() => {
    try {
      return renderTemplateForRecipient(
        {
          html: input.template.html,
          text: input.template.text,
        },
        mergeValues,
        {},
        {
          messageType: "transactional",
        },
      );
    } catch (error) {
      return new Error(
        errorMessageFromUnknown(
          error,
          "Failed to render contribution correction notification.",
        ),
      );
    }
  })();

  if (rendered instanceof Error) {
    return await blockNotification(
      input,
      errorMessageFromUnknown(
        rendered,
        "Failed to render contribution correction notification.",
      ),
      "render_failed",
    );
  }

  const renderedSubject = (() => {
    try {
      return renderMergeTags(input.template.subject, mergeValues, {
        messageType: "transactional",
        escapeHtml: false,
      });
    } catch (error) {
      return new Error(
        errorMessageFromUnknown(
          error,
          "Failed to render contribution correction notification subject.",
        ),
      );
    }
  })();

  if (renderedSubject instanceof Error) {
    return await blockNotification(
      input,
      errorMessageFromUnknown(
        renderedSubject,
        "Failed to render contribution correction notification subject.",
      ),
      "render_failed",
    );
  }

  const settings = input.settings;
  const template = input.template;
  const mail = input.dependencies?.mail;

  if (!mail) {
    return await blockNotification(
      input,
      "The mail gateway is not available, so the correction notice was not sent.",
      "mail_gateway_missing",
    );
  }

  const donorId = input.recipient.donorId;

  if (!donorId) {
    return await blockNotification(
      input,
      "The correction notice names no donor record, so it was not sent.",
      "recipient_unidentified",
    );
  }

  const idempotencyKey = buildProviderIdempotencyKey({
    tenantId: input.tenantId,
    operationAuditEventId: input.operationAuditEventId,
    donorId,
    family: template.family,
    variant: template.variant,
  });

  const logOutcome = (
    decision: ContributionNotificationDecision,
    emailSendLogId: string | null,
    errorCode: string | null,
    errorMessage: string | null,
  ) =>
    logEvent(input, {
      idempotencyKey,
      operationAuditEventId: input.operationAuditEventId,
      correctionId: input.correctionId,
      actionType: input.actionType,
      decision,
      templateId: template.id,
      templateVersionId: template.versionId,
      templateFamily: template.family,
      templateVariant: template.variant,
      templateVersion: template.version,
      recipientDonorId: donorId,
      emailSendLogId,
      policySnapshot,
      personalNotePresent: Boolean(input.personalNote?.trim()),
      errorCode,
      errorMessage,
      taskIds: [],
    });

  let outcome: MailOutcome;

  try {
    outcome = await deliverMail(
      mail.client,
      {
        tenantId: input.tenantId,
        purpose: "correction_notice",
        source: {
          kind: "operation_audit_event",
          id: input.operationAuditEventId,
        },
        stagedGiftId: null,
        recipient: {
          kind: "donor",
          id: donorId,
          email: input.recipient.email,
          name: input.recipient.name,
          donorId,
        },
        submissionKey: idempotencyKey,
        followUp: false,
        templateId: template.id,
        templateVersionId: template.versionId,
        metadata: {
          source: "contribution_correction_notification",
          correctionId: input.correctionId,
          operationAuditEventId: input.operationAuditEventId,
          templateFamily: template.family,
          templateVariant: template.variant,
        },
        content: () => ({
          subject: renderedSubject,
          html: rendered.html,
          text: rendered.text,
        }),
      },
      {
        sendEmail: input.dependencies?.sendEmail ?? sendEmail,
        readSender: async () => ({
          apiKey: settings.apiKey,
          fromEmail: settings.fromEmail,
          fromName: settings.fromName,
          replyToEmail: settings.replyToEmail ?? null,
        }),
        evaluateConsent: mail.evaluateConsent,
        audit: suppressionAudit(mail.client),
      },
    );
  } catch (error) {
    const errorMessage = withoutAddress(
      errorMessageFromUnknown(
        error,
        "The mail gateway refused the correction notice.",
      ),
    );

    const logResult = await logOutcome(
      "failed",
      null,
      "mail_gateway_error",
      errorMessage,
    );

    const taskIds = await createOrReuseTaskIntent({
      notificationInput: input,
      logResult,
      reason: errorMessage ?? "The mail gateway refused the correction notice.",
    });

    return {
      decision: "failed" as const,
      taskIds,
      messageId: undefined,
      templateVersionId: template.versionId,
    };
  }

  if (outcome.status === "suppressed") {
    return await suppressForConsent(
      input,
      outcome.consent,
      policySnapshot,
      outcome.recordId || null,
    );
  }

  const decision: ContributionNotificationDecision =
    outcome.status === "sent" ? "sent" : "failed";

  const unconfirmed =
    outcome.status === "pending" ||
    outcome.status === "submitting" ||
    outcome.status === "unknown";

  const errorCode =
    decision === "sent"
      ? null
      : unconfirmed
        ? "delivery_unconfirmed"
        : (outcome.errorCode ?? outcome.status);

  const errorMessage =
    decision === "sent"
      ? null
      : unconfirmed
        ? "The mail provider did not answer, so whether the correction notice was sent is not known yet."
        : (withoutAddress(outcome.errorMessage) ??
          "Contribution correction email failed.");

  const logResult = await logOutcome(
    decision,
    outcome.recordId || null,
    errorCode,
    errorMessage,
  );

  const taskIds =
    decision === "failed"
      ? await createOrReuseTaskIntent({
          notificationInput: input,
          logResult,
          reason: errorMessage ?? "Contribution correction email failed.",
        })
      : [];

  return {
    decision,
    taskIds,
    messageId: outcome.messageId ?? undefined,
    templateVersionId: template.versionId,
  };
}

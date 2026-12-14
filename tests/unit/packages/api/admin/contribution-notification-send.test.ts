import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { suppressionAuditMock } = vi.hoisted(() => ({
  suppressionAuditMock: vi.fn(),
}));

import { sendContributionCorrectionNotification } from "../../../../../packages/api/src/admin/contribution-operations/notifications/send";
import { mailRpc } from "../email/mail-gateway-emulation";

const allowedConsent = {
  allowed: true,
  reason: null,
  suppression_type: null,
  flags: { donor_found: true, do_not_contact: false, do_not_email: false },
  suppressions: [],
  message_type: "transactional" as const,
  rule_version: "test",
};

function mailGateway(consent: Record<string, unknown> = allowedConsent) {
  const world = {
    logs: [] as Record<string, unknown>[],
    gift: () => undefined,
  };

  const evaluateConsent = vi.fn().mockResolvedValue(consent);

  return {
    world,
    evaluateConsent,
    mail: {
      client: {
        rpc: async (name: string, args: Record<string, unknown>) => {
          if (name === "record_mail_suppression_audit") {
            suppressionAuditMock(args);

            return { data: "audit-1", error: null };
          }

          return (
            (await mailRpc(world, name, args)) ?? {
              data: null,
              error: { code: "42883", message: `no ${name}` },
            }
          );
        },
      },
      evaluateConsent,
    },
  };
}

const activeRefundTemplate = {
  id: "template_1",
  versionId: "version_1",
  version: 3,
  family: "refund_notification" as const,
  variant: "refund_completed" as const,
  active: true,
  subject: "Your refund for {{donation_amount}}",
  html: "<p>{{full_name}} {{gift_date}} {{donation_amount}} {{refund_amount}} {{donor_portal_link}} {{personal_note}}</p>",
  text: "{{full_name}} {{gift_date}} {{donation_amount}} {{refund_amount}} {{donor_portal_link}} {{personal_note}}",
};

const connectedSettings = {
  apiKey: "re_test",
  fromEmail: "finance@example.com",
  fromName: "Finance Team",
};

const baseInput = {
  tenantId: "tenant_1",
  actionType: "refund" as const,
  correctionId: "correction_1",
  operationAuditEventId: "audit_1",
  actorProfileId: "actor_1",
  recipient: {
    donorId: "donor_1",
    email: "donor@example.com",
    name: "Donor One",
  },
  mergeValues: {
    full_name: "Donor One",
    org_name: "Give Hope",
    gift_date: "May 1, 2026",
    donation_amount: "$100.00",
    refund_amount: "$100.00",
    donor_portal_link: "https://donor.asymmetric.al/donor-dashboard/history",
    support_contact_link: "https://example.com/support",
  },
  personalNote: "Thank you for your patience.",
};

describe("sendContributionCorrectionNotification", () => {
  beforeEach(() =>
    vi.stubEnv("NEXT_PUBLIC_DONOR_URL", "https://donor.asymmetric.al"),
  );
  afterEach(() => vi.unstubAllEnvs());

  it.each(["donor_portal_link", "receipt_link", "statement_link"])(
    "blocks a forged %s before delivery",
    async (key) => {
      const gateway = mailGateway();

      const sendEmail = vi
        .fn()
        .mockResolvedValue({ success: true, messageId: "recording" });

      const logNotificationEvent = vi
        .fn()
        .mockResolvedValue({ eventId: "event_1" });

      const result = await sendContributionCorrectionNotification({
        ...baseInput,
        template: activeRefundTemplate,
        settings: connectedSettings,
        mergeValues: {
          ...baseInput.mergeValues,
          [key]: "https://org.example/donor-dashboard/history",
        },
        dependencies: { sendEmail, logNotificationEvent, mail: gateway.mail },
      });

      expect(result.decision).toBe("blocked");
      expect(sendEmail).not.toHaveBeenCalled();
      expect(gateway.world.logs).toHaveLength(0);
      expect(logNotificationEvent).toHaveBeenCalledWith(
        expect.objectContaining({ decision: "blocked" }),
      );
    },
  );

  it("records a blocked notification and follow-up without mail if the donor origin is missing", async () => {
    vi.stubEnv("NEXT_PUBLIC_DONOR_URL", undefined);
    vi.stubEnv("DONOR_APP_URL", undefined);
    const sendEmail = vi.fn();
    const createFollowUpTask = vi.fn().mockResolvedValue(["task_1"]);
    const gateway = mailGateway();

    const result = await sendContributionCorrectionNotification({
      ...baseInput,
      template: activeRefundTemplate,
      settings: connectedSettings,
      dependencies: { sendEmail, createFollowUpTask, mail: gateway.mail },
    });

    expect(result).toMatchObject({
      decision: "blocked",
      taskIds: ["task_1"],
      error: { code: "invalid_donor_history_link" },
    });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(gateway.world.logs).toHaveLength(0);
  });

  it("sends active correction templates through Resend and logs the decision", async () => {
    const sendEmail = vi.fn().mockResolvedValue({
      success: true,
      messageId: "msg_1",
      correlationId: "corr_1",
      retryCount: 0,
    });

    const logNotificationEvent = vi
      .fn()
      .mockResolvedValue({ eventId: "event_1" });

    const gateway = mailGateway();

    const result = await sendContributionCorrectionNotification({
      ...baseInput,
      template: {
        id: "template_1",
        versionId: "version_1",
        version: 3,
        family: "refund_notification",
        variant: "refund_completed",
        active: true,
        subject: "Your refund for {{donation_amount}}",
        html: "<p>{{full_name}} {{gift_date}} {{donation_amount}} {{refund_amount}} {{donor_portal_link}} {{personal_note}}</p>",
        text: "{{full_name}} {{gift_date}} {{donation_amount}} {{refund_amount}} {{donor_portal_link}} {{personal_note}}",
      },
      settings: {
        apiKey: "re_test",
        fromEmail: "finance@example.com",
        fromName: "Finance Team",
      },
      dependencies: {
        sendEmail,
        logNotificationEvent,
        mail: gateway.mail,
      },
    });

    expect(result.decision).toBe("sent");
    expect(gateway.world.logs).toHaveLength(1);
    expect(gateway.world.logs[0]).toMatchObject({
      id: "mail-1",
      status: "sent",
      purpose: "correction_notice",
      source_kind: "operation_audit_event",
      source_id: "audit_1",
      staged_gift_id: null,
      recipient_kind: "donor",
      recipient_id: "donor_1",
      idempotency_key:
        "correction-notification/tenant_1/audit_1/donor_1/refund_notification/refund_completed",
      template_id: "template_1",
      template_version_id: "version_1",
    });
    expect(JSON.stringify(gateway.world.logs[0])).not.toContain("@");
    const options = sendEmail.mock.calls[0]![1];
    expect(options.to).toEqual({
      email: baseInput.recipient.email,
      name: baseInput.recipient.name,
    });
    expect(options.tags).toEqual([{ name: "asym_record", value: "1" }]);
    expect(options.customArgs).toBeUndefined();
    const logged = logNotificationEvent.mock.calls[0]![0];
    expect(logged).toMatchObject({ emailSendLogId: "mail-1" });
    expect(logged).not.toHaveProperty("recipientEmail");
    expect(logged).not.toHaveProperty("providerStatus");
    expect(logged).not.toHaveProperty("providerMessageId");
    expect(sendEmail).toHaveBeenCalledWith(
      "re_test",
      expect.objectContaining({
        idempotencyKey:
          "correction-notification/tenant_1/audit_1/donor_1/refund_notification/refund_completed",
        subject: "Your refund for $100.00",
        html: expect.stringContaining("Thank you for your patience."),
      }),
    );
    expect(logNotificationEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: "sent",
        idempotencyKey:
          "correction-notification/tenant_1/audit_1/donor_1/refund_notification/refund_completed",
        templateFamily: "refund_notification",
        templateVariant: "refund_completed",
      }),
    );
  });

  it("blocks invalid templates, audits the failure, and creates follow-up task intent", async () => {
    const sendEmail = vi.fn();

    const logNotificationEvent = vi
      .fn()
      .mockResolvedValue({ eventId: "event_1" });

    const createFollowUpTask = vi.fn().mockResolvedValue(["task_1", "task_2"]);
    const recordNotificationTaskIds = vi.fn();

    const result = await sendContributionCorrectionNotification({
      ...baseInput,
      template: {
        id: "template_1",
        versionId: "version_1",
        version: 3,
        family: "refund_notification",
        variant: "refund_completed",
        active: true,
        subject: "Refund update",
        html: "<p>{{full_name}}</p>",
        text: "{{full_name}}",
      },
      settings: {
        apiKey: "re_test",
        fromEmail: "finance@example.com",
        fromName: "Finance Team",
      },
      dependencies: {
        sendEmail,
        logNotificationEvent,
        createFollowUpTask,
        recordNotificationTaskIds,
      },
    });

    expect(result.decision).toBe("blocked");
    expect(result.taskIds).toEqual(["task_1", "task_2"]);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(logNotificationEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: "blocked",
        errorCode: "invalid_template",
      }),
    );
    expect(createFollowUpTask).toHaveBeenCalledWith(
      expect.objectContaining({
        assignmentMode: "actor_and_queue",
        notificationEventId: "event_1",
        reason: expect.stringContaining("Missing required merge tag"),
      }),
    );
    expect(recordNotificationTaskIds).toHaveBeenCalledWith({
      notificationEventId: "event_1",
      taskIds: ["task_1", "task_2"],
    });
  });

  it("reuses task ids from an existing notification event instead of creating duplicate tasks", async () => {
    const logNotificationEvent = vi
      .fn()
      .mockResolvedValue({ eventId: "event_1", taskIds: ["task_existing"] });

    const createFollowUpTask = vi.fn();

    const result = await sendContributionCorrectionNotification({
      ...baseInput,
      template: null,
      settings: {
        apiKey: "re_test",
        fromEmail: "finance@example.com",
        fromName: "Finance Team",
      },
      dependencies: {
        logNotificationEvent,
        createFollowUpTask,
      },
    });

    expect(result.decision).toBe("blocked");
    expect(result.taskIds).toEqual(["task_existing"]);
    expect(createFollowUpTask).not.toHaveBeenCalled();
  });

  it("blocks missing tenant email settings with a specific task reason", async () => {
    const logNotificationEvent = vi
      .fn()
      .mockResolvedValue({ eventId: "event_1" });

    const createFollowUpTask = vi.fn().mockResolvedValue(["task_1"]);

    const result = await sendContributionCorrectionNotification({
      ...baseInput,
      template: {
        id: "template_1",
        versionId: "version_1",
        version: 3,
        family: "refund_notification",
        variant: "refund_completed",
        active: true,
        subject: "Refund update",
        html: "<p>{{full_name}} {{gift_date}} {{donation_amount}} {{refund_amount}} {{donor_portal_link}}</p>",
        text: "{{full_name}} {{gift_date}} {{donation_amount}} {{refund_amount}} {{donor_portal_link}}",
      },
      settings: null,
      dependencies: {
        logNotificationEvent,
        createFollowUpTask,
      },
    });

    expect(result.decision).toBe("blocked");
    expect(logNotificationEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: "blocked",
        errorCode: "missing_email_settings",
      }),
    );
    expect(createFollowUpTask).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: expect.stringContaining("email sending is not connected"),
      }),
    );
  });

  it("audits provider exceptions and creates a follow-up task", async () => {
    const sendEmail = vi.fn().mockRejectedValue(new Error("resend timeout"));

    const logNotificationEvent = vi
      .fn()
      .mockResolvedValue({ eventId: "event_1" });

    const createFollowUpTask = vi.fn().mockResolvedValue(["task_1"]);
    const gateway = mailGateway();

    const result = await sendContributionCorrectionNotification({
      ...baseInput,
      template: {
        id: "template_1",
        versionId: "version_1",
        version: 3,
        family: "refund_notification",
        variant: "refund_completed",
        active: true,
        subject: "Refund update",
        html: "<p>{{full_name}} {{gift_date}} {{donation_amount}} {{refund_amount}} {{donor_portal_link}}</p>",
        text: "{{full_name}} {{gift_date}} {{donation_amount}} {{refund_amount}} {{donor_portal_link}}",
      },
      settings: {
        apiKey: "re_test",
        fromEmail: "finance@example.com",
        fromName: "Finance Team",
      },
      dependencies: {
        sendEmail,
        logNotificationEvent,
        createFollowUpTask,
        mail: gateway.mail,
      },
    });

    expect(result.decision).toBe("failed");
    expect(result.taskIds).toEqual(["task_1"]);
    expect(gateway.world.logs[0]).toMatchObject({ status: "submitting" });
    expect(logNotificationEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: "failed",
        errorCode: "delivery_unconfirmed",
        emailSendLogId: "mail-1",
      }),
    );
    expect(createFollowUpTask).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: expect.stringContaining("did not answer"),
      }),
    );
  });

  it("AL-2681 P3: without the mail gateway a notice is blocked and nothing is sent", async () => {
    const sendEmail = vi.fn();

    const logNotificationEvent = vi
      .fn()
      .mockResolvedValue({ eventId: "event_1" });

    const result = await sendContributionCorrectionNotification({
      ...baseInput,
      template: activeRefundTemplate,
      settings: connectedSettings,
      dependencies: { sendEmail, logNotificationEvent },
    });

    expect(result.decision).toBe("blocked");
    expect(sendEmail).not.toHaveBeenCalled();
    expect(logNotificationEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: "blocked",
        errorCode: "mail_gateway_missing",
      }),
    );
  });

  it("AL-2681 P3: a notice that names no donor is blocked and nothing is sent", async () => {
    const sendEmail = vi.fn();

    const logNotificationEvent = vi
      .fn()
      .mockResolvedValue({ eventId: "event_1" });

    const gateway = mailGateway();

    const result = await sendContributionCorrectionNotification({
      ...baseInput,
      recipient: { donorId: null, email: "donor@example.com", name: "Donor" },
      template: activeRefundTemplate,
      settings: connectedSettings,
      dependencies: { sendEmail, logNotificationEvent, mail: gateway.mail },
    });

    expect(result.decision).toBe("blocked");
    expect(sendEmail).not.toHaveBeenCalled();
    expect(gateway.world.logs).toHaveLength(0);
    expect(logNotificationEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: "blocked",
        errorCode: "recipient_unidentified",
      }),
    );
  });

  it("requires a reason when suppressing money-change notifications", async () => {
    await expect(
      sendContributionCorrectionNotification({
        ...baseInput,
        decisionOverride: "suppressed",
        suppressionReason: null,
        template: null,
        settings: null,
        dependencies: {},
      }),
    ).rejects.toThrow("suppression reason");
  });

  it("does not auto-send always-ask notifications without a staff decision", async () => {
    const sendEmail = vi.fn();

    const logNotificationEvent = vi
      .fn()
      .mockResolvedValue({ eventId: "event_1" });

    const result = await sendContributionCorrectionNotification({
      ...baseInput,
      actionType: "designation_correction",
      mergeValues: {
        ...baseInput.mergeValues,
        previous_designation_name: "General Fund",
        corrected_designation_name: "Clean Water Initiative",
      },
      template: {
        id: "template_1",
        versionId: "version_1",
        version: 3,
        family: "designation_correction_notification",
        variant: "designation_changed",
        active: true,
        subject: "Designation updated",
        html: "<p>{{full_name}} {{gift_date}} {{previous_designation_name}} {{corrected_designation_name}} {{donor_portal_link}}</p>",
        text: "{{full_name}} {{gift_date}} {{previous_designation_name}} {{corrected_designation_name}} {{donor_portal_link}}",
      },
      settings: {
        apiKey: "re_test",
        fromEmail: "finance@example.com",
        fromName: "Finance Team",
      },
      dependencies: {
        sendEmail,
        logNotificationEvent,
      },
    });

    expect(result).toEqual({ decision: "not_required", taskIds: [] });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(logNotificationEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: "not_required",
        policySnapshot: expect.objectContaining({ mode: "always_ask" }),
      }),
    );
  });

  it("suppresses the notice, audits it, and raises a follow-up task when consent forbids", async () => {
    const sendEmail = vi.fn();

    const logNotificationEvent = vi
      .fn()
      .mockResolvedValue({ eventId: "event_1" });

    const createFollowUpTask = vi.fn().mockResolvedValue(["task_1"]);

    const gateway = mailGateway({
      ...allowedConsent,
      allowed: false,
      reason: "do_not_contact",
      flags: { donor_found: true, do_not_contact: true, do_not_email: false },
    });

    const result = await sendContributionCorrectionNotification({
      ...baseInput,
      template: activeRefundTemplate,
      settings: connectedSettings,
      dependencies: {
        sendEmail,
        logNotificationEvent,
        createFollowUpTask,
        mail: gateway.mail,
      },
    });

    expect(result.decision).toBe("suppressed");
    expect(result.taskIds).toEqual(["task_1"]);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(gateway.evaluateConsent).toHaveBeenCalledWith({
      tenantId: "tenant_1",
      email: "donor@example.com",
      donorId: "donor_1",
    });
    expect(gateway.world.logs[0]).toMatchObject({
      status: "suppressed",
      purpose: "correction_notice",
      recipient_id: "donor_1",
    });
    expect(suppressionAuditMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        p_email_send_log_id: "mail-1",
        p_details: expect.objectContaining({
          source: "correction_notice",
          reason: "do_not_contact",
          recipientKind: "donor",
          recipientId: "donor_1",
        }),
      }),
    );
    expect(JSON.stringify(suppressionAuditMock.mock.calls)).not.toContain("@");
    expect(logNotificationEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: "suppressed",
        errorCode: "consent_do_not_contact",
        emailSendLogId: "mail-1",
      }),
    );
    expect(createFollowUpTask).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: expect.stringContaining("opted out of all outbound contact"),
      }),
    );
  });

  it("sends normally when the consent gate allows the recipient", async () => {
    const sendEmail = vi.fn().mockResolvedValue({
      success: true,
      messageId: "msg_1",
      correlationId: "corr_1",
      retryCount: 0,
    });

    const logNotificationEvent = vi
      .fn()
      .mockResolvedValue({ eventId: "event_1" });

    const gateway = mailGateway();

    const result = await sendContributionCorrectionNotification({
      ...baseInput,
      template: activeRefundTemplate,
      settings: connectedSettings,
      dependencies: { sendEmail, logNotificationEvent, mail: gateway.mail },
    });

    expect(gateway.evaluateConsent).toHaveBeenCalledWith({
      tenantId: "tenant_1",
      email: "donor@example.com",
      donorId: "donor_1",
    });
    expect(result.decision).toBe("sent");
    expect(sendEmail).toHaveBeenCalledWith(
      "re_test",
      expect.objectContaining({
        to: { email: "donor@example.com", name: "Donor One" },
        subject: "Your refund for $100.00",
      }),
    );
    expect(suppressionAuditMock).not.toHaveBeenCalled();
  });

  it("honors tenant policy overrides when deciding suppression requirements", async () => {
    await expect(
      sendContributionCorrectionNotification({
        ...baseInput,
        decisionOverride: "suppressed",
        suppressionReasonRequiredOverride: false,
        suppressionReason: null,
        template: null,
        settings: null,
        dependencies: {
          logNotificationEvent: vi
            .fn()
            .mockResolvedValue({ eventId: "event_1" }),
        },
      }),
    ).resolves.toEqual({ decision: "suppressed", taskIds: [] });
  });
});

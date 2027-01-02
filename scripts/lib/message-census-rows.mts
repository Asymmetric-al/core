import type { SendFunction } from "./message-census-tree.mts";

export type { SendFunction } from "./message-census-tree.mts";

export const RUNTIME_DISPOSITIONS = [
  "target_live_candidate",
  "reserved",
  "history_only_alias",
  "remove_or_retire",
  "operational_test",
  "human_authored_external",
  "inbound_owned_elsewhere",
  "not_a_message",
] as const;

export const KEY_DISPOSITIONS = [
  "target_live_candidate",
  "reserved",
  "retired",
  "deferred_with_owner",
] as const;

export type CensusAnchor = { file: string; symbol: string; absent?: true };

export type CensusRow = {
  id: string;
  place: string;
  anchors: readonly CensusAnchor[];
  owner: string;
  disposition: (typeof RUNTIME_DISPOSITIONS)[number];
  closure:
    | { state: "open"; action: string }
    | { state: "done"; action: string; commit: string };
};

export type NonproductionClass = {
  class: "nonproduction_documentation" | "nonproduction_test_fixture";
  pattern: string;
  owner: string;
  reviewedAt: string;
  reviewTrigger: string;
  expiresAt?: string;
  reviewReason?: string;
};

export const SEND_FUNCTIONS: readonly SendFunction[] = [
  { file: "packages/api/src/email/gateway-core.ts", symbol: "deliverMail" },
  {
    file: "packages/api/src/email/frozen-mail.ts",
    symbol: "deliverFrozenMail",
  },
  {
    file: "packages/api/src/email/frozen-mail-schedule.ts",
    symbol: "retryFrozenMail",
  },
  {
    file: "packages/api/src/email/sender-secrets.ts",
    symbol: "deliverFrozenMailNow",
  },
  {
    file: "packages/api/src/email/sender-secrets.ts",
    symbol: "deliverReplyCheck",
  },
  {
    file: "packages/api/src/identity/auth-mail-store.ts",
    symbol: "deliverAuthMail",
  },
  {
    file: "packages/api/src/giving/receipts.ts",
    symbol: "sendStagedGiftReceipt",
  },
  {
    file: "packages/api/src/email/mail-part.ts",
    symbol: "deliverReceiptRequest",
  },
  { file: "packages/api/src/email/mail-part.ts", symbol: "runMailPart" },
  {
    file: "packages/api/src/email/sender-secrets.ts",
    symbol: "deliverAuthorizedTestSend",
  },
  {
    file: "packages/api/src/email/test-send-mail.ts",
    symbol: "deliverTestSend",
  },
  {
    file: "supabase/migrations/20270114010000_wp3c_invitation_dispatch.sql",
    symbol: "tenant_guard.prepare_member_invitation",
  },
  {
    file: "supabase/migrations/20270175010000_al2681_staff_money_commands.sql",
    symbol: "private.queue_receipt_resend",
  },
];

export const NONPRODUCTION_CLASSES: readonly NonproductionClass[] = [
  {
    class: "nonproduction_documentation",
    pattern: String.raw`^(?:docs|\.agents|\.claude|\.cursor)/|\.md$`,
    owner: "Email",
    reviewedAt: "2026-12-25",
    reviewTrigger: "Production code imports one of these files.",
    reviewReason: "Examples and agent guides show the provider's API.",
  },
  {
    class: "nonproduction_test_fixture",
    pattern: String.raw`(?:^|/)(?:tests|__tests__)/|\.(?:test|spec)\.[cm]?[jt]sx?$|^(?:vitest|playwright)\.[^/]+$`,
    owner: "Email",
    reviewedAt: "2026-12-25",
    reviewTrigger: "Production code imports one of these files.",
    reviewReason: "Tests call the mail code with stand-ins.",
  },
];

export const MESSAGE_CENSUS_ROWS: readonly CensusRow[] = [
  {
    id: "RUN-001",
    place:
      "The provider adapter: it builds the Resend client, checks a key, sends, verifies events and reads received mail.",
    anchors: [
      { file: "packages/email/resend/client.ts", symbol: "createResendClient" },
      { file: "packages/email/resend/inbound.ts", symbol: "getReceivedEmail" },
      {
        file: "packages/email/resend/inbound.ts",
        symbol: "listReceivedEmailAttachments",
      },
      {
        file: "packages/email/resend/inbound.ts",
        symbol: "listReceivedEmails",
      },
      {
        file: "packages/email/resend/received.ts",
        symbol: "listReceivedAttachments",
      },
      {
        file: "packages/email/resend/received.ts",
        symbol: "listReceivedPage",
      },
      {
        file: "packages/email/resend/received.ts",
        symbol: "readReceivedMail",
      },
      {
        file: "packages/email/resend/receiving.ts",
        symbol: "readReceivingDomain",
      },
      {
        file: "packages/email/resend/receiving-account.ts",
        symbol: "askSlowly",
      },
      {
        file: "packages/email/resend/sdk.ts",
        symbol: "createResendClientInstance",
      },
      {
        file: "packages/email/resend/prepared.ts",
        symbol: "sendPreparedEmail",
      },
      { file: "packages/email/resend/send.ts", symbol: "sendEmail" },
      {
        file: "packages/email/resend/validate.ts",
        symbol: "validateResendApiKey",
      },
      {
        file: "packages/email/resend/webhook.ts",
        symbol: "verifyResendWebhookSignature",
      },
    ],
    owner: "Email",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action:
        "Keep it as the only code that builds the provider client, behind the gateway and the verified inbound path.",
    },
  },
  {
    id: "RUN-002",
    place: "Receipts and replaced receipts for a gift.",
    anchors: [
      {
        file: "packages/api/src/giving/receipts.ts",
        symbol: "sendStagedGiftReceipt",
      },
    ],
    owner: "Finance",
    disposition: "target_live_candidate",
    closure: {
      state: "open",
      action:
        "Move each occurrence to giving_receipt_issued_v1 and giving_receipt_replaced_v1, with one writer at a time.",
    },
  },
  {
    id: "RUN-003",
    place: "Notices about a corrected contribution.",
    anchors: [
      {
        file: "packages/api/src/admin/contribution-operations/notifications/send.ts",
        symbol: "sendContributionCorrectionNotification",
      },
    ],
    owner: "Finance",
    disposition: "remove_or_retire",
    closure: {
      state: "done",
      action: "Removed. New correction notices start from their own keys.",
      commit: "e6c2be3f39b9eee6a10c729bfa5611b6eb914650",
    },
  },
  {
    id: "RUN-004",
    place:
      "The resolver of template families and variants for correction notices.",
    anchors: [
      {
        file: "packages/api/src/admin/contribution-operations/notifications/store.ts",
        symbol: "readActiveTemplateBinding",
      },
      {
        file: "packages/api/src/admin/contribution-operations/notifications/store.ts",
        symbol: "sendContributionCorrectionNotificationFromSupabase",
      },
    ],
    owner: "Finance",
    disposition: "history_only_alias",
    closure: {
      state: "done",
      action:
        "The code is removed. The template and binding tables remain and are read as history only.",
      commit: "e6c2be3f39b9eee6a10c729bfa5611b6eb914650",
    },
  },
  {
    id: "RUN-005",
    place:
      "Planning of approval requests, reminders, escalations and outcomes.",
    anchors: [
      {
        file: "packages/api/src/admin/contribution-operations/approval-notifications.ts",
        symbol: "planApprovalNotifications",
      },
      {
        file: "packages/api/src/admin/contribution-operations/approval-notifications.ts",
        symbol: "ensureCorrectionApprovalWorkflow",
      },
      {
        file: "packages/api/src/admin/contribution-operations/approval-notifications.ts",
        symbol: "recordCorrectionApprovalOutcome",
      },
      {
        file: "packages/api/src/admin/contribution-operations/approval-notifications.ts",
        symbol: "processCorrectionApprovalSla",
      },
    ],
    owner: "Finance",
    disposition: "remove_or_retire",
    closure: {
      state: "done",
      action: "Removed. New approval messages start from their own keys.",
      commit: "e6c2be3f39b9eee6a10c729bfa5611b6eb914650",
    },
  },
  {
    id: "RUN-006",
    place: "Email for planned approval notices.",
    anchors: [
      {
        file: "packages/api/src/admin/contribution-operations/approval-notification-email.ts",
        symbol: "deliverApprovalEmailNotifications",
      },
    ],
    owner: "Finance",
    disposition: "remove_or_retire",
    closure: {
      state: "done",
      action: "Removed. New approval messages start from their own keys.",
      commit: "e6c2be3f39b9eee6a10c729bfa5611b6eb914650",
    },
  },
  {
    id: "RUN-007",
    place: "The automation step that asked for a correction notice.",
    anchors: [
      {
        file: "packages/api/src/admin/mission-control-automations/adapters.ts",
        symbol: "planDonorNotificationAutomationAction",
      },
    ],
    owner: "Mission Control",
    disposition: "remove_or_retire",
    closure: {
      state: "done",
      action: "Removed. The file stays and plans no message.",
      commit: "520594cbe6c13c7b4f9f1a951371724253fd27a2",
    },
  },
  {
    id: "RUN-008",
    place: "The test of an organization's Resend connection.",
    anchors: [
      { file: "apps/admin/app/api/email/test-send/route.ts", symbol: "POST" },
      { file: "packages/api/src/email/test-send.ts", symbol: "POST" },
      {
        file: "packages/api/src/email/test-send.ts",
        symbol: "createTestSendHandler",
      },
    ],
    owner: "Email",
    disposition: "operational_test",
    closure: {
      state: "open",
      action:
        "Keep it out of the message catalog and of a recipient's history.",
    },
  },
  {
    id: "RUN-009",
    place: "The test send of an email template.",
    anchors: [
      {
        file: "apps/admin/app/api/email/templates/test-send/route.ts",
        symbol: "POST",
      },
      {
        file: "apps/admin/app/api/email/templates/[templateId]/test-send/route.ts",
        symbol: "POST",
      },
      {
        file: "packages/api/src/email/template-test-send.ts",
        symbol: "sendTemplateTestEmail",
      },
      {
        file: "packages/api/src/email/template-test-send.ts",
        symbol: "POST_STORED_TEMPLATE",
      },
    ],
    owner: "Email",
    disposition: "operational_test",
    closure: {
      state: "open",
      action:
        "Use sample data only, mark the mail as a test and keep it out of a recipient's history.",
    },
  },
  {
    id: "RUN-010",
    place:
      "The handler that takes the provider's signed events about sent mail.",
    anchors: [
      { file: "packages/api/src/email/webhooks/resend.ts", symbol: "POST" },
      {
        file: "packages/api/src/email/webhooks/resend.ts",
        symbol: "applyOutboundEvent",
      },
      {
        file: "packages/api/src/email/webhooks/resend.ts",
        symbol: "getWebhookHeaders",
      },
      {
        file: "packages/api/src/email/webhooks/resend.ts",
        symbol: "processResendWebhook",
      },
      {
        file: "packages/api/src/email/webhooks/mail-event.ts",
        symbol: "deliveryEventOf",
      },
    ],
    owner: "Email",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action:
        "Move to one handler for each proved connection. It creates no message.",
    },
  },
  {
    id: "RUN-011",
    place: "The route that exposes the provider event handler.",
    anchors: [
      {
        file: "apps/admin/app/api/email/webhooks/resend/route.ts",
        symbol: "POST",
      },
    ],
    owner: "Email",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action: "Keep one route for each proved connection.",
    },
  },
  {
    id: "RUN-012",
    place:
      "Reading and changing email templates, their versions and their bindings.",
    anchors: [
      {
        file: "packages/api/src/email/template-store.ts",
        symbol: "EMAIL_TEMPLATES_TABLE",
      },
      {
        file: "packages/api/src/email/template-store.ts",
        symbol: "EMAIL_TEMPLATE_SYSTEM_BINDINGS_TABLE",
      },
      {
        file: "packages/api/src/email/template-store.ts",
        symbol: "EMAIL_TEMPLATE_VERSIONS_TABLE",
      },
      {
        file: "packages/api/src/email/template-store.ts",
        symbol: "isStorageMissing",
      },
      {
        file: "packages/api/src/email/template-store.ts",
        symbol: "listEmailTemplateVersions",
      },
      {
        file: "packages/api/src/email/template-store.ts",
        symbol: "listEmailTemplates",
      },
      {
        file: "packages/api/src/email/template-store.ts",
        symbol: "readEmailTemplate",
      },
      {
        file: "packages/api/src/email/template-store.ts",
        symbol: "restoreEmailTemplateVersion",
      },
    ],
    owner: "Email",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action:
        "Move to structured drafts and fixed publications. An active template is not a Live message.",
    },
  },
  {
    id: "RUN-013",
    place: "The table that binds a template to a family and variant.",
    anchors: [
      {
        file: "supabase/migrations/20260611151000_contribution_correction_notifications.sql",
        symbol: "email_template_system_bindings",
      },
    ],
    owner: "Email",
    disposition: "history_only_alias",
    closure: {
      state: "open",
      action: "Keep it as history after the move to stable keys.",
    },
  },
  {
    id: "RUN-014",
    place: "The tables of sent mail and of provider events.",
    anchors: [
      {
        file: "supabase/migrations/20260402090000_resend_email_foundation_backfill.sql",
        symbol: "email_send_logs",
      },
      {
        file: "supabase/migrations/20260402090000_resend_email_foundation_backfill.sql",
        symbol: "email_events",
      },
    ],
    owner: "Email",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action: "Bring both into the one communication history.",
    },
  },
  {
    id: "RUN-015",
    place: "The old notification queue. No worker reads it.",
    anchors: [
      {
        file: "supabase/migrations/20260214090000_foundation_1_schema.sql",
        symbol: "notification_queue",
      },
    ],
    owner: "Platform",
    disposition: "remove_or_retire",
    closure: {
      state: "open",
      action:
        "Do not use it again. Check the deployed state, then retire the table in its own change.",
    },
  },
  {
    id: "RUN-016",
    place:
      "Supabase Auth's own way to send mail. It is not set up in the repository, and no production code calls a method that makes Supabase Auth send.",
    anchors: [
      {
        file: "supabase/config.toml",
        symbol: "auth.hook.send_email",
        absent: true,
      },
      { file: "supabase/config.toml", symbol: "auth.email.smtp", absent: true },
    ],
    owner: "Identity",
    disposition: "reserved",
    closure: {
      state: "open",
      action:
        "Leave it off until the signed hook and its mapping of actions and recipients are proved.",
    },
  },
  {
    id: "RUN-017",
    place: "The workflow adapter that loads a received email.",
    anchors: [
      {
        file: "packages/api/src/workflows/adapters/inbound-email.ts",
        symbol: "INBOUND_TABLE",
      },
      {
        file: "packages/api/src/workflows/adapters/inbound-email.ts",
        symbol: "loadInboundEmailForWorkflow",
      },
    ],
    owner: "Support Hub",
    disposition: "inbound_owned_elsewhere",
    closure: { state: "open", action: "Phase 26 owns received mail." },
  },
  {
    id: "RUN-018",
    place: "The example in the email package's README.",
    anchors: [{ file: "packages/email/README.md", symbol: "sendEmail" }],
    owner: "Email",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action: "Review it with the class nonproduction_documentation.",
    },
  },
  {
    id: "RUN-019",
    place: "The unit tests of the provider adapter.",
    anchors: [
      { file: "tests/unit/packages/email/resend.test.ts", symbol: "sendEmail" },
    ],
    owner: "Email",
    disposition: "operational_test",
    closure: {
      state: "open",
      action: "Review them with the class nonproduction_test_fixture.",
    },
  },
  {
    id: "RUN-020",
    place:
      "Replies that a person writes in Support Hub, and their link to the record of sent mail.",
    anchors: [
      {
        file: "packages/api/src/admin/support-hub/mutations/conversations.ts",
        symbol: "sendSupportReply",
      },
      {
        file: "packages/api/src/admin/support-hub/reply-mail.ts",
        symbol: "sendPreparedReply",
      },
      {
        file: "packages/api/src/admin/support-hub/reply-mail-ports.ts",
        symbol: "replyMailPorts",
      },
      {
        file: "supabase/migrations/20270357366781_al1743_support_reply.sql",
        symbol: "tenant_guard.support_admit_reply",
      },
      {
        file: "supabase/migrations/20270357366781_al1743_support_reply.sql",
        symbol: "private.end_replies_before_handover",
      },
      {
        file: "packages/api/src/admin/support-hub/adapter/supabase.ts",
        symbol: "commandMessageRowSchema",
      },
      {
        file: "supabase/migrations/20260515025814_support_hub_core_modules.sql",
        symbol: "outbound_send_log_id",
      },
    ],
    owner: "Support Hub",
    disposition: "human_authored_external",
    closure: {
      state: "open",
      action: "Support Hub owns the message and its text.",
    },
  },
  {
    id: "RUN-021",
    place: "The branch of the provider event handler that takes received mail.",
    anchors: [
      {
        file: "packages/api/src/email/webhooks/resend.ts",
        symbol: "receiveInboundEvent",
      },
    ],
    owner: "Support Hub",
    disposition: "inbound_owned_elsewhere",
    closure: { state: "open", action: "Phase 26 owns received mail." },
  },
  {
    id: "RUN-022",
    place: "Connecting and disconnecting an organization's Resend account.",
    anchors: [
      { file: "apps/admin/app/api/email/connect/route.ts", symbol: "POST" },
      { file: "apps/admin/app/api/email/connect/route.ts", symbol: "DELETE" },
      { file: "packages/api/src/email/connect.ts", symbol: "POST" },
      { file: "packages/api/src/email/connect.ts", symbol: "DELETE" },
      {
        file: "packages/api/src/email/connect.ts",
        symbol: "createConnectHandler",
      },
      {
        file: "packages/api/src/email/connect.ts",
        symbol: "checkReceivingAgain",
      },
      {
        file: "packages/api/src/email/settings-store.ts",
        symbol: "upsertTenantEmailSettings",
      },
    ],
    owner: "Email",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action:
        "Move to the connection that each organization owns, with its key kept as a versioned secret.",
    },
  },
  {
    id: "RUN-023",
    place:
      "The writer that turns bounces, complaints and provider suppressions into suppressed addresses.",
    anchors: [
      {
        file: "supabase/migrations/20261211010000_wp8b_3_p3_mail_gateway.sql",
        symbol: "public.mail_delivery_apply_event",
      },
    ],
    owner: "Email",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action: "Keep it behind the signed event handler and safe to repeat.",
    },
  },
  {
    id: "RUN-024",
    place:
      "Sign-in, invitation, address-change and account closure mail that Core sends itself.",
    anchors: [
      {
        file: "packages/api/src/identity/account-closure/connection.ts",
        symbol: "deliverClosureMail",
      },
      {
        file: "packages/api/src/identity/auth-mail-store.ts",
        symbol: "deliverAuthMail",
      },
      {
        file: "packages/api/src/identity/auth-mail-store.ts",
        symbol: "dependencies",
      },
      {
        file: "packages/api/src/identity/auth-mail-store.ts",
        symbol: "invitationSubmissionStatus",
      },
      {
        file: "packages/api/src/auth/account-claim-request.ts",
        symbol: "POST",
      },
      {
        file: "packages/api/src/auth/account-claim-request.ts",
        symbol: "openAndSend",
      },
      {
        file: "packages/api/src/auth/address-change.ts",
        symbol: "addressChangeCurrentProducer",
      },
      {
        file: "packages/api/src/auth/address-change.ts",
        symbol: "addressChangeNewProducer",
      },
      { file: "packages/api/src/auth/email-change-request.ts", symbol: "POST" },
      {
        file: "packages/api/src/auth/email-change-request.ts",
        symbol: "issueAndSend",
      },
      {
        file: "packages/api/src/auth/invitation-link.ts",
        symbol: "dispatchInvitationLink",
      },
      {
        file: "packages/api/src/auth/invitation-link.ts",
        symbol: "mailInvitationLink",
      },
      {
        file: "packages/api/src/auth/link-request.ts",
        symbol: "defaultLinkMail",
      },
      { file: "packages/api/src/auth/link-request.ts", symbol: "issueAndSend" },
      {
        file: "supabase/migrations/20270114010000_wp3c_invitation_dispatch.sql",
        symbol: "tenant_guard.prepare_member_invitation",
      },
    ],
    owner: "Identity",
    disposition: "target_live_candidate",
    closure: {
      state: "open",
      action:
        "Keep it on the gateway. The census still has the keys for account claim, password recovery and address change (KEY-R11, KEY-R14, KEY-R15) as Reserved, although this path runs. The notice of a completed address change, member invitations and registration have no key yet. The second part of #874 settles both.",
    },
  },
  {
    id: "RUN-025",
    place: "The mail gateway: the one way out for mail that Core sends.",
    anchors: [
      {
        file: "packages/api/src/email/gateway-core.ts",
        symbol: "buildMailDependencies",
      },
      { file: "packages/api/src/email/gateway-core.ts", symbol: "deliverMail" },
      {
        file: "packages/api/src/email/frozen-mail.ts",
        symbol: "deliverFrozenMail",
      },
      {
        file: "packages/api/src/email/frozen-mail-schedule.ts",
        symbol: "retryFrozenMail",
      },
      {
        file: "packages/api/src/email/sender-secrets.ts",
        symbol: "frozenMailDependencies",
      },
      {
        file: "packages/api/src/email/sender-secrets.ts",
        symbol: "deliverFrozenMailNow",
      },
    ],
    owner: "Email",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action:
        "Keep it as the one way out, and move the remaining senders behind it.",
    },
  },
  {
    id: "RUN-026",
    place:
      "The mail adapter of the CMS. It is a second way to the provider beside the gateway and has to go through the gateway or be removed.",
    anchors: [
      {
        file: "apps/admin/src/cms/payload-runtime-integrations.ts",
        symbol: "resolvePayloadEmailAdapter",
      },
    ],
    owner: "Web Studio",
    disposition: "remove_or_retire",
    closure: { state: "open", action: "Send through the gateway or remove." },
  },
  {
    id: "RUN-027",
    place:
      "The release script that registers Core's event address with the provider. It sends no mail.",
    anchors: [
      {
        file: "scripts/configure-resend-production-webhook.mjs",
        symbol: "DEFAULT_RESEND_WEBHOOK_EVENTS",
      },
      {
        file: "scripts/configure-resend-production-webhook.mjs",
        symbol: "RESEND_API_BASE_URL",
      },
      {
        file: "scripts/configure-resend-production-webhook.mjs",
        symbol: "requestResend",
      },
    ],
    owner: "Platform",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action: "Replace it when each organization has its own connection.",
    },
  },
  {
    id: "RUN-028",
    place:
      "The background job that sends due receipts and requested receipt copies, and the database function that queues a requested copy.",
    anchors: [
      {
        file: "packages/api/src/email/mail-part.ts",
        symbol: "deliverReceiptRequest",
      },
      { file: "packages/api/src/email/mail-part.ts", symbol: "finishRecord" },
      { file: "packages/api/src/email/mail-part.ts", symbol: "sendReissue" },
      { file: "packages/api/src/email/mail-part.ts", symbol: "sendRequested" },
      { file: "packages/api/src/email/mail-part.ts", symbol: "sendTarget" },
      { file: "packages/api/src/email/mail-part.ts", symbol: "runMailPart" },
      {
        file: "packages/api/src/workflows/functions/mail-schedule.ts",
        symbol: "processReceiptResend",
      },
      {
        file: "packages/api/src/workflows/functions/mail-schedule.ts",
        symbol: "runWithAdminClient",
      },
      {
        file: "supabase/migrations/20270175010000_al2681_staff_money_commands.sql",
        symbol: "private.queue_receipt_resend",
      },
    ],
    owner: "Finance",
    disposition: "target_live_candidate",
    closure: {
      state: "open",
      action:
        "Move with the receipts to giving_receipt_issued_v1 and giving_receipt_replaced_v1.",
    },
  },
  {
    id: "RUN-029",
    place: "The shared last step of both test sends.",
    anchors: [
      {
        file: "packages/api/src/email/sender-secrets.ts",
        symbol: "deliverAuthorizedTestSend",
      },
      {
        file: "packages/api/src/email/test-send-mail.ts",
        symbol: "deliverTestSend",
      },
    ],
    owner: "Email",
    disposition: "operational_test",
    closure: {
      state: "open",
      action: "Keep it for tests only and out of a recipient's history.",
    },
  },
  {
    id: "RUN-030",
    place: "The consent check that reads suppressed addresses before a send.",
    anchors: [
      { file: "packages/api/src/email/consent.ts", symbol: "loadSuppressions" },
    ],
    owner: "Email",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action: "Keep it as the gateway's one reader of suppressed addresses.",
    },
  },
  {
    id: "RUN-031",
    place:
      "The reader of a receipt's delivery record, for staff and for a repeated send.",
    anchors: [
      {
        file: "packages/api/src/giving/receipt-attempt.ts",
        symbol: "readGiftReceiptAttempt",
      },
      {
        file: "packages/api/src/giving/receipt-attempt.ts",
        symbol: "readReceiptAttempt",
      },
    ],
    owner: "Finance",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action: "Read from the one communication history once it is the source.",
    },
  },
  {
    id: "RUN-032",
    place: "The catch-up that lists received mail Core has not stored yet.",
    anchors: [
      {
        file: "packages/api/src/email/inbound-recovery.ts",
        symbol: "recoverInboundReplies",
      },
    ],
    owner: "Support Hub",
    disposition: "inbound_owned_elsewhere",
    closure: { state: "open", action: "Phase 26 owns received mail." },
  },
  {
    id: "RUN-033",
    place: "The job that fetches the text and attachments of a received email.",
    anchors: [
      {
        file: "packages/api/src/workflows/functions/inbound-email-processing.ts",
        symbol: "getProviderClient",
      },
    ],
    owner: "Support Hub",
    disposition: "inbound_owned_elsewhere",
    closure: { state: "open", action: "Phase 26 owns received mail." },
  },
  {
    id: "RUN-034",
    place:
      "The database functions that keep the gateway's record of each mail.",
    anchors: [
      {
        file: "supabase/migrations/20261211010000_wp8b_3_p3_mail_gateway.sql",
        symbol: "public.mail_delivery_claim",
      },
      {
        file: "supabase/migrations/20261211010000_wp8b_3_p3_mail_gateway.sql",
        symbol: "public.mail_delivery_open",
      },
      {
        file: "supabase/migrations/20261211010000_wp8b_3_p3_mail_gateway.sql",
        symbol: "public.mail_delivery_settle",
      },
      {
        file: "supabase/migrations/20261211010000_wp8b_3_p3_mail_gateway.sql",
        symbol: "public.mail_delivery_sweep",
      },
      {
        file: "supabase/migrations/20261221010200_mail_event_outcomes.sql",
        symbol: "private.mail_delivery_apply_status",
      },
      {
        file: "supabase/migrations/20270357366540_al2113_frozen_mail.sql",
        symbol: "private.expire_frozen_mail",
      },
      {
        file: "supabase/migrations/20270357366540_al2113_frozen_mail.sql",
        symbol: "tenant_guard.mail_frozen_claim",
      },
    ],
    owner: "Email",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action: "Keep them as the only writers of a mail's record.",
    },
  },
  {
    id: "RUN-035",
    place:
      "The database functions that tidy stored addresses in the mail tables.",
    anchors: [
      {
        file: "supabase/migrations/20261218010000_wp8b_3_p3b_2b_event_path.sql",
        symbol: "private.mail_suppressions_normalize",
      },
      {
        file: "supabase/migrations/20261218010100_wp8b_3_p3b_2b_event_path_contract.sql",
        symbol: "private.mail_addresses_scrub",
      },
    ],
    owner: "Email",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action: "Keep them. They change stored records and send nothing.",
    },
  },
  {
    id: "RUN-036",
    place: "The database functions that create and change email templates.",
    anchors: [
      {
        file: "supabase/migrations/20270144010000_wp4b_wave3_settings_ops.sql",
        symbol: "tenant_guard.create_email_template",
      },
      {
        file: "supabase/migrations/20270144010000_wp4b_wave3_settings_ops.sql",
        symbol: "tenant_guard.delete_email_template",
      },
      {
        file: "supabase/migrations/20270144010000_wp4b_wave3_settings_ops.sql",
        symbol: "tenant_guard.duplicate_email_template",
      },
      {
        file: "supabase/migrations/20270144010000_wp4b_wave3_settings_ops.sql",
        symbol: "tenant_guard.restore_email_template_version",
      },
      {
        file: "supabase/migrations/20270144010000_wp4b_wave3_settings_ops.sql",
        symbol: "tenant_guard.update_email_template",
      },
    ],
    owner: "Email",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action: "Replace them with structured drafts and fixed publications.",
    },
  },
  {
    id: "RUN-037",
    place:
      "The database functions that mark a receipt mail as superseded when the gift changes.",
    anchors: [
      {
        file: "supabase/migrations/20261231030000_wp8c2_refund_events.sql",
        symbol: "private.book_gift_refund",
      },
      {
        file: "supabase/migrations/20270102010000_wp8c2_disputes.sql",
        symbol: "private.book_gift_effect",
      },
    ],
    owner: "Finance",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action: "Keep them with the posting of the gift. They send nothing.",
    },
  },
  {
    id: "RUN-038",
    place:
      "The database functions that store a donor's own choice about news and carry it to a new address.",
    anchors: [
      {
        file: "supabase/migrations/20270319020000_al3648_receipt_do_not_email.sql",
        symbol: "public.update_donor_portal_profile",
      },
      {
        file: "supabase/migrations/20270321510000_al3648_carry_news_opt_out.sql",
        symbol: "private.carry_news_opt_outs",
      },
    ],
    owner: "Email",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action: "Keep them. The gateway reads the choice before it sends.",
    },
  },
  {
    id: "RUN-039",
    place:
      "Checks in the repository that name mail tables. They run on source and on the database catalog.",
    anchors: [
      { file: "scripts/lib/migration-locks.mjs", symbol: "LARGE_TABLES" },
      {
        file: "scripts/verify/tenant-rls-catalog.mjs",
        symbol: "RETIRED_RLS_EXCEPTIONS",
      },
      {
        file: "scripts/verify/tenant-rls-catalog.mjs",
        symbol: "LOCKED_READ_COLUMNS",
      },
      {
        file: "scripts/lib/message-census-rows.mts",
        symbol: "MESSAGE_CENSUS_ROWS",
      },
      { file: "scripts/lib/message-census-tree.mts", symbol: "TABLES" },
    ],
    owner: "Platform",
    disposition: "not_a_message",
    closure: { state: "open", action: "Keep them. They send nothing." },
  },
  {
    id: "RUN-040",
    place:
      "Monthly-gift mailbox proof link that Core sends so a donor can verify an email-matched recurring gift.",
    anchors: [
      {
        file: "packages/api/src/donor-portal/recurring-proof.ts",
        symbol: "liveDependencies",
      },
    ],
    owner: "Donor Portal",
    disposition: "target_live_candidate",
    closure: {
      state: "open",
      action:
        "Keep it on the mail gateway under auth_monthly_gift_proof and assign a stable catalog key in the second part of #874.",
    },
  },
  {
    id: "RUN-041",
    place:
      "Mail with the address of a person's donor account, from each organization where the person has one, on the person's own request.",
    anchors: [
      {
        file: "packages/api/src/auth/account-address-request.ts",
        symbol: "accountAddressRoute",
      },
      {
        file: "packages/api/src/auth/account-address-request.ts",
        symbol: "liveMail",
      },
      {
        file: "packages/api/src/auth/account-address-request.ts",
        symbol: "mailPlace",
      },
    ],
    owner: "Donor Portal",
    disposition: "target_live_candidate",
    closure: {
      state: "open",
      action:
        "Keep it on the mail gateway under auth_account_address and assign a stable catalog key in the second part of #874.",
    },
  },
  {
    id: "RUN-042",
    place:
      "Mail with a link and a code that sign a person in at one organization's donor account address, on the person's own request.",
    anchors: [
      {
        file: "packages/api/src/auth/sign-in-link-request.ts",
        symbol: "signInLinkRoute",
      },
      {
        file: "packages/api/src/auth/sign-in-link-request.ts",
        symbol: "liveMail",
      },
      {
        file: "packages/api/src/auth/sign-in-link-request.ts",
        symbol: "issueAndMail",
      },
    ],
    owner: "Donor Portal",
    disposition: "target_live_candidate",
    closure: {
      state: "open",
      action:
        "Keep it on the mail gateway under auth_sign_in and assign a stable catalog key in the second part of #874.",
    },
  },
  {
    id: "RUN-043",
    place:
      "The code that proves that a person reads a mailbox outside Asym, before an organization uses it as a control mailbox.",
    anchors: [
      {
        file: "packages/api/src/email/reply-mailbox.ts",
        symbol: "startMailboxCheck",
      },
      {
        file: "supabase/migrations/20270357366825_al1806_reply_mailboxes.sql",
        symbol: "tenant_guard.issue_reply_mailbox_check",
      },
    ],
    owner: "Email",
    disposition: "target_live_candidate",
    closure: {
      state: "open",
      action:
        "One mail for one check, through the frozen mail gateway. It carries a code, so no copy of it reaches Support Hub.",
    },
  },
  {
    id: "RUN-044",
    place:
      "The test message that proves that mail to a public address, and an answer to it, arrive in Asym.",
    anchors: [
      {
        file: "packages/api/src/email/reply-route.ts",
        symbol: "startRouteCheck",
      },
      {
        file: "supabase/migrations/20270357366827_al1806_reply_route_checks.sql",
        symbol: "tenant_guard.issue_reply_route_check",
      },
    ],
    owner: "Email",
    disposition: "target_live_candidate",
    closure: {
      state: "open",
      action:
        "One mail with a fixed text for one check, to a mailbox that the same person proved, through the frozen mail gateway.",
    },
  },
  {
    id: "RUN-045",
    place: "The shared last step of both mails that prove where answers go.",
    anchors: [
      {
        file: "packages/api/src/email/sender-secrets.ts",
        symbol: "deliverReplyCheck",
      },
      {
        file: "packages/api/src/email/reply-destinations.ts",
        symbol: "portsOf",
      },
    ],
    owner: "Email",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action: "Keep it for these two purposes only.",
    },
  },
  {
    id: "RUN-046",
    place:
      "What Core may do at the provider with an organization's own receiving key. It sends nothing.",
    anchors: [
      {
        file: "packages/api/src/email/sender-secrets.ts",
        symbol: "receivingMail",
      },
      {
        file: "packages/api/src/email/receiving/operations.ts",
        symbol: "receivingOperations",
      },
      {
        file: "packages/api/src/email/receiving/account-check.ts",
        symbol: "accountQuestion",
      },
      {
        file: "packages/api/src/email/receiving/answers.ts",
        symbol: "RECEIVING_EVENTS",
      },
    ],
    owner: "Email",
    disposition: "inbound_owned_elsewhere",
    closure: {
      state: "open",
      action:
        "Keep it to reads. It stays off until RESEND_RECEIVING_ENABLED is on. Phase 26 owns received mail.",
    },
  },
  {
    id: "RUN-047",
    place:
      "The signed address where an organization's own Resend account reports received and sent mail. It creates no message.",
    anchors: [
      {
        file: "apps/admin/app/api/email/webhooks/resend/connection/route.ts",
        symbol: "POST",
      },
      {
        file: "packages/api/src/email/webhooks/resend-connection.ts",
        symbol: "POST",
      },
      {
        file: "packages/api/src/email/webhooks/resend-connection.ts",
        symbol: "takeSignedCall",
      },
      {
        file: "packages/api/src/email/receiving/ingress.ts",
        symbol: "signatureOf",
      },
      {
        file: "packages/api/src/email/receiving/ingress.ts",
        symbol: "takeAt",
      },
      {
        file: "packages/api/src/email/receiving/ingress.ts",
        symbol: "takeDelivery",
      },
      {
        file: "packages/api/src/email/sender-secrets.ts",
        symbol: "receivingIngress",
      },
    ],
    owner: "Email",
    disposition: "inbound_owned_elsewhere",
    closure: {
      state: "open",
      action:
        "Keep one address for all receiving connections. It takes nothing until RESEND_RECEIVING_ENABLED is on. Phase 26 owns received mail.",
    },
  },
  {
    id: "RUN-048",
    place:
      "The part of the inbound job that reads a message with an organization's own receiving key. It sends nothing.",
    anchors: [
      {
        file: "packages/api/src/workflows/adapters/received-mail.ts",
        symbol: "retrieveReceivedMail",
      },
      {
        file: "packages/api/src/workflows/adapters/received-mail.ts",
        symbol: "readFilesOf",
      },
      {
        file: "packages/api/src/workflows/adapters/received-mail.ts",
        symbol: "listFilesOf",
      },
      {
        file: "packages/api/src/workflows/adapters/received-mail.ts",
        symbol: "readOriginal",
      },
      {
        file: "packages/api/src/workflows/adapters/received-mail.ts",
        symbol: "readMissingOriginal",
      },
    ],
    owner: "Support Hub",
    disposition: "inbound_owned_elsewhere",
    closure: {
      state: "open",
      action:
        "Keep every read behind the key the database hands out for one message. Phase 26 owns received mail.",
    },
  },
  {
    id: "RUN-049",
    place:
      "The regular job that lists the mail an organization's own Resend account received and nobody told Asym about. It sends nothing.",
    anchors: [
      {
        file: "packages/api/src/workflows/received-mail-recovery.ts",
        symbol: "lookUp",
      },
    ],
    owner: "Support Hub",
    disposition: "inbound_owned_elsewhere",
    closure: {
      state: "open",
      action:
        "Keep it to the list of received mail, with that organization's own receiving key. Phase 26 owns received mail.",
    },
  },
  {
    id: "RUN-050",
    place:
      "What an administrator does with the connection for received mail: see its state, save its key, check it, change it and check one domain. It sends nothing and takes no event.",
    anchors: [
      { file: "apps/admin/app/api/email/receiving/route.ts", symbol: "GET" },
      {
        file: "apps/admin/app/api/email/receiving/key/route.ts",
        symbol: "POST",
      },
      {
        file: "apps/admin/app/api/email/receiving/check/route.ts",
        symbol: "POST",
      },
      {
        file: "apps/admin/app/api/email/receiving/change/route.ts",
        symbol: "POST",
      },
      {
        file: "apps/admin/app/api/email/receiving/domains/check/route.ts",
        symbol: "POST",
      },
      {
        file: "packages/api/src/email/receiving/connection.ts",
        symbol: "GET",
      },
      {
        file: "packages/api/src/email/receiving/connection.ts",
        symbol: "SAVE_KEY",
      },
      {
        file: "packages/api/src/email/receiving/connection.ts",
        symbol: "CHECK",
      },
      {
        file: "packages/api/src/email/receiving/connection.ts",
        symbol: "CHANGE",
      },
      {
        file: "packages/api/src/email/receiving/domain-check.ts",
        symbol: "POST",
      },
      {
        file: "apps/admin/app/(app)/settings/integrations/resend/page.tsx",
        symbol: "Page",
      },
      {
        file: "apps/admin/app/(app)/settings/integrations/resend/receiving/receiving-words.ts",
        symbol: "isTakingMail",
      },
      {
        file: "apps/admin/app/(app)/settings/integrations/resend/receiving/receiving-domains.tsx",
        symbol: "DomainRow",
      },
      {
        file: "apps/admin/app/(app)/settings/integrations/resend/page-client.tsx",
        symbol: "ResendSettingsPage",
      },
      {
        file: "apps/admin/app/(app)/settings/integrations/resend/receiving/receiving-address.tsx",
        symbol: "eventsToChoose",
      },
      {
        file: "apps/admin/app/(app)/settings/integrations/resend/receiving/receiving-section.tsx",
        symbol: "ReceivingSection",
      },
    ],
    owner: "Email",
    disposition: "inbound_owned_elsewhere",
    closure: {
      state: "open",
      action:
        "Keep it to tenant administrators. It names the provider's events only to check that the signed address reports them. Phase 26 owns received mail.",
    },
  },
  {
    id: "RUN-051",
    place:
      "Person erasure removes queued notifications and clears the recipient address from contribution notifications in the same organization.",
    anchors: [
      {
        file: "supabase/migrations/20270357366911_al2683_erase_person.sql",
        symbol: "private.empty_records_about",
      },
    ],
    owner: "Mission Control",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action:
        "Keep this in the erasure transaction. It removes recipients and sends no mail.",
    },
  },
  {
    id: "RUN-052",
    place:
      "The operations monitor counts overdue and uncertain deliveries. The database check sends nothing.",
    anchors: [
      {
        file: "scripts/ops/operational-alerts/database.mts",
        symbol: "QUERIES",
      },
    ],
    owner: "Operations",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action:
        "Keep delivery checks read-only and keep addresses and message contents out of alert reports.",
    },
  },
  {
    id: "RUN-053",
    place:
      "The local operations monitor reports incidents and recovery to the responsible person and backup.",
    anchors: [
      {
        file: "scripts/ops/operational-alerts/channel.mts",
        symbol: "openChannel",
      },
    ],
    owner: "Operations",
    disposition: "target_live_candidate",
    closure: {
      state: "open",
      action:
        "Keep delivery local until both people have been named, the channel has been qualified and a message key assigned.",
    },
  },
  {
    id: "RUN-054",
    place:
      "What an Asym operator may read under a support grant: for receipt mail, its purpose, state, error code and times.",
    anchors: [
      {
        file: "packages/api/src/admin/operator-support/support-context.ts",
        symbol: "SUPPORT_RESOURCES",
      },
    ],
    owner: "Platform",
    disposition: "not_a_message",
    closure: {
      state: "open",
      action: "Keep it. It reads delivery records and sends nothing.",
    },
  },
];

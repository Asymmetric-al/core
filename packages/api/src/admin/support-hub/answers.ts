import {
  supportAssigneeSchema,
  supportAutomationRuleSchema,
  supportBusinessHoursSchema,
  supportCannedResponseSchema,
  supportConversationSchema,
  supportInboxSchema,
  supportInboxSettingsSchema,
  supportLabelSchema,
  supportMacroSchema,
  supportMessageSchema,
  supportMoveSchema,
  supportNotificationPreferencesSchema,
  supportSavedViewSchema,
  supportSignatureSchema,
  supportSlaPolicySchema,
  supportTeamSchema,
} from "@asym/database/collections/support-hub.schema";
import { z } from "zod";

import type { SupportMessageDeliveryState } from "@asym/database/collections/support-hub.schema";

const storedText = z.string();
const writtenId = z.string().min(1);

const labelRow = supportLabelSchema.extend({
  id: storedText,
  tenantId: storedText,
  name: storedText,
  slug: storedText,
});

const agentRow = supportAssigneeSchema.extend({
  id: storedText,
  name: storedText,
});

const teamRow = supportTeamSchema.extend({
  id: storedText,
  name: storedText,
  slug: storedText,
});

const participantRow = supportMessageSchema.shape.author.extend({
  id: storedText,
  name: storedText,
});

const emailHeadersRow = supportMessageSchema.shape.emailHeaders
  .unwrap()
  .extend({ from: storedText });

const attachmentRow = supportMessageSchema.shape.attachments.element.extend({
  id: storedText,
  filename: storedText,
  contentType: storedText,
});

const messageRow = supportMessageSchema.extend({
  id: storedText,
  tenantId: storedText,
  conversationId: storedText,
  author: participantRow,
  attachments: z.array(attachmentRow),
  emailHeaders: emailHeadersRow.nullable(),
});

const conversationRow = supportConversationSchema.extend({
  id: storedText,
  tenantId: storedText,
  inboxId: storedText,
  assignee: agentRow.nullable(),
  team: teamRow.nullable(),
  labels: z.array(labelRow),
});

const inboxRow = supportInboxSchema.safeExtend({
  id: storedText,
  tenantId: storedText,
  name: storedText,
  fromName: storedText.nullable(),
});

const inboxSettingsRow = supportInboxSettingsSchema.extend({
  id: storedText,
  tenantId: storedText,
  inboxId: storedText,
});

const macroRow = supportMacroSchema.extend({
  id: storedText,
  tenantId: storedText,
  name: storedText,
});

const cannedResponseRow = supportCannedResponseSchema.extend({
  id: storedText,
  tenantId: storedText,
  shortCode: storedText,
  title: storedText,
  bodyText: storedText,
});

const savedViewRow = supportSavedViewSchema.extend({
  id: storedText,
  tenantId: storedText,
  name: storedText,
  slug: storedText,
});

const holidayRow = supportBusinessHoursSchema.shape.holidays.element.extend({
  label: storedText,
});

const businessHoursRow = supportBusinessHoursSchema.extend({
  id: storedText,
  tenantId: storedText,
  name: storedText,
  timezone: storedText,
  holidays: z.array(holidayRow),
});

const slaPolicyRow = supportSlaPolicySchema.extend({
  id: storedText,
  tenantId: storedText,
  name: storedText,
});

const signatureRow = supportSignatureSchema.extend({
  id: storedText,
  tenantId: storedText,
  name: storedText,
  bodyText: storedText,
});

const automationRuleRow = supportAutomationRuleSchema.extend({
  id: storedText,
  tenantId: storedText,
  name: storedText,
});

const notificationPreferencesRow = supportNotificationPreferencesSchema.extend({
  id: storedText,
  tenantId: storedText,
  agentId: storedText,
});

const settingsAccess = z.object({
  agentId: z.string().nullable(),
  canManageAll: z.boolean(),
});

const coverPerson = z.object({ id: z.string(), name: z.string().nullable() });

export const supportCoverAnswer = z.object({
  inboxes: z.array(
    z.object({
      id: storedText,
      name: storedText,
      people: z.array(coverPerson),
    }),
  ),
  agents: z.array(storedText),
  staff: z
    .array(
      coverPerson.extend({
        email: z.string().nullable(),
        isAgent: z.boolean(),
      }),
    )
    .nullable(),
  takesRequests: z.boolean().optional(),
});

export type SupportCover = z.output<typeof supportCoverAnswer>;

const conversationWindow = {
  truncated: z.boolean().optional(),
  limit: z.number().int().positive().optional(),
};

export const supportConversationsAnswer = z.object({
  conversations: z.array(conversationRow),
  restOfMine: z.array(conversationRow).optional(),
  ...conversationWindow,
});

export const supportConversationAnswer = z.object({
  conversation: conversationRow,
});

const conversationDetailRow = conversationRow.extend({
  moves: z.array(supportMoveSchema).optional(),
});

export type SupportConversationDetail = z.output<typeof conversationDetailRow>;

const howMany = z.number().int().nonnegative();

export const supportUnassignedConversationsAnswer = z.object({
  conversations: z.array(conversationRow),
  total: howMany,
  byStatus: z.object({ open: howMany, pending: howMany, snoozed: howMany }),
  nextCursor: z.string().min(1).nullable(),
});

export const supportConversationAnswerFor = (conversationId: string) =>
  z
    .object({ conversation: conversationDetailRow })
    .refine(
      ({ conversation }) =>
        conversation.id === conversationId &&
        (conversation.moves ?? []).every(
          (move) => move.conversationId === conversationId,
        ),
    );

export const supportMessagesAnswer = z.object({
  messages: z.array(messageRow),
});

export const supportMessagesAnswerFor = (conversationId: string) =>
  supportMessagesAnswer.refine(({ messages }) =>
    messages.every((message) => message.conversationId === conversationId),
  );

export const SUPPORT_SENT_DELIVERY_STATES: readonly SupportMessageDeliveryState[] =
  ["sent", "delayed", "delivered"];

export const supportReportsAnswer = z.object({
  conversations: z.array(conversationRow),
  messages: z.array(messageRow),
  ...conversationWindow,
});

export const supportAgentsAnswer = z.object({
  agents: z.array(agentRow.extend({ userId: z.string().nullish() })),
});

export const supportTeamsAnswer = z.object({ teams: z.array(teamRow) });

export const supportLabelsAnswer = z.object({ labels: z.array(labelRow) });

export const supportMacrosAnswer = z.object({ macros: z.array(macroRow) });

export const supportCannedResponsesAnswer = z.object({
  cannedResponses: z.array(cannedResponseRow),
});

export const supportSavedViewsAnswer = z.object({
  savedViews: z.array(savedViewRow),
  access: settingsAccess,
});

export const supportInboxesAnswer = z.object({ inboxes: z.array(inboxRow) });

export const supportInboxSettingsListAnswer = z.object({
  settings: z.array(inboxSettingsRow),
});

export const supportBusinessHoursListAnswer = z.object({
  businessHours: z.array(businessHoursRow),
});

export const supportSlaPoliciesAnswer = z.object({
  slaPolicies: z.array(slaPolicyRow),
});

export const supportSignaturesAnswer = z.object({
  signatures: z.array(signatureRow),
});

export const supportAutomationRulesAnswer = z.object({
  automationRules: z.array(automationRuleRow),
});

export const supportNotificationPreferencesListAnswer = z.object({
  preferences: z.array(notificationPreferencesRow),
  access: settingsAccess,
});

export const supportConversationWriteAnswer = supportConversationAnswer;

export const recordedRequestAnswer = z.object({ conversationId: writtenId });

export const supportMessageWriteAnswer = z.object({
  message: messageRow
    .partial()
    .extend({ id: writtenId, conversationId: writtenId }),
});

const supportReplyReceipt = z.object({
  id: writtenId,
  conversationId: writtenId,
});

export const supportReplyReceiptAnswer = z.object({
  message: supportReplyReceipt,
});

export type SupportReplyReceipt = z.infer<typeof supportReplyReceipt>;

const replyRefusal = z.object({ code: storedText, message: storedText });

const replyDestination = z.object({
  messageId: storedText.nullable(),
  messagesSeen: z.int(),
  to: storedText.nullable(),
  from: storedText.nullable(),
  others: z.int(),
  subject: storedText,
  senderEmail: storedText.nullable(),
  senderName: storedText.nullable(),
  fingerprint: writtenId,
});

export type SupportReplyDestination = z.infer<typeof replyDestination>;

export const supportReplyDeskAnswer = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(false) }),
  z.object({
    enabled: z.literal(true),
    target: replyDestination.extend({ problem: replyRefusal.nullable() }),
    draft: z
      .object({
        id: writtenId,
        revision: z.int(),
        answersMessageId: storedText.nullable(),
        messagesSeen: z.int(),
        to: storedText.nullable(),
        body: z.json(),
        withSignature: z.boolean(),
        updatedAt: storedText,
      })
      .nullable(),
  }),
]);

export type SupportReplyDesk = z.infer<typeof supportReplyDeskAnswer>;

export const supportReplyDraftAnswer = z.object({
  draft: z.object({ id: writtenId, revision: z.int(), updatedAt: storedText }),
  review: z.discriminatedUnion("ready", [
    z.object({
      ready: z.literal(true),
      digest: writtenId,
      target: replyDestination.extend({ to: storedText }),
      html: storedText,
      hasFields: z.boolean(),
      changed: z.boolean(),
    }),
    z.object({ ready: z.literal(false), problem: replyRefusal }),
  ]),
});

export type SupportReplyReview = z.infer<
  typeof supportReplyDraftAnswer
>["review"];

export const supportLabelWriteAnswer = z.object({ label: labelRow });

export const supportMacroWriteAnswer = z.object({ macro: macroRow });

export const supportCannedResponseWriteAnswer = z.object({
  cannedResponse: cannedResponseRow,
});

export const supportSavedViewWriteAnswer = z.object({
  savedView: savedViewRow,
});

export const supportInboxSettingsWriteAnswer = z.object({
  settings: inboxSettingsRow,
});

export const supportBusinessHoursWriteAnswer = z.object({
  businessHours: businessHoursRow,
});

export const supportSlaPolicyWriteAnswer = z.object({
  slaPolicy: slaPolicyRow,
});

export const supportTeamWriteAnswer = z.object({ team: teamRow });

export const supportSignatureWriteAnswer = z.object({
  signature: signatureRow,
});

export const supportAutomationRuleWriteAnswer = z.object({
  automationRule: automationRuleRow,
});

export const supportNotificationPreferencesWriteAnswer = z.object({
  preferences: notificationPreferencesRow,
});

export const supportMacroRunAnswer = z.object({
  result: z.object({
    macroId: writtenId,
    conversationId: writtenId,
    outcomes: z.array(
      z.object({
        index: z.number().int().nonnegative(),
        action: macroRow.shape.actions.element,
        status: z.enum(["ok", "skipped", "failed"]),
        message: z.string(),
      }),
    ),
    ok: z.boolean(),
  }),
});

export const SUPPORT_TRANSFER_UNAVAILABLE =
  "Transfer unavailable. Follow your organization’s confidential escalation procedure.";

export const SUPPORT_CONVERSATION_TRANSFERRED =
  "This conversation was transferred and is no longer in Support.";

export const supportTransferAnswer = z.object({
  transferred: z.literal(true),
});

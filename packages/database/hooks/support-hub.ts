"use client";

import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { supportMoveSchema } from "../collections/support-hub.schema";
import { ownApiFetch } from "../own-api";
import { supportHubQueryKeys } from "../query-keys";

const inboxMoves = z.object({
  inboxId: z.string(),
  moves: z.array(supportMoveSchema),
});

export function useSupportInboxMoves(inboxId: string) {
  return useQuery({
    queryKey: [...supportHubQueryKeys.inboxes, inboxId, "moves"],
    queryFn: async ({ signal }) => {
      const response = await ownApiFetch(
        `/api/admin/support/inboxes/${encodeURIComponent(inboxId)}/moves`,
        { signal },
      );

      if (!response.ok) {
        throw new Error("Could not load inbox moves.");
      }

      const answer = inboxMoves.parse(await response.json());

      if (answer.inboxId !== inboxId) {
        throw new Error("Unexpected inbox in move history.");
      }

      return answer.moves;
    },
    gcTime: 0,
    retry: false,
  });
}

export {
  SUPPORT_AUTOMATION_ACTION_KINDS,
  SUPPORT_AUTOMATION_CONDITION_KINDS,
  SUPPORT_AUTOMATION_TRIGGERS,
  SUPPORT_CONVERSATION_STATUSES,
  SUPPORT_INBOX_LAYOUTS,
  SUPPORT_INBOX_SECTIONS,
  SUPPORT_INBOX_VIEWS,
  SUPPORT_LABEL_TONES,
  SUPPORT_PRIORITIES,
  supportAgentsCollection,
  supportAutomationRulesCollection,
  supportBusinessHoursCollection,
  supportCannedResponsesCollection,
  supportConversationsCollection,
  supportInboxSettingsCollection,
  supportInboxesCollection,
  supportLabelsCollection,
  supportMacrosCollection,
  supportNotificationPreferencesCollection,
  supportSavedViewsCollection,
  supportSignaturesCollection,
  supportSlaPoliciesCollection,
  supportTeamsCollection,
} from "../collections/support-hub";

export type {
  SupportAssignee,
  SupportAutomationAction,
  SupportAutomationActionKind,
  SupportAutomationCondition,
  SupportAutomationConditionKind,
  SupportAutomationRule,
  SupportAutomationTrigger,
  SupportBusinessHours,
  SupportCannedResponse,
  SupportContactRef,
  SupportConversation,
  SupportConversationStatus,
  SupportInbox,
  SupportInboxLayout,
  SupportInboxSection,
  SupportInboxSettings,
  SupportInboxView,
  SupportLabel,
  SupportLabelTone,
  SupportMacro,
  SupportMacroAction,
  SupportMessage,
  SupportMessageDeliveryState,
  SupportNotificationPreferences,
  SupportParticipant,
  SupportPriority,
  SupportReportSlice,
  SupportSavedView,
  SupportSavedViewFilter,
  SupportSignature,
  SupportSlaPolicy,
  SupportTeam,
} from "../collections/support-hub";

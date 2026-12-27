"use client";

import {
  focusManager,
  onlineManager,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { z } from "zod";

import { supportMoveSchema } from "../collections/support-hub.schema";
import { runDetached } from "../detached";
import { readRefusalKind, useListLoadOptions } from "../load-failure";
import { ownApiFetch } from "../own-api";
import { supportHubQueryKeys } from "../query-keys";

const inboxMoves = z.object({
  inboxId: z.string(),
  moves: z.array(supportMoveSchema),
});

export function useSupportInboxMoves(inboxId: string) {
  const client = useQueryClient();

  const queryKey = useMemo(
    () => [...supportHubQueryKeys.inboxes, inboxId, "moves"],
    [inboxId],
  );

  useEffect(() => {
    const history = { queryKey, exact: true };

    function cancelRead() {
      runDetached(client.cancelQueries(history));
    }

    const stopFocus = focusManager.subscribe(cancelRead);

    const stopOnline = onlineManager.subscribe((online) => {
      if (!online) {
        runDetached(client.resetQueries(history));
      } else if (!focusManager.isFocused()) {
        cancelRead();
      }
    });

    return () => {
      stopFocus();
      stopOnline();
    };
  }, [client, queryKey]);

  return useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const response = await ownApiFetch(
        `/api/admin/support/inboxes/${encodeURIComponent(inboxId)}/moves`,
        { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) },
      );

      if (!response.ok) {
        throw Object.assign(new Error("Could not load inbox moves."), {
          status: response.status,
        });
      }

      const answer = inboxMoves.parse(await response.json());

      if (answer.inboxId !== inboxId) {
        throw new Error("Unexpected inbox in move history.");
      }

      return answer.moves;
    },
    gcTime: 0,
    refetchInterval: ({ state }) =>
      readRefusalKind(state.error) ? false : 60_000,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: () => (focusManager.isFocused() ? "always" : false),
    ...useListLoadOptions(queryKey, 0),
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

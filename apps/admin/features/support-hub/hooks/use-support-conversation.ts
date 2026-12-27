"use client";

import { supportConversationAnswerFor } from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";

import {
  isSupportNotFoundError,
  isSupportTransferredError,
  supportInboxGet,
  supportApiQueryDefaults,
  supportInboxRefresh,
} from "../lib/api-client";
import type { SupportReadOutcome } from "../lib/api-client";
import { forgetSupportConversation } from "../lib/forget-conversation";
import { supportHubQueryKeys } from "../lib/query-keys";

import type { SupportConversation } from "@asym/database/hooks";

interface UseSupportConversationReturn {
  data: SupportConversation | undefined;
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  refetch: () => Promise<SupportReadOutcome>;
  isNotFound: boolean;
  isTransferred: boolean;
  error: unknown;
}

/**
 * Reads one conversation from its own route. Support mutations invalidate
 * the whole support query cache, so this refetches alongside the list after
 * a change.
 */
export function useSupportConversation(
  conversationId: string | null | undefined,
  options: { refresh?: boolean } = {},
): UseSupportConversationReturn {
  const query = useQuery({
    queryKey: conversationId
      ? supportHubQueryKeys.conversation(conversationId)
      : [...supportHubQueryKeys.conversations, "empty"],
    queryFn: async (context) => {
      try {
        const answer = await supportInboxGet(
          context,
          `/api/admin/support/conversations/${conversationId}`,
          supportConversationAnswerFor(conversationId ?? ""),
        );

        return answer.conversation;
      } catch (error) {
        if (
          !context.signal.aborted &&
          conversationId &&
          (isSupportNotFoundError(error) || isSupportTransferredError(error))
        ) {
          forgetSupportConversation(
            context.client,
            conversationId,
            context.queryKey,
          );
        }

        throw error;
      }
    },
    enabled: ({ state }) =>
      Boolean(conversationId) && !isSupportTransferredError(state.error),
    ...supportApiQueryDefaults,
    ...(options.refresh && supportInboxRefresh),
  });

  return {
    data: query.data,
    isLoading: query.isLoading,
    isReady: query.isSuccess,
    isError: query.isError,
    refetch: query.refetch,
    isNotFound: isSupportNotFoundError(query.error),
    isTransferred: isSupportTransferredError(query.error),
    error: query.error,
  };
}

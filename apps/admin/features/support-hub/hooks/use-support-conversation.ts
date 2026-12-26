"use client";

import { supportConversationAnswerFor } from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";

import {
  isSupportNotFoundError,
  supportInboxGet,
  supportApiQueryDefaults,
  supportInboxRefresh,
} from "../lib/api-client";
import type { SupportReadOutcome } from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";

import type { SupportConversationDetail } from "@asym/api/admin/support-hub/answers";

interface UseSupportConversationReturn {
  data: SupportConversationDetail | undefined;
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  refetch: () => Promise<SupportReadOutcome>;
  isNotFound: boolean;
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
    queryFn: async (context) =>
      (
        await supportInboxGet(
          context,
          `/api/admin/support/conversations/${conversationId}`,
          supportConversationAnswerFor(conversationId ?? ""),
        )
      ).conversation,
    enabled: Boolean(conversationId),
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
    error: query.error,
  };
}

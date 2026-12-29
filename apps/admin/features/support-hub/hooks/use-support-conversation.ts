"use client";

import { supportConversationAnswerFor } from "@asym/api/admin/support-hub/answers";
import { readRefusalKind } from "@asym/database/load-failure";
import {
  focusManager,
  onlineManager,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { Query } from "@tanstack/react-query";
import { useEffect } from "react";

import { useForgetSupportConversation } from "./use-support-failure-recovery";
import {
  confirmedSupportTransfer,
  isSupportNotFoundError,
  isSupportTransferredError,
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
  isRefreshing: boolean;
  isFetchedAfterMount: boolean;
  isReady: boolean;
  isError: boolean;
  refetch: () => Promise<SupportReadOutcome>;
  isNotFound: boolean;
  isTransferred: boolean;
  error: unknown;
}

const accessChecks = new WeakMap<
  Query,
  { denied?: Error; transferred?: true }
>();

export function markSupportConversationTransferred(detail: Query) {
  accessChecks.set(detail, { ...accessChecks.get(detail), transferred: true });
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
  const forget = useForgetSupportConversation();

  const query = useQuery({
    queryKey: conversationId
      ? supportHubQueryKeys.conversation(conversationId)
      : [...supportHubQueryKeys.conversations, "empty"],
    queryFn: async (context) => {
      const detail = context.client.getQueryCache().find({
        queryKey: context.queryKey,
        exact: true,
      });

      try {
        const answer = await supportInboxGet(
          context,
          `/api/admin/support/conversations/${conversationId}`,
          supportConversationAnswerFor(conversationId ?? ""),
        );

        if (detail) {
          const access = accessChecks.get(detail);

          if (access?.transferred) {
            throw access.denied ?? confirmedSupportTransfer;
          }

          accessChecks.delete(detail);
        }

        return answer.conversation;
      } catch (error) {
        if (
          detail &&
          !context.signal.aborted &&
          error instanceof Error &&
          readRefusalKind(error) === "forbidden"
        ) {
          accessChecks.set(detail, {
            ...accessChecks.get(detail),
            denied: error,
          });
        }

        if (
          !context.signal.aborted &&
          conversationId &&
          error !== confirmedSupportTransfer &&
          (isSupportNotFoundError(error) || isSupportTransferredError(error))
        ) {
          forget(conversationId, context.queryKey);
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
    isRefreshing: query.fetchStatus !== "idle",
    isFetchedAfterMount: query.isFetchedAfterMount,
    isReady: query.isSuccess,
    isError: query.isError,
    refetch: query.refetch,
    isNotFound: isSupportNotFoundError(query.error),
    isTransferred: isSupportTransferredError(query.error),
    error: query.error,
  };
}

export function useSelectedSupportConversation(conversationId: string | null) {
  const client = useQueryClient();
  const detail = useSupportConversation(conversationId, { refresh: true });

  useEffect(() => {
    if (!conversationId) {
      return () => undefined;
    }

    const selected = {
      queryKey: supportHubQueryKeys.conversation(conversationId),
      exact: true,
    };

    function cancelEarlierRead(active: boolean) {
      if (active) {
        client.cancelQueries(selected).catch(globalThis.reportError);
      }
    }

    const stopFocus = focusManager.subscribe(cancelEarlierRead);
    const stopOnline = onlineManager.subscribe(cancelEarlierRead);

    return () => {
      stopFocus();
      stopOnline();
      client.removeQueries(selected);
      client.removeQueries({
        queryKey: supportHubQueryKeys.messages(conversationId),
        exact: true,
      });
    };
  }, [client, conversationId]);

  return { conversationId, detail };
}

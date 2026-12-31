"use client";

import { supportMessagesAnswerFor } from "@asym/api/admin/support-hub/answers";
import { readRefusalKind } from "@asym/database/load-failure";
import { useQuery } from "@tanstack/react-query";
import * as React from "react";

import {
  supportInboxGet,
  supportApiQueryDefaults,
  supportInboxRefresh,
} from "../lib/api-client";
import type { SupportReadOutcome } from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";

import type { SupportMessage } from "@asym/database/hooks";

interface UseSupportMessagesOptions {
  messageCount?: number;
  refresh?: boolean;
  /** When true, drops private rows (`isPrivate`, such as internal notes). */
  excludePrivate?: boolean;
}

interface UseSupportMessagesReturn {
  data: SupportMessage[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  isRefused: boolean;
  refetch: () => Promise<SupportReadOutcome>;
}

/**
 * Reads one conversation's messages from its route, sorted by `postedAt`
 * ascending (ties by id) so the thread renders oldest first.
 */
export function useSupportMessages(
  conversationId: string | null | undefined,
  options: UseSupportMessagesOptions = {},
): UseSupportMessagesReturn {
  const query = useQuery({
    queryKey: conversationId
      ? supportHubQueryKeys.messages(conversationId)
      : [...supportHubQueryKeys.messagesAll, "empty"],
    queryFn: async (context) =>
      (
        await supportInboxGet(
          context,
          `/api/admin/support/conversations/${conversationId}/messages`,
          supportMessagesAnswerFor(conversationId ?? ""),
        )
      ).messages,
    enabled: Boolean(conversationId),
    ...supportApiQueryDefaults,
    ...supportInboxRefresh,
    refetchInterval: (messages) =>
      options.refresh || messages.state.status === "error"
        ? supportInboxRefresh.refetchInterval(messages)
        : false,
  });

  const { messageCount } = options;
  const { data: messages, isFetching, refetch, isSuccess } = query;

  const checked = React.useRef<{
    conversationId: string;
    messageCount: number;
  } | null>(null);

  React.useEffect(() => {
    if (
      !isSuccess ||
      isFetching ||
      !conversationId ||
      messageCount === undefined
    ) {
      return;
    }

    if (
      checked.current?.conversationId === conversationId &&
      checked.current.messageCount === messageCount
    ) {
      return;
    }

    checked.current = { conversationId, messageCount };

    if (
      messages.filter((message) => message.deliveryState !== "draft").length <
      messageCount
    ) {
      refetch().catch(globalThis.reportError);
    }
  }, [conversationId, isFetching, isSuccess, messageCount, messages, refetch]);

  const data = React.useMemo<SupportMessage[]>(() => {
    if (!conversationId) {
      return [];
    }

    const rows = query.data ?? [];

    const filtered = options.excludePrivate
      ? rows.filter((row) => !row.isPrivate)
      : rows;

    return [...filtered].sort((left, right) => {
      if (left.postedAt === right.postedAt) {
        return left.id.localeCompare(right.id);
      }

      return left.postedAt < right.postedAt ? -1 : 1;
    });
  }, [conversationId, options.excludePrivate, query.data]);

  return {
    data,
    isLoading: query.isLoading,
    isReady: query.isSuccess,
    isError: query.isError,
    isRefused: readRefusalKind(query.error) !== null,
    refetch: query.refetch,
  };
}

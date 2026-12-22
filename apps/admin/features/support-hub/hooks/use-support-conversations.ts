"use client";

import { supportConversationsAnswer } from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";
import * as React from "react";

import {
  supportInboxGet,
  supportApiQueryDefaults,
  supportInboxRefresh,
} from "../lib/api-client";
import type { SupportReadOutcome } from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";
import { selectConversations } from "../lib/selectors";

import type { SupportConversationFilter } from "../lib/selectors";
import type { SupportConversation } from "@asym/database/hooks";

interface UseSupportConversationsOptions {
  filter?: SupportConversationFilter;
  refresh?: boolean;
}

interface UseSupportConversationsReturn {
  data: SupportConversation[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  refetch: () => Promise<SupportReadOutcome>;
}

/**
 * Reads the tenant-scoped conversations route through TanStack Query. This
 * remains separate from the optional TanStack DB collection cache. When a
 * filter is provided, conversations use the shared selector pipeline so the
 * hook returns exactly what the table or board view should render.
 */
export function useSupportConversations(
  options: UseSupportConversationsOptions = {},
): UseSupportConversationsReturn {
  const query = useQuery({
    queryKey: supportHubQueryKeys.conversations,
    queryFn: async (context) =>
      (
        await supportInboxGet(
          context,
          "/api/admin/support/conversations",
          supportConversationsAnswer,
        )
      ).conversations,
    ...supportApiQueryDefaults,
    ...(options.refresh && supportInboxRefresh),
  });

  const data = React.useMemo<SupportConversation[]>(() => {
    const rows = query.data ?? [];

    if (!options.filter) {
      return rows;
    }

    return selectConversations(rows, options.filter);
  }, [options.filter, query.data]);

  return {
    data,
    isLoading: query.isLoading,
    isReady: query.isSuccess,
    isError: query.isError,
    refetch: query.refetch,
  };
}

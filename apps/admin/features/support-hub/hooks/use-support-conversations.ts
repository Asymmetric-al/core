"use client";

import { supportConversationsAnswer } from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";
import * as React from "react";

import {
  readSupportLoad,
  readTruncatedAt,
  useSupportReadOptions,
} from "./use-support-read";
import { supportInboxGet, supportInboxRefresh } from "../lib/api-client";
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
  restOfMine: SupportConversation[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  isStale: boolean;
  truncatedAt: number | null;
  refetch: () => Promise<SupportReadOutcome>;
}

const NONE: SupportConversation[] = [];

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
      await supportInboxGet(
        context,
        "/api/admin/support/conversations",
        supportConversationsAnswer,
      ),
    ...useSupportReadOptions(supportHubQueryKeys.conversations),
    ...(options.refresh && supportInboxRefresh),
  });

  const load = readSupportLoad(query);
  const restOfMine = load.data?.restOfMine ?? NONE;

  const data = React.useMemo<SupportConversation[]>(() => {
    const rows = load.data?.conversations ?? [];

    if (!options.filter) {
      return rows;
    }

    return selectConversations(rows, options.filter, restOfMine);
  }, [load.data?.conversations, options.filter, restOfMine]);

  return { ...load, data, restOfMine, truncatedAt: readTruncatedAt(load.data) };
}

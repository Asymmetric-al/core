"use client";

import {
  supportAgentsAnswer,
  supportTeamsAnswer,
} from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";
import type { z } from "zod";

import { supportApiGet, supportApiQueryDefaults } from "../lib/api-client";
import type { SupportReadOutcome } from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";

import type { SupportTeam } from "@asym/database/hooks";

type SupportAgentRow = z.infer<typeof supportAgentsAnswer>["agents"][number];

interface UseSupportAgentsReturn {
  data: SupportAgentRow[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  /** Loads the data again, e.g. after a failed load. */
  refetch: () => Promise<SupportReadOutcome>;
}

export function useSupportAgents(options?: {
  enabled: boolean;
}): UseSupportAgentsReturn {
  const query = useQuery({
    ...options,
    queryKey: supportHubQueryKeys.agents,
    queryFn: async () =>
      (await supportApiGet("/api/admin/support/agents", supportAgentsAnswer))
        .agents,
    ...supportApiQueryDefaults,
  });

  return {
    data: query.data ?? [],
    isLoading: query.isLoading,
    isReady: query.isSuccess,
    isError: query.isError,
    refetch: query.refetch,
  };
}

interface UseSupportTeamsReturn {
  data: SupportTeam[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  /** Loads the data again, e.g. after a failed load. */
  refetch: () => Promise<SupportReadOutcome>;
}

export function useSupportTeams(): UseSupportTeamsReturn {
  const query = useQuery({
    queryKey: supportHubQueryKeys.teams,
    queryFn: async () =>
      (await supportApiGet("/api/admin/support/teams", supportTeamsAnswer))
        .teams,
    ...supportApiQueryDefaults,
  });

  return {
    data: query.data ?? [],
    isLoading: query.isLoading,
    isReady: query.isSuccess,
    isError: query.isError,
    refetch: query.refetch,
  };
}

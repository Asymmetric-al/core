"use client";

import {
  supportAgentsAnswer,
  supportTeamsAnswer,
} from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";
import type { z } from "zod";

import { readSupportLoad, useSupportReadOptions } from "./use-support-read";
import { supportApiGet } from "../lib/api-client";
import type { SupportReadOutcome } from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";

import type { SupportTeam } from "@asym/database/hooks";

type SupportAgentRow = z.infer<typeof supportAgentsAnswer>["agents"][number];

interface UseSupportAgentsReturn {
  data: SupportAgentRow[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  isStale: boolean;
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
    ...useSupportReadOptions(supportHubQueryKeys.agents),
  });

  const load = readSupportLoad(query);

  return { ...load, data: load.data ?? [] };
}

interface UseSupportTeamsReturn {
  data: SupportTeam[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  isStale: boolean;
  /** Loads the data again, e.g. after a failed load. */
  refetch: () => Promise<SupportReadOutcome>;
}

export function useSupportTeams(options?: {
  enabled: boolean;
}): UseSupportTeamsReturn {
  const query = useQuery({
    ...options,
    queryKey: supportHubQueryKeys.teams,
    queryFn: async () =>
      (await supportApiGet("/api/admin/support/teams", supportTeamsAnswer))
        .teams,
    ...useSupportReadOptions(supportHubQueryKeys.teams),
  });

  const load = readSupportLoad(query);

  return { ...load, data: load.data ?? [] };
}

"use client";

import {
  supportBusinessHoursListAnswer,
  supportCoverAnswer,
  supportInboxSettingsListAnswer,
  supportInboxesAnswer,
  supportSlaPoliciesAnswer,
} from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";
import * as React from "react";

import { readSupportLoad, useSupportReadOptions } from "./use-support-read";
import { supportApiGet, supportInboxRefresh } from "../lib/api-client";
import type { SupportReadOutcome } from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";

import type {
  SupportBusinessHours,
  SupportInbox,
  SupportInboxSettings,
  SupportSlaPolicy,
} from "@asym/database/hooks";

interface UseSupportInboxesReturn {
  data: SupportInbox[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  isStale: boolean;
  refetch: () => Promise<SupportReadOutcome>;
}

export function useSupportInboxes(options?: {
  enabled: boolean;
}): UseSupportInboxesReturn {
  const query = useQuery({
    ...options,
    queryKey: supportHubQueryKeys.inboxes,
    queryFn: async () =>
      (await supportApiGet("/api/admin/support/inboxes", supportInboxesAnswer))
        .inboxes,
    ...useSupportReadOptions(supportHubQueryKeys.inboxes),
  });

  const load = readSupportLoad(query);

  return { ...load, data: load.data ?? [] };
}

export function useSupportInboxCover(options: { refresh?: boolean } = {}) {
  return readSupportLoad(
    useQuery({
      queryKey: supportHubQueryKeys.inboxCover,
      queryFn: async () =>
        await supportApiGet(
          "/api/admin/support/inboxes/cover",
          supportCoverAnswer,
        ),
      ...useSupportReadOptions(supportHubQueryKeys.inboxCover),
      ...(options.refresh && supportInboxRefresh),
    }),
  );
}

interface UseSupportInboxSettingsReturn {
  data: SupportInboxSettings | undefined;
  all: SupportInboxSettings[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  isStale: boolean;
  refetch: () => Promise<SupportReadOutcome>;
}

export function useSupportInboxSettings(
  inboxId?: string | null,
): UseSupportInboxSettingsReturn {
  const query = useQuery({
    queryKey: supportHubQueryKeys.inboxSettings,
    queryFn: async () =>
      (
        await supportApiGet(
          "/api/admin/support/inbox-settings?list=true",
          supportInboxSettingsListAnswer,
        )
      ).settings,
    ...useSupportReadOptions(supportHubQueryKeys.inboxSettings),
  });

  const load = readSupportLoad(query);

  const all = React.useMemo<SupportInboxSettings[]>(
    () => load.data ?? [],
    [load.data],
  );

  const data = React.useMemo<SupportInboxSettings | undefined>(() => {
    if (!inboxId) {
      return all[0];
    }

    return all.find((row) => row.inboxId === inboxId);
  }, [all, inboxId]);

  return { ...load, data, all };
}

interface UseSupportBusinessHoursReturn {
  data: SupportBusinessHours[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  isStale: boolean;
  refetch: () => Promise<SupportReadOutcome>;
}

export function useSupportBusinessHours(): UseSupportBusinessHoursReturn {
  const query = useQuery({
    queryKey: supportHubQueryKeys.businessHours,
    queryFn: async () =>
      (
        await supportApiGet(
          "/api/admin/support/business-hours",
          supportBusinessHoursListAnswer,
        )
      ).businessHours,
    ...useSupportReadOptions(supportHubQueryKeys.businessHours),
  });

  const load = readSupportLoad(query);

  return { ...load, data: load.data ?? [] };
}

interface UseSupportSlaPoliciesReturn {
  data: SupportSlaPolicy[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  isStale: boolean;
  refetch: () => Promise<SupportReadOutcome>;
}

export function useSupportSlaPolicies(): UseSupportSlaPoliciesReturn {
  const query = useQuery({
    queryKey: supportHubQueryKeys.slaPolicies,
    queryFn: async () =>
      (
        await supportApiGet(
          "/api/admin/support/sla-policies",
          supportSlaPoliciesAnswer,
        )
      ).slaPolicies,
    ...useSupportReadOptions(supportHubQueryKeys.slaPolicies),
  });

  const load = readSupportLoad(query);

  return { ...load, data: load.data ?? [] };
}

"use client";

import {
  supportBusinessHoursListAnswer,
  supportInboxSettingsListAnswer,
  supportInboxesAnswer,
  supportSlaPoliciesAnswer,
} from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";
import * as React from "react";

import { supportApiGet, supportApiQueryDefaults } from "../lib/api-client";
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
  /** Loads the data again, e.g. after a failed load. */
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

interface UseSupportInboxSettingsReturn {
  data: SupportInboxSettings | undefined;
  all: SupportInboxSettings[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  /** Loads the data again, e.g. after a failed load. */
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
    ...supportApiQueryDefaults,
  });

  const all = React.useMemo<SupportInboxSettings[]>(
    () => query.data ?? [],
    [query.data],
  );

  const data = React.useMemo<SupportInboxSettings | undefined>(() => {
    if (!inboxId) {
      return all[0];
    }

    return all.find((row) => row.inboxId === inboxId);
  }, [all, inboxId]);

  return {
    data,
    all,
    isLoading: query.isLoading,
    isReady: query.isSuccess,
    isError: query.isError,
    refetch: query.refetch,
  };
}

interface UseSupportBusinessHoursReturn {
  data: SupportBusinessHours[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  /** Loads the data again, e.g. after a failed load. */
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

interface UseSupportSlaPoliciesReturn {
  data: SupportSlaPolicy[];
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  /** Loads the data again, e.g. after a failed load. */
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

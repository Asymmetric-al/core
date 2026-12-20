"use client";

import { supportSavedViewsAnswer } from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";

import { supportApiGet, supportApiQueryDefaults } from "../lib/api-client";
import type { SupportReadOutcome } from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";
import { NO_SUPPORT_SETTINGS_ACCESS } from "../lib/settings-access";
import type { SupportSettingsAccess } from "../lib/settings-access";

import type { SupportSavedView } from "@asym/database/hooks";

interface UseSupportSavedViewsReturn {
  data: SupportSavedView[];
  /** Which views this user may rename, delete or share. */
  access: SupportSettingsAccess;
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  /** Loads the data again, e.g. after a failed load. */
  refetch: () => Promise<SupportReadOutcome>;
}

export function useSupportSavedViews(): UseSupportSavedViewsReturn {
  const query = useQuery({
    queryKey: supportHubQueryKeys.savedViews,
    queryFn: () =>
      supportApiGet("/api/admin/support/saved-views", supportSavedViewsAnswer),
    ...supportApiQueryDefaults,
  });

  return {
    data: query.data?.savedViews ?? [],
    access: query.data?.access ?? NO_SUPPORT_SETTINGS_ACCESS,
    isLoading: query.isLoading,
    isReady: query.isSuccess,
    isError: query.isError,
    refetch: query.refetch,
  };
}

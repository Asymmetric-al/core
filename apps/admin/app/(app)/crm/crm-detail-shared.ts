import { toast } from "sonner";

import type {
  CrmGiftHistoryColumnSettings,
  CrmGiftHistoryFiltersSortSettings,
} from "@asym/database/types";

/**
 * Per-scope view settings patch: absent = unchanged, null = scoped reset,
 * value = replace (#272).
 */
export interface ViewSettingsPatch {
  pinnedActionId?: string | null;
  columns?: Partial<CrmGiftHistoryColumnSettings> | null;
  filtersSort?: Partial<CrmGiftHistoryFiltersSortSettings> | null;
  activeViewId?: string | null;
}

export function viewMutationErrorToast(cause: unknown) {
  toast.error(
    cause instanceof Error ? cause.message : "Failed to update named views.",
  );
}

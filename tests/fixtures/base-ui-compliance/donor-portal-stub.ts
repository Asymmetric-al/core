/** No donor snapshot in the header fixture; the header falls back to auth. */
export function useDonorPortalSnapshot() {
  return { data: undefined };
}

export function useTaskCounts() {
  return "unavailable" as const;
}

export function usePendingFollowRequestCount() {
  return { data: 0 };
}

export function useTaskRecovery() {
  return null;
}

export function useResourcesOffered() {
  return false;
}

export function useSupportOffered() {
  return false;
}

export function useCheckInOffered() {
  return false;
}

export function useStartingGuideEntry() {
  return { data: undefined };
}

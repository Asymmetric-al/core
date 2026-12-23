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

export const STAFF_ACTIVITY_PATH = "/api/auth/activity";

export const STAFF_ACTIVITY_HEADER = "x-asym-activity";

export const BACKGROUND_REQUEST_HEADER = "x-asym-background";

export function isBackgroundRequest(request: Request): boolean {
  const headers = request.headers;
  const flightPrefetchVisibleOnlyOutsideNextProxy =
    headers.has("next-router-prefetch") ||
    headers.has("next-router-segment-prefetch");
  return (
    headers.get(BACKGROUND_REQUEST_HEADER) === "1" ||
    flightPrefetchVisibleOnlyOutsideNextProxy ||
    [headers.get("purpose"), headers.get("sec-purpose")].some((value) =>
      value
        ?.split(/[;,]/)
        .some((part) => part.trim().toLowerCase() === "prefetch"),
    )
  );
}

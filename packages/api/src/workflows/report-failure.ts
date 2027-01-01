import {
  captureError,
  captureWithoutRequest,
} from "@asym/lib/monitoring/sentry";

export function reportFailureCode(
  area: string,
  code: string,
  capture = captureError,
): void {
  console.error(`[${area}] ${code}`);

  try {
    captureWithoutRequest(() => {
      capture(new Error(code), undefined, undefined, [area, code]);
    });
  } catch {
    console.error(`[${area}] error_tracker_unavailable`);
  }
}

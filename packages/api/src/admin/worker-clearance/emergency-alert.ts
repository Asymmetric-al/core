import {
  captureMessage,
  captureWithoutRequest,
} from "@asym/lib/monitoring/sentry";

export function reportIdentityEmergency(
  organizationId: string,
  capture: typeof captureMessage = captureMessage,
): void {
  try {
    captureWithoutRequest(() => {
      capture("Worker identity emergency access started", "warning", {
        organizationId,
      });
    });
  } catch {
    console.error("[worker-clearance] emergency_alert_unavailable");
  }
}

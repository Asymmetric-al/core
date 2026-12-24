import {
  captureMessage,
  captureWithoutRequest,
} from "@asym/lib/monitoring/sentry";

export function reportEmergencyAccess(
  organizationId: string,
  capture: typeof captureMessage = captureMessage,
): void {
  try {
    captureWithoutRequest(() => {
      capture("Member Care emergency access started", "warning", {
        organizationId,
      });
    });
  } catch {
    console.error("[member-care] emergency_alert_unavailable");
  }
}

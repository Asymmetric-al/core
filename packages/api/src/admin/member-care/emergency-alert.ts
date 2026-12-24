import {
  captureMessage,
  captureWithoutRequest,
} from "@asym/lib/monitoring/sentry";

export function reportEmergencyAccess(organizationId: string): void {
  try {
    captureWithoutRequest(() => {
      captureMessage("Member Care emergency access started", "warning", {
        organizationId,
      });
    });
  } catch {
    console.error("[member-care] emergency_alert_unavailable");
  }
}

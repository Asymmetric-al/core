import {
  captureMessage,
  captureWithoutRequest,
} from "@asym/lib/monitoring/sentry";

export const replyCheckSignals = [
  "held_back",
  "many_addresses",
  "many_organizations",
  "repeated_failure",
] as const;

export type ReplyCheckSignal = (typeof replyCheckSignals)[number];

const ALERTS: Record<ReplyCheckSignal, string> = {
  held_back: "Reply check: a request was held back",
  many_addresses: "Reply check: one person asks for many addresses",
  many_organizations: "Reply check: many organizations ask for one address",
  repeated_failure: "Reply check: codes are guessed again and again",
};

export function reportReplyCheck(
  organizationId: string,
  signal: ReplyCheckSignal,
  capture: typeof captureMessage = captureMessage,
): void {
  try {
    captureWithoutRequest(() => {
      capture(ALERTS[signal], "warning", { organizationId });
    });
  } catch {
    console.error("[reply-check] operator_alert_unavailable");
  }
}

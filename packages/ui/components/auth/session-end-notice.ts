import type { SessionEndReason } from "@asym/database/session-end";

export const SESSION_END_NOTICE: Record<SessionEndReason, string> = {
  expired: "Your session ended for security. Sign in again to continue.",
  signed_out:
    "You signed out in this browser. Unsaved changes on open pages were not kept.",
};

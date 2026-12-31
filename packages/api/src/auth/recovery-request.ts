import { recoveryMail } from "./auth-mail";
import { issueMailedLink, mailedLinkRoute } from "./link-request";
import type { LinkRequest, MailedLink, LinkMail } from "./link-request";
import { admitLinkRecipient } from "../identity/protected-links";

export const RECOVERY_LINK_SECONDS = 30 * 60;

export const RECOVERY_SENT = {
  ok: true,
  message:
    "If an account uses that address, we’ve sent it a link to choose a new password. If nothing arrives, start again from your organization’s website.",
} as const;

const RECOVERY: MailedLink = {
  kind: "recovery",
  tokenKind: "recovery",
  lifetimeSeconds: RECOVERY_LINK_SECONDS,
  surfaces: ["staff", "missionary", "donor_account"],
  needsEntrySite: false,
  keepsEntryGift: false,
  admit: (request) =>
    admitLinkRecipient(
      request.anchor,
      request.surface,
      "recovery",
      request.email,
    ),
  mail: ({ sender: { organization }, addressTenantId }) =>
    organization === null && addressTenantId !== null
      ? null
      : (url) => recoveryMail(organization, url),
  answers: {
    sent: RECOVERY_SENT,
    invalid: {
      ok: false,
      code: "RECOVERY_INVALID",
      error: "Enter your email address.",
    },
    unavailable: {
      ok: false,
      code: "RECOVERY_UNAVAILABLE",
      error:
        "We can’t send a reset link right now. Try again in a few minutes.",
    },
  },
};

export const issueRecoveryLink = (request: LinkRequest) =>
  issueMailedLink(request, RECOVERY);

export function recoveryRoute(dispatch?: LinkMail) {
  return mailedLinkRoute(RECOVERY, dispatch);
}

export const POST = recoveryRoute();

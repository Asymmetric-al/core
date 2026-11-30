import { recoveryMail } from "./auth-mail";
import {
  issueMailedLink,
  mailedLinkRoute,
  type LinkRequest,
  type MailedLink,
} from "./link-request";
import { admitLinkRecipient } from "../identity/protected-links";

export const RECOVERY_LINK_SECONDS = 30 * 60;

export const RECOVERY_SENT = {
  ok: true,
  message:
    "If an account uses that address here, we’ve sent it a link to choose a new password.",
} as const;

const RECOVERY: MailedLink = {
  kind: "recovery",
  tokenKind: "recovery",
  lifetimeSeconds: RECOVERY_LINK_SECONDS,
  surfaces: ["staff", "missionary", "donor_account"],
  admit: (request) =>
    admitLinkRecipient(
      request.nameGeneration,
      request.surface,
      "recovery",
      request.email,
    ),
  mail: recoveryMail,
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
    senderUnready: {
      ok: false,
      code: "RECOVERY_MAIL_UNAVAILABLE",
      error:
        "This organization can’t send email right now, so we couldn’t send a reset link. Ask the organization for help.",
    },
  },
};

export const issueRecoveryLink = (request: LinkRequest) =>
  issueMailedLink(request, RECOVERY);

export const POST = mailedLinkRoute(RECOVERY);

import { registrationMail } from "./auth-mail";
import { mailedLinkRoute, type MailedLink } from "./link-request";
import { admitLinkRecipient } from "../identity/protected-links";

export const REGISTRATION_LINK_SECONDS = 30 * 60;

export const REGISTRATION_SENT = {
  ok: true,
  message:
    "If that address can register here, we’ve sent it a link to finish creating your account.",
} as const;

const REGISTRATION: MailedLink = {
  kind: "registration",
  tokenKind: "signup",
  lifetimeSeconds: REGISTRATION_LINK_SECONDS,
  surfaces: ["donor_account"],
  admit: (request) =>
    admitLinkRecipient(
      request.nameGeneration,
      "donor_account",
      "registration",
      request.email,
    ),
  mail: registrationMail,
  answers: {
    sent: REGISTRATION_SENT,
    invalid: {
      ok: false,
      code: "REGISTRATION_INVALID",
      error: "Enter your email address.",
    },
    unavailable: {
      ok: false,
      code: "REGISTRATION_UNAVAILABLE",
      error:
        "We can’t send a registration link right now. Try again in a few minutes.",
    },
    senderUnready: {
      ok: false,
      code: "REGISTRATION_MAIL_UNAVAILABLE",
      error:
        "This organization can’t send email right now, so we couldn’t send a registration link. Ask the organization for help.",
    },
  },
};

export const POST = mailedLinkRoute(REGISTRATION);

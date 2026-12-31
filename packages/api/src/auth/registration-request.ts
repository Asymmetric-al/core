import { registrationMail } from "./auth-mail";
import { mailedLinkRoute } from "./link-request";
import type { MailedLink, LinkMail } from "./link-request";
import {
  admitLinkRecipient,
  issueRegistrationLink,
} from "../identity/protected-links";

export const REGISTRATION_LINK_SECONDS = 30 * 60;

export const REGISTRATION_SENT = {
  ok: true,
  message:
    "If that address can register, we’ve sent it a link to finish creating your account. If nothing arrives, start again from your organization’s website.",
} as const;

const REGISTRATION: MailedLink = {
  kind: "registration",
  tokenKind: "signup",
  lifetimeSeconds: REGISTRATION_LINK_SECONDS,
  surfaces: ["donor_account"],
  needsEntrySite: true,
  keepsEntryGift: true,
  admit: (request) =>
    admitLinkRecipient(
      request.anchor,
      "donor_account",
      "registration",
      request.email,
    ),
  issue: async ({ anchor, ...link }) =>
    "site" in anchor
      ? await issueRegistrationLink({ site: anchor.site, ...link })
      : null,
  mail: ({ sender: { organization } }) =>
    organization === null ? null : (url) => registrationMail(organization, url),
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
  },
};

export function registrationRoute(dispatch?: LinkMail) {
  return mailedLinkRoute(REGISTRATION, dispatch);
}

export const POST = registrationRoute();

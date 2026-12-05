import type { InvitationMailReason } from "@asym/api/auth/invitation-delivery";

const NOT_MAILED: Record<InvitationMailReason, string> = {
  suppressed:
    "The invitation was created, but no email was sent: mail to this address bounced, was reported as spam, or was blocked by your organization. Revoke it, and invite again once the address can receive mail.",
  do_not_contact:
    "The invitation was created, but no email was sent: a donor with this address asked your organization not to contact them. Revoke it, and invite again once that request is lifted.",
  unavailable:
    "The invitation was created, but we couldn’t confirm its email was sent. Revoke it and invite again in a few minutes.",
};

export function notMailedSentence(reason?: InvitationMailReason): string {
  return NOT_MAILED[reason ?? "unavailable"];
}

const unconfirmed = (reason?: InvitationMailReason) =>
  (reason ?? "unavailable") === "unavailable";

export function notMailedTitle(reason?: InvitationMailReason): string {
  return unconfirmed(reason) ? "Invitation created" : "Invitation not sent";
}

export function notMailedLine(reason?: InvitationMailReason): string {
  return unconfirmed(reason)
    ? "We couldn’t confirm its email was sent."
    : "No email was sent.";
}

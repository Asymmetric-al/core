import type { InvitationAnswerReason } from "@asym/api/admin/members/invitation-answer";

const NOT_MAILED: Record<InvitationAnswerReason, string> = {
  suppressed:
    "The invitation was created, but no email was sent: mail to this address bounced, was reported as spam, or was blocked by your organization. Revoke it, and invite again once the address can receive mail.",
  do_not_contact:
    "The invitation was created, but no email was sent: a donor with this address asked your organization not to contact them. Revoke it, and invite again once that request is lifted.",
  unavailable:
    "The invitation was created, but we couldn’t confirm its email was sent. Revoke it and invite again in a few minutes.",
  unrecognised:
    "The invitation was created, but its email wasn’t confirmed sent. Revoke it before you invite this person again.",
};

export function notMailedSentence(reason?: InvitationAnswerReason): string {
  return NOT_MAILED[reason ?? "unavailable"];
}

const unconfirmed = (reason?: InvitationAnswerReason) =>
  reason === undefined || reason === "unavailable" || reason === "unrecognised";

export function notMailedTitle(reason?: InvitationAnswerReason): string {
  return unconfirmed(reason) ? "Invitation created" : "Invitation not sent";
}

export function notMailedLine(reason?: InvitationAnswerReason): string {
  return unconfirmed(reason)
    ? "We couldn’t confirm its email was sent."
    : "No email was sent.";
}

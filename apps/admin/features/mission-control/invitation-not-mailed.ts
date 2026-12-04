import type { InvitationMailReason } from "@asym/api/auth/invitation-delivery";

const NOT_MAILED: Record<InvitationMailReason, string> = {
  suppressed:
    "The invitation was created, but no email was sent: mail to this address bounced, was reported as spam, or was blocked by your organization. Revoke it, and invite again once the address can receive mail.",
  do_not_contact:
    "The invitation was created, but no email was sent: a donor with this address asked your organization not to contact them. Revoke it, and invite again once that request is lifted.",
  unavailable:
    "The invitation was created, but its email couldn’t be sent. Revoke it and invite again in a few minutes.",
};

export function notMailedSentence(reason?: InvitationMailReason): string {
  return NOT_MAILED[reason ?? "unavailable"];
}

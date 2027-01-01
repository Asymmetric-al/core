import type { ReplyDestinations } from "@asym/api/email/reply-destination-answers";

import type { OpenAddressDetails } from "./address-steps";

export type MailboxCheckAnswer = NonNullable<ReplyDestinations["check"]>;

export type MailboxProof = OpenAddressDetails["mailbox"];

const ENDED: Record<MailboxCheckAnswer["state"], string | null> = {
  open: null,
  not_written:
    "Asym hasn’t written the message yet. Send it again: nothing is sent twice.",
  expired: "The last code has run out.",
  replaced: "Somebody else asked for a newer code, so yours no longer works.",
  tries_used: "The last code was entered wrong too often.",
};

const UNPROVED = new Map([
  ["check_expired", "The last code for this mailbox has run out."],
  ["mail_not_sent", "The last message with a code didn’t leave Asym."],
  ["mail_returned", "The last message with a code came back."],
  ["mail_unknown", "It isn’t clear whether the last message with a code left."],
  [
    "person_inactive",
    "The person who confirmed this mailbox no longer checks reply addresses here.",
  ],
  [
    "received_here",
    "Mail to this address arrives in Asym now, so a code sent there would prove nothing.",
  ],
]);

export const mailFailed = ({ mail }: MailboxCheckAnswer) =>
  mail === "returned" || mail === "not_sent";

export const takesCode = (check: MailboxCheckAnswer) =>
  check.state === "open" && !mailFailed(check);

export function codeMailWords({ mail, mailbox }: MailboxCheckAnswer): string {
  if (mail === "sent") {
    return `A message with a code went to ${mailbox}.`;
  }

  return mail === "unknown"
    ? `It isn’t clear whether the message left. If it arrives at ${mailbox}, enter its code here.`
    : `Asym is sending a message with a code to ${mailbox}.`;
}

function proofWords(proof: MailboxProof): string | null {
  if (proof?.state === "checking") {
    return "There is an open code for this mailbox already. A new one replaces it.";
  }

  return UNPROVED.get(proof?.reason ?? "") ?? null;
}

export function lastCodeWords(
  check: MailboxCheckAnswer | null,
  mailbox: string,
  proof: MailboxProof,
): string | null {
  if (check?.mailbox !== mailbox) {
    return (
      proofWords(proof) ??
      (check ? `The last code you asked for is for ${check.mailbox}.` : null)
    );
  }

  return mailFailed(check)
    ? (check.reason ?? "The message with the code didn’t arrive.")
    : ENDED[check.state];
}

const REFUSALS = {
  body_missing: "Write a reply first.",
  content_too_long: "This reply is too long for one email.",
  content_unsupported:
    "This reply has formatting that an email cannot carry. Use bold, italic, headings, lists, quotes and links.",
  do_not_contact: "This person asked not to be contacted.",
  draft_changed:
    "This draft was changed in another window. Load it again before you go on.",
  draft_sent: "This reply was already sent.",
  field_empty: "There is no value for this field.",
  field_in_link:
    "The address of this link holds a field, and fields are filled in only in the text. Give the link its full address.",
  field_split: "This field has mixed formatting. Type it again in one go.",
  field_unknown: "This is not a field. Correct it or take it out.",
  link_unusable:
    "One of the links does not work in an email. Use a full web address or an email address.",
  newer_message:
    "There is a newer message in this conversation. Read it, then check your reply before you send it.",
  no_email_to_answer: "This conversation has no email to answer.",
  reply_address_ours:
    "This message asks for answers at one of your own addresses, so a reply cannot go out by email.",
  reply_address_unclear:
    "This message asks for answers at more than one address, or at one that cannot be read. A reply cannot go out by email.",
  reply_address_unknown:
    "Support Hub does not know where this message wants its answers, so a reply cannot go out by email.",
  return_route_missing:
    "Answers to this inbox cannot come back by email yet. An administrator has to connect receiving for its address first.",
  review_unavailable:
    "The draft is saved, but the email could not be prepared just now. Try again.",
  review_changed:
    "The email changed since you last saw it. Check it, then send it again.",
  sender_not_ready:
    "Your organization cannot send email yet. An administrator has to connect it first.",
  sender_unreadable:
    "This email does not name an address that Support Hub can read as its sender, so a reply cannot go out by email.",
  sending_off: "Replies by email are not switched on.",
  sending_on:
    "Replies now go out by email, so this one was not stored and not sent. Copy your words, load this page again and send the reply from there.",
  suppressed:
    "Email to this address is blocked, because an earlier one came back or the person objected.",
  unknown: "This reply could not be sent.",
} as const;

export type ReplyRefusalCode = keyof typeof REFUSALS;

function isRefusalCode(value: string): value is ReplyRefusalCode {
  return Object.hasOwn(REFUSALS, value);
}

export class SupportReplyRefusalError extends Error {
  readonly code: ReplyRefusalCode;

  constructor(code: ReplyRefusalCode, detail?: string) {
    super(detail ? `${detail}: ${REFUSALS[code]}` : REFUSALS[code]);
    this.name = "SupportReplyRefusalError";
    this.code = code;
  }
}

export function replyRefusal(code: string | null | undefined) {
  return new SupportReplyRefusalError(
    code && isRefusalCode(code) ? code : "unknown",
  );
}

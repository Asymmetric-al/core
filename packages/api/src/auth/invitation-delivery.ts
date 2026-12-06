export const INVITATION_MAIL_REASONS = [
  "suppressed",
  "do_not_contact",
  "unavailable",
] as const;

export type InvitationMailReason = (typeof INVITATION_MAIL_REASONS)[number];

export const INVITATION_REFUSAL_CODES = [
  "INVITATION_MAIL_UNAVAILABLE",
  "INVITATION_UNAVAILABLE",
  "INVITATION_NOT_HERE",
] as const;

export type InvitationRefusalCode = (typeof INVITATION_REFUSAL_CODES)[number];

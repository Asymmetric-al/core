export const INVITATION_MAIL_REASONS = [
  "suppressed",
  "do_not_contact",
  "unavailable",
] as const;

export type InvitationMailReason = (typeof INVITATION_MAIL_REASONS)[number];

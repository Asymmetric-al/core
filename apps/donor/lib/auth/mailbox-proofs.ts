import type { MailboxProofMethod } from "@asym/auth/password-recovery";

export const MAILBOX_PROOFS: readonly MailboxProofMethod[] = [
  "recovery",
  "otp",
];

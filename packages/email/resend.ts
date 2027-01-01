/**
 * Resend adapter barrel.
 *
 * Deep modules live under `./resend/`. This file keeps `@asym/email/resend`
 * and existing `packages/email/resend` imports on a stable interface.
 */

export { createResendClient } from "./resend/client";

export { calculateResendRetryDelayMs } from "./resend/errors";

export {
  getReceivedEmail,
  listReceivedEmailAttachments,
  listReceivedEmails,
} from "./resend/inbound";

export {
  automaticMail,
  isAutomaticMail,
  prepareEmail,
  preparedEmailSchema,
  sendPreparedEmail,
} from "./resend/prepared";

export {
  arrivedMailOf,
  eventMoment,
  listReceivedAttachments,
  listReceivedPage,
  readOriginalHeader,
  readReceivedMail,
  storableText,
} from "./resend/received";

export { readReceivingDomain } from "./resend/receiving";

export { readReceivingAccount } from "./resend/receiving-account";

export { sendEmail, sendTestEmail, testEmailContent } from "./resend/send";

export {
  createResendValidationSnapshot,
  isResendValidationSendReady,
  parseResendValidationSnapshot,
  validateResendApiKey,
} from "./resend/validate";

export {
  parseResendWebhookEnvelope,
  verifyResendWebhookSignature,
} from "./resend/webhook";

export type {
  AuthoredHeaders,
  PreparedEmail,
  PreparedSendAnswer,
  PrepareEmailInput,
} from "./resend/prepared";

export type {
  ArrivedMail,
  OriginalHeader,
  ReceivedAttachments,
  ReceivedMail,
  ReceivedMailAnswer,
  ReceivedPage,
} from "./resend/received";

export type {
  ReceivingDomain,
  ReceivingDomainAnswer,
  ReceivingReadFailure,
} from "./resend/receiving";

export type {
  ReceivingAccountAnswer,
  ReceivingAccountFinding,
  ReceivingAccountQuestion,
  SignedAddress,
} from "./resend/receiving-account";

export type { ResendValidationResult, SendEmailOptions } from "./resend/types";

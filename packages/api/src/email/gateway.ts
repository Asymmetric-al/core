import { decryptResendApiKey } from "./crypto";
import { buildMailDependencies } from "./gateway-core";
import type { MailDependencies } from "./gateway-core";
import { readSystemTenantSender } from "./sender-secrets";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export {
  abandonMail,
  deferMailTarget,
  deliverMail,
  MAIL_RECORD_MARK,
  mailClient,
  refuseMail,
  repairMailGift,
  requestDigest,
  suppressionAudit,
  unaddressableMail,
  withholdMail,
  withoutAddress,
} from "./gateway-core";

export type {
  MailAttachment,
  MailClient,
  MailContent,
  MailDependencies,
  MailOutcome,
  MailPurpose,
  MailRecipient,
  MailRecipientKind,
  MailRecordStatus,
  MailRefusal,
  MailRpcClient,
  MailSender,
  MailSourceKind,
  MailSubmission,
  PostedReceiptFacts,
  ReceiptTargetFailure,
  SuppressionAuditEntry,
} from "./gateway-core";

export function defaultMailDependencies(
  supabaseAdmin: AdminSupabaseClient,
): MailDependencies {
  return buildMailDependencies(supabaseAdmin, async (tenantId) => {
    const settings = await readSystemTenantSender(tenantId);

    if (
      !settings?.is_connected ||
      !settings.resend_api_key_encrypted ||
      !settings.default_from_email ||
      !settings.default_from_name
    ) {
      return null;
    }

    return {
      apiKey: decryptResendApiKey(settings.resend_api_key_encrypted),
      fromEmail: settings.default_from_email,
      fromName: settings.default_from_name,
      replyToEmail: settings.reply_to_email ?? null,
    };
  });
}

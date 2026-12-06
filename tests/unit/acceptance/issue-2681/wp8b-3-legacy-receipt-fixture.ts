import {
  deliverMail,
  mailClient,
  type MailDependencies,
} from "../../../../packages/api/src/email/gateway";
import {
  prepareStagedGiftReceipt,
  receiptAnswer,
} from "../../../../packages/api/src/giving/receipts";

/** Producer used on legacy-header and pre-file-schema gifts. The older build opens
 * an HTML/text request with the same database clock, consent, anchors and key. */
export async function sendPriorBuildReceipt(
  input: Parameters<typeof prepareStagedGiftReceipt>[0] & {
    mail: MailDependencies;
  },
) {
  const request = await prepareStagedGiftReceipt(input);
  const { receiptPayload: _storedFile, ...priorRequest } = request;
  return receiptAnswer(
    await deliverMail(
      mailClient(input.supabaseAdmin),
      priorRequest,
      input.mail,
    ),
    "attempt",
  );
}

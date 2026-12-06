import {
  deliverMail,
  mailClient,
  type MailDependencies,
} from "../../../../packages/api/src/email/gateway";
import {
  prepareStagedGiftReceipt,
  receiptAnswer,
} from "../../../../packages/api/src/giving/receipts";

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

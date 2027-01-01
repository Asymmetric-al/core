import type { ArrivedMail } from "@asym/email/resend";
import { z } from "zod";

export const storedArrival = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("stored"),
    id: z.guid(),
    created: z.boolean(),
    again: z.boolean(),
  }),
  z.object({ outcome: z.enum(["held", "older_path", "closed"]) }),
]);

export const arrivalMessage = (mail: ArrivedMail) => ({
  resend_email_id: mail.id,
  received_at: mail.receivedAt,
  from_email: mail.from,
  subject: mail.subject,
  to_recipients: mail.to,
  cc_recipients: mail.cc,
  bcc_recipients: mail.bcc,
  received_for: mail.receivedFor,
});

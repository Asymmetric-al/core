import { testEmailContent } from "@asym/email";
import { z } from "zod";

import type { TestSendPorts } from "./sender-secrets";
import { deliverAuthorizedTestSend } from "./sender-secrets";
import { ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

const sendTestEmailSchema = z.object({
  apiKey: z.string().min(1, "Resend API key is required").optional(),
  toEmail: z.email("Recipient email must be a valid email address"),
  fromEmail: z.email("From email must be a valid email address").optional(),
  fromName: z
    .string()
    .min(1, "From name is required")
    .max(120, "From name is too long")
    .optional(),
});

export function createTestSendHandler(ports?: TestSendPorts) {
  return withOperation(
    async ({ auth, request }) => {
      const body = sendTestEmailSchema.parse(await ensureJsonBody(request));

      return await deliverAuthorizedTestSend(
        {
          tenantId: auth.tenantId,
          membershipId: auth.assignment?.assignmentId,
          actorUserId: auth.userId,
          askerId: auth.profileId,
          toEmail: body.toEmail,
          apiKey: body.apiKey,
          fromEmail: body.fromEmail,
          fromName: body.fromName,
          replyToFromSettings: false,
          refusals: {
            apiKey:
              "Resend API key is required. Connect Resend first or pass apiKey explicitly.",
            fromEmail:
              "From email is required. Configure a default sender or pass fromEmail.",
            fromName:
              "From name is required. Configure a default sender or pass fromName.",
          },
          keyPrefix: `test-send/${auth.tenantId}`,
          compose: (sender) => ({
            content: testEmailContent({
              fromEmail: sender.fromEmail,
              fromName: sender.fromName,
              toEmail: body.toEmail,
            }),
            metadata: { source: "admin_test_send" },
          }),
          includeWarnings: false,
        },
        ports?.provider,
      );
    },
    { tenantAdministrator: true },
    ports,
  );
}

export const POST = createTestSendHandler();

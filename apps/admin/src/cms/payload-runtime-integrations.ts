import { resendAdapter } from "@payloadcms/email-resend";

import type { EmailAdapter } from "payload";

export const DEFAULT_PAYLOAD_EMAIL_FROM_ADDRESS = "noreply@asymmetric.al";
export const DEFAULT_PAYLOAD_EMAIL_FROM_NAME = "Mission Control";

type PayloadRuntimeEnv = Partial<
  Pick<
    NodeJS.ProcessEnv,
    "PAYLOAD_EMAIL_FROM_ADDRESS" | "PAYLOAD_EMAIL_FROM_NAME" | "RESEND_API_KEY"
  >
>;

export function resolvePayloadEmailAdapter(
  env?: PayloadRuntimeEnv,
): EmailAdapter | undefined {
  const resolved: PayloadRuntimeEnv = env ?? {
    PAYLOAD_EMAIL_FROM_ADDRESS: process.env.PAYLOAD_EMAIL_FROM_ADDRESS,
    PAYLOAD_EMAIL_FROM_NAME: process.env.PAYLOAD_EMAIL_FROM_NAME,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
  };

  if (!resolved.RESEND_API_KEY) {
    return undefined;
  }

  return resendAdapter({
    apiKey: resolved.RESEND_API_KEY,
    defaultFromAddress:
      resolved.PAYLOAD_EMAIL_FROM_ADDRESS ?? DEFAULT_PAYLOAD_EMAIL_FROM_ADDRESS,
    defaultFromName:
      resolved.PAYLOAD_EMAIL_FROM_NAME ?? DEFAULT_PAYLOAD_EMAIL_FROM_NAME,
  });
}

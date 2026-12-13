import {
  RESEND_TEST_SEND_UNANSWERED,
  resendTestSendAnswerSchema,
  resendTestSendRefusalSchema,
} from "@asym/api/email/resend-answers";

import {
  RefusedWrite,
  UnknownOutcomeError,
  writeRouteWithRefusal,
} from "./route-answer";

export const UNKNOWN_TEST_SEND =
  "The test email may have been sent, but its answer couldn’t be read. Check the inbox before you send another.";

export async function writeTestSend(
  send: () => Promise<Response>,
  refused = "Failed to send test email",
) {
  try {
    return await writeRouteWithRefusal(
      send,
      resendTestSendAnswerSchema,
      resendTestSendRefusalSchema,
      { refused, unknown: UNKNOWN_TEST_SEND },
    );
  } catch (caught) {
    if (
      caught instanceof RefusedWrite &&
      resendTestSendRefusalSchema.safeParse(caught.payload).data?.code ===
        RESEND_TEST_SEND_UNANSWERED
    ) {
      throw new UnknownOutcomeError(UNKNOWN_TEST_SEND);
    }

    throw caught;
  }
}

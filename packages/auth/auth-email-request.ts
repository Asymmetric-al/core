import { isObjectValue, isText } from "./guards";

const KNOWN_ADDRESS_CODES: ReadonlySet<string> = new Set([
  "over_email_send_rate_limit",
  "email_address_not_authorized",
  "user_already_exists",
  "email_exists",
]);

type AuthEmailAnswer = {
  readonly status?: unknown;
  readonly code?: unknown;
};

function isAuthEmailAnswer(value: unknown): value is AuthEmailAnswer {
  return isObjectValue(value);
}

export function answerReadsAsSent(cause: unknown): boolean {
  if (cause === null || cause === undefined) {
    return true;
  }

  if (!isAuthEmailAnswer(cause)) {
    return false;
  }

  const { status, code } = cause;

  return status === 429 || (isText(code) && KNOWN_ADDRESS_CODES.has(code));
}

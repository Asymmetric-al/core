import { isNumeric, isObjectValue } from "./guards";

export const PASSWORD_RECOVERY_PATHS = {
  request: "/forgot-password",
  callback: "/forgot-password/callback",
  reset: "/forgot-password/reset",
} as const;

export const PASSWORD_RECOVERY_WINDOW_SECONDS = 60 * 60;

const CLOCK_SKEW_SECONDS = 60;

export type MailboxProofMethod = "recovery" | "otp";

const RECOVERY_ONLY: readonly MailboxProofMethod[] = ["recovery"];

type AmrEntryClaim = {
  readonly method?: unknown;
  readonly timestamp?: unknown;
};

export type AuthenticationMethodsClaim =
  | readonly (AmrEntryClaim | string | null)[]
  | undefined;

function isAmrEntryClaim(value: unknown): value is AmrEntryClaim {
  return isObjectValue(value);
}

export function passwordRecoveryStartedAt(
  amr: AuthenticationMethodsClaim,
  nowSeconds: number,
  methods: readonly MailboxProofMethod[] = RECOVERY_ONLY,
): number | null {
  if (!Array.isArray(amr)) {
    return null;
  }

  let latest: number | null = null;

  for (const entry of amr) {
    if (!isAmrEntryClaim(entry)) {
      continue;
    }

    const { method, timestamp } = entry;

    if (
      methods.some((accepted) => accepted === method) &&
      isNumeric(timestamp) &&
      timestamp <= nowSeconds + CLOCK_SKEW_SECONDS &&
      nowSeconds - timestamp <= PASSWORD_RECOVERY_WINDOW_SECONDS &&
      (latest === null || timestamp > latest)
    ) {
      latest = timestamp;
    }
  }

  return latest;
}

export function passwordRecoverySecondsLeft(
  amr: AuthenticationMethodsClaim,
  nowSeconds: number,
  methods: readonly MailboxProofMethod[] = RECOVERY_ONLY,
): number | null {
  const latest = passwordRecoveryStartedAt(amr, nowSeconds, methods);

  if (latest === null) {
    return null;
  }

  return Math.min(
    PASSWORD_RECOVERY_WINDOW_SECONDS,
    latest + PASSWORD_RECOVERY_WINDOW_SECONDS - nowSeconds,
  );
}

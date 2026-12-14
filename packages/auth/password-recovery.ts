import { withAppBasePath } from "@asym/database/document-reload";

import { isNumeric, isObjectValue } from "./guards";

export const PASSWORD_RECOVERY_PATHS = {
  request: "/forgot-password",
  callback: "/forgot-password/callback",
  reset: "/forgot-password/reset",
} as const;

export const PASSWORD_RECOVERY_WINDOW_SECONDS = 60 * 60;

const CLOCK_SKEW_SECONDS = 60;

type AmrEntryClaim = {
  readonly method?: unknown;
  readonly timestamp?: unknown;
};

function isAmrEntryClaim(value: unknown): value is AmrEntryClaim {
  return isObjectValue(value);
}

export function passwordRecoveryRedirectUrl(origin: string): string {
  return new URL(
    withAppBasePath(PASSWORD_RECOVERY_PATHS.callback),
    origin,
  ).toString();
}

export function passwordRecoveryStartedAt(
  amr: unknown,
  nowSeconds: number,
): number | null {
  if (!Array.isArray(amr)) {
    return null;
  }

  let latest: number | null = null;
  const entries: readonly unknown[] = amr;

  for (const entry of entries) {
    if (!isAmrEntryClaim(entry)) {
      continue;
    }

    const { method, timestamp } = entry;

    if (
      method === "recovery" &&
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
  amr: unknown,
  nowSeconds: number,
): number | null {
  const latest = passwordRecoveryStartedAt(amr, nowSeconds);

  if (latest === null) {
    return null;
  }

  return Math.min(
    PASSWORD_RECOVERY_WINDOW_SECONDS,
    latest + PASSWORD_RECOVERY_WINDOW_SECONDS - nowSeconds,
  );
}

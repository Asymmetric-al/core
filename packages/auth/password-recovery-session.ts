import { passwordRecoverySecondsLeft } from "./password-recovery";

interface ClaimsReader {
  auth: {
    getClaims(): Promise<{
      data: { claims?: { amr?: unknown } } | null;
      error: unknown;
    }>;
  };
}

export class RecoveryWindowUnreadableError extends Error {
  constructor() {
    super("The provider could not be reached to read the recovery window.");
    this.name = "RecoveryWindowUnreadableError";
  }
}

function providerDidNotAnswer(error: unknown): boolean {
  const { name, status } = (error ?? {}) as {
    name?: unknown;
    status?: unknown;
  };
  return (
    name === "AuthRetryableFetchError" ||
    typeof status !== "number" ||
    status === 0 ||
    status === 429 ||
    status >= 500
  );
}

export async function recoverySecondsLeft(
  supabase: ClaimsReader,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<number | null> {
  const { data, error } = await supabase.auth.getClaims();
  if (error && providerDidNotAnswer(error))
    throw new RecoveryWindowUnreadableError();
  if (error || !data?.claims) return null;
  return passwordRecoverySecondsLeft(data.claims.amr, nowSeconds);
}

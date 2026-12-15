import {
  passwordRecoverySecondsLeft,
  passwordRecoveryStartedAt,
} from "./password-recovery";
import type { AuthenticationMethodsClaim } from "./password-recovery";
import { providerDidNotAnswer } from "./provider-answer";

interface ClaimsReader {
  auth: {
    getClaims: () => Promise<{
      data: { claims?: { amr?: AuthenticationMethodsClaim } } | null;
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

const KEY_SET_PATH = /\/\.well-known\/jwks\.json(?:[?#]|$)/;

export interface KeySetWatch {
  failed: boolean;
  fetch: typeof fetch;
}

export function keySetWatch(inner?: typeof fetch): KeySetWatch {
  const watch: KeySetWatch = {
    failed: false,
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const keySet = KEY_SET_PATH.test(url);

      try {
        const response = inner
          ? await inner(input, init)
          : await fetch(input, init);

        if (keySet && !response.ok) {
          watch.failed = true;
        }

        return response;
      } catch (error) {
        if (keySet) {
          watch.failed = true;
        }

        throw error;
      }
    },
  };

  return watch;
}

export async function readRecoveryWindow(
  supabase: ClaimsReader,
  nowSeconds = Math.floor(Date.now() / 1000),
  keySet?: { failed: boolean },
): Promise<{ secondsLeft: number; startedAt: number } | null> {
  const { data, error } = await supabase.auth.getClaims();

  if (
    Boolean(error) &&
    (keySet?.failed === true || providerDidNotAnswer(error))
  ) {
    throw new RecoveryWindowUnreadableError();
  }

  if (Boolean(error) || !data?.claims) {
    return null;
  }

  const secondsLeft = passwordRecoverySecondsLeft(data.claims.amr, nowSeconds);
  const startedAt = passwordRecoveryStartedAt(data.claims.amr, nowSeconds);

  return secondsLeft === null || startedAt === null
    ? null
    : { secondsLeft, startedAt };
}

export async function recoverySecondsLeft(
  supabase: ClaimsReader,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<number | null> {
  return (await readRecoveryWindow(supabase, nowSeconds))?.secondsLeft ?? null;
}

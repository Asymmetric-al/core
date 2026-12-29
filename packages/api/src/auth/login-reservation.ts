import {
  beginLoginConfirmation,
  extendLinkIssuanceLease,
  releaseLinkIssuanceLease,
  reserveLoginFinish,
} from "../identity/protected-links";
import type { LandingKey } from "../identity/protected-links";

const RESERVED_SECONDS = 30;
const ANSWER_LIMIT_MS = 10_000;
const SAVE_LIMIT_MS = 15_000;

export interface LoginReservation {
  passwordChosen: boolean | null;
  keep: () => Promise<boolean>;
  beginConfirmation: (key: LandingKey) => Promise<boolean>;
  saveStarted: () => void;
  saveAnswered: () => void;
  release: () => Promise<void>;
}

export interface SaveLimit {
  fetch: typeof fetch;
  run: <T>(save: () => Promise<T>) => Promise<T>;
}

export function saveLimit(inner?: typeof fetch): SaveLimit {
  let signal: AbortSignal | null = null;

  return {
    async fetch(input: RequestInfo | URL, init?: RequestInit) {
      const limited =
        signal && init?.method === "PUT" ? { ...init, signal } : init;

      return inner ? await inner(input, limited) : await fetch(input, limited);
    },
    async run(save) {
      const late = new AbortController();

      const timer = setTimeout(() => {
        late.abort();
      }, SAVE_LIMIT_MS);

      signal = late.signal;

      try {
        return await save();
      } finally {
        clearTimeout(timer);
        signal = null;
      }
    },
  };
}

export async function reserveLogin(
  userId: string,
): Promise<LoginReservation | null> {
  const lease = await reserveLoginFinish(userId);

  if (!lease) {
    return null;
  }

  const { account, token } = lease;
  let saving = false;

  return {
    passwordChosen: lease.passwordChosen,
    async beginConfirmation(key) {
      const askedAt = performance.now();
      const ready = await beginLoginConfirmation(key, userId, token);

      return ready && performance.now() - askedAt <= ANSWER_LIMIT_MS;
    },
    async keep() {
      const askedAt = performance.now();

      try {
        const kept = await extendLinkIssuanceLease(
          account,
          token,
          RESERVED_SECONDS,
        );

        return kept && performance.now() - askedAt <= ANSWER_LIMIT_MS;
      } catch {
        return false;
      }
    },
    saveStarted() {
      saving = true;
    },
    saveAnswered() {
      saving = false;
    },
    async release() {
      if (saving) {
        return;
      }

      try {
        await releaseLinkIssuanceLease(account, token);
      } catch {
        console.error("[auth] login_reservation_not_released");
      }
    },
  };
}

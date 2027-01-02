import { registerSessionChangeCleanup } from "@asym/auth/client-session";
import { withAppBasePath } from "@asym/database/document-reload";
import { readBrowserSessionSignal } from "@asym/database/document-session";
import { signInPathAfter } from "@asym/database/session-end";
import { z } from "zod";

const STORAGE_KEY = "asym:account-closure";
const PARAMETER = "closure";
const LIFETIME_MS = 10 * 60_000;

const outcomeSchema = z.enum(["closed", "closed_stopping_gifts", "uncertain"]);

const recordSchema = z.object({
  id: z.string().min(1),
  at: z.number(),
  outcome: outcomeSchema,
});

export type AccountClosureOutcome = z.output<typeof outcomeSchema>;

export interface PreparedClosureOutcome {
  readonly href: string;
  readonly record: (outcome: AccountClosureOutcome) => void;
  readonly forget: () => boolean;
}

function forget(): boolean {
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);

    return true;
  } catch {
    return false;
  }
}

function write(id: string, outcome: AccountClosureOutcome): boolean {
  try {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ id, at: Date.now(), outcome }),
    );

    return true;
  } catch {
    return false;
  }
}

export function prepareClosureOutcome(): PreparedClosureOutcome {
  const id = crypto.randomUUID();
  const kept = write(id, "uncertain");

  return {
    href: withAppBasePath(
      kept ? `/login?${PARAMETER}=${id}` : signInPathAfter("signed_out"),
    ),
    record: (outcome) => {
      write(id, outcome);
    },
    forget,
  };
}

export function readClosureOutcome(): AccountClosureOutcome | null {
  const id = new URLSearchParams(window.location.search).get(PARAMETER);

  if (id === null || readBrowserSessionSignal()) {
    return null;
  }

  try {
    const record = recordSchema.safeParse(
      JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "null"),
    );

    return record.success &&
      record.data.id === id &&
      Date.now() - record.data.at < LIFETIME_MS
      ? record.data.outcome
      : null;
  } catch {
    return null;
  }
}

export function subscribeClosureOutcome(notify: () => void): () => void {
  const unregister = registerSessionChangeCleanup(() => {
    forget();
    notify();
  });

  window.addEventListener("focus", notify);
  window.addEventListener("pageshow", notify);

  return () => {
    unregister();
    window.removeEventListener("focus", notify);
    window.removeEventListener("pageshow", notify);
  };
}

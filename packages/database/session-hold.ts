import { readBrowserSessionEnd } from "./document-session";
import { hasUnsavedWork } from "./unsaved-work";

const HOLD_LIMIT_MS = 12 * 60 * 60_000;

type SessionSignal = string | null | undefined;

export interface SessionHolder {
  readonly cover: () => void;
  readonly wipe: () => void;
}

interface SessionHold {
  readonly session: string;
  readonly wall: number;
  readonly elapsed: number;
  readonly limit: ReturnType<typeof setTimeout>;
  readonly over: AbortController;
}

let holder: SessionHolder | null = null;
let hold: SessionHold | null = null;
let begun = 0;
const continued = new Set<string>();

function heldFor({ wall, elapsed }: SessionHold): number {
  return Math.max(Date.now() - wall, performance.now() - elapsed);
}

function begin(session: string, { cover, wipe }: SessionHolder): void {
  begun += 1;
  hold = {
    session,
    wall: Date.now(),
    elapsed: performance.now(),
    limit: setTimeout(wipe, HOLD_LIMIT_MS),
    over: new AbortController(),
  };
  queueMicrotask(cover);
}

export function registerSessionHolder(next: SessionHolder): () => void {
  holder = next;

  return () => {
    if (holder !== next) {
      return;
    }

    holder = null;

    if (hold) {
      next.wipe();
    }
  };
}

export function holdsSession(session: SessionSignal): boolean {
  const end = readBrowserSessionEnd();

  if (!holder || end?.reason !== "expired" || end.signal !== session) {
    return false;
  }

  if (hold) {
    return heldFor(hold) < HOLD_LIMIT_MS;
  }

  if (!hasUnsavedWork()) {
    return false;
  }

  begin(end.signal, holder);

  return true;
}

export function isSessionHeld(): boolean {
  return hold !== null;
}

export function sessionHoldsBegun(): number {
  return begun;
}

export function endSessionHold(): void {
  const ended = hold;
  hold = null;

  if (ended) {
    clearTimeout(ended.limit);
    ended.over.abort();
  }
}

export function continueSession(earlier: string): void {
  continued.add(earlier);
  endSessionHold();
}

export function presentSession(
  signal: SessionSignal,
  present: SessionSignal,
): SessionSignal {
  return signal && continued.has(signal) ? present : signal;
}

export async function sessionHoldEnded(
  caller?: AbortSignal | null,
): Promise<void> {
  caller?.throwIfAborted();

  if (!hold) {
    return;
  }

  const { signal } = hold.over;
  const either = caller ? AbortSignal.any([caller, signal]) : signal;

  await new Promise<void>((resolve) => {
    either.addEventListener("abort", () => resolve(), { once: true });
  });
  caller?.throwIfAborted();
}

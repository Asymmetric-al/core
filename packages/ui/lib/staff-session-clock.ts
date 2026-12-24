import type { StaffDeadlines } from "@asym/database/session-activity";

import { isNumeric } from "./guards";

export function timeOf(value: string | null | undefined): number | null {
  if (!value) {
    return null;
  }

  const time = Date.parse(value);

  return Number.isFinite(time) ? time : null;
}

export function clockTime(at: number): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
}

export function minutesLeft(endsAt: number, now: number): number {
  return Math.max(1, Math.ceil((endsAt - now) / 60_000));
}

export type Sent = { wall: number; elapsed: number };

export type Anchor = Sent & { server: number };

export function sentNow(): Sent {
  return { wall: Date.now(), elapsed: performance.now() };
}

export function documentRequestSent(): Sent | null {
  try {
    const [entry] = performance.getEntriesByType("navigation");

    const elapsed =
      entry !== undefined &&
      "requestStart" in entry &&
      isNumeric(entry.requestStart)
        ? entry.requestStart
        : 0;

    const wall = Date.now() - (performance.now() - elapsed);

    return Number.isFinite(wall) ? { wall, elapsed } : null;
  } catch {
    return null;
  }
}

export function deadlineOf(deadlines: StaffDeadlines): number {
  return Math.min(
    Date.parse(deadlines.idleEndsAt),
    timeOf(deadlines.endsAt) ?? Infinity,
  );
}

export function anchorAt(checkedAt: string, sent: Sent): Anchor {
  return { server: Date.parse(checkedAt), ...sent };
}

export function serverNow(anchor: Anchor): number {
  return (
    anchor.server +
    Math.max(Date.now() - anchor.wall, performance.now() - anchor.elapsed)
  );
}

import type { Attempts } from "./use-change";

export interface PostingAttempts<Body> extends Attempts<Body> {
  pending: (change: Body) => Body | undefined;
}

export function unansweredPostings<Body extends { previewSha256: string }>(
  identify?: (body: Body) => string,
): PostingAttempts<Body> {
  const kept = new Map<string, { commandId: string; pending?: Body }>();

  const keyOf =
    identify ??
    (({ previewSha256: _, ...asked }: Body) => JSON.stringify(asked));

  const attemptOf = (change: Body) => {
    const key = keyOf(change);
    const attempt = kept.get(key) ?? { commandId: crypto.randomUUID() };
    kept.set(key, attempt);

    return attempt;
  };

  return {
    next: (change) => {
      const { commandId, pending } = attemptOf(change);

      return { commandId, unsure: pending !== undefined };
    },
    pending: (change) => kept.get(keyOf(change))?.pending,
    lose: (change) => {
      const attempt = attemptOf(change);
      kept.set(keyOf(change), {
        ...attempt,
        pending: attempt.pending ?? change,
      });
    },
    forget: (change) => {
      kept.delete(keyOf(change));
    },
  };
}

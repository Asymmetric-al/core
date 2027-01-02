export const READ_DEADLINE_MS = 3000;

const STALL_TOLERANCE_MS = 25;

const STALL_LIMIT_MS = 5000;

const STALL_GRACE_MS = 500;

export async function withinReadDeadline<T>(
  read: (signal: AbortSignal) => PromiseLike<T>,
  timeoutMs = READ_DEADLINE_MS,
): Promise<T | null> {
  const controller = new AbortController();
  const startedAt = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timedOut = new Promise<null>((resolve) => {
    const giveUp = () => {
      controller.abort();
      resolve(null);
    };

    timer = setTimeout(() => {
      const lateMs = performance.now() - startedAt - timeoutMs;

      if (lateMs > STALL_TOLERANCE_MS && lateMs <= STALL_LIMIT_MS) {
        timer = setTimeout(giveUp, STALL_GRACE_MS);
      } else {
        giveUp();
      }
    }, timeoutMs);
  });

  try {
    const answer = await Promise.race([read(controller.signal), timedOut]);
    const answeredAfterMs = performance.now() - startedAt;

    return answeredAfterMs > timeoutMs + STALL_LIMIT_MS + STALL_GRACE_MS
      ? null
      : answer;
  } finally {
    clearTimeout(timer);
  }
}

const FILES_AT_ONCE = 4;

export async function eachFile<T>(
  items: readonly T[],
  signal: AbortSignal | undefined,
  work: (item: T) => Promise<void>,
) {
  const waiting = items.values();
  let stopped = false;

  const worker = async () => {
    for (const item of waiting) {
      if (stopped) {
        return;
      }

      try {
        signal?.throwIfAborted();
        await work(item);
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  };

  const results = await Promise.allSettled(
    Array.from({ length: FILES_AT_ONCE }, worker),
  );

  for (const result of results) {
    if (result.status === "rejected") {
      throw result.reason;
    }
  }

  signal?.throwIfAborted();
}

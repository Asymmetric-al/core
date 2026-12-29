export type Work = "export" | "import" | "mail";

export function workLog() {
  const operations: { work: Work; start: number; end: number }[] = [];

  return {
    during: async <T>(work: Work, run: () => Promise<T>) => {
      const operation = {
        work,
        start: performance.now(),
        end: Number.POSITIVE_INFINITY,
      };

      operations.push(operation);

      try {
        return await run();
      } finally {
        operation.end = performance.now();
      }
    },
    metBetween: (from: number, to: number) =>
      [
        ...new Set(
          operations.flatMap(({ work, start, end }) =>
            start < to && end > from ? [work] : [],
          ),
        ),
      ].toSorted(),
  };
}

export async function together<T extends readonly Promise<unknown>[] | []>(
  enough: AbortController,
  work: T,
): Promise<{ -readonly [Part in keyof T]: Awaited<T[Part]> }> {
  await Promise.all(
    work.map(async (part) => {
      try {
        await part;
      } catch {
        enough.abort();
      }
    }),
  );

  return await Promise.all(work);
}

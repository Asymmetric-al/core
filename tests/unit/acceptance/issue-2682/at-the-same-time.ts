import { setTimeout as pause } from "node:timers/promises";

const LIMIT_MS = 30_000;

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

async function within<T>(
  limitMs: number,
  failure: string,
  work: (over: AbortSignal) => Promise<T>,
) {
  const over = new AbortController();

  const limit = async () => {
    await pause(limitMs, undefined, { signal: over.signal });

    throw new Error(`${failure} within ${limitMs / 1000} s`);
  };

  try {
    return await Promise.race([work(over.signal), limit()]);
  } finally {
    over.abort();
  }
}

async function giveTimeToEnd(
  limitMs: number,
  work: Iterable<Promise<unknown>>,
) {
  const over = new AbortController();

  await Promise.race([
    Promise.allSettled(work),
    pause(limitMs, undefined, { signal: over.signal }),
  ]);
  over.abort();
}

export async function together<T extends readonly Promise<unknown>[] | []>(
  enough: AbortController,
  work: T,
  limitMs = LIMIT_MS,
): Promise<{ -readonly [Part in keyof T]: Awaited<T[Part]> }> {
  try {
    return await Promise.all(work);
  } catch (error) {
    enough.abort();
    await giveTimeToEnd(limitMs, work);

    throw error;
  }
}

export async function askWhileHeld<T>(
  lock: {
    holdsUsUp: () => Promise<boolean>;
    letGo: () => Promise<void>;
  },
  ask: () => Promise<T>,
  { holdOnMs = 0, limitMs = LIMIT_MS } = {},
) {
  const answer = ask();
  const ended = Promise.allSettled([answer]);

  const waitsForTheLock = async (over: AbortSignal) => {
    while (!(await lock.holdsUsUp())) {
      await pause(5, undefined, { signal: over });
    }

    return true;
  };

  const letGo = async () => {
    await within(limitMs, "The lock was not let go", lock.letGo);
    await within(
      limitMs,
      "The lock was gone, but the request did not end",
      () => ended,
    );
  };

  let waited: boolean;

  try {
    waited = await within(
      limitMs,
      "The request neither ended nor waited for the lock",
      (over) => Promise.race([answer.then(() => false), waitsForTheLock(over)]),
    );
    await pause(waited ? holdOnMs : 0);
  } catch (error) {
    await Promise.allSettled([letGo()]);

    throw error;
  }

  await letGo();

  return { waited, answer: await answer };
}

export function gate(limitMs = LIMIT_MS) {
  const shut = new AbortController();
  const over = new AbortController();
  const inside = new Set<Promise<unknown>>();

  return {
    enter: async <T>(run: (over: AbortSignal) => Promise<T>) => {
      shut.signal.throwIfAborted();
      const visit = run(over.signal);
      inside.add(visit);

      try {
        return await visit;
      } finally {
        inside.delete(visit);
      }
    },
    close: async () => {
      shut.abort();
      await giveTimeToEnd(limitMs, inside);
      over.abort();
    },
  };
}

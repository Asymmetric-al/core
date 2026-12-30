import { useEffect } from "react";

interface ReadState {
  dataUpdateCount: number;
  dataUpdatedAt: number;
}

interface CachedRead {
  state: ReadState;
}

const interruptedAt = new WeakMap<CachedRead, ReadState>();

export function wasReadInterrupted(cached: CachedRead): boolean {
  const last = interruptedAt.get(cached);

  return (
    last !== undefined &&
    last.dataUpdateCount === cached.state.dataUpdateCount &&
    last.dataUpdatedAt === cached.state.dataUpdatedAt
  );
}

export function useInterruptedRead(
  cached: CachedRead | undefined,
  isInterrupted: boolean,
): boolean {
  useEffect(() => {
    if (cached && isInterrupted) {
      const { dataUpdateCount, dataUpdatedAt } = cached.state;
      interruptedAt.set(cached, { dataUpdateCount, dataUpdatedAt });
    }
  }, [cached, isInterrupted]);

  return isInterrupted || (cached !== undefined && wasReadInterrupted(cached));
}

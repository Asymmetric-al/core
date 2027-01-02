import type { PayloadDatabasePoolOptions } from "./payload-database-config";
import type { BaseDatabaseAdapter } from "payload";

type SaveTransactions = Pick<
  BaseDatabaseAdapter,
  "beginTransaction" | "commitTransaction" | "rollbackTransaction"
>;

type EndTransaction = SaveTransactions["commitTransaction"];

type PoolLimits = Pick<
  PayloadDatabasePoolOptions,
  "connectionTimeoutMillis" | "max"
>;

type Places = ReturnType<typeof createPlaces>;

const DRIVER_DEFAULT_POOL_MAX = 10;
const PLACES = Symbol.for("asym.payload-save-places");

function createPlaces(count: number, longestWaitMs: number) {
  const waiting: (() => void)[] = [];
  let free = count;

  return {
    take: async () => {
      if (free > 0) {
        free -= 1;

        return;
      }

      await new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;

        const turn = () => {
          clearTimeout(timer);
          resolve();
        };

        waiting.push(turn);

        if (longestWaitMs > 0) {
          timer = setTimeout(() => {
            waiting.splice(waiting.indexOf(turn), 1);
            reject(
              new Error(
                `[payload] This save waited ${longestWaitMs} ms for the saves before it.`,
              ),
            );
          }, longestWaitMs);
        }
      });
    },
    giveBack: () => {
      const startNext = waiting.shift();

      if (startNext) {
        startNext();
      } else {
        free += 1;
      }
    },
  };
}

export async function takeSavePlace(payload: {
  db: SaveTransactions & { [PLACES]?: Places };
}): Promise<() => void> {
  const places = payload.db[PLACES];
  await places?.take();

  return () => places?.giveBack();
}

export function keepOneConnectionForReads<Adapter extends SaveTransactions>(
  adapter: Adapter,
  {
    max = DRIVER_DEFAULT_POOL_MAX,
    connectionTimeoutMillis: longestWaitMs = 0,
  }: PoolLimits,
): Adapter {
  const places = createPlaces(Math.max(1, max - 1), longestWaitMs);
  const open = new Set<number | string>();
  const begin = adapter.beginTransaction.bind(adapter);

  const ending = (end: EndTransaction): EndTransaction => {
    const finish = end.bind(adapter);

    return async (incoming) => {
      const id = incoming instanceof Promise ? await incoming : incoming;
      const holdsPlace = open.delete(id);

      try {
        await finish(id);
      } finally {
        if (holdsPlace) {
          places.giveBack();
        }
      }
    };
  };

  adapter.beginTransaction = async (options) => {
    await places.take();
    let id: Awaited<ReturnType<typeof begin>> = null;

    try {
      id = await begin(options);
    } finally {
      if (id === null) {
        places.giveBack();
      } else {
        open.add(id);
      }
    }

    return id;
  };

  adapter.commitTransaction = ending(adapter.commitTransaction);
  adapter.rollbackTransaction = ending(adapter.rollbackTransaction);

  return Object.assign(adapter, { [PLACES]: places });
}

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  keepOneConnectionForReads,
  takeSavePlace,
} from "../../../apps/admin/src/cms/payload-save-queue";

function adapter() {
  let next = 0;

  return {
    beginTransaction: vi.fn(
      async (): Promise<null | number | string> => `save-${(next += 1)}`,
    ),
    commitTransaction: vi.fn(
      async (_id: number | Promise<number | string> | string) => undefined,
    ),
    rollbackTransaction: vi.fn(
      async (_id: number | Promise<number | string> | string) => undefined,
    ),
  };
}

const settled = async () => {
  await vi.advanceTimersByTimeAsync(0);
};

describe("saves leave one Payload connection free for the reads they wait on", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens one transaction at a time on a pool of two, in the order the saves came", async () => {
    const driver = adapter();
    const db = keepOneConnectionForReads({ ...driver }, { max: 2 });

    const first = await db.beginTransaction();
    const second = db.beginTransaction();
    const third = db.beginTransaction();
    await settled();
    expect(driver.beginTransaction).toHaveBeenCalledOnce();

    await db.commitTransaction(String(first));
    await expect(second).resolves.toBe("save-2");
    expect(driver.beginTransaction).toHaveBeenCalledTimes(2);

    await db.rollbackTransaction("save-2");
    await expect(third).resolves.toBe("save-3");
  });

  it.each([
    [3, 2],
    [10, 9],
    [undefined, 9],
  ])(
    "opens all but one of a pool of %s connections at once",
    async (max, most) => {
      const driver = adapter();
      const db = keepOneConnectionForReads({ ...driver }, { max });

      const saves = Array.from({ length: 12 }, () => db.beginTransaction());
      await settled();
      expect(driver.beginTransaction).toHaveBeenCalledTimes(most);

      for (const save of saves) {
        await db.commitTransaction(String(await save));
      }

      expect(driver.beginTransaction).toHaveBeenCalledTimes(12);
    },
  );

  it("frees a place once for each transaction, however often it is ended", async () => {
    const driver = adapter();
    const db = keepOneConnectionForReads({ ...driver }, { max: 2 });

    const first = String(await db.beginTransaction());
    const second = db.beginTransaction();
    const third = db.beginTransaction();

    await Promise.all([
      db.commitTransaction(first),
      db.commitTransaction(Promise.resolve(first)),
      db.rollbackTransaction(first),
      db.rollbackTransaction("never-opened"),
    ]);
    await settled();

    expect(driver.beginTransaction).toHaveBeenCalledTimes(2);

    await db.commitTransaction(String(await second));
    await expect(third).resolves.toBe("save-3");
  });

  it("frees the place when the transaction cannot start, is not supported, or fails to commit", async () => {
    const driver = adapter();
    const db = keepOneConnectionForReads({ ...driver }, { max: 2 });

    driver.beginTransaction.mockRejectedValueOnce(new Error("no connection"));
    await expect(db.beginTransaction()).rejects.toThrow("no connection");

    driver.beginTransaction.mockResolvedValueOnce(null);
    await expect(db.beginTransaction()).resolves.toBeNull();

    const third = String(await db.beginTransaction());

    driver.commitTransaction.mockRejectedValueOnce(new Error("commit failed"));
    await expect(db.commitTransaction(third)).rejects.toThrow("commit failed");

    await expect(db.beginTransaction()).resolves.toBe("save-2");
  });

  it("gives a check a place between the saves without opening a transaction", async () => {
    const driver = adapter();
    const db = keepOneConnectionForReads({ ...driver }, { max: 2 });

    const first = String(await db.beginTransaction());
    const check = takeSavePlace({ db });
    const second = db.beginTransaction();
    await db.commitTransaction(first);
    const leave = await check;
    await settled();
    expect(driver.beginTransaction).toHaveBeenCalledOnce();

    leave();
    await expect(second).resolves.toBe("save-2");
  });

  it("keeps the saves still waiting when the time limit of a save that got its turn passes", async () => {
    const driver = adapter();

    const db = keepOneConnectionForReads(
      { ...driver },
      { max: 2, connectionTimeoutMillis: 5000 },
    );

    const first = String(await db.beginTransaction());
    const second = db.beginTransaction();

    await vi.advanceTimersByTimeAsync(1000);
    await db.commitTransaction(first);
    const third = db.beginTransaction();

    await vi.advanceTimersByTimeAsync(4500);
    await db.commitTransaction(String(await second));
    await settled();

    expect(driver.beginTransaction).toHaveBeenCalledTimes(3);
    await expect(third).resolves.toBe("save-3");
  });

  it("refuses a save that waited as long as the pool lets a request wait, and forgets it", async () => {
    const driver = adapter();

    const db = keepOneConnectionForReads(
      { ...driver },
      { max: 2, connectionTimeoutMillis: 5000 },
    );

    const first = String(await db.beginTransaction());
    const second = Promise.allSettled([db.beginTransaction()]);

    await vi.advanceTimersByTimeAsync(4999);
    const later = db.beginTransaction();

    await vi.advanceTimersByTimeAsync(1);
    await expect(second).resolves.toMatchObject([
      {
        status: "rejected",
        reason: {
          message:
            "[payload] This save waited 5000 ms for the saves before it.",
        },
      },
    ]);

    await db.commitTransaction(first);
    await expect(later).resolves.toBe("save-2");
    expect(driver.beginTransaction).toHaveBeenCalledTimes(2);
  });
});

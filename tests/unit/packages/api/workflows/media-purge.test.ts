import { describe, expect, it, vi } from "vitest";

import { loadWithLimits } from "../../../../fixtures/cms-capacity";

import {
  mediaPurge,
  mediaPurgeHandler,
} from "../../../../../packages/api/src/workflows/functions/media-purge";

describe("media-purge Inngest function (AL-2679)", () => {
  it("registers daily at 0 4 * * * with concurrency limit 1 and retries 0", () => {
    expect(mediaPurge.opts.id).toBe("media-purge");
    expect(mediaPurge.opts.triggers).toEqual([{ cron: "0 4 * * *" }]);
    expect(mediaPurge.opts.concurrency).toEqual([{ limit: 1 }]);
    expect(mediaPurge.opts.retries).toBe(0);
  });

  it("returns secret-free purge counts directly from the runner and throws on failure", async () => {
    const summary = {
      runId: "11111111-1111-4111-8111-111111111111",
      scanned: 4,
      purged: 2,
      skippedLiveUse: 1,
      skippedShared: 1,
      abandonedFailed: 1,
      declaredFailedPurged: 1,
      stagingSwept: 2,
      failedStorageCalls: 0,
    };

    const runner = vi.fn().mockResolvedValue(summary);

    await expect(mediaPurgeHandler(runner)).resolves.toEqual(summary);
    expect(runner).toHaveBeenCalledExactlyOnceWith();

    const failingRunner = vi
      .fn()
      .mockRejectedValue(new Error("media_purge_failed"));

    await expect(mediaPurgeHandler(failingRunner)).rejects.toThrow(
      "media_purge_failed",
    );
  });

  it("starts no clean-up while the number of runs at a time is broken, and still loads", async () => {
    const { mediaPurgeHandler: handler } = await loadWithLimits(
      [["purge.parallelRuns", 0]],
      () =>
        import("../../../../../packages/api/src/workflows/functions/media-purge"),
    );

    const runner = vi.fn();

    await expect(handler(runner)).rejects.toThrow("purge.parallelRuns");
    expect(runner).not.toHaveBeenCalled();
  });
});

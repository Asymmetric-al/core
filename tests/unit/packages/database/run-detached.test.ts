import { afterEach, describe, expect, it, vi } from "vitest";

import { runDetached } from "../../../../packages/database/detached";

describe("runDetached", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("leaves a fulfilled task silent", async () => {
    const microtasks = vi.spyOn(globalThis, "queueMicrotask");

    runDetached(Promise.resolve("done"));
    await Promise.resolve();
    await Promise.resolve();

    expect(microtasks).not.toHaveBeenCalled();
  });

  it("rethrows a rejection outside the caller, as an unawaited promise would surface it", async () => {
    const failure = new Error("invalidate failed");
    const scheduled: VoidFunction[] = [];

    vi.spyOn(globalThis, "queueMicrotask").mockImplementation((task) => {
      scheduled.push(task);
    });

    runDetached(Promise.reject(failure));
    await Promise.resolve();
    await Promise.resolve();

    expect(scheduled).toHaveLength(1);
    expect(() => scheduled[0]?.()).toThrow(failure);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { boundedScheduleRpc } from "../../../../../packages/api/src/donate/money-schedule";

describe("AL-2671 FR-149: a call of the money schedule leaves no timer behind", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("clears its time limit once the call has answered", async () => {
    const read = boundedScheduleRpc(
      async () => ({ data: [], error: null }),
      () => 5000,
    );

    await expect(read("money_due_work", { p_limit: 8 })).resolves.toEqual({
      data: [],
      error: null,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears its time limit once the call has failed", async () => {
    const read = boundedScheduleRpc(
      async () => {
        throw new Error("connection lost");
      },
      () => 5000,
    );

    await expect(read("money_due_work", { p_limit: 8 })).rejects.toThrow(
      "connection lost",
    );
    expect(vi.getTimerCount()).toBe(0);
  });
});

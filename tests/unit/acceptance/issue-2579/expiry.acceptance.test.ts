import { afterEach, describe, expect, it, vi } from "vitest";

import { turnOn } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import {
  describeHeldExpiry,
  expire,
  finishedWithHeld,
  REVIEW_TIME,
  viewOf,
} from "./expiry-scenarios";

describeHeldExpiry("#2579 held rows whose review time ended", () =>
  memoryWorld(),
);

describe("#2579 the moment the review time ends", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["just before it", -1, false, 0],
    ["exactly at it", 0, true, 2],
    ["just after it", 1, true, 2],
  ])("%s", async (_, offset, ended, expired) => {
    const world = memoryWorld();
    await turnOn(world);
    const s = await finishedWithHeld(world);
    const finished = new Date("2026-02-15T15:00:00.000Z");
    await world.finishAt(s.id, finished);
    vi.useFakeTimers({
      now: finished.getTime() + REVIEW_TIME + offset,
      toFake: ["Date"],
    });

    await expect(viewOf(s, s.id)).resolves.toMatchObject({
      reviewDeadline: "17 Mar 2026, 22:00 Indochina Time",
      reviewEnded: ended,
    });
    await expect(expire(world)).resolves.toEqual({ expired, finished: true });
  });
});

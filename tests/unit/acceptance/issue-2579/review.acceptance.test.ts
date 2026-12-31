import { afterEach, describe, expect, it, vi } from "vitest";

import { turnOn } from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { recordIdOf } from "../issue-2561/people";
import {
  expire,
  finishedWithHeld,
  REVIEW_TIME,
  viewOf,
} from "./expiry-scenarios";
import { giveLevel, leaveOutRow, listHeld } from "./held-review";
import { describeHeldReview, NOTHING_TO_REVIEW } from "./review-scenarios";

describeHeldReview("#2579 review of held rows", () => memoryWorld());

describe("#2579 the moment the time to review ends", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["just before it", -1, [3, 5], { outcome: "recorded" }, 1],
    [
      "exactly at it",
      0,
      [],
      { outcome: "refused", code: "not_reviewed_in_time" },
      2,
    ],
    [
      "just after it",
      1,
      [],
      { outcome: "refused", code: "not_reviewed_in_time" },
      2,
    ],
  ])("%s", async (_, offset, listed, answer, expired) => {
    const world = memoryWorld();
    await turnOn(world);
    const s = await finishedWithHeld(world);
    giveLevel(s);
    const finished = new Date("2026-02-15T15:00:00.000Z");
    await world.finishAt(s.id, finished);
    vi.useFakeTimers({
      now: finished.getTime() + REVIEW_TIME + offset,
      toFake: ["Date"],
    });

    const { reviewsHeld = false } = await viewOf(s, s.id);
    expect(reviewsHeld).toBe(listed.length > 0);
    await expect(listHeld(s, s.id)).resolves.toMatchObject({
      rows: listed.map((row) => ({ row })),
    });
    await expect(leaveOutRow(s, s.id, 3)).resolves.toMatchObject(answer);

    vi.setSystemTime(finished.getTime() + REVIEW_TIME);
    await expect(expire(world)).resolves.toEqual({ expired, finished: true });
  });
});

describe("#2579 a list of many held rows", () => {
  it("reads on past rows the person can't see, and asks about each person once", async () => {
    const world = memoryWorld();
    await turnOn(world);

    const s = await finishedWithHeld(world, [
      "Fresh",
      ...Array.from({ length: 1001 }, () => "Held" as const),
    ]);

    giveLevel(s);
    const last = recordIdOf("Held1003x");
    const asked: string[][] = [];

    const sightOf: Stage["owners"]["sightOf"] = async (_, ids) => {
      asked.push([...ids]);

      return await Promise.resolve(
        ids.map((id) =>
          id === last
            ? { sight: "seen", label: "Grace Field", now: [] }
            : { sight: "hidden" },
        ),
      );
    };

    const reviewer = {
      caller: s.caller,
      ports: { ...s.ports, owners: { ...s.owners, sightOf } },
    };

    await expect(listHeld(reviewer, s.id)).resolves.toMatchObject({
      rows: [{ row: 1003, person: { label: "Grace Field" } }],
      nextAfterRow: null,
    });
    expect(asked.map(({ length }) => length)).toEqual([1000, 1]);

    asked.length = 0;
    await expect(
      listHeld(reviewer, s.id, { changes: { afterRow: 1003 } }),
    ).resolves.toStrictEqual(NOTHING_TO_REVIEW);
    expect(asked).toEqual([]);
  }, 60_000);
});

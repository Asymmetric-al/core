import { describe, expect, it } from "vitest";
import { z } from "zod";

import { turnOn } from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import {
  finishedWithHeld,
  stoppedWithHeld,
  viewOf,
} from "../issue-2579/expiry-scenarios";
import { giveLevel } from "../issue-2579/held-review";

const CLOSED =
  "The import reversal was confirmed. The rows that are left weren't brought in. Start a fresh import for them.";

const TAKE_BACK = "Prepare reversal is the way to take them back.";

const answerSchema = z.record(z.string(), z.json());

const reversibleWorld = async () => {
  const own = memoryWorld();
  const state = { isReversed: false };

  const world: World = {
    ...own,
    backend: async (...asked) => {
      const answer = await own.backend(...asked);
      const [, name] = asked;

      return state.isReversed && name === "read_data_import" && "data" in answer
        ? {
            data: {
              ...answerSchema.parse(answer.data),
              reversal_confirmed: true,
            },
          }
        : answer;
    },
  };

  await turnOn(world);

  return { world, state };
};

describe("#2598 the import whose reversal was confirmed", () => {
  it("offers neither Resume nor a review of its held rows, and says what to do with the rows that are left", async () => {
    const { world, state } = await reversibleWorld();
    const s = await stoppedWithHeld(world);
    giveLevel(s);
    await world.finishAt(s.id, s.permissions.ports.now());
    const before = await viewOf(s, s.id);

    expect(before).toMatchObject({
      status: { code: "needs_attention" },
      resume: { remaining: 2 },
      reviewDeadline: expect.any(String) as unknown,
      reviewsHeld: true,
      reversalHint: "in 30 days",
    });
    expect(before.notice ?? "").not.toContain(CLOSED);

    state.isReversed = true;
    const after = await viewOf(s, s.id);

    expect(after).not.toHaveProperty("resume.remaining");
    expect(after).not.toHaveProperty("reviewsHeld");
    expect(after).toMatchObject({
      reviewDeadline: null,
      reversalDeadline: before.reversalDeadline,
      reversalHint: null,
    });
    expect(before.notice).toContain(TAKE_BACK);
    expect(after.notice).toBe(
      `${before.notice?.replace(` ${TAKE_BACK}`, "") ?? ""} ${CLOSED}`,
    );
  });

  it("says so for held rows alone, and changes nothing else about the import", async () => {
    const { world, state } = await reversibleWorld();
    const s = await finishedWithHeld(world);
    giveLevel(s);
    await world.finishAt(s.id, s.permissions.ports.now());

    const { reviewsHeld, reviewDeadline, notice, ...before } = await viewOf(
      s,
      s.id,
    );

    expect({ reviewsHeld, reviewDeadline }).toEqual({
      reviewsHeld: true,
      reviewDeadline: expect.any(String) as unknown,
    });

    state.isReversed = true;

    await expect(viewOf(s, s.id)).resolves.toEqual({
      ...before,
      reviewDeadline: null,
      reversalHint: null,
      notice: [notice, CLOSED].join(" ").trim(),
    });
  });
});

import { describe, expect, it } from "vitest";

import { comparedToQuiet, ORDERS } from "./paired-times";
import type { Condition } from "./paired-times";

const timed = (condition: Condition, times: readonly number[]) =>
  times.map((ms, block) => ({ block, condition, ms }));

const upTo = (last: number) =>
  Array.from({ length: last }, (_none, index) => index + 1);

const comparedToOne = (busy: readonly number[]) =>
  comparedToQuiet(
    [
      ...timed(
        "quiet",
        busy.map(() => 1),
      ),
      ...timed("busy", busy),
    ],
    "busy",
  );

describe("the times of our answers, compared inside each block", () => {
  it("puts every condition once in each place, and once right after each other condition", () => {
    const pairs = ORDERS.flatMap((order) =>
      order.slice(1).map((condition, place) => `${order[place]} ${condition}`),
    );

    expect(new Set(pairs).size).toBe(12);

    for (const place of [0, 1, 2, 3]) {
      expect(new Set(ORDERS.map((order) => order[place])).size).toBe(4);
    }
  });

  it("does not blame the neighbour for a machine that slows down", () => {
    const times = [
      ...timed("quiet", [100, 200, 400, 800, 1600, 3200]),
      ...timed("quiet again", [100, 200, 400, 800, 1600, 3200]),
      ...timed("busy", [150, 300, 600, 1200, 2400, 4800]),
    ];

    expect(comparedToQuiet(times, "quiet again")).toEqual({
      middle: 1,
      range: [1, 1],
    });
    expect(comparedToQuiet(times, "busy")).toEqual({
      middle: 1.5,
      range: [1.5, 1.5],
    });
  });

  it("takes its range from the table for a median at 95 percent", () => {
    expect(comparedToOne(upTo(5)).range).toBeNull();
    expect(comparedToOne(upTo(6)).range).toEqual([1, 6]);
    expect(comparedToOne(upTo(12)).range).toEqual([3, 10]);
    expect(comparedToOne(upTo(24)).range).toEqual([7, 18]);
  });

  it("is not moved by one very slow answer", () => {
    const times = upTo(24);

    expect(comparedToOne(times.with(23, 9000))).toEqual(comparedToOne(times));
    expect(comparedToOne(times).middle).toBe(12.5);
  });
});

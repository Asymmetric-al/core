import { describe, expect, it } from "vitest";
import { fewestBlocks, steadiest } from "./steady-blocks";

const inTurn = <T>(values: T[]) => {
  const left = [...values];

  return async () => {
    const next = left.shift();

    if (next === undefined) {
      throw new Error("The reader ran more often than the test allows.");
    }

    return next;
  };
};

describe("the steady block count of a repeated read", () => {
  it("leaves out the runs in which Postgres planned again", async () => {
    await expect(fewestBlocks(inTurn([193, 124, 93, 121, 93]))).resolves.toBe(
      93,
    );
  });

  it("stays high when every run reads too much", async () => {
    await expect(fewestBlocks(inTurn([720, 655, 641, 641, 650]))).resolves.toBe(
      641,
    );
  });

  it("gives back the whole result of the run with the fewest blocks", async () => {
    const runs = [
      { buffers: 2210, label: "after a catalog reset" },
      { buffers: 274, label: "first" },
      { buffers: 251, label: "steady" },
      { buffers: 255, label: "fourth" },
      { buffers: 260, label: "fifth" },
    ];

    await expect(
      steadiest(inTurn(runs), (run) => run.buffers),
    ).resolves.toEqual({ buffers: 251, label: "steady" });
  });

  it.each([Number.NaN, 0])(
    "refuses a run that reports %s blocks, so a broken measurement cannot pass",
    async (broken) => {
      await expect(
        fewestBlocks(inTurn([93, broken, 93, 93, 93])),
      ).rejects.toThrow("no database blocks");
    },
  );
});

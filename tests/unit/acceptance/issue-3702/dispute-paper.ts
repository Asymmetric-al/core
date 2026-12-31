export type DisputePaper = {
  gift: number;
  excess: number;
  lines: number[];
};

export const PAPER_GIFT = { designated: 10_000, feeCover: 300 };

export const PAPER_DISPUTES = {
  "103.00 after 40.00 of the designated line was refunded": {
    refunded: { designated: 4000, feeCover: 0 },
    disputed: 10_300,
    open: { gift: 6300, excess: 4000, lines: [6000, 300] },
    left: { before: [6000, 300], afterLoss: [0, 0] },
  },
  "21.00 after 40.00 of the designated line was refunded": {
    refunded: { designated: 4000, feeCover: 0 },
    disputed: 2100,
    open: { gift: 2100, excess: 0, lines: [2000, 100] },
    left: { before: [6000, 300], afterLoss: [4000, 200] },
  },
  "103.00 after the whole gift was refunded": {
    refunded: { designated: 10_000, feeCover: 300 },
    disputed: 10_300,
    open: { gift: 0, excess: 10_300, lines: [] },
    left: { before: [0, 0], afterLoss: [0, 0] },
  },
  "150.00 of a gift of 103.00": {
    refunded: { designated: 0, feeCover: 0 },
    disputed: 15_000,
    open: { gift: 10_300, excess: 4700, lines: [10_000, 300] },
    left: { before: [10_000, 300], afterLoss: [0, 0] },
  },
} satisfies Record<
  string,
  {
    refunded: { designated: number; feeCover: number };
    disputed: number;
    open: DisputePaper;
    left: { before: number[]; afterLoss: number[] };
  }
>;

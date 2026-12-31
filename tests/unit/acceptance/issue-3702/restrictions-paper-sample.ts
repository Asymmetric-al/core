import { month } from "./accounting-periods-harness";

export const lastDayBefore = (first: string) =>
  new Date(Date.parse(first) - 86_400_000).toISOString().slice(0, 10);

export const PAPER = {
  opens: month(-4),
  income: {
    wells: { cents: 100_010, on: month(-3) },
    school: { cents: 40_020, on: month(-3), lastDay: lastDayBefore(month(-2)) },
    summer: { cents: 30_030, on: month(-3), lastDay: lastDayBefore(month(-1)) },
    capital: { cents: 500_000, on: month(-3) },
  },
  expenses: {
    first: { cents: 50_000, on: month(-3) },
    second: { cents: 70_000, on: month(-2) },
    third: { cents: 30_000, on: month(-1) },
    elsewhere: { cents: 25_000, on: month(-2) },
  },
  due: [
    ["school", "first", 40_020, month(-2)],
    ["summer", null, 30_030, month(-1)],
    ["food", "first", 9980, month(-3)],
    ["food", "second", 50_070, month(-2)],
    ["wells", "second", 19_930, month(-2)],
    ["wells", "third", 30_000, month(-1)],
  ],
  dueCents: 180_030,
  heldAfterReleases: {
    food: 0,
    wells: 50_080,
    school: 0,
    summer: 0,
    capital: 500_000,
  },
  wellsAfterElsewhere: 25_080,
  correction: { by: 12_000, excess: 12_000 },
  wellsAfterReversal: 55_080,
  wellsAfterSmaller: 37_080,
  refund: { cents: 40_000, wells: -2920 },
} as const;

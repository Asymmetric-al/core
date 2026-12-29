export type Condition = "quiet" | "quiet again" | "held up" | "busy";

export const ORDERS: readonly Condition[][] = [
  ["quiet", "quiet again", "held up", "busy"],
  ["quiet again", "busy", "quiet", "held up"],
  ["busy", "held up", "quiet again", "quiet"],
  ["held up", "quiet", "busy", "quiet again"],
];

type Timed = { block: number; condition: Condition; ms: number };

const inOrder = (values: readonly number[]) => values.toSorted((a, b) => a - b);

export function middle(values: readonly number[]) {
  const sorted = inOrder(values);
  const half = sorted.length / 2;

  const [low = Number.NaN, high = low] = sorted.slice(
    Math.ceil(half) - 1,
    Math.floor(half) + 1,
  );

  return (low + high) / 2;
}

function rangeOfTheMiddle(values: readonly number[]) {
  let chance = 0.5 ** values.length;
  let outside = chance;
  let leftOut = 0;

  while (outside <= 0.025) {
    leftOut += 1;
    chance *= (values.length - leftOut + 1) / leftOut;
    outside += chance;
  }

  return leftOut > 0
    ? [inOrder(values).at(leftOut - 1), inOrder(values).at(-leftOut)]
    : null;
}

export function comparedToQuiet(times: readonly Timed[], condition: Condition) {
  const ratios = times.flatMap((time) =>
    time.condition === condition
      ? times.flatMap(({ block, condition: other, ms }) =>
          block === time.block && other === "quiet" ? [time.ms / ms] : [],
        )
      : [],
  );

  return { middle: middle(ratios), range: rangeOfTheMiddle(ratios) };
}

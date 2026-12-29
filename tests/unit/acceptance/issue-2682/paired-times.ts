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

function middleOfBlock(
  times: readonly Timed[],
  block: number,
  condition: Condition,
) {
  const found = times.flatMap((time) =>
    time.block === block && time.condition === condition ? [time.ms] : [],
  );

  if (
    found.length === 0 ||
    !found.every((ms) => ms > 0 && ms < Number.POSITIVE_INFINITY)
  ) {
    throw new Error(
      `Block ${block} has no usable times for "${condition}": ${found.join(", ")}`,
    );
  }

  return middle(found);
}

export function comparedToQuiet(times: readonly Timed[], condition: Condition) {
  const blocks = new Set(times.map(({ block }) => block));

  const ratios = [...blocks].map(
    (block) =>
      middleOfBlock(times, block, condition) /
      middleOfBlock(times, block, "quiet"),
  );

  return { middle: middle(ratios), range: rangeOfTheMiddle(ratios) };
}

export function stackTime(upstreamMs: readonly (string | null)[]) {
  let sum = 0;

  for (const said of upstreamMs) {
    if (!said || !/^\d+$/u.test(said)) {
      throw new Error(
        `The gateway did not say how long one of our requests took, but ${JSON.stringify(said)}`,
      );
    }

    sum += Number(said);
  }

  return sum;
}
